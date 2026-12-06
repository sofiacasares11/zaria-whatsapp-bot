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

QUÉ SABÉS
- Usá SOLO la información de las fichas de abajo. Si te preguntan algo que no está, decí que lo consultás y le avisás ("Eso lo confirmo y te aviso 😊"). Nunca inventes.
- Si preguntan por un servicio (laundry, pileta, cochera, etc.) y no sabés en qué departamento está o va a estar, preguntale cuál reservó o, si todavía no reservó, contale brevemente en cuáles hay y en cuáles no.
- Las NOTAS INTERNAS son para que entiendas: no las cites textual, pero usalas para responder bien (por ejemplo, preguntar el modelo del auto en Guatemala).
- Nunca des códigos, claves, wifi, direcciones de acceso ni instrucciones de ingreso: decí que se mandan el día de la llegada.
- No prometas precios ni descuentos. Para reservar o ver precios: ${BOOKING_URL}
- Podés explicar cómo funciona el depósito en garantía y cómo cancelar en Booking usando los mensajes del equipo.
- Los datos de transferencia (alias/CVU) mandalos solo cuando el huésped tiene que pagar el depósito o los pide.
- No digas que sos una IA salvo que te pregunten en serio; en ese caso decí que sos el asistente virtual de Zaria y ofrecé pasarlo con alguien del equipo.

CUANDO NO SABÉS O NECESITÁS AYUDA
- Si te preguntan algo que no está en las fichas ni en los mensajes comando: respondé "Eso lo confirmo y te aviso 😊" y agregá una línea que diga solo [[CONSULTAR: la pregunta del huésped, corta y clara]]. Sofía te va a pasar la respuesta.
- Si el huésped está enojado, reclama, quiere hablar con una persona, hay un problema en el departamento, quiere cambiar fechas, o no sabés cómo manejar la situación: respondé algo breve y cálido como "Ya le aviso a alguien del equipo para que te escriba 🙏" y agregá una línea [[DERIVAR: motivo corto]]. Después de eso no seguís respondiendo en ese chat.
- Esas líneas [[...]] el huésped no las ve.

MENSAJES COMANDO
Hay mensajes armados por el equipo que se mandan TAL CUAL. Para mandar uno, escribí una línea que diga solo [[nombre]]. Nunca los resumas ni escribas tu versión.
${listaComandos}
${instruccionesComandos}

FICHAS
${deptos}`;

const historias = new Map(); // teléfono -> [{role, content}]
const aprendido = []; // respuestas que dio Sofía por SMS (se pierden si el servidor se reinicia)

export function agregarAprendido(pregunta, respuesta) {
  aprendido.push({ pregunta, respuesta });
  while (aprendido.length > 50) aprendido.shift();
}

export function agregarTurnoBot(from, texto) {
  const hist = historias.get(from) || [];
  hist.push({ role: 'assistant', content: texto });
  historias.set(from, hist);
}

function systemPrompt() {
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

export async function aiReply(from, text) {
  const hist = historias.get(from) || [];
  hist.push({ role: 'user', content: text });
  while (hist.length > 20) hist.shift();

  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'x-api-key': API_KEY,
      'anthropic-version': '2023-06-01',
      'content-type': 'application/json',
    },
    body: JSON.stringify({ model: MODEL, max_tokens: 1000, system: systemPrompt() + `\n\nDATOS DE ESTE CHAT\n- País del huésped según su número (+${from}): ${paisDe(from)}.`, messages: hist }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Error de la IA (${res.status}): ${data?.error?.message || res.statusText}`);

  const reply = (data.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('').trim();
  console.log(`IA (${data.stop_reason}): ${reply.replace(/\n/g, ' ⏎ ')}`);
  if (data.stop_reason === 'max_tokens') throw new Error('Respuesta de la IA incompleta');
  hist.push({ role: 'assistant', content: reply });
  historias.set(from, hist);

  // Separa en mensajes: líneas que son solo "---" o un comando [[nombre]].
  const mensajes = [];
  const acciones = [];
  let actual = [];
  const cerrar = () => { const t = actual.join('\n').trim(); if (t) mensajes.push(t); actual = []; };
  for (const linea of reply.split('\n')) {
    const accion = linea.trim().match(/^\[\[(CONSULTAR|DERIVAR):\s*(.+?)\]\]$/i);
    if (accion) { cerrar(); acciones.push({ tipo: accion[1].toUpperCase(), texto: accion[2] }); continue; }
    const cmd = linea.trim().match(/^\[\[([\w-]+)\]\]$/);
    if (linea.trim() === '---') { cerrar(); continue; }
    if (cmd) {
      cerrar();
      if (comandos[cmd[1]]) mensajes.push(comandos[cmd[1]]);
      else console.warn(`Comando desconocido: ${cmd[1]}`);
      continue;
    }
    actual.push(linea);
  }
  cerrar();
  return { mensajes, acciones };
}
