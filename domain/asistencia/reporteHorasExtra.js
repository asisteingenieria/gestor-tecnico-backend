// Reglas puras del reporte mensual de horas extras (asistencia.md §32). El reporte ya no se arma
// ni se envía a mano: se calcula con las horas extra aprobadas del mes. Cada hora extra lleva su
// clase (las 5 del formato V.3). Financiera ve, además del mismo reporte que el jefe, el costo en
// dinero por campaña y totales. Puro: sin E/S; las fechas llegan como 'YYYY-MM-DD'.

// Las 5 columnas de horas del formato, en su orden, y al final la extra nocturna dominical o festiva (HEN-F, §173), que
// el formato no tenía. Va al final para no mover las columnas del Excel.
const CLASES = ['recargo_nocturno', 'extras_diurnas', 'extras_nocturnas', 'dominicales_festivas', 'extras_dominicales_festivas',
    'extras_nocturnas_dominicales_festivas'];

// Las que son horas extra propiamente (se pagan la hora completa + el recargo). Las otras dos son
// recargos sobre horas ordinarias: se paga solo el recargo.
const CLASES_EXTRA = ['extras_diurnas', 'extras_nocturnas', 'extras_dominicales_festivas', 'extras_nocturnas_dominicales_festivas'];

// Tarifas con vigencia (migración 128, asistencia.md §169), como la hoja LIQUIDACION de Formulas.xlsx:
// valor hora = salario / horas_mes y un % por clase. Cada hora se paga con la tarifa vigente en su fecha.
// Esta es la vigente desde el 15-jul-2026 (42 h, dominical 90 %) y se usa si la tabla no está.
const TARIFA_POR_DEFECTO = Object.freeze({
    vigente_desde: '2026-07-15',
    horas_mes: 210,
    pct_recargo_nocturno: 35,
    pct_extra_diurna: 25,
    pct_extra_nocturna: 75,
    pct_dominical: 90,
    festivo_paga_hora: 1,
    domingo_paga_hora: 1   // §172: el domingo de la malla también paga la hora + el % (190 %), como Formulas
});

/**
 * Factor sobre el valor de la hora ordinaria por clase. El recargo nocturno paga solo el %; las extras
 * pagan la hora + el %; la extra dominical/festiva es hora + extra diurna + dominical (215 %).
 * Dominical/festivo (§169): el festivo de lunes a sábado trabajado paga la hora + el % (Formulas: 190 %),
 * porque el sueldo paga su descanso y no el trabajo; el domingo de la malla con descanso en la semana (caso 3
 * de §160) pagaba solo el % (90 %); desde §172 (migración 131) paga también la hora (190 %), como la liquidación
 * de Formulas.xlsx. La bandera domingo_paga_hora de la tarifa decide.
 * Con `domingo: true` da los factores del domingo. Un festivo que cae en domingo es domingo (§130).
 */
function factoresDe(tarifa = TARIFA_POR_DEFECTO, { domingo = false } = {}) {
    const p = (k) => (Number(tarifa[k]) || 0) / 100;
    const hora = Number(domingo ? tarifa.domingo_paga_hora : tarifa.festivo_paga_hora) ? 1 : 0;
    return {
        recargo_nocturno: p('pct_recargo_nocturno'),
        extras_diurnas: redondear4(1 + p('pct_extra_diurna')),
        extras_nocturnas: redondear4(1 + p('pct_extra_nocturna')),
        dominicales_festivas: redondear4(hora + p('pct_dominical')),
        extras_dominicales_festivas: redondear4(1 + p('pct_extra_diurna') + p('pct_dominical')),
        // §173: hora + extra nocturna + dominical (265 % con 75 % y 90 %), como =((W*(0,75+0,9))+W) en la liquidación.
        extras_nocturnas_dominicales_festivas: redondear4(1 + p('pct_extra_nocturna') + p('pct_dominical'))
    };
}

const redondear4 = (n) => Math.round(n * 10000) / 10000;
const fechaTexto = (f) => (f instanceof Date ? f.toISOString().slice(0, 10) : String(f).slice(0, 10));
const esDomingo = (f) => new Date(`${fechaTexto(f)}T00:00:00Z`).getUTCDay() === 0;

/** La tarifa vigente en `fecha` ('YYYY-MM-DD'): la de vigente_desde más reciente <= fecha. */
function tarifaVigente(tarifas, fecha) {
    const dia = fechaTexto(fecha);
    let elegida = null;
    for (const t of tarifas || []) {
        const desde = fechaTexto(t.vigente_desde);
        if (desde <= dia && (!elegida || desde > fechaTexto(elegida.vigente_desde))) elegida = t;
    }
    return elegida ?? TARIFA_POR_DEFECTO;
}

// Compatibilidad: divisor y factores de la tarifa por defecto.
const DIVISOR_HORAS_MES = TARIFA_POR_DEFECTO.horas_mes;
const FACTOR_DINERO = factoresDe(TARIFA_POR_DEFECTO);

function redondear2(n) {
    const x = Number(n);
    if (!Number.isFinite(x)) return 0;
    return Math.round(Number(`${x}e2`)) / 100;
}

function esPeriodo(periodo) {
    return typeof periodo === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(periodo);
}

const periodoDe = (fecha) => String(fecha).slice(0, 7);
const esClase = (clase) => CLASES.includes(clase);

function horasDeMinutos(minutos) {
    return redondear2((Number(minutos) || 0) / 60);
}

