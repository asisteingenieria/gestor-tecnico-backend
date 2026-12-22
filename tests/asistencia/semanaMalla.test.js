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

test('42 h con un descanso: sin desajustes', () => {
    const r = validar(semanaBien());
    assert.equal(r.desajustes.length, 0);
    assert.equal(r.sinValidar.length, 0);
});

test('§168: sin festivo en la semana, menos de 42 h no carga', () => {
    const filas = semanaBien();
    filas[0] = turno(SEMANA[0], '08:00', '15:00');
    const r = validar(filas);
    assert.equal(r.desajustes.length, 1);
    assert.equal(r.desajustes[0].tipo, 'faltan');
    assert.match(r.desajustes[0].problemas[0], /Suma 41 h 30 min: le faltan 30 min para las 42 h/);
});

test('§168: con un festivo en la semana, menos de 42 h carga', () => {
    const filas = semanaBien();
    filas[0] = turno(SEMANA[0], '08:00', '15:00');
    assert.equal(validar(filas, { festivos: new Set(['2026-12-08']) }).desajustes.length, 0);
    // Aunque el festivo se trabaje, la semana puede quedar en menos de 42 h.
    filas[1] = turno(SEMANA[1], '08:00', '12:00', 0);
    assert.equal(validar(filas, { festivos: new Set(['2026-12-08']) }).desajustes.length, 0);
    // El tope de 42 h sigue igual con festivo.
    filas[1] = turno(SEMANA[1], '08:00', '18:00', 0);
    assert.match(validar(filas, { festivos: new Set(['2026-12-08']) }).desajustes[0].problemas[0], /se pasa/);
});

test('más de 42 h: desajuste con las filas de esa semana', () => {
    const filas = semanaBien();
    filas[1] = turno(SEMANA[1], '08:00', '17:00');
    const r = validar(filas);
    assert.equal(r.desajustes.length, 1);
    assert.match(r.desajustes[0].problemas[0], /se pasa 1 h 30 min/);
    assert.deepEqual(r.desajustes[0].filas, filas.map((f) => f.fila).sort((a, b) => a - b));
});

test('§160 caso 1: lunes a domingo sin descanso, 42 h de lunes a sábado y todo el domingo al 115 %', () => {
    // Lunes a sábado 7 h (42 h) + domingo 6 h.
    let r = validar([...SEMANA.slice(0, 6).map((f) => turno(f, '08:00', '15:30')), turno(SEMANA[6], '08:00', '14:00', 0)]);
    assert.equal(r.desajustes.length, 0);
    assert.equal(r.domingos[0].minutos_semana, MIN_42);
    assert.equal(r.domingos[0].sin_descanso, true);
    assert.deepEqual([r.domingos[0].minutos_dominical, r.domingos[0].minutos_extra_dominical], [0, 360]);
    // Lunes a sábado 6 h (36 h) + domingo 8 h: con festivo carga y todo el domingo va al 115 %.
    const corta = [...SEMANA.slice(0, 6).map((f) => turno(f, '08:00', '14:00', 0)), turno(SEMANA[6], '08:00', '16:00', 0)];
    r = validar(corta, { festivos: new Set(['2026-12-08']) });
    assert.equal(r.desajustes.length, 0);
    assert.deepEqual([r.domingos[0].minutos_dominical, r.domingos[0].minutos_extra_dominical], [0, 480]);
    // Sin festivo no carga (§168): el domingo no completa las 42 h.
    assert.match(validar(corta).desajustes[0].problemas[0], /De lunes a sábado suma 36 h: le faltan 6 h.*no completa/);
    // Lunes a sábado por encima de 42 h no carga, aunque el domingo vaya aparte.
    r = validar([...SEMANA.slice(0, 6).map((f) => turno(f, '08:00', '16:00')), turno(SEMANA[6], '08:00', '12:00', 0)]);
    assert.match(r.desajustes[0].problemas[0], /De lunes a sábado suma 45 h: se pasa 3 h/);
});

test('§160 caso 2: descansa el domingo, 42 h de lunes a sábado', () => {
    const r = validar(semanaBien());
    assert.equal(r.desajustes.length, 0);
    assert.equal(r.domingos.length, 0);
    const pasada = [...SEMANA.slice(0, 6).map((f) => turno(f, '08:00', '16:00')), descanso(SEMANA[6])];
    assert.match(validar(pasada).desajustes[0].problemas[0], /se pasa 3 h/);
});

