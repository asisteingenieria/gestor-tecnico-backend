/**
 * Red Maestra (RM) de Claro — reglas puras del módulo (claude/modulo recursoshumanos.md §52).
 *
 * - Lectura de la plantilla en Excel ("PLANTILLA RM ASISTE"): columnas por NOMBRE, no por posición.
 *   La CÉDULA es la llave (un PPT de 7 dígitos se busca también con el prefijo 600 de RRHH). Desde §73
 *   (migración 117) se guarda TODO lo que trae la plantilla tal cual: cédula, nombre, sede, campaña y
 *   estado agente como los escribe la RM (aparte de los de RRHH), y la fecha de envío que no es fecha
 *   como texto. DOCUMENTO se ignora (sale de la ficha).
 * - Homologación de los valores de las listas: "CAMBIO CAMPAÑA" = "CAMBIO DE CAMPAÑA".
 * - Armado del libro de descarga (mismas columnas de la plantilla + centro de costo y usuario SSFF).
 *
 * Sin base de datos: lo usa models/RedMaestra.js y lo prueban tests/rrhh/redMaestra.test.js.
 */
const { fechasReales } = require('./excelFechas');

/**
 * Listas desplegables (red_maestra_opcion.campo) con su etiqueta y la tabla donde viven.
 * "Estado agente" no es lista: sale del estado del contrato en RRHH (ver estadoAgente).
 * "Observación" tampoco: es texto libre del requerimiento (§73.2).
 */
const CAMPOS_OPCION = {
    cargo_rm: { etiqueta: 'Cargo RM', nivel: 'ficha' },
    estado_rm: { etiqueta: 'Estado RM', nivel: 'ficha' },
    estado_requerimiento: { etiqueta: 'Estado requerimiento', nivel: 'requerimiento' }
};

/** Columnas de la plantilla → clave interna. Los encabezados se comparan normalizados. */
const COLUMNAS = {
    documento: ['documento', 'tipo documento', 'tipo de documento'],
    cedula: ['cedula', 'numero documento', 'numero de documento', 'identificacion'],
    nombre: ['nombre completo', 'nombre'],
    sede: ['sede rm', 'sede'],
    campania: ['campana', 'campana rm'],
    estado_agente: ['estado agente'],
    novedades: ['novedades', 'novedad'],
    cargo_rm: ['cargo rm'],
    estado_rm: ['estado rm'],
    requerimiento: ['requerimiento', 'numero requerimiento', 'req'],
    fecha_envio: ['fecha de envio', 'fecha envio'],
    observacion: ['observacion', 'observaciones'],
    estado_requerimiento: ['estado requerimiento', 'estado del requerimiento']
};

const sinTildes = (s) => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '');

function normalizarEncabezado(s) {
    return sinTildes(s ?? '').toLowerCase().replace(/[._]/g, ' ').replace(/\s+/g, ' ').trim();
}

/** Texto de una celda o null si está vacía. */
function texto(v) {
    if (v === null || v === undefined) return null;
    const s = String(v).replace(/\s+/g, ' ').trim();
    return s === '' ? null : s;
}

/** Cédula comparable: sin puntos, comas ni espacios, en mayúsculas ("52.859.804" → "52859804"). */
function normalizarCedula(v) {
    const s = texto(v);
    if (!s) return null;
    // Una celda numérica puede llegar como "52859804.0": se quita el decimal antes de limpiar puntos.
    if (/^\d+\.0+$/.test(s)) return s.split('.')[0];
    return s.replace(/[.,\s-]/g, '').toUpperCase();
}

const PALABRAS_VACIAS = new Set(['DE', 'DEL', 'LA', 'LAS', 'EL', 'LOS', 'Y', 'EN']);

/**
 * Llave para homologar un valor de lista: sin tildes, mayúsculas, sin signos ni palabras vacías.
 * "Cambio campaña" y "CAMBIO DE CAMPAÑA" dan la misma llave; "WEB CALL BACK (IN)" → "WEB CALL BACK IN".
 */
