const { test } = require('node:test');
const assert = require('node:assert/strict');

const r = require('../../domain/asistencia/reporteHorasExtra');
const { rangoDelMes } = require('../../utils/fechaBogota');

test('reporte HE: periodo AAAA-MM', () => {
    assert.equal(r.esPeriodo('2026-10'), true);
    assert.equal(r.esPeriodo('2026-13'), false);
    assert.equal(r.esPeriodo('2026-1'), false);
    assert.equal(r.esPeriodo(undefined), false);
    assert.equal(r.periodoDe('2026-10-21'), '2026-10');
    assert.equal(r.esClase('extras_diurnas'), true);
    assert.equal(r.esClase('otra'), false);
});

test('reporte HE: rango del mes', () => {
    assert.deepEqual(rangoDelMes('2026-02'), { desde: '2026-02-01', hasta: '2026-02-28' });
    assert.deepEqual(rangoDelMes('2028-02'), { desde: '2028-02-01', hasta: '2028-02-29' });
    assert.deepEqual(rangoDelMes('2026-12'), { desde: '2026-12-01', hasta: '2026-12-31' });
});

test('reporte HE: total suma las 5 clases; horas extra solo diurnas, nocturnas y dominicales 115%', () => {
    // Fila de Juan Sebastián en el Excel V.3: 2 recargo + 5 diurnas + 6 dominicales 115% = 13.
    const f = { recargo_nocturno: 2, extras_diurnas: 5, extras_nocturnas: 0, dominicales_festivas: 0, extras_dominicales_festivas: 6 };
    assert.equal(r.totalHoras(f), 13);
    assert.equal(r.horasExtraDe(f), 11);
    assert.equal(r.horasDeMinutos(90), 1.5);
    assert.equal(r.horasDeMinutos(0), 0);
});

test('reporte HE: valor hora = salario / horas_mes de la tarifa (210 por defecto), 0 si no hay salario', () => {
    assert.equal(r.valorHora(2100000), 10000);
    assert.equal(r.valorHora(2400000, { horas_mes: 240 }), 10000);
    assert.equal(r.valorHora(null), 0);
    assert.equal(r.valorHora(0), 0);
    assert.equal(r.DIVISOR_HORAS_MES, 210);
});

test('reporte HE: dinero por clase con los factores de ley', () => {
    const vh = 10000; // salario 2.100.000 / 210
    assert.equal(r.dineroDeClase('recargo_nocturno', 2, vh), 7000); // 2 x 10000 x 0.35
    assert.equal(r.dineroDeClase('extras_diurnas', 5, vh), 62500); // 5 x 10000 x 1.25
    assert.equal(r.dineroDeClase('extras_nocturnas', 1, vh), 17500); // 1 x 10000 x 1.75
    assert.equal(r.dineroDeClase('dominicales_festivas', 3, vh), 57000); // 3 x 10000 x 1.90 (Formulas: hora + 90 %)
    assert.equal(r.dineroDeClase('extras_dominicales_festivas', 6, vh), 129000); // 6 x 10000 x 2.15
    assert.equal(r.dineroDeClase('extras_diurnas', 0, vh), 0);
});

test('reporte HE: dinero total de una fila suma las 5 clases', () => {
    const vh = r.valorHora(2100000);
    const fila = { recargo_nocturno: 2, extras_diurnas: 5, extras_nocturnas: 0, dominicales_festivas: 0, extras_dominicales_festivas: 6 };
    // 7000 + 62500 + 0 + 0 + 129000
    assert.equal(r.dineroDeFila(fila, vh), 198500);
});

test('reporte HE: filaReporte pasa minutos a horas y, con dinero, agrega pesos', () => {
    const base = { users_company_id: 8, nombre: 'Ana', salario: 2100000, idcampania: 4, campania: 'Claro' };
    const minutos = { extras_diurnas: 90, recargo_nocturno: 120 }; // 1.5 h y 2 h

    const sinDinero = r.filaReporte(base, minutos);
    assert.equal(sinDinero.extras_diurnas, 1.5);
    assert.equal(sinDinero.recargo_nocturno, 2);
    assert.equal(sinDinero.extras_nocturnas, 0);
    assert.equal(sinDinero.total_horas, 3.5);
    assert.equal(sinDinero.total_dinero, undefined);
    assert.equal(sinDinero.campania, 'Claro');

    const conDinero = r.filaReporte(base, minutos, { conDinero: true });
    assert.equal(conDinero.valor_hora, 10000);
    assert.equal(conDinero.extras_diurnas_dinero, 18750); // 1.5 x 10000 x 1.25
    assert.equal(conDinero.recargo_nocturno_dinero, 7000); // 2 x 10000 x 0.35
    assert.equal(conDinero.total_dinero, 25750);
});

