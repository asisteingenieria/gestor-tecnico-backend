const test = require('node:test');
const assert = require('node:assert/strict');
const { validarSemanas, rangoDeSemanas, lunesDe, minutosDelDia, textoHoras, clasificarDomingo, domingosDelReporte } = require('../../domain/asistencia/semanaMalla');

// Semana del lunes 7 al domingo 13 de diciembre de 2026.
const SEMANA = ['2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11', '2026-12-12', '2026-12-13'];
const MIN_42 = 42 * 60;

let fila = 2;
const turno = (fecha, entrada, salida, almuerzo = 30, extra = {}) => ({
    fila: fila++, users_company_id: 1, cedula: '100', nombre: 'ANA', fecha,
    esDescanso: false, horaEntrada: `${entrada}:00`, horaSalida: `${salida}:00`, minutosAlmuerzo: almuerzo, novedad: null, ...extra
});
const descanso = (fecha, novedad = 'DESCANSO') => ({
    fila: fila++, users_company_id: 1, cedula: '100', nombre: 'ANA', fecha,
    esDescanso: true, horaEntrada: '00:00:00', horaSalida: '00:00:00', minutosAlmuerzo: 0, novedad
});
// Seis días de 08:00-15:30 con 30 min de almuerzo = 7 h × 6 = 42 h, y el domingo descanso.
const semanaBien = () => [...SEMANA.slice(0, 6).map((f) => turno(f, '08:00', '15:30')), descanso(SEMANA[6])];
const validar = (filas, extra = {}) => validarSemanas({ filas, existentes: new Map(), minutosSemana: MIN_42, ...extra });

test('lunes de la semana y rango de semanas completas', () => {
    assert.equal(lunesDe('2026-12-13'), '2026-12-07');
    assert.equal(lunesDe('2026-12-07'), '2026-12-07');
    assert.equal(lunesDe('2026-12-01'), '2026-11-30');
    assert.deepEqual(rangoDeSemanas(['2026-12-01', '2026-12-31']), { desde: '2026-11-30', hasta: '2027-01-03' });
});

test('las horas del día no cuentan el almuerzo', () => {
    assert.equal(minutosDelDia({ esDescanso: false, horaEntrada: '08:00:00', horaSalida: '15:30:00', minutosAlmuerzo: 30 }), 420);
    assert.equal(minutosDelDia({ esDescanso: true, horaEntrada: '00:00:00', horaSalida: '00:00:00', minutosAlmuerzo: 0 }), 0);
    assert.equal(textoHoras(2490), '41 h 30 min');
});

test('42 h exactas con un descanso: sin desajustes', () => {
    const r = validar(semanaBien());
    assert.equal(r.desajustes.length, 0);
    assert.equal(r.sinValidar.length, 0);
});

test('menos de 42 h: desajuste con las filas de esa semana', () => {
    const filas = semanaBien();
    filas[0] = turno(SEMANA[0], '08:00', '15:00');
    const r = validar(filas);
    assert.equal(r.desajustes.length, 1);
    assert.equal(r.desajustes[0].horas, '41 h 30 min');
    assert.match(r.desajustes[0].problemas[0], /faltan 30 min/);
    assert.deepEqual(r.desajustes[0].filas, filas.map((f) => f.fila).sort((a, b) => a - b));
});

test('más de 42 h: desajuste', () => {
    const filas = semanaBien();
    filas[1] = turno(SEMANA[1], '08:00', '17:00');
    const r = validar(filas);
    assert.equal(r.desajustes.length, 1);
    assert.match(r.desajustes[0].problemas[0], /se pasa 1 h 30 min/);
});

test('§107: domingo en una semana de 42 h, sin descanso, va todo al 90 %', () => {
    // Siete días de 6 h = 42 h, ninguno de descanso: ya no es desajuste.
    const r = validar(SEMANA.map((f) => turno(f, '08:00', '14:00', 0)));
    assert.equal(r.desajustes.length, 0);
    assert.equal(r.domingos.length, 1);
    assert.equal(r.domingos[0].fecha, '2026-12-13');
    assert.deepEqual([r.domingos[0].minutos_dominical, r.domingos[0].minutos_extra_dominical], [360, 0]);
    // Domingo en descanso: no hay domingo que clasificar.
    assert.equal(validar(semanaBien()).domingos.length, 0);
});

