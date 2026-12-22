const { test } = require('node:test');
const assert = require('node:assert/strict');

const { resumenDeJornadas, totalesEquipo } = require('../../domain/asistencia/resumenMensual');

const j = (fecha, estado, extra = {}) => ({
    fecha, estado,
    minutos_tarde: 0, minutos_trabajados: 0, minutos_extra: 0,
    minutos_pausa_bano: 0, minutos_break: 0, minutos_pausa_almuerzo: 0, minutos_capacitacion: 0,
    minutos_salida_anticipada: 0, ...extra
});

test('resumen de jornadas: cuenta trabajados, ausencias, tarde y puntualidad', () => {
    const r = resumenDeJornadas([
        j('2026-10-01', 'finalizada', { minutos_trabajados: 480 }),
        j('2026-10-02', 'finalizada', { minutos_trabajados: 470, minutos_tarde: 10 }),
        j('2026-10-03', 'ausente'),
        j('2026-10-04', 'pendiente')
    ]);
    assert.equal(r.dias_trabajados, 2);
    assert.equal(r.ausencias, 1);
    assert.equal(r.dias_tarde, 1);
    assert.equal(r.dias_puntuales, 1);
    assert.equal(r.porcentaje_puntualidad, 50);
    assert.equal(r.minutos_trabajados, 950);
    assert.equal(r.minutos_tarde, 10);
    assert.equal(r.dias.length, 4);
    assert.equal(r.dias[0].estado, 'finalizada');
});

test('resumen suma las pausas por tipo (break y capacitación aparte)', () => {
    const r = resumenDeJornadas([
        j('2026-10-01', 'finalizada', { minutos_pausa_bano: 20, minutos_break: 15, minutos_pausa_almuerzo: 60, minutos_capacitacion: 90, minutos_extra: 30 })
    ]);
    assert.equal(r.minutos_bano, 20);
    assert.equal(r.minutos_break, 15);
    assert.equal(r.minutos_almuerzo, 60);
    assert.equal(r.minutos_capacitacion, 90);
    assert.equal(r.minutos_extra, 30);
});

test('fecha de celda se normaliza a YYYY-MM-DD aunque venga como Date', () => {
    const r = resumenDeJornadas([j(new Date('2026-10-05T00:00:00Z'), 'finalizada')]);
    assert.equal(r.dias[0].fecha, '2026-10-05');
});

test('totales del equipo suman por empleado y promedian la puntualidad global', () => {
    const e1 = resumenDeJornadas([j('2026-10-01', 'finalizada', { minutos_trabajados: 480 }), j('2026-10-02', 'ausente')]);
    const e2 = resumenDeJornadas([j('2026-10-01', 'finalizada', { minutos_trabajados: 470, minutos_tarde: 10 })]);
    const t = totalesEquipo([e1, e2]);
    assert.equal(t.empleados, 2);
    assert.equal(t.dias_trabajados, 2);
    assert.equal(t.ausencias, 1);
    assert.equal(t.minutos_trabajados, 950);
    assert.equal(t.porcentaje_puntualidad, 50); // 1 puntual de 2 días trabajados
});

test('novedades de asistencia aprobadas: marcan el día y el cambio de mañana entra como programado (§103.2)', () => {
    const { aprobadasPorFecha } = require('../../domain/asistencia/resumenMensual');
    const aprobadas = aprobadasPorFecha([
        { fecha: '2026-12-02', notas: 'Cambio de turno #2', es_descanso: 0, hora_entrada: '10:00:00', hora_salida: '17:30:00' },
        { fecha: '2026-12-04', notas: 'Cambio de turno #4', es_descanso: 0, hora_entrada: '10:00:00', hora_salida: '17:30:00' },
        { fecha: '2026-12-05', notas: 'Libre #9', es_descanso: 1, es_libre: 1, hora_entrada: '00:00:00', hora_salida: '00:00:00' },
        { fecha: '2026-12-06', notas: 'Malla 08:00-15:30', es_descanso: 0, hora_entrada: '08:00:00', hora_salida: '15:30:00' }
    ]);
    assert.equal(aprobadas.size, 3);
    const r = resumenDeJornadas([j('2026-12-02', 'finalizada', { minutos_tarde: 11 })], new Map(), new Set(['2026-12-05']), new Set(['2026-12-05']), aprobadas);
    const dia = (f) => r.dias.find((d) => d.fecha === f);
    assert.deepEqual(dia('2026-12-02').novedad_asistencia, { tipo: 'cambio_turno', id: 2, hora_entrada: '10:00', hora_salida: '17:30' });
    assert.equal(dia('2026-12-02').estado, 'finalizada');
    assert.equal(dia('2026-12-04').estado, 'programado');
    assert.equal(dia('2026-12-04').novedad_asistencia.id, 4);
    assert.equal(dia('2026-12-05').estado, 'descanso');
    assert.equal(dia('2026-12-05').libre, true);
    assert.deepEqual(dia('2026-12-05').novedad_asistencia, { tipo: 'libre', id: 9, hora_entrada: null, hora_salida: null });
    assert.equal(dia('2026-12-06'), undefined);
    assert.equal(r.dias_trabajados, 1);
});

