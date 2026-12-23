const { test } = require('node:test');
const assert = require('node:assert/strict');

const { minutosNocturnosDelTurno, partirExtraDominical, franjaEnMinutos } = require('../../domain/asistencia/recargoNocturnoTurno');
const { clasificarHoraExtra } = require('../../domain/asistencia/clasificarHoraExtra');
const r = require('../../domain/asistencia/reporteHorasExtra');
const excel = require('../../domain/asistencia/reportesExcel');

// Recargo nocturno del turno y noche en domingos y festivos (asistencia.md §173). Datos inventados.
const NOCHE = { inicio: '19:00', fin: '06:00' };
const h = (hh, mm = 0) => hh * 60 + mm;

test('§173 turno 14-22 con salida 22:16: 3 h de recargo nocturno', () => {
    const n = minutosNocturnosDelTurno({ entrada: '14:00', salida: '22:00', minutosAlmuerzo: 60, presenciaDesde: h(13, 57), presenciaHasta: h(22, 16), ventanaNocturna: NOCHE });
    assert.deepEqual(n, { programados: 180, trabajados: 180 });
});

test('§173 lo trabajado sin pasar de la malla: sale a las 21:00, cobra 2 h', () => {
    const n = minutosNocturnosDelTurno({ entrada: '14:00', salida: '22:00', presenciaDesde: h(14), presenciaHasta: h(21), ventanaNocturna: NOCHE });
    assert.deepEqual(n, { programados: 180, trabajados: 120 });
});

test('§173 sin presencia no se paga, pero se ve lo programado', () => {
    const n = minutosNocturnosDelTurno({ entrada: '14:00', salida: '22:00', presenciaDesde: null, presenciaHasta: null, ventanaNocturna: NOCHE });
    assert.deepEqual(n, { programados: 180, trabajados: 0 });
});

test('§173 turno 22-06 cruza la medianoche y cuenta completo; el almuerzo sale de la noche si no hay día', () => {
    const n = minutosNocturnosDelTurno({ entrada: '22:00', salida: '06:00', minutosAlmuerzo: 30, presenciaDesde: h(21, 50), presenciaHasta: h(24 + 6, 5), ventanaNocturna: NOCHE });
    assert.deepEqual(n, { programados: 450, trabajados: 450 });
});

test('§173 turno de día no tiene noche', () => {
    const n = minutosNocturnosDelTurno({ entrada: '07:00', salida: '16:00', presenciaDesde: h(7), presenciaHasta: h(16), ventanaNocturna: NOCHE });
    assert.deepEqual(n, { programados: 0, trabajados: 0 });
});

test('§173 ventana vieja (antes de la Ley 2466, desde las 21:00)', () => {
    const n = minutosNocturnosDelTurno({ entrada: '14:00', salida: '22:00', presenciaDesde: h(14), presenciaHasta: h(22), ventanaNocturna: { inicio: '21:00', fin: '06:00' } });
    assert.deepEqual(n, { programados: 60, trabajados: 60 });
});

test('§173 la hora extra aprobada dentro del turno no se cuenta dos veces', () => {
    const n = minutosNocturnosDelTurno({ entrada: '14:00', salida: '22:00', presenciaDesde: h(14), presenciaHasta: h(22), ventanaNocturna: NOCHE, excluir: [franjaEnMinutos('21:00', '22:00')] });
    assert.equal(n.trabajados, 120);
});

test('§173 domingo sin descanso 08-20: 10,5 h HED-F y 1 h HEN-F', () => {
    const n = minutosNocturnosDelTurno({ entrada: '08:00', salida: '20:00', minutosAlmuerzo: 30, presenciaDesde: h(7, 55), presenciaHasta: h(20, 10), ventanaNocturna: NOCHE });
    assert.equal(n.trabajados, 60);
    assert.deepEqual(partirExtraDominical(690, n.trabajados), { minutos_extra_dominical: 630, minutos_extra_nocturna_dominical: 60 });
    assert.deepEqual(partirExtraDominical(30, 60), { minutos_extra_dominical: 0, minutos_extra_nocturna_dominical: 30 });
});

test('§173 HEN-F al 265 % (100 + 75 + 90) y en las extras', () => {
    assert.equal(r.factoresDe().extras_nocturnas_dominicales_festivas, 2.65);
    assert.ok(r.CLASES_EXTRA.includes('extras_nocturnas_dominicales_festivas'));
    assert.equal(r.CLASES[r.CLASES.length - 1], 'extras_nocturnas_dominicales_festivas');
});

test('§173 hora extra de domingo de 18 a 21 fuera del turno: con la noche festiva, 1 h HED-F y 2 h HEN-F', () => {
    const base = { inicio: '18:00', fin: '21:00', turno: { entrada: '08:00', salida: '16:00' }, dia0EsFestivo: true, dia1EsFestivo: false, ventanaNocturna: NOCHE };
    assert.deepEqual(clasificarHoraExtra(base), [{ clase: 'extras_dominicales_festivas', minutos: 180 }]);
    assert.deepEqual(clasificarHoraExtra({ ...base, nocheFestiva: true }), [
        { clase: 'extras_dominicales_festivas', minutos: 60 },
        { clase: 'extras_nocturnas_dominicales_festivas', minutos: 120 }
    ]);
});

test('§173 el Excel no mueve columnas: HEN-F y RN de turno van al final', () => {
    const sin = excel.encabezadosHorasExtra({ conDinero: false });
    assert.equal(sin[6], 'Recargo nocturno (h)');
    assert.equal(sin[10], 'Extras dominicales / festivas (115%) (h)');
    assert.equal(sin[11], 'Total horas');
    assert.deepEqual(sin.slice(-3), ['Aclaraciones', 'Extra nocturna dom/fest (h)', 'RN de turno (h)']);
    const con = excel.encabezadosHorasExtra({ conDinero: true });
    assert.deepEqual(con.slice(-4), ['Aclaraciones', 'Extra nocturna dom/fest (h)', 'Extra nocturna dom/fest ($)', 'RN de turno (h)']);
    assert.equal(excel.ENCABEZADOS_DOMINGOS[excel.ENCABEZADOS_DOMINGOS.length - 2], 'Horas de la semana');
});
