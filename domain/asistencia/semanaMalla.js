/**
 * Semana de la malla (asistencia.md §90): al cargar la malla en Excel, cada persona debe sumar exactamente las horas
 * semanales del parámetro `horas_semanales_malla` (42). Si una sola semana de una sola persona no cuadra, no se carga
 * nada y se dice qué filas son. Puro: sin E/S.
 *
 * Domingos (§107, 2026-12-04, reemplaza la exigencia de un descanso por semana):
 *   - Domingo trabajado en una semana de 42 h (o menos, con festivo): todo el domingo es dominical al 90 %.
 *   - Se puede pasar de 42 h solo si trabaja el domingo y no descansa ningún día de la semana, y lo que pasa tiene que
 *     caber en el domingo: esas horas son extra dominical al 115 % y el resto del domingo, al 90 %.
 *   - Pasarse con algún descanso o sin trabajar el domingo sigue sin cargarse.
 *
 * Reglas (decididas con el usuario el 2026-11-26):
 *   - Semana de lunes a domingo.
 *   - Horas del día = salida − entrada − almuerzo. El descanso suma 0.
 *   - Los días de la semana que no trae el Excel se toman del horario que la persona ya tiene cargado. Si aun así
 *     falta algún día, la semana no se valida y se avisa (los bordes del mes, un ingreso a mitad de semana).
 *   - Una semana con alguna novedad —INC, VACACIONES, LNR, LR, SUSPENSION, RETIRO en la malla o en lo ya cargado, o
 *     una novedad de RRHH— no se valida y se avisa: con esos días no se llega a las horas.
 *   - Un libre aprobado (§86) cuenta como día de descanso.
 *   - Semana con festivo (§90.3): no se exige llegar a las horas, solo no pasarse. El festivo que no se trabaja
 *     (descanso o sin horas) cuenta como el día de descanso de la semana.
 *   - Festivo trabajado (§129, 2026-12-11): sus horas no cuentan para las 42 h, porque se pagan aparte con recargo
 *     festivo, como el domingo. Las 42 h (y el 90 %/115 % del domingo) se miden con las horas ordinarias: la semana sin
 *     lo trabajado en festivos de lunes a sábado. Un festivo en domingo sigue la regla del domingo.
 */

const { NOVEDADES_DESCANSO } = require('./mallaHorarios');

// Las de la malla que son ausencias y no un descanso de la operación.
const NOVEDADES_SIN_VALIDAR = NOVEDADES_DESCANSO.filter((n) => !['DESCANSO', 'LIBRE'].includes(n));

const DIA_MS = 86400000;
const iso = (d) => d.toISOString().slice(0, 10);
const aFecha = (f) => new Date(`${f}T00:00:00Z`);

/** Lunes de la semana de `fecha` ('YYYY-MM-DD'). */
function lunesDe(fecha) {
    const d = aFecha(fecha);
    const desdeLunes = (d.getUTCDay() + 6) % 7;
    return iso(new Date(d.getTime() - desdeLunes * DIA_MS));
}

/** Los 7 días ('YYYY-MM-DD') de la semana que empieza en `lunes`. */
function diasDeSemana(lunes) {
    const base = aFecha(lunes).getTime();
    return Array.from({ length: 7 }, (_, i) => iso(new Date(base + i * DIA_MS)));
}

const minutosDeHora = (h) => {
    const [hh, mm] = String(h ?? '').split(':').map(Number);
    return (hh || 0) * 60 + (mm || 0);
};

/** Minutos de trabajo de un día con la forma { esDescanso, horaEntrada, horaSalida, minutosAlmuerzo }. */
function minutosDelDia(dia) {
    if (dia.esDescanso) return 0;
    return Math.max(0, minutosDeHora(dia.horaSalida) - minutosDeHora(dia.horaEntrada) - (Number(dia.minutosAlmuerzo) || 0));
}

/** 2520 → "42 h"; 2490 → "41 h 30 min"; 30 → "30 min". */
function textoHoras(minutos) {
    const h = Math.floor(minutos / 60);
    const m = minutos % 60;
    if (!h) return `${m} min`;
    return m ? `${h} h ${m} min` : `${h} h`;
}

