# BotGastos

Bot de Telegram para registrar y consultar movimientos de finanzas personales usando Google Apps Script, Google Sheets y la API de Gemini.

El bot permite enviar mensajes de texto o imágenes de comprobantes para identificar movimientos y organizarlos en una hoja de cálculo. Está configurado para trabajar con la zona horaria `America/Lima` y contempla montos en soles peruanos (PEN) y dólares estadounidenses (USD).

> **Estado del proyecto:** herramienta personal en desarrollo. La documentación describe el comportamiento implementado en `botgastos.gs`; no implica que el proyecto tenga usuarios externos, pruebas automatizadas o disponibilidad garantizada.

## Funcionalidades implementadas

- Registro de gastos a partir de texto o imágenes enviadas por Telegram.
- Extracción y clasificación de movimientos mediante Gemini.
- Almacenamiento de movimientos en Google Sheets, con hojas organizadas por mes.
- Registro de préstamos realizados y seguimiento de sus cobros.
- Registro de deudas personales y pagos de esas deudas.
- Registro de sueldo e ingresos adicionales.
- Consultas mediante comandos para revisar resúmenes, deudas y un dashboard.
- Comando para deshacer el último registro compatible con la operación de registro.
- Restricción de uso mediante el identificador del chat autorizado.

### Tipos de movimientos

- `gasto`: compra o pago de consumo.
- `prestamo_dado`: dinero prestado a otra persona.
- `cobro_prestamo`: devolución de un préstamo recibido.
- `deuda_nueva`: deuda pendiente que todavía no se ha pagado.
- `pago_deuda`: pago total o parcial de una deuda.

## Tecnologías

- Google Apps Script (JavaScript).
- Telegram Bot API.
- Google Sheets.
- Google Gemini API para interpretar mensajes e imágenes.

## Requisitos

Antes de configurarlo necesitas:

1. Una cuenta de Google con acceso a Google Apps Script y Google Sheets.
2. Un bot de Telegram y su token, obtenido mediante [@BotFather](https://t.me/BotFather).
3. Una clave de API de Gemini, obtenida desde [Google AI Studio](https://aistudio.google.com/).
4. Una hoja de cálculo de Google preparada con la estructura que utiliza el script.

## Configuración

### 1. Crear el proyecto de Apps Script

1. Abre [Google Apps Script](https://script.google.com/).
2. Crea un proyecto nuevo.
3. Copia el contenido de `botgastos.gs` en el editor.
4. Guarda el proyecto.

### 2. Configurar las propiedades

En Apps Script, entra en **Configuración del proyecto → Propiedades del script** y agrega estas propiedades:

| Propiedad | Valor |
|---|---|
| `TELEGRAM_TOKEN` | Token del bot de Telegram |
| `GEMINI_API_KEY` | Clave de API de Gemini |
| `SHEET_ID` | ID de la hoja de cálculo de Google |
| `ALLOWED_CHAT_ID` | ID numérico del chat de Telegram autorizado |

El ID de una hoja de cálculo es el identificador que aparece en su URL, entre `/d/` y `/edit`.

No publiques estos valores en el repositorio ni los compartas en capturas de pantalla.

### 3. Obtener el ID del chat autorizado

Inicia una conversación con tu bot de Telegram y envíale un mensaje. Obtén el identificador numérico de tu chat mediante una herramienta o método confiable para consultar las actualizaciones de tu bot y guarda ese valor en `ALLOWED_CHAT_ID`.

El script solo procesa mensajes cuyo identificador coincida con esa propiedad.

### 4. Activar el bot

1. En Apps Script, selecciona la función `activarRevision`.
2. Ejecútala manualmente una vez.
3. Autoriza los permisos solicitados por Google.

La función elimina el webhook existente y crea un activador de tiempo que revisa los mensajes de Telegram cada minuto.

Para pausar el bot, ejecuta `desactivarRevision`.

## Uso

Envía al bot un texto o una imagen de un comprobante. Algunos ejemplos de mensajes:

| Mensaje | Interpretación |
|---|---|
| `menú 15 soles` | Gasto |
| `presté a Juan 500` | Préstamo realizado |
| `Juan me pagó 300` | Cobro de préstamo |
| `debo a Pedro 200` | Nueva deuda |
| `pagué 100 a Pedro` | Pago de deuda |

### Comandos disponibles

| Comando | Descripción |
|---|---|
| `/start` | Muestra las instrucciones iniciales |
| `/resumen [mes] [año]` | Consulta el resumen de un mes |
| `/resumen anual [año]` | Consulta el resumen anual |
| `/deudas` | Consulta las deudas registradas |
| `/dashboard` | Solicita el dashboard |
| `/sueldo MONTO` | Registra o actualiza el sueldo del mes |
| `/ingreso MONTO descripción` | Registra un ingreso adicional |
| `/deshacer` | Intenta deshacer el último registro |
| `/cancelar` | Cancela un flujo de registro pendiente |

Los comandos y ejemplos están sujetos al comportamiento implementado en la versión actual del script.

## Datos y privacidad

- Los movimientos se almacenan en la hoja de cálculo configurada por el propietario.
- Los mensajes y las imágenes enviados al bot se procesan mediante los servicios de Telegram, Google Apps Script y Gemini.
- El propietario debe revisar las políticas de privacidad y condiciones de esos servicios antes de utilizar el bot con información financiera.
- Mantén privados el token de Telegram, la clave de Gemini y el ID de tu hoja de cálculo.
- `ALLOWED_CHAT_ID` limita qué chat puede utilizar el bot, pero no sustituye otras medidas de seguridad de las cuentas de Google y Telegram.

## Limitaciones y notas

- El proyecto depende de la disponibilidad, cuotas y condiciones de Telegram, Google Apps Script, Google Sheets y Gemini.
- La interpretación automática de textos e imágenes puede equivocarse. Revisa los registros y los montos en tu hoja de cálculo.
- Antes de utilizarlo con información importante, prueba el flujo con datos ficticios y conserva copias de seguridad de tu hoja.
- La estructura de la hoja de cálculo debe ser compatible con las funciones del script.

## Contribuciones

Por ahora, el repositorio contiene una implementación personal. Si deseas proponer mejoras, abre un *issue* describiendo el problema o la funcionalidad y, si corresponde, envía un *pull request* con los cambios explicados.

## Licencia

Este proyecto se distribuye bajo la licencia MIT. Consulta el archivo [LICENSE](LICENSE) para conocer los términos.
