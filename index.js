require('dotenv').config();

const express = require('express');
const { buscarMedicoPorTelefonoApi, buscarPromocionesPorApi, buscarMuestrasMedicasPorApi } = require('./apiServices');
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

function esConsultaPromociones(texto) {
  if (!texto) {
    return false;
  }

  const regex = /(promocion|promociones|promo|descuento|descuentos|cupon|cupones|beneficio|beneficios)/i;
  return regex.test(String(texto));
}

function esConsultaMuestras(texto) {
  if (!texto) {
    return false;
  }

  const regex = /(muestra|muestras|muestra medica|muestras medicas|muestras gratis|muestras de laboratorio)/i;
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

      if (value?.statuses) {
        return;
      }

      if (!value?.messages) {
        return;
      }

      const mensaje = value.messages[0];

      if (mensaje.type !== 'text') {
        return;
      }

      const telefonoMedico = `+${mensaje.from}`;
      const textoRecibido = mensaje.text?.body;

      if (!textoRecibido || !textoRecibido.trim()) {
        return;
      }

      const medicoId = await buscarMedicoPorTelefonoApi(telefonoMedico);

      if (!medicoId) {
        console.warn(`No hay medicoId para el telefono ${telefonoMedico}. No se consulta la API de promociones.`);
        await enviarMensajeWhatsApp({
          to: telefonoMedico,
          body: 'No puedo identificar tu doctor asociado en este momento. Contacta a soporte.'
        });
        return;
      }

      const medicamentosDetectados = await extraerMedicamentosDesdeTexto(textoRecibido);
      const consultaPromociones = esConsultaPromociones(textoRecibido);
      const consultaMuestras = esConsultaMuestras(textoRecibido);

      console.log(medicamentosDetectados );

      console.log(consultaPromociones);

      console.log(consultaMuestras);

      let promociones = [];
      let muestrasDisponibles = [];

      if (consultaPromociones || esSolicitudCanje(textoRecibido)) {
        promociones = await buscarPromocionesPorApi({
          medicoId,
          medicamentos: medicamentosDetectados,
          telefonoMedico
        });
      }

      if (consultaMuestras) {
        muestrasDisponibles = await buscarMuestrasMedicasPorApi({
          medicoId,
          medicamentos: medicamentosDetectados,
          telefonoMedico
        });
      }

      const contexto = {
        medico: { id: telefonoMedico, nombre: 'Medico', apellido: '', activo: true },
        medicamentosDetectados,
        cupones: promociones,
        cuponesVigentes: promociones,
        muestrasMedicas: muestrasDisponibles,
        mensajeCupones: ''
      };

      const mensajeWhatsApp = await generarRespuestaConversacional({
        historial: [{ role: 'user', content: textoRecibido }],
        contexto
      });

      console.log(`Enviando respuesta a ${telefonoMedico}: ${mensajeWhatsApp}`);

      await enviarMensajeWhatsApp({
        to: telefonoMedico,
        body: mensajeWhatsApp
      });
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
