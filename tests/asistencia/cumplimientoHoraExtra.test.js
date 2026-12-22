const { test } = require('node:test');
const assert = require('node:assert/strict');

const {
    franjaDe, evaluarCumplimiento, ajustarTramos, tramosDelReporte, resumenDe
} = require('../../domain/asistencia/cumplimientoHoraExtra');
const { combinarFechaHora } = require('../../utils/fechaBogota');

// Turno 08:00–17:00 y hora extra aprobada 17:00–19:00 (120 min) el 4-dic-2026 (asistencia.md §113).
const FECHA = '2026-12-04';
const h = (hora, fecha = FECHA) => combinarFechaHora(fecha, hora);
const HE = { fecha: FECHA, hora_inicio: '17:00:00', hora_fin: '19:00:00', minutos_aprobados: 120 };
const jornada = (ultimo, extra = {}) => ({ estado: 'finalizada', entrada: h('07:55:00'), ultimo_registro: h(ultimo), ...extra });
const DESPUES = h('23:00:00');

test('la franja que termina antes de empezar cruza la medianoche; sin horas no hay franja', () => {
    const f = franjaDe({ fecha: FECHA, hora_inicio: '22:00:00', hora_fin: '02:00:00' });
    assert.deepEqual([f.inicio, f.fin], [h('22:00:00'), h('02:00:00', '2026-12-05')]);
    assert.equal(franjaDe({ fecha: FECHA, hora_inicio: null, hora_fin: null }), null);
});

test('se quedó toda la franja: cumplió con lo aprobado', () => {
    const r = evaluarCumplimiento(HE, jornada('19:02:10'), DESPUES);
    assert.equal(r.estado, 'cumplio');
    assert.equal(r.minutos_cumplidos, 120);
    assert.equal(r.ultimo_registro, '19:02:10');
});

test('se fue antes: parcial hasta su último registro, con la parte cumplida', () => {
    const r = evaluarCumplimiento(HE, jornada('18:10:40'), DESPUES);
    assert.equal(r.estado, 'parcial');
    assert.equal(r.minutos_cumplidos, 70);
    assert.equal(r.ultimo_registro, '18:10:40');
    assert.deepEqual([r.cumplido_desde, r.cumplido_hasta], [h('17:00:00'), h('18:10:40')]);
});

test('se fue con el turno normal: no cumplió, y se ve a qué hora fue su último registro', () => {
    const r = evaluarCumplimiento(HE, jornada('17:00:00'), DESPUES);
    assert.equal(r.estado, 'no_cumplio');
    assert.equal(r.minutos_cumplidos, 0);
    assert.equal(r.ultimo_registro, '17:00:00');
});

test('sin jornada o ausente: no cumplió', () => {
    assert.equal(evaluarCumplimiento(HE, null, DESPUES).estado, 'no_cumplio');
    assert.equal(evaluarCumplimiento(HE, { estado: 'ausente', entrada: null, ultimo_registro: null }, DESPUES).estado, 'no_cumplio');
});

test('antes de que termine la franja, o con la jornada abierta, sigue programada', () => {
    assert.equal(evaluarCumplimiento(HE, jornada('18:30:00', { estado: 'en_curso' }), h('18:30:00')).estado, 'programada');
    assert.equal(evaluarCumplimiento(HE, null, h('10:00:00')).estado, 'programada');
    assert.equal(evaluarCumplimiento(HE, jornada('19:30:00', { estado: 'en_curso' }), DESPUES).estado, 'programada');
});

test('hora extra antes de la entrada: cuenta desde que llegó', () => {
    const antes = { fecha: FECHA, hora_inicio: '06:00:00', hora_fin: '08:00:00', minutos_aprobados: 120 };
    const r = evaluarCumplimiento(antes, jornada('17:01:00', { entrada: h('06:30:00') }), DESPUES);
    assert.equal(r.estado, 'parcial');
    assert.equal(r.minutos_cumplidos, 90);
});

test('nunca cuenta más de lo aprobado', () => {
    const r = evaluarCumplimiento({ ...HE, minutos_aprobados: 60 }, jornada('19:00:00'), DESPUES);
    assert.equal(r.estado, 'cumplio');
    assert.equal(r.minutos_cumplidos, 60);
});

