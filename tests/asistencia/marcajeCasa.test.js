const { test } = require('node:test');
const assert = require('node:assert/strict');
const M = require('../../domain/asistencia/marcajeCasa');
const { combinarFechaHora } = require('../../utils/fechaBogota');

const SABADO = '2026-12-26';
const LUNES = '2026-12-28';
const turno = { hora_entrada: '07:00:00', hora_salida: '11:00:00', es_descanso: 0, modalidad: null };
const a = (fecha, hora) => combinarFechaHora(fecha, hora);

test('§164: solo las cédulas del parámetro', () => {
    assert.equal(M.habilitada('1118572769', '1026583349, 1118572769'), true);
    assert.equal(M.habilitada('123', '1026583349, 1118572769'), false);
    assert.equal(M.habilitada('1118572769', ''), false);
    const r = M.estadoDelDia({ habilitado: false, horario: turno, fecha: SABADO, ahora: a(SABADO, '07:00:00'), jornada: null });
    assert.equal(r.disponible, false);
});

test('§164: día en casa = sábado o malla en Trabajo en casa, con turno de trabajo', () => {
    assert.equal(M.esDiaEnCasa(turno, SABADO), true);
    assert.equal(M.esDiaEnCasa(turno, LUNES), false);
    assert.equal(M.esDiaEnCasa({ ...turno, modalidad: 'virtual' }, LUNES), true);
    assert.equal(M.esDiaEnCasa({ ...turno, es_descanso: 1 }, SABADO), false);
    assert.equal(M.esDiaEnCasa(null, SABADO), false);
    const lunes = M.estadoDelDia({ habilitado: true, horario: turno, fecha: LUNES, ahora: a(LUNES, '07:00:00'), jornada: null });
    assert.equal(lunes.disponible, false);
    assert.match(lunes.motivo, /presencial/);
});

test('§164: la entrada desde una hora antes hasta la salida programada', () => {
    const en = (hora, jornada = null, eventos = []) => M.estadoDelDia({ habilitado: true, horario: turno, fecha: SABADO, ahora: a(SABADO, hora), jornada, eventos });
    assert.equal(en('05:59:00').puede_entrada, false);
    assert.match(en('05:59:00').motivo, /06:00/);
    assert.equal(en('06:00:00').puede_entrada, true);
    assert.equal(en('10:59:00').puede_entrada, true);
    assert.equal(en('11:01:00').puede_entrada, false);
    // El cierre del día ya la dejó ausente sin marcaciones: todavía puede entrar dentro del turno.
    assert.equal(en('08:00:00', { estado: 'ausente' }, []).puede_entrada, true);
});

test('§164: la salida solo si la jornada abierta la abrió en el portal', () => {
    const conJornada = (estado, origen) => M.estadoDelDia({
        habilitado: true, horario: turno, fecha: SABADO, ahora: a(SABADO, '09:00:00'),
        jornada: { estado }, eventos: [{ tipo: 'entrada', origen }]
    });
    assert.equal(conJornada('en_curso', 'empleado').puede_salida, true);
    assert.equal(conJornada('en_curso', 'empleado').puede_entrada, false);
    assert.equal(conJornada('en_curso', 'molinete').puede_salida, false);
    assert.equal(conJornada('finalizada', 'empleado').puede_salida, false);
    assert.match(conJornada('finalizada', 'empleado').motivo, /terminaste/);
});

test('§164: se cierra media hora después de la salida programada', () => {
    assert.equal(M.debeCerrarse({ horario: turno, fecha: SABADO, ahora: a(SABADO, '11:29:00') }), false);
    assert.equal(M.debeCerrarse({ horario: turno, fecha: SABADO, ahora: a(SABADO, '11:30:00') }), true);
    const nocturno = { ...turno, hora_entrada: '22:00:00', hora_salida: '06:00:00' };
    assert.equal(M.debeCerrarse({ horario: nocturno, fecha: SABADO, ahora: a(SABADO, '23:00:00') }), false);
    assert.equal(M.debeCerrarse({ horario: nocturno, fecha: SABADO, ahora: a('2026-12-27', '06:30:00') }), true);
});
