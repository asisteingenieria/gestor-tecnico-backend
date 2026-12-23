const { test } = require('node:test');
const assert = require('node:assert/strict');

const v = require('../../domain/asistencia/vistaHorasExtra');

// Vista de horas extra (asistencia.md §170). Datos inventados.
const TARIFAS = [{ vigente_desde: '2026-07-15', horas_mes: 210, pct_recargo_nocturno: 35, pct_extra_diurna: 25, pct_extra_nocturna: 75, pct_dominical: 90, festivo_paga_hora: 1, domingo_paga_hora: 0 },
    { vigente_desde: '2027-07-01', horas_mes: 210, pct_recargo_nocturno: 35, pct_extra_diurna: 25, pct_extra_nocturna: 75, pct_dominical: 100, festivo_paga_hora: 1, domingo_paga_hora: 0 }];

const fichas = new Map([
    [1, { users_company_id: 1, nombre: 'ANA PRUEBA', documento: '900', idcampania: 10, campania: 'T&T', idcentro_costo: 100, centro_costo: 'INBOUND', idcargo: 5, cargo: 'AGENTE', jefe_inmediato_id: 50, jefe_inmediato: 'COORD UNO', jefe_area_id: 60, director_area_id: 70 }],
    [2, { users_company_id: 2, nombre: 'BETO PRUEBA', documento: '901', idcampania: 10, campania: 'T&T', idcentro_costo: 101, centro_costo: 'OUTBOUND', idcargo: 5, cargo: 'AGENTE', jefe_inmediato_id: 51, jefe_inmediato: 'COORD DOS', jefe_area_id: 60, director_area_id: 70 }],
    [3, { users_company_id: 3, nombre: 'CAMI PRUEBA', documento: '902', idcampania: 20, campania: 'HOGAR', idcentro_costo: 200, centro_costo: 'HOGAR', idcargo: 6, cargo: 'BACKOFFICE', jefe_inmediato_id: 52, jefe_inmediato: 'COORD TRES', jefe_area_id: 61, director_area_id: 70 }]
]);

const he = (o) => ({ tipo: 'solicitada', salario: 2100000, tramos: [], pagados: [], minutos_aprobados: 0, ...o });
const ITEMS = [
    he({ users_company_id: 1, fecha: '2026-12-04', estado: 'cumplida', minutos_aprobados: 180,
        tramos: [{ clase: 'extras_diurnas', minutos: 120 }, { clase: 'extras_nocturnas', minutos: 60 }],
        pagados: [{ clase: 'extras_diurnas', minutos: 120 }, { clase: 'extras_nocturnas', minutos: 60 }] }),
    he({ users_company_id: 1, fecha: '2026-12-05', estado: 'parcial', minutos_aprobados: 120,
        tramos: [{ clase: 'extras_diurnas', minutos: 120 }], pagados: [{ clase: 'extras_diurnas', minutos: 90 }] }),
    he({ users_company_id: 1, fecha: '2026-12-21', estado: 'no_cumplida', minutos_aprobados: 120, tramos: [{ clase: 'extras_diurnas', minutos: 120 }] }),
    he({ users_company_id: 2, fecha: '2026-12-27', estado: 'por_cumplir', minutos_aprobados: 120, tramos: [{ clase: 'extras_nocturnas', minutos: 120 }] }),
    he({ users_company_id: 2, fecha: '2026-12-22', estado: 'pendiente', minutos_solicitados: 60, tramos: [{ clase: 'extras_diurnas', minutos: 60 }] }),
    { tipo: 'malla', users_company_id: 3, salario: 2100000, fecha: '2026-12-13', estado: 'domingo_cumplido', minutos_programados: 420,
        tramos: [{ clase: 'dominicales_festivas', minutos: 420 }], pagados: [{ clase: 'dominicales_festivas', minutos: 420 }] },
    { tipo: 'malla', users_company_id: 3, salario: 2100000, fecha: '2026-12-08', estado: 'domingo_cumplido', minutos_programados: 480,
        tramos: [{ clase: 'dominicales_festivas', minutos: 480 }], pagados: [{ clase: 'dominicales_festivas', minutos: 480 }] }
];

test('§170 estado de la vista: parcial aparte de cumplida', () => {
    assert.equal(v.estadoDeHoraExtra('pendiente'), 'pendiente');
    assert.equal(v.estadoDeHoraExtra('aprobada', 'programada'), 'por_cumplir');
    assert.equal(v.estadoDeHoraExtra('aprobada', 'cumplio'), 'cumplida');
    assert.equal(v.estadoDeHoraExtra('aprobada', 'sin_franja'), 'cumplida');
    assert.equal(v.estadoDeHoraExtra('aprobada', 'parcial'), 'parcial');
    assert.equal(v.estadoDeHoraExtra('aprobada', 'no_cumplio'), 'no_cumplida');
    assert.equal(v.estadoDeDomingo('parcial'), 'domingo_cumplido');
    assert.equal(v.estadoDeDomingo('abierta'), 'domingo_no_cumplido');
});

