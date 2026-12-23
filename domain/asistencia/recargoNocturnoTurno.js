/**
 * Recargo nocturno del turno ordinario (asistencia.md §173). Puro: sin E/S; el servicio trae el turno de la malla, la
 * presencia del día (entrada y último registro, de AsisLock o del molinete) ya en minutos desde la medianoche de la
 * fecha del turno, y la ventana nocturna vigente (desde las 7 p. m. por la Ley 2466).
 *
 * Reglas (decididas con el usuario el 2026-12-23):
 *   - Se paga lo trabajado de noche dentro del turno, nunca más de lo programado (D1): quien sale a las 21:00 de un turno
 *     hasta las 22:00 cobra hasta las 21:00.
 *   - El turno que cruza la medianoche cuenta completo.
 *   - El almuerzo programado se descuenta primero de la parte diurna del turno; solo lo que no cabe ahí sale de la noche.
 *   - Los minutos de una hora extra aprobada ya clasificada como recargo nocturno (`excluir`) no se cuentan dos veces.
 *   - En domingo o festivo dentro del turno se paga el dominical (190 %) y además este recargo (D2: 225 %). El domingo
 *     sin descanso en la semana (caso 1 de §160) no lleva este recargo: su noche es extra nocturna dominical (HEN-F).
 */

const { aMinutos } = require('./clasificarHoraExtra');

const MIN_DIA = 1440;

/**
 * @param {Object} p
 * @param {string} p.entrada            'HH:MM' de la malla
 * @param {string} p.salida             'HH:MM'; si es <= entrada cruza la medianoche
 * @param {number} [p.minutosAlmuerzo]
 * @param {number|null} p.presenciaDesde  minutos desde la medianoche de la fecha (la entrada real); null = no vino
 * @param {number|null} p.presenciaHasta  minutos desde la medianoche de la fecha (el último registro)
 * @param {{inicio:string, fin:string}} p.ventanaNocturna
 * @param {{desde:number, hasta:number}[]} [p.excluir]  franjas en minutos desde la medianoche de la fecha
 * @returns {{ programados: number, trabajados: number }}  minutos nocturnos del turno: programados y trabajados
 */
function minutosNocturnosDelTurno({ entrada, salida, minutosAlmuerzo = 0, presenciaDesde, presenciaHasta, ventanaNocturna, excluir = [] }) {
    const e = aMinutos(entrada);
    let s = aMinutos(salida);
    const nocheInicio = aMinutos(ventanaNocturna?.inicio);
    const nocheFin = aMinutos(ventanaNocturna?.fin);
    if (e == null || s == null || nocheInicio == null || nocheFin == null) return { programados: 0, trabajados: 0 };
    if (s <= e) s += MIN_DIA;

    const vino = presenciaDesde != null && presenciaHasta != null && presenciaHasta > presenciaDesde;
    let diurnos = 0;
    let programados = 0;
    let trabajados = 0;
    for (let m = e; m < s; m++) {
        const minutoDia = m % MIN_DIA;
        const esNoche = minutoDia >= nocheInicio || minutoDia < nocheFin;
        if (!esNoche) {
            diurnos += 1;
            continue;
        }
        programados += 1;
        if (vino && m >= presenciaDesde && m < presenciaHasta && !excluir.some((x) => m >= x.desde && m < x.hasta)) trabajados += 1;
    }
    const almuerzoDeNoche = Math.max(0, (Number(minutosAlmuerzo) || 0) - diurnos);
    const prog = Math.max(0, programados - almuerzoDeNoche);
    return { programados: prog, trabajados: Math.min(prog, Math.max(0, trabajados - almuerzoDeNoche)) };
}

/**
 * Domingo sin descanso en la semana (caso 1 de §160): lo pagado como extra dominical se parte en diurna (HED-F, 215 %) y
 * nocturna (HEN-F, 265 %). `minutosNoche` son los nocturnos trabajados del turno de ese domingo.
 */
function partirExtraDominical(minutosExtraDominical, minutosNoche) {
    const total = Math.max(0, Number(minutosExtraDominical) || 0);
    const noche = Math.min(total, Math.max(0, Number(minutosNoche) || 0));
    return { minutos_extra_dominical: total - noche, minutos_extra_nocturna_dominical: noche };
}

/** Franja 'HH:MM'–'HH:MM' en minutos desde la medianoche de su fecha (la que termina antes o igual cruza la medianoche). */
function franjaEnMinutos(inicio, fin) {
    const a = aMinutos(inicio);
    let b = aMinutos(fin);
    if (a == null || b == null) return null;
    if (b <= a) b += MIN_DIA;
    return { desde: a, hasta: b };
}

module.exports = { minutosNocturnosDelTurno, partirExtraDominical, franjaEnMinutos };
