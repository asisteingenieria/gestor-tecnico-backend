// Resumen mensual de asistencia de un equipo (asistencia.md §35). Puro: recibe las jornadas ya
// leídas de la BD y arma, por empleado, los totales del mes y la grilla día a día (para la vista
// del jefe). Sin E/S.

const { novedadDelHorario } = require('./cambioTurno');
const { instanteATextoBogota, semanaCompleta, sumarDias } = require('../../utils/fechaBogota');

// Hora de entrada real en Bogotá ('HH:MM:SS') para la pastilla del histórico ("Entró 07:56", §109). null sin entrada.
const horaEntrada = (instante) => {
    if (!instante) return null;
    const d = instante instanceof Date ? instante : new Date(instante);
    return Number.isNaN(d.getTime()) ? null : instanteATextoBogota(d).slice(11, 19);
};

// Estados que cuentan como día trabajado (no pendiente ni ausente).
const TRABAJADO = new Set(['en_curso', 'en_pausa', 'finalizada']);

const CAMPOS_MINUTOS = {
    minutos_trabajados: 'minutos_trabajados',
    minutos_tarde: 'minutos_tarde',
    // Retraso exacto (§72); minutos_tarde va redondeado y decide puntual/tarde.
    segundos_tarde: 'segundos_tarde',
    minutos_extra: 'minutos_extra',
    minutos_bano: 'minutos_pausa_bano',
    minutos_break: 'minutos_break',
    minutos_almuerzo: 'minutos_pausa_almuerzo',
    minutos_capacitacion: 'minutos_capacitacion',
    minutos_salida_anticipada: 'minutos_salida_anticipada'
};

const fechaCelda = (f) => (f instanceof Date ? f.toISOString().slice(0, 10) : String(f).slice(0, 10));
const num = (v) => Number(v) || 0;

/**
 * Totales del mes + grilla día a día de un empleado, a partir de sus jornadas.
 * `novedades` = Map fecha → novedad de RRHH del día (domain/asistencia/novedadesAsistencia, §71). Un día
 * cubierto por una novedad en que no trabajó no es ausencia: cuenta en `dias_novedad` y la grilla lo marca
 * 'novedad' (también si no había jornada, p. ej. vacaciones sin horario). Si trabajó igual, el día queda como
 * trabajado y lleva la novedad para mostrarla.
 * `descansos` = Set de fechas que su horario marca como día de descanso (§73). Un descanso en que no trabajó va en
 * la grilla como 'descanso' (haya o no jornada) y cuenta en `dias_descanso`; nunca es ausencia. La novedad que
 * cubre el día manda sobre el descanso; si trabajó, el día sigue trabajado.
 * `libres` = Set de fechas de esos descansos que son un día libre aprobado (novedad de asistencia, §86): el día se
 * trata igual que un descanso, pero lleva `libre: true` para mostrarse como "Libre" y cuenta además en `dias_libre`.
 * `aprobadas` = Map fecha → novedad de asistencia aprobada que dejó el horario de ese día ({ tipo, id, hora_entrada,
 * hora_salida }, ver `aprobadasPorFecha`, §103.2). Cada día la lleva en `novedad_asistencia`; un día con un cambio de
 * turno aprobado y todavía sin jornada (mañana, o hoy antes de llegar) entra a la grilla como 'programado'.
 * `proximas` = Map fecha → novedad de RRHH de los días que todavía no llegan (§166): solo se ven en la grilla
 * (vacaciones que siguen la próxima semana), como 'novedad' con `proxima: true`, y no cuentan en ningún total.
 * `diasAntesIngreso` = fechas anteriores a su fecha de ingreso (§167): sin jornada, la grilla las marca 'antes_ingreso'
 * (no es "sin horario" ni ausencia) y no cuentan en ningún total.
 */
