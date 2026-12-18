const { test } = require('node:test');
const assert = require('node:assert/strict');
const { usaAsislock, esCargoSoloBiometrico } = require('../../domain/asistencia/fuenteMarcaje');

test('agentes y asesores de campaña usan AsisLock', () => {
    assert.equal(usaAsislock({ cargo: 'AGENTE CALL CENTER', centroCosto: 'CBAT OUTBOUND' }), true);
    assert.equal(usaAsislock({ cargo: 'ASESOR COMERCIAL', centroCosto: 'CBAH INBOUND' }), true);

    assert.equal(usaAsislock({ cargo: 'Agente', centroCosto: 'Operación Claro' }), true);
});

test('el staff no usa AsisLock, aunque su cargo diga coordinador', () => {
    assert.equal(usaAsislock({ cargo: 'TECNICO EN SOPORTE DE SISTEMAS', centroCosto: 'ADMINISTRATIVO' }), false);
    assert.equal(usaAsislock({ cargo: 'COORDINADOR DE DESARROLLO', centroCosto: 'ADMINISTRATIVO' }), false);
    assert.equal(usaAsislock({ cargo: 'JEFE DE OPERACIONES', centroCosto: 'DIRECCION OPERATIVA' }), false);
    assert.equal(usaAsislock({ cargo: 'Coordinador', centroCosto: 'Tecnología' }), false);
});

test('cargos de staff dentro de una campaña no usan AsisLock', () => {
    assert.equal(usaAsislock({ cargo: 'ANALISTA DE CALIDAD', centroCosto: 'CBAH WHATSAPP' }), false);
    assert.equal(usaAsislock({ cargo: 'FORMADOR', centroCosto: 'CBAH OUTBOUND' }), false);
    assert.equal(usaAsislock({ cargo: 'JEFE DE BACKOFFICE', centroCosto: 'CBAT INBOUND' }), false);
    assert.equal(usaAsislock({ cargo: null, centroCosto: null }), false);
});

test('si hoy tiene registros de AsisLock se muestran, sea quien sea', () => {
    assert.equal(usaAsislock({ cargo: 'DESARROLLADOR FULLSTACK', centroCosto: 'ADMINISTRATIVO', tieneAsislockHoy: true }), true);
});

test('Pymes (centro de costo CBAP) marca solo por biométrico: no usa AsisLock (§134)', () => {
    assert.equal(usaAsislock({ cargo: 'AGENTE CALL CENTER', centroCosto: 'CBAP INBOUND' }), false);
    assert.equal(usaAsislock({ cargo: 'BACKOFFICE', centroCosto: 'CBAP WEB CALL BACK' }), false);
    assert.equal(usaAsislock({ cargo: 'COORDINADOR CALL', centroCosto: 'cbap whatsapp' }), false);
    // Otros centros que empiezan parecido siguen con AsisLock; y si AsisLock sí manda algo hoy, se muestra.
    assert.equal(usaAsislock({ cargo: 'AGENTE CALL CENTER', centroCosto: 'CBAPX' }), true);
    assert.equal(usaAsislock({ cargo: 'AGENTE CALL CENTER', centroCosto: 'CBAP INBOUND', tieneAsislockHoy: true }), true);
});

test('backoffice: solo biométrico, aunque se conecte a AsisLock (§139)', () => {
    assert.equal(usaAsislock({ cargo: 'BACKOFFICE', centroCosto: 'CBAT INBOUND' }), false);
    assert.equal(usaAsislock({ cargo: 'BACKOFFICE OBAMACARE', centroCosto: 'EUAO OBAMA' }), false);
    assert.equal(usaAsislock({ cargo: 'BACK OFFICE', centroCosto: 'HOGAR' }), false);
    assert.equal(usaAsislock({ cargo: 'COORDINADOR BACKOFFICE PE', centroCosto: 'CBAM WHATSAPP' }), false);
    assert.equal(usaAsislock({ cargo: 'BACKOFFICE', centroCosto: 'CBAT INBOUND', tieneAsislockHoy: true }), false);
    assert.equal(usaAsislock({ cargo: 'AGENTE CALL CENTER', centroCosto: 'CBAT INBOUND' }), true);
});

test('coordinadores: solo biométrico, aunque se conecten a AsisLock (§156)', () => {
    assert.equal(usaAsislock({ cargo: 'COORDINADOR CALL', centroCosto: 'CBAM WEB CALL BACK' }), false);
    assert.equal(usaAsislock({ cargo: 'COORDINADOR', centroCosto: 'CBAT INBOUND' }), false);
    assert.equal(usaAsislock({ cargo: 'Coordinador Call', centroCosto: 'HOGAR', tieneAsislockHoy: true }), false);
    assert.equal(esCargoSoloBiometrico('COORDINADOR CALL'), true);
    assert.equal(esCargoSoloBiometrico('AGENTE CALL CENTER'), false);
});
