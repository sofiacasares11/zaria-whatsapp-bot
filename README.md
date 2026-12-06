# WhatsApp Cloud API (Meta) – Zaria Rentals

Servidor mínimo que recibe los mensajes de WhatsApp y responde. Es la base sobre la que después se conecta la IA, Minihotel y la planilla.

---

## Antes de empezar

- Una cuenta de Facebook personal (para entrar a Meta for Developers).
- Un **número de teléfono para el bot** que pueda recibir un SMS o una llamada.
  ⚠️ Usá un número que **no** tenga WhatsApp activo en un celular, o borralo de la app antes. Un número conectado a la API no se usa desde la app común de WhatsApp.
- Node.js 20 o más nuevo instalado en tu computadora ([nodejs.org](https://nodejs.org)).
- Una tarjeta para cargar en Meta (los mensajes que inicia la empresa con plantilla se cobran).

---

## Paso 1: Cuenta de desarrollador y app en Meta

1. Entrá a https://developers.facebook.com y registrate como desarrollador.
2. Andá a **Mis apps → Crear app**.
3. Elegí el caso de uso **WhatsApp / Conectarse con clientes por WhatsApp** (o tipo **Negocios / Business**).
4. Poné de nombre "Zaria Rentals Bot" y elegí tu **portfolio comercial** (Business Manager). Si no tenés, te deja crear uno con el nombre Zaria Rentals.
5. En el panel de la app, agregá el producto **WhatsApp** y entrá a **WhatsApp → API Setup** (Configuración de la API).

Meta te crea automáticamente un **número de prueba** gratuito para hacer tus primeras pruebas.

## Paso 2: Primera prueba con el número de prueba

1. En **API Setup**, en **"To"**, agregá tu celular personal y confirmalo con el código que te llega.
2. Copiá:
   - **Phone number ID** (de "From")
   - **Temporary access token** (dura 24 horas)
3. Tocá **Send message**: te tiene que llegar el mensaje "Hello World" a tu WhatsApp.

## Paso 3: Correr el servidor en tu computadora

```bash
cd whatsapp-zaria
npm install
cp .env.example .env      # en Windows: copy .env.example .env
```

Abrí `.env` y completá:
- `WHATSAPP_PHONE_NUMBER_ID` = el Phone number ID
- `WHATSAPP_TOKEN` = el token temporal
- `WEBHOOK_VERIFY_TOKEN` = una palabra secreta inventada por vos
- `META_APP_SECRET` = en Meta, **App settings → Basic → App secret** (tocá "Mostrar")
- `TEST_TO_NUMBER` = tu celular, ej. `5491112345678`

Probá el envío:

```bash
npm run send-test
```

Tiene que llegarte "Hello World". Después arrancá el servidor:

```bash
npm start
```

> En Windows con PowerShell, si te da error de "scripts deshabilitados", usá `npm.cmd` en vez de `npm`.

## Paso 4: Publicar el servidor (necesita una dirección https pública)

Meta solo puede mandarle mensajes a una URL pública con https. La forma más simple:

1. Subí esta carpeta a un repositorio **nuevo** de GitHub (el `.gitignore` ya evita que se suba el `.env`).
2. Entrá a https://render.com → **New → Web Service** → elegí el repositorio.
3. Configurá:
   - Build command: `npm install`
   - Start command: `npm start`
4. En **Environment**, cargá las mismas variables que tenés en `.env` (menos `PORT`).
5. Cuando termine, Render te da una URL tipo `https://whatsapp-zaria.onrender.com`. Abrila: tiene que decir "Bot de WhatsApp de Zaria Rentals funcionando ✅".

> Para probar sin publicar, podés usar `ngrok http 3000` en tu computadora y usar la URL https que te da.
>
> Ojo: el plan gratis de Render "duerme" el servidor si no lo usan un rato y el primer mensaje puede tardar. Para producción conviene un plan pago (y si después conectamos Minihotel por API, una IP fija).

## Paso 5: Conectar el webhook en Meta

1. En Meta, **WhatsApp → Configuration (Configuración) → Webhook → Edit**.
2. **Callback URL**: `https://TU-URL.onrender.com/webhook`
3. **Verify token**: la misma palabra que pusiste en `WEBHOOK_VERIFY_TOKEN`.
4. Tocá **Verify and save**. En los logs de Render tiene que aparecer "Webhook verificado por Meta".
5. En **Webhook fields**, suscribite a **messages**.

Ahora escribile al número de prueba desde tu celular: el bot te tiene que contestar. Probá escribir "reservar" para ver los botones.

## Paso 6: Pasar a tu número real

1. En **API Setup → Add phone number**, cargá el número del bot, el **nombre visible** ("Zaria Rentals") y la categoría (Viajes/Hotelería).
2. Verificalo con el código por SMS o llamada.
3. Agregá un **método de pago** en el Business Manager (WhatsApp Manager → Configuración de pagos).
4. Cambiá `WHATSAPP_PHONE_NUMBER_ID` en Render por el ID del número nuevo.

## Paso 7: Token permanente (el temporal vence en 24 h)

1. Entrá a https://business.facebook.com → **Configuración → Usuarios del sistema → Agregar** (rol Administrador).
2. **Asignar activos**: tu app (control total) y tu cuenta de WhatsApp.
3. **Generar token**: elegí la app, vencimiento **Nunca**, y los permisos `whatsapp_business_messaging`, `whatsapp_business_management` y `business_management`.
4. Reemplazá `WHATSAPP_TOKEN` en Render por este token. **No lo compartas con nadie.**

## Paso 8: Verificar el negocio y crear plantillas

- **Verificación del negocio** (Business Manager → Centro de seguridad): sube los límites de mensajes. Podés usar los documentos de la LLC (Articles of Organization, EIN).
- **Plantillas** (WhatsApp Manager → Plantillas de mensajes): son los únicos mensajes que podés mandar **fuera de las 24 h** desde el último mensaje del huésped. Por ejemplo:
  - `recordatorio_reserva` (categoría Utilidad): "Hola {{1}}, tu reserva en Zaria Rentals para el {{2}} todavía no está confirmada. Respondé este mensaje para confirmarla."
  - Se envía con `sendTemplate(numero, 'recordatorio_reserva', 'es_AR', ['Juan', '25/12'])`.

---

## Qué hace el código

| Archivo | Qué hace |
|---|---|
| `src/server.js` | Recibe los mensajes (webhook), verifica que vengan de Meta, marca como leído y responde. Acá va la lógica del bot. |
| `src/whatsapp.js` | Funciones para mandar texto, plantillas, botones, marcar leído y descargar comprobantes. |
| `scripts/send-test.js` | Manda "Hello World" a tu celular para probar. |

## Reglas importantes de WhatsApp

- **Ventana de 24 h:** podés mandar texto libre solo durante las 24 h siguientes al último mensaje del huésped. Fuera de eso, solo plantillas aprobadas.
- **No mandes spam:** si muchos usuarios bloquean o reportan el número, Meta baja su calidad y puede limitarlo.
- **Nunca subas el `.env` ni el token** a GitHub ni lo pegues en un chat.