test('las horas extra viejas sin franja cuentan lo aprobado', () => {
    const r = evaluarCumplimiento({ fecha: FECHA, hora_inicio: null, hora_fin: null, minutos_aprobados: 90 }, null, DESPUES);
    assert.equal(r.estado, 'sin_franja');
    assert.equal(r.minutos_cumplidos, 90);
});

test('ajustarTramos reparte en proporción hasta el total, por mayor residuo', () => {
    const tramos = [{ clase: 'extras_diurnas', minutos: 60 }, { clase: 'extras_nocturnas', minutos: 30 }];
    assert.deepEqual(ajustarTramos(tramos, 45), [{ clase: 'extras_diurnas', minutos: 30 }, { clase: 'extras_nocturnas', minutos: 15 }]);
    assert.deepEqual(ajustarTramos(tramos, 100), tramos);
    assert.deepEqual(ajustarTramos(tramos, 0), []);
    const r = ajustarTramos([{ clase: 'a', minutos: 1 }, { clase: 'b', minutos: 1 }, { clase: 'c', minutos: 1 }], 2);
    assert.equal(r.reduce((s, t) => s + t.minutos, 0), 2);
});

test('al reporte van los aprobados si cumplió, la parte si fue parcial y nada si no cumplió', () => {
    const aprobados = [{ clase: 'extras_diurnas', minutos: 120 }];
    const parte = [{ clase: 'extras_diurnas', minutos: 70 }];
    assert.deepEqual(tramosDelReporte({ estado: 'cumplio', minutos_cumplidos: 120 }, aprobados, []), aprobados);
    assert.deepEqual(tramosDelReporte({ estado: 'parcial', minutos_cumplidos: 70 }, aprobados, parte), parte);
    assert.deepEqual(tramosDelReporte({ estado: 'no_cumplio', minutos_cumplidos: 0 }, aprobados, []), []);
    assert.deepEqual(tramosDelReporte({ estado: 'programada', minutos_cumplidos: 0 }, aprobados, []), []);
});

test('resumen por persona: aprobadas, cumplidas, por cumplir y conteo', () => {
    const r = resumenDe([
        { estado: 'cumplio', minutos_aprobados: 120, minutos_cumplidos: 120 },
        { estado: 'parcial', minutos_aprobados: 120, minutos_cumplidos: 70 },
        { estado: 'programada', minutos_aprobados: 60, minutos_cumplidos: 0 }
    ]);
    assert.equal(r.aprobadas_horas, 5);
    assert.equal(r.cumplidas_horas, 3.17);
    assert.equal(r.programadas_horas, 1);
    assert.equal(r.conteo.cumplio, 1);
    assert.equal(r.conteo.parcial, 1);
    assert.equal(r.conteo.programada, 1);
});

test('categoría de cada hora extra para los filtros y la auditoría', () => {
    const { categoriaDe, esPagable } = require('../../domain/asistencia/cumplimientoHoraExtra');
    assert.equal(categoriaDe('pendiente'), 'pendiente');
    assert.equal(categoriaDe('rechazada'), 'rechazada');
    assert.equal(categoriaDe('cancelada'), 'cancelada');
    assert.equal(categoriaDe('aprobada', 'programada'), 'por_cumplir');
    assert.equal(categoriaDe('aprobada', 'cumplio'), 'cumplida');
    assert.equal(categoriaDe('aprobada', 'parcial'), 'cumplida');
    assert.equal(categoriaDe('aprobada', 'sin_franja'), 'cumplida');
    assert.equal(categoriaDe('aprobada', 'no_cumplio'), 'no_cumplida');
    assert.deepEqual(['cumplio', 'parcial', 'sin_franja', 'programada', 'no_cumplio'].map(esPagable), [true, true, true, false, false]);
});

