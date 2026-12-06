// Consulta de reservas en Minihotel (GetReservationKey). Solo lectura.
const USER = process.env.MINIHOTEL_USER;
const PASS = process.env.MINIHOTEL_PASS;
const HOTEL = process.env.MINIHOTEL_HOTEL_ID;
const URL_API = process.env.MINIHOTEL_URL || 'https://sandbox.minihotel.cloud/api/Agents/Sci/Reservation/GetReservationKey';

export function minihotelEnabled() {
  return Boolean(USER && PASS && HOTEL);
}

const esc = (v) => String(v ?? '').replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' }[c]));
const attr = (tag, name) => (tag.match(new RegExp(`\\b${name}="([^"]*)"`, 'i')) || [])[1] || '';

async function consultar(extra) {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<GetReservationKey>
<Authentication username="${esc(USER)}" password="${esc(PASS)}" />
<Hotel id="${esc(HOTEL)}" />
${extra}
</GetReservationKey>`;
  const res = await fetch(URL_API, { method: 'POST', headers: { 'Content-Type': 'application/xml' }, body: xml });
  const txt = await res.text();
  if (!res.ok) throw new Error(`Minihotel ${res.status}: ${txt.slice(0, 200)}`);
  return parsear(txt);
}

function parsear(xml) {
  const reservas = [];
  for (const b of xml.match(/<Booking\b[\s\S]*?<\/Booking>/gi) || []) {
    const cab = b.match(/<Booking\b[^>]*>/i)[0];
    const room = (b.match(/<RoomStay\b[^>]*>/i) || [''])[0];
    const nombre = (b.match(/<PrimaryGuest>[\s\S]*?<Name\b[^>]*>/i) || [''])[0];
    const ts = (b.match(/<Timespan\b[^>]*>/i) || [''])[0];
    const gc = (b.match(/<ResGlobalInfo>[\s\S]*?<GuestCount\b[^>]*>/i) || b.match(/<GuestCount\b[^>]*>/i) || [''])[0];
    const tot = (b.match(/<ResGlobalInfo>[\s\S]*?<Total\b[^>]*>/i) || [''])[0];
    reservas.push({
      id: attr(cab, 'Minihotel_reservation_id'),
      numeroOta: attr(cab, 'Portal_reservation_id'),
      estado: attr(cab, 'Status'),
      habitacion: attr(room, 'roomNumber'),
      tipo: attr(room, 'roomTypeName'),
      nombre: `${attr(nombre, 'givenName') || attr(nombre, 'giveName')} ${attr(nombre, 'surname')}`.trim(),
      llegada: attr(ts, 'arrival'),
      salida: attr(ts, 'departure'),
      adultos: attr(gc, 'adult'),
      menores: Number(attr(gc, 'child') || 0) + Number(attr(gc, 'baby') || 0),
      total: `${attr(tot, 'AmountAfterTaxes')} ${attr(tot, 'CurrencyCode')}`.trim(),
    });
  }
  return reservas;
}

// dd/MM/yyyy -> Date
const fecha = (s) => { const [d, m, y] = String(s).split('/'); return new Date(`${y}-${m}-${d}T00:00:00Z`); };
const iso = (d) => d.toISOString().slice(0, 10);

// Busca una reserva por número de Booking o por nombre, y chequea si hay otra reserva en la misma
// habitación y fechas (overbooking). Devuelve un texto para la IA.
export async function buscarReserva({ numero, nombre }) {
  if (!minihotelEnabled()) {
    return 'Minihotel todavía no está conectado: no se puede verificar. Seguí con el proceso normal y anotá el número y el nombre con [[NOTA: ...]].';
  }
  let encontradas = [];
  const num = String(numero || '').replace(/\D/g, '');
  if (num) encontradas = await consultar(`<BookingSearch ReservationNumber="${esc(num)}" />`);
  if (!encontradas.length && nombre) {
    const partes = String(nombre).trim().split(/\s+/);
    const apellido = partes.pop();
    encontradas = await consultar(`<BookingSearch Surname="${esc(apellido)}" />`);
    const nombre1 = (partes[0] || '').toLowerCase();
    if (nombre1) encontradas = encontradas.filter((r) => r.nombre.toLowerCase().includes(nombre1));
  }
  encontradas = encontradas.filter((r) => r.estado !== 'CL' || encontradas.length === 1);
  if (!encontradas.length) return 'NO ENCONTRADA en Minihotel con esos datos.';
  if (encontradas.length > 1 && !num) {
    return 'Hay varias reservas con ese nombre:\n' + encontradas.map((r) => `- ${r.nombre}, ${r.llegada} a ${r.salida}, nº ${r.numeroOta || r.id}`).join('\n') +
      '\nPedile el número de reserva de Booking para saber cuál es.';
  }
  const r = encontradas[0];
  let resultado = `ENCONTRADA: titular ${r.nombre}; estado ${r.estado}${r.estado === 'CL' ? ' (CANCELADA)' : ''}; ` +
    `del ${r.llegada} al ${r.salida}; habitación ${r.habitacion} (${r.tipo}); ${r.adultos} adultos, ${r.menores} menores; total ${r.total}; nº Booking ${r.numeroOta || '-'}.`;

  if (/^F-/i.test(r.habitacion)) resultado += ' ⚠️ La reserva está en la fila FANTASMA (F-): no tiene departamento asignado.';

  // Overbooking: otra reserva activa en la misma habitación con fechas que se pisan.
  if (r.habitacion && r.llegada && r.salida) {
    const lleg = fecha(r.llegada), sal = fecha(r.salida);
    const desde = new Date(lleg); desde.setUTCDate(desde.getUTCDate() - 60);
    const hasta = new Date(sal); hasta.setUTCDate(hasta.getUTCDate() - 1);
    const misma = await consultar(`<ArrivalDate From="${iso(desde)}" To="${iso(hasta)}" />\n<BookingSearch roomNumber="${esc(r.habitacion)}" />`);
    const choques = misma.filter((o) => o.id !== r.id && o.estado !== 'CL' && fecha(o.llegada) < sal && fecha(o.salida) > lleg);
    resultado += choques.length
      ? ` ⚠️ OVERBOOKING: hay otra reserva en la misma habitación y fechas (${choques.map((o) => `${o.nombre} ${o.llegada}-${o.salida}`).join('; ')}).`
      : ' Sin overbooking.';
  }
  return resultado;
}
