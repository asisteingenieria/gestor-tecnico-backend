const { test } = require('node:test');
const assert = require('node:assert/strict');
const L = require('../../domain/asistencia/logeoIntranet');

const ENCABEZADOS = ['id_log', 'id_user', 'nombre_user', 'ciudad', 'campana', 'modalidad', 'fecha', 'hora_start', 'hora_finish', 'ip_privada'];

test('§163: lee el logeo de la intranet; 00:00:00 de fin = sesión abierta', () => {
    const { sesiones, errores, error } = L.leerFilas([
        ENCABEZADOS,
        ['215747', '1026583349', 'David Eduardo  López', 'Bogotá', null, 'PRESENCIAL', '2026-12-05', '07:35:20', '13:05:41', '192.168.56.45'],
        ['218566', '1003894569', 'Hanny Poloche', 'Bogotá', 'ADMIN', 'PRESENCIAL', '2026-12-12', '08:11:35', '00:00:00', '10.206.240.225'],
        ['1', '', 'Sin cédula', '', '', '', '2026-12-05', '07:00:00', '08:00:00', ''],
        ['2', '123', 'Mala fecha', '', '', '', 'ayer', '07:00:00', '08:00:00', '']
    ]);
    assert.equal(error, undefined);
    assert.deepEqual(errores.map((e) => e.fila), [4, 5]);
    assert.equal(sesiones.length, 2);
    assert.deepEqual(sesiones[0], { fila: 2, id: '215747', cedula: '1026583349', nombre: 'David Eduardo López', fecha: '2026-12-05', inicio: '07:35:20', fin: '13:05:41', ip: '192.168.56.45' });
    assert.equal(sesiones[1].fin, null);
});

test('§163: sin la columna de la cédula no lee nada', () => {
    assert.match(L.leerFilas([['fecha', 'hora_start', 'hora_finish']]).error, /id_user/);
});

test('§163: por persona y día, entrada = primer inicio y salida = último fin', () => {
    const { sesiones } = L.leerFilas([
        ENCABEZADOS,
        ['3', '1118572769', 'Anderson', '', '', '', '2026-12-05', '13:00:00', '16:00:00', ''],
        ['4', '1118572769', 'Anderson', '', '', '', '2026-12-05', '07:00:00', '11:00:00', '10.0.0.1'],
        ['5', '1031134925', 'Yhoiner', '', '', '', '2026-12-16', '14:38:06', '00:00:00', '']
    ]);
    const dias = L.diasPorPersona(sesiones);
    const anderson = dias.find((d) => d.cedula === '1118572769');
    assert.deepEqual([anderson.entrada, anderson.salida, anderson.sesion_abierta], ['07:00:00', '16:00:00', false]);
    assert.deepEqual(anderson.ids, ['4', '3']);
    assert.equal(L.nota(anderson), 'Intranet (trabajo en casa) · log 4, 3 · IP 10.0.0.1');
    const yhoiner = dias.find((d) => d.cedula === '1031134925');
    assert.deepEqual([yhoiner.salida, yhoiner.sesion_abierta], [null, true]);
});

test('§163: horas y fechas en los formatos de Excel', () => {
    assert.equal(L.hora('7:05'), '07:05:00');
    assert.equal(L.hora(0.5), '12:00:00');
    assert.equal(L.hora('25:00'), null);
    assert.equal(L.fecha('05/12/2026'), '2026-12-05');
    assert.equal(L.fecha(46361), '2026-12-05');
});
