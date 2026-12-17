const { combinarFechaHora } = require('../../utils/fechaBogota');
const { extraAbierto, dentroDeHoraExtra } = require('./asislock');
const { usaAsislock } = require('./fuenteMarcaje');

/**
 * Reglas puras de la integración con el molinete (ZKBioSecurity) para el staff: STAFF,
 * ADMINISTRATIVO y TECNOLOGIA. Sin E/S: el servicio reúne eventos, horario y parámetros y aquí
 * solo se decide qué produce cada marcación en la jornada. Ver asistencia.md §54.
 *
 * Decisiones de negocio (2026-11-03):
 *   - La cédula viene en `last_name` de acc_transaction; el `pin` es un código interno.
 *   - Primera marcación del día, por cualquier lector = entrada. El contador arranca ahí.
 *   - Las marcaciones intermedias son "cruces": NO cuentan como tiempo no laborado. Se guardan
 *     y se cuentan para la trazabilidad, pero no producen eventos de jornada.
 *   - Salida: una marcación por un lector de salida (…-Salida u …-Out) desde la ventana de salida del horario
 *     (hora de salida − minutos_habilitar_salida). Si no la hay, el cierre del día pone la salida en
 *     la última marcación del molinete (cierreService).
 *   - Tras la salida, si hay hora extra aprobada, una marcación en su franja la abre (inicio_extra)
 *     y la siguiente salida la cierra (fin_extra), como con AsisLock.
 */

const DEPARTAMENTOS_DEFECTO = ['STAFF', 'ADMINISTRATIVO', 'TECNOLOGIA'];

/**
 * reader_name → sentido. HADES nombra los lectores en español ('10.255.255.249-1-Entrada',
 * '10.255.255.252-2-Salida'); se aceptan también '-In' / '-Out'. Otro → 'desconocido'.
 */
function sentidoDeLector(lector) {
    const t = String(lector ?? '').trim().toLowerCase();
    if (t.endsWith('-in') || t.endsWith('-entrada')) return 'entrada';
    if (t.endsWith('-out') || t.endsWith('-salida')) return 'salida';
    return 'desconocido';
}

/**
 * Áreas de ZKBio donde también hay staff mal ubicado (§112): servicios generales, jefes que quedaron en
 * AGENTES CLARO… Se leen, pero cada marcación se acepta por la persona, no por el área: solo si su
 * ficha dice que no marca por AsisLock (fuenteMarcaje.usaAsislock). Los agentes de esas áreas quedan
 * fuera. VISITANTES no va: no tienen ficha.
 */
const DEPARTAMENTOS_POR_PERSONA_DEFECTO = [
    'SERVGENERALES', 'AGENTES CLARO', 'FORMACION', 'AGENTE OBAMA', 'CAFETERIA', 'ASISTE', 'CLIENTESCLARO', 'PUSHER',
    // §150: la persona contratada que ZKBio dejó en un área que no es la suya se lee igual, por su cédula.
    'VISITANTES', 'INFRAESTRUCTURA'
];

// Áreas de ZKBio que no le corresponden a un empleado contratado (§150): si su última marcación viene de una de
// ellas, Workforce ve la alerta para que el área encargada lo pase a su departamento.
const DEPARTAMENTOS_ALERTA_DEFECTO = ['VISITANTES'];
const DIAS_ALERTA_AREA_DEFECTO = 7;

const lista = (valor) => String(valor ?? '').split(',').map((d) => d.trim().toUpperCase()).filter(Boolean);

/** 'STAFF, administrativo,TECNOLOGIA' → ['STAFF','ADMINISTRATIVO','TECNOLOGIA']; vacío → los de defecto. */
function departamentosDe(valor) {
    const areas = lista(valor);
    return areas.length > 0 ? areas : [...DEPARTAMENTOS_DEFECTO];
}

/** Áreas que se aceptan por persona; sin parámetro → las de defecto; '-' → ninguna. */
function departamentosPorPersonaDe(valor) {
    if (String(valor ?? '').trim() === '-') return [];
    const areas = lista(valor);
    return areas.length > 0 ? areas : [...DEPARTAMENTOS_POR_PERSONA_DEFECTO];
}

/** Áreas que disparan la alerta; sin parámetro → las de defecto; '-' → ninguna. */
function departamentosAlertaDe(valor) {
    if (String(valor ?? '').trim() === '-') return [];
    const areas = lista(valor);
    return areas.length > 0 ? areas : [...DEPARTAMENTOS_ALERTA_DEFECTO];
}

const normalizarArea = (departamento) => String(departamento ?? '').trim().toUpperCase();

