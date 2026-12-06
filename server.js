// Servidor que recibe los mensajes de WhatsApp (webhook) y responde.
import 'dotenv/config';
import express from 'express';
import crypto from 'node:crypto';
import { sendText, sendButtons, markAsRead } from './whatsapp.js';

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

// 3) Lógica del bot. Por ahora: respuestas simples para probar que todo funciona.
//    Acá es donde después se conecta la IA, Minihotel y la planilla.
async function handleMessage({ from, name, msg }) {
  const saludo = name ? `¡Hola, ${name}!` : '¡Hola!';

  if (msg.type === 'text') {
    const text = msg.text.body.trim();
    console.log(`Mensaje de ${from}: ${text}`);

    if (/reserv/i.test(text)) {
      return sendButtons(from, `${saludo} 😊 ¿Ya tenés una reserva con nosotros?`, [
        { id: 'tengo_reserva', title: 'Sí, ya reservé' },
        { id: 'quiero_reservar', title: 'Quiero reservar' },
      ]);
    }
    return sendText(
      from,
      `${saludo} Gracias por escribir a Zaria Rentals 😊 Para ayudarte, contanos tu nombre y tu número de reserva, o escribí "reservar" si querés consultar disponibilidad.`
    );
  }

  if (msg.type === 'interactive' && msg.interactive?.type === 'button_reply') {
    const id = msg.interactive.button_reply.id;
    if (id === 'tengo_reserva') {
      return sendText(from, '¡Genial! Pasanos tu nombre completo y el número de reserva de Booking, así la buscamos.');
    }
    if (id === 'quiero_reservar') {
      return sendText(from, 'Podés ver la disponibilidad y reservar directo acá: https://zariarentals.com/reservar');
    }
  }

  if (msg.type === 'image' || msg.type === 'document') {
    console.log(`Archivo recibido de ${from}: ${msg[msg.type].id}`);
    return sendText(from, '¡Recibido! Lo estamos revisando y te confirmamos a la brevedad. 🙌');
  }

  return sendText(from, `${saludo} Por ahora solo puedo leer mensajes de texto, imágenes y documentos.`);
}

app.listen(PORT, () => console.log(`Servidor escuchando en el puerto ${PORT}`));
