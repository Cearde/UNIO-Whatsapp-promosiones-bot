require('dotenv').config();

const express = require('express');
const {
  buscarMedicoPorTelefono,
  buscarCuponesPorMedicoYMeds,
  buscarCuponesVigentesPorMedico,
  entregarCupon,
  agregarMensajeConversacion,
  obtenerHistorialConversacion,
  obtenerEstadoCanjePendiente,
  setEstadoCanjePendiente,
  limpiarEstadoCanjePendiente,
  mapMedico,
  mapCupon,
  mapCuponEntidad
} = require('./mongoMedicos');
const { Cupon } = require('./entidades');
const { extraerMedicamentosDesdeTexto, generarRespuestaConversacional } = require('./openaiMedicamentos');
const { enviarMensajeWhatsApp } = require('./whatsappClient');

const app = express();
const port = process.env.PORT || 3000;
const verifyToken = process.env.META_VERIFY_TOKEN || 'unio_meta_token';
const conversationHistoryLimit = Number(process.env.CONVERSATION_HISTORY_LIMIT || 12);

function esSolicitudCanje(texto) {
  if (!texto) {
    return false;
  }

  const regex = /(canjear|canje|usar|ocupar|codigo|c[oó]digo|cup[oó]n|cupon|genera\s+codigo|genera\s+cupon|dame\s+un\s+cupon|enviame\s+el\s+codigo|activar\s+cupon|quiero\s+canjear)/i;
  return regex.test(String(texto));
}

