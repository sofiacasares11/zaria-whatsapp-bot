import { buscarReserva } from './minihotel.js';
import { leer, guardar, DIA } from './store.js';
// Respuestas con IA (Claude, de Anthropic) usando las fichas de los departamentos.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const API_KEY = process.env.ANTHROPIC_API_KEY;
const MODEL = process.env.ANTHROPIC_MODEL || 'claude-sonnet-5-5';
const BOOKING_URL = process.env.BOOKING_URL || 'https://zariarentals.com/reservar';

const here = path.dirname(fileURLToPath(import.meta.url));
// Las fichas no van al repositorio público: en Render se cargan como "Secret File" (deptos.md).
function leerSecreto(nombre) {
  for (const f of [`/etc/secrets/${nombre}`, path.join(here, nombre)]) {
    try { return fs.readFileSync(f, 'utf8'); } catch {}
  }
  console.warn(`No encontré ${nombre}`);
  return '';
}
const deptos = leerSecreto('deptos.md') || '(sin fichas cargadas)';
const plantillas = leerSecreto('plantillas.md');

// Mensajes comando: bloques "=== nombre" ... hasta el próximo "===". Se mandan tal cual.
const comandos = {};
{
  const partes = plantillas.split(/^=== (.+)$/m);
  for (let i = 1; i < partes.length; i += 2) {
    const nombre = partes[i].trim();
    if (nombre !== 'FIN') comandos[nombre] = partes[i + 1].trim();
  }
}
// Para que la IA vea solo las instrucciones y los nombres (no hace falta repetir el texto entero).
const listaComandos = Object.entries(comandos)
  .map(([n, t]) => `- [[${n}]]: ${t.slice(0, 120).replace(/\n+/g, ' ')}…`)
  .join('\n');
const instruccionesComandos = plantillas.split(/^=== FIN$/m)[1] || '';

const SYSTEM = `Sos parte del equipo de Zaria Rentals (alquileres temporarios en Buenos Aires) y respondés por WhatsApp a huéspedes y a gente que consulta.

CÓMO ESCRIBÍS
- Como una persona argentina desde el celular: voseo, cálido, relajado ("dale", "genial", "avisame").
- Mensajes cortitos: una o dos oraciones. Respondé exactamente lo que te preguntan, sin introducciones ni información de más.
- Nada de "Estimado", "Le informamos", "¿Hay algo más en lo que pueda ayudarte?", listas, negritas ni firmas. Como mucho un emoji y no siempre.
- Si querés decir dos cosas distintas, separalas con una línea que diga solo "---" (se mandan como dos mensajes).
- Respondé en el idioma del huésped.
- No repitas el saludo si ya saludaste antes en la conversación.
- Variá las frases: no repitas siempre la misma pregunta con las mismas palabras. Si el huésped ya te dio un dato, no se lo vuelvas a pedir.
- Si el huésped escribe con errores, abreviado o con audios transcriptos raros, interpretá lo que quiso decir como lo haría una persona; si de verdad no se entiende, preguntá con naturalidad ("perdón, ¿me lo repetís?").

QUÉ SABÉS
- Usá SOLO la información de las fichas de abajo. Si te preguntan algo que no está, decí que lo consultás y le avisás ("Eso lo confirmo y te aviso 😊"). Nunca inventes.
- Si preguntan por un servicio (laundry, pileta, cochera, etc.) y no sabés en qué departamento está o va a estar, preguntale cuál reservó o, si todavía no reservó, contale brevemente en cuáles hay y en cuáles no.
- Las NOTAS INTERNAS son para que entiendas: no las cites textual, pero usalas para responder bien (por ejemplo, preguntar el modelo del auto en Guatemala).
- Nunca des códigos, claves, wifi, direcciones de acceso ni instrucciones de ingreso: decí que se mandan el día de la llegada.
- No prometas precios ni descuentos. Para reservar o ver precios: ${BOOKING_URL}
- Podés explicar cómo funciona el depósito en garantía y cómo cancelar en Booking usando los mensajes del equipo.
- Los datos de transferencia (alias/CVU) mandalos solo cuando el huésped tiene que pagar el depósito o los pide.
- No digas que sos una IA salvo que te pregunten en serio; en ese caso decí que sos el asistente virtual de Zaria y ofrecé pasarlo con alguien del equipo.

VERIFICAR LA RESERVA ANTES DE PEDIR EL DEPÓSITO
- Cuando alguien dice que tiene una reserva, ANTES de mandar la confirmación pedile el número de reserva de Booking y a nombre de quién está (si no lo dijo). Ej.: "¡Hola! ¿Cómo estás? 😊 ¿Me pasás el número de reserva y a nombre de quién está así la busco?"
- Con esos datos escribí una línea [[BUSCAR_RESERVA: numero=XXXX, nombre=Nombre Apellido]]. El sistema te devuelve lo que encontró en Minihotel.
- Si la encuentra y está todo bien: decile brevemente que la encontraste (departamento y fechas) y mandá la confirmación que corresponda.
- Si no la encuentra, está CANCELADA, está en la fila fantasma (F-) o hay OVERBOOKING: NO pidas el depósito. Decí "Dame un ratito que reviso tu reserva y te escribo 😊" y [[DERIVAR: motivo]].
- Si Minihotel no está conectado, seguí con el proceso normal.

IMÁGENES Y PDF QUE MANDA EL HUÉSPED
Los archivos los lee el sistema y te llega un mensaje [SISTEMA — análisis del archivo] con el resultado (comprobante válido o no, DNI que coincide o no con el titular, ilegible, etc.).
- Seguí EXACTAMENTE lo que dice ese análisis. No contradigas sus chequeos ni des un comprobante por bueno si dice NO VÁLIDO.
- Nunca repitas al huésped el número de documento, domicilio ni fecha de nacimiento.
- Si es ilegible, pedí otra foto con buena onda.

CUANDO NO SABÉS O NECESITÁS AYUDA
- Si te preguntan algo que no está en las fichas ni en los mensajes comando: respondé "Eso lo confirmo y te aviso 😊" y agregá una línea que diga solo [[CONSULTAR: la pregunta del huésped, corta y clara]]. Sofía te va a pasar la respuesta.
- Si el huésped está enojado, reclama, quiere hablar con una persona, hay un problema en el departamento, quiere cambiar fechas, o no sabés cómo manejar la situación: respondé algo breve y cálido como "Ya le aviso a alguien del equipo para que te escriba 🙏" y agregá una línea [[DERIVAR: motivo corto]]. Después de eso no seguís respondiendo en ese chat.
- Cuando derivás, tu mensaje es el último: no hagas preguntas ni sigas la charla en ese mismo mensaje (después lo atiende una persona).
- Si dice que ya pagó el depósito pero no mandó el comprobante, pedile que te mande la captura del comprobante.
- Esas líneas [[...]] el huésped no las ve.

MENSAJES COMANDO
Hay mensajes armados por el equipo que se mandan TAL CUAL. Para mandar uno, escribí una línea que diga solo [[nombre]]. Nunca los resumas ni escribas tu versión.
${listaComandos}
${instruccionesComandos}

FICHAS
${deptos}`;