function resumenDeJornadas(jornadas, novedades = new Map(), descansos = new Set(), libres = new Set(), aprobadas = new Map(), proximas = new Map(), diasAntesIngreso = []) {
    const trabajadas = jornadas.filter((j) => TRABAJADO.has(j.estado));
    const cubierto = (j) => novedades.get(fechaCelda(j.fecha))?.cubre_dia === true;
    const fechasConJornada = new Set(jornadas.map((j) => fechaCelda(j.fecha)));
    const fechasTrabajadas = new Set(trabajadas.map((j) => fechaCelda(j.fecha)));
    const diasNovedad = [...novedades.entries()].filter(([f, n]) => n.cubre_dia && !fechasTrabajadas.has(f));
    const esDescanso = (fecha) => descansos.has(fecha) && !fechasTrabajadas.has(fecha) && novedades.get(fecha)?.cubre_dia !== true;
    const diasDescanso = [...descansos].filter(esDescanso);
    const diasTrabajados = trabajadas.length;
    const diasPuntuales = trabajadas.filter((j) => num(j.minutos_tarde) === 0).length;

    const resumen = {
        dias_trabajados: diasTrabajados,
        dias_puntuales: diasPuntuales,
        dias_tarde: trabajadas.filter((j) => num(j.minutos_tarde) > 0).length,
        ausencias: jornadas.filter((j) => j.estado === 'ausente' && !cubierto(j) && !esDescanso(fechaCelda(j.fecha))).length,
        dias_novedad: diasNovedad.length,
        dias_descanso: diasDescanso.length,
        dias_libre: diasDescanso.filter((f) => libres.has(f)).length,
        porcentaje_puntualidad: diasTrabajados > 0 ? Math.round((diasPuntuales / diasTrabajados) * 100) : null
    };
    for (const [salida, columna] of Object.entries(CAMPOS_MINUTOS)) {
        resumen[salida] = jornadas.reduce((acc, j) => acc + num(j[columna]), 0);
    }
    resumen.dias = jornadas.map((j) => {
        const fecha = fechaCelda(j.fecha);
        const novedad = novedades.get(fecha) || null;
        return {
            fecha,
            // Ausente o sin entrada en un día cubierto por la novedad: 'novedad'.
            estado: novedad?.cubre_dia && !TRABAJADO.has(j.estado) ? 'novedad' : (esDescanso(fecha) ? 'descanso' : j.estado),
            minutos_tarde: num(j.minutos_tarde),
            segundos_tarde: num(j.segundos_tarde),
            minutos_trabajados: num(j.minutos_trabajados),
            minutos_extra: num(j.minutos_extra),
            hora_entrada: horaEntrada(j.hora_entrada_real),
            // Primera marcación del molinete (§137), solo si viene: el histórico de financiera y Workforce la trae.
            ...(j.primer_molinete ? { hora_molinete: horaEntrada(j.primer_molinete) } : {}),
            novedad,
            ...(esDescanso(fecha) && libres.has(fecha) ? { libre: true } : {})
        };
    });
    // Días con novedad sin jornada (sin horario ese día): también se ven en la grilla.
    for (const [fecha, novedad] of diasNovedad) {
        if (!fechasConJornada.has(fecha)) {
            resumen.dias.push({ fecha, estado: 'novedad', minutos_tarde: 0, segundos_tarde: 0, minutos_trabajados: 0, minutos_extra: 0, novedad });
        }
    }
    // Días de descanso sin jornada: también en la grilla, con su marca.
    for (const fecha of diasDescanso) {
        if (!fechasConJornada.has(fecha)) {
            resumen.dias.push({
                fecha, estado: 'descanso', minutos_tarde: 0, segundos_tarde: 0, minutos_trabajados: 0, minutos_extra: 0, novedad: null,
                ...(libres.has(fecha) ? { libre: true } : {})
            });
        }
    }
    // Cambios de turno aprobados de días sin jornada todavía: programados, para que el jefe los vea venir.
    const fechasEnGrilla = new Set(resumen.dias.map((d) => d.fecha));
    for (const [fecha, novedad] of aprobadas) {
        if (!fechasEnGrilla.has(fecha)) {
            resumen.dias.push({ fecha, estado: 'programado', minutos_tarde: 0, segundos_tarde: 0, minutos_trabajados: 0, minutos_extra: 0, novedad: null });
        }
    }
    for (const dia of resumen.dias) dia.novedad_asistencia = aprobadas.get(dia.fecha) || null;
    // Novedades que vienen (§166): reemplazan el descanso o el cambio programado de ese día; un día que ya tiene
    // jornada (hoy, por ejemplo) se deja como está.
    const porFecha = new Map(resumen.dias.map((d) => [d.fecha, d]));
    for (const [fecha, novedad] of proximas) {
        if (!novedad?.cubre_dia || fechasConJornada.has(fecha)) continue;
        const previo = porFecha.get(fecha);
        const dia = {
            fecha, estado: 'novedad', minutos_tarde: 0, segundos_tarde: 0, minutos_trabajados: 0, minutos_extra: 0, novedad,
            proxima: true, novedad_asistencia: previo?.novedad_asistencia ?? aprobadas.get(fecha) ?? null
        };
        if (previo) resumen.dias[resumen.dias.indexOf(previo)] = dia;
        else resumen.dias.push(dia);
    }
    // Antes de su ingreso (§167): todavía no trabajaba aquí. Un día con jornada se deja como está.
    const enGrilla = new Set(resumen.dias.map((d) => d.fecha));
    for (const fecha of diasAntesIngreso) {
        if (fechasConJornada.has(fecha)) continue;
        const dia = { fecha, estado: 'antes_ingreso', minutos_tarde: 0, segundos_tarde: 0, minutos_trabajados: 0, minutos_extra: 0, novedad: null, novedad_asistencia: null };
        if (enGrilla.has(fecha)) resumen.dias[resumen.dias.findIndex((d) => d.fecha === fecha)] = dia;
        else resumen.dias.push(dia);
    }
    resumen.dias.sort((a, b) => a.fecha.localeCompare(b.fecha));
    return resumen;
}

