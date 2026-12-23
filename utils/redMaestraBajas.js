/**
 * Bajas de la Red Maestra (RM) de Claro (claude/modulo recursoshumanos.md §74, migración 119) — reglas puras.
 *
 * - Lectura del Excel de bajas ("BAJAS PLANTILLA RM ASISTE"): el histórico de bajas que lleva la encargada de la
 *   RM. Columnas por NOMBRE: CEDULA, Nombre, Cargo, Campaña, NOVEDADES, Estado, ESTA REAL RM, ESTADO RM,
 *   RQ ESCALADO (el requerimiento), FECHA DE ENVIO, OBSERVACIÓN, ESTADO RQ. Todo se guarda tal cual; en muchas
 *   filas "Cargo" trae la sede y FECHA DE ENVIO trae texto, y así se conserva.
 * - Acción en la RM de un retiro o de un ingreso: "hecha", "en trámite" o "falta" (accionRM).
 * - Quién no se gestiona en la RM (gestionRM, §74.6): los agentes de Pymes van "escalado a especialista" y quien tiene
 *   una observación de NUNCA / FRAUDE "no se gestiona".
 *
 * Sin base de datos: lo usan models/RedMaestra.js y tests/rrhh/redMaestraBajas.test.js.
 */
const { texto, normalizarCedula, normalizarEncabezado, fechaISO } = require('./redMaestra');

const COLUMNAS_BAJAS = {
    cedula: ['cedula', 'numero documento', 'numero de documento', 'identificacion'],
    nombre: ['nombre', 'nombre completo'],
    cargo: ['cargo'],
    campania: ['campana'],
    novedades: ['novedades', 'novedad'],
    estado: ['estado', 'estado agente'],
    estado_real_rm: ['esta real rm', 'estado real rm', 'cargo rm'],
    estado_rm: ['estado rm'],
    requerimiento: ['rq escalado', 'requerimiento', 'rq', 'req'],
    fecha_envio: ['fecha de envio', 'fecha envio'],
    observacion: ['observacion', 'observaciones'],
    estado_rq: ['estado rq', 'estado requerimiento', 'estado del requerimiento']
};

// Largo de cada columna en red_maestra_baja: lo que pase se recorta (es un histórico, no se rechaza la fila).
const LARGOS = {
    cedula: 30, nombre: 200, cargo: 120, campania: 120, novedades: 500, estado: 60, estado_real_rm: 120,
    estado_rm: 120, requerimiento: 60, fecha_envio_texto: 120, observacion: 500, estado_rq: 120
};

const recortar = (v, n) => (v && v.length > n ? v.slice(0, n) : v);

function detectarColumnasBajas(encabezados) {
    const col = {};
    (encabezados || []).forEach((h, i) => {
        const n = normalizarEncabezado(h);
        if (!n) return;
        for (const [clave, alias] of Object.entries(COLUMNAS_BAJAS)) {
            if (col[clave] === undefined && alias.includes(n)) col[clave] = i;
        }
    });
    return col;
}

/**
 * Filas crudas (array de arrays, fila 0 = encabezados) → { columnas, faltantes, filas, sin_cedula }.
 * Las filas sin cédula no se guardan (se cuentan en sin_cedula con su número de fila).
 */
function leerFilasBajas(filasCrudas) {
    const columnas = detectarColumnasBajas(filasCrudas[0]);
    const faltantes = columnas.cedula === undefined ? ['CEDULA'] : [];
    const filas = [];
    const sinCedula = [];
    const celda = (cruda, clave) => (columnas[clave] === undefined ? null : cruda[columnas[clave]]);
    for (let i = 1; i < filasCrudas.length; i++) {
        const cruda = filasCrudas[i] || [];
        if (cruda.every((v) => v === null || v === undefined || String(v).trim() === '')) continue;
        const cedula = normalizarCedula(celda(cruda, 'cedula'));
        if (!cedula) { sinCedula.push(i + 1); continue; }
        const fechaCruda = celda(cruda, 'fecha_envio');
        const fecha = fechaISO(fechaCruda);
        const f = {
            fila: i + 1,
            cedula,
            nombre: texto(celda(cruda, 'nombre')),
            cargo: texto(celda(cruda, 'cargo')),
            campania: texto(celda(cruda, 'campania')),
            novedades: texto(celda(cruda, 'novedades')),
            estado: texto(celda(cruda, 'estado'))?.toUpperCase() ?? null,
            estado_real_rm: texto(celda(cruda, 'estado_real_rm')),
            estado_rm: texto(celda(cruda, 'estado_rm')),
            requerimiento: texto(celda(cruda, 'requerimiento'))?.toUpperCase() ?? null,
            fecha_envio: fecha,
            // FECHA DE ENVIO que no es fecha ("PENDIENTE", "27/04/2023 - 08/05/2023") se guarda como texto.
            fecha_envio_texto: fecha ? null : texto(fechaCruda),
            observacion: texto(celda(cruda, 'observacion')),
            estado_rq: texto(celda(cruda, 'estado_rq'))
        };
        for (const [k, n] of Object.entries(LARGOS)) f[k] = recortar(f[k], n);
        filas.push(f);
    }
    return { columnas, faltantes, filas, sin_cedula: sinCedula };
}

