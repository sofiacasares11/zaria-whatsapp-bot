// Servidor que recibe los mensajes de WhatsApp (webhook) y responde.
import 'dotenv/config';
import express from 'express';
import crypto from 'node:crypto';
import { sendText, markAsRead, downloadMedia, typing } from './whatsapp.js';
import { aiEnabled, aiReply, agregarAprendido, agregarTurnoBot, titularDe } from './ai.js';
import { analizarDocumento } from './documentos.js';
import { enviarSmsAdmin, esAdmin, esDeTwilio, telegramEnabled, telegramSecreto, configurarWebhookTelegram, registrarAdminTelegram, chatAdminTelegram, enviarTelegram } from './sms.js';
import { leer, guardar, borrar, DIA, memoriaPersistente } from './store.js';
import { audioEnabled, transcribir } from './audio.js';
import { probarSandbox } from './minihotel.js';

const app = express();
const PORT = process.env.PORT || 3000;
const VERIFY_TOKEN = process.env.WEBHOOK_VERIFY_TOKEN;
const APP_SECRET = process.env.META_APP_SECRET;

// Guardamos el cuerpo "crudo" para poder verificar la firma de Meta.
app.use(express.json({ verify: (req, _res, buf) => { req.rawBody = buf; } }));
app.use(express.urlencoded({ extended: false }));

// Chats que tomó una persona (el bot no responde) y preguntas esperando respuesta de Sofía.
// Estado guardado en la memoria persistente (sobrevive a reinicios).
const enModoHumano = async (from) => Boolean(await leer(`humano:${from}`));
async function ponerModoHumano(from) {
  await guardar(`humano:${from}`, true, DIA);
  const lista = new Set((await leer('humanos', [])) || []);
  lista.add(from);
  await guardar('humanos', [...lista], 2 * DIA);
}
const leerPendientes = async () => (await leer('pendientes', [])) || [];
const guardarPendientes = (p) => guardar('pendientes', p, 14 * DIA);
const ultimos4 = (n) => String(n).slice(-4);

// Página simple para comprobar que el servidor está vivo.
// Mantener el servidor despierto: el plan gratis de Render se duerme a los 15 min sin visitas
// y el primer mensaje tarda ~1 minuto. Se visita a sí mismo cada 10 minutos.
const URL_PUBLICA = process.env.RENDER_EXTERNAL_URL || process.env.PUBLIC_URL;
if (URL_PUBLICA) setInterval(() => fetch(URL_PUBLICA).catch(() => {}), 10 * 60 * 1000);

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
const ultimoMensaje = new Map(); // teléfono -> id del último mensaje recibido (para "escribiendo...")
const escribiendo = (from) => (ultimoMensaje.get(from) ? typing(ultimoMensaje.get(from)).catch(() => {}) : null);
// Pausa como de persona escribiendo: más larga cuanto más largo el mensaje (entre 1,5 y 6 s).
const pausaEscritura = (texto) => pausa(Math.min(6000, 1500 + String(texto).length * 12));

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
          ultimoMensaje.set(from, msg.id);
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
            const id = ((await leer('proximoId', 1)) || 1);
            await guardar('proximoId', id + 1);
            const pendientes = await leerPendientes();
            pendientes.push({ id, huesped: from, nombre: name, pregunta: a.texto });
            await guardarPendientes(pendientes);
            await enviarSmsAdmin(
              `Zaria Bot ❓ #${id} ${quien} pregunta: ${a.texto}\nRespondé este mensaje con la respuesta tal cual se la mando al huésped.` +
              (pendientes.length > 1 ? ` Si hay varias, empezá con #${id}.` : '')
            );
          } else if (a.tipo === 'DERIVAR') {
            await ponerModoHumano(from);
            await enviarSmsAdmin(
              `Zaria Bot ⚠️ Necesita una persona: ${quien}. Motivo: ${a.texto}. Escribile vos por WhatsApp. ` +
              `El bot dejó de responderle por 24 h. Para que vuelva a responder mandá: LIBERAR ${ultimos4(from)}`
            );
          }
        }
}

// Una cola por chat: los mensajes de un mismo huésped se procesan de a uno, en orden.
const colas = new Map();
function enCola(from, tarea) {
  const previa = colas.get(from) || Promise.resolve();
  const nueva = previa.then(tarea).catch((e) => console.error(e.message));
  colas.set(from, nueva);
  nueva.finally(() => { if (colas.get(from) === nueva) colas.delete(from); });
  return nueva;
}