test('reporte HE: sin salario, las horas salen pero el dinero es 0', () => {
    const base = { users_company_id: 9, nombre: 'Beto', salario: null };
    const fila = r.filaReporte(base, { extras_diurnas: 60 }, { conDinero: true });
    assert.equal(fila.extras_diurnas, 1);
    assert.equal(fila.valor_hora, 0);
    assert.equal(fila.total_dinero, 0);
});

test('reporte HE: totales de varias filas (horas y dinero)', () => {
    const vh = r.valorHora(2400000);
    const filas = [
        r.filaReporte({ users_company_id: 1, salario: 2400000 }, { extras_diurnas: 60 }, { conDinero: true }),
        r.filaReporte({ users_company_id: 2, salario: 2400000 }, { extras_diurnas: 120, recargo_nocturno: 60 }, { conDinero: true })
    ];
    const t = r.totalesDe(filas);
    assert.equal(t.extras_diurnas, 3); // 1 + 2
    assert.equal(t.recargo_nocturno, 1);
    assert.equal(t.total_horas, 4);
    assert.equal(t.empleados, 2);
    // dinero: (1+2) h diurnas x 1.25 x vh + 1 h recargo x 0.35 x vh
    assert.equal(t.total_dinero, r.dineroDeClase('extras_diurnas', 3, vh) + r.dineroDeClase('recargo_nocturno', 1, vh));
});

test('reporte HE: totales sin dinero no incluye total_dinero', () => {
    const filas = [r.filaReporte({ users_company_id: 1 }, { extras_diurnas: 60 })];
    const t = r.totalesDe(filas);
    assert.equal(t.total_horas, 1);
    assert.equal('total_dinero' in t, false);
});

// §169: tarifas con vigencia (migración 128), como la hoja LIQUIDACION de Formulas.xlsx.
const TARIFAS = [
    { vigente_desde: '2000-01-01', horas_mes: 240, pct_recargo_nocturno: 35, pct_extra_diurna: 25, pct_extra_nocturna: 75, pct_dominical: 75, festivo_paga_hora: 1, domingo_paga_hora: 0 },
    { vigente_desde: '2025-07-15', horas_mes: 220, pct_recargo_nocturno: 35, pct_extra_diurna: 25, pct_extra_nocturna: 75, pct_dominical: 80, festivo_paga_hora: 1, domingo_paga_hora: 0 },
    { vigente_desde: '2026-07-01', horas_mes: 220, pct_recargo_nocturno: 35, pct_extra_diurna: 25, pct_extra_nocturna: 75, pct_dominical: 90, festivo_paga_hora: 1, domingo_paga_hora: 0 },
    { vigente_desde: '2026-07-15', horas_mes: 210, pct_recargo_nocturno: 35, pct_extra_diurna: 25, pct_extra_nocturna: 75, pct_dominical: 90, festivo_paga_hora: 1, domingo_paga_hora: 0 },
    { vigente_desde: '2027-07-01', horas_mes: 210, pct_recargo_nocturno: 35, pct_extra_diurna: 25, pct_extra_nocturna: 75, pct_dominical: 100, festivo_paga_hora: 1, domingo_paga_hora: 0 }
];

test('§169 factores de Formulas: RN 35 %, HED 125 %, HEN 175 %, D-F 190 %, HEDF 215 %', () => {
    assert.deepEqual(r.factoresDe(), {
        recargo_nocturno: 0.35, extras_diurnas: 1.25, extras_nocturnas: 1.75, dominicales_festivas: 1.9, extras_dominicales_festivas: 2.15,
        extras_nocturnas_dominicales_festivas: 2.65
    });
    // El domingo con descanso paga solo el recargo; con el 100 % de 2027, D-F 200 % y HEDF 225 %.
    assert.equal(r.factoresDe(TARIFAS[3], { domingo: true }).dominicales_festivas, 0.9);
    assert.equal(r.factoresDe(TARIFAS[3], { domingo: true }).extras_dominicales_festivas, 2.15);
    assert.equal(r.factoresDe(TARIFAS[4], { domingo: true }).dominicales_festivas, 1);
    assert.equal(r.factoresDe(TARIFAS[4]).dominicales_festivas, 2);
    assert.equal(r.factoresDe(TARIFAS[4]).extras_dominicales_festivas, 2.25);
    assert.equal(r.factoresDe(TARIFAS[0]).dominicales_festivas, 1.75);
});

test('§169 tarifa vigente por fecha', () => {
    assert.equal(r.tarifaVigente(TARIFAS, '2026-07-14').horas_mes, 220);
    assert.equal(r.tarifaVigente(TARIFAS, '2026-07-15').horas_mes, 210);
    assert.equal(r.tarifaVigente(TARIFAS, '2026-07-05').pct_dominical, 90);
    assert.equal(r.tarifaVigente(TARIFAS, '2025-01-10').horas_mes, 240);
    assert.equal(r.tarifaVigente([], '2026-12-22'), r.TARIFA_POR_DEFECTO);
    assert.equal(r.tarifaVigente(TARIFAS, new Date('2027-08-01T00:00:00Z')).pct_dominical, 100);
});