/** Lee el Excel de bajas (buffer). Toma la primera hoja. */
function parsearArchivoBajas(buffer, XLSX = require('xlsx')) {
    const wb = XLSX.read(buffer, { type: 'buffer' });
    const hoja = wb.Sheets[wb.SheetNames[0]];
    const filasCrudas = XLSX.utils.sheet_to_json(hoja, { header: 1, raw: true, defval: null });
    return { hoja: wb.SheetNames[0], ...leerFilasBajas(filasCrudas) };
}

// ── Acción en la Red Maestra ────────────────────────────────────────────────────────────────────

const plano = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/\s+/g, ' ').trim();

/** El requerimiento es de retiro (observación RETIRO, BAJA o CESE). */
const esReqRetiro = (observacion) => /RETIRO|BAJA|CESE|CESAR/.test(plano(observacion));
/** El requerimiento es de otro movimiento (ingreso, cambio de campaña, ascenso, traslado). */
const esReqOtroMovimiento = (observacion) => /INGRESO|CAMBIO|ASCENSO|TRASLADO/.test(plano(observacion));

/** Estado del requerimiento que sigue abierto en Claro: enviado y sin respuesta final. */
function reqEnCurso(estadoRq) {
    const e = plano(estadoRq);
    return e.startsWith('EN CURSO') || e.startsWith('INICIADA') || e.startsWith('EN PROCESO') || e.includes('ESCALADO');
}

const ACCIONES = { HECHA: 'hecha', EN_TRAMITE: 'en_tramite', FALTA: 'falta', ESPECIALISTA: 'especialista', NO_GESTIONABLE: 'no_gestionable' };

/**
 * Observación que saca a la persona de la gestión de la RM (§74.6): "NUNCA RED MAESTRA FRAUDE", "NO SE PUEDE
 * INGRESAR NUNCA EN SSFF"… Se busca en las novedades de la RM, en las observaciones de sus requerimientos y en las
 * NOVEDADES / OBSERVACIÓN de sus filas del Excel de bajas. El mismo patrón va en SQL (REGEXP) para el portal de los
 * jefes (retiroEquipoRepository).
 */
const PATRON_NO_GESTIONABLE = 'NUNCA|FRAUDE';
const esNoGestionable = (...textos) => textos.some((t) => new RegExp(PATRON_NO_GESTIONABLE).test(plano(t)));

/** Agente de Pymes (campaña de RRHH, campaña RM o campaña del Excel de bajas): lo gestiona el especialista. */
const esPymes = (...campanias) => campanias.some((c) => /\bPYMES?\b/.test(plano(c)));

/**
 * Gestión de la persona en la RM (§74.6), que manda sobre la acción calculada:
 *  - 'no_gestionable': tiene una observación de NUNCA / FRAUDE. Se ve en el historial, pero no se le registra nada.
 *  - 'especialista':   agente de Pymes. La encargada de la RM no lo gestiona: va escalado a especialista.
 *  - null:             la acción normal (hecha / en trámite / falta).
 */
function gestionRM({ campanias = [], textos = [] } = {}) {
    if (esNoGestionable(...textos)) return ACCIONES.NO_GESTIONABLE;
    if (esPymes(...campanias)) return ACCIONES.ESPECIALISTA;
    return null;
}

/**
 * Acción en la RM de un movimiento, a partir del estado RM y de su requerimiento:
 *  - tipo 'retiro':  hecha SOLO si el requerimiento de retiro está FINALIZADO (de retiro = todo el que no sea de
 *                    ingreso, cambio de campaña, ascenso o traslado). Desde §74.8 el INACTIVO RM sin el requerimiento
 *                    finalizado queda en trámite: el retiro pasa a Bajas cuando su requerimiento queda FINALIZADA;
 *                    en trámite si el estado RM es INACTIVO RM, RQ EN CURSO / ESCALADO o hay un requerimiento de
 *                    retiro abierto (EN CURSO, INICIADA, EN PROCESO, escalado, o con número y sin estado);
 *                    falta en otro caso (sin requerimiento, PENDIENTE, NO SE TRAMITO…).
 *  - tipo 'ingreso': igual, pero hecha con ACTIVO RM (no "ACTIVO EN/CON OTRO ALIADO") y el requerimiento que
 *                    cuenta es el que no es de retiro.
 * En el Excel de bajas, "ACTIVO RM" con el RQ de RETIRO FINALIZADA (861 filas) es una baja hecha: el estado RM de
 * esa hoja no siempre se actualizó; lo que manda es el requerimiento.
 */