test('§107: más de 42 h trabajando el domingo sin descanso: el exceso del domingo va al 115 %', () => {
    // Lunes a sábado 7 h (42 h) + domingo 6 h = 48 h: 6 h de exceso, todas del domingo.
    const filas = [...SEMANA.slice(0, 6).map((f) => turno(f, '08:00', '15:30')), turno(SEMANA[6], '08:00', '14:00', 0)];
    let r = validar(filas);
    assert.equal(r.desajustes.length, 0);
    assert.deepEqual([r.domingos[0].minutos_dominical, r.domingos[0].minutos_extra_dominical], [0, 360]);
    // Lunes a sábado 6 h (36 h) + domingo 8 h = 44 h: 2 h al 115 % y 6 h al 90 %.
    const parcial = [...SEMANA.slice(0, 6).map((f) => turno(f, '08:00', '14:00', 0)), turno(SEMANA[6], '08:00', '16:00', 0)];
    r = validar(parcial);
    assert.deepEqual([r.domingos[0].minutos_dominical, r.domingos[0].minutos_extra_dominical], [360, 120]);
});

test('§107: pasarse con descanso, sin trabajar el domingo o con más exceso que domingo no se carga', () => {
    const conDescanso = [...SEMANA.slice(0, 5).map((f) => turno(f, '08:00', '17:30', 0)), descanso(SEMANA[5]), turno(SEMANA[6], '08:00', '12:00', 0)];
    assert.match(validar(conDescanso).desajustes[0].problemas[0], /no descansa ningún día.*1 día de descanso/);
    const sinDomingo = [...SEMANA.slice(0, 6).map((f) => turno(f, '08:00', '16:00')), descanso(SEMANA[6])];
    assert.match(validar(sinDomingo).desajustes[0].problemas[0], /el domingo no tiene horas/);
    const excesoGrande = [...SEMANA.slice(0, 6).map((f) => turno(f, '08:00', '16:30')), turno(SEMANA[6], '08:00', '10:00', 0)];
    assert.match(validar(excesoGrande).desajustes[0].problemas[0], /el domingo solo tiene 2 h/);
});

test('§107: clasificación del domingo', () => {
    assert.deepEqual(clasificarDomingo({ minutosSemana: MIN_42, minutosTotales: MIN_42, minutosDomingo: 420 }), { minutos_dominical: 420, minutos_extra_dominical: 0 });
    assert.deepEqual(clasificarDomingo({ minutosSemana: MIN_42, minutosTotales: MIN_42 + 60, minutosDomingo: 420 }), { minutos_dominical: 360, minutos_extra_dominical: 60 });
    assert.deepEqual(clasificarDomingo({ minutosSemana: MIN_42, minutosTotales: 2000, minutosDomingo: 300 }), { minutos_dominical: 300, minutos_extra_dominical: 0 });
});

test('§107: reporte con lo programado de la semana y lo trabajado el domingo', () => {
    const h = (fecha, entrada, salida, extra = {}) => ({ users_company_id: 1, fecha: new Date(`${fecha}T00:00:00Z`), es_descanso: 0, hora_entrada: entrada, hora_salida: salida, minutos_almuerzo: 0, notas: null, ...extra });
    // Lunes a sábado 7 h + domingo 6 h = 48 h programadas.
    const horarios = [...SEMANA.slice(0, 6).map((f) => h(f, '08:00:00', '15:00:00')), h(SEMANA[6], '08:00:00', '14:00:00')];
    let r = domingosDelReporte({ domingos: [{ users_company_id: 1, fecha: SEMANA[6], minutos_trabajados: 400 }], horarios, minutosSemana: MIN_42 });
    assert.deepEqual(r.get(1), { dominicales_festivas: 0, extras_dominicales_festivas: 360 });
    // Trabajó solo 4 h del domingo: la semana real queda en 46 h → 4 h al 115 %.
    r = domingosDelReporte({ domingos: [{ users_company_id: 1, fecha: SEMANA[6], minutos_trabajados: 240 }], horarios, minutosSemana: MIN_42 });
    assert.deepEqual(r.get(1), { dominicales_festivas: 0, extras_dominicales_festivas: 240 });
    // Semana de 36 h + domingo 6 h = 42 h: todo al 90 %.
    const cortos = [...SEMANA.slice(0, 6).map((f) => h(f, '08:00:00', '14:00:00')), h(SEMANA[6], '08:00:00', '14:00:00')];
    r = domingosDelReporte({ domingos: [{ users_company_id: 1, fecha: SEMANA[6], minutos_trabajados: 500 }], horarios: cortos, minutosSemana: MIN_42 });
    assert.deepEqual(r.get(1), { dominicales_festivas: 360, extras_dominicales_festivas: 0 });
});