test('§169 cada hora se paga con la tarifa de su fecha (julio de 2026 cambia a mitad de mes)', () => {
    const porTarifa = r.minutosPorTarifa([
        { fecha: '2026-07-05', clase: 'extras_diurnas', minutos: 60 },   // 220 h
        { fecha: '2026-07-20', clase: 'extras_diurnas', minutos: 60 },   // 210 h
        { fecha: '2026-07-20', clase: 'dominicales_festivas', minutos: 0 },
        { fecha: '2026-07-26', clase: 'otra', minutos: 60 }
    ], TARIFAS);
    assert.equal(porTarifa.length, 2);
    assert.deepEqual(porTarifa.map((g) => g.tarifa.horas_mes), [220, 210]);
    const fila = r.filaReporte({ salario: 2310000 }, { extras_diurnas: 120 }, { conDinero: true, porTarifa });
    // 2.310.000/220 = 10.500 x 1.25 = 13.125; 2.310.000/210 = 11.000 x 1.25 = 13.750
    assert.equal(fila.extras_diurnas, 2);
    assert.equal(fila.extras_diurnas_dinero, 26875);
    assert.equal(fila.total_dinero, 26875);
    assert.equal(fila.valor_hora, 11000);
    assert.equal(fila.horas_mes, 210);
});

test('§169 domingo de malla con descanso al 90 % y festivo entre semana al 190 %', () => {
    const vh = 1750905 / 210; // 8.337,64
    const tramos = [
        { fecha: '2026-12-20', clase: 'dominicales_festivas', minutos: 450 },   // domingo (caso 3 de §160)
        { fecha: '2026-12-08', clase: 'dominicales_festivas', minutos: 480 },   // festivo martes
        { fecha: '2026-12-27', clase: 'extras_dominicales_festivas', minutos: 420 } // domingo sin descanso (caso 1)
    ];
    const porTarifa = r.minutosPorTarifa(tramos, TARIFAS);
    assert.deepEqual(porTarifa[0].minutosDomingo, { dominicales_festivas: 450 });
    assert.deepEqual(porTarifa[0].minutos, { dominicales_festivas: 480, extras_dominicales_festivas: 420 });
    const fila = r.filaReporte({ salario: 1750905 }, { dominicales_festivas: 930, extras_dominicales_festivas: 420 }, { conDinero: true, porTarifa });
    assert.equal(fila.dominicales_festivas, 15.5); // las horas no cambian: 7,5 + 8
    const domingo = Math.round(vh * 7.5 * 0.9 * 100) / 100;   // 56.279,08
    const festivo = Math.round(vh * 8 * 1.9 * 100) / 100;     // 126.732,16
    assert.equal(fila.dominicales_festivas_dinero, Math.round((domingo + festivo) * 100) / 100);
    assert.equal(fila.extras_dominicales_festivas_dinero, Math.round(vh * 7 * 2.15 * 100) / 100);
});

test('§172 sin tabla de tarifas el domingo de la malla paga la hora + el recargo (190 %), como Formulas', () => {
    const porTarifa = r.minutosPorTarifa([{ fecha: '2026-12-13', clase: 'dominicales_festivas', minutos: 60 }], []);
    const fila = r.filaReporte({ salario: 2100000 }, { dominicales_festivas: 60 }, { conDinero: true, porTarifa });
    assert.equal(fila.dominicales_festivas_dinero, 19000); // 10.000 x 1,90
});

test('§169 cuadra con Formulas.xlsx: Angélica Castellanos, 1.750.905 y 1 h de cada clase', () => {
    const porTarifa = r.minutosPorTarifa(['recargo_nocturno', 'extras_diurnas', 'extras_nocturnas', 'dominicales_festivas', 'extras_dominicales_festivas']
        .map((clase) => ({ fecha: '2026-12-15', clase, minutos: 60 })), TARIFAS);
    const minutos = { recargo_nocturno: 60, extras_diurnas: 60, extras_nocturnas: 60, dominicales_festivas: 60, extras_dominicales_festivas: 60 };
    const f = r.filaReporte({ salario: 1750905 }, minutos, { conDinero: true, porTarifa });
    assert.equal(f.valor_hora, 8337.64);                     // W4
    assert.equal(f.extras_diurnas_dinero, 10422.05);         // Y4
    assert.equal(f.extras_nocturnas_dinero, 14590.88);       // AA4
    assert.equal(f.dominicales_festivas_dinero, 15841.52);   // AC4
    assert.equal(f.extras_dominicales_festivas_dinero, 17925.93); // AE4
    assert.equal(f.recargo_nocturno_dinero, 2918.17);        // AJ4
    // AF4 (total horas extras) = 58.780,38; AK4 (+ recargo nocturno) = 61.698,56
    assert.equal(Math.round((f.total_dinero - f.recargo_nocturno_dinero) * 100) / 100, 58780.38);
    assert.equal(f.total_dinero, 61698.55);
});