test('§160 caso 3: descansa entre semana y trabaja el domingo, el domingo cuenta en las 42 h y va al 90 %', () => {
    // Martes descanso, los otros seis días 7 h = 42 h.
    let r = validar(SEMANA.map((f, i) => (i === 1 ? descanso(f) : turno(f, '08:00', '15:30'))));
    assert.equal(r.desajustes.length, 0);
    assert.equal(r.domingos[0].minutos_semana, MIN_42);
    assert.deepEqual([r.domingos[0].minutos_dominical, r.domingos[0].minutos_extra_dominical], [420, 0]);
    // Con el domingo se pasa de 42 h: no carga.
    r = validar(SEMANA.map((f, i) => (i === 1 ? descanso(f) : turno(f, '08:00', '16:30'))));
    assert.match(r.desajustes[0].problemas[0], /el domingo trabajado cuenta dentro de las 42 h/);
});

test('§160: clasificación del domingo', () => {
    assert.deepEqual(clasificarDomingo({ minutosDomingo: 420, sinDescanso: false }), { minutos_dominical: 420, minutos_extra_dominical: 0 });
    assert.deepEqual(clasificarDomingo({ minutosDomingo: 420, sinDescanso: true }), { minutos_dominical: 0, minutos_extra_dominical: 420 });
});

test('§160: reporte con lo programado de la semana y lo trabajado el domingo', () => {
    const h = (fecha, entrada, salida, extra = {}) => ({ users_company_id: 1, fecha: new Date(`${fecha}T00:00:00Z`), es_descanso: 0, hora_entrada: entrada, hora_salida: salida, minutos_almuerzo: 0, notas: null, ...extra });
    // Sin descanso: lo trabajado el domingo, hasta lo programado, todo al 115 %.
    const horarios = [...SEMANA.slice(0, 6).map((f) => h(f, '08:00:00', '15:00:00')), h(SEMANA[6], '08:00:00', '14:00:00')];
    let r = domingosDelReporte({ domingos: [{ users_company_id: 1, fecha: SEMANA[6], minutos_trabajados: 400 }], horarios });
    assert.deepEqual(r.get(1), { dominicales_festivas: 0, extras_dominicales_festivas: 360 });
    r = domingosDelReporte({ domingos: [{ users_company_id: 1, fecha: SEMANA[6], minutos_trabajados: 240 }], horarios });
    assert.deepEqual(r.get(1), { dominicales_festivas: 0, extras_dominicales_festivas: 240 });
    // Con descanso el martes: todo al 90 %.
    const conDescanso = horarios.map((x, i) => (i === 1 ? { ...x, es_descanso: 1 } : x));
    r = domingosDelReporte({ domingos: [{ users_company_id: 1, fecha: SEMANA[6], minutos_trabajados: 500 }], horarios: conDescanso });
    assert.deepEqual(r.get(1), { dominicales_festivas: 360, extras_dominicales_festivas: 0 });
});

test('semana incompleta se completa con lo ya cargado', () => {
    const filas = semanaBien().slice(2); // el Excel empieza el miércoles
    const existentes = new Map(SEMANA.slice(0, 2).map((f) => [`1|${f}`, { es_descanso: 0, hora_entrada: '08:00:00', hora_salida: '15:30:00', minutos_almuerzo: 30, notas: null }]));
    assert.equal(validar(filas, { existentes }).desajustes.length, 0);
    // Lo ya cargado también cuenta para las horas: si el lunes cargado era largo, se pasa.
    existentes.set(`1|${SEMANA[0]}`, { es_descanso: 0, hora_entrada: '08:00:00', hora_salida: '18:00:00', minutos_almuerzo: 0, notas: null });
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
    segunda[0] = { ...segunda[0], horaSalida: '18:00:00' };
    const r = validar([...semanaBien(), ...segunda]);
    assert.equal(r.desajustes.length, 1);
    assert.equal(r.desajustes[0].semana_desde, '2026-12-14');
});