test('auditoría de financiera: una fila por hora extra en cualquier estado y resumen por estado', () => {
    const { filasCumplimiento, resumenAuditoria } = require('../../domain/asistencia/reportesExcel');
    const base = { documento: '1', nombre: 'A', campania: 'T&T', centro_costo: 'X', fecha: '2026-12-03', hora_inicio: '17:00', hora_fin: '19:00', minutos_solicitados: 120 };
    const auditoria = [
        { ...base, categoria: 'cumplida', estado_cumplimiento: 'parcial', minutos_aprobados: 120, minutos_cumplidos: 70, ultimo_registro: '18:10:40' },
        { ...base, categoria: 'no_cumplida', estado_cumplimiento: 'no_cumplio', minutos_aprobados: 120, minutos_cumplidos: 0 },
        { ...base, categoria: 'rechazada', estado_cumplimiento: null, minutos_aprobados: 0, minutos_cumplidos: 0, comentario_director: 'No hay carga' }
    ];
    const filas = filasCumplimiento(auditoria);
    assert.deepEqual(filas.map((f) => [f.Estado, f.Detalle, f['Cumplidas (h)']]),
        [['Cumplida', 'Parcial', 1.17], ['No cumplida', 'No cumplió', 0], ['Rechazada', '', 0]]);
    assert.equal(filas[2]['Comentario del director'], 'No hay carga');
    assert.deepEqual(resumenAuditoria(auditoria).slice(2), [['Cumplida', 1, 1.17], ['No cumplida', 1, 2], ['Rechazada', 1, 2]]);
});

test('una jornada que quedó abierta en un día pasado no deja la hora extra programada para siempre', () => {
    const abierta = jornada('18:10:40', { estado: 'en_curso' });
    assert.equal(evaluarCumplimiento(HE, abierta, h('23:00:00')).estado, 'programada');
    const r = evaluarCumplimiento(HE, abierta, h('10:00:00', '2026-12-06'));
    assert.equal(r.estado, 'parcial');
    assert.equal(r.minutos_cumplidos, 70);
});

// Filtro por estado del reporte de financiera y Workforce (asistencia.md §124).
const { resumenPorCategoria, minutosDeCategoria, CATEGORIAS } = require('../../domain/asistencia/cumplimientoHoraExtra');

test('§124: cada categoría cuenta sus horas: cumplidas lo cumplido, pendientes lo solicitado, aprobadas lo aprobado', () => {
    assert.equal(minutosDeCategoria({ categoria: 'cumplida', minutos_solicitados: 120, minutos_aprobados: 120, minutos_cumplidos: 90 }), 90);
    assert.equal(minutosDeCategoria({ categoria: 'pendiente', minutos_solicitados: 60, minutos_aprobados: 0, minutos_cumplidos: 0 }), 60);
    assert.equal(minutosDeCategoria({ categoria: 'rechazada', minutos_solicitados: 30, minutos_aprobados: 0, minutos_cumplidos: 0 }), 30);
    assert.equal(minutosDeCategoria({ categoria: 'por_cumplir', minutos_solicitados: 120, minutos_aprobados: 90, minutos_cumplidos: 0 }), 90);
    assert.equal(minutosDeCategoria({ categoria: 'no_cumplida', minutos_solicitados: 120, minutos_aprobados: 120, minutos_cumplidos: 0 }), 120);
});

test('§124: el resumen por estado trae todas las categorías, también las vacías, con cantidad y horas', () => {
    const r = resumenPorCategoria([
        { categoria: 'pendiente', minutos_solicitados: 90 },
        { categoria: 'pendiente', minutos_solicitados: 30 },
        { categoria: 'cumplida', minutos_cumplidos: 45 },
        { categoria: 'no_cumplida', minutos_aprobados: 120 },
        { categoria: 'otra' }
    ]);
    assert.deepEqual(Object.keys(r), CATEGORIAS);
    assert.deepEqual(r.pendiente, { cantidad: 2, horas: 2 });
    assert.deepEqual(r.cumplida, { cantidad: 1, horas: 0.75 });
    assert.deepEqual(r.no_cumplida, { cantidad: 1, horas: 2 });
    assert.deepEqual(r.por_cumplir, { cantidad: 0, horas: 0 });
});

