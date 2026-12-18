const test = require('node:test');
const assert = require('node:assert');
const { esAgente, filas, minutosMolineteALogin } = require('../../domain/asistencia/conexionesAgentes');

test('agente: cargo operativo de una campaña con AsisLock; staff y Pymes no', () => {
    assert.strictEqual(esAgente({ cargo: 'AGENTE CALL CENTER', centro_costo: 'HOGAR' }), true);
    assert.strictEqual(esAgente({ cargo: 'COORDINADOR', centro_costo: 'HOGAR' }), false);
    assert.strictEqual(esAgente({ cargo: 'AGENTE', centro_costo: 'CBAP INBOUND' }), false);
    assert.strictEqual(esAgente({ cargo: 'ANALISTA', centro_costo: 'ADMINISTRATIVO' }), false);
});

test('minutos del molinete al login', () => {
    assert.strictEqual(minutosMolineteALogin(new Date('2026-12-15T12:00:00Z'), new Date('2026-12-15T16:05:00Z')), 245);
    assert.strictEqual(minutosMolineteALogin(null, new Date()), '');
});

const agente = { users_company_id: 7, cedula: '123', nombre: 'Ana Pérez', campania: 'HOGAR', centro_costo: 'HOGAR', cargo: 'AGENTE' };

test('filas: une jornada, AsisLock y molinete del mismo día; horas en Colombia', () => {
    const [f, ...resto] = filas({
        agentes: [agente],
        jornadas: [{ users_company_id: 7, fecha: '2026-12-15', estado: 'en_curso', hora_entrada: '07:00:00', hora_salida: '16:00:00', es_descanso: 0, segundos_tarde: 14700 }],
        asislock: [{ users_company_id: 7, fecha: '2026-12-15', primer_login: new Date('2026-12-15T16:05:00Z'), ultimo_registro: new Date('2026-12-15T20:00:00Z'), ultimo_evento: 'logout', logins: '3', modalidad: 'presencial' }],
        molinete: [{ users_company_id: 7, fecha: '2026-12-15', primera: new Date('2026-12-15T11:55:00Z'), ultima: new Date('2026-12-15T21:02:00Z'), marcaciones: '4' }]
    });
    assert.strictEqual(resto.length, 0);
    assert.strictEqual(f.Fecha, '15/12/2026');
    assert.strictEqual(f.Turno, '07:00 - 16:00');
    assert.strictEqual(f.Estado, 'En turno');
    assert.strictEqual(f['Retraso (min)'], 245);
    assert.strictEqual(f['Primer login AsisLock'], '11:05:00');
    assert.strictEqual(f.Modalidad, 'Presencial');
    assert.strictEqual(f['Último registro AsisLock'], '15:00:00');
    assert.strictEqual(f['Último evento AsisLock'], 'Desconexión');
    assert.strictEqual(f['Logins AsisLock'], 3);
    assert.strictEqual(f['Primera marcación molinete'], '06:55:00');
    assert.strictEqual(f['Última marcación molinete'], '16:02:00');
    assert.strictEqual(f['Marcaciones molinete'], 4);
    assert.strictEqual(f['Molinete → AsisLock (min)'], 250);
});

test('filas: día solo con molinete y sin jornada; fuera quien no es del roster', () => {
    const r = filas({
        agentes: [agente],
        jornadas: [{ users_company_id: 99, fecha: '2026-12-14', estado: 'finalizada' }],
        asislock: [],
        molinete: [{ users_company_id: 7, fecha: '2026-12-14', primera: new Date('2026-12-14T12:00:00Z'), ultima: new Date('2026-12-14T12:00:00Z'), marcaciones: 1 }]
    });
    assert.strictEqual(r.length, 1);
    assert.strictEqual(r[0].Estado, 'Sin jornada');
    assert.strictEqual(r[0]['Primer login AsisLock'], '');
    assert.strictEqual(r[0]['Logins AsisLock'], 0);
    assert.strictEqual(r[0]['Molinete → AsisLock (min)'], '');
});
