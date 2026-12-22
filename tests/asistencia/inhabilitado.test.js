const test = require('node:test');
const assert = require('node:assert/strict');
const { errorAlInhabilitar, destinatariosAviso, mensajeAviso } = require('../../domain/asistencia/inhabilitado');

// Empleado inhabilitado, próximo a retirarse (migración 127, recursoshumanos §80).
test('§80: solo se inhabilita un contrato vigente', () => {
    assert.equal(errorAlInhabilitar('activo'), null);
    assert.equal(errorAlInhabilitar('periodo_prueba'), null);
    assert.match(errorAlInhabilitar('inhabilitado'), /ya está inhabilitado/);
    assert.match(errorAlInhabilitar('retirado'), /ya está retirado/);
    assert.match(errorAlInhabilitar('inactivo'), /ya está retirado/);
    assert.match(errorAlInhabilitar(null), /no tiene contrato/);
});

test('§80: el aviso va al coordinador, al jefe de área y al director, sin repetir', () => {
    assert.deepEqual(destinatariosAviso({ empleadoId: 12, jefe_inmediato_id: 5, jefe_area_id: 7, director_area_id: 9 }), [5, 7, 9]);
    assert.deepEqual(destinatariosAviso({ empleadoId: 12, jefe_inmediato_id: 7, jefe_area_id: 7, director_area_id: null }), [7]);
    // Nunca al propio empleado.
    assert.deepEqual(destinatariosAviso({ empleadoId: 7, jefe_inmediato_id: 7, jefe_area_id: 3, director_area_id: undefined }), [3]);
});

test('§80: el aviso dice nombre y documento', () => {
    assert.equal(mensajeAviso({ nombre: 'Ana Pérez', cedula: '100' }), 'Tienes un empleado pendiente por paz y salvo: Ana Pérez · documento 100');
    assert.ok(mensajeAviso({ nombre: 'x'.repeat(300), cedula: '1' }).length <= 255);
});

// Retirado: solo consulta; inhabilitado: solo su retiro y sus documentos (recursoshumanos §81).
test('§81: qué se puede escribir según el estado del empleado', () => {
    const { errorDeEdicion } = require('../../domain/asistencia/inhabilitado');
    assert.equal(errorDeEdicion('activo'), null);
    assert.equal(errorDeEdicion(null), null);
    assert.match(errorDeEdicion('retirado'), /retirado: su información solo se puede consultar/);
    assert.match(errorDeEdicion('inactivo'), /retirado/);
    assert.match(errorDeEdicion('retirado', { documentos: true }), /retirado/);
    assert.match(errorDeEdicion('inhabilitado'), /solo se puede registrar su retiro/);
    assert.equal(errorDeEdicion('inhabilitado', { documentos: true }), null);
});

// Quitar el inhabilitado por error (recursoshumanos §82).
test('§82: solo se quita a un inhabilitado y vuelve al estado que tenía', () => {
    const { errorAlQuitar, estadoAlQuitar, mensajeCancelado } = require('../../domain/asistencia/inhabilitado');
    assert.equal(errorAlQuitar('inhabilitado'), null);
    assert.match(errorAlQuitar('activo'), /no está inhabilitado/);
    assert.match(errorAlQuitar(null), /no tiene contrato/);
    assert.equal(estadoAlQuitar('periodo_prueba'), 'periodo_prueba');
    assert.equal(estadoAlQuitar('suspendido'), 'suspendido');
    assert.equal(estadoAlQuitar(null), 'activo');
    assert.equal(estadoAlQuitar('retirado'), 'activo');
    assert.equal(estadoAlQuitar('inhabilitado'), 'activo');
    assert.equal(mensajeCancelado({ nombre: 'Ana Pérez', cedula: '100' }), 'Se canceló el paz y salvo de Ana Pérez · documento 100: sigue activo');
});
