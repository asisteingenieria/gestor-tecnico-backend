// ¿La persona cumplió la hora extra aprobada? (asistencia.md §113). Puro: el servicio trae la franja
// aprobada, la jornada de ese día con su entrada y su último registro (AsisLock o molinete) y el
// instante actual; aquí se decide el estado y cuántos minutos se cumplieron.
//
// Reglas (decididas con el usuario, 2026-12-04):
//   - Una hora extra no entra al reporte hasta que su franja termina y la jornada del día ya no está
//     abierta: mientras tanto es "programada".
//   - Cuenta lo cumplido: la parte de la franja en que la persona estuvo, entre su entrada y su
//     último registro del día. Si se fue antes, cuenta hasta su último registro ("parcial") y se
//     paga lo cumplido. Nunca más de lo aprobado.
//   - Sin jornada, ausente o sin nada dentro de la franja: "no_cumplio", cero minutos.
//   - Las horas extra viejas sin franja (antes de la 074) no se pueden medir: "sin_franja", cuentan
//     lo aprobado, como antes.

const { combinarFechaHora, sumarDias, instanteATextoBogota } = require('../../utils/fechaBogota');

const ESTADOS = ['programada', 'cumplio', 'parcial', 'no_cumplio', 'sin_franja'];
const JORNADA_ABIERTA = new Set(['en_curso', 'en_pausa']);
// Una jornada abierta deja la hora extra "programada" solo mientras la franja es reciente: el cierre nocturno
// (23:30) cierra la del día. Pasado este margen, una jornada que nunca se cerró (p. ej. antes de que producción
// tuviera crontab, §77) ya no espera: se mide con el último registro que haya (§113.1).
const ESPERA_JORNADA_ABIERTA_MS = 12 * 60 * 60 * 1000;

/** Franja aprobada como instantes; la que termina a la misma hora o antes cruza la medianoche. null sin horas. */
function franjaDe({ fecha, hora_inicio: horaInicio, hora_fin: horaFin }) {
    if (!horaInicio || !horaFin) return null;
    const inicio = combinarFechaHora(fecha, horaInicio);
    let fin = combinarFechaHora(fecha, horaFin);
    if (fin <= inicio) fin = combinarFechaHora(sumarDias(fecha, 1), horaFin);
    return { inicio, fin };
}

const minutosEntre = (a, b) => Math.max(0, Math.floor((b.getTime() - a.getTime()) / 60000));
const horaTexto = (instante) => (instante ? instanteATextoBogota(instante).slice(11, 19) : null);

/**
 * @param {{ fecha: string, hora_inicio: string|null, hora_fin: string|null, minutos_aprobados: number }} horaExtra
 * @param {{ estado: string, entrada: Date|null, ultimo_registro: Date|null }|null} jornada  la del día de la hora extra
 * @param {Date} ahora
 * @returns {{ estado: string, minutos_aprobados: number, minutos_cumplidos: number, ultimo_registro: string|null,
 *             cumplido_desde: Date|null, cumplido_hasta: Date|null }}
 */
function evaluarCumplimiento(horaExtra, jornada, ahora) {
    const aprobados = Math.max(0, Math.round(Number(horaExtra.minutos_aprobados) || 0));
    const ultimo = jornada?.ultimo_registro ?? jornada?.entrada ?? null;
    const resultado = (estado, minutos = 0, desde = null, hasta = null) => ({
        estado,
        minutos_aprobados: aprobados,
        minutos_cumplidos: minutos,
        ultimo_registro: horaTexto(ultimo),
        cumplido_desde: desde,
        cumplido_hasta: hasta
    });

    const franja = franjaDe(horaExtra);
    if (!franja) return resultado('sin_franja', aprobados);
    const esperaJornada = jornada && JORNADA_ABIERTA.has(jornada.estado) && ahora - franja.fin < ESPERA_JORNADA_ABIERTA_MS;
    if (ahora < franja.fin || esperaJornada) return resultado('programada');
    if (!jornada?.entrada) return resultado('no_cumplio');

    const desde = jornada.entrada > franja.inicio ? jornada.entrada : franja.inicio;
    const hasta = ultimo < franja.fin ? ultimo : franja.fin;
    const minutos = Math.min(minutosEntre(desde, hasta), aprobados);
    if (minutos <= 0) return resultado('no_cumplio');
    return resultado(minutos >= aprobados ? 'cumplio' : 'parcial', minutos, desde, hasta);
}

