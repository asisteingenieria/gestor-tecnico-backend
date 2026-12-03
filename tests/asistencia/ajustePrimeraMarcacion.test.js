const test = require('node:test');
const assert = require('node:assert/strict');
const { decidirAjuste } = require('../../domain/asistencia/ajustePrimeraMarcacion');

// Caso de David López (§97): el molinete registró 8:20:36 y lo corrigieron en ZKBio a 7:25:20 (hora de Bogotá).
const t = (hhmmss) => new Date(`2026-12-01T${hhmmss}Z`);
const actual = { uniqueKey: 'k-vieja', instante: t('13:20:36') };
const corregida = { uniqueKey: 'k-nueva', instante: t('12:25:20') };
const base = { actual, siguiente: { instante: t('17:00:00') }, corregida, fecha: '2026-12-01', fechaCorregida: '2026-12-01' };

test('ajusta la primera marcación a la hora corregida (§99)', () => {
    assert.deepEqual(decidirAjuste(base), { ajustar: true, motivo: null });
});

test('también si la hora corregida es más tarde, sin pasar la siguiente marcación', () => {
    assert.equal(decidirAjuste({ ...base, corregida: { uniqueKey: 'k-nueva', instante: t('14:00:00') } }).ajustar, true);
});

test('misma hora y misma llave: no hay nada que ajustar', () => {
    assert.deepEqual(decidirAjuste({ ...base, corregida: { ...actual } }), { ajustar: false, motivo: 'sin_cambios' });
});

test('misma hora con otra llave sí ajusta (la llave cambió en ZKBio)', () => {
    assert.equal(decidirAjuste({ ...base, corregida: { uniqueKey: 'otra', instante: actual.instante } }).ajustar, true);
});

test('sin marcación en el molinete o en el Gestor', () => {
    assert.equal(decidirAjuste({ ...base, corregida: null }).motivo, 'sin_marcacion_molinete');
    assert.equal(decidirAjuste({ ...base, actual: null }).motivo, 'sin_marcacion_gestor');
});

test('otro día laboral: a mano', () => {
    assert.equal(decidirAjuste({ ...base, fechaCorregida: '2026-11-30' }).motivo, 'otro_dia');
});

test('si queda en o después de la siguiente marcación cambia el orden: a mano', () => {
    assert.equal(decidirAjuste({ ...base, corregida: { uniqueKey: 'k', instante: t('17:00:00') } }).motivo, 'cambia_orden');
    assert.equal(decidirAjuste({ ...base, corregida: { uniqueKey: 'k', instante: t('18:00:00') } }).motivo, 'cambia_orden');
});

test('sin siguiente marcación no hay orden que romper', () => {
    assert.equal(decidirAjuste({ ...base, siguiente: null, corregida: { uniqueKey: 'k', instante: t('22:00:00') } }).ajustar, true);
});

test('la llave corregida ya está copiada en otra fila: a mano', () => {
    assert.equal(decidirAjuste({ ...base, ocupadaPorOtra: true }).motivo, 'ya_copiada');
});
