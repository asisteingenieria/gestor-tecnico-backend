const test = require('node:test');
const assert = require('node:assert');
const { errorRango, esSoloBiometrico, filas, MAX_DIAS } = require('../../domain/asistencia/entradasBiometrico');

test('rango: fechas válidas, orden y tope de días', () => {
    assert.strictEqual(errorRango('2026-12-01', '2026-12-15'), null);
    assert.match(errorRango('', '2026-12-15'), /desde y hasta/);
    assert.match(errorRango('2026-12-15', '2026-12-01'), /anterior/);
    assert.strictEqual(errorRango('2026-11-01', '2026-12-31'), null); // 61 días
    assert.match(errorRango('2026-10-01', '2026-12-31'), new RegExp(String(MAX_DIAS)));
});

test('solo biométrico: staff y Pymes sí, agentes de campañas con AsisLock no', () => {
    assert.strictEqual(esSoloBiometrico({ cargo: 'ANALISTA', centro_costo: 'ADMINISTRATIVO' }), true);
    assert.strictEqual(esSoloBiometrico({ cargo: 'AGENTE', centro_costo: 'CBAP INBOUND' }), true);
    assert.strictEqual(esSoloBiometrico({ cargo: 'TECNICO DE SOPORTE', centro_costo: 'TECNOLOGIA' }), true);
    assert.strictEqual(esSoloBiometrico({ cargo: 'AGENTE', centro_costo: 'HOGAR' }), false);
    assert.strictEqual(esSoloBiometrico({ cargo: 'COORDINADOR', centro_costo: 'HOGAR' }), false);
});

test('filas: horas en Colombia, horas entre entrada y salida y origen', () => {
    const [f] = filas([{
        fecha: '2026-12-14', documento: '123', nombre: 'Ana Pérez', campania: 'CLARO', centro_costo: 'CBAP INBOUND',
        cargo: 'AGENTE', estado: 'finalizada', hora_entrada: '07:00:00', hora_salida: '16:00:00', es_descanso: 0,
        hora_entrada_real: new Date('2026-12-14T12:03:00Z'), hora_salida_real: new Date('2026-12-14T21:33:00Z'),
        origen_entrada: 'molinete', origen_salida: 'sistema',
        ultima_marcacion: new Date('2026-12-14T21:33:00Z'), marcaciones: 4
    }]);
    assert.strictEqual(f.Fecha, '14/12/2026');
    assert.strictEqual(f['Día'], 'Lunes');
    assert.strictEqual(f.Turno, '07:00 - 16:00');
    assert.strictEqual(f['Hora entrada'], '07:03');
    assert.strictEqual(f['Hora salida'], '16:33');
    assert.strictEqual(f['Horas entre entrada y salida'], 9.5);
    assert.strictEqual(f['Origen entrada'], 'Biométrico');
    assert.strictEqual(f['Origen salida'], 'Cierre automático');
    assert.strictEqual(f['Última marcación del biométrico'], '16:33');
    assert.strictEqual(f['Marcaciones en el biométrico'], 4);
});

test('filas: ausente sin horas ni origen', () => {
    const [f] = filas([{
        fecha: '2026-12-13', documento: '1', nombre: 'X', campania: null, centro_costo: 'ADMINISTRATIVO', cargo: 'AUXILIAR',
        estado: 'ausente', hora_entrada: null, hora_salida: null, es_descanso: null,
        hora_entrada_real: null, hora_salida_real: null, origen_entrada: null, origen_salida: null
    }]);
    assert.strictEqual(f['Campaña'], 'Sin campaña');
    assert.strictEqual(f.Turno, 'Sin horario');
    assert.strictEqual(f.Estado, 'Ausente');
    assert.strictEqual(f['Hora entrada'], '');
    assert.strictEqual(f['Horas entre entrada y salida'], '');
    assert.strictEqual(f['Origen entrada'], '');
});