// Domingos de la malla: ¿vino? (asistencia.md §125). Domingo 6-dic-2026, turno 09:00–15:30 con 30 min de almuerzo (6 h).
const { evaluarDomingo } = require('../../domain/asistencia/cumplimientoHoraExtra');
const DOMINGO = { fecha: '2026-12-06', hora_entrada: '09:00:00', hora_salida: '15:30:00', minutos_programados: 360 };
const jornadaDomingo = (estado, minutos, entrada = '08:57', ultimo = '15:34') => ({
    estado, minutos_trabajados: minutos,
    entrada: entrada ? h(entrada, '2026-12-06') : null, ultimo_registro: ultimo ? h(ultimo, '2026-12-06') : null
});

test('§125: domingo cumplido trae llegada y último registro', () => {
    const r = evaluarDomingo({ ...DOMINGO, jornada: jornadaDomingo('finalizada', 365) }, h('08:00', '2026-12-07'));
    assert.equal(r.estado, 'cumplio');
    assert.equal(r.entrada, '08:57:00');
    assert.equal(r.ultimo_registro, '15:34:00');
    assert.equal(r.minutos_trabajados, 365);
});

test('§125: domingo parcial, no cumplido, programado y sin cerrar', () => {
    assert.equal(evaluarDomingo({ ...DOMINGO, jornada: jornadaDomingo('finalizada', 240) }, h('08:00', '2026-12-07')).estado, 'parcial');
    assert.equal(evaluarDomingo({ ...DOMINGO, jornada: null }, h('08:00', '2026-12-07')).estado, 'no_cumplio');
    assert.equal(evaluarDomingo({ ...DOMINGO, jornada: jornadaDomingo('ausente', 0, null, null) }, h('08:00', '2026-12-07')).estado, 'no_cumplio');
    // El turno no ha terminado: todavía no se sabe.
    assert.equal(evaluarDomingo({ ...DOMINGO, jornada: jornadaDomingo('en_curso', 200) }, h('12:00', '2026-12-06')).estado, 'programada');
    // Jornada abierta: espera 12 h después del turno; luego queda "sin cerrar" y no se paga.
    assert.equal(evaluarDomingo({ ...DOMINGO, jornada: jornadaDomingo('en_curso', 360) }, h('20:00', '2026-12-06')).estado, 'programada');
    assert.equal(evaluarDomingo({ ...DOMINGO, jornada: jornadaDomingo('en_curso', 360) }, h('12:00', '2026-12-07')).estado, 'abierta');
});

// Filtros de domingos (asistencia.md §126).
const { resumenDomingos, filtroDomingoDe } = require('../../domain/asistencia/cumplimientoHoraExtra');

test('§126: cumplidos cuentan lo pagado; no cumplidos (y sin cerrar), lo programado', () => {
    assert.equal(filtroDomingoDe('parcial'), 'domingo_cumplido');
    assert.equal(filtroDomingoDe('abierta'), 'domingo_no_cumplido');
    assert.equal(filtroDomingoDe('programada'), null);
    const r = resumenDomingos([
        { estado: 'cumplio', minutos_pagados: 360, minutos_programados: 360 },
        { estado: 'parcial', minutos_pagados: 240, minutos_programados: 360 },
        { estado: 'no_cumplio', minutos_pagados: 0, minutos_programados: 390 },
        { estado: 'abierta', minutos_pagados: 0, minutos_programados: 420 }
    ]);
    assert.deepEqual(r.domingo_cumplido, { cantidad: 2, horas: 10 });
    assert.deepEqual(r.domingo_no_cumplido, { cantidad: 2, horas: 13.5 });
});

// Novedad de RRHH el día de la hora extra o del domingo (asistencia.md §127).
const { novedadDelDia, conNovedad, categoriaDe: categoria127 } = require('../../domain/asistencia/cumplimientoHoraExtra');