/**
 * ¿Vino el domingo de la malla? (§125). Igual que la hora extra, pero contra el turno del domingo y los minutos que
 * calculó la jornada (que ya descuentan pausas):
 *   - programada: el turno no ha terminado, o la jornada sigue abierta dentro de la espera de 12 h → aún no se sabe.
 *   - abierta: la jornada nunca se cerró (pasadas las 12 h) → no se paga hasta que se cierre.
 *   - no_cumplio: sin jornada, ausente o sin minutos trabajados.
 *   - cumplio: trabajó lo programado o más (se paga lo programado); parcial: trabajó menos (se paga lo trabajado).
 * @param {{ fecha: string, hora_entrada: string, hora_salida: string, minutos_programados: number,
 *           jornada: { estado: string, entrada: Date|null, ultimo_registro: Date|null, minutos_trabajados: number }|null }} domingo
 * @returns {{ estado: string, entrada: string|null, ultimo_registro: string|null, minutos_trabajados: number }}
 */
function evaluarDomingo({ fecha, hora_entrada: horaEntrada, hora_salida: horaSalida, minutos_programados: programados, jornada }, ahora) {
    const trabajados = Math.max(0, Math.round(Number(jornada?.minutos_trabajados) || 0));
    const resultado = (estado) => ({
        estado,
        entrada: horaTexto(jornada?.entrada ?? null),
        ultimo_registro: horaTexto(jornada?.ultimo_registro ?? jornada?.entrada ?? null),
        minutos_trabajados: trabajados
    });
    const turno = franjaDe({ fecha, hora_inicio: horaEntrada, hora_fin: horaSalida });
    if (turno && ahora < turno.fin) return resultado('programada');
    if (jornada && JORNADA_ABIERTA.has(jornada.estado)) {
        return resultado(turno && ahora - turno.fin < ESPERA_JORNADA_ABIERTA_MS ? 'programada' : 'abierta');
    }
    if (!jornada || jornada.estado !== 'finalizada' || trabajados <= 0) return resultado('no_cumplio');
    return resultado(trabajados >= (Number(programados) || 0) ? 'cumplio' : 'parcial');
}

/** Lleva unos tramos a un total de minutos (reparto proporcional, por mayor residuo). Si ya caben, igual. */
function ajustarTramos(tramos, minutos) {
    const total = tramos.reduce((acc, t) => acc + t.minutos, 0);
    if (total <= minutos) return tramos.map((t) => ({ ...t }));
    if (minutos <= 0) return [];
    const partes = tramos.map((t) => {
        const exacto = (t.minutos * minutos) / total;
        return { clase: t.clase, minutos: Math.floor(exacto), resto: exacto - Math.floor(exacto) };
    });
    let faltan = minutos - partes.reduce((acc, p) => acc + p.minutos, 0);
    for (const p of [...partes].sort((a, b) => b.resto - a.resto)) {
        if (faltan <= 0) break;
        p.minutos += 1;
        faltan -= 1;
    }
    return partes.filter((p) => p.minutos > 0).map(({ clase, minutos: m }) => ({ clase, minutos: m }));
}

/**
 * Tramos que van al reporte: los aprobados si cumplió (o si es vieja sin franja), los de la parte
 * cumplida —ya clasificada por el servicio— si fue parcial, y ninguno si no cumplió o está programada.
 */
function tramosDelReporte(cumplimiento, tramosAprobados, tramosParte = []) {
    if (cumplimiento.estado === 'cumplio' || cumplimiento.estado === 'sin_franja') return tramosAprobados;
    if (cumplimiento.estado === 'parcial') return ajustarTramos(tramosParte, cumplimiento.minutos_cumplidos);
    return [];
}

// Lo que se paga (§113): cumplió, parcial y las viejas sin franja. Programadas y no cumplidas no van al reporte.
const PAGABLES = new Set(['cumplio', 'parcial', 'sin_franja']);
const esPagable = (estadoCumplimiento) => PAGABLES.has(estadoCumplimiento);

/**
 * Categoría única de una hora extra para los filtros de "Horas extra" y la auditoría de financiera:
 * pendiente (por aprobar), por_cumplir (aprobada, la franja no ha terminado), cumplida (cumplió, parcial o
 * vieja sin franja), no_cumplida, rechazada o cancelada.
 */
function categoriaDe(estadoSolicitud, estadoCumplimiento = null) {
    if (estadoSolicitud !== 'aprobada') return estadoSolicitud; // pendiente | rechazada | cancelada
    if (estadoCumplimiento === 'programada') return 'por_cumplir';
    if (estadoCumplimiento === 'no_cumplio') return 'no_cumplida';
    return 'cumplida';
}

// Las categorías en el orden en que se muestran (filtro de estado del reporte de financiera y Workforce, §124).
const CATEGORIAS = ['pendiente', 'por_cumplir', 'cumplida', 'no_cumplida', 'rechazada', 'cancelada'];

const fechaTexto = (v) => (v instanceof Date ? v.toISOString().slice(0, 10) : String(v ?? '').slice(0, 10));

/**
 * Tipo de la novedad de RRHH (incapacidad, vacaciones, licencia…) que cubre `fecha` para esa persona, o null (§127).
 * @param {Array<{ users_company_id: number, tipo: string, fecha_inicial: Date|string, fecha_final: Date|string }>} novedades
 */
