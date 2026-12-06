// Avisos por SMS a Sofía (Twilio) y respuestas de Sofía por SMS.
import crypto from 'node:crypto';

const SID = process.env.TWILIO_ACCOUNT_SID;
const TOKEN = process.env.TWILIO_AUTH_TOKEN;
const FROM = process.env.TWILIO_FROM_NUMBER; // número de Twilio, ej. +1...
const ADMIN = process.env.ADMIN_SMS_NUMBER; // celular de Sofía, ej. +5491139151660

export function smsEnabled() {
  return Boolean(SID && TOKEN && FROM && ADMIN);
}

export function esAdmin(numero) {
  const limpio = (n) => String(n || '').replace(/\D/g, '').slice(-8);
  return ADMIN && limpio(numero) === limpio(ADMIN);
}

export async function enviarSmsAdmin(texto) {
  if (!smsEnabled()) {
    console.warn('SMS no configurado. Aviso que se iba a mandar:', texto);
    return;
  }
  const body = new URLSearchParams({ From: FROM, To: ADMIN, Body: texto.slice(0, 1500) });
  const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${SID}/Messages.json`, {
    method: 'POST',
    headers: {
      Authorization: 'Basic ' + Buffer.from(`${SID}:${TOKEN}`).toString('base64'),
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body,
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    console.error(`Error mandando SMS (${res.status}): ${data.message || res.statusText}`);
  }
}

// Verifica que el SMS entrante lo mandó Twilio (firma X-Twilio-Signature).
export function esDeTwilio(req) {
  if (!TOKEN) return false;
  const firma = req.get('x-twilio-signature') || '';
  const url = (process.env.PUBLIC_URL || `https://${req.get('host')}`) + req.originalUrl;
  const params = req.body || {};
  const datos = url + Object.keys(params).sort().map((k) => k + params[k]).join('');
  const esperado = crypto.createHmac('sha1', TOKEN).update(datos).digest('base64');
  const a = Buffer.from(firma);
  const b = Buffer.from(esperado);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
