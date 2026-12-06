// Manda la plantilla "hello_world" (viene aprobada por Meta) a tu celular para probar.
// Uso: npm run send-test
import 'dotenv/config';
import { sendTemplate } from './whatsapp.js';

const to = process.env.TEST_TO_NUMBER;
if (!to) {
  console.error('Completá TEST_TO_NUMBER en el archivo .env (ej: 5491112345678)');
  process.exit(1);
}

try {
  const result = await sendTemplate(to, 'hello_world', 'en_US');
  console.log('Mensaje enviado ✅', JSON.stringify(result));
} catch (err) {
  console.error('No se pudo enviar ❌', err.message);
  process.exit(1);
}