// Horario ya cargado (fila de horario_asignado) → la forma de un día de la malla.
const diaDeExistente = (h) => ({
    esDescanso: Boolean(h.es_descanso),
    horaEntrada: h.hora_entrada,
    horaSalida: h.hora_salida,
    minutosAlmuerzo: h.minutos_almuerzo,
    novedad: NOVEDADES_SIN_VALIDAR.includes(String(h.notas ?? '').trim().toUpperCase()) ? String(h.notas).trim().toUpperCase() : null,
    delExcel: false
});

const fechaIso = (f) => (f instanceof Date ? iso(f) : String(f).slice(0, 10));

/**
 * @param {Object}   p
 * @param {Array}    p.filas          días del equipo que trae el Excel y se cargan o ya estaban iguales (plan de la malla):
 *                                    { fila, users_company_id, cedula, nombre, nombre_rrhh, fecha, esDescanso, horaEntrada,
 *                                      horaSalida, minutosAlmuerzo, novedad }
 * @param {Map}      p.existentes     `${users_company_id}|${fecha}` → horario_asignado, para las semanas completas
 * @param {Array}    p.novedadesRrhh  { users_company_id, tipo, fecha_inicial, fecha_final } que tocan esas semanas
 * @param {number}   p.minutosSemana  minutos exactos por semana (42 h = 2520)
 * @param {Set}      p.festivos       fechas 'YYYY-MM-DD' festivas de esas semanas (festivo_colombia)
 * @returns {{ desajustes: Array, sinValidar: Array }}
 */
