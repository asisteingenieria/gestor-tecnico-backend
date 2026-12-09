const test = require('node:test');
const assert = require('node:assert/strict');
const { crearCola } = require('../../services/asistencia/molineteLecturasPendientes');
const { validarRespuestaAjuste } = require('../../validators/molineteSchemas');

const pedido = { cedula: '1071168306', desde: '2026-12-09 00:00:00', hasta: '2026-12-10 00:00:00', departamentos: ['ADMINISTRATIVO'] };
const fila = {
    unique_key: 'AJYS181560162_961999_2026-12-09 08:54:39', cedula: '1071168306', lector: '10.255.255.250-2-Salida',
    event_time: '2026-12-09 08:54:39', create_time: '2026-12-09 08:54:41.716'
};

test('la lectura pedida aparece en listar y se resuelve con la respuesta del intermediario', async () => {
    const cola = crearCola({ nuevoId: () => 'a1' });
    const promesa = cola.pedirPrimeraDelDia(pedido);
    assert.deepEqual(cola.listar(), [{ id: 'a1', tipo: 'primera_del_dia', ...pedido }]);
    assert.equal(cola.responder('a1', { fila }), true);
    assert.deepEqual(await promesa, fila);
    assert.equal(cola.tamano, 0);
    assert.equal(cola.responder('a1', { fila }), false, 'una respuesta repetida ya no se espera');
});

test('sin marcación en ZKBio resuelve null', async () => {
    const cola = crearCola({ nuevoId: () => 'b1' });
    const promesa = cola.pedirPrimeraDelDia(pedido);
    cola.responder('b1', { fila: null });
    assert.equal(await promesa, null);
});

test('si el intermediario no responde a tiempo: 504 y se saca de la lista', async () => {
    const cola = crearCola({ esperaMs: 20, nuevoId: () => 'c1' });
    await assert.rejects(cola.pedirPrimeraDelDia(pedido), (e) => e.statusCode === 504 || e.status === 504 || e.codigo === 'MOLINETE_SIN_RESPUESTA');
    assert.deepEqual(cola.listar(), []);
    assert.equal(cola.responder('c1', { fila }), false);
});

test('un error de lectura del intermediario rechaza con 502', async () => {
    const cola = crearCola({ nuevoId: () => 'd1' });
    const promesa = cola.pedirPrimeraDelDia(pedido);
    cola.responder('d1', { error: 'timeout de Postgres' });
    await assert.rejects(promesa, (e) => e.codigo === 'MOLINETE_ERROR_LECTURA' && /timeout de Postgres/.test(e.message));
});

test('tope de lecturas en espera', async () => {
    let n = 0;
    const cola = crearCola({ maxPendientes: 1, nuevoId: () => `e${n++}` });
    const primera = cola.pedirPrimeraDelDia(pedido);
    await assert.rejects(cola.pedirPrimeraDelDia(pedido), (e) => e.codigo === 'MOLINETE_OCUPADO');
    cola.responder('e0', { fila: null });
    await primera;
});

test('validación de la respuesta del intermediario', () => {
    assert.deepEqual(validarRespuestaAjuste({ marcacion: fila }), []);
    assert.deepEqual(validarRespuestaAjuste({ marcacion: null }), []);
    assert.deepEqual(validarRespuestaAjuste({ error: 'falló' }), []);
    assert.ok(validarRespuestaAjuste({}).length > 0);
    assert.ok(validarRespuestaAjuste({ marcacion: { ...fila, event_time: '09/12/2026' } }).some((e) => e.startsWith('marcacion.event_time')));
});
