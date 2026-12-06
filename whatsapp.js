// Funciones para hablar con la WhatsApp Cloud API de Meta.
import 'dotenv/config';

const GRAPH_VERSION = process.env.GRAPH_VERSION || 'v26.0';
const PHONE_NUMBER_ID = process.env.WHATSAPP_PHONE_NUMBER_ID;
const TOKEN = process.env.WHATSAPP_TOKEN;
const BASE = `https://graph.facebook.com/${GRAPH_VERSION}`;

function checkConfig() {
  if (!PHONE_NUMBER_ID || !TOKEN) {
    throw new Error('Faltan WHATSAPP_PHONE_NUMBER_ID o WHATSAPP_TOKEN en el archivo .env');
  }
}

async function callApi(path, body) {
  checkConfig();
  const res = await fetch(`${BASE}/${path}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${TOKEN}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = data?.error?.message || res.statusText;
    throw new Error(`Error de la API de WhatsApp (${res.status}): ${msg}`);
  }
  return data;
}

// Mensaje de texto libre. Solo funciona dentro de las 24 h desde el último
// mensaje del huésped (ventana de atención). Fuera de esa ventana, usar plantilla.
export function sendText(to, text) {
  return callApi(`${PHONE_NUMBER_ID}/messages`, {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to,
    type: 'text',
    text: { preview_url: true, body: text },
  });
}

// Mensaje con plantilla aprobada por Meta. "hello_world" viene aprobada de fábrica (en inglés).
// params: lista de textos para las variables {{1}}, {{2}}... del cuerpo de la plantilla.
export function sendTemplate(to, templateName, languageCode = 'es_AR', params = []) {
  const template = { name: templateName, language: { code: languageCode } };
  if (params.length) {
    template.components = [
      { type: 'body', parameters: params.map((p) => ({ type: 'text', text: String(p) })) },
    ];
  }
  return callApi(`${PHONE_NUMBER_ID}/messages`, {
    messaging_product: 'whatsapp',
    to,
    type: 'template',
    template,
  });
}

// Mensaje con hasta 3 botones de respuesta rápida (dentro de la ventana de 24 h).
// buttons: [{ id: 'confirmar', title: 'Confirmar' }, ...] (title máx. 20 caracteres)
export function sendButtons(to, text, buttons) {
  return callApi(`${PHONE_NUMBER_ID}/messages`, {
    messaging_product: 'whatsapp',
    to,
    type: 'interactive',
    interactive: {
      type: 'button',
      body: { text },
      action: {
        buttons: buttons.slice(0, 3).map((b) => ({
          type: 'reply',
          reply: { id: b.id, title: b.title.slice(0, 20) },
        })),
      },
    },
  });
}

// Marca un mensaje recibido como leído (aparecen los tildes azules).
export function markAsRead(messageId) {
  return callApi(`${PHONE_NUMBER_ID}/messages`, {
    messaging_product: 'whatsapp',
    status: 'read',
    message_id: messageId,
  });
}

// Descarga una imagen o documento que mandó el huésped (por ejemplo, un comprobante).
// Devuelve { buffer, mimeType }.
export async function downloadMedia(mediaId) {
  checkConfig();
  const meta = await fetch(`${BASE}/${mediaId}`, {
    headers: { Authorization: `Bearer ${TOKEN}` },
  }).then((r) => r.json());
  if (!meta.url) throw new Error('No se pudo obtener la URL del archivo');
  const file = await fetch(meta.url, { headers: { Authorization: `Bearer ${TOKEN}` } });
  const buffer = Buffer.from(await file.arrayBuffer());
  return { buffer, mimeType: meta.mime_type };
}