// --- Semana con festivo (§90.3, §160): el 8 de diciembre de 2026 es festivo ---
test('semana con festivo: no se pasa de 42 h y el festivo sin trabajar cuenta como descanso', () => {
    const festivos = new Set(['2026-12-08']);
    // El festivo sin trabajar es el descanso de la semana: el domingo va al 90 %.
    const festivoEsDescanso = SEMANA.map((f, i) => (i === 1 ? descanso(f) : turno(f, '08:00', '14:00', 0)));
    const r = validar(festivoEsDescanso, { festivos });
    assert.equal(r.desajustes.length, 0);
    assert.equal(r.domingos[0].minutos_dominical, 360);
    // Pasarse de 42 h sigue siendo desajuste: 6 días de 7,5 h = 45 h, el festivo incluido (§160.1).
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
        horarios
    });
    assert.equal(trabajado.minutos_programados, 480);
    assert.equal(trabajado.minutos_pagados, 480);
    // Sin descanso (§160): todo el domingo al 115 % y la semana se cuenta de lunes a sábado.
    assert.equal(trabajado.minutos_extra_dominical, 480);
    assert.equal(trabajado.minutos_dominical, 0);
    assert.equal(trabajado.minutos_semana, 2160);
    assert.equal(trabajado.extra, 'x');
    assert.equal(ausente.minutos_pagados, 0);
    assert.equal(ausente.minutos_dominical + ausente.minutos_extra_dominical, 0);
});

// Festivos dentro de las 42 h, sin ser obligatorios (asistencia.md §160.1). Navidad 2026 es viernes.
test('§160.1: las horas del festivo trabajado cuentan dentro de las 42 h, y no trabajarlo es descanso', () => {
    const NAVIDAD = ['2026-12-21', '2026-12-22', '2026-12-23', '2026-12-24', '2026-12-25', '2026-12-26', '2026-12-27'];
    const festivos = new Set(['2026-12-25']);
    // Lun-jue 7,5 h, festivo 8 h, sábado descanso, domingo 8 h: 46 h con el festivo, se pasa (caso Bryan Galeano, §129).
    const semana = [...NAVIDAD.slice(0, 4).map((f) => turno(f, '13:00', '21:30', 60)), turno(NAVIDAD[4], '08:00', '17:00', 60),
        descanso(NAVIDAD[5]), turno(NAVIDAD[6], '08:00', '17:00', 60)];
    const r = validar(semana, { festivos });
    assert.match(r.desajustes[0].problemas[0], /Suma 46 h, con las 8 h del festivo: se pasa 4 h/);
    // Lun-sáb 7 h con el festivo trabajado y domingo descanso: 42 h, carga.
    const conFestivo = [...NAVIDAD.slice(0, 6).map((f) => turno(f, '08:00', '15:30')), descanso(NAVIDAD[6])];
    assert.equal(validar(conFestivo, { festivos }).desajustes.length, 0);
    // No trabajar el festivo no es obligatorio cubrirlo: 35 h con el festivo en descanso carga, y el domingo va al 90 %.
    const sinFestivo = NAVIDAD.map((f, i) => (i === 4 ? descanso(f) : turno(f, '08:00', '15:30')));
    const r2 = validar(sinFestivo, { festivos });
    assert.equal(r2.desajustes.length, 0);
    assert.deepEqual([r2.domingos[0].minutos_dominical, r2.domingos[0].minutos_extra_dominical], [420, 0]);
});

// Festivo trabajado en el reporte de horas extra (asistencia.md §130).
const { festivoTrabajado } = require('../../domain/asistencia/semanaMalla');
test('§130: el festivo trabajado se paga hasta lo programado, todo al 90 %', () => {
    assert.deepEqual(festivoTrabajado({ minutosProgramados: 480, minutosTrabajados: 500 }),
        { minutos_programados: 480, minutos_pagados: 480, minutos_dominical: 480, minutos_extra_dominical: 0, minutos_semana: null });
    assert.equal(festivoTrabajado({ minutosProgramados: 480, minutosTrabajados: 300 }).minutos_dominical, 300);
    assert.equal(festivoTrabajado({ minutosProgramados: 480, minutosTrabajados: 0 }).minutos_pagados, 0);
});