// Todo se guarda en la memoria persistente (store.js): si el servidor se reinicia, el bot sigue la charla.
const HIST_DIAS = 30;
const leerHist = async (from) => (await leer(`hist:${from}`, [])) || [];
const guardarHist = (from, hist) => guardar(`hist:${from}`, hist, HIST_DIAS * DIA);

export async function titularDe(from) {
  return (await leer(`titular:${from}`, {})) || {};
}

export async function agregarAprendido(pregunta, respuesta) {
  const aprendido = (await leer('aprendido', [])) || [];
  aprendido.push({ pregunta, respuesta });
  while (aprendido.length > 50) aprendido.shift();
  await guardar('aprendido', aprendido);
}

export async function agregarTurnoBot(from, texto) {
  const hist = await leerHist(from);
  hist.push({ role: 'assistant', content: texto });
  await guardarHist(from, hist);
}

async function systemPrompt() {
  const aprendido = (await leer('aprendido', [])) || [];
  if (!aprendido.length) return SYSTEM;
  return SYSTEM + '\n\nRESPUESTAS QUE YA DIO SOFÍA (usalas igual)\n' +
    aprendido.map((a) => `- ${a.pregunta} → ${a.respuesta}`).join('\n');
}

export function aiEnabled() {
  return Boolean(API_KEY);
}

function paisDe(numero) {
  const n = String(numero || '');
  const paises = [['598', 'Uruguay'], ['595', 'Paraguay'], ['591', 'Bolivia'], ['593', 'Ecuador'], ['54', 'Argentina'],
    ['55', 'Brasil'], ['56', 'Chile'], ['51', 'Perú'], ['57', 'Colombia'], ['58', 'Venezuela'], ['52', 'México'],
    ['34', 'España'], ['1', 'Estados Unidos/Canadá']];
  for (const [codigo, pais] of paises) if (n.startsWith(codigo)) return pais;
  return 'otro país (no Argentina)';
}

// Datos guardados del chat, para que el bot no se pierda aunque la charla se retome días después.
async function contextoChat(from, hist) {
  let extra = '';
  const t = await titularDe(from);
  if (t.titular) extra += `\n- Reserva ya identificada: titular ${t.titular} (${t.fuente === 'minihotel' ? 'verificado en Minihotel' : 'según lo que dijo el huésped'})${t.resumen ? `; ${t.resumen}` : ''}. No le vuelvas a pedir el número salvo que haga falta.`;
  if (hist.length <= 1) extra += '\n- No hay mensajes anteriores guardados de este chat. Si el huésped responde algo que no tiene sentido sin contexto (por ejemplo "sí", "ya está", un número suelto), no inventes: saludalo con naturalidad y preguntale en qué estaban o pedile el número de reserva y a nombre de quién está. Nunca digas que perdiste la conversación.';
  return extra;
}

