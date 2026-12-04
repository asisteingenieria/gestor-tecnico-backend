const test = require('node:test');
const assert = require('node:assert/strict');
const { coberturaMalla } = require('../../domain/asistencia/coberturaMalla');

const FECHAS = ['2026-12-07', '2026-12-08', '2026-12-09'];
const persona = (id, extra) => ({ users_company_id: id, nombre_propio: `PERSONA ${id}`, numero_identificacion: `10${id}`, cargo: 'AGENTE', centro_costo: 'CBAT', fecha_ingreso: '2025-01-01', ...extra });

test('todos con horario: nadie en la alerta', () => {
    const r = coberturaMalla({
        equipo: [persona(1)], fechas: FECHAS,
        horarios: FECHAS.map((f) => ({ users_company_id: 1, fecha: f }))
    });
    assert.deepEqual(r.personas, []);
    assert.equal(r.total_personas, 1);
    assert.deepEqual([r.desde, r.hasta], ['2026-12-07', '2026-12-09']);
});

test('quien no está en la malla sale con todos sus días; quien le falta uno, con ese día', () => {
    const r = coberturaMalla({
        equipo: [persona(1), persona(2)], fechas: FECHAS,
        horarios: [{ users_company_id: 1, fecha: new Date('2026-12-07T00:00:00Z') }, { users_company_id: 1, fecha: '2026-12-08' }]
    });
    assert.deepEqual(r.personas.map((p) => [p.users_company_id, p.fechas]), [[2, FECHAS], [1, ['2026-12-09']]]);
    assert.equal(r.personas[0].cedula, '102');
});

test('días de novedad de RRHH y anteriores al ingreso no cuentan como faltantes', () => {
    const r = coberturaMalla({
        equipo: [persona(1), persona(2, { fecha_ingreso: '2026-12-09' })], fechas: FECHAS,
        horarios: [{ users_company_id: 2, fecha: '2026-12-09' }],
        novedadesRrhh: [{ users_company_id: 1, tipo: 'Vacaciones', fecha_inicial: '2026-12-01', fecha_final: '2026-12-08' }]
    });
    assert.deepEqual(r.personas.map((p) => [p.users_company_id, p.fechas]), [[1, ['2026-12-09']]]);
});

test('sin fechas de hoy en adelante no hay nada que revisar', () => {
    assert.deepEqual(coberturaMalla({ equipo: [persona(1)], fechas: [] }).personas, []);
});