/** Todas las áreas que el intermediario debe leer, sin repetir. */
function areasDeLectura(params) {
    return [...new Set([
        ...departamentosDe(params.molinete_departamentos),
        ...departamentosPorPersonaDe(params.molinete_departamentos_por_persona)
    ])];
}

/**
 * Qué hacer con una marcación según su área: 'procesar' (área de staff, como siempre), 'por_persona'
 * (hay que mirar la ficha) o 'descartar' (área que no se lee).
 */
function tratamientoPorArea(departamento, params) {
    const area = normalizarArea(departamento);
    if (departamentosDe(params.molinete_departamentos).includes(area)) return 'procesar';
    if (departamentosPorPersonaDe(params.molinete_departamentos_por_persona).includes(area)) return 'por_persona';
    return 'descartar';
}

/** En un área por persona, se acepta quien según su ficha no marca por AsisLock. Sin ficha activa, no. */
// --- Biométrico de los días pasados que carga Workforce (§155) ---

const PPT_RRHH = /^600(\d{7})$/;
/** Cédulas con que buscar a alguien en ZKBio: la de RRHH y, si es un PPT con el 600, también sus 7 dígitos (§69). */
function cedulasEnZkbio(cedula) {
    const c = String(cedula ?? '').trim();
    if (!c) return [];
    const ppt = PPT_RRHH.exec(c);
    return ppt ? [c, ppt[1]] : [c];
}

const diaSiguiente = (fecha) => {
    const d = new Date(`${fecha}T12:00:00Z`);
    d.setUTCDate(d.getUTCDate() + 1);
    return d.toISOString().slice(0, 10);
};

/**
 * Agrupa los días pasados ({ empleadoId, fecha }) en lecturas a ZKBio de hasta `porLectura` personas, cada una con el
 * rango de hora de Bogotá [primer día, día siguiente al último) de esas personas. Las personas van ordenadas por su
 * primer día, para que los rangos de cada lectura queden cortos. `cedulaDe`: Map users_company_id → cédula de RRHH;
 * quien no tiene cédula se omite.
 * @returns {Array<{ cedulas: string[], desde: string, hasta: string, personas: number }>}
 */
function lecturasDeDias(dias, cedulaDe, porLectura = 20) {
    const porPersona = new Map();
    for (const { empleadoId, fecha } of dias) {
        const id = Number(empleadoId);
        if (!cedulasEnZkbio(cedulaDe.get(id)).length) continue;
        const p = porPersona.get(id) ?? { id, min: fecha, max: fecha };
        if (fecha < p.min) p.min = fecha;
        if (fecha > p.max) p.max = fecha;
        porPersona.set(id, p);
    }
    const personas = [...porPersona.values()].sort((a, b) => a.min.localeCompare(b.min) || a.id - b.id);
    const lecturas = [];
    for (let i = 0; i < personas.length; i += porLectura) {
        const grupo = personas.slice(i, i + porLectura);
        const min = grupo.reduce((m, p) => (p.min < m ? p.min : m), grupo[0].min);
        const max = grupo.reduce((m, p) => (p.max > m ? p.max : m), grupo[0].max);
        lecturas.push({
            cedulas: grupo.flatMap((p) => cedulasEnZkbio(cedulaDe.get(p.id))),
            desde: `${min} 00:00:00`,
            hasta: `${diaSiguiente(max)} 00:00:00`,
            personas: grupo.length
        });
    }
    return lecturas;
}

/**
 * Deja solo las marcaciones de los días pedidos de cada persona: la lectura trae el rango completo del grupo.
 * `diasPorCedula`: Map cédula (como en ZKBio) → Set de fechas 'YYYY-MM-DD'. La fecha es la de la hora del evento.
 */
function marcacionesDeLosDias(filas, diasPorCedula) {
    return filas.filter((f) => diasPorCedula.get(String(f.cedula ?? '').trim())?.has(String(f.event_time).slice(0, 10)));
}

function aceptarPorFicha(ficha) {
    if (!ficha) return false;
    return !usaAsislock({ cargo: ficha.cargo, centroCosto: ficha.centro_costo });
}

const ordenar = (eventos) => [...eventos].sort((a, b) => a.ocurrido_en - b.ocurrido_en);
const ignorar = (motivo) => ({ accion: null, eventos: [], motivo });