test('semana incompleta se completa con lo ya cargado', () => {
    const filas = semanaBien().slice(2); // el Excel empieza el miércoles
    const existentes = new Map(SEMANA.slice(0, 2).map((f) => [`1|${f}`, { es_descanso: 0, hora_entrada: '08:00:00', hora_salida: '15:30:00', minutos_almuerzo: 30, notas: null }]));
    assert.equal(validar(filas, { existentes }).desajustes.length, 0);
    // Lo ya cargado también cuenta para las horas: si el lunes cargado era corto, no cuadra.
    existentes.set(`1|${SEMANA[0]}`, { es_descanso: 0, hora_entrada: '08:00:00', hora_salida: '12:00:00', minutos_almuerzo: 0, notas: null });
    assert.equal(validar(filas, { existentes }).desajustes.length, 1);
});

test('semana incompleta sin nada cargado: no se valida y se avisa', () => {
    const r = validar(semanaBien().slice(2));
    assert.equal(r.desajustes.length, 0);
    assert.equal(r.sinValidar.length, 1);
    assert.match(r.sinValidar[0].motivo, /2 días sin horario/);
});

test('semana con vacaciones en la malla o novedad de RRHH: no se valida', () => {
    const conVacaciones = semanaBien();
    conVacaciones[0] = descanso(SEMANA[0], 'VACACIONES');
    let r = validar(conVacaciones);
    assert.equal(r.desajustes.length, 0);
    assert.match(r.sinValidar[0].motivo, /VACACIONES/);

    const corta = semanaBien();
    corta[0] = turno(SEMANA[0], '08:00', '10:00');
    r = validar(corta, { novedadesRrhh: [{ users_company_id: 1, tipo: 'Incapacidad', fecha_inicial: '2026-12-01', fecha_final: '2026-12-08' }] });
    assert.equal(r.desajustes.length, 0);
    assert.match(r.sinValidar[0].motivo, /Incapacidad/);
});

test('un libre aprobado ya cargado cuenta como descanso', () => {
    const filas = semanaBien().slice(0, 6);
    const existentes = new Map([[`1|${SEMANA[6]}`, { es_descanso: 1, es_libre: 1, hora_entrada: '00:00:00', hora_salida: '00:00:00', minutos_almuerzo: 0, notas: 'Libre' }]]);
    assert.equal(validar(filas, { existentes }).desajustes.length, 0);
});

test('cada semana se valida por separado', () => {
    const segunda = semanaBien().map((f) => ({ ...f, fila: fila++, fecha: new Date(new Date(`${f.fecha}T00:00:00Z`).getTime() + 7 * 86400000).toISOString().slice(0, 10) }));
    segunda[0] = { ...segunda[0], horaSalida: '14:00:00' };
    const r = validar([...semanaBien(), ...segunda]);
    assert.equal(r.desajustes.length, 1);
    assert.equal(r.desajustes[0].semana_desde, '2026-12-14');
});

// --- Semana con festivo (§90.3): el 8 de diciembre de 2026 es festivo ---
test('semana con festivo: menos de 42 h pasa, más de 42 h no, y el festivo sin trabajar cuenta como descanso', () => {
    const festivos = new Set(['2026-12-08']);
    // Festivo en descanso y 5 días de 7 h = 35 h.
    const conFestivo = [turno(SEMANA[0], '08:00', '15:30'), descanso(SEMANA[1]), ...SEMANA.slice(2, 6).map((f) => turno(f, '08:00', '15:30')), descanso(SEMANA[6])];
    assert.equal(validar(conFestivo, { festivos }).desajustes.length, 0);
    // Sin el festivo, las 35 h son desajuste.
    assert.match(validar(conFestivo).desajustes[0].problemas[0], /faltan 7 h/);
    // El festivo sin trabajar es el descanso de la semana: trabaja los otros 6 días.
    const festivoEsDescanso = SEMANA.map((f, i) => (i === 1 ? descanso(f) : turno(f, '08:00', '14:00', 0)));
    assert.equal(validar(festivoEsDescanso, { festivos }).desajustes.length, 0);
    // Pasarse de 42 h sigue siendo desajuste: 6 días de 8,5 h = 51 h, 42,5 h sin el festivo (§129).
    const pasada = [...SEMANA.slice(0, 6).map((f) => turno(f, '08:00', '17:00')), descanso(SEMANA[6])];
    assert.match(validar(pasada, { festivos }).desajustes[0].problemas[0], /se pasa/);
});

// Detalle por domingo (asistencia.md §125).
const { domingosDetallados } = require('../../domain/asistencia/semanaMalla');