function claveOpcion(v) {
    const s = texto(v);
    if (!s) return '';
    return sinTildes(s).toUpperCase()
        .replace(/[^A-Z0-9]+/g, ' ')
        .split(' ')
        .filter((p) => p && !PALABRAS_VACIAS.has(p))
        .join(' ');
}

/** Valor tal como se guarda en la lista cuando el cargue trae uno nuevo. */
const valorOpcion = (v) => texto(v)?.toUpperCase() ?? null;

/** Fecha de una celda (serial de Excel, Date, dd/mm/aaaa o aaaa-mm-dd) → 'YYYY-MM-DD' o null. */
function fechaISO(v) {
    if (v === null || v === undefined || v === '') return null;
    if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v.toISOString().slice(0, 10);
    if (typeof v === 'number') {
        if (!Number.isFinite(v) || v < 1) return null;
        // Serial de Excel (sistema 1900): día 0 = 1899-12-30. Se calcula en UTC para no correr el día.
        const ms = Date.UTC(1899, 11, 30) + Math.round(v) * 86400000;
        return new Date(ms).toISOString().slice(0, 10);
    }
    const s = String(v).trim();
    let m = s.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
    if (m) return valida(`${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`);
    m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
    if (m) return valida(`${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`);
    if (/^\d+(\.\d+)?$/.test(s)) return fechaISO(Number(s));
    return null;
}

