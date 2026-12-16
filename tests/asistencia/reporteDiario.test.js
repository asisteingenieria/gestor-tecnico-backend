const test = require('node:test');
const assert = require('node:assert');
const { filas, ENCABEZADOS_AGENTES, ENCABEZADOS_BIOMETRICO } = require('../../domain/asistencia/reporteDiario');
const { combinarFechaHora } = require('../../utils/fechaBogota');

const agente = { users_company_id: 1, cedula: '111', nombre: 'Perez Ana', cargo: 'AGENTE CALL CENTER', campania: 'HOGAR', centro_costo: 'CBAH INBOUND', jefe_directo: 'Gomez Luis', ciudad: 'Bogotá', modalidad: 'Presencial' };
const staff = { users_company_id: 2, cedula: '222', nombre: 'Rojas Juan', cargo: 'ANALISTA', campania: 'ADMIN', centro_costo: 'ADMINISTRATIVO', modalidad: 'Presencial' };
const turno = (id, fecha, extra = {}) => ({ users_company_id: id, fecha, hora_entrada: '07:00:00', hora_salida: '16:00:00', minutos_almuerzo: 60, es_descanso: 0, es_libre: 0, notas: null, ...extra });
const base = { desde: '2026-12-01', hasta: '2026-12-31', hoy: '2026-12-03', combinar: combinarFechaHora };

test('agente que llegó a la sede a tiempo y se conectó tarde: retardo, molinete primera y última, Validar', () => {
    const { agentes, biometrico } = filas({
        ...base, fichas: [agente],
        horarios: [turno(1, '2026-12-01')],
        jornadas: [{ users_company_id: 1, fecha: '2026-12-01', estado: 'finalizada', hora_entrada_real: new Date('2026-12-01T12:20:30Z'), hora_salida_real: new Date('2026-12-01T21:00:00Z'), segundos_tarde: 1230, minutos_trabajados: 450, minutos_pausa_almuerzo: 58, origen_entrada: 'asislock' }],
        molinete: [{ users_company_id: 1, fecha: '2026-12-01', primera: new Date('2026-12-01T11:55:00Z'), ultima: new Date('2026-12-01T21:05:00Z'), marcaciones: 6 }],
        asislock: [{ users_company_id: 1, fecha: '2026-12-01', primer_login: new Date('2026-12-01T12:20:30Z'), ultimo_registro: new Date('2026-12-01T21:00:00Z') }]
    });
    assert.strictEqual(biometrico.length, 0);
    assert.strictEqual(agentes.length, 1);
    const f = agentes[0];
    assert.deepStrictEqual(Object.keys(f), ENCABEZADOS_AGENTES);
    assert.strictEqual(f.Marcaje, 'AsisLock');
    assert.strictEqual(f.Fecha, '01/12/2026');
    assert.strictEqual(f['Entrada turno'], '07:00:00');
    assert.strictEqual(f['Biométrico llegada'], '06:55:00');
    assert.strictEqual(f['Biométrico salida'], '16:05:00');
    assert.strictEqual(f['AsisLock primer login'], '07:20:30');
    assert.strictEqual(f['Hora llegada'], '07:20:30');
    assert.strictEqual(f.Fuente, 'AsisLock');
    assert.strictEqual(f.Diferencia, '00:20:30');
    assert.strictEqual(f['Estado tiempo'], 'Retardo');
    assert.strictEqual(f['Resultado final'], '00:20:30');
    assert.strictEqual(f.Validador, 'Validar');
    assert.strictEqual(f['Horas trabajadas'], 7.5);
});

test('agente ausente que pasó por el molinete: Injustificada y Validar; día sin nada no sale', () => {
    const { agentes } = filas({
        ...base, fichas: [agente],
        horarios: [turno(1, '2026-12-02')],
        jornadas: [{ users_company_id: 1, fecha: '2026-12-02', estado: 'ausente', segundos_tarde: 0 }],
        molinete: [{ users_company_id: 1, fecha: '2026-12-02', primera: new Date('2026-12-02T12:00:00Z'), ultima: new Date('2026-12-02T12:00:00Z'), marcaciones: 1 }]
    });
    assert.strictEqual(agentes.length, 1);
    assert.strictEqual(agentes[0]['Resultado final'], 'Injustificada');
    assert.strictEqual(agentes[0].Fuente, 'Sin conexión');
    assert.strictEqual(agentes[0]['Biométrico salida'], '');
    assert.strictEqual(agentes[0].Validador, 'Validar');
});

test('staff por biométrico: sin columnas de AsisLock; novedad de RRHH, descanso y sin registro', () => {
    const { agentes, biometrico } = filas({
        ...base, fichas: [staff],
        horarios: [turno(2, '2026-12-01'), turno(2, '2026-12-02', { es_descanso: 1 }), turno(2, '2026-12-03')],
        jornadas: [{ users_company_id: 2, fecha: '2026-12-01', estado: 'finalizada', hora_entrada_real: new Date('2026-12-01T11:58:00Z'), hora_salida_real: new Date('2026-12-01T21:10:00Z'), segundos_tarde: 0, minutos_trabajados: 492, origen_entrada: 'molinete' }],
        novedades: [{ users_company_id: 2, tipo: 'Incapacidad', fecha_inicial: new Date('2026-12-03T00:00:00Z'), fecha_final: new Date('2026-12-05T00:00:00Z') }]
    });
    assert.strictEqual(agentes.length, 0);
    assert.strictEqual(biometrico.length, 3);
    assert.deepStrictEqual(Object.keys(biometrico[0]), ENCABEZADOS_BIOMETRICO);
    assert.strictEqual(biometrico[0].Marcaje, 'Biométrico');
    assert.strictEqual(biometrico[0].Fuente, 'Biométrico');
    assert.strictEqual(biometrico[0]['Resultado final'], 'Cumplió');
    assert.strictEqual(biometrico[1].Novedad, 'Descanso');
    assert.strictEqual(biometrico[1]['Resultado final'], 'Descanso');
    assert.strictEqual(biometrico[2].Novedad, 'Incapacidad');
    assert.strictEqual(biometrico[2]['Resultado final'], 'Incapacidad');
    assert.strictEqual(biometrico[2].Fuente, '');
});