/**
 * Qué produce una marcación del molinete en la jornada de ese día.
 * @param {Array}  eventos              jornada_evento del día
 * @param {Object|null} horario         horario_asignado del día
 * @param {Date}   instante             hora de la marcación (UTC)
 * @param {string} sentido              'entrada' | 'salida' | 'desconocido'
 * @param {string} fecha                fecha laboral 'YYYY-MM-DD'
 * @param {Array}  horasExtraAprobadas  hora_extra aprobadas ese día
 * @param {Object} parametros           asistencia_parametro (minutos_habilitar_salida)
 * @returns {{ accion: string|null, eventos: string[], motivo: string|null }}
 *          accion 'cruce' = marcación válida sin eventos de jornada.
 */
function decidirMarcacion({ eventos, horario, instante, sentido, fecha, horasExtraAprobadas = [], parametros }) {
    const ordenados = ordenar(eventos);
    const entrada = ordenados.find((e) => e.tipo === 'entrada');
    const ultimo = ordenados[ordenados.length - 1];

    // Marcación anterior a la entrada registrada, aunque la jornada ya esté cerrada: es la entrada real del día. Pasa
    // al recuperar días pasados cuando el Gestor solo tenía copia desde media jornada (backoffice el 4-dic, §139.1).
    // El cálculo toma la entrada más temprana, así que basta con agregarla.
    if (entrada && instante < entrada.ocurrido_en) return { accion: 'entrada', eventos: ['entrada'], motivo: null };

    // Jornada cerrada: solo cuenta si es su hora extra aprobada.
    if (ordenados.some((e) => e.tipo === 'salida')) {
        if (extraAbierto(ordenados)) {
            if (sentido !== 'salida') return { accion: 'cruce', eventos: [], motivo: 'en_hora_extra' };
            if (instante < ultimo.ocurrido_en) return ignorar('fuera_de_orden');
            return { accion: 'fin_extra', eventos: ['fin_extra'], motivo: null };
        }
        if (sentido !== 'salida' && dentroDeHoraExtra(instante, fecha, horasExtraAprobadas)) {
            return { accion: 'entrada_extra', eventos: ['inicio_extra'], motivo: null };
        }
        return ignorar('jornada_finalizada');
    }

    // Primera marcación del día (o una anterior a la entrada que ya había): es la entrada. El
    // cálculo toma la entrada más temprana, así que basta con agregarla.
    if (!entrada || instante < entrada.ocurrido_en) return { accion: 'entrada', eventos: ['entrada'], motivo: null };

    if (sentido === 'salida' && horario && !horario.es_descanso) {
        const horaSalida = combinarFechaHora(horario.fecha, horario.hora_salida);
        const habilitacion = new Date(horaSalida.getTime() - parametros.minutos_habilitar_salida * 60000);
        // jornada_evento es append-only: una salida anterior al último evento no se intercala.
        if (instante >= habilitacion && instante >= ultimo.ocurrido_en) {
            return { accion: 'salida', eventos: ['salida'], motivo: null };
        }
    }
    return { accion: 'cruce', eventos: [], motivo: null };
}

/**
 * Hora en que el cierre del día pone la salida: la última marcación válida del molinete posterior
 * a la entrada, o null si no hay ninguna (el cierre usa entonces la hora de salida del horario).
 * @param {Array} marcaciones  molinete_marcacion del día ({ ocurrido_en, resultado })
 * @param {Date}  entrada      instante de la entrada
 */
function salidaDeCierre(marcaciones, entrada) {
    let ultima = null;
    for (const m of marcaciones) {
        if (m.resultado === 'rechazado' || !m.ocurrido_en) continue;
        if (m.ocurrido_en > entrada && (!ultima || m.ocurrido_en > ultima)) ultima = m.ocurrido_en;
    }
    return ultima;
}

/**
 * Resumen del molinete de un día para las pantallas (trazabilidad, Equipo hoy).
 * @param {Array} marcaciones  del día, ordenadas por ocurrido_en ({ ocurrido_en, sentido, lector, accion, resultado })
 * @returns {Object|null} null si el molinete no registró nada válido ese día
 */
function resumenDelDia(marcaciones) {
    const validas = marcaciones.filter((m) => m.resultado !== 'rechazado');
    if (validas.length === 0) return null;
    const ultima = validas[validas.length - 1];
    return {
        total: validas.length,
        cruces_intermedios: validas.filter((m) => m.accion === 'cruce').length,
        primera: validas[0].ocurrido_en,
        ultima: { ocurrido_en: ultima.ocurrido_en, sentido: ultima.sentido },
        entradas: validas.filter((m) => m.sentido === 'entrada').length,
        salidas: validas.filter((m) => m.sentido === 'salida').length
    };
}

