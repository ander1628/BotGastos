/**
 * BOT DE GASTOS (Telegram + Gemini gratis + tu Google Sheet por meses) — revisión cada minuto
 *
 * Propiedades del script: TELEGRAM_TOKEN, GEMINI_API_KEY, SHEET_ID, ALLOWED_CHAT_ID
 * Uso: ejecuta UNA vez activarRevision().
 *
 * MOVIMIENTOS QUE ENTIENDE (los clasifica la IA):
 *   gasto            → fila en la hoja del mes + REGISTRO
 *   prestamo_dado    → "presté a Juanito 500": se descuenta del sueldo (fila PRESTAMO JUANITO) y queda en DEUDORES con check
 *   cobro_prestamo   → "Juanito me pagó 500": cuenta como INGRESO del mes en que cobras y marca el check en DEUDORES
 *   deuda_nueva      → "debo a Pepito 500": solo anota en DEUDAS (no toca tu sueldo)
 *   pago_deuda       → "pagué 200 a Pepito": gasto del mes (fila DEUDA PEPITO) y baja lo que le debes en DEUDAS
 *
 * MES NUEVO: crea la hoja, deja los movimientos en espera y pregunta sueldo e ingresos extra.
 *
 * COMANDOS: /resumen [mes] [año] · /resumen anual [año] · /deudas · /dashboard · /sueldo · /ingreso · /deshacer · /cancelar
 */

// Modelos en orden de preferencia. Si uno falla, pasa al siguiente (cada modelo tiene su propio cupo gratuito).
const MODELOS = [
  'gemini-3.8-flash',
  'gemini-3.7-flash',
  'gemini-3.6-flash',
  'gemini-3.5-flash',
  'gemini-3.5-flash-lite',
  'gemini-2.5-flash'
];
const TZ = 'America/Lima';
const REGISTRO = 'REGISTRO';
const HOJAS_NO_MES = ['REGISTRO', 'RESUMEN', 'DEUDORES', 'DEUDAS', 'INGRESOS', 'DASHBOARD'];
const ANIO_BASE = 2026;   // las hojas de este año se llaman solo por mes (DICIEMBRE); las de otros años llevan el año (ENERO 2027)
const MESES = ['ENERO', 'FEBRERO', 'MARZO', 'ABRIL', 'MAYO', 'JUNIO', 'JULIO', 'AGOSTO', 'SETIEMBRE', 'OCTUBRE', 'NOVIEMBRE', 'DICIEMBRE'];
const CATEGORIAS = [
  'Servicios fijos', 'Comida', 'Gustos', 'Deudas y préstamos', 'Salud',
  'Educación', 'Hogar y compras', 'Transporte', 'Otros'
];
const CAT_PRESTAMO = 'Préstamo dado';
const ENCABEZADOS_REGISTRO = ['Fecha', 'Mes', 'Comercio', 'Descripción', 'Categoría', 'Monto', 'Moneda', 'Método de pago', 'Registrado'];

// ---------- Entrada de Telegram (revisión cada minuto) ----------

function revisarMensajes() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) return;            // evita ejecuciones encimadas
  try {
    const props = PropertiesService.getScriptProperties();
    const offset = Number(props.getProperty('OFFSET') || 0);
    const url = 'https://api.telegram.org/bot' + prop('TELEGRAM_TOKEN') + '/getUpdates?timeout=0&offset=' + offset;
    const r = JSON.parse(UrlFetchApp.fetch(url).getContentText());
    (r.result || []).forEach(u => {
      props.setProperty('OFFSET', String(u.update_id + 1));   // avanza primero: un mensaje con error no se repite
      if (!u.message) return;
      try {
        manejarMensaje(u.message);
      } catch (err) {
        console.error(err);
        enviar(u.message.chat.id, '⚠️ Error: ' + err.message);
      }
    });
  } finally {
    lock.releaseLock();
  }
}

