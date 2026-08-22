const OpenAI = require('openai');

const model = process.env.OPENAI_MODEL || 'gpt-4o-mini';

let openaiClient;

function getOpenAIClient() {
  const apiKey = process.env.OPENAI_API_KEY;

  if (!apiKey) {
    throw new Error('OPENAI_API_KEY no esta configurada en variables de entorno.');
  }

  if (!openaiClient) {
    openaiClient = new OpenAI({ apiKey });
  }

  return openaiClient;
}

function normalizeMedicamentos(medicamentos) {
  if (!Array.isArray(medicamentos)) {
    return [];
  }

  const unique = new Set();

  for (const item of medicamentos) {
    if (!item) {
      continue;
    }

    const clean = String(item).trim();
    if (!clean) {
      continue;
    }

    unique.add(clean);
  }

  return [...unique];
}

async function extraerMedicamentosDesdeTexto(textoMensaje) {
  if (!textoMensaje || !String(textoMensaje).trim()) {
    return [];
  }

  const client = getOpenAIClient();
  const completion = await client.chat.completions.create({
    model,
    temperature: 0,
    response_format: { type: 'json_object' },
    messages: [
      {
        role: 'system',
        content:
          'Eres un asistente que extrae nombres de medicamentos desde texto libre en espanol. Devuelve JSON estricto con la forma {"medicamentos": ["..."]}. Si no hay medicamentos, devuelve {"medicamentos": []}. No incluyas explicaciones.'
      },
      {
        role: 'user',
        content: `Texto del mensaje: ${textoMensaje}`
      }
    ]
  });

  const rawContent = completion.choices?.[0]?.message?.content || '{}';

  let parsed;
  try {
    parsed = JSON.parse(rawContent);
  } catch (_error) {
    return [];
  }

  return normalizeMedicamentos(parsed.medicamentos);
}

function normalizeHistorial(historial) {
  if (!Array.isArray(historial)) {
    return [];
  }

  return historial
    .filter((item) => item?.role && item?.content)
    .map((item) => {
      const role = ['user', 'assistant', 'system'].includes(item.role) ? item.role : 'user';
      return {
        role,
        content: String(item.content)
      };
    });
}

function buildContextSummary(contexto = {}) {
  const medico = contexto.medico
    ? {
        id: contexto.medico.id,
        nombre: contexto.medico.nombre,
        apellido: contexto.medico.apellido,
        activo: contexto.medico.activo
      }
    : null;

  const cupones = Array.isArray(contexto.cupones)
    ? contexto.cupones.slice(0, 10).map((c) => ({
        medicamento: c?.medicamento?.nombreComercial,
        descuento: c?.porcentajeDescuento,
        cantidad: c?.cantidadCupones,
        vence: c?.fechaVencimiento
      }))
    : [];

  const cuponesVigentes = Array.isArray(contexto.cuponesVigentes)
    ? contexto.cuponesVigentes.slice(0, 20).map((c) => ({
        medicamento: c?.medicamento?.nombreComercial,
        descuento: c?.porcentajeDescuento,
        cantidad: c?.cantidadCupones,
        vence: c?.fechaVencimiento
      }))
    : [];

  const muestrasMedicas = Array.isArray(contexto.muestrasMedicas)
    ? contexto.muestrasMedicas.slice(0, 20).map((m) => ({
        nombre: m?.nombre || m?.muestra || 'Muestra médica',
        descripcion: m?.descripcion || m?.detalles || '',
        disponible: m?.disponible ?? m?.activo ?? true
      }))
    : [];

  return {
    medico,
    medicamentosDetectados: Array.isArray(contexto.medicamentosDetectados) ? contexto.medicamentosDetectados : [],
    cupones,
    cuponesVigentes,
    muestrasMedicas,
    mensajeCupones: contexto.mensajeCupones || ''
  };
}

async function generarRespuestaConversacional({ historial = [], contexto = {} }) {
  const client = getOpenAIClient();
  const historialNormalizado = normalizeHistorial(historial);
  const contextoResumen = buildContextSummary(contexto);

  const completion = await client.chat.completions.create({
    model,
    temperature: 0.4,
    messages: [
      {
        role: 'system',
        content:
          'Eres un asistente para medicos en WhatsApp. ' +
          'Mantienes una conversacion natural, breve y clara en espanol. ' +
          'Solo usas informacion del contexto entregado. ' +
          'Si el medico pregunta por promociones o cupones, responde usando cuponesVigentes. ' +
          'Si pregunta por muestras medicas, responde usando muestrasMedicas. ' +
          'El medico no necesita saber que muestras o que promociones ha usado, solo las disponibles.' +
          'Si no hay datos de promociones ni muestras, responde cordialmente y sugiere consultar otro medicamento o pedir ayuda.' 
          
      },
      {
        role: 'system',
        content: `Contexto del negocio: ${JSON.stringify(contextoResumen)}`
      },
      ...historialNormalizado
    ]
  });

  return completion.choices?.[0]?.message?.content?.trim() ||
    'Gracias por tu mensaje. En este momento no pude generar una respuesta detallada.';
}

module.exports = {
  extraerMedicamentosDesdeTexto,
  generarRespuestaConversacional
};