/**
 * El resumen del mes (`desde`–`hasta`) y, aparte, los días de las semanas que lo cruzan (§105): `entrada` trae las
 * jornadas, novedades, descansos, libres y novedades aprobadas de las semanas completas (lunes a domingo). Los totales
 * y la grilla son solo del mes; `dias_fuera_mes` son los días de antes del 1 y después del último, con la misma regla,
 * para que la estadística semanal cuente la semana entera.
 */
function resumenConSemanas(entrada, desde, hasta) {
    const enMes = (f) => f >= desde && f <= hasta;
    const delMes = (coleccion, Tipo) => new Tipo([...(coleccion || [])].filter((x) => enMes(Tipo === Set ? x : x[0])));
    const { jornadas = [], novedades = new Map(), descansos = new Set(), libres = new Set(), aprobadas = new Map(), proximas = new Map(), ingreso = null } = entrada;
    // Días de la grilla (semanas completas que cruzan el mes) anteriores a su ingreso (§167).
    const antes = [];
    if (ingreso) {
        const { lunes, domingo } = semanaCompleta(desde, hasta);
        for (let f = lunes; f <= domingo && f < ingreso; f = sumarDias(f, 1)) antes.push(f);
    }
    // Lo anterior al ingreso no es descanso: el descanso de la malla de esos días no cuenta.
    const sinAntes = (coleccion) => new Set([...coleccion].filter((f) => !ingreso || f >= ingreso));
    const mes = resumenDeJornadas(
        jornadas.filter((j) => enMes(fechaCelda(j.fecha))),
        delMes(novedades, Map), delMes(sinAntes(descansos), Set), delMes(libres, Set), delMes(aprobadas, Map), delMes(proximas, Map), antes.filter(enMes)
    );
    const semanas = resumenDeJornadas(jornadas, novedades, sinAntes(descansos), libres, aprobadas, proximas, antes);
    return { ...mes, dias_fuera_mes: semanas.dias.filter((d) => !enMes(d.fecha)) };
}

/** Map fecha → { tipo, id, hora_entrada, hora_salida } de los horarios que dejó una novedad de asistencia aprobada. */
function aprobadasPorFecha(horarios = []) {
    const mapa = new Map();
    for (const h of horarios) {
        const novedad = novedadDelHorario(h.notas);
        if (!novedad) continue;
        mapa.set(fechaCelda(h.fecha), {
            ...novedad,
            hora_entrada: h.es_descanso ? null : String(h.hora_entrada ?? '').slice(0, 5) || null,
            hora_salida: h.es_descanso ? null : String(h.hora_salida ?? '').slice(0, 5) || null
        });
    }
    return mapa;
}

/** Totales del equipo (suma de los de cada empleado) + puntualidad global. */
function totalesEquipo(empleados) {
    const campos = ['dias_trabajados', 'ausencias', 'dias_novedad', 'dias_descanso', 'dias_tarde', ...Object.keys(CAMPOS_MINUTOS)];
    const t = Object.fromEntries(campos.map((c) => [c, 0]));
    for (const e of empleados) for (const c of campos) t[c] += num(e[c]);
    const diasTrabajados = empleados.reduce((a, e) => a + num(e.dias_trabajados), 0);
    const puntuales = empleados.reduce((a, e) => a + num(e.dias_puntuales), 0);
    t.empleados = empleados.length;
    t.porcentaje_puntualidad = diasTrabajados > 0 ? Math.round((puntuales / diasTrabajados) * 100) : null;
    return t;
}

module.exports = { resumenDeJornadas, resumenConSemanas, totalesEquipo, aprobadasPorFecha };