async function responderIA(from, name, contenido) {
  try {
    await escribiendo(from);
    const { mensajes, acciones } = await aiReply(from, contenido);
    for (let i = 0; i < mensajes.length; i++) {
      if (i > 0) { await escribiendo(from); await pausaEscritura(mensajes[i]); }
      await sendText(from, mensajes[i]);
    }
    await procesarAcciones(from, name, acciones);
  } catch (err) {
    console.error(err.message);
    await sendText(from, 'Dame un minutito y te respondo 🙏');
    await enviarSmsAdmin(`Zaria Bot ⚠️ El bot falló respondiendo a ${name || 'huésped'} (+${from}). Escribile vos. (${err.message.slice(0, 80)})`).catch(() => {});
  }
}

const ESPERA_MS = Number(process.env.ESPERA_MENSAJES_MS || 7000);
const buffers = new Map(); // teléfono -> { textos, timer }
function juntarTexto(from, name, text) {
  const b = buffers.get(from) || { textos: [] };
  b.textos.push(text);
  clearTimeout(b.timer);
  b.timer = setTimeout(() => {
    buffers.delete(from);
    enCola(from, async () => {
      if (await enModoHumano(from)) return;
      await responderIA(from, name, b.textos.join('\n'));
    });
  }, ESPERA_MS);
  buffers.set(from, b);
}

