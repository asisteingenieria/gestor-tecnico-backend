const test = require('node:test');
const assert = require('node:assert/strict');
const { esCargoConsultaRrhh, esRutaDeConsultaRrhh } = require('../../utils/consultaRrhh');

test('el Director de Gestión Humana tiene la consulta de RRHH, con o sin tildes', () => {
    assert.equal(esCargoConsultaRrhh('DIRECTOR DE GESTION HUMANA'), true);
    assert.equal(esCargoConsultaRrhh('Director de Gestión Humana'), true);
    assert.equal(esCargoConsultaRrhh(' director  de gestion  humana '), true);
});

test('otros cargos de Gestión Humana o de director no la tienen', () => {
    assert.equal(esCargoConsultaRrhh('ANALISTA DE GESTIÓN HUMANA'), false);
    assert.equal(esCargoConsultaRrhh('AUXILIAR DE GESTION HUMANA'), false);
    assert.equal(esCargoConsultaRrhh('DIRECTOR DE OPERACIONES'), false);
    assert.equal(esCargoConsultaRrhh(null), false);
    assert.equal(esCargoConsultaRrhh(''), false);
});

test('solo lecturas del módulo de empleados y de los documentos de contratación', () => {
    assert.equal(esRutaDeConsultaRrhh('GET', '/api/users-company'), true);
    assert.equal(esRutaDeConsultaRrhh('GET', '/api/users-company/novedades'), true);
    assert.equal(esRutaDeConsultaRrhh('GET', '/api/users-company/pasivo-vacacional'), true);
    assert.equal(esRutaDeConsultaRrhh('get', '/api/users-company/15'), true);
    assert.equal(esRutaDeConsultaRrhh('GET', '/api/contratacion-hydra/empleados/15/documentos'), true);
});

test('nunca escrituras ni otros módulos', () => {
    assert.equal(esRutaDeConsultaRrhh('POST', '/api/users-company/novedades'), false);
    assert.equal(esRutaDeConsultaRrhh('PUT', '/api/users-company/15'), false);
    assert.equal(esRutaDeConsultaRrhh('DELETE', '/api/users-company/15'), false);
    assert.equal(esRutaDeConsultaRrhh('GET', '/api/users-companyx'), false);
    assert.equal(esRutaDeConsultaRrhh('GET', '/api/contratacion-hydra/lotes'), false);
    assert.equal(esRutaDeConsultaRrhh('GET', '/api/users'), false);
    assert.equal(esRutaDeConsultaRrhh('GET', '/api/red-maestra'), false);
});