test('§170 filtros: campaña, centro, jefe en cualquier línea, tipo, clase, rango y búsqueda', () => {
    const pasan = (f, o) => ITEMS.filter((i) => v.pasaFiltros(i, fichas.get(i.users_company_id), f, o)).length;
    assert.equal(pasan({}), 7);
    assert.equal(pasan({ campanias: [10] }), 5);
    assert.equal(pasan({ centros: [101] }), 2);
    assert.equal(pasan({ jefe: 60 }), 5);      // jefe de área
    assert.equal(pasan({ jefe: 52 }), 2);      // coordinador
    assert.equal(pasan({ tipo: 'malla' }), 2);
    assert.equal(pasan({ tipo: 'solicitadas' }), 5);
    assert.equal(pasan({ clases: ['extras_nocturnas'] }), 2);
    assert.equal(pasan({ desde: '2026-12-10', hasta: '2026-12-22' }), 3);
    assert.equal(pasan({ q: 'beto' }), 2);
    assert.equal(pasan({ q: '902' }), 2);
    assert.equal(pasan({ estados: ['pendiente'] }), 1);
    assert.equal(pasan({ estados: ['pendiente'] }, { sinEstado: true }), 7);
});

test('§170 fila por persona: solo se paga lo cumplido, % sobre lo aprobado ya ocurrido', () => {
    const filas = v.filasPorPersona(ITEMS, fichas, { conDinero: true, tarifas: TARIFAS });
    const ana = filas.find((f) => f.users_company_id === 1);
    assert.equal(ana.extras_diurnas, 3.5);   // 2 h + 1,5 h del parcial
    assert.equal(ana.extras_nocturnas, 1);
    assert.equal(ana.total_horas, 4.5);
    assert.equal(ana.minutos_aprobados, 420); // 180 + 120 + 120 (la no cumplida también cuenta)
    assert.equal(ana.minutos_cumplidos, 270);
    assert.equal(ana.cumplimiento_pct, 64.3);
    assert.equal(ana.valor_hora, 10000);
    assert.equal(ana.total_dinero, 3.5 * 10000 * 1.25 + 1 * 10000 * 1.75);
    const beto = filas.find((f) => f.users_company_id === 2);
    assert.equal(beto.total_horas, 0);
    assert.equal(beto.por_cumplir, 1);
    assert.equal(beto.por_cumplir_horas, 2);
    assert.equal(beto.pendientes, 1);
    // Domingo 13 al 90 % (solo recargo) y festivo martes 8 al 190 % (§169).
    const cami = filas.find((f) => f.users_company_id === 3);
    assert.equal(cami.dominicales_festivas_dinero, 7 * 10000 * 0.9 + 8 * 10000 * 1.9);
    assert.equal(cami.cumplimiento_pct, 100);
});

test('§170 sin dinero: ni salario ni pesos en la fila', () => {
    const [fila] = v.filasPorPersona(ITEMS.filter((i) => i.users_company_id === 1), fichas, { tarifas: TARIFAS });
    assert.equal('salario' in fila, false);
    assert.equal('total_dinero' in fila, false);
    assert.equal('valor_hora' in fila, false);
});

test('§170 filtro de clase: cuenta solo esa clase y reparte la base en proporción', () => {
    const [ana] = v.filasPorPersona(ITEMS.filter((i) => i.users_company_id === 1), fichas, { tarifas: TARIFAS, clases: ['extras_nocturnas'] });
    assert.equal(ana.total_horas, 1);
    assert.equal(ana.extras_diurnas, 0);
    assert.equal(ana.minutos_aprobados, 60); // 1/3 de los 180 de la del 4-dic; las otras no tienen tramos nocturnos
});

test('§170 filtros de costo y sin salario', () => {
    assert.equal(v.pasaFiltrosDeCosto({ total_dinero: 50000, sin_salario: false }, { costoMin: 10000, costoMax: 60000 }), true);
    assert.equal(v.pasaFiltrosDeCosto({ total_dinero: 50000, sin_salario: false }, { costoMax: 40000 }), false);
    assert.equal(v.pasaFiltrosDeCosto({ total_dinero: 0, sin_salario: true }, { sinSalario: true }), true);
    assert.equal(v.pasaFiltrosDeCosto({ total_dinero: 10, sin_salario: false }, { sinSalario: true }), false);
});