function validarSemanas({ filas, existentes, novedadesRrhh = [], minutosSemana, festivos = new Set() }) {
    // Persona → semana → días del Excel.
    const porPersona = new Map();
    for (const f of filas) {
        const persona = porPersona.get(f.users_company_id)
            ?? { users_company_id: f.users_company_id, cedula: f.cedula, nombre: f.nombre_rrhh ?? f.nombre, semanas: new Map() };
        const lunes = lunesDe(f.fecha);
        if (!persona.semanas.has(lunes)) persona.semanas.set(lunes, new Map());
        persona.semanas.get(lunes).set(f.fecha, { ...f, delExcel: true });
        porPersona.set(f.users_company_id, persona);
    }

    const desajustes = [];
    const sinValidar = [];
    const domingos = [];
    for (const persona of porPersona.values()) {
        const novedadesPersona = novedadesRrhh.filter((n) => n.users_company_id === persona.users_company_id);
        for (const [lunes, delExcel] of [...persona.semanas.entries()].sort(([a], [b]) => a.localeCompare(b))) {
            const fechas = diasDeSemana(lunes);
            const semana = { desde: fechas[0], hasta: fechas[6] };
            const comun = { users_company_id: persona.users_company_id, cedula: persona.cedula, nombre: persona.nombre, semana_desde: semana.desde, semana_hasta: semana.hasta };
            const filasExcel = [...delExcel.values()].map((d) => d.fila).sort((a, b) => a - b);

            const dias = fechas.map((fecha) => delExcel.get(fecha)
                ?? (existentes.get(`${persona.users_company_id}|${fecha}`) ? diaDeExistente(existentes.get(`${persona.users_company_id}|${fecha}`)) : null));

            const novedadMalla = dias.find((d) => d?.novedad && NOVEDADES_SIN_VALIDAR.includes(d.novedad))?.novedad;
            const novedadRrhh = novedadesPersona.find((n) => fechaIso(n.fecha_inicial) <= semana.hasta && fechaIso(n.fecha_final) >= semana.desde);
            if (novedadMalla || novedadRrhh) {
                sinValidar.push({ ...comun, filas: filasExcel, motivo: `Tiene novedad (${novedadMalla ?? novedadRrhh.tipo}): no se exigen las horas` });
                continue;
            }
            const faltan = fechas.filter((_, i) => !dias[i]);
            if (faltan.length > 0) {
                sinValidar.push({ ...comun, filas: filasExcel, motivo: `Semana incompleta: ${faltan.length} ${faltan.length === 1 ? 'día' : 'días'} sin horario ni en el Excel ni en el sistema` });
                continue;
            }

            const total = dias.reduce((acc, d) => acc + minutosDelDia(d), 0);
            const minutosFestivo = minutosEnFestivo(fechas, dias, festivos);
            const minutos = total - minutosFestivo; // horas ordinarias (§129)
            const festivosSemana = fechas.filter((f) => festivos.has(f));
            const descansos = dias.filter((d, i) => d.esDescanso || (festivos.has(fechas[i]) && minutosDelDia(d) === 0)).length;
            const minutosDomingo = minutosDelDia(dias[6]);
            const exceso = minutos - minutosSemana;
            const suma = minutosFestivo > 0
                ? `Suma ${textoHoras(minutos)} sin contar las ${textoHoras(minutosFestivo)} del festivo`
                : `Suma ${textoHoras(minutos)}`;
            const problemas = [];
            if (minutos < minutosSemana && festivosSemana.length === 0) problemas.push(`${suma}: le faltan ${textoHoras(minutosSemana - minutos)} para las ${textoHoras(minutosSemana)}`);
            // Pasarse solo se acepta trabajando el domingo sin descansar en la semana, y el exceso tiene que caber en el
            // domingo: esas horas son extra dominical al 115 % (§107).
            if (exceso > 0) {
                const pasa = `${suma}: se pasa ${textoHoras(exceso)} de las ${textoHoras(minutosSemana)}`;
                if (minutosDomingo === 0) problemas.push(`${pasa}. Solo se puede pasar trabajando el domingo sin descanso en la semana, y el domingo no tiene horas`);
                else if (descansos > 0) problemas.push(`${pasa}. Solo se puede pasar si no descansa ningún día de la semana, y tiene ${descansos} ${descansos === 1 ? 'día' : 'días'} de descanso`);
                else if (exceso > minutosDomingo) problemas.push(`${pasa} y el domingo solo tiene ${textoHoras(minutosDomingo)}: lo que pasa de las ${textoHoras(minutosSemana)} tiene que caber en el domingo`);
            }
            if (problemas.length > 0) {
                desajustes.push({ ...comun, filas: filasExcel, minutos, horas: textoHoras(minutos), minutos_festivo: minutosFestivo, dias_descanso: descansos, problemas });
            } else if (minutosDomingo > 0) {
                domingos.push({ ...comun, fecha: fechas[6], minutos_semana: minutos, ...clasificarDomingo({ minutosSemana, minutosTotales: minutos, minutosDomingo }) });
            }
        }
    }
    const orden = (a, b) => (a.nombre ?? '').localeCompare(b.nombre ?? '') || a.semana_desde.localeCompare(b.semana_desde);
    return { desajustes: desajustes.sort(orden), sinValidar: sinValidar.sort(orden), domingos: domingos.sort(orden) };
}

/**
 * Festivo trabajado de lunes a sábado (§130): se paga lo trabajado hasta lo programado, todo al 90 % (recargo
 * festivo). No es hora extra: no cuenta para las 42 h de la semana (§129).
 */
function festivoTrabajado({ minutosProgramados, minutosTrabajados }) {
    const pagado = Math.min(Math.max(0, Number(minutosProgramados) || 0), Math.max(0, Number(minutosTrabajados) || 0));
    return { minutos_programados: Number(minutosProgramados) || 0, minutos_pagados: pagado, minutos_dominical: pagado, minutos_extra_dominical: 0, minutos_semana: null };
}

/** Minutos trabajados en festivos de lunes a sábado de una semana (§129): no cuentan para las horas semanales. */
function minutosEnFestivo(fechas, dias, festivos) {
    return fechas.slice(0, 6).reduce((acc, f, i) => acc + (festivos.has(f) && dias[i] ? minutosDelDia(dias[i]) : 0), 0);
}

/**
 * Domingo trabajado de una semana (§107): lo que la semana pasa de las horas semanales es extra dominical al 115 %,
 * hasta las horas del domingo; el resto del domingo es dominical al 90 %. Con 42 h o menos, todo el domingo va al 90 %.
 * @returns {{ minutos_dominical: number, minutos_extra_dominical: number }}
 */
