// Servidor que recibe los mensajes de WhatsApp (webhook) y responde.
import 'dotenv/config';
import express from 'express';
import crypto from 'node:crypto';
import { sendText, markAsRead } from './whatsapp.js';
import { aiEnabled, aiReply } from './ai.js';

const app = express();
const PORT = process.env.PORT || 3000;
const VERIFY_TOKEN = process.env.WEBHOOK_VERIFY_TOKEN;
const APP_SECRET = process.env.META_APP_SECRET;

// Guardamos el cuerpo "crudo" para poder verificar la firma de Meta.
app.use(express.json({ verify: (req, _res, buf) => { req.rawBody = buf; } }));

// Página simple para comprobar que el servidor está vivo.
app.get('/', (_req, res) => res.send('Bot de WhatsApp de Zaria Rentals funcionando ✅'));

// 1) Verificación del webhook: Meta llama a esta URL una sola vez cuando lo configurás.
app.get('/webhook', (req, res) => {
  const mode = req.query['hub.mode'];
  const token = req.query['hub.verify_token'];
  const challenge = req.query['hub.challenge'];
  if (mode === 'subscribe' && token === VERIFY_TOKEN) {
    console.log('Webhook verificado por Meta');
    return res.status(200).send(challenge);
  }
  return res.sendStatus(403);
});

// Comprueba que el aviso realmente lo mandó Meta (firma X-Hub-Signature-256).
function isFromMeta(req) {
  if (!APP_SECRET) return true; // Sin App Secret no se puede verificar (solo para pruebas).
  const signature = req.get('x-hub-signature-256') || '';
  const expected = 'sha256=' + crypto.createHmac('sha256', APP_SECRET).update(req.rawBody || '').digest('hex');
  const a = Buffer.from(signature);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// Para no procesar dos veces el mismo mensaje (Meta a veces reintenta).
const processed = new Set();

// 2) Mensajes entrantes y estados (enviado, entregado, leído).
app.post('/webhook', async (req, res) => {
  if (!isFromMeta(req)) {
    console.warn('Aviso rechazado: la firma no coincide');
    return res.sendStatus(401);
  }
  // Respondemos 200 enseguida para que Meta no reintente; procesamos después.
  res.sendStatus(200);

  try {
    const entries = req.body?.entry || [];
    for (const entry of entries) {
      for (const change of entry.changes || []) {
        const value = change.value || {};

        for (const status of value.statuses || []) {
          console.log(`Estado del mensaje ${status.id}: ${status.status}`);
        }

        for (const msg of value.messages || []) {
          if (processed.has(msg.id)) continue;
          processed.add(msg.id);
          if (processed.size > 5000) processed.clear();

          const from = msg.from; // teléfono del huésped, ej: 5491112345678
          const name = value.contacts?.[0]?.profile?.name || '';
          await markAsRead(msg.id).catch(() => {});
          await handleMessage({ from, name, msg });
        }
      }
    }
  } catch (err) {
    console.error('Error procesando el webhook:', err.message);
  }
});

// 3) Lógica del bot. Por ahora: respuestas simples, cortas y en tono humano.
//    Sin botones ni menús: tiene que parecer una persona escribiendo.
//    Acá es donde después se conecta la IA, Minihotel y la planilla.
const pausa = (ms) => new Promise((r) => setTimeout(r, ms));

async function handleMessage({ from, name, msg }) {
  const nombre = (name || '').trim().split(/\s+/)[0] || '';
  const hola = nombre ? `¡Hola ${nombre}!` : '¡Hola!';

  if (msg.type === 'text') {
    const text = msg.text.body.trim();
    console.log(`Mensaje de ${from}: ${text}`);

    if (aiEnabled()) {
      try {
        const partes = await aiReply(from, text);
        for (let i = 0; i < partes.length; i++) {
          if (i > 0) await pausa(1500);
          await sendText(from, partes[i]);
        }
        return;
      } catch (err) {
        console.error(err.message);
        return sendText(from, 'Dame un minutito y te respondo 🙏');
      }
    }

    if (/reserv|disponib|fecha|lugar|libre/i.test(text)) {
      return sendText(from, `${hola} Dale, ¿para qué fechas y cuántas personas?`);
    }
    if (/^(hola|buen[oa]s|hey|holi)/i.test(text)) {
      await sendText(from, `${hola} ¿Cómo estás?`);
      await pausa(1500);
      return sendText(from, 'Contame, ¿ya tenés una reserva o querés consultar disponibilidad?');
    }
    return sendText(from, 'Perfecto, ya lo veo y te escribo 😊');
  }

  if (msg.type === 'image' || msg.type === 'document') {
    console.log(`Archivo recibido de ${from}: ${msg[msg.type].id}`);
    return sendText(from, '¡Recibido! Lo reviso y te confirmo 🙌');
  }

  if (msg.type === 'audio') {
    return sendText(from, 'Ahora no puedo escuchar audios, ¿me lo escribís? 🙏');
  }

  return sendText(from, `${hola} ¿En qué te puedo ayudar?`);
}

app.listen(PORT, () => console.log(`Servidor escuchando en el puerto ${PORT}`));