test('§125: domingosDetallados trae un registro por domingo, también los de 0 minutos', () => {
    const lunes = '2026-11-30';
    const dias = Array.from({ length: 7 }, (_, i) => new Date(Date.parse(`${lunes}T00:00:00Z`) + i * 86400000).toISOString().slice(0, 10));
    // Lunes a sábado 6 h, domingo 8 h: 44 h en la semana.
    const horarios = dias.map((fecha, i) => ({ users_company_id: 1, fecha, es_descanso: 0, hora_entrada: '08:00', hora_salida: i === 6 ? '16:00' : '14:00', minutos_almuerzo: 0 }));
    const [trabajado, ausente] = domingosDetallados({
        domingos: [{ users_company_id: 1, fecha: dias[6], minutos_trabajados: 480, extra: 'x' }, { users_company_id: 1, fecha: dias[6], minutos_trabajados: 0 }],
        horarios, minutosSemana: 2520
    });
    assert.equal(trabajado.minutos_programados, 480);
    assert.equal(trabajado.minutos_pagados, 480);
    assert.equal(trabajado.minutos_extra_dominical, 120);
    assert.equal(trabajado.minutos_dominical, 360);
    assert.equal(trabajado.minutos_semana, 2640);
    assert.equal(trabajado.extra, 'x');
    assert.equal(ausente.minutos_pagados, 0);
    assert.equal(ausente.minutos_dominical + ausente.minutos_extra_dominical, 0);
});

// Festivo trabajado (asistencia.md §129): caso Bryan Galeano, semana del 21 al 27-dic-2026 con Navidad el viernes.
test('§129: las horas del festivo trabajado no cuentan para las 42 h, ni para el 115 % del domingo', () => {
    const NAVIDAD = ['2026-12-21', '2026-12-22', '2026-12-23', '2026-12-24', '2026-12-25', '2026-12-26', '2026-12-27'];
    const festivos = new Set(['2026-12-25']);
    // Lun-jue 7,5 h, festivo 8 h, sábado descanso, domingo 8 h: 46 h en total, 38 h ordinarias.
    const semana = [...NAVIDAD.slice(0, 4).map((f) => turno(f, '13:00', '21:30', 60)), turno(NAVIDAD[4], '08:00', '17:00', 60),
        descanso(NAVIDAD[5]), turno(NAVIDAD[6], '08:00', '17:00', 60)];
    const r = validar(semana, { festivos });
    assert.equal(r.desajustes.length, 0);
    assert.equal(r.domingos[0].minutos_semana, 38 * 60);
    assert.equal(r.domingos[0].minutos_extra_dominical, 0);
    // Sin festivo es la regla de siempre: 46 h con un descanso no carga.
    assert.match(validar(semana).desajustes[0].problemas[0], /se pasa 4 h/);
    // Ordinarias por encima de 42 h siguen sin cargar, y el mensaje dice cuánto fue del festivo.
    const larga = [...NAVIDAD.slice(0, 4).map((f) => turno(f, '08:00', '20:00', 60)), turno(NAVIDAD[4], '08:00', '17:00', 60),
        descanso(NAVIDAD[5]), descanso(NAVIDAD[6])];
    assert.match(validar(larga, { festivos }).desajustes[0].problemas[0], /44 h sin contar las 8 h del festivo/);
    // El reporte de domingos tampoco cuenta el festivo para el 115 %.
    const horarios = semana.map((d) => ({ users_company_id: 1, fecha: d.fecha, es_descanso: d.esDescanso ? 1 : 0, hora_entrada: d.horaEntrada, hora_salida: d.horaSalida, minutos_almuerzo: d.minutosAlmuerzo }));
    const [dom] = domingosDetallados({ domingos: [{ users_company_id: 1, fecha: NAVIDAD[6], minutos_trabajados: 480 }], horarios, minutosSemana: MIN_42, festivos });
    assert.equal(dom.minutos_extra_dominical, 0);
    assert.equal(dom.minutos_dominical, 480);
});

// Festivo trabajado en el reporte de horas extra (asistencia.md §130).
const { festivoTrabajado } = require('../../domain/asistencia/semanaMalla');
test('§130: el festivo trabajado se paga hasta lo programado, todo al 90 %', () => {
    assert.deepEqual(festivoTrabajado({ minutosProgramados: 480, minutosTrabajados: 500 }),
        { minutos_programados: 480, minutos_pagados: 480, minutos_dominical: 480, minutos_extra_dominical: 0, minutos_semana: null });
    assert.equal(festivoTrabajado({ minutosProgramados: 480, minutosTrabajados: 300 }).minutos_dominical, 300);
    assert.equal(festivoTrabajado({ minutosProgramados: 480, minutosTrabajados: 0 }).minutos_pagados, 0);
});
