// Memoria persistente del bot (conversaciones, titulares, chats en modo humano, preguntas pendientes).
// Usa Upstash Redis por su API REST (plan gratis). Si no está configurado, guarda en memoria
// (funciona igual, pero se pierde cuando el servidor se reinicia).
const URL_REDIS = (process.env.UPSTASH_REDIS_REST_URL || '').replace(/\/$/, '');
const TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN;
const local = new Map(); // clave -> { valor, vence }

export const memoriaPersistente = () => Boolean(URL_REDIS && TOKEN);

async function redis(comando) {
  const res = await fetch(URL_REDIS, {
    method: 'POST',
    headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(comando),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.error) throw new Error(`Memoria (Upstash): ${data.error || res.status}`);
  return data.result;
}

export async function leer(clave, porDefecto = null) {
  try {
    if (memoriaPersistente()) {
      const v = await redis(['GET', `zaria:${clave}`]);
      return v == null ? porDefecto : JSON.parse(v);
    }
  } catch (e) {
    console.error(e.message); // si falla la base, seguimos con la copia local
  }
  const l = local.get(clave);
  if (!l || (l.vence && l.vence < Date.now())) return porDefecto;
  return l.valor;
}

// segundos: vencimiento (opcional).
export async function guardar(clave, valor, segundos) {
  local.set(clave, { valor, vence: segundos ? Date.now() + segundos * 1000 : 0 });
  try {
    if (memoriaPersistente()) {
      const cmd = ['SET', `zaria:${clave}`, JSON.stringify(valor)];
      if (segundos) cmd.push('EX', String(Math.round(segundos)));
      await redis(cmd);
    }
  } catch (e) {
    console.error(e.message);
  }
}

export async function borrar(clave) {
  local.delete(clave);
  try {
    if (memoriaPersistente()) await redis(['DEL', `zaria:${clave}`]);
  } catch (e) {
    console.error(e.message);
  }
}

export const DIA = 24 * 60 * 60;