test('§127: no cumplió con incapacidad ese día sigue "no cumplió" y lleva la novedad', () => {
    const novedades = [{ users_company_id: 5, tipo: 'Incapacidad', fecha_inicial: new Date('2026-12-03T00:00:00Z'), fecha_final: '2026-12-06' }];
    assert.equal(novedadDelDia(novedades, 5, '2026-12-05'), 'Incapacidad');
    assert.equal(novedadDelDia(novedades, 5, '2026-12-07'), null);
    assert.equal(novedadDelDia(novedades, 6, '2026-12-05'), null);
    const r = conNovedad({ estado: 'no_cumplio', minutos_cumplidos: 0 }, 'Incapacidad');
    assert.equal(r.estado, 'no_cumplio');
    assert.equal(r.novedad, 'Incapacidad');
    assert.equal(categoria127('aprobada', r.estado), 'no_cumplida');
    assert.equal(conNovedad({ estado: 'cumplio' }, 'Incapacidad').novedad, undefined);
    assert.equal(conNovedad({ estado: 'programada' }, 'Incapacidad').novedad, undefined);
    assert.equal(conNovedad({ estado: 'no_cumplio' }, null).novedad, undefined);
});

// §171: la hora a medias se paga entera desde 35 minutos; con menos, esa hora no se paga.
const { minutosPagables } = require('../../domain/asistencia/cumplimientoHoraExtra');
const UNA = { fecha: FECHA, hora_inicio: '17:00:00', hora_fin: '18:00:00', minutos_aprobados: 60 };

test('§171 minutos que se pagan: horas completas y la hora a medias desde 35 min', () => {
    assert.equal(minutosPagables(35, 60), 60);
    assert.equal(minutosPagables(34, 60), 0);
    assert.equal(minutosPagables(100, 120), 120);  // 1 h 40 min de 2 h
    assert.equal(minutosPagables(80, 120), 60);    // 1 h 20 min de 2 h
    assert.equal(minutosPagables(94, 120), 60);    // 1 h 34 min de 2 h
    assert.equal(minutosPagables(95, 120), 120);   // 1 h 35 min de 2 h
    assert.equal(minutosPagables(50, 30), 30);     // nunca más de lo aprobado
    assert.equal(minutosPagables(40, 60, 45), 0);  // con otro mínimo del parámetro
});

test('§171 1 h aprobada y se queda 35 min: cuenta como cumplida y se paga la hora', () => {
    const r = evaluarCumplimiento(UNA, jornada('17:35:00'), DESPUES);
    assert.equal(r.estado, 'cumplio');
    assert.equal(r.minutos_cumplidos, 35);
    assert.equal(r.minutos_pagados, 60);
});

test('§171 1 h aprobada y se queda 34 min: no cumplida, no se paga, pero se ve lo que estuvo y su último registro', () => {
    const r = evaluarCumplimiento(UNA, jornada('17:34:59', { ultimo_origen: 'molinete' }), DESPUES);
    assert.equal(r.estado, 'no_cumplio');
    assert.equal(r.minutos_cumplidos, 34);
    assert.equal(r.minutos_pagados, 0);
    assert.equal(r.ultimo_registro, '17:34:59');
    assert.equal(r.ultimo_origen, 'molinete');
    assert.deepEqual(tramosDelReporte(r, [{ clase: 'extras_diurnas', minutos: 60 }]), []);
});

test('§171 2 h aprobadas y se queda 1 h 20 min: parcial, se paga 1 h y la parte pagada llega hasta las 18:00', () => {
    const r = evaluarCumplimiento(HE, jornada('18:20:00', { ultimo_origen: 'asislock' }), DESPUES);
    assert.equal(r.estado, 'parcial');
    assert.equal(r.minutos_cumplidos, 80);
    assert.equal(r.minutos_pagados, 60);
    assert.deepEqual(r.pagado_hasta, h('18:00:00'));
    assert.equal(r.ultimo_origen, 'asislock');
    const parte = [{ clase: 'extras_diurnas', minutos: 60 }];
    assert.deepEqual(tramosDelReporte(r, [{ clase: 'extras_diurnas', minutos: 120 }], parte), parte);
});

test('§171 2 h aprobadas y se queda 1 h 40 min: se paga completa', () => {
    const r = evaluarCumplimiento(HE, jornada('18:40:00'), DESPUES);
    assert.equal(r.estado, 'cumplio');
    assert.equal(r.minutos_pagados, 120);
});
