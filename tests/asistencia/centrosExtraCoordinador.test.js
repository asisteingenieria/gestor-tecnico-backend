const test = require('node:test');
const assert = require('node:assert');
const { alcanceCoordinador } = require('../../services/asistencia/equipoService');

// §174: el coordinador con centros extra consulta y pide por el personal de su centro y de esos centros.
test('alcance del coordinador: su centro más los centros extra, sin repetir (§174)', () => {
    const centro = { idcampania: 5, centro_costo_id: 14, nombre: 'CBAM WHATSAPP', empleados: 29 };
    const solo = alcanceCoordinador(centro, []);
    assert.deepEqual(solo.centroCostoIds, [14]);
    assert.equal(solo.conCentrosExtra, false);
    assert.equal(solo.campanias[0].nombre, 'CBAM WHATSAPP');

    const extras = [{ centro_costo_id: 13, nombre: 'CBAM WEB CALL BACK' }, { centro_costo_id: 14, nombre: 'CBAM WHATSAPP' }];
    const conExtra = alcanceCoordinador(centro, extras);
    assert.deepEqual(conExtra.centroCostoIds, [14, 13]);
    assert.equal(conExtra.centroCostoId, 14);
    assert.equal(conExtra.conCentrosExtra, true);
    assert.equal(conExtra.campanias[0].nombre, 'CBAM WHATSAPP + CBAM WEB CALL BACK');
    assert.equal(conExtra.campanias[0].idcampania, 5);
});

test('sin centro propio ni extras no hay alcance; con solo extras, los extras (§174)', () => {
    assert.equal(alcanceCoordinador(undefined, []), null);
    const soloExtras = alcanceCoordinador(undefined, [{ centro_costo_id: 13, nombre: 'CBAM WEB CALL BACK' }]);
    assert.deepEqual(soloExtras.centroCostoIds, [13]);
    assert.deepEqual(soloExtras.campanias, []);
});