/**
 * Alertas de área (§150): empleados contratados cuya última marcación del periodo viene de un área de alerta. Si ya
 * marcan en otra área (lo corrigieron en ZKBio), la alerta desaparece sola.
 * @param {Array<{users_company_id, departamento, fecha, ocurrido_en}>} enAlerta  marcaciones en áreas de alerta
 * @param {Map<number, {departamento}>} ultimas  última marcación del periodo de cada persona (cualquier área)
 * @param {string[]} areasAlerta
 * @returns {Array<{users_company_id, departamento, marcaciones, dias, primera, ultima}>}
 */
function alertasDeArea(enAlerta, ultimas, areasAlerta) {
    const porPersona = new Map();
    for (const m of enAlerta) {
        const ultima = ultimas.get(m.users_company_id);
        if (!ultima || !areasAlerta.includes(normalizarArea(ultima.departamento))) continue;
        const area = normalizarArea(m.departamento);
        if (area !== normalizarArea(ultima.departamento)) continue;
        const a = porPersona.get(m.users_company_id) ?? { users_company_id: m.users_company_id, departamento: area,
            marcaciones: 0, fechas: new Set(), primera: m.ocurrido_en, ultima: m.ocurrido_en };
        a.marcaciones += 1;
        a.fechas.add(m.fecha);
        if (m.ocurrido_en < a.primera) a.primera = m.ocurrido_en;
        if (m.ocurrido_en > a.ultima) a.ultima = m.ocurrido_en;
        porPersona.set(m.users_company_id, a);
    }
    return [...porPersona.values()].map(({ fechas, ...a }) => ({ ...a, dias: fechas.size }));
}

/**
 * Estado biométrico de cada empleado (§151): en qué departamento de ZKBio marcó por última vez en el periodo, cuántas
 * veces, en cuántos días y en qué otros departamentos. estado: 'errado' (el último es un área de alerta), 'ok' o
 * 'sin_marcaciones'.
 * @param {number[]} usersCompanyIds
 * @param {Array<{users_company_id, departamento, fecha, ocurrido_en}>} marcaciones  del periodo
 * @param {string[]} areasAlerta
 */
function estadoBiometrico(usersCompanyIds, marcaciones, areasAlerta) {
    const porPersona = new Map();
    for (const m of marcaciones) {
        const a = porPersona.get(m.users_company_id) ?? { marcaciones: 0, fechas: new Set(), areas: new Set(), ultima: null, departamento: null, pines: new Map() };
        a.marcaciones += 1;
        a.fechas.add(m.fecha);
        const area = normalizarArea(m.departamento);
        if (area) a.areas.add(area);
        if (!a.ultima || m.ocurrido_en > a.ultima) { a.ultima = m.ocurrido_en; a.departamento = area || null; }
        // Usuario de ZKBio (pin) con que marcó (§153): dos o más = usuario duplicado en el biométrico.
        const pin = String(m.pin ?? '').trim() || '(sin pin)';
        const u = a.pines.get(pin) ?? { pin, departamento: null, marcaciones: 0, ultima: null };
        u.marcaciones += 1;
        if (!u.ultima || m.ocurrido_en > u.ultima) { u.ultima = m.ocurrido_en; u.departamento = area || null; }
        a.pines.set(pin, u);
        porPersona.set(m.users_company_id, a);
    }
    return usersCompanyIds.map((id) => {
        const a = porPersona.get(id);
        if (!a) return { users_company_id: id, estado: 'sin_marcaciones', departamento: null, otros_departamentos: [], marcaciones: 0, dias: 0, ultima: null, usuarios: [], duplicado: false };
        const usuarios = [...a.pines.values()].sort((x, y) => y.ultima - x.ultima);
        return {
            usuarios,
            duplicado: usuarios.length > 1,
            users_company_id: id,
            estado: a.departamento && areasAlerta.includes(a.departamento) ? 'errado' : 'ok',
            departamento: a.departamento,
            otros_departamentos: [...a.areas].filter((d) => d !== a.departamento).sort(),
            marcaciones: a.marcaciones,
            dias: a.fechas.size,
            ultima: a.ultima
        };
    });
}

module.exports = {
    estadoBiometrico,
    DEPARTAMENTOS_DEFECTO,
    DEPARTAMENTOS_ALERTA_DEFECTO,
    DIAS_ALERTA_AREA_DEFECTO,
    departamentosAlertaDe,
    alertasDeArea,
    DEPARTAMENTOS_POR_PERSONA_DEFECTO,
    sentidoDeLector,
    departamentosDe,
    departamentosPorPersonaDe,
    areasDeLectura,
    tratamientoPorArea,
    aceptarPorFicha,
    cedulasEnZkbio,
    lecturasDeDias,
    marcacionesDeLosDias,
    decidirMarcacion,
    salidaDeCierre,
    resumenDelDia
};