function clasificarDomingo({ minutosSemana, minutosTotales, minutosDomingo }) {
    const domingo = Math.max(0, Number(minutosDomingo) || 0);
    const extra = Math.min(Math.max(0, (Number(minutosTotales) || 0) - minutosSemana), domingo);
    return { minutos_dominical: domingo - extra, minutos_extra_dominical: extra };
}

/** Rango de fechas (lunes de la primera semana, domingo de la última) que cubren las semanas de `fechas`. */
function rangoDeSemanas(fechas) {
    if (fechas.length === 0) return null;
    const ordenadas = [...fechas].sort();
    return { desde: lunesDe(ordenadas[0]), hasta: diasDeSemana(lunesDe(ordenadas[ordenadas.length - 1]))[6] };
}

/**
 * Domingos trabajados del reporte de horas extra (§107), con lo que la persona tenía programado esa semana y lo que
 * trabajó el domingo. Cuenta lo trabajado hasta lo programado: si trabajó menos, se paga menos.
 * @param {Object} p
 * @param {Array}  p.domingos       { users_company_id, fecha, minutos_trabajados }: domingos con turno y jornada trabajada
 * @param {Array}  p.horarios       horario_asignado de esas personas desde el lunes de la primera semana
 * @param {number} p.minutosSemana  42 h = 2520
 * @returns {Map<number, { dominicales_festivas: number, extras_dominicales_festivas: number }>} minutos por persona
 */
function domingosDelReporte({ domingos, horarios, minutosSemana, festivos = new Set() }) {
    const porPersona = new Map();
    for (const d of domingosDetallados({ domingos, horarios, minutosSemana, festivos })) {
        if (d.minutos_pagados === 0) continue;
        const acc = porPersona.get(d.users_company_id) ?? { dominicales_festivas: 0, extras_dominicales_festivas: 0 };
        acc.dominicales_festivas += d.minutos_dominical;
        acc.extras_dominicales_festivas += d.minutos_extra_dominical;
        porPersona.set(d.users_company_id, acc);
    }
    return porPersona;
}

/**
 * Lo mismo que `domingosDelReporte` pero un registro por domingo (§125), para mostrar el detalle: lo programado el
 * domingo, lo que se paga (lo trabajado hasta lo programado) y cuánto va al 90 % y al 115 %. Un domingo con 0 minutos
 * trabajados sale con todo en 0. Cada registro conserva los campos que trae `domingos`.
 */
// `festivos` (§129): fechas 'YYYY-MM-DD' festivas; lo programado en festivos de lunes a sábado no cuenta para la semana.
function domingosDetallados({ domingos, horarios, minutosSemana, festivos = new Set() }) {
    const porDia = new Map(horarios.map((h) => [`${h.users_company_id}|${fechaIso(h.fecha)}`, diaDeExistente(h)]));
    return domingos.map((d) => {
        const fecha = fechaIso(d.fecha);
        const semana = diasDeSemana(lunesDe(fecha)).map((f) => porDia.get(`${d.users_company_id}|${f}`));
        const programado = minutosDelDia(semana[6] ?? { esDescanso: true });
        const pagado = Math.min(programado, Math.max(0, Number(d.minutos_trabajados) || 0));
        const fechas = diasDeSemana(lunesDe(fecha));
        const total = semana.reduce((acc, dia) => acc + (dia ? minutosDelDia(dia) : 0), 0) - minutosEnFestivo(fechas, semana, festivos);
        const c = pagado > 0
            ? clasificarDomingo({ minutosSemana, minutosTotales: total - programado + pagado, minutosDomingo: pagado })
            : { minutos_dominical: 0, minutos_extra_dominical: 0 };
        return { ...d, fecha, minutos_programados: programado, minutos_semana: total, minutos_pagados: pagado, ...c };
    });
}

module.exports = { validarSemanas, rangoDeSemanas, lunesDe, diasDeSemana, minutosDelDia, textoHoras, clasificarDomingo, domingosDelReporte, domingosDetallados, festivoTrabajado, NOVEDADES_SIN_VALIDAR };
