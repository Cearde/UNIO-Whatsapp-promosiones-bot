const graphApiVersion = process.env.WHATSAPP_GRAPH_API_VERSION || 'v20.0';

function getWhatsAppConfig() {
  const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID;
  const accessToken = process.env.WHATSAPP_ACCESS_TOKEN;

  if (!phoneNumberId) {
    throw new Error('WHATSAPP_PHONE_NUMBER_ID no esta configurado.');
  }

  if (!accessToken) {
    throw new Error('WHATSAPP_ACCESS_TOKEN no esta configurado.');
  }

  return {
    phoneNumberId,
    accessToken
  };
}

async function enviarMensajeWhatsApp({ to, body }) {
  if (!to) {
    throw new Error('Numero destino (to) es requerido.');
  }

  if (!body || !String(body).trim()) {
    throw new Error('El cuerpo del mensaje WhatsApp esta vacio.');
  }

  const { phoneNumberId, accessToken } = getWhatsAppConfig();
  const endpoint = `https://graph.facebook.com/${graphApiVersion}/${phoneNumberId}/messages`;

  const payload = {
    messaging_product: 'whatsapp',
    to,
    type: 'text',
    text: {
      preview_url: false,
      body: String(body)
    }
  };

  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(payload)
  });

  const data = await response.json();

  if (!response.ok) {
    throw new Error(`Error enviando WhatsApp: ${response.status} ${JSON.stringify(data)}`);
  }

  return data;
}

module.exports = {
  enviarMensajeWhatsApp
};
