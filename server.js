// Servidor que recibe los mensajes de WhatsApp (webhook) y responde.
import 'dotenv/config';
import express from 'express';
import crypto from 'node:crypto';
import { sendText, markAsRead, downloadMedia } from './whatsapp.js';
import { aiEnabled, aiReply, agregarAprendido, agregarTurnoBot } from './ai.js';
import { enviarSmsAdmin, esAdmin, esDeTwilio } from './sms.js';
import { probarSandbox } from './minihotel.js';

const app = express();
const PORT = process.env.PORT || 3000;
const VERIFY_TOKEN = process.env.WEBHOOK_VERIFY_TOKEN;
const APP_SECRET = process.env.META_APP_SECRET;

// Guardamos el cuerpo "crudo" para poder verificar la firma de Meta.
app.use(express.json({ verify: (req, _res, buf) => { req.rawBody = buf; } }));
app.use(express.urlencoded({ extended: false }));

// Chats que tomó una persona (el bot no responde) y preguntas esperando respuesta de Sofía.
const modoHumano = new Map(); // teléfono -> vence (ms)
const pendientes = []; // { id, huesped, nombre, pregunta }
let proximoId = 1;
const ultimos4 = (n) => String(n).slice(-4);

// Página simple para comprobar que el servidor está vivo.
app.get('/', (_req, res) => res.send('Bot de WhatsApp de Zaria Rentals funcionando ✅'));

// Prueba temporal contra el sandbox público de Minihotel (datos de prueba, no reales).
app.get('/prueba-minihotel', async (req, res) => {
  const { desde, hasta, numero, nombre } = req.query;
  res.json(await probarSandbox({ desde, hasta, numero, nombre }));
});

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

async function procesarAcciones(from, name, acciones) {
  for (const a of acciones) {
          const quien = `${name || 'Huésped'} (+${from})`;
          if (a.tipo === 'CONSULTAR') {
            const id = proximoId++;
            pendientes.push({ id, huesped: from, nombre: name, pregunta: a.texto });
            await enviarSmsAdmin(
              `Zaria Bot ❓ #${id} ${quien} pregunta: ${a.texto}\nRespondé este SMS con la respuesta tal cual se la mando al huésped.` +
              (pendientes.length > 1 ? ` Si hay varias, empezá con #${id}.` : '')
            );
          } else if (a.tipo === 'DERIVAR') {
            modoHumano.set(from, Date.now() + 24 * 60 * 60 * 1000);
            await enviarSmsAdmin(
              `Zaria Bot ⚠️ Necesita una persona: ${quien}. Motivo: ${a.texto}. Escribile vos por WhatsApp. ` +
              `El bot dejó de responderle por 24 h. Para que vuelva a responder mandá: LIBERAR ${ultimos4(from)}`
            );
          }
        }
}

async function handleMessage({ from, name, msg }) {
  const nombre = (name || '').trim().split(/\s+/)[0] || '';
  const hola = nombre ? `¡Hola ${nombre}!` : '¡Hola!';

  if (msg.type === 'text') {
    const text = msg.text.body.trim();
    console.log(`Mensaje de ${from}: ${text}`);

    if ((modoHumano.get(from) || 0) > Date.now()) {
      console.log(`Chat en modo humano, el bot no responde a ${from}`);
      return;
    }

    if (aiEnabled()) {
      try {
        const { mensajes, acciones } = await aiReply(from, text);
        for (let i = 0; i < mensajes.length; i++) {
          if (i > 0) await pausa(1500);
          await sendText(from, mensajes[i]);
        }
        await procesarAcciones(from, name, acciones);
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

  if ((msg.type === 'image' || msg.type === 'document') && aiEnabled() && !((modoHumano.get(from) || 0) > Date.now())) {
    const media = msg[msg.type];
    console.log(`Archivo recibido de ${from}: ${media.mime_type}`);
    try {
      const { buffer, mimeType } = await downloadMedia(media.id);
      const tipo = (mimeType || media.mime_type || '').split(';')[0];
      const data = buffer.toString('base64');
      let bloque;
      if (/^image\/(jpeg|png|gif|webp)$/.test(tipo) && buffer.length < 5_000_000) {
        bloque = { type: 'image', source: { type: 'base64', media_type: tipo, data } };
      } else if (tipo === 'application/pdf' && buffer.length < 20_000_000) {
        bloque = { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data } };
      }
      if (bloque) {
        const texto = media.caption ? `El huésped mandó este archivo con el texto: "${media.caption}"` : 'El huésped mandó este archivo.';
        const { mensajes, acciones } = await aiReply(from, [bloque, { type: 'text', text: texto }]);
        for (let i = 0; i < mensajes.length; i++) {
          if (i > 0) await pausa(1500);
          await sendText(from, mensajes[i]);
        }
        await procesarAcciones(from, name, acciones);
        return;
      }
    } catch (err) {
      console.error('No pude leer el archivo:', err.message);
    }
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

// 4) Sofía responde por SMS (Twilio llama a esta URL).
app.post('/sms', async (req, res) => {
  res.type('text/xml').send('<Response></Response>');
  if (!esDeTwilio(req)) return console.warn('SMS rechazado: firma de Twilio inválida');
  if (!esAdmin(req.body.From)) return console.warn('SMS de un número que no es el de Sofía');

  const texto = String(req.body.Body || '').trim();
  const liberar = texto.match(/^liberar\s*(\d{4})?/i);
  if (liberar) {
    for (const tel of modoHumano.keys()) {
      if (!liberar[1] || tel.endsWith(liberar[1])) modoHumano.delete(tel);
    }
    return enviarSmsAdmin('Listo, el bot vuelve a responder ✅');
  }

  const conId = texto.match(/^#(\d+)\s+([\s\S]+)/);
  const idx = conId ? pendientes.findIndex((p) => p.id === Number(conId[1])) : 0;
  const respuesta = conId ? conId[2].trim() : texto;
  const p = pendientes[idx];
  if (!p) return enviarSmsAdmin('No tengo preguntas pendientes 👍');
  pendientes.splice(idx, 1);
  try {
    await sendText(p.huesped, respuesta);
    agregarTurnoBot(p.huesped, respuesta);
    agregarAprendido(p.pregunta, respuesta);
    if (pendientes.length) await enviarSmsAdmin(`Enviado ✅ Quedan ${pendientes.length} preguntas. Próxima: #${pendientes[0].id} ${pendientes[0].pregunta}`);
  } catch (err) {
    console.error(err.message);
    await enviarSmsAdmin(`No pude mandarle la respuesta al huésped (+${p.huesped}). Escribile vos por WhatsApp.`);
  }
});

app.listen(PORT, () => console.log(`Servidor escuchando en el puerto ${PORT}`));
