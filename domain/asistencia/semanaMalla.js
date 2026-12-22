/**
 * Semana de la malla (asistencia.md §90): al cargar la malla en Excel, las horas ordinarias de cada persona no pueden
 * pasar de las horas semanales del parámetro `horas_semanales_malla` (42). Si una sola semana de una sola persona se
 * pasa, no se carga nada y se dice qué filas son. Puro: sin E/S.
 *
 * Reglas de la semana (§160, 2026-12-18, reemplaza §90 "exactamente 42" y el 90 %/115 % de §107):
 *   - Máximo 42 h ordinarias. Mínimo 42 h si la semana no tiene ningún festivo (§168): menos de 42 solo carga cuando
 *     algún día de la semana (lunes a domingo) es festivo.
 *   - Caso 1, trabaja de lunes a domingo sin ningún descanso: las 42 h se cuentan de lunes a sábado y el domingo
 *     entero es extra dominical al 115 %.
 *   - Caso 2, descansa el domingo: las 42 h se cuentan de lunes a sábado.
 *   - Caso 3, descansa algún día entre semana y trabaja el domingo: el domingo cuenta dentro de las 42 h y se paga
 *     todo como dominical al 90 %.
 *   - Festivos (§160.1): sus horas cuentan dentro de las 42 h, pero trabajarlos no es obligatorio. Se pagan con su
 *     recargo festivo (§130).
 *
 * Reglas (decididas con el usuario el 2026-11-26):
 *   - Semana de lunes a domingo.
 *   - Horas del día = salida − entrada − almuerzo. El descanso suma 0.
 *   - Los días de la semana que no trae el Excel se toman del horario que la persona ya tiene cargado. Si aun así
 *     falta algún día, la semana no se valida y se avisa (los bordes del mes, un ingreso a mitad de semana).
 *   - Una semana con alguna novedad —INC, VACACIONES, LNR, LR, SUSPENSION, RETIRO en la malla o en lo ya cargado, o
 *     una novedad de RRHH— no se valida y se avisa.
 *   - Un libre aprobado (§86) cuenta como día de descanso, y también el festivo de lunes a sábado sin horas.
 *   - Un festivo en domingo sigue la regla del domingo.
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
 * @param {number}   p.minutosSemana  máximo de minutos ordinarios por semana (42 h = 2520)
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

            const { ordinarias: minutos, minutosFestivo, sinDescanso, minutosDomingo } = horasDeSemana(fechas, dias, festivos);
            const suma = `${sinDescanso ? 'De lunes a sábado suma' : 'Suma'} ${textoHoras(minutos)}${minutosFestivo > 0 ? `, con las ${textoHoras(minutosFestivo)} del festivo` : ''}`;
            const descansos = dias.filter((d) => minutosDelDia(d) === 0).length;
            const problemas = [];
            const conFestivo = fechas.some((f) => festivos.has(f));
            if (minutos < minutosSemana && !conFestivo) {
                const falta = `${suma}: le faltan ${textoHoras(minutosSemana - minutos)} para las ${textoHoras(minutosSemana)}. Solo una semana con festivo puede tener menos`;
                problemas.push(sinDescanso ? `${falta}. Sin descanso en la semana, el domingo va aparte al 115 % y no completa las ${textoHoras(minutosSemana)}` : falta);
            }
            if (minutos > minutosSemana) {
                const pasa = `${suma}: se pasa ${textoHoras(minutos - minutosSemana)} del máximo de ${textoHoras(minutosSemana)}`;
                if (sinDescanso) problemas.push(`${pasa}. Sin descanso en la semana, el domingo va aparte al 115 %, pero de lunes a sábado no puede pasar de ${textoHoras(minutosSemana)}`);
                else if (minutosDomingo > 0) problemas.push(`${pasa}. Con descanso entre semana, el domingo trabajado cuenta dentro de las ${textoHoras(minutosSemana)}`);
                else problemas.push(pasa);
            }
            if (problemas.length > 0) {
                desajustes.push({ ...comun, filas: filasExcel, minutos, horas: textoHoras(minutos), minutos_festivo: minutosFestivo, dias_descanso: descansos, con_festivo: conFestivo, tipo: minutos < minutosSemana ? 'faltan' : 'sobran', problemas });
            } else if (minutosDomingo > 0) {
                domingos.push({ ...comun, fecha: fechas[6], minutos_semana: minutos, sin_descanso: sinDescanso, ...clasificarDomingo({ minutosDomingo, sinDescanso }) });
            }
        }
    }
    const orden = (a, b) => (a.nombre ?? '').localeCompare(b.nombre ?? '') || a.semana_desde.localeCompare(b.semana_desde);
    return { desajustes: desajustes.sort(orden), sinValidar: sinValidar.sort(orden), domingos: domingos.sort(orden) };
}

/**
 * Festivo trabajado de lunes a sábado (§130): se paga lo trabajado hasta lo programado, todo al 90 % (recargo
 * festivo). No es hora extra: sus horas están dentro de las 42 h de la semana (§160.1).
 */