function valida(iso) {
    const d = new Date(`${iso}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === iso ? iso : null;
}

/** Ubica cada columna conocida en la fila de encabezados. */
function detectarColumnas(encabezados) {
    const col = {};
    (encabezados || []).forEach((h, i) => {
        const n = normalizarEncabezado(h);
        if (!n) return;
        for (const [clave, alias] of Object.entries(COLUMNAS)) {
            if (col[clave] === undefined && alias.includes(n)) col[clave] = i;
        }
    });
    return col;
}

/**
 * Lee las filas crudas de la hoja (array de arrays, fila 0 = encabezados).
 * Devuelve { columnas, faltantes, filas: [{ fila, cedula, documento, nombre, novedades,
 * cargo_rm, estado_rm, requerimiento, fecha_envio, fecha_envio_texto, observacion, estado_requerimiento }] }.
 */
function leerFilas(filasCrudas) {
    const columnas = detectarColumnas(filasCrudas[0]);
    const faltantes = columnas.cedula === undefined ? ['CEDULA'] : [];
    const filas = [];
    const celda = (cruda, clave) => (columnas[clave] === undefined ? null : cruda[columnas[clave]]);
    for (let i = 1; i < filasCrudas.length; i++) {
        const cruda = filasCrudas[i] || [];
        if (cruda.every((v) => v === null || v === undefined || String(v).trim() === '')) continue;
        const fechaCruda = celda(cruda, 'fecha_envio');
        filas.push({
            fila: i + 1,
            cedula: normalizarCedula(celda(cruda, 'cedula')),
            documento: texto(celda(cruda, 'documento')),
            nombre: texto(celda(cruda, 'nombre')),
            sede: texto(celda(cruda, 'sede')),
            campania: texto(celda(cruda, 'campania')),
            estado_agente: texto(celda(cruda, 'estado_agente'))?.toUpperCase() ?? null,
            novedades: texto(celda(cruda, 'novedades')),
            cargo_rm: texto(celda(cruda, 'cargo_rm')),
            estado_rm: texto(celda(cruda, 'estado_rm')),
            requerimiento: texto(celda(cruda, 'requerimiento'))?.toUpperCase() ?? null,
            fecha_envio: fechaISO(fechaCruda),
            fecha_envio_texto: texto(fechaCruda),
            observacion: texto(celda(cruda, 'observacion')),
            estado_requerimiento: texto(celda(cruda, 'estado_requerimiento'))
        });
    }
    return { columnas, faltantes, filas };
}

/** Lee el archivo Excel (buffer). Toma la primera hoja. */
function parsearArchivo(buffer, XLSX = require('xlsx')) {
    const wb = XLSX.read(buffer, { type: 'buffer' });
    const hoja = wb.Sheets[wb.SheetNames[0]];
    const filasCrudas = XLSX.utils.sheet_to_json(hoja, { header: 1, raw: true, defval: null });
    return { hoja: wb.SheetNames[0], encabezados: filasCrudas[0] || [], ...leerFilas(filasCrudas) };
}

/**
 * El archivo es el Excel de bajas (RQ ESCALADO / ESTADO RQ en vez de REQUERIMIENTO / ESTADO REQUERIMIENTO): va en la
 * pestaña Bajas, no en el cargue de la RM (§74.3).
 */
function esExcelDeBajas(encabezados) {
    const n = (encabezados || []).map(normalizarEncabezado);
    return (n.includes('rq escalado') || n.includes('estado rq')) && !n.includes('requerimiento') && !n.includes('estado requerimiento');
}

// PPT de 7 dígitos → la forma con la que lo guarda RRHH (misma regla de domain/asistencia/asislock.js).
function cedulaPptConPrefijo(cedula) {
    return /^\d{7}$/.test(cedula ?? '') ? `600${cedula}` : null;
}

/** La fila trae un requerimiento: su número o, sin número, su fecha, observación o estado. */
function tieneRequerimiento(f) {
    return Boolean(f.requerimiento || f.fecha_envio_texto || f.observacion || f.estado_requerimiento);
}

/**
 * Resuelve las filas leídas contra el Gestor, sin escribir nada.
 * @param filas      salida de leerFilas().filas
 * @param empleados  [{ id, cedula, nombre, tipo_documento, es_claro_vigente }] de todos los empleados
 * @param opciones   [{ id, campo, valor }] de red_maestra_opcion
 * @returns { filas: [{ ...fila, users_company_id, nombre_gestor, errores, advertencias, ids }], opciones_nuevas }
 *   `ids` trae el id de cada lista o, si el valor no existe, `{ nuevo: 'VALOR' }`.
 */
/** Índices de los empleados por cédula y por identificación secundaria, para buscarEmpleado. */
function indiceEmpleados(empleados) {
    const porCedula = new Map();
    const porSecundaria = new Map(); // identificación secundaria (p. ej. principal PA + cédula venezolana, §73.5)
    const indexar = (mapa, valor, e) => {
        const c = normalizarCedula(valor);
        if (!c) return;
        if (!mapa.has(c)) mapa.set(c, []);
        mapa.get(c).push(e);
    };
    for (const e of empleados) {
        indexar(porCedula, e.cedula, e);
        indexar(porSecundaria, e.cedula_secundaria, e);
    }
    return { porCedula, porSecundaria };
}

/**
 * Ficha de una cédula de la RM: la identificación principal, luego el PPT de 7 dígitos con el prefijo 600
 * (asistencia.md §69) y, como último recurso, la identificación secundaria (§73.5).
 * Devuelve { empleado, error, advertencia }.
 */
function buscarEmpleado(indice, cedula) {
    let encontrados = indice.porCedula.get(cedula) || [];
    const ppt = encontrados.length === 0 ? cedulaPptConPrefijo(cedula) : null;
    if (ppt) encontrados = (indice.porCedula.get(ppt) || []).filter((e) => e.tipo_documento === 'PPT');
    let advertencia = null;
    if (encontrados.length === 0) {
        encontrados = indice.porSecundaria.get(cedula) || [];
        if (encontrados.length === 1) {
            const e = encontrados[0];
            advertencia = `Encontrada por la identificación secundaria: en RRHH es ${[e.tipo_documento, e.cedula].filter(Boolean).join(' ')}`;
        }
    }
    if (encontrados.length === 0) return { empleado: null, error: `La cédula ${cedula} no está registrada en el personal`, advertencia };
    if (encontrados.length > 1) return { empleado: null, error: `La cédula ${cedula} está en ${encontrados.length} fichas`, advertencia };
    return { empleado: encontrados[0], error: null, advertencia };
}

function resolverFilas(filas, empleados, opciones) {
    const indice = indiceEmpleados(empleados);
    const porClave = new Map(opciones.map((o) => [`${o.campo}|${claveOpcion(o.valor)}`, o]));
    const nuevas = new Map(); // campo|clave → { campo, valor }

    const resolverOpcion = (campo, valor) => {
        if (!valor) return null;
        const clave = `${campo}|${claveOpcion(valor)}`;
        const existente = porClave.get(clave);
        if (existente) return { id: existente.id, valor: existente.valor };
        if (!nuevas.has(clave)) nuevas.set(clave, { campo, valor: valorOpcion(valor) });
        return { nuevo: nuevas.get(clave).valor };
    };

    const resueltas = filas.map((f) => {
        const errores = [];
        const advertencias = [];
        let empleado = null;
        if (!f.cedula) {
            errores.push('Sin cédula');
        } else {
            const r = buscarEmpleado(indice, f.cedula);
            if (r.advertencia) advertencias.push(r.advertencia);
            if (r.error) errores.push(r.error);
            empleado = r.empleado;
        }
        if (empleado && !empleado.es_claro_vigente) {
            advertencias.push('No es un empleado vigente de Claro: aparecerá en la Red Maestra por tener datos de RM');
        }
        const conRequerimiento = tieneRequerimiento(f);
        if (!f.requerimiento && conRequerimiento) {
            advertencias.push('Sin número de requerimiento: se guarda el requerimiento sin número, con su fecha, observación y estado');
        }
        if (f.observacion && f.observacion.length > 500) errores.push('La observación pasa de 500 caracteres');
        if (f.fecha_envio_texto && !f.fecha_envio) {
            advertencias.push(`La fecha de envío no es una fecha ("${f.fecha_envio_texto}"): se guarda como texto`);
        }
        const ids = {};
        for (const campo of Object.keys(CAMPOS_OPCION)) {
            if (CAMPOS_OPCION[campo].nivel === 'requerimiento' && !conRequerimiento) continue;
            ids[campo] = resolverOpcion(campo, f[campo]);
        }
        const nuevosEnFila = Object.entries(ids)
            .filter(([, v]) => v && v.nuevo)
            .map(([campo, v]) => `${CAMPOS_OPCION[campo].etiqueta}: ${v.nuevo}`);
        if (nuevosEnFila.length) advertencias.push(`Valores nuevos en las listas: ${nuevosEnFila.join(', ')}`);
        return {
            ...f,
            users_company_id: empleado ? empleado.id : null,
            nombre_gestor: empleado ? empleado.nombre : null,
            errores,
            advertencias,
            ids
        };
    });

    return { filas: resueltas, opciones_nuevas: [...nuevas.values()] };
}

/**
 * Actualización masiva con la plantilla RM (§74.7). Compara cada fila ya resuelta (resolverFilas) con lo que hay en
 * el sistema y dice qué cambia, sin escribir nada:
 *  - estado_actualizacion 'nuevo' (la persona todavía no tenía datos de la RM), 'actualiza' (cambia algo) o
 *    'sin_cambios' (lo del archivo ya está guardado: no se escribe nada, ni la fecha de actualización);
 *  - cambios: etiquetas de lo que cambia ("Estado RM", "Requerimiento nuevo"…);
 *  - una celda vacía no cuenta como cambio, porque no borra lo guardado (aplicarCargue usa COALESCE);
 *  - quien no se gestiona en la RM (NUNCA / FRAUDE, §74.6) se omite con error;
 *  - una cédula repetida en el archivo: cuenta la última fila y las anteriores se omiten con error.
 * @param filas    salida de resolverFilas().filas
 * @param actuales Map users_company_id → { en_rm, gestion_rm, cedula_rm, nombre_rm, sede_rm, campania_rm,
 *                 estado_agente_rm, novedades, cargo_rm, estado_rm }
 * @param reqs     Map users_company_id → [{ numero, fecha_envio, fecha_envio_texto, observacion, estado_requerimiento }]
 */
const CAMPOS_FICHA_RM = [
    ['cedula', 'cedula_rm', 'Cédula RM'],
    ['nombre', 'nombre_rm', 'Nombre RM'],
    ['sede', 'sede_rm', 'Sede RM'],
    ['campania', 'campania_rm', 'Campaña RM'],
    ['estado_agente', 'estado_agente_rm', 'Estado agente RM'],
    ['novedades', 'novedades', 'Novedades']
];
const igualTexto = (a, b) => (texto(a) ?? '').toUpperCase() === (texto(b) ?? '').toUpperCase();
const igualOpcion = (a, b) => claveOpcion(a) === claveOpcion(b);

function marcarActualizacion(filas, actuales = new Map(), reqs = new Map()) {
    // La última fila de cada persona es la que vale.
    const ultima = new Map();
    for (const f of filas) if (f.users_company_id && !f.errores.length) ultima.set(f.users_company_id, f.fila);
    return filas.map((f) => {
        if (f.errores.length || !f.users_company_id) return { ...f, cambios: [], estado_actualizacion: null };
        const errores = [...f.errores];
        if (ultima.get(f.users_company_id) !== f.fila) {
            errores.push(`La persona se repite más abajo (fila ${ultima.get(f.users_company_id)}): cuenta esa fila`);
        }
        const actual = actuales.get(f.users_company_id) || null;
        if (actual?.gestion_rm === 'no_gestionable') {
            errores.push('No se gestiona en la Red Maestra (observación de NUNCA o FRAUDE): se omite');
        }
        if (errores.length) return { ...f, errores, cambios: [], estado_actualizacion: null };

        const cambios = [];
        for (const [campo, columna, etiqueta] of CAMPOS_FICHA_RM) {
            if (texto(f[campo]) && !igualTexto(f[campo], actual?.[columna])) cambios.push(etiqueta);
        }
        if (f.cargo_rm && !igualOpcion(f.cargo_rm, actual?.cargo_rm)) cambios.push('Cargo RM');
        if (f.estado_rm && !igualOpcion(f.estado_rm, actual?.estado_rm)) cambios.push('Estado RM');
        if (tieneRequerimiento(f)) {
            const propios = reqs.get(f.users_company_id) || [];
            const q = propios.find((r) => (f.requerimiento ? igualTexto(r.numero, f.requerimiento) : !r.numero));
            if (!q) {
                cambios.push('Requerimiento nuevo');
            } else {
                const fechaCambia = f.fecha_envio
                    ? f.fecha_envio !== q.fecha_envio
                    : (f.fecha_envio_texto && !igualTexto(f.fecha_envio_texto, q.fecha_envio_texto));
                if (fechaCambia) cambios.push('Fecha de envío');
                if (f.observacion && !igualTexto(f.observacion, q.observacion)) cambios.push('Observación');
                if (f.estado_requerimiento && !igualOpcion(f.estado_requerimiento, q.estado_requerimiento)) cambios.push('Estado requerimiento');
            }
        }
        const estado = !actual?.en_rm ? 'nuevo' : (cambios.length ? 'actualiza' : 'sin_cambios');
        return { ...f, cambios, estado_actualizacion: estado };
    });
}

/**
 * Tipo de personal por el cargo del contrato, para los totales de la Red Maestra: agentes, coordinadores,
 * backoffice y otros (staff: analistas, formadores, workforce, jefes y directores).
 * "JEFE DE BACKOFFICE" es staff, no backoffice; "COORDINADOR BACKOFFICE PE" es coordinador.
 */
const TIPOS_PERSONAL = { agente: 'Agentes', coordinador: 'Coordinadores', backoffice: 'Backoffice', otro: 'Otros (staff)' };

/**
 * "ESTADO AGENTE" de la RM = estado del empleado en RRHH (contrato más reciente): RETIRADO si está
 * retirado o inactivo; ACTIVO si está activo, en periodo de prueba o suspendido (sigue vinculado).
 */
function estadoAgente(estadoContrato) {
    if (!estadoContrato) return null;
    return ['retirado', 'inactivo'].includes(String(estadoContrato).toLowerCase()) ? 'RETIRADO' : 'ACTIVO';
}

/**
 * Instante por el que se ordena la RM (§73.6), más reciente primero: el retirado, por la última modificación del
 * retiro (o su registro); el activo, por cuándo RRHH registró la ficha. Devuelve milisegundos o null.
 */
function instanteOrden(r) {
    const v = r.estado_agente === 'RETIRADO'
        ? (r.retiro_modificado_en || r.retiro_registrado_en || r.registrado_en)
        : r.registrado_en;
    const t = v ? new Date(v).getTime() : NaN;
    return Number.isNaN(t) ? null : t;
}

/** Copia ordenada por instanteOrden, más reciente primero; sin fecha al final, por nombre. */
function ordenarRecientes(registros) {
    return [...registros].sort((a, b) => {
        const ta = instanteOrden(a), tb = instanteOrden(b);
        if (ta !== tb) return (tb ?? -Infinity) - (ta ?? -Infinity);
        return String(a.nombre || '').localeCompare(String(b.nombre || ''));
    });
}

function tipoPersonal(cargo) {
    const c = sinTildes(cargo || '').toUpperCase();
    if (/COORDINADOR/.test(c)) return 'coordinador';
    if (/\b(JEFE|DIRECTOR|GERENTE)\b/.test(c)) return 'otro';
    if (/BACK\s*OFFICE/.test(c)) return 'backoffice';
    if (/\b(AGENTE|ASESOR)\b/.test(c)) return 'agente';
    return 'otro';
}

/** Tipo de documento como lo escribe la RM: la cédula de ciudadanía es "CEDULA", lo demás su código. */
function documentoRM(codigo) {
    if (!codigo) return '';
    return codigo === 'CC' ? 'CEDULA' : codigo;
}

// Las columnas de la plantilla RM en su orden (§73) y, al final, las del Gestor.
const ENCABEZADOS_EXPORT = [
    'CEDULA', 'NOMBRE COMPLETO', 'SEDE RM', 'CAMPAÑA', 'NOVEDADES', 'ESTADO AGENTE', 'CARGO RM', 'ESTADO RM',
    'REQUERIMIENTO', 'FECHA DE ENVIO', 'OBSERVACIÓN', 'ESTADO REQUERIMIENTO',
    'DOCUMENTO', 'CENTRO DE COSTO', 'USUARIO SSFF', 'ESTADO EN GESTOR'
];

const ENCABEZADOS_REQUERIMIENTOS = [
    'CEDULA', 'NOMBRE COMPLETO', 'REQUERIMIENTO', 'FECHA DE ENVIO', 'OBSERVACIÓN', 'ESTADO REQUERIMIENTO'
];

const ANCHOS = {
    'NOMBRE COMPLETO': 38, 'CAMPAÑA': 18, 'CAMPAÑA GESTOR': 18, 'CENTRO DE COSTO': 24, 'NOVEDADES': 34, 'CARGO RM': 22,
    'REQUERIMIENTO': 20, 'OBSERVACIÓN': 22, 'ESTADO REQUERIMIENTO': 22, 'USUARIO SSFF': 16
};

const fechaCelda = (f) => {
    if (!f) return '';
    const iso = f instanceof Date ? f.toISOString().slice(0, 10) : String(f).slice(0, 10);
    const [a, m, d] = iso.split('-');
    return a && m && d ? `${d}/${m}/${a}` : '';
};

/**
 * Filas de la hoja "Red Maestra" (una por empleado, con su último requerimiento). CEDULA, NOMBRE COMPLETO,
 * CAMPAÑA y ESTADO AGENTE vienen de RRHH (§73.4); si la ficha de RRHH no los tiene, lo que trajo la RM.
 * El resto, como lo registró la RM.
 */
function filasExport(registros) {
    return registros.map((r) => ({
        'CEDULA': r.cedula || r.cedula_rm || '',
        'NOMBRE COMPLETO': r.nombre || r.nombre_rm || '',
        'SEDE RM': r.sede_rm || '',
        'CAMPAÑA': r.campania || r.campania_rm || '',
        'NOVEDADES': r.novedades || '',
        'ESTADO AGENTE': r.estado_agente || r.estado_agente_rm || '',
        'CARGO RM': r.cargo_rm || '',
        'ESTADO RM': r.estado_rm || '',
        'REQUERIMIENTO': r.req_numero || '',
        'FECHA DE ENVIO': fechaCelda(r.req_fecha_envio) || r.req_fecha_envio_texto || '',
        'OBSERVACIÓN': r.req_observacion || '',
        'ESTADO REQUERIMIENTO': r.req_estado || '',
        'DOCUMENTO': documentoRM(r.tipo_documento),
        'CENTRO DE COSTO': r.centro_costo || '',
        'USUARIO SSFF': r.usuario_ssff || '',
        'ESTADO EN GESTOR': r.estado_contrato || ''
    }));
}

function filasRequerimientos(requerimientos) {
    return requerimientos.map((q) => ({
        'CEDULA': q.cedula || q.cedula_rm || '',
        'NOMBRE COMPLETO': q.nombre || q.nombre_rm || '',
        'REQUERIMIENTO': q.numero || '',
        'FECHA DE ENVIO': fechaCelda(q.fecha_envio) || q.fecha_envio_texto || '',
        'OBSERVACIÓN': q.observacion || '',
        'ESTADO REQUERIMIENTO': q.estado_requerimiento || ''
    }));
}

function generarLibro(registros, requerimientos, XLSX = require('xlsx')) {
    const libro = XLSX.utils.book_new();
    const hoja = (filas, encabezados) => {
        const ws = XLSX.utils.json_to_sheet(filas, { header: encabezados });
        ws['!cols'] = encabezados.map((h) => ({ wch: ANCHOS[h] || Math.max(12, h.length + 2) }));
        ws['!autofilter'] = { ref: ws['!ref'] };
        fechasReales(ws, XLSX); // fechas reales: el filtro de Excel las agrupa por año, mes y día (§60)
        return ws;
    };
    XLSX.utils.book_append_sheet(libro, hoja(filasExport(registros), ENCABEZADOS_EXPORT), 'Red Maestra');
    XLSX.utils.book_append_sheet(libro, hoja(filasRequerimientos(requerimientos), ENCABEZADOS_REQUERIMIENTOS), 'Requerimientos');
    return XLSX.write(libro, { type: 'buffer', bookType: 'xlsx' });
}

module.exports = {
    CAMPOS_OPCION,
    indiceEmpleados,
    buscarEmpleado,
    texto,
    normalizarEncabezado,
    instanteOrden,
    ordenarRecientes,
    tieneRequerimiento,
    cedulaPptConPrefijo,
    TIPOS_PERSONAL,
    tipoPersonal,
    estadoAgente,
    normalizarCedula,
    claveOpcion,
    valorOpcion,
    fechaISO,
    detectarColumnas,
    leerFilas,
    parsearArchivo,
    esExcelDeBajas,
    resolverFilas,
    marcarActualizacion,
    documentoRM,
    filasExport,
    generarLibro
};