function novedadDelDia(novedades, usersCompanyId, fecha) {
    const dia = fechaTexto(fecha);
    const n = novedades.find((x) => x.users_company_id === usersCompanyId
        && fechaTexto(x.fecha_inicial) <= dia && dia <= fechaTexto(x.fecha_final));
    return n ? n.tipo : null;
}

/**
 * Una hora extra o un domingo de la malla que salió "no cumplió" un día en que la persona tenía novedad de RRHH sigue
 * siendo "no cumplió" (§127), pero lleva el tipo de la novedad para que se sepa por qué. Los demás estados no cambian.
 */
function conNovedad(resultado, novedad) {
    if (!novedad || resultado.estado !== 'no_cumplio') return resultado;
    return { ...resultado, novedad };
}

/**
 * Minutos con que cuenta una hora extra de la auditoría en su categoría: las cumplidas, lo cumplido; las que no se
 * decidieron (pendiente, rechazada, cancelada), lo solicitado; las aprobadas por cumplir o no cumplidas, lo aprobado.
 */
function minutosDeCategoria(h) {
    if (h.categoria === 'cumplida') return Number(h.minutos_cumplidos) || 0;
    if (['pendiente', 'rechazada', 'cancelada'].includes(h.categoria)) return Number(h.minutos_solicitados) || 0;
    return Number(h.minutos_aprobados) || 0;
}

const horas = (minutos) => Math.round((minutos / 60) * 100) / 100;

// Filtros de los domingos de la malla en el reporte de financiera y Workforce (§126): cumplidos (cumplió o parcial,
// se pagan) y no cumplidos (no vino o la jornada quedó sin cerrar, no se pagan).
const ESTADOS_DOMINGO = {
    domingo_cumplido: ['cumplio', 'parcial'],
    domingo_no_cumplido: ['no_cumplio', 'abierta']
};
const filtroDomingoDe = (estadoDomingo) => Object.keys(ESTADOS_DOMINGO).find((f) => ESTADOS_DOMINGO[f].includes(estadoDomingo)) ?? null;

/**
 * Cuántos domingos hay en cada filtro y sus horas: los cumplidos cuentan lo pagado; los no cumplidos, lo programado.
 * @param {Array<{ estado: string, minutos_pagados: number, minutos_programados: number }>} domingos
 */
function resumenDomingos(domingos) {
    const resumen = Object.fromEntries(Object.keys(ESTADOS_DOMINGO).map((f) => [f, { cantidad: 0, minutos: 0 }]));
    for (const d of domingos) {
        const filtro = filtroDomingoDe(d.estado);
        if (!filtro) continue;
        resumen[filtro].cantidad += 1;
        resumen[filtro].minutos += Number(filtro === 'domingo_cumplido' ? d.minutos_pagados : d.minutos_programados) || 0;
    }
    return Object.fromEntries(Object.entries(resumen).map(([f, r]) => [f, { cantidad: r.cantidad, horas: horas(r.minutos) }]));
}

/** Cuántas horas extra hay en cada categoría y sus horas: { pendiente: { cantidad, horas }, ... }. */
function resumenPorCategoria(auditoria) {
    const resumen = Object.fromEntries(CATEGORIAS.map((c) => [c, { cantidad: 0, minutos: 0 }]));
    for (const h of auditoria) {
        if (!resumen[h.categoria]) continue;
        resumen[h.categoria].cantidad += 1;
        resumen[h.categoria].minutos += minutosDeCategoria(h);
    }
    return Object.fromEntries(Object.entries(resumen).map(([c, r]) => [c, { cantidad: r.cantidad, horas: horas(r.minutos) }]));
}

/**
 * Resumen del cumplimiento de una persona en el mes a partir del detalle de sus horas extra
 * ({ estado, minutos_aprobados, minutos_cumplidos }): horas aprobadas, cumplidas y por cumplir, y cuántas
 * hay en cada estado.
 */
function resumenDe(detalle) {
    const conteo = Object.fromEntries(ESTADOS.map((e) => [e, 0]));
    let aprobados = 0;
    let cumplidos = 0;
    let programados = 0;
    for (const d of detalle) {
        conteo[d.estado] = (conteo[d.estado] || 0) + 1;
        aprobados += d.minutos_aprobados;
        cumplidos += d.minutos_cumplidos;
        if (d.estado === 'programada') programados += d.minutos_aprobados;
    }
    return { aprobadas_horas: horas(aprobados), cumplidas_horas: horas(cumplidos), programadas_horas: horas(programados), conteo };
}

module.exports = { ESTADOS, CATEGORIAS, novedadDelDia, conNovedad, ESTADOS_DOMINGO, filtroDomingoDe, resumenDomingos, minutosDeCategoria, resumenPorCategoria, franjaDe, evaluarCumplimiento, evaluarDomingo, ajustarTramos, tramosDelReporte, resumenDe, esPagable, categoriaDe, horaTexto };
