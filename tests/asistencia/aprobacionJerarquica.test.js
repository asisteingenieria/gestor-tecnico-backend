const { test } = require('node:test');
const assert = require('node:assert/strict');

const { ReglaAsistenciaError } = require('../../errors/AppError');
const { assertAprobador, mensajesHoraExtra } = require('../../domain/asistencia/aprobacionJerarquica');

test('assertAprobador acepta un director distinto del jefe que solicita', () => {
    assert.doesNotThrow(() => assertAprobador(25, 21));
});

test('assertAprobador rechaza cuando el jefe no tiene quien lo apruebe', () => {
    assert.throws(() => assertAprobador(25, null), ReglaAsistenciaError);
    assert.throws(() => assertAprobador(25, undefined), ReglaAsistenciaError);
});

test('assertAprobador rechaza cuando la ficha se gestiona a sí misma', () => {
    assert.throws(() => assertAprobador(190, 190), /jefe que apruebe/);
});

test('mensaje de solicitud nombra a la persona o cuenta cuántas son', () => {
    assert.equal(
        mensajesHoraExtra.solicitada('KEVIN BUITRAGO', ['ANA PÉREZ'], '2026-10-30', '18:00:00', '20:00:00'),
        'Kevin Buitrago solicita horas extra para Ana Pérez el 30/10 de 18:00 a 20:00'
    );
    assert.equal(
        mensajesHoraExtra.solicitada('KEVIN BUITRAGO', ['ANA', 'LUIS', 'EVA'], '2026-10-30', '18:00', '20:00'),
        'Kevin Buitrago solicita horas extra para 3 personas el 30/10 de 18:00 a 20:00'
    );
});

test('mensajes de respuesta: aprobada, rechazada con y sin motivo, y aviso al empleado', () => {
    assert.equal(mensajesHoraExtra.aprobada('ANA PÉREZ', '2026-10-30', 'NELSON ACERO'), 'Las horas extra de Ana Pérez del 30/10 fueron aprobadas por Nelson Acero');
    assert.equal(
        mensajesHoraExtra.rechazada('ANA PÉREZ', '2026-10-30', 'NELSON ACERO', 'Sin presupuesto'),
        'Las horas extra de Ana Pérez del 30/10 fueron rechazadas por Nelson Acero. Motivo: Sin presupuesto'
    );
    assert.equal(mensajesHoraExtra.rechazada('ANA PÉREZ', '2026-10-30', 'NELSON ACERO', null), 'Las horas extra de Ana Pérez del 30/10 fueron rechazadas por Nelson Acero');
    assert.equal(mensajesHoraExtra.paraEmpleado('2026-10-30', '18:00:00', '20:00:00'), 'Tienes horas extra aprobadas el 30/10 de 18:00 a 20:00');
});

test('los mensajes no pasan de 255 caracteres', () => {
    const largo = mensajesHoraExtra.rechazada('ANA', '2026-10-30', 'NELSON', 'x'.repeat(400));
    assert.equal(largo.length, 255);
    assert.ok(largo.endsWith('…'));
});

// §94: las horas extra que pide un director nacen aprobadas.
const { esCargoDirector, aprobadorHoraExtra } = require('../../domain/asistencia/aprobacionJerarquica');

test('esCargoDirector reconoce los cargos de director', () => {
    for (const cargo of ['DIRECTOR DE FORMACION', 'DIRECTOR DE OPERACIONES', 'Director Financiero', 'DIRECTORA DE GESTION HUMANA']) {
        assert.equal(esCargoDirector(cargo), true, cargo);
    }
    for (const cargo of ['JEFE DE OPERACIONES', 'COORDINADOR CALL', 'FORMADOR', '', null]) {
        assert.equal(esCargoDirector(cargo), false, String(cargo));
    }
});

test('aprobadorHoraExtra: el director se aprueba a sí mismo aunque no tenga gestor', () => {
    assert.deepEqual(aprobadorHoraExtra({ solicitanteId: 15, cargoSolicitante: 'DIRECTOR DE FORMACION', gestorDelSolicitanteId: 190 }),
        { aprobadorId: 15, autoaprobada: true });
    assert.deepEqual(aprobadorHoraExtra({ solicitanteId: 15, cargoSolicitante: 'DIRECTOR DE OPERACIONES', gestorDelSolicitanteId: null }),
        { aprobadorId: 15, autoaprobada: true });
});

test('aprobadorHoraExtra: el jefe que no es director va a su gestor y sin gestor es error', () => {
    assert.deepEqual(aprobadorHoraExtra({ solicitanteId: 25, cargoSolicitante: 'JEFE DE OPERACIONES', gestorDelSolicitanteId: 21 }),
        { aprobadorId: 21, autoaprobada: false });
    assert.throws(() => aprobadorHoraExtra({ solicitanteId: 25, cargoSolicitante: 'JEFE DE OPERACIONES', gestorDelSolicitanteId: null }), ReglaAsistenciaError);
});

test('excepción por persona: las horas extra de un jefe autorizado por cédula nacen aprobadas (§113.2)', () => {
    const { autoapruebaHorasExtra, cedulasDe } = require('../../domain/asistencia/aprobacionJerarquica');
    assert.deepEqual(cedulasDe(' 111, 222;333  444 '), ['111', '222', '333', '444']);
    assert.deepEqual(cedulasDe(''), []);
    assert.equal(autoapruebaHorasExtra({ cargo: 'JEFE DE OPERACIONES', cedula: '222', cedulasAutoaprobadas: '111,222' }), true);
    assert.equal(autoapruebaHorasExtra({ cargo: 'JEFE DE OPERACIONES', cedula: '999', cedulasAutoaprobadas: '111,222' }), false);
    assert.equal(autoapruebaHorasExtra({ cargo: 'JEFE DE OPERACIONES', cedula: '222', cedulasAutoaprobadas: undefined }), false);
    assert.equal(autoapruebaHorasExtra({ cargo: 'DIRECTOR DE OPERACIONES', cedula: '999', cedulasAutoaprobadas: '' }), true);
    const { aprobadorHoraExtra } = require('../../domain/asistencia/aprobacionJerarquica');
    assert.deepEqual(aprobadorHoraExtra({ solicitanteId: 79, cargoSolicitante: 'JEFE DE OPERACIONES', gestorDelSolicitanteId: 20, autoaprueba: true }),
        { aprobadorId: 79, autoaprobada: true });
    assert.deepEqual(aprobadorHoraExtra({ solicitanteId: 79, cargoSolicitante: 'JEFE DE OPERACIONES', gestorDelSolicitanteId: 20 }),
        { aprobadorId: 20, autoaprobada: false });
});

test('una novedad la resuelve su aprobador o el director que tiene a ese aprobador en su árbol (§177)', () => {
    const { puedeResolverNovedad } = require('../../domain/asistencia/aprobacionJerarquica');
    const idsArbol = new Set([60, 58, 92]);
    assert.equal(puedeResolverNovedad({ resuelveId: 60, aprobadorId: 60, idsArbol: null }), true);
    assert.equal(puedeResolverNovedad({ resuelveId: 20, aprobadorId: 60, idsArbol }), true);
    assert.equal(puedeResolverNovedad({ resuelveId: 20, aprobadorId: 25, idsArbol }), false);
    assert.equal(puedeResolverNovedad({ resuelveId: 25, aprobadorId: 60, idsArbol: null }), false);
});
