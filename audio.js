// Transcripción de audios de WhatsApp con Whisper en Groq (plan gratis, sin tarjeta).
const GROQ_KEY = process.env.GROQ_API_KEY;
const MODELO = process.env.GROQ_WHISPER_MODEL || 'whisper-large-v3-turbo';

export const audioEnabled = () => Boolean(GROQ_KEY);

export async function transcribir(buffer, mimeType = 'audio/ogg') {
  const tipo = String(mimeType).split(';')[0] || 'audio/ogg';
  const ext = tipo.includes('mpeg') ? 'mp3' : tipo.includes('mp4') || tipo.includes('m4a') ? 'm4a' : tipo.includes('wav') ? 'wav' : tipo.includes('webm') ? 'webm' : 'ogg';
  for (let intento = 0; intento < 3; intento++) {
    const form = new FormData();
    form.append('file', new Blob([buffer], { type: tipo }), `audio.${ext}`);
    form.append('model', MODELO);
    form.append('temperature', '0');
    form.append('response_format', 'json');
    const res = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${GROQ_KEY}` },
      body: form,
    });
    const data = await res.json().catch(() => ({}));
    if ([429, 500, 503].includes(res.status)) { await new Promise((r) => setTimeout(r, 3000 * (intento + 1))); continue; }
    if (!res.ok) throw new Error(`Transcripción (${res.status}): ${data?.error?.message || res.statusText}`);
    return String(data.text || '').trim();
  }
  throw new Error('El servicio de audios está saturado');
}