test('semanaCompleta: del lunes de la semana del 1 al domingo de la del último (§105)', () => {
    const { semanaCompleta } = require('../../utils/fechaBogota');
    assert.deepEqual(semanaCompleta('2026-12-01', '2026-12-31'), { lunes: '2026-11-30', domingo: '2027-01-03' });
    // Noviembre de 2026 empieza en domingo y termina en lunes.
    assert.deepEqual(semanaCompleta('2026-11-01', '2026-11-30'), { lunes: '2026-10-26', domingo: '2026-12-06' });
    // Un mes que empieza en lunes y termina en domingo no se extiende.
    assert.deepEqual(semanaCompleta('2027-02-01', '2027-02-28'), { lunes: '2027-02-01', domingo: '2027-02-28' });
});

test('resumenConSemanas: totales y grilla del mes; los días de la semana que cruza van aparte (§105)', () => {
    const { resumenConSemanas } = require('../../domain/asistencia/resumenMensual');
    const r = resumenConSemanas({
        jornadas: [
            j('2026-11-30', 'finalizada', { minutos_tarde: 5, minutos_trabajados: 450 }),
            j('2026-12-01', 'finalizada', { minutos_trabajados: 450 }),
            j('2026-12-02', 'ausente')
        ],
        descansos: new Set(['2026-11-29', '2026-12-06']),
        novedades: new Map([['2026-11-28', { tipo: 'Incapacidad', cubre_dia: true }]])
    }, '2026-12-01', '2026-12-31');
    assert.equal(r.dias_trabajados, 1);
    assert.equal(r.dias_tarde, 0);
    assert.equal(r.ausencias, 1);
    assert.equal(r.dias_descanso, 1);
    assert.equal(r.dias_novedad, 0);
    assert.deepEqual(r.dias.map((d) => d.fecha), ['2026-12-01', '2026-12-02', '2026-12-06']);
    assert.deepEqual(r.dias_fuera_mes.map((d) => [d.fecha, d.estado]), [['2026-11-28', 'novedad'], ['2026-11-29', 'descanso'], ['2026-11-30', 'finalizada']]);
});

test('cada día lleva la hora de entrada en Bogotá para la pastilla del histórico (§109); sin entrada, null', () => {
    const r = resumenDeJornadas([
        j('2026-12-01', 'finalizada', { minutos_trabajados: 480, hora_entrada_real: new Date('2026-12-01T12:56:07.000Z') }),
        j('2026-12-02', 'ausente', { hora_entrada_real: null })
    ]);
    assert.equal(r.dias[0].hora_entrada, '07:56:07');
    assert.equal(r.dias[1].hora_entrada, null);
});

test('§166: las novedades que vienen se ven en la grilla y no cuentan', () => {
    const { resumenConSemanas } = require('../../domain/asistencia/resumenMensual');
    const vac = { tipo: 'Vacaciones', cubre_dia: true };
    const r = resumenConSemanas({
        jornadas: [{ fecha: '2026-12-21', estado: 'finalizada', minutos_tarde: 0 }],
        descansos: new Set(['2026-12-27']),
        proximas: new Map([['2026-12-23', vac], ['2026-12-27', vac], ['2026-12-21', vac]])
    }, '2026-12-01', '2026-12-31');
    const dia = (f) => r.dias.find((d) => d.fecha === f);
    assert.equal(dia('2026-12-23').estado, 'novedad');
    assert.equal(dia('2026-12-23').proxima, true);
    assert.equal(dia('2026-12-27').estado, 'novedad', 'manda sobre el descanso de la malla');
    assert.equal(dia('2026-12-21').estado, 'finalizada', 'un día con jornada se deja como está');
    assert.equal(r.dias_novedad, 0);
    assert.equal(r.dias_descanso, 1);
});

test('§167: lo anterior al ingreso sale como antes_ingreso y no cuenta', () => {
    const { resumenConSemanas } = require('../../domain/asistencia/resumenMensual');
    const r = resumenConSemanas({
        jornadas: [{ fecha: '2026-12-19', estado: 'finalizada', minutos_tarde: 0 }],
        descansos: new Set(['2026-12-13', '2026-12-20']),
        ingreso: '2026-12-19'
    }, '2026-12-01', '2026-12-31');
    const dia = (f) => [...r.dias, ...r.dias_fuera_mes].find((d) => d.fecha === f);
    assert.equal(dia('2026-11-30').estado, 'antes_ingreso', 'también el lunes de la semana que cruza el mes');
    assert.equal(dia('2026-12-01').estado, 'antes_ingreso');
    assert.equal(dia('2026-12-13').estado, 'antes_ingreso', 'el descanso anterior al ingreso no cuenta');
    assert.equal(dia('2026-12-18').estado, 'antes_ingreso');
    assert.equal(dia('2026-12-19').estado, 'finalizada');
    assert.equal(dia('2026-12-20').estado, 'descanso');
    assert.equal(r.dias_descanso, 1);
    assert.equal(r.dias_trabajados, 1);
    assert.equal(r.ausencias, 0);
});