function accionRM({ tipo, estado_rm: estadoRm, requerimiento, observacion, estado_rq: estadoRq }) {
    const est = plano(estadoRm);
    const retiro = tipo === 'retiro';
    // Para un retiro cuenta todo requerimiento que no sea de otro movimiento (en el Excel de bajas, "RQ ESCALADO" o
    // sin observación también es la baja); para un ingreso, el que no es de retiro.
    const hayReq = Boolean(requerimiento || observacion || estadoRq);
    const reqDelTipo = hayReq && (retiro
        ? (esReqRetiro(observacion) || !esReqOtroMovimiento(observacion))
        : !esReqRetiro(observacion));
    if (!retiro && /^ACTIVO RM\b/.test(est)) return ACCIONES.HECHA;
    if (reqDelTipo && plano(estadoRq).startsWith('FINALIZ')) return ACCIONES.HECHA;
    if ((retiro && est.startsWith('INACTIVO')) || est.startsWith('RQ EN CURSO') || est.includes('ESCALADO')) return ACCIONES.EN_TRAMITE;
    if (reqDelTipo && (reqEnCurso(estadoRq) || (requerimiento && !plano(estadoRq)))) return ACCIONES.EN_TRAMITE;
    return ACCIONES.FALTA;
}

/** De varias acciones de la misma persona (Excel de bajas y RM del Gestor), la más avanzada. */
function mejorAccion(...acciones) {
    if (acciones.includes(ACCIONES.HECHA)) return ACCIONES.HECHA;
    if (acciones.includes(ACCIONES.EN_TRAMITE)) return ACCIONES.EN_TRAMITE;
    return ACCIONES.FALTA;
}

/**
 * Fechas de retiro en la RM que trae el Excel de bajas (§74.1): en ese Excel, FECHA DE ENVIO es la fecha en que se
 * retiró al agente de la Red Maestra. Para cada retirado de Claro con ficha y SIN fecha de retiro en la RM, la fecha
 * de envío más reciente de sus filas de baja (no de ingreso, cambio de campaña ni ascenso), si es una fecha real,
 * desde su ingreso y no futura. No pisa la fecha que ya registró el jefe o el admin.
 * @param filas    filas del Excel ya enlazadas (users_company_id)
 * @param retiros  [{ id, fecha_ingreso, fecha_retiro_rm }] retiros de Claro del contrato más reciente
 * @param hoy      'YYYY-MM-DD' de Bogotá
 * @returns [{ users_company_id, fecha }]
 */
function fechasRetiroRmDelExcel(filas, retiros, hoy) {
    const retiroDe = new Map(retiros.map((r) => [r.id, r]));
    const mejor = new Map();
    for (const f of filas) {
        const r = f.users_company_id ? retiroDe.get(f.users_company_id) : null;
        if (!r || r.fecha_retiro_rm || !f.fecha_envio) continue;
        if (esReqOtroMovimiento(f.observacion) && !esReqRetiro(f.observacion)) continue;
        if (f.fecha_envio > hoy || (r.fecha_ingreso && f.fecha_envio < r.fecha_ingreso)) continue;
        if (!mejor.has(r.id) || f.fecha_envio > mejor.get(r.id)) mejor.set(r.id, f.fecha_envio);
    }
    return [...mejor.entries()].map(([id, fecha]) => ({ users_company_id: id, fecha }));
}

/** Primer día del mes de una fecha 'YYYY-MM-DD'. */
const inicioDeMes = (fecha) => `${String(fecha).slice(0, 7)}-01`;

module.exports = {
    COLUMNAS_BAJAS,
    ACCIONES,
    detectarColumnasBajas,
    leerFilasBajas,
    parsearArchivoBajas,
    esReqRetiro,
    esReqOtroMovimiento,
    accionRM,
    mejorAccion,
    PATRON_NO_GESTIONABLE,
    esNoGestionable,
    esPymes,
    gestionRM,
    fechasRetiroRmDelExcel,
    inicioDeMes
};