/** Ejecutar UNA vez: quita el webhook y programa la revisión cada minuto. */
function activarRevision() {
  UrlFetchApp.fetch('https://api.telegram.org/bot' + prop('TELEGRAM_TOKEN') + '/deleteWebhook?drop_pending_updates=true');
  ScriptApp.getProjectTriggers().forEach(t => {
    if (t.getHandlerFunction() === 'revisarMensajes') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('revisarMensajes').timeBased().everyMinutes(1).create();
  console.log('Listo: el bot revisa mensajes cada minuto.');
}

/** Para pausar el bot. */
function desactivarRevision() {
  ScriptApp.getProjectTriggers().forEach(t => {
    if (t.getHandlerFunction() === 'revisarMensajes') ScriptApp.deleteTrigger(t);
  });
  console.log('Bot pausado.');
}

function manejarMensaje(msg) {
  const chatId = String(msg.chat.id);
  const permitido = prop('ALLOWED_CHAT_ID');
  if (!permitido || chatId !== permitido) {
    enviar(chatId, 'Chat no autorizado. Tu chat id es: ' + chatId + '\nPégalo en la propiedad ALLOWED_CHAT_ID.');
    return;
  }

  const texto = (msg.text || msg.caption || '').trim();

  if (texto === '/deshacer') return deshacer(chatId);
  if (texto === '/cancelar') return cancelarPendiente(chatId);
  if (/^\/deudas(@\w+)?$/i.test(texto)) return deudas(chatId);
  if (/^\/dashboard(@\w+)?$/i.test(texto)) return enviarDashboard(chatId);
  const mRes = texto.match(/^\/resumen(@\w+)?\s*(.*)$/i);
  if (mRes) return resumen(chatId, mRes[2]);
  if (texto === '/start') {
    enviar(chatId, 'Mándame una foto de voucher, captura de Yape o escríbeme el movimiento:\n' +
      '• "menu 15 soles" → gasto\n• "presté a Juanito 500" → préstamo (DEUDORES)\n• "Juanito me pagó 500" → cobro (ingreso + check)\n' +
      '• "debo a Pepito 500" → deuda (DEUDAS)\n• "pagué 200 a Pepito" → pago de deuda\n\n' +
      '/resumen [mes] [año] · /resumen anual [año]\n/deudas · /dashboard\n/sueldo 6881.66 · /ingreso 300 venta\n/deshacer · /cancelar');
    return;
  }

  // ¿Hay un mes nuevo esperando confirmación (sueldo / ingresos extra)?
  const estado = leerEstado();
  if (estado && !msg.photo && !msg.document && manejarFlujo(chatId, texto, estado)) return;

  const cmd = texto.match(/^\/(sueldo|ingreso)(@\w+)?\s*(.*)$/i);
  if (cmd) return ingresos(chatId, cmd[1].toLowerCase(), cmd[3]);

  const imagen = obtenerImagen(msg);
  if (!texto && !imagen) {
    enviar(chatId, 'Mándame una foto o un texto con el movimiento.');
    return;
  }

  const resultado = analizarConClaude(texto, imagen);   // (usa Gemini; el nombre se mantiene)
  const items = resultado.gastos || [];
  const avisos = resultado.aviso ? [resultado.aviso] : [];
  if (!items.length) {
    enviar(chatId, resultado.aviso || 'No encontré ningún movimiento en ese mensaje.');
    return;
  }

  // Ya hay un mes nuevo esperando: este movimiento también queda en espera
  if (estado) {
    estado.gastos = estado.gastos.concat(items);
    estado.avisos = (estado.avisos || []).concat(avisos);
    guardarEstado(estado);
    enviar(chatId, '📝 Movimiento en espera (' + estado.gastos.length + ' en total).\n\n' + preguntaPendiente(estado));
    return;
  }

  const ss = SpreadsheetApp.openById(prop('SHEET_ID'));

  // ¿Algún movimiento cae en un mes que todavía no tiene hoja? → crearla y preguntar ANTES de registrar
  const faltante = items.filter(g => g.tipo !== 'deuda_nueva').map(g => parsearFecha(g.fecha)).find(f => !ss.getSheetByName(nombreHoja(f)));
  if (faltante) {
    const info = obtenerHojaMes(ss, faltante);
    const nuevo = { hoja: info.hoja.getName(), base: info.base, sueldoAnterior: info.sueldoAnterior, fase: 'sueldo', gastos: items, avisos: avisos };
    guardarEstado(nuevo);
    enviar(chatId, '🆕 Empezó un mes nuevo: creé la hoja ' + nuevo.hoja + ' con el formato de ' + info.base + '.\n📝 Tu movimiento quedó en espera hasta que confirmes tus ingresos.\n\n' + preguntaPendiente(nuevo));
    return;
  }

  enviar(chatId, registrarGastos(ss, items, avisos).join('\n'));
}

// ---------- Registro de movimientos ----------

function soles(n) {
  return 'S/ ' + (Number(n) || 0).toFixed(2);
}

/** Registra gastos, préstamos, cobros y deudas. Devuelve las líneas de respuesta. */
function registrarGastos(ss, items, avisos) {
  const reg = obtenerRegistro(ss);
  const lineas = [];
  const undo = [];
  const sinSueldo = {};

  items.forEach(g => {
    const tipo = g.tipo || 'gasto';
    const monto = Number(g.monto);
    const persona = String(g.persona || g.comercio || '').trim();
    if (!isFinite(monto) || monto <= 0) {
      lineas.push('⚠️ No pude leer el monto de "' + (g.descripcion || persona || 'un movimiento') + '". No lo registré.');
      return;
    }
    if (tipo !== 'gasto' && !persona) {
      lineas.push('⚠️ No entendí con quién fue ese movimiento (' + tipo + '). No lo registré.');
      return;
    }
    const fecha = parsearFecha(g.fecha);

    // --- Deuda nueva: solo se anota en DEUDAS ---
    if (tipo === 'deuda_nueva') {
      const r = agregarDeuda(ss, 'DEUDAS', persona, monto, fecha);
      undo.push({ k: 'borrarFila', h: 'DEUDAS', f: r });
      lineas.push('🧾 Anoté que le debes ' + soles(monto) + ' a ' + persona + ' (hoja DEUDAS). No toca tu sueldo hasta que pagues.\n' +
        'Si te entró dinero, regístralo con /ingreso ' + monto + ' préstamo ' + persona);
      return;
    }

    const info = obtenerHojaMes(ss, fecha);
    const hojaMes = info.hoja;
    const nombre = hojaMes.getName();
    if (info.creada || hojaMes.getRange('E3').getValue() === '') sinSueldo[nombre] = true;

    // --- Cobro de un préstamo: es un INGRESO y marca el check en DEUDORES ---
    if (tipo === 'cobro_prestamo') {
      const e3 = hojaMes.getRange('E3');
      e3.setValue((Number(e3.getValue()) || 0) + monto);
      const ing = obtenerIngresos(ss);
      ing.appendRow([fecha, nombre, 'Cobro préstamo', monto, persona, new Date()]);
      undo.push({ k: 'e3', h: nombre, d: -monto }, { k: 'borrarFila', h: 'INGRESOS', f: ing.getLastRow() });
      const ap = aplicarPagoDeuda(ss, 'DEUDORES', persona, monto, fecha);
      ap.undo.forEach(u => undo.push(u));
      let t = '💵 ' + persona + ' te pagó ' + soles(monto) + ' → ingreso en ' + nombre;
      if (!ap.encontrados) t += '\n⚠️ No encontré un préstamo pendiente de ' + persona + ' en DEUDORES (registré el ingreso igual).';
      else if (ap.restante > 0.005) t += '\nAún te debe ' + soles(ap.restante) + ' (check pendiente).';
      else t += '\n✔ Marcado como pagado en DEUDORES.';
      if (ap.sobrante > 0.005 && ap.encontrados) t += '\n⚠️ Sobraron ' + soles(ap.sobrante) + ' que no estaban en DEUDORES.';
      lineas.push(t);
      return;
    }

    // --- Gasto / préstamo dado / pago de deuda: fila en la hoja del mes + REGISTRO ---
    let detalle, categoria, comercio, desc;
    if (tipo === 'prestamo_dado') {
      detalle = 'PRESTAMO ' + persona.toUpperCase(); categoria = CAT_PRESTAMO; comercio = persona; desc = 'PRESTAMO';
    } else if (tipo === 'pago_deuda') {
      detalle = 'DEUDA ' + persona.toUpperCase(); categoria = 'Deudas y préstamos'; comercio = persona; desc = 'PAGO DE DEUDA';
    } else {
      detalle = armarDetalle(g); categoria = g.categoria; comercio = g.comercio || ''; desc = g.descripcion || '';
    }

    const fila = agregarEnMes(hojaMes, detalle, monto);
    reg.appendRow([fecha, nombre, comercio, desc, categoria, monto, g.moneda || 'PEN', g.metodo_pago || '', new Date()]);
    undo.push({ k: 'limpiar', h: nombre, f: fila }, { k: 'borrarFila', h: REGISTRO, f: reg.getLastRow() });

    if (tipo === 'prestamo_dado') {
      const r = agregarDeuda(ss, 'DEUDORES', persona, monto, fecha);
      undo.push({ k: 'borrarFila', h: 'DEUDORES', f: r });
      lineas.push('🤝 Préstamo a ' + persona + ': ' + soles(monto) + ' → descontado de ' + nombre + ' y anotado en DEUDORES (pendiente de cobro).');
    } else if (tipo === 'pago_deuda') {
      const ap = aplicarPagoDeuda(ss, 'DEUDAS', persona, monto, fecha);
      ap.undo.forEach(u => undo.push(u));
      let t = '✅ ' + soles(monto) + ' · ' + detalle + ' → ' + nombre;
      if (!ap.encontrados) t += '\n⚠️ No encontré una deuda pendiente con ' + persona + ' en DEUDAS (lo registré como gasto igual).';
      else if (ap.restante > 0.005) t += '\nAún le debes ' + soles(ap.restante) + ' a ' + persona + '.';
      else t += '\n✔ Deuda con ' + persona + ' saldada (check en DEUDAS).';
      lineas.push(t);
    } else {
      lineas.push('✅ ' + simbolo(g.moneda) + monto.toFixed(2) + ' · ' + detalle + ' · ' + categoria + ' → ' + nombre);
    }
  });

  if (undo.length) PropertiesService.getScriptProperties().setProperty('ULTIMO', JSON.stringify(undo));
  Object.keys(sinSueldo).forEach(n => lineas.push('⚠️ Falta el sueldo de ' + n + '. Escribe /sueldo MONTO'));
  (avisos || []).forEach(a => lineas.push('⚠️ ' + a));
  return lineas;
}

// ---------- Mes nuevo: confirmación de sueldo e ingresos extra ----------

function leerEstado() {
  const r = prop('PENDIENTE');
  return r ? JSON.parse(r) : null;
}
function guardarEstado(e) {
  PropertiesService.getScriptProperties().setProperty('PENDIENTE', JSON.stringify(e));
}
function borrarEstado() {
  PropertiesService.getScriptProperties().deleteProperty('PENDIENTE');
}

function preguntaPendiente(e) {
  if (e.fase === 'sueldo') {
    const ant = (e.sueldoAnterior === '' || e.sueldoAnterior == null || isNaN(Number(e.sueldoAnterior))) ? '—' : soles(e.sueldoAnterior);
    return '1️⃣ ¿Cuál fue tu sueldo de ' + e.hoja + '? (en ' + e.base + ' fue ' + ant + ')\nResponde con el monto (ej. 6881.66) o "igual" para repetir el anterior.';
  }
  return '2️⃣ ¿Tienes ingresos extra en ' + e.hoja + '? Escribe +monto y nota (ej. +300 venta) o /no si no hay.';
}

/** Devuelve true si el mensaje era una respuesta a la pregunta pendiente; false si debe tratarse como movimiento. */
function manejarFlujo(chatId, texto, e) {
  if (!texto) return false;
  const ss = SpreadsheetApp.openById(prop('SHEET_ID'));
  const hoja = ss.getSheetByName(e.hoja);
  if (!hoja) {
    borrarEstado();
    enviar(chatId, 'La hoja ' + e.hoja + ' ya no existe. Descarté los movimientos en espera; vuelve a enviarlos.');
    return true;
  }

  const t = texto.trim();
  const mCmd = t.match(/^\/(sueldo|ingreso)(@\w+)?\s*(.*)$/i);
  const mas = t.match(/^\+\s*(.*)$/);
  const explicito = !!(mCmd || mas);
  const cuerpo = mCmd ? mCmd[3] : (mas ? mas[1] : t);

  if (e.fase === 'sueldo') {
    let monto = null;
    if (/^\/?(igual|mismo|lo mismo)$/i.test(t)) {
      monto = Number(e.sueldoAnterior) || null;
      if (monto === null) { enviar(chatId, 'No tengo un sueldo anterior. Escribe el monto (ej. 6881.66).'); return true; }
    } else if (explicito) {
      monto = parsearMonto(cuerpo);
    } else if (/^(s\/\.?\s*)?\d[\d.,]*(\s*soles)?$/i.test(t)) {
      const n = parsearMonto(t);
      if (n !== null && n >= 100) monto = n;          // un número suelto menor a 100 no se toma como sueldo
    }
    if (monto === null) return false;
    hoja.getRange('E3').setValue(monto + sumaExtras(ss, e.hoja));
    registrarIngreso(ss, e.hoja, 'Sueldo', monto, '');
    e.fase = 'extras';
    guardarEstado(e);
    enviar(chatId, '💰 Sueldo de ' + e.hoja + ': ' + soles(monto) + '\n\n' + preguntaPendiente(e));
    return true;
  }

  // fase 'extras'
  if (/^\/?(no|nada|ninguno|ninguna|listo|ya)$/i.test(t)) return terminarFlujo(chatId, e);
  if (explicito) {
    const monto = parsearMonto(cuerpo);
    if (monto === null) { enviar(chatId, 'No entendí el monto. Ejemplo: +300 venta, o /no si no hay.'); return true; }
    const nota = cuerpo.replace(/^[^\d]*[\d.,]+/, '').trim();
    const total = (Number(hoja.getRange('E3').getValue()) || 0) + monto;
    hoja.getRange('E3').setValue(total);
    registrarIngreso(ss, e.hoja, 'Ingreso extra', monto, nota);
    enviar(chatId, '➕ Ingreso extra ' + soles(monto) + (nota ? ' (' + nota + ')' : '') + '. Ingresos de ' + e.hoja + ': ' + soles(total) + '\n¿Otro? Escribe +monto y nota, o /no para terminar.');
    return true;
  }
  return false;
}

/** Con el sueldo y los extras confirmados, registra los movimientos que estaban en espera. */
function terminarFlujo(chatId, e) {
  const ss = SpreadsheetApp.openById(prop('SHEET_ID'));
  const hoja = ss.getSheetByName(e.hoja);
  borrarEstado();
  const lineas = ['✅ ' + e.hoja + ' listo. Ingresos del mes: ' + soles(hoja.getRange('E3').getValue()), ''];
  registrarGastos(ss, e.gastos, e.avisos).forEach(l => lineas.push(l));
  SpreadsheetApp.flush();
  const d = datosMes(hoja);
  lineas.push('\nTe queda: ' + soles(d.queda));
  enviar(chatId, lineas.join('\n'));
  return true;
}

function cancelarPendiente(chatId) {
  const e = leerEstado();
  if (!e) return enviar(chatId, 'No hay nada pendiente.');
  borrarEstado();
  enviar(chatId, '🚫 Descarté ' + e.gastos.length + ' movimiento(s) en espera. La hoja ' + e.hoja + ' quedó creada; define su sueldo con /sueldo MONTO.');
}

function registrarIngreso(ss, nombreHojaMes, tipo, monto, nota) {
  obtenerIngresos(ss).appendRow([hoyLima(), nombreHojaMes, tipo, monto, nota, new Date()]);
}

// ---------- IA (Gemini) ----------

function analizarConClaude(texto, imagen) {
  const hoy = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd');

  const system =
    'Eres un asistente que registra movimientos de dinero personales de un usuario en Perú. ' +
    'Hoy es ' + hoy + '. Recibirás una foto (voucher, boleta, factura, captura de Yape/Plin/banco) y/o una nota breve del usuario. ' +
    'Extrae los movimientos y responde SOLO con JSON válido con este formato:\n' +
    '{"gastos":[{"tipo":"gasto","fecha":"YYYY-MM-DD","comercio":"","persona":"","descripcion":"","categoria":"","monto":0.00,"moneda":"PEN","metodo_pago":""}],"aviso":""}\n' +
    'Reglas:\n' +
    '- tipo es uno de: "gasto" (compras y pagos normales de consumo), ' +
    '"prestamo_dado" (el usuario le prestó o dio plata a una persona y se la deben: "presté a Juanito 500"), ' +
    '"cobro_prestamo" (una persona le devolvió o pagó al usuario plata que le debía: "Juanito me pagó 300", "me devolvió"), ' +
    '"deuda_nueva" (el usuario debe plata a una persona y todavía no la paga: "debo a Pepito 500"), ' +
    '"pago_deuda" (el usuario le paga o abona a una persona una deuda que tenía: "le pagué 200 a Pepito lo que le debía", "abono deuda Elias").\n' +
    '- Si no es claro que es un préstamo o una deuda, usa tipo "gasto". No inventes préstamos.\n' +
    '- Para prestamo_dado, cobro_prestamo, deuda_nueva y pago_deuda: persona = nombre de la persona como lo escribió el usuario (con mayúscula inicial), comercio = persona y categoria = "Deudas y préstamos".\n' +
    '- categoria (solo para tipo gasto) debe ser exactamente una de: ' + CATEGORIAS.join(', ') + '.\n' +
    '- Servicios fijos: luz, agua, gas, internet, celular, cable, Netflix. ' +
    'Comida: menú, almuerzos, pollo, caldo, chifa, supermercado. ' +
    'Gustos: antojos, helados, salidas, ropa, ocio. ' +
    'Salud: hospital, psicóloga, medicinas. Educación: inglés, cursos, exámenes. ' +
    'Hogar y compras: reparaciones, mantenimiento, Metro, Promart, Mercado Libre.\n' +
    '- Usa el monto TOTAL. Un voucher = un movimiento, salvo que el usuario indique varios.\n' +
    '- moneda: "PEN" para soles (S/), "USD" para dólares.\n' +
    '- metodo_pago: Yape, Plin, Tarjeta, Efectivo, Transferencia u otro; vacío si no se sabe.\n' +
    '- Si no hay fecha, usa hoy. Si la imagen tiene fecha, úsala.\n' +
    '- descripcion: muy breve, en el estilo del usuario (ej. "MENU", "POLLO WALTER"). ' +
    'En capturas de Yape/Plin, comercio = destinatario; usa la nota del usuario para descripcion y categoria.\n' +
    '- Si no hay un movimiento claro o no puedes leer el monto, devuelve "gastos":[] y explica en "aviso".\n' +
    '- Si algo es dudoso, regístralo igual y menciónalo brevemente en "aviso".';

  const parts = [];
  if (imagen) parts.push({ inline_data: { mime_type: imagen.mime, data: imagen.b64 } });
  parts.push({ text: texto ? 'Nota del usuario: ' + texto : 'Sin nota del usuario.' });

  const payload = JSON.stringify({
    systemInstruction: { parts: [{ text: system }] },
    contents: [{ role: 'user', parts: parts }],
    generationConfig: { responseMimeType: 'application/json' }
  });

  // Rota entre modelos hasta obtener respuesta. Hasta 2 vueltas completas, con una pausa entre ellas.
  let resultadoFinal = null;
  const errores = [];
  let pendientes = MODELOS.slice();
  for (let vuelta = 0; vuelta < 2 && pendientes.length; vuelta++) {
    if (vuelta > 0) Utilities.sleep(5000);
    const reintentar = [];
    pendientes.forEach(modelo => {
      if (resultadoFinal) return;
      let resp;
      try {
        resp = UrlFetchApp.fetch(
          'https://generativelanguage.googleapis.com/v1beta/models/' + modelo + ':generateContent',
          {
            method: 'post',
            contentType: 'application/json',
            headers: { 'x-goog-api-key': prop('GEMINI_API_KEY') },
            payload: payload,
            muteHttpExceptions: true
          }
        );
      } catch (e) {
        errores.push(modelo + ': ' + e.message);
        reintentar.push(modelo);
        return;
      }
      const code = resp.getResponseCode();
      if (code === 200) {
        try {
          const data = JSON.parse(resp.getContentText());
          const salida = data.candidates[0].content.parts.map(p => p.text || '').join('');
          resultadoFinal = JSON.parse(salida.replace(/```json|```/g, '').trim());
          console.log('Respondió: ' + modelo);
          return;
        } catch (e) {
          errores.push(modelo + ': respuesta no válida');
          reintentar.push(modelo);
          return;
        }
      }
      errores.push(modelo + ': ' + code);
      if (code === 503 || code === 429 || code === 500) reintentar.push(modelo);   // 404/400 = no sirve, se descarta
    });
    if (resultadoFinal) return resultadoFinal;
    pendientes = reintentar;
  }
  throw new Error('Ningún modelo respondió (' + errores.slice(0, 6).join(', ') + '). Vuelve a enviar el movimiento en unos minutos.');
}

// ---------- Hojas por mes (tu formato) ----------

function parsearFecha(s) {
  const p = String(s).split('-').map(Number);
  return new Date(p[0], p[1] - 1, p[2]);
}

/** Estilo de tu hoja: "DESCRIPCION (COMERCIO)" en mayúsculas. */
function armarDetalle(g) {
  const d = String(g.descripcion || '').trim();
  const c = String(g.comercio || '').trim();
  let t = d && c && d.toUpperCase().indexOf(c.toUpperCase()) < 0 ? d + ' (' + c + ')' : (d || c || 'GASTO');
  if (g.moneda === 'USD') t += ' [USD]';
  return t.toUpperCase();
}

function filaTotal(sh) {
  const col = sh.getRange(1, 2, sh.getLastRow(), 1).getValues();
  for (let i = 0; i < col.length; i++) {
    if (String(col[i][0]).trim().toUpperCase() === 'TOTAL') return i + 1;
  }
  throw new Error('No encontré la fila TOTAL en la hoja ' + sh.getName());
}

/** Nombre de la pestaña: DICIEMBRE (año base) o ENERO 2027 (otros años), así un mes nunca pisa al del año anterior. */
function nombreHoja(fecha) {
  const m = MESES[fecha.getMonth()];
  return fecha.getFullYear() === ANIO_BASE ? m : m + ' ' + fecha.getFullYear();
}

function anioDeHoja(nombre) {
  const m = String(nombre).match(/\b(20\d{2})\b/);
  return m ? Number(m[1]) : ANIO_BASE;
}

function hojasDeMes(ss) {
  return ss.getSheets().filter(s => HOJAS_NO_MES.indexOf(s.getName()) < 0);
}

function hoyLima() {
  return parsearFecha(Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd'));
}

/** Devuelve { hoja, creada, base, sueldoAnterior }. Si la hoja no existe, la crea con el formato del mes anterior y el sueldo VACÍO. */
function obtenerHojaMes(ss, fecha) {
  const nombre = nombreHoja(fecha);
  let sh = ss.getSheetByName(nombre);
  if (sh) return { hoja: sh, creada: false };

  const meses = hojasDeMes(ss);
  if (!meses.length) throw new Error('No hay ninguna hoja de mes para usar como plantilla.');
  const base = meses[meses.length - 1];
  const e3Base = base.getRange('E3').getValue();
  const sueldoAnterior = e3Base === '' ? '' : Number(e3Base) - sumaExtras(ss, base.getName());   // sin cobros ni extras
  sh = base.copyTo(ss).setName(nombre);
  const total = filaTotal(sh);
  sh.getRange(4, 2, total - 4, 2).clearContent();   // vacía DETALLE y MONTO
  sh.getRange('B2').setValue(nombre);
  sh.getRange('E3').clearContent();                 // el sueldo lo defines tú
  ss.setActiveSheet(sh);
  ss.moveActiveSheet(base.getIndex() + 1);
  try { if (ss.getSheetByName('DASHBOARD')) actualizarDashboard(ss); } catch (e) { console.error(e); }
  return { hoja: sh, creada: true, base: base.getName(), sueldoAnterior: sueldoAnterior };
}

/** Escribe en la primera fila libre entre 4 y la fila TOTAL; si no hay, inserta una. */
function agregarEnMes(sh, detalle, monto) {
  let total = filaTotal(sh);
  const vals = sh.getRange(4, 2, total - 4, 2).getValues();
  let fila = -1;
  for (let i = 0; i < vals.length; i++) {
    if (vals[i][0] === '' && vals[i][1] === '') { fila = 4 + i; break; }
  }
  if (fila === -1) {
    sh.insertRowBefore(total);
    fila = total;
    total++;
    sh.getRange(total, 3).setFormula('=SUM(C4:C' + (total - 1) + ')');
    const col = sh.getRange(1, 2, sh.getLastRow(), 1).getValues();
    for (let i = 0; i < col.length; i++) {
      if (String(col[i][0]).trim().toUpperCase() === 'SUELDO ACTUAL') {
        sh.getRange(i + 1, 3).setFormula('=E3-C' + total);
        break;
      }
    }
  }
  sh.getRange(fila, 2).setValue(detalle);
  sh.getRange(fila, 3).setValue(monto);
  return fila;
}

// ---------- REGISTRO e INGRESOS ----------

function obtenerRegistro(ss) {
  let sh = ss.getSheetByName(REGISTRO);
  if (!sh) {
    sh = ss.insertSheet(REGISTRO);
    sh.appendRow(ENCABEZADOS_REGISTRO);
    sh.setFrozenRows(1);
    sh.getRange('A:A').setNumberFormat('dd/mm/yyyy');
    sh.getRange('F:F').setNumberFormat('#,##0.00');
  }
  return sh;
}

function obtenerIngresos(ss) {
  let sh = ss.getSheetByName('INGRESOS');
  if (!sh) {
    sh = ss.insertSheet('INGRESOS');
    sh.appendRow(['Fecha', 'Mes', 'Tipo', 'Monto', 'Nota', 'Registrado']);
    sh.setFrozenRows(1);
    sh.getRange('A:A').setNumberFormat('dd/mm/yyyy');
    sh.getRange('D:D').setNumberFormat('#,##0.00');
  }
  return sh;
}

/** Suma lo registrado en INGRESOS para esa hoja que NO es sueldo (extras, cobros de préstamos). */
function sumaExtras(ss, nombreHojaMes) {
  const sh = ss.getSheetByName('INGRESOS');
  if (!sh || sh.getLastRow() < 2) return 0;
  let t = 0;
  sh.getRange(2, 1, sh.getLastRow() - 1, 5).getValues().forEach(r => {
    if (r[1] === nombreHojaMes && r[2] !== 'Sueldo') t += Number(r[3]) || 0;
  });
  return t;
}

// ---------- Deudores (me deben) y Deudas (debo) ----------
// Columnas: B Nombre · C Monto · D Cobrado/Pagado · E Saldo · F Fecha · G ✔ check · H Fecha de pago

function obtenerDeudas(ss, nombre) {
  let sh = ss.getSheetByName(nombre);
  if (!sh) {
    sh = ss.insertSheet(nombre);
    sh.getRange(2, 2).setValue('Nombre');
    sh.getRange(2, 3).setValue('Monto');
  }
  if (sh.getRange(2, 4).getValue() === '') {          // ampliar tu hoja DEUDORES sin tocar lo que ya tiene
    const enc = nombre === 'DEUDORES'
      ? ['Cobrado', 'Saldo', 'Fecha préstamo', '¿Ya pagó?', 'Fecha de pago']
      : ['Pagado', 'Saldo', 'Fecha deuda', '¿Ya pagué?', 'Fecha de pago'];
    sh.getRange(2, 4, 1, 5).setValues([enc]);
    sh.getRange(2, 2, 1, 7).setFontWeight('bold');
    for (let r = 3; r <= sh.getLastRow(); r++) {
      if (sh.getRange(r, 2).getValue() !== '') formatearFilaDeuda(sh, r);
    }
  }
  return sh;
}

function formatearFilaDeuda(sh, r) {
  if (sh.getRange(r, 4).getValue() === '') sh.getRange(r, 4).setValue(0);
  sh.getRange(r, 5).setFormula('=C' + r + '-D' + r);
  sh.getRange(r, 7).insertCheckboxes();
  sh.getRange(r, 7).setValue(false);
}

function agregarDeuda(ss, nombre, persona, monto, fecha) {
  const sh = obtenerDeudas(ss, nombre);
  const r = Math.max(sh.getLastRow(), 2) + 1;
  sh.getRange(r, 2).setValue(persona);
  sh.getRange(r, 3).setValue(monto);
  sh.getRange(r, 6).setValue(fecha);
  sh.getRange(r, 6).setNumberFormat('dd/mm/yyyy');
  formatearFilaDeuda(sh, r);
  return r;
}

function norm(s) {
  return String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
}

function mismaPersona(a, b) {
  const x = norm(a), y = norm(b);
  if (!x || !y) return false;
  return x === y || (Math.min(x.length, y.length) >= 3 && (x.indexOf(y) === 0 || y.indexOf(x) === 0));
}

/** Aplica un pago a las deudas abiertas de esa persona (las más antiguas primero) y marca el check cuando se salda. */
function aplicarPagoDeuda(ss, nombre, persona, monto, fecha) {
  const sh = obtenerDeudas(ss, nombre);
  const res = { encontrados: 0, restante: 0, sobrante: 0, undo: [] };
  const last = sh.getLastRow();
  let resto = monto;
  if (last >= 3) {
    const vals = sh.getRange(3, 2, last - 2, 7).getValues();   // B..H
    for (let i = 0; i < vals.length; i++) {
      const r = 3 + i, v = vals[i];
      if (!mismaPersona(v[0], persona) || v[5] === true) continue;
      res.encontrados++;
      const total = Number(v[1]) || 0, pagado = Number(v[2]) || 0;
      const saldo = total - pagado;
      if (saldo <= 0.005) continue;
      const pago = Math.min(saldo, resto);
      if (pago > 0.005) {
        res.undo.push({ k: 'celda', h: nombre, a: 'D' + r, v: pagado },
                      { k: 'celda', h: nombre, a: 'G' + r, v: false },
                      { k: 'celda', h: nombre, a: 'H' + r, v: '' });
        sh.getRange(r, 4).setValue(pagado + pago);
        if (pagado + pago >= total - 0.005) {
          sh.getRange(r, 7).setValue(true);
          sh.getRange(r, 8).setValue(fecha);
          sh.getRange(r, 8).setNumberFormat('dd/mm/yyyy');
        }
        resto -= pago;
      }
      res.restante += saldo - Math.max(pago, 0);
    }
  }
  res.sobrante = resto > 0.005 ? resto : 0;
  return res;
}

function pendientes(ss, nombre) {
  const sh = obtenerDeudas(ss, nombre);
  const out = {};
  if (sh.getLastRow() < 3) return out;
  sh.getRange(3, 2, sh.getLastRow() - 2, 7).getValues().forEach(v => {
    if (v[0] === '' || v[5] === true) return;
    const saldo = (Number(v[1]) || 0) - (Number(v[2]) || 0);
    if (saldo > 0.005) out[v[0]] = (out[v[0]] || 0) + saldo;
  });
  return out;
}

function deudas(chatId) {
  const ss = SpreadsheetApp.openById(prop('SHEET_ID'));
  const armar = (titulo, obj) => {
    const nombres = Object.keys(obj);
    if (!nombres.length) return titulo + '\n(nadie)';
    let total = 0;
    const l = nombres.map(n => { total += obj[n]; return '• ' + n + ': ' + soles(obj[n]); });
    return titulo + '\n' + l.join('\n') + '\nTotal: ' + soles(total);
  };
  enviar(chatId, armar('💚 Te deben (pendiente):', pendientes(ss, 'DEUDORES')) + '\n\n' + armar('🔴 Debes (pendiente):', pendientes(ss, 'DEUDAS')));
}

// ---------- Sueldo e ingresos ----------

/** "6881.66", "6,881.66", "S/ 7000", "6881,50" → número. */
function parsearMonto(t) {
  const m = String(t).match(/\d[\d.,]*/);
  if (!m) return null;
  let s = m[0].replace(/[.,]+$/, '');
  const punto = s.indexOf('.') >= 0, coma = s.indexOf(',') >= 0;
  if (punto && coma) {
    if (s.lastIndexOf(',') > s.lastIndexOf('.')) s = s.replace(/\./g, '').replace(',', '.');
    else s = s.replace(/,/g, '');
  } else if (coma) {
    s = /,\d{1,2}$/.test(s) ? s.replace(',', '.') : s.replace(/,/g, '');
  }
  const n = Number(s);
  return isFinite(n) && n > 0 ? n : null;
}

/** /sueldo 6881.66 → define el sueldo del mes actual (conserva los ingresos extra). /ingreso 300 venta → suma a E3. */
function ingresos(chatId, tipo, resto) {
  const monto = parsearMonto(resto);
  if (monto === null) {
    enviar(chatId, 'Escribe el monto. Ejemplos:\n/sueldo 6881.66  (define el sueldo del mes)\n/ingreso 300 venta  (suma un ingreso extra)');
    return;
  }
  const nota = resto.replace(/^[^\d]*[\d.,]+/, '').trim();
  const ss = SpreadsheetApp.openById(prop('SHEET_ID'));
  const hoy = hoyLima();
  const info = obtenerHojaMes(ss, hoy);
  const hoja = info.hoja;
  const celda = hoja.getRange('E3');
  const antes = Number(celda.getValue()) || 0;
  const nuevo = tipo === 'sueldo' ? monto + sumaExtras(ss, hoja.getName()) : antes + monto;
  celda.setValue(nuevo);
  registrarIngreso(ss, hoja.getName(), tipo === 'sueldo' ? 'Sueldo' : 'Ingreso extra', monto, nota);
  SpreadsheetApp.flush();

  const lineas = [];
  if (info.creada) lineas.push('🆕 Creé la hoja ' + hoja.getName() + ' con el formato de ' + info.base + '.');
  lineas.push('💰 ' + hoja.getName() + ': ingresos ' + soles(nuevo) + (antes ? ' (antes ' + soles(antes) + ')' : ''));
  lineas.push('Te queda: ' + soles(datosMes(hoja).queda));
  enviar(chatId, lineas.join('\n'));
}

// ---------- Deshacer ----------

function deshacer(chatId) {
  const raw = prop('ULTIMO');
  if (!raw) return enviar(chatId, 'No hay nada reciente para deshacer.');
  const ss = SpreadsheetApp.openById(prop('SHEET_ID'));
  const ops = JSON.parse(raw);
  let n = 0;
  ops.reverse().forEach(o => {
    if (!o.k) return;                                  // formato antiguo: se ignora
    const sh = ss.getSheetByName(o.h);
    if (!sh) return;
    if (o.k === 'limpiar') sh.getRange(o.f, 2, 1, 2).clearContent();
    else if (o.k === 'borrarFila') { if (sh.getLastRow() === o.f) sh.deleteRow(o.f); }
    else if (o.k === 'celda') sh.getRange(o.a).setValue(o.v);
    else if (o.k === 'e3') sh.getRange('E3').setValue((Number(sh.getRange('E3').getValue()) || 0) + o.d);
    n++;
  });
  PropertiesService.getScriptProperties().deleteProperty('ULTIMO');
  enviar(chatId, '🗑️ Deshice el último movimiento (' + n + ' cambio(s)), incluidos DEUDORES/DEUDAS e ingresos.');
}

// ---------- Reportes ----------

function indiceMes(t) {
  const nombres = MESES.map(m => m.toLowerCase());
  nombres[8] = 'setiembre';
  for (let i = 0; i < nombres.length; i++) if (t.indexOf(nombres[i]) >= 0) return i;
  if (t.indexOf('septiembre') >= 0) return 8;
  return -1;
}

function buscarHojasMes(ss, mesIdx, anio) {
  const tok = MESES[mesIdx];
  return hojasDeMes(ss).filter(s => anioDeHoja(s.getName()) === anio && s.getName().toUpperCase().split(/[-\s]+/).indexOf(tok) >= 0);
}

/** Ingresos, consumo, deudas pagadas y préstamos dados de una hoja de mes. */
function datosMes(hoja) {
  const total = filaTotal(hoja);
  let consumo = 0, deudasPag = 0, prestamos = 0;
  hoja.getRange(4, 2, total - 4, 2).getValues().forEach(r => {
    const m = Number(r[1]);
    if (r[1] === '' || !isFinite(m)) return;
    const d = String(r[0]).trim().toUpperCase();
    if (d.indexOf('PRESTAMO') === 0) prestamos += m;
    else if (d.indexOf('DEUDA') === 0) deudasPag += m;
    else consumo += m;
  });
  const ingresos = Number(hoja.getRange('E3').getValue()) || 0;
  const salidas = consumo + deudasPag + prestamos;
  return { ingresos: ingresos, consumo: consumo, deudas: deudasPag, prestamos: prestamos, salidas: salidas, queda: ingresos - salidas };
}

function categoriasRegistro(ss, filtro) {
  const datos = obtenerRegistro(ss).getDataRange().getValues().slice(1);
  const porCat = {};
  datos.forEach(r => {
    if (r[6] !== 'PEN' || r[4] === CAT_PRESTAMO || !filtro(r)) return;
    porCat[r[4]] = (porCat[r[4]] || 0) + Number(r[5]);
  });
  return Object.keys(porCat).sort((a, b) => porCat[b] - porCat[a]).map(c => '• ' + c + ': ' + soles(porCat[c]));
}

function reporteMes(ss, hoja) {
  const d = datosMes(hoja);
  const l = ['📊 ' + hoja.getName(),
    'Ingresos: ' + soles(d.ingresos),
    'Consumo: ' + soles(d.consumo),
    'Pago de deudas: ' + soles(d.deudas),
    'Préstamos dados: ' + soles(d.prestamos),
    'Total salidas: ' + soles(d.salidas),
    'Te quedó: ' + soles(d.queda)];
  const cats = categoriasRegistro(ss, r => r[1] === hoja.getName());
  if (cats.length) { l.push(''); l.push('Por categoría (registrado con el bot):'); cats.forEach(c => l.push(c)); }
  return l.join('\n');
}

function reporteAnual(ss, anio) {
  const hojas = hojasDeMes(ss).filter(s => anioDeHoja(s.getName()) === anio);
  if (!hojas.length) return 'No encontré hojas del año ' + anio + '.';
  const t = { ingresos: 0, consumo: 0, deudas: 0, prestamos: 0, salidas: 0, queda: 0 };
  const l = ['📅 Resumen ' + anio, ''];
  hojas.forEach(h => {
    const d = datosMes(h);
    Object.keys(t).forEach(k => t[k] += d[k]);
    l.push('• ' + h.getName() + ': ingresos ' + soles(d.ingresos) + ' · salidas ' + soles(d.salidas) + ' · quedó ' + soles(d.queda));
  });
  l.push('');
  l.push('TOTAL ' + anio);
  l.push('Ingresos: ' + soles(t.ingresos));
  l.push('Consumo: ' + soles(t.consumo));
  l.push('Pago de deudas: ' + soles(t.deudas));
  l.push('Préstamos dados: ' + soles(t.prestamos));
  l.push('Total salidas: ' + soles(t.salidas));
  l.push('Te quedó (suma de los meses): ' + soles(t.queda));
  const cats = categoriasRegistro(ss, r => r[0] instanceof Date && r[0].getFullYear() === anio);
  if (cats.length) { l.push(''); l.push('Por categoría (solo lo registrado con el bot):'); cats.forEach(c => l.push(c)); }
  return l.join('\n');
}

/** /resumen · /resumen noviembre · /resumen noviembre 2026 · /resumen anual · /resumen anual 2026 · /resumen 2026 */
function resumen(chatId, args) {
  const ss = SpreadsheetApp.openById(prop('SHEET_ID'));
  const t = norm(args);
  const am = t.match(/\b(20\d{2})\b/);
  const anio = am ? Number(am[1]) : null;
  const mes = indiceMes(t);
  const hoy = hoyLima();
  if (/\b(anual|ano)\b/.test(t) || (anio && mes < 0)) {
    return enviar(chatId, reporteAnual(ss, anio || hoy.getFullYear()));
  }
  const m = mes >= 0 ? mes : hoy.getMonth();
  const y = anio || hoy.getFullYear();
  const hojas = buscarHojasMes(ss, m, y);
  if (!hojas.length) return enviar(chatId, 'No encontré una hoja para ' + MESES[m] + ' ' + y + '.');
  enviar(chatId, hojas.map(h => reporteMes(ss, h)).join('\n\n———\n\n'));
}

// ---------- Dashboard ----------

/** Crea o actualiza la hoja DASHBOARD (tablas con fórmulas vivas + gráficos). */
function actualizarDashboard(ss) {
  obtenerRegistro(ss); obtenerIngresos(ss); obtenerDeudas(ss, 'DEUDORES'); obtenerDeudas(ss, 'DEUDAS');
  let sh = ss.getSheetByName('DASHBOARD');
  if (!sh) sh = ss.insertSheet('DASHBOARD');
  sh.getCharts().forEach(c => sh.removeChart(c));
  sh.clear();

  const meses = hojasDeMes(ss).map(s => s.getName());
  const n = meses.length;
  const q = nombre => "'" + nombre.replace(/'/g, "''") + "'";
  const dinero = '#,##0.00';

  sh.getRange('A1').setValue('DASHBOARD DE INGRESOS Y GASTOS').setFontWeight('bold').setFontSize(14);
  sh.getRange('A2').setValue('Se calcula solo desde tus hojas por mes. Consumo = salidas sin deudas ni préstamos.');
  sh.getRange('A3').setValue('Me deben (pendiente)').setFontWeight('bold');
  sh.getRange('B3').setFormula('=SUMIF(DEUDORES!G3:G,FALSE,DEUDORES!E3:E)').setNumberFormat(dinero);
  sh.getRange('D3').setValue('Debo (pendiente)').setFontWeight('bold');
  sh.getRange('E3').setFormula('=SUMIF(DEUDAS!G3:G,FALSE,DEUDAS!E3:E)').setNumberFormat(dinero);

  // --- Por mes ---
  const r0 = 6;
  sh.getRange(r0 - 1, 1).setValue('POR MES').setFontWeight('bold');
  sh.getRange(r0, 1, 1, 8).setValues([['Mes', 'Ingresos', 'Consumo', 'Pago de deudas', 'Préstamos dados', 'Total salidas', 'Te quedó', 'Año']])
    .setFontWeight('bold').setBackground('#d9e2f3');
  const ini = r0 + 1, fin = r0 + n;
  if (n) {
    const filas = meses.map((nombre, i) => {
      const r = ini + i, h = q(nombre);
      return [nombre,
        '=N(' + h + '!E3)',
        '=F' + r + '-D' + r + '-E' + r,
        '=SUMIF(' + h + '!B4:B1000,"DEUDA*",' + h + '!C4:C1000)',
        '=SUMIF(' + h + '!B4:B1000,"PRESTAMO*",' + h + '!C4:C1000)',
        '=IFERROR(INDEX(' + h + '!C:C,MATCH("TOTAL",' + h + '!B:B,0)),0)',
        '=B' + r + '-F' + r,
        anioDeHoja(nombre)];
    });
    sh.getRange(ini, 1, n, 8).setValues(filas);
    sh.getRange(ini, 2, n, 6).setNumberFormat(dinero);
  }

  // --- Por año ---
  const anios = [];
  meses.forEach(m => { const a = anioDeHoja(m); if (anios.indexOf(a) < 0) anios.push(a); });
  anios.sort();
  const ra = Math.max(fin, r0) + 3;
  sh.getRange(ra - 1, 1).setValue('POR AÑO').setFontWeight('bold');
  sh.getRange(ra, 1, 1, 7).setValues([['Año', 'Ingresos', 'Consumo', 'Pago de deudas', 'Préstamos dados', 'Total salidas', 'Te quedó']])
    .setFontWeight('bold').setBackground('#d9e2f3');
  if (anios.length && n) {
    const filasA = anios.map((a, i) => {
      const r = ra + 1 + i;
      const f = ['B', 'C', 'D', 'E', 'F', 'G'].map(c => '=SUMIF($H$' + ini + ':$H$' + fin + ',$A' + r + ',' + c + '$' + ini + ':' + c + '$' + fin + ')');
      return [a].concat(f);
    });
    sh.getRange(ra + 1, 1, anios.length, 7).setValues(filasA);
    sh.getRange(ra + 1, 2, anios.length, 6).setNumberFormat(dinero);
  }

  // --- Por categoría (REGISTRO) con selector de año ---
  const rc = ra + anios.length + 4;
  sh.getRange(rc - 1, 1).setValue('GASTOS POR CATEGORÍA (solo lo registrado con el bot)').setFontWeight('bold');
  sh.getRange(rc, 1).setValue('Año:').setFontWeight('bold');
  sh.getRange(rc, 2).setFormula('=YEAR(TODAY())');
  if (anios.length) {
    sh.getRange(rc, 2).setDataValidation(SpreadsheetApp.newDataValidation().requireValueInList(anios.map(String), true).build());
  }
  sh.getRange(rc + 1, 1, 1, 2).setValues([['Categoría', 'Total (S/)']]).setFontWeight('bold').setBackground('#d9e2f3');
  CATEGORIAS.forEach((cat, i) => {
    const r = rc + 2 + i;
    sh.getRange(r, 1).setValue(cat);
    sh.getRange(r, 2).setFormula('=SUMIFS(REGISTRO!$F:$F,REGISTRO!$E:$E,$A' + r + ',REGISTRO!$G:$G,"PEN",REGISTRO!$A:$A,">="&DATE($B$' + rc + ',1,1),REGISTRO!$A:$A,"<="&DATE($B$' + rc + ',12,31))').setNumberFormat(dinero);
  });
  const rt = rc + 2 + CATEGORIAS.length;
  sh.getRange(rt, 1).setValue('TOTAL').setFontWeight('bold');
  sh.getRange(rt, 2).setFormula('=SUM(B' + (rc + 2) + ':B' + (rt - 1) + ')').setNumberFormat(dinero).setFontWeight('bold');

  sh.setColumnWidth(1, 230);
  for (let c = 2; c <= 8; c++) sh.setColumnWidth(c, 120);

  // --- Gráficos ---
  if (n) {
    sh.insertChart(sh.newChart().setChartType(Charts.ChartType.COLUMN)
      .addRange(sh.getRange(r0, 1, n + 1, 5))
      .setPosition(5, 10, 0, 0)
      .setOption('title', 'Ingresos, consumo, deudas y préstamos por mes')
      .setOption('width', 760).setOption('height', 340)
      .build());
  }
  sh.insertChart(sh.newChart().setChartType(Charts.ChartType.PIE)
    .addRange(sh.getRange(rc + 1, 1, CATEGORIAS.length + 1, 2))
    .setPosition(24, 10, 0, 0)
    .setOption('title', 'Gasto por categoría (año elegido)')
    .setOption('width', 560).setOption('height', 340)
    .build());
  return sh;
}

function enviarDashboard(chatId) {
  const ss = SpreadsheetApp.openById(prop('SHEET_ID'));
  const sh = actualizarDashboard(ss);
  enviar(chatId, '📈 Dashboard actualizado:\n' + ss.getUrl() + '#gid=' + sh.getSheetId());
}

/** Para crearlo a mano desde el editor. */
function crearDashboard() {
  actualizarDashboard(SpreadsheetApp.openById(prop('SHEET_ID')));
}

// ---------- Utilidades ----------

function obtenerImagen(msg) {
  let fileId = null, mime = 'image/jpeg';
  if (msg.photo && msg.photo.length) {
    fileId = msg.photo[msg.photo.length - 1].file_id;      // la de mayor resolución
  } else if (msg.document && /^image\//.test(msg.document.mime_type || '')) {
    fileId = msg.document.file_id;
    mime = msg.document.mime_type;
  }
  if (!fileId) return null;

  const token = prop('TELEGRAM_TOKEN');
  const info = JSON.parse(UrlFetchApp.fetch('https://api.telegram.org/bot' + token + '/getFile?file_id=' + fileId).getContentText());
  const blob = UrlFetchApp.fetch('https://api.telegram.org/file/bot' + token + '/' + info.result.file_path).getBlob();
  return { mime: mime, b64: Utilities.base64Encode(blob.getBytes()) };
}

function enviar(chatId, texto) {
  UrlFetchApp.fetch('https://api.telegram.org/bot' + prop('TELEGRAM_TOKEN') + '/sendMessage', {
    method: 'post',
    contentType: 'application/json',
    payload: JSON.stringify({ chat_id: chatId, text: texto }),
    muteHttpExceptions: true
  });
}

function simbolo(moneda) {
  return moneda === 'USD' ? 'US$ ' : 'S/ ';
}

function prop(k) {
  return PropertiesService.getScriptProperties().getProperty(k);
}

// ---------- Herramientas ----------

function diagnostico() {
  const r = UrlFetchApp.fetch('https://api.telegram.org/bot' + prop('TELEGRAM_TOKEN') + '/getWebhookInfo');
  console.log(r.getContentText());
}
