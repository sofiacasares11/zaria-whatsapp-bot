// Avisos a Sofía y respuestas de Sofía: por Telegram (gratis) y/o por SMS (Twilio, pago por mensaje).
import crypto from 'node:crypto';
import { leer, guardar } from './store.js';

// ---- Telegram ----
const TG_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
export const telegramEnabled = () => Boolean(TG_TOKEN);
export const telegramSecreto = () => crypto.createHash('sha256').update(String(TG_TOKEN)).digest('hex').slice(0, 24);

async function tg(metodo, datos) {
  const res = await fetch(`https://api.telegram.org/bot${TG_TOKEN}/${metodo}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(datos),
  });
  const data = await res.json().catch(() => ({}));
  if (!data.ok) console.error(`Telegram ${metodo}: ${data.description || res.status}`);
  return data;
}

export async function chatAdminTelegram() {
  return process.env.TELEGRAM_CHAT_ID || (await leer('admin_telegram'));
}
export async function registrarAdminTelegram(chatId) {
  if (process.env.TELEGRAM_CHAT_ID || (await leer('admin_telegram'))) return false; // ya hay una dueña
  await guardar('admin_telegram', String(chatId));
  return true;
}
export async function configurarWebhookTelegram(urlPublica) {
  if (!TG_TOKEN || !urlPublica) return;
  await tg('setWebhook', { url: `${urlPublica.replace(/\/$/, '')}/telegram/${telegramSecreto()}`, allowed_updates: ['message'] });
}
export async function enviarTelegram(texto, chatId) {
  const chat = chatId || (await chatAdminTelegram());
  if (!TG_TOKEN || !chat) return false;
  const r = await tg('sendMessage', { chat_id: chat, text: texto.slice(0, 4000) });
  return Boolean(r.ok);
}

// ---- SMS (Twilio) ----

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

// Aviso a Sofía: por Telegram si está configurado; si no (o si falla), por SMS.
export async function enviarSmsAdmin(texto) {
  if (await enviarTelegram(texto).catch(() => false)) return;
  if (!smsEnabled()) {
    console.warn('Avisos no configurados (ni Telegram ni SMS). Aviso que se iba a mandar:', texto);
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
