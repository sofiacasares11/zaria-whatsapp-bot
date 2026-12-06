// Lectura de comprobantes y DNIs: la IA solo EXTRAE los datos; las reglas (monto, destinatario,
// nombre del titular, comprobante repetido) las chequea el código, para que no dependan del criterio de la IA.
const API_KEY = process.env.ANTHROPIC_API_KEY;
const MODEL = process.env.ANTHROPIC_MODEL || 'claude-sonnet-5-5';

const MONTO_ARS = Number(process.env.DEPOSITO_ARS || 70000);
const MONTO_USD = Number(process.env.DEPOSITO_USD || 60);
// Destinatarios válidos del depósito (nombres y alias/CVU). Se comparan sin tildes ni mayúsculas.
const DESTINATARIOS = [
  { cuenta: 'Sofía Inés Casares (AstroPay)', claves: ['sofia ines casares', 'sofia casares', '47070416.astropay', '47070416'] },
  { cuenta: 'Luciana Bilbao (Prex)', claves: ['luciana bilbao', '25251660.prex', '0000013000032324276432'] },
  { cuenta: 'Stripe (Zaria Rentals)', claves: ['zaria', 'stripe'] },
];

const PROMPT = `Sos un lector de documentos. Mirá la imagen o PDF y devolvé SOLO un JSON, sin texto antes ni después, con esta forma:
{"tipo":"comprobante|dni|pasaporte|formulario|otro","legible":true,
 "monto":numero o null,"moneda":"ARS|USD|UYU|otra|null","destinatario":"nombre del que RECIBE la plata o null",
 "destinatario_cuenta":"alias, CVU o CBU del que recibe, o null","ordenante":"nombre del que PAGA o null",
 "fecha":"AAAA-MM-DD o null","numero_operacion":"código de operación/transacción o null","medio":"banco o app o null",
 "nombre_completo":"nombre y apellido tal como figuran en el DNI/pasaporte, o null","vencido":true/false/null,
 "descripcion":"qué es, en pocas palabras, si es otro"}
Reglas:
- Copiá los datos tal como se ven. Si algo no se lee con seguridad, poné null. No adivines.
- "monto": número sin separadores de miles (70.000,00 -> 70000).
- "legible": false si la foto está borrosa, cortada o no se pueden leer los datos importantes.
- Para DNI/pasaporte NO copies domicilio, número de documento ni fecha de nacimiento.
- Si es una captura de un formulario completado/firmado, tipo "formulario".`;

const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9.\s]/g, ' ').replace(/\s+/g, ' ').trim();
const tokens = (s) => norm(s).replace(/\./g, ' ').split(' ').filter((t) => t.length > 1);

// ¿Es la misma persona? Compara palabras del nombre sin importar orden ni tildes.
export function mismoNombre(a, b) {
  const ta = new Set(tokens(a));
  const tb = tokens(b);
  if (!ta.size || !tb.length) return false;
  const comunes = tb.filter((t) => ta.has(t)).length;
  return comunes >= Math.min(2, ta.size, tb.length);
}

async function extraer(bloque) {
  for (let intento = 0; intento < 3; intento++) {
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'x-api-key': API_KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
      body: JSON.stringify({ model: MODEL, max_tokens: 600, temperature: 0, messages: [{ role: 'user', content: [bloque, { type: 'text', text: PROMPT }] }] }),
    });
    const data = await res.json().catch(() => ({}));
    if ([429, 500, 529].includes(res.status)) { await new Promise((r) => setTimeout(r, 2000 * (intento + 1))); continue; }
    if (!res.ok) throw new Error(`Lectura de documento (${res.status}): ${data?.error?.message || ''}`);
    const txt = (data.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('');
    const json = txt.slice(txt.indexOf('{'), txt.lastIndexOf('}') + 1);
    return JSON.parse(json);
  }
  throw new Error('La IA está saturada, no se pudo leer el documento');
}

const docsPorChat = new Map(); // teléfono -> { coincide: bool, noCoinciden: n }
const operacionesVistas = new Map(); // numero_operacion -> teléfono (se pierde si el servidor se reinicia)