function sumar(fila, clases) {
    return redondear2(clases.reduce((acc, c) => acc + (Number(fila[c]) || 0), 0));
}

const totalHoras = (fila) => sumar(fila, CLASES);
const horasExtraDe = (fila) => sumar(fila, CLASES_EXTRA);

/** Valor de una hora ordinaria: salario mensual / horas_mes de la tarifa. 0 si no hay salario. */
function valorHora(salarioMensual, tarifa = TARIFA_POR_DEFECTO) {
    const s = Number(salarioMensual);
    const divisor = Number(tarifa.horas_mes) || DIVISOR_HORAS_MES;
    return Number.isFinite(s) && s > 0 ? s / divisor : 0;
}

/** Dinero de una clase: horas × valorHora × factor de la clase (de la tarifa por defecto si no se da). */
function dineroDeClase(clase, horas, vh, factores = FACTOR_DINERO) {
    return redondear2((Number(horas) || 0) * vh * (factores[clase] || 0));
}

/** Dinero total de una fila (un empleado) sumando sus 5 clases. */
function dineroDeFila(fila, vh, factores = FACTOR_DINERO) {
    return redondear2(CLASES.reduce((acc, c) => acc + dineroDeClase(c, fila[c], vh, factores), 0));
}

/**
 * Agrupa minutos fechados por la tarifa vigente en cada fecha: [{ fecha, clase, minutos }] →
 * [{ tarifa, minutos: { clase: n }, minutosDomingo: { clase: n } }], de la tarifa más antigua a la más
 * reciente. Los dominicales que caen en domingo van aparte: se pagan distinto que los de festivo (§169).
 */
function minutosPorTarifa(tramosFechados, tarifas) {
    const grupos = new Map();
    for (const t of tramosFechados || []) {
        if (!esClase(t.clase) || !(Number(t.minutos) > 0)) continue;
        const tarifa = tarifaVigente(tarifas, t.fecha);
        const clave = fechaTexto(tarifa.vigente_desde);
        if (!grupos.has(clave)) grupos.set(clave, { tarifa, minutos: {}, minutosDomingo: {} });
        const grupo = grupos.get(clave);
        const m = t.clase === 'dominicales_festivas' && esDomingo(t.fecha) ? grupo.minutosDomingo : grupo.minutos;
        m[t.clase] = (m[t.clase] || 0) + Number(t.minutos);
    }
    return [...grupos.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, g]) => g);
}

/**
 * Arma una fila del reporte a partir de los minutos aprobados por clase de un empleado.
 * `conDinero` agrega el valor en pesos (solo para financiera). `base` trae los datos del empleado
 * (documento, nombre, campania, etc.) ya resueltos por el repositorio. `porTarifa` (de minutosPorTarifa)
 * paga cada grupo de minutos con su tarifa; sin él, todo va con la tarifa por defecto.
 */
function filaReporte(base, minutosPorClase, { conDinero, porTarifa } = {}) {
    const fila = { ...base };
    for (const c of CLASES) fila[c] = horasDeMinutos(minutosPorClase[c] ?? 0);
    fila.total_horas = totalHoras(fila);
    if (conDinero) {
        const grupos = porTarifa && porTarifa.length ? porTarifa : [{ tarifa: TARIFA_POR_DEFECTO, minutos: minutosPorClase }];
        const ultima = grupos[grupos.length - 1].tarifa;
        fila.valor_hora = redondear2(valorHora(base.salario, ultima));
        fila.horas_mes = Number(ultima.horas_mes) || DIVISOR_HORAS_MES;
        for (const c of CLASES) {
            fila[`${c}_dinero`] = redondear2(grupos.reduce((acc, g) => {
                const vh = valorHora(base.salario, g.tarifa);
                return acc
                    + dineroDeClase(c, horasDeMinutos(g.minutos[c] ?? 0), vh, factoresDe(g.tarifa))
                    + dineroDeClase(c, horasDeMinutos(g.minutosDomingo?.[c] ?? 0), vh, factoresDe(g.tarifa, { domingo: true }));
            }, 0));
        }
        fila.total_dinero = redondear2(CLASES.reduce((acc, c) => acc + fila[`${c}_dinero`], 0));
    }
    return fila;
}

/** Totales (horas y, si las filas traen dinero, pesos) de un conjunto de filas ya armadas. */
function totalesDe(filas) {
    const t = Object.fromEntries(CLASES.map((c) => [c, 0]));
    let totalHorasAcum = 0;
    let totalDinero = 0;
    const conDinero = filas.some((f) => f.total_dinero !== undefined);
    for (const f of filas) {
        for (const c of CLASES) t[c] = redondear2(t[c] + (Number(f[c]) || 0));
        totalHorasAcum = redondear2(totalHorasAcum + (Number(f.total_horas) || 0));
        totalDinero = redondear2(totalDinero + (Number(f.total_dinero) || 0));
    }
    return { ...t, total_horas: totalHorasAcum, ...(conDinero ? { total_dinero: totalDinero } : {}), empleados: filas.length };
}

module.exports = {
    CLASES,
    CLASES_EXTRA,
    FACTOR_DINERO,
    DIVISOR_HORAS_MES,
    TARIFA_POR_DEFECTO,
    factoresDe,
    tarifaVigente,
    minutosPorTarifa,
    esPeriodo,
    periodoDe,
    esClase,
    horasDeMinutos,
    totalHoras,
    horasExtraDe,
    valorHora,
    dineroDeClase,
    dineroDeFila,
    filaReporte,
    totalesDe
};