async function handleMessage({ from, name, msg }) {
  const nombre = (name || '').trim().split(/\s+/)[0] || '';
  const hola = nombre ? `¡Hola ${nombre}!` : '¡Hola!';

  if (msg.type === 'text') {
    const text = msg.text.body.trim();
    console.log(`Mensaje de ${from}: ${text}`);

    if (await enModoHumano(from)) {
      console.log(`Chat en modo humano, el bot no responde a ${from}`);
      return;
    }

    if (aiEnabled()) {
      // Junta los mensajes seguidos (la gente manda 3 o 4 de una) y responde una sola vez.
      return juntarTexto(from, name, text);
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

  if ((msg.type === 'image' || msg.type === 'document' || msg.type === 'audio') && await enModoHumano(from)) {
    return console.log(`Chat en modo humano, el bot no responde a ${from}`);
  }

  if (msg.type === 'audio' && aiEnabled() && audioEnabled()) {
    const media = msg.audio;
    return enCola(from, async () => {
      try {
        const { buffer, mimeType } = await downloadMedia(media.id);
        const texto = await transcribir(buffer, mimeType || media.mime_type);
        console.log(`Audio de ${from} transcripto: ${texto}`);
        if (!texto) return sendText(from, 'No llegué a escuchar bien el audio, ¿me lo repetís o me lo escribís? 🙏');
        juntarTexto(from, name, `[mandó un audio, transcripción automática] ${texto}`);
      } catch (err) {
        console.error('No pude transcribir el audio:', err.message);
        await sendText(from, 'Ahora no puedo escuchar el audio, ¿me lo escribís? 🙏');
      }
    });
  }

  if ((msg.type === 'image' || msg.type === 'document') && aiEnabled()) {
    const media = msg[msg.type];
    console.log(`Archivo recibido de ${from}: ${media.mime_type}`);
    return enCola(from, async () => {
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
        if (!bloque) return sendText(from, '¡Recibido! ¿Me lo mandás como foto o PDF así lo puedo ver? 🙏');
        const { titular, fuente } = await titularDe(from);
        const analisis = await analizarDocumento(bloque, { from, titular, titularFuente: fuente });
        const texto = `[SISTEMA — análisis del archivo que mandó el huésped, él no lo ve]\n${analisis}` +
          (media.caption ? `\nEl huésped escribió junto al archivo: "${media.caption}"` : '');
        await responderIA(from, name, texto);
      } catch (err) {
        console.error('No pude leer el archivo:', err.message);
        await sendText(from, '¡Recibido! Lo reviso y te confirmo 🙌');
        await enviarSmsAdmin(`Zaria Bot ⚠️ No pude leer un archivo de ${name || 'huésped'} (+${from}). Revisalo vos.`).catch(() => {});
      }
    });
  }

  if (msg.type === 'image' || msg.type === 'document') {
    console.log(`Archivo recibido de ${from}: ${msg[msg.type].id}`);
    return sendText(from, '¡Recibido! Lo reviso y te confirmo 🙌');
  }

  if (msg.type === 'audio') {
    return sendText(from, 'Perdón, ahora no puedo escuchar audios, ¿me lo escribís? 🙏');
  }

  return sendText(from, `${hola} ¿En qué te puedo ayudar?`);
}

// 4) Respuestas de Sofía (por SMS o por Telegram).
async function respuestaAdmin(texto, responder) {
  texto = String(texto || '').trim();
  const liberar = texto.match(/^liberar\s*(\d{4})?/i);
  if (liberar) {
    const lista = (await leer('humanos', [])) || [];
    const quedan = [];
    for (const tel of lista) {
      if (!liberar[1] || tel.endsWith(liberar[1])) await borrar(`humano:${tel}`);
      else quedan.push(tel);
    }
    await guardar('humanos', quedan, 2 * DIA);
    return responder('Listo, el bot vuelve a responder ✅');
  }
  if (/^(estado|pendientes)$/i.test(texto)) {
    const p = await leerPendientes();
    return responder(p.length ? `Preguntas pendientes:\n${p.map((x) => `#${x.id} ${x.nombre || ''} (+${x.huesped}): ${x.pregunta}`).join('\n')}` : 'No hay preguntas pendientes 👍');
  }

  const pendientes = await leerPendientes();
  const conId = texto.match(/^#(\d+)\s+([\s\S]+)/);
  const idx = conId ? pendientes.findIndex((p) => p.id === Number(conId[1])) : 0;
  const respuesta = conId ? conId[2].trim() : texto;
  const p = pendientes[idx];
  if (!p) return responder('No tengo preguntas pendientes 👍 (para liberar un chat mandá: LIBERAR y los últimos 4 números)');
  pendientes.splice(idx, 1);
  await guardarPendientes(pendientes);
  try {
    await sendText(p.huesped, respuesta);
    await agregarTurnoBot(p.huesped, respuesta);
    await agregarAprendido(p.pregunta, respuesta);
    await responder(pendientes.length ? `Enviado ✅ Quedan ${pendientes.length}. Próxima: #${pendientes[0].id} ${pendientes[0].pregunta}` : 'Enviado ✅');
  } catch (err) {
    console.error(err.message);
    await responder(`No pude mandarle la respuesta al huésped (+${p.huesped}). Escribile vos por WhatsApp.`);
  }
}

app.post('/sms', async (req, res) => {
  res.type('text/xml').send('<Response></Response>');
  if (!esDeTwilio(req)) return console.warn('SMS rechazado: firma de Twilio inválida');
  if (!esAdmin(req.body.From)) return console.warn('SMS de un número que no es el de Sofía');
  await respuestaAdmin(req.body.Body, (t) => enviarSmsAdmin(t));
});

app.post('/telegram/:secreto', async (req, res) => {
  res.sendStatus(200);
  if (!telegramEnabled() || req.params.secreto !== telegramSecreto()) return;
  const m = req.body?.message;
  if (!m?.text) return;
  const chat = String(m.chat.id);
  if (/^\/start/.test(m.text)) {
    if (await registrarAdminTelegram(chat)) return enviarTelegram('¡Listo! Desde ahora te aviso por acá cuando el bot necesite ayuda ✅\nRespondé mis mensajes para contestarle al huésped. Comandos: PENDIENTES, LIBERAR 1234.', chat);
  }
  if (String(await chatAdminTelegram()) !== chat) return enviarTelegram('Este bot es privado.', chat);
  await respuestaAdmin(m.text, (t) => enviarTelegram(t, chat));
});

// Simulador de conversaciones para probar el bot sin WhatsApp (protegido con clave; no manda nada a nadie).
const SIM_HASH = 'c138da790705deffa2caa830487fc33cc4d9bed742b43b2028b803702036f758';
app.post('/simular', async (req, res) => {
  const clave = crypto.createHash('sha256').update(String(req.get('x-sim-token') || '')).digest('hex');
  if (clave !== SIM_HASH) return res.sendStatus(404);
  const { telefono = '5490000000001', mensaje, reiniciar } = req.body || {};
  const tel = String(telefono).replace(/\D/g, '');
  if (!/^\d{8,15}$/.test(tel) || !tel.includes('00000')) return res.status(400).json({ error: 'usá un teléfono de prueba que contenga 00000' });
  if (reiniciar) { await borrar(`hist:${tel}`); await borrar(`titular:${tel}`); await borrar(`docs:${tel}`); await borrar(`humano:${tel}`); }
  if (!mensaje) return res.json({ ok: true });
  try {
    const r = await aiReply(tel, String(mensaje));
    res.json(r);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.get('/estado', async (_req, res) => {
  res.json({
    ok: true,
    memoria: memoriaPersistente() ? 'persistente (Upstash)' : 'temporal (se borra al reiniciar)',
    audios: audioEnabled() ? 'sí' : 'no (falta GROQ_API_KEY)',
    avisos: telegramEnabled() ? ((await chatAdminTelegram()) ? 'Telegram' : 'Telegram (falta mandar /start)') : 'sin Telegram',
  });
});

app.listen(PORT, () => {
  console.log(`Servidor escuchando en el puerto ${PORT}`);
  configurarWebhookTelegram(URL_PUBLICA).catch((e) => console.error(e.message));
});