function festivoTrabajado({ minutosProgramados, minutosTrabajados }) {
    const pagado = Math.min(Math.max(0, Number(minutosProgramados) || 0), Math.max(0, Number(minutosTrabajados) || 0));
    return { minutos_programados: Number(minutosProgramados) || 0, minutos_pagados: pagado, minutos_dominical: pagado, minutos_extra_dominical: 0, minutos_semana: null };
}

/** Minutos trabajados en festivos de lunes a sábado de una semana: cuentan para las horas semanales (§160.1), se informan aparte. */
function minutosEnFestivo(fechas, dias, festivos) {
    return fechas.slice(0, 6).reduce((acc, f, i) => acc + (festivos.has(f) && dias[i] ? minutosDelDia(dias[i]) : 0), 0);
}

/**
 * Horas de una semana de la malla (§160). `dias` son los 7 días (lunes a domingo) con la forma de `minutosDelDia`;
 * un día que falta (null) cuenta como descanso.
 *   - `sinDescanso`: trabaja el domingo y ningún día de lunes a sábado tiene 0 horas (caso 1).
 *   - `ordinarias`: las que cuentan para las 42 h, con lo trabajado en festivos (§160.1); el domingo
 *     cuenta solo si la semana tiene descanso (caso 3), porque sin descanso va aparte al 115 % (caso 1).
 */
function horasDeSemana(fechas, dias, festivos = new Set()) {
    const min = dias.map((d) => (d ? minutosDelDia(d) : 0));
    const minutosDomingo = min[6];
    const sinDescanso = minutosDomingo > 0 && min.slice(0, 6).every((m) => m > 0);
    const minutosFestivo = minutosEnFestivo(fechas, dias, festivos);
    const lunesASabado = min.slice(0, 6).reduce((a, m) => a + m, 0);
    return { ordinarias: sinDescanso ? lunesASabado : lunesASabado + minutosDomingo, minutosFestivo, sinDescanso, minutosDomingo };
}

/**
 * Domingo trabajado de una semana (§160): sin ningún descanso en la semana (caso 1) es todo extra dominical al
 * 115 %; con un descanso entre semana (caso 3), todo dominical al 90 %.
 * @returns {{ minutos_dominical: number, minutos_extra_dominical: number }}
 */
function clasificarDomingo({ minutosDomingo, sinDescanso }) {
    const domingo = Math.max(0, Number(minutosDomingo) || 0);
    return sinDescanso ? { minutos_dominical: 0, minutos_extra_dominical: domingo } : { minutos_dominical: domingo, minutos_extra_dominical: 0 };
}

/** Rango de fechas (lunes de la primera semana, domingo de la última) que cubren las semanas de `fechas`. */
function rangoDeSemanas(fechas) {
    if (fechas.length === 0) return null;
    const ordenadas = [...fechas].sort();
    return { desde: lunesDe(ordenadas[0]), hasta: diasDeSemana(lunesDe(ordenadas[ordenadas.length - 1]))[6] };
}

/**
 * Domingos trabajados del reporte de horas extra (§107, §160), con lo que la persona tenía programado esa semana y lo que
 * trabajó el domingo. Cuenta lo trabajado hasta lo programado: si trabajó menos, se paga menos.
 * @param {Object} p
 * @param {Array}  p.domingos       { users_company_id, fecha, minutos_trabajados }: domingos con turno y jornada trabajada
 * @param {Array}  p.horarios       horario_asignado de esas personas desde el lunes de la primera semana
 * @returns {Map<number, { dominicales_festivas: number, extras_dominicales_festivas: number }>} minutos por persona
 */
function domingosDelReporte({ domingos, horarios, festivos = new Set() }) {
    const porPersona = new Map();
    for (const d of domingosDetallados({ domingos, horarios, festivos })) {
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
// `festivos`: fechas 'YYYY-MM-DD' festivas; un festivo sin horas cuenta como descanso de la semana.
// El 90 % o 115 % sale de lo programado en la semana (§160): sin descanso, todo el domingo pagado al 115 %.
function domingosDetallados({ domingos, horarios, festivos = new Set() }) {
    const porDia = new Map(horarios.map((h) => [`${h.users_company_id}|${fechaIso(h.fecha)}`, diaDeExistente(h)]));
    return domingos.map((d) => {
        const fecha = fechaIso(d.fecha);
        const fechas = diasDeSemana(lunesDe(fecha));
        const semana = fechas.map((f) => porDia.get(`${d.users_company_id}|${f}`) ?? null);
        const programado = minutosDelDia(semana[6] ?? { esDescanso: true });
        const pagado = Math.min(programado, Math.max(0, Number(d.minutos_trabajados) || 0));
        const { ordinarias, sinDescanso } = horasDeSemana(fechas, semana, festivos);
        const c = pagado > 0 ? clasificarDomingo({ minutosDomingo: pagado, sinDescanso }) : { minutos_dominical: 0, minutos_extra_dominical: 0 };
        return { ...d, fecha, minutos_programados: programado, minutos_semana: ordinarias, sin_descanso: sinDescanso, minutos_pagados: pagado, ...c };
    });
}

module.exports = { validarSemanas, rangoDeSemanas, lunesDe, diasDeSemana, minutosDelDia, textoHoras, clasificarDomingo, horasDeSemana, domingosDelReporte, domingosDetallados, festivoTrabajado, NOVEDADES_SIN_VALIDAR };