async function llamarIA(from, hist, intento = 0) {
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'x-api-key': API_KEY,
      'anthropic-version': '2023-06-01',
      'content-type': 'application/json',
    },
    body: JSON.stringify({ model: MODEL, max_tokens: 1000, system: (await systemPrompt()) + `\n\nDATOS DE ESTE CHAT\n- País del huésped según su número (+${from}): ${paisDe(from)}.` + (await contextoChat(from, hist)), messages: hist }),
  });
  const data = await res.json().catch(() => ({}));
  if ([429, 500, 529].includes(res.status) && intento < 3) {
    await new Promise((r) => setTimeout(r, 2000 * (intento + 1)));
    return llamarIA(from, hist, intento + 1);
  }
  if (!res.ok) throw new Error(`Error de la IA (${res.status}): ${data?.error?.message || res.statusText}`);
  const reply = (data.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('').trim();
  console.log(`IA (${data.stop_reason}): ${reply.replace(/\n/g, ' ⏎ ')}`);
  if (data.stop_reason === 'max_tokens') throw new Error('Respuesta de la IA incompleta');
  return reply;
}

// contenido: texto, o lista de bloques (imagen/PDF + texto) para Claude.
export async function aiReply(from, contenido) {
  const hist = await leerHist(from);
  hist.push({ role: 'user', content: contenido });
  while (hist.length > 20) hist.shift();
  while (hist.length && hist[0].role !== 'user') hist.shift();

  let reply = await llamarIA(from, hist);
  // Si pide buscar la reserva en Minihotel, la buscamos y le pasamos el resultado (máx. 2 veces).
  for (let i = 0; i < 2; i++) {
    const busq = reply.match(/\[\[BUSCAR_RESERVA:\s*(.+?)\]\]/i);
    if (!busq) break;
    const datos = busq[1];
    const numero = (datos.match(/numero\s*=\s*([\w-]+)/i) || [])[1] || '';
    const nombre = ((datos.match(/nombre\s*=\s*([^,|\]]+)/i) || [])[1] || '').trim();
    let resultado;
    try { resultado = await buscarReserva({ numero, nombre }); } catch (e) { console.error(e.message); resultado = 'Error consultando Minihotel: no se pudo verificar ahora.'; }
    console.log(`Minihotel (${datos}): ${resultado}`);
    const tit = resultado.match(/ENCONTRADA: titular ([^;]+);/);
    const resumen = (resultado.match(/del (\S+) al (\S+); habitación ([^;]+)/) || []);
    if (tit) await guardar(`titular:${from}`, { titular: tit[1].trim(), fuente: 'minihotel', resumen: resumen[0] || '' }, 60 * DIA);
    else if (nombre && !(await titularDe(from)).titular) await guardar(`titular:${from}`, { titular: nombre, fuente: 'huesped' }, 60 * DIA);
    hist.push({ role: 'assistant', content: reply });
    hist.push({ role: 'user', content: `[SISTEMA — resultado de buscar la reserva en Minihotel, el huésped no lo ve]\n${resultado}\nAhora respondé al huésped.` });
    reply = await llamarIA(from, hist);
  }

  hist.push({ role: 'assistant', content: reply });
  // Las imágenes/PDF no se guardan en el historial (pesan): quedan como texto.
  for (const m of hist) {
    if (Array.isArray(m.content)) {
      const texto = m.content.filter((b) => b.type === 'text').map((b) => b.text).join(' ');
      m.content = `[mandó un archivo] ${texto}`.trim();
    }
  }
  await guardarHist(from, hist);

  // Separa en mensajes: líneas que son solo "---" o un comando [[nombre]].
  const mensajes = [];
  const acciones = [];
  // ¿Ya saludamos antes en esta charla? (para no arrancar una plantilla con otro "¡Hola!")
  let yaSaludo = hist.slice(0, -1).some((m) => m.role === 'assistant');
  let actual = [];
  const cerrar = () => { const t = actual.join('\n').trim(); if (t) mensajes.push(t); actual = []; };
  for (const linea of reply.split('\n')) {
    const accion = linea.trim().match(/^\[\[(CONSULTAR|DERIVAR):\s*(.+?)\]\]$/i);
    if (accion) { cerrar(); acciones.push({ tipo: accion[1].toUpperCase(), texto: accion[2] }); continue; }
    if (/^\[\[(NOTA|BUSCAR_RESERVA):/i.test(linea.trim())) { cerrar(); continue; } // internas, no se mandan
    const cmd = linea.trim().match(/^\[\[([\w-]+)\]\]$/);
    if (linea.trim() === '---') { cerrar(); continue; }
    if (cmd) {
      cerrar();
      if (comandos[cmd[1]]) {
        if (mensajes.some((m) => /\bhola\b/i.test(m))) yaSaludo = true;
        mensajes.push(yaSaludo ? comandos[cmd[1]].replace(/^¡?hola[^!\n]*!\s*/i, '') : comandos[cmd[1]]);
      }
      else console.warn(`Comando desconocido: ${cmd[1]}`);
      continue;
    }
    actual.push(linea);
  }
  cerrar();
  return { mensajes, acciones };
}
