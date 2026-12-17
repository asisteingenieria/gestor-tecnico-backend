const test = require('node:test');
const assert = require('node:assert/strict');
const { fechaAplicacion, fechaReversion, accionPendiente, cambiosDe, quitaGestor } = require('../utils/aplicarTraspaso');

const base = {
    aplica_ficha: 1, aplicado_en: null, revertido_en: null, tipo_codigo: 'CAMBIO_CARGO', fecha_inicio: '2026-12-20',
    area_anterior_id: 1, area_nueva_id: 1, campania_anterior_id: 5, campania_nueva_id: 7,
    centro_costo_anterior_id: 10, centro_costo_nuevo_id: 11, cargo_anterior_id: 3, cargo_nuevo_id: 3,
    cargo_ssff_anterior: 'AGENTE', cargo_ssff_nuevo: 'AGENTE', usuario_ssff_anterior: 'u1', usuario_ssff_nuevo: 'u1',
    jefe_area_anterior_id: 100, jefe_area_nuevo_id: 200, jefe_inmediato_anterior_id: 300, jefe_inmediato_nuevo_id: 300,
    modalidad_anterior_id: 1, modalidad_idmodalidad: 1,
    salario_anterior: '1500000.00', salario_nuevo: '1800000', bono_no_prestacional_anterior: 0, bono_no_prestacional_nuevo: 0
};

test('traspaso: solo pasa a la ficha lo que cambia (§79)', () => {
    assert.deepEqual(cambiosDe(base, 'aplicar'), {
        contrato: { campania_idcampania: 7, centro_costo_idcentro_costo: 11, jefe_area_id: 200 },
        usuarioSsff: undefined,
        salario: { salario: 1800000 }
    });
});

test('traspaso: al volver, lo anterior de lo que cambió; un obligatorio sin anterior se deja', () => {
    const t = { ...base, tipo_codigo: 'ENCARGO', centro_costo_anterior_id: null };
    assert.deepEqual(cambiosDe(t, 'revertir'), {
        contrato: { campania_idcampania: 5, jefe_area_id: 100 },
        usuarioSsff: undefined,
        salario: { salario: 1500000 }
    });
    // Un jefe sí puede volver a vacío.
    assert.deepEqual(cambiosDe({ ...base, jefe_area_anterior_id: null }, 'revertir').contrato.jefe_area_id, null);
});

test('traspaso: cuándo se aplica y cuándo vuelve', () => {
    assert.equal(accionPendiente(base, '2026-12-19'), null);
    assert.equal(accionPendiente(base, '2026-12-20'), 'aplicar');
    assert.equal(accionPendiente({ ...base, aplica_ficha: 0 }, '2026-12-30'), null, 'los de antes de la 124 no tocan la ficha');
    const aplicado = { ...base, aplicado_en: new Date() };
    assert.equal(accionPendiente(aplicado, '2027-06-01'), null, 'el cambio de cargo no vuelve');

    const encargo = { ...aplicado, tipo_codigo: 'ENCARGO', fecha_fin: '2027-01-31' };
    assert.equal(fechaReversion(encargo), '2027-02-01');
    assert.equal(accionPendiente(encargo, '2027-01-31'), null);
    assert.equal(accionPendiente(encargo, '2027-02-01'), 'revertir');
    assert.equal(accionPendiente({ ...encargo, revertido_en: new Date() }, '2027-03-01'), null);

    const casa = { ...base, tipo_codigo: 'TRABAJO_CASA', fecha_inicio: '2026-12-15', fecha_inicio_trabajo_casa: new Date('2026-12-18T00:00:00Z'), fecha_fin_trabajo_casa: '2026-12-31' };
    assert.equal(fechaAplicacion(casa), '2026-12-18');
    assert.equal(fechaReversion(casa), '2027-01-01');
});

test('traspaso: cambiar el jefe de área quita el gestor de asistencia', () => {
    assert.equal(quitaGestor(100, { jefe_area_id: 200 }), true);
    assert.equal(quitaGestor(200, { jefe_area_id: 200 }), false);
    assert.equal(quitaGestor(100, { cargo_idcargo: 4 }), false);
});