test('§170 por estado: cantidad y horas, también las de domingos de malla', () => {
    const r = v.porEstado(ITEMS);
    assert.deepEqual(r.cumplida, { cantidad: 1, horas: 3 });
    assert.deepEqual(r.parcial, { cantidad: 1, horas: 1.5 });
    assert.deepEqual(r.no_cumplida, { cantidad: 1, horas: 2 });
    assert.deepEqual(r.pendiente, { cantidad: 1, horas: 1 });
    assert.deepEqual(r.domingo_cumplido, { cantidad: 2, horas: 15 });
    assert.deepEqual(r.cancelada, { cantidad: 0, horas: 0 });
});

test('§170 agrupar por campaña con sus centros, por jefe y por día', () => {
    const g = v.grupos(ITEMS, fichas, 'campania', { tarifas: TARIFAS });
    assert.deepEqual(g.map((x) => x.etiqueta), ['HOGAR', 'T&T']); // de más a menos horas
    const tyt = g[1];
    assert.equal(tyt.empleados, 2);
    assert.equal(tyt.centros, 2);
    assert.deepEqual(tyt.subgrupos.map((s) => s.etiqueta).sort(), ['INBOUND', 'OUTBOUND']);
    assert.equal(tyt.subgrupos.find((s) => s.etiqueta === 'INBOUND').coordinador, 'COORD UNO');
    const porJefe = v.grupos(ITEMS, fichas, 'jefe', { tarifas: TARIFAS });
    assert.equal(porJefe.length, 3);
    assert.equal(porJefe.find((x) => x.etiqueta === 'COORD TRES').centro_costo, 'HOGAR');
    const dias = v.grupos(ITEMS, fichas, 'dia', { tarifas: TARIFAS });
    assert.equal(dias[0].clave, '2026-12-04');
    assert.equal(v.itemsDelGrupo(ITEMS, fichas, 'campania', '10', '101').length, 2);
});

test('§170 horas por día: domingo, festivo, hoy y futuro', () => {
    const dias = v.porDia(ITEMS, { desde: '2026-12-01', hasta: '2026-12-31', hoy: '2026-12-22', festivos: new Set(['2026-12-08', '2026-12-25']) });
    assert.equal(dias.length, 31);
    const d = (f) => dias.find((x) => x.fecha === f);
    assert.equal(d('2026-12-04').total, 3);
    assert.equal(d('2026-12-13').domingo, true);
    assert.equal(d('2026-12-08').festivo, true);
    assert.equal(d('2026-12-22').hoy, true);
    assert.equal(d('2026-12-27').futuro, true);
    assert.equal(d('2026-12-27').total, 0); // por cumplir no suma
});

test('§170 paginación y tarifa vigente para el tooltip', () => {
    const p = v.paginar([1, 2, 3, 4, 5, 6, 7], 2, 3);
    assert.deepEqual(p, { items: [4, 5, 6], total: 7, page: 2, por_pagina: 3, paginas: 3 });
    assert.equal(v.paginar([], 5, 3).page, 1);
    const t = v.infoTarifa(TARIFAS, '2026-12-22');
    assert.equal(t.vigente_hasta, '2027-06-30');
    assert.equal(t.pct.dominicales_festivas, 190);
    assert.equal(t.pct.dominicales_domingo, 90);
    assert.equal(t.pct.extras_dominicales_festivas, 215);
    assert.equal(v.infoTarifa(TARIFAS, '2027-08-01').pct.dominicales_festivas, 200);
});

test('§170 opciones de los filtros con los roles de cada jefe', () => {
    const o = v.opcionesDeFiltro(fichas.values());
    assert.equal(o.campanias.length, 2);
    assert.equal(o.centros.find((c) => c.id === 101).idcampania, 10);
    assert.deepEqual(o.jefes.find((j) => j.id === 70).roles, ['director']);
    assert.equal(o.jefes.length, 6);
});

test('§170.1 infoTarifa trae el recargo sobre la hora ordinaria por clase', () => {
    const r = v.infoTarifa([{ vigente_desde: '2026-07-15', horas_mes: 210, pct_recargo_nocturno: 35, pct_extra_diurna: 25, pct_extra_nocturna: 75,
        pct_dominical: 90, festivo_paga_hora: 1, domingo_paga_hora: 0 }], '2026-12-01');
    assert.deepEqual(r.recargo, { recargo_nocturno: 35, extras_diurnas: 25, extras_nocturnas: 75, dominicales_festivas: 90, dominicales_domingo: 90, extras_dominicales_festivas: 115, extras_nocturnas_dominicales_festivas: 165 });
});