// Devuelve un texto para la IA de la conversación (el huésped no lo ve).
export async function analizarDocumento(bloque, { from, titular, titularFuente }) {
  const d = await extraer(bloque);
  console.log(`Documento de ${from}: ${JSON.stringify({ ...d, nombre_completo: d.nombre_completo ? '(oculto)' : null })}`);

  if (d.legible === false) {
    return 'ARCHIVO ILEGIBLE: no se leen bien los datos. Pedile amablemente una foto más clara y completa (sin cortes, con buena luz).';
  }

  if (d.tipo === 'comprobante') {
    const problemas = [];
    const usd = String(d.moneda || '').toUpperCase() === 'USD';
    const montoOk = d.monto != null && (usd ? Math.abs(d.monto - MONTO_USD) < 0.01 : Math.abs(d.monto - MONTO_ARS) < 0.01);
    if (!montoOk) problemas.push(`el monto es ${d.monto ?? 'ilegible'} ${d.moneda || ''} y debería ser $${MONTO_ARS.toLocaleString('es-AR')} ARS o USD ${MONTO_USD}`);
    const textoDest = `${d.destinatario || ''} ${d.destinatario_cuenta || ''}`;
    const dest = DESTINATARIOS.find((x) => x.claves.some((k) => norm(textoDest).includes(norm(k))) || mismoNombre(x.claves[0], d.destinatario));
    if (!dest) problemas.push(`el destinatario es "${textoDest.trim() || 'ilegible'}" y no es una de nuestras cuentas`);
    if (d.fecha) {
      const dias = (Date.now() - new Date(`${d.fecha}T12:00:00-03:00`).getTime()) / 86_400_000;
      if (dias > 5) problemas.push(`la fecha del comprobante (${d.fecha}) es de hace más de 5 días`);
      if (dias < -1) problemas.push(`la fecha del comprobante (${d.fecha}) es futura`);
    }
    if (d.numero_operacion) {
      const clave = norm(d.numero_operacion);
      const previo = operacionesVistas.get(clave);
      if (previo && previo !== from) problemas.push(`ese número de operación ya lo mandó otro número (+${previo}): posible comprobante reutilizado`);
      operacionesVistas.set(clave, from);
    }
    if (problemas.length) {
      return `COMPROBANTE NO VÁLIDO: ${problemas.join('; ')}. NO lo des por pagado. Decí "Gracias, lo estamos verificando 😊" y escribí [[DERIVAR: comprobante no coincide: ${problemas.join('; ')}]].`;
    }
    return `COMPROBANTE VÁLIDO: ${d.monto} ${d.moneda || 'ARS'} a ${dest.cuenta}, fecha ${d.fecha || 's/d'}, operación ${d.numero_operacion || 's/d'}, paga ${d.ordenante || 's/d'}. Seguí con [[comprobante_recibido]] (o [[confirmacion_completa]] si ya mandó formulario y DNIs).`;
  }

  if (d.tipo === 'dni' || d.tipo === 'pasaporte') {
    const doc = d.tipo === 'dni' ? 'DNI' : 'pasaporte';
    if (!d.nombre_completo) return `${doc.toUpperCase()} sin nombre legible: pedile una foto más clara del frente del ${doc}.`;
    if (!titular) {
      return `${doc.toUpperCase()} de ${d.nombre_completo}. Todavía no sabemos a nombre de quién está la reserva: preguntale el titular antes de seguir. No repitas datos del documento.`;
    }
    const venc = d.vencido ? ` Ojo: el ${doc} parece vencido.` : '';
    const est = docsPorChat.get(from) || { coincide: false, noCoinciden: 0 };
    docsPorChat.set(from, est);
    if (mismoNombre(titular, d.nombre_completo)) {
      est.coincide = true;
      return `${doc.toUpperCase()} OK: ${d.nombre_completo} coincide con el titular (${titular}).${venc} Agradecé y seguí con lo que falte.`;
    }
    if (est.coincide) {
      return `${doc.toUpperCase()} de un acompañante (${d.nombre_completo}). Ya tenemos el del titular, está todo bien.${venc} Agradecé y seguí.`;
    }
    est.noCoinciden++;
    const fuenteTxt = titularFuente === 'huesped' ? 'según lo que dijo el huésped' : 'según Minihotel';
    if (est.noCoinciden >= 3) {
      return `${doc.toUpperCase()} de ${d.nombre_completo}. Ya van ${est.noCoinciden} documentos y NINGUNO es del titular (${titular}, ${fuenteTxt}). Puede ser estafa: no confirmes nada, decí "Gracias, lo estamos revisando 😊" y [[DERIVAR: posible estafa, ningún documento coincide con el titular ${titular}]].${venc}`;
    }
    return `${doc.toUpperCase()} de ${d.nombre_completo}: no es el titular (${titular}, ${fuenteTxt}), puede ser un acompañante. Agradecé y pedile también el DNI o pasaporte de ${titular}, que es obligatorio. ` +
      `Si dice que el titular no viene o no lo puede mandar, no confirmes nada y [[DERIVAR: el titular ${titular} no manda su documento, posible estafa]].${venc}`;
  }

  if (d.tipo === 'formulario') return 'FORMULARIO completado/firmado recibido. Tomalo como formulario completo.';
  return `OTRO ARCHIVO: ${d.descripcion || 'no es comprobante, DNI ni formulario'}. Respondé según corresponda.`;
}
