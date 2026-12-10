const test = require('node:test');
const assert = require('node:assert/strict');
const { armarCalendario } = require('../../domain/asistencia/miCalendario');

test('arma cada día con su horario, la novedad de RRHH y las novedades de asistencia', () => {
    const dias = armarCalendario({
        desde: '2026-12-01',
        hasta: '2026-12-04',
        horarios: [
            { fecha: new Date('2026-12-01T00:00:00Z'), hora_entrada: '08:00:00', hora_salida: '17:00:00', es_descanso: 0, es_libre: 0, modalidad: 'presencial', plantilla: 'Mañana' },
            { fecha: '2026-12-02', hora_entrada: '00:00:00', hora_salida: '00:00:00', es_descanso: 1, es_libre: 1 }
        ],
        novedades: [{ idnovedad_rrhh: 9, tipo: 'Vacaciones', fecha_inicial: '2026-12-03', fecha_final: '2026-12-04' }],
        solicitudes: [{ fecha: '2026-12-02', tipo: 'libre', estado: 'aprobada', es_descanso: 1 }]
    });
    assert.equal(dias.length, 4);
    assert.deepEqual(dias[0].horario, { es_descanso: false, es_libre: false, hora_entrada: '08:00', hora_salida: '17:00', modalidad: 'presencial', plantilla: 'Mañana' });
    assert.equal(dias[0].novedad_rrhh, null);
    assert.equal(dias[1].horario.es_libre, true);
    assert.equal(dias[1].horario.hora_entrada, null);
    assert.deepEqual(dias[1].novedades_asistencia, [{ tipo: 'libre', estado: 'aprobada', es_descanso: true, hora_entrada: null, hora_salida: null }]);
    assert.equal(dias[2].horario, null);
    assert.equal(dias[2].novedad_rrhh.tipo, 'Vacaciones');
    assert.equal(dias[3].novedad_rrhh.hasta, '2026-12-04');
});