function normalizarTexto(texto) {
  return String(texto || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

function encontrarOpcionCanjePorTexto(opciones, texto) {
  if (!Array.isArray(opciones) || opciones.length === 0) {
    return null;
  }

  const textoNormalizado = normalizarTexto(texto);

  for (const opcion of opciones) {
    const medicamento = normalizarTexto(opcion?.medicamento || '');
    if (medicamento && textoNormalizado.includes(medicamento)) {
      return opcion;
    }
  }

  return null;
}

app.use(express.json());

app.get('/', (req, res) => {
  res.status(200).json({
    ok: true,
    service: 'meta-webhook',
    endpoints: {
      health: 'GET /',
      verify: 'GET /meta',
      webhook: 'POST /meta'
    }
  });
});

app.get('/meta', (req, res) => {
  const mode = req.query['hub.mode'];
  const token = req.query['hub.verify_token'];
  const challenge = req.query['hub.challenge'];

  if (mode === 'subscribe' && token === verifyToken && challenge) {
    return res.status(200).send(challenge);
  }

  return res.status(200).json({ ok: true });
});

app.post('/meta', (req, res) => {
  res.status(200).send('EVENT_RECEIVED');

  (async () => {
    try {
      const value = req.body.entry?.[0]?.changes?.[0]?.value;

      // Ignora confirmaciones de estado (sent, delivered, read)
      if (value?.statuses) {
        return;
      }

      // Procesa solo mensajes entrantes
      if (value?.messages) {
        const mensaje = value.messages[0];

        if (mensaje.type === 'text') {
          const telefonoMedico = mensaje.from;
          const textoRecibido = mensaje.text?.body;

          if (!textoRecibido || !textoRecibido.trim()) {
            return;
          }

          const medico = await buscarMedicoPorTelefono(telefonoMedico);

          if (!medico) {
            console.warn(`No existe medico con telefono ${telefonoMedico}`);

            await enviarMensajeWhatsApp({
              to: telefonoMedico,
              body: 'No encontramos tu registro medico. Por favor contacta al administrador para habilitar tu cuenta.'
            });
            return;
          }

          const medicoNormalizado = mapMedico(medico);

          await agregarMensajeConversacion({
            telefonoMedico,
            medicoId: medico._id,
            role: 'user',
            content: textoRecibido
          });

          const medicamentosDetectados = await extraerMedicamentosDesdeTexto(textoRecibido);

          const cuponesVigentes = await buscarCuponesVigentesPorMedico(medico._id);

          const cuponesPorMedicamento = medicamentosDetectados.length > 0
            ? await buscarCuponesPorMedicoYMeds(medico._id, medicamentosDetectados)
            : [];

          const cupones = cuponesPorMedicamento.length > 0 ? cuponesPorMedicamento : cuponesVigentes;

          const cuponesNormalizados = cupones.map(mapCupon).filter(Boolean);
          const cuponesEntidad = cupones.map(mapCuponEntidad).filter(Boolean);
          const mensajeCupones = Cupon.construirMensajeLista(cuponesEntidad);

          const cuponesVigentesNormalizados = cuponesVigentes.map(mapCupon).filter(Boolean);

          const historial = await obtenerHistorialConversacion(telefonoMedico, conversationHistoryLimit);
          const estadoCanjePendiente = await obtenerEstadoCanjePendiente(telefonoMedico);

          const solicitudCanje = esSolicitudCanje(textoRecibido);

          if (solicitudCanje || estadoCanjePendiente) {
            let cuponObjetivo = null;

            if (cuponesPorMedicamento.length > 0) {
              cuponObjetivo = cuponesPorMedicamento[0];
            } else if (cuponesVigentes.length === 1) {
              cuponObjetivo = cuponesVigentes[0];
            }

            if (!cuponObjetivo && estadoCanjePendiente?.opciones?.length > 0) {
              const opcionDetectada = encontrarOpcionCanjePorTexto(estadoCanjePendiente.opciones, textoRecibido);

              if (opcionDetectada) {
                cuponObjetivo = cuponesVigentes.find((c) => String(c._id) === String(opcionDetectada.cuponId)) || null;
              }
            }

            if (!cuponObjetivo && cuponesVigentes.length > 1) {
              const opciones = cuponesVigentes
                .slice(0, 5)
                .map((c) => `- ${c?.medicamento?.nombre_comercial || 'Medicamento'} (${c?.porcentaje_descuento || 'N/D'}% desc.)`)
                .join('\n');

              const opcionesEstado = cuponesVigentes.slice(0, 10).map((c) => ({
                cuponId: c._id,
                medicamento: c?.medicamento?.nombre_comercial || ''
              }));

              await setEstadoCanjePendiente({
                telefonoMedico,
                medicoId: medico._id,
                opciones: opcionesEstado
              });

              const mensajeSeleccion = `Para generar el codigo, indica el medicamento a canjear.\nCupones vigentes:\n${opciones}`;

              await enviarMensajeWhatsApp({
                to: telefonoMedico,
                body: mensajeSeleccion
              });

              await agregarMensajeConversacion({
                telefonoMedico,
                medicoId: medico._id,
                role: 'assistant',
                content: mensajeSeleccion
              });

              return;
            }

            if (cuponObjetivo) {
              const entrega = await entregarCupon({
                cuponId: cuponObjetivo._id,
                medicoId: medico._id,
                medico,
                telefonoMedico,
                textoSolicitud: textoRecibido
              });

              if (entrega.ok) {
                await limpiarEstadoCanjePendiente(telefonoMedico);

                const cuponEntregado = mapCupon(entrega.cupon);
                const nombreMedicamento = cuponEntregado?.medicamento?.nombreComercial || 'Medicamento';
                const descuento = cuponEntregado?.porcentajeDescuento ?? 'N/D';
                const vence = cuponEntregado?.fechaVencimiento ? cuponEntregado.fechaVencimiento.slice(0, 10) : 'N/D';
                const restantes = cuponEntregado?.cantidadCupones ?? 0;

                const mensajeCanje = [
                  `Codigo generado: ${entrega.codigo}`,
                  `Medicamento: ${nombreMedicamento}`,
                  `Descuento: ${descuento}%`,
                  `Vence: ${vence}`,
                  `Cupones restantes: ${restantes}`
                ].join('\n');

                await enviarMensajeWhatsApp({
                  to: telefonoMedico,
                  body: mensajeCanje
                });

                await agregarMensajeConversacion({
                  telefonoMedico,
                  medicoId: medico._id,
                  role: 'assistant',
                  content: mensajeCanje
                });

                return;
              }

              const mensajeNoCanje = 'No fue posible generar el codigo. El cupon no tiene stock o ya vencio.';

              await limpiarEstadoCanjePendiente(telefonoMedico);

              await enviarMensajeWhatsApp({
                to: telefonoMedico,
                body: mensajeNoCanje
              });

              await agregarMensajeConversacion({
                telefonoMedico,
                medicoId: medico._id,
                role: 'assistant',
                content: mensajeNoCanje
              });

              return;
            }
          }

          const mensajeWhatsApp = await generarRespuestaConversacional({
            historial,
            contexto: {
              medico: medicoNormalizado,
              medicamentosDetectados,
              cupones: cuponesNormalizados,
              cuponesVigentes: cuponesVigentesNormalizados,
              mensajeCupones
            }
          });

          const respuestaCupones = {
            medico: medicoNormalizado,
            medicamentosDetectados,
            cupones: cuponesNormalizados,
            mensajeWhatsApp
          };

          console.log('Datos preparados para WhatsApp:', JSON.stringify(respuestaCupones));

          await enviarMensajeWhatsApp({
            to: telefonoMedico,
            body: mensajeWhatsApp
          });

          await agregarMensajeConversacion({
            telefonoMedico,
            medicoId: medico._id,
            role: 'assistant',
            content: mensajeWhatsApp
          });

          console.log(`Mensaje enviado a ${telefonoMedico}`);
        }
      }
    } catch (error) {
      console.error('Error procesando el mensaje:', error);
    }
  })();
});

const server = app.listen(port, () => {
  console.log(`API escuchando en http://localhost:${port}`);
});

server.on('error', (error) => {
  console.error('Error al iniciar la API:', error);
});
