const test = require('node:test');
const assert = require('node:assert/strict');
const { usaSoloMolinete } = require('../../domain/asistencia/molinete');

test('solo molinete: eventos del molinete y ninguno de AsisLock (§121)', () => {
    assert.equal(usaSoloMolinete(['molinete']), true);
    assert.equal(usaSoloMolinete(['molinete', 'sistema', 'empleado']), true);
    assert.equal(usaSoloMolinete(['molinete', 'asislock']), false);
    assert.equal(usaSoloMolinete(['asislock']), false);
    assert.equal(usaSoloMolinete([]), false);
    assert.equal(usaSoloMolinete(), false);
});
