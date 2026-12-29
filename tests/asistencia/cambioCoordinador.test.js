const test = require('node:test');
const assert = require('node:assert/strict');
const {
    puedeCambiarCoordinador, esCargoCoordinador, agruparPorCoordinador, evaluarCambio, revisarAlAplicar,
    avisosDeLote, mensajeCambio, mensajeDescartados, presentarHistorial
} = require('../../domain/asistencia/cambioCoordinador');

// Jefe 1 (Kevin) con dos coordinadores de T&T (10, 11), uno de MOVIL (12) y su gente.
const JEFE = 1;
const coordinadores = [
    { id: 10, nombre: 'Laura', cargo: 'COORDINADOR CALL', campania_id: 5, campania: 'T&T' },
    { id: 11, nombre: 'Jesus', cargo: 'COORDINADOR CALL', campania_id: 5, campania: 'T&T' },
    { id: 12, nombre: 'Valentina', cargo: 'COORDINADOR CALL', campania_id: 7, campania: 'MOVIL' }
];
const persona = (id, nombre, jefeInmediatoId, extra = {}) => ({
    id, nombre, cargo: 'AGENTE CALL CENTER', campania_id: 5, campania: 'T&T', contrato_id: 100 + id,
    jefe_inmediato_id: jefeInmediatoId, jefe_inmediato: null, jefe_inmediato_vigente: 1, ...extra
});
const personas = [
    ...coordinadores.map((c) => ({ ...c, jefe_inmediato_id: JEFE, jefe_inmediato_vigente: 1 })),
    persona(20, 'Ana', 10),
    persona(21, 'Beto', 10),
    persona(22, 'Carla', 11),
    persona(23, 'Dario', null),
    persona(24, 'Elsa', JEFE),
    persona(25, 'Fabio', 30, { jefe_inmediato_vigente: 0 }),
    persona(26, 'Gina', 40, { jefe_inmediato: 'Yanira', jefe_inmediato_cargo: 'FORMADOR SENIOR' }),
    persona(27, 'Hugo', 30, { campania_id: 7, campania: 'MOVIL', jefe_inmediato_vigente: 0 })
];

test('solo las cédulas del parámetro cambian coordinadores (§135)', () => {
    assert.equal(puedeCambiarCoordinador({ cedula: '111', cedulasAutorizadas: '111, 222' }), true);
    assert.equal(puedeCambiarCoordinador({ cedula: '222', cedulasAutorizadas: '111;222' }), true);
    assert.equal(puedeCambiarCoordinador({ cedula: '333', cedulasAutorizadas: '111,222' }), false);
    assert.equal(puedeCambiarCoordinador({ cedula: '111', cedulasAutorizadas: '' }), false, 'vacío = nadie');
    assert.equal(puedeCambiarCoordinador({ cedula: null, cedulasAutorizadas: '111' }), false);
});

test('coordinador de destino: cargo de coordinador que no sea de backoffice', () => {
    assert.equal(esCargoCoordinador('COORDINADOR CALL'), true);
    assert.equal(esCargoCoordinador('coordinador call'), true);
    assert.equal(esCargoCoordinador('COORDINADOR BACKOFFICE PE'), false);
    assert.equal(esCargoCoordinador('FORMADOR SENIOR'), false);
    assert.equal(esCargoCoordinador(null), false);
});

test('agrupa la gente por coordinador; sin coordinador y con otro jefe inmediato van aparte', () => {
    const programados = [{ id: 9, lote: 'L', users_company_id: 21, jefe_nuevo_id: 11, jefe_nuevo: 'Jesus', fecha_efectiva: '2026-12-22' }];
    const v = agruparPorCoordinador({ jefeId: JEFE, coordinadores, personas, programados });

    assert.deepEqual(v.coordinadores.map((c) => c.nombre), ['Valentina', 'Jesus', 'Laura'], 'por campaña y luego nombre');
    const laura = v.coordinadores.find((c) => c.id === 10);
    assert.deepEqual(laura.personas.map((p) => p.nombre), ['Ana', 'Beto']);
    assert.equal(laura.personas.find((p) => p.id === 21).programado.fecha_efectiva, '2026-12-22');
    assert.equal(laura.personas.find((p) => p.id === 20).programado, null);
    assert.equal(v.coordinadores.find((c) => c.id === 12).personas.length, 0, 'un coordinador sin gente también sale');

    // Sin jefe inmediato, con el propio jefe o con un coordinador retirado.
    assert.deepEqual(v.sin_coordinador.map((p) => p.nombre), ['Dario', 'Elsa', 'Fabio', 'Hugo']);
    // Con un jefe inmediato vigente que no es coordinador (formador).
    assert.equal(v.otros.length, 1);
    assert.equal(v.otros[0].nombre, 'Yanira');
    assert.deepEqual(v.otros[0].personas.map((p) => p.nombre), ['Gina']);
    // Los coordinadores no aparecen como gente movible.
    const todas = [...v.coordinadores.flatMap((c) => c.personas), ...v.sin_coordinador, ...v.otros.flatMap((o) => o.personas)];
    assert.equal(todas.some((p) => [10, 11, 12].includes(p.id)), false);
    assert.equal(v.programados.length, 1);
});

const base = { hoy: '2026-12-15', fechaMaxima: '2027-02-13', coordinadores, personas };

test('pasar varias personas a otro coordinador hoy: inmediato, con su jefe anterior', () => {
    const r = evaluarCambio({ ...base, empleadoIds: [20, 23, '20'], destinoId: 11, fecha: '2026-12-15' });
    assert.equal(r.error, undefined);
    assert.equal(r.inmediato, true);
    assert.equal(r.destino.nombre, 'Jesus');
    assert.deepEqual(r.aceptados.map((a) => [a.empleado_id, a.jefe_anterior_id]), [[20, 10], [23, null]], 'sin repetir');
    assert.deepEqual(r.rechazados, []);
});

test('con fecha futura queda programado', () => {
    const r = evaluarCambio({ ...base, empleadoIds: [20], destinoId: 11, fecha: '2026-12-22' });
    assert.equal(r.inmediato, false);
    assert.equal(r.aceptados.length, 1);
});

test('rechaza por persona: ya está con él, otra campaña, coordinador, fuera del equipo, programado', () => {
    const programados = [{ users_company_id: 24, fecha_efectiva: '2026-12-20' }];
    const r = evaluarCambio({ ...base, programados, empleadoIds: [22, 27, 10, 999, 24, 21], destinoId: 11, fecha: '2026-12-15' });
    const motivo = (id) => r.rechazados.find((x) => x.empleado_id === id)?.motivo;
    assert.match(motivo(22), /Ya está con Jesus/);
    assert.match(motivo(27), /Es de MOVIL y Jesus es de T&T/);
    assert.match(motivo(10), /Es coordinador/);
    assert.match(motivo(999), /No está en tu equipo/);
    assert.match(motivo(24), /cambio programado para el 20\/12\/2026/);
    assert.deepEqual(r.aceptados.map((a) => a.empleado_id), [21]);
});

test('errores de toda la operación: destino, fecha y lista vacía', () => {
    assert.match(evaluarCambio({ ...base, empleadoIds: [20], destinoId: 99, fecha: '2026-12-15' }).error, /no es de tu equipo/);
    assert.match(evaluarCambio({ ...base, empleadoIds: [20], destinoId: 11, fecha: '2026-12-14' }).error, /anterior a hoy/);
    assert.match(evaluarCambio({ ...base, empleadoIds: [20], destinoId: 11, fecha: '2027-02-14' }).error, /no puede pasar del 13\/02\/2027/);
    assert.match(evaluarCambio({ ...base, empleadoIds: [20], destinoId: 11, fecha: '15/12/2026' }).error, /no es válida/);
    assert.match(evaluarCambio({ ...base, empleadoIds: [], destinoId: 11, fecha: '2026-12-15' }).error, /al menos una persona/);
});

test('al llegar la fecha se revisa contra lo que hay hoy en RRHH', () => {
    const cambio = { jefe_anterior_id: 10, jefe_nuevo_id: 11, jefe_users_company_id: JEFE };
    const actual = { contrato_id: 120, jefe_inmediato_id: 10, gestor_id: JEFE, destino_vigente: true };
    assert.deepEqual(revisarAlAplicar(cambio, actual), { aplicar: true });
    assert.deepEqual(revisarAlAplicar(cambio, { ...actual, jefe_inmediato_id: 11 }), { aplicar: true }, 'ya estaba con el nuevo');
    assert.match(revisarAlAplicar(cambio, null).nota, /contrato vigente/);
    assert.match(revisarAlAplicar(cambio, { ...actual, destino_vigente: false }).nota, /coordinador nuevo/);
    assert.match(revisarAlAplicar(cambio, { ...actual, gestor_id: 2 }).nota, /equipo de quien/);
    assert.match(revisarAlAplicar(cambio, { ...actual, jefe_inmediato_id: 12 }).nota, /cambió después/);
    assert.deepEqual(revisarAlAplicar({ ...cambio, jefe_anterior_id: null }, { ...actual, jefe_inmediato_id: null }), { aplicar: true });
});

test('avisos: uno al coordinador nuevo y uno por cada anterior vigente, no al jefe', () => {
    const aceptados = [
        { empleado_id: 20, nombre: 'Ana', jefe_anterior_id: 10 },
        { empleado_id: 21, nombre: 'Beto', jefe_anterior_id: 10 },
        { empleado_id: 23, nombre: 'Dario', jefe_anterior_id: null },
        { empleado_id: 24, nombre: 'Elsa', jefe_anterior_id: JEFE },
        { empleado_id: 25, nombre: 'Fabio', jefe_anterior_id: 30 }
    ];
    const avisos = avisosDeLote({
        jefeId: JEFE, jefe: 'Kevin', destino: { id: 11, nombre: 'Jesus' }, aceptados,
        fecha: '2026-12-22', inmediato: false, anterioresVigentes: [10, 11, 12, JEFE]
    });
    assert.equal(avisos.length, 2);
    assert.equal(avisos[0].usersCompanyId, 11);
    assert.equal(avisos[0].mensaje, 'Kevin te asignó 5 personas desde el 22/12/2026: Ana, Beto, Dario, Elsa, Fabio');
    assert.equal(avisos[1].usersCompanyId, 10);
    assert.equal(avisos[1].mensaje, 'Kevin pasó a Jesus desde el 22/12/2026: Ana, Beto');

    const hoy = avisosDeLote({ jefeId: JEFE, jefe: 'Kevin', destino: { id: 11, nombre: 'Jesus' }, aceptados: aceptados.slice(0, 1), fecha: '2026-12-15', inmediato: true, anterioresVigentes: [] });
    assert.deepEqual(hoy.map((a) => a.mensaje), ['Kevin te asignó 1 persona desde hoy: Ana'], 'un anterior retirado no se avisa');
});

test('el aviso al jefe de los descartados y el historial para RRHH', () => {
    assert.equal(mensajeDescartados([{ empleado: 'Ana', nota: 'Ya no tiene contrato vigente' }]),
        'Un cambio de coordinador programado no se aplicó: Ana (Ya no tiene contrato vigente)');
    const muchos = Array.from({ length: 7 }, (_, i) => ({ empleado: `P${i}`, nota: 'x' }));
    assert.match(mensajeDescartados(muchos), /^7 cambios de coordinador programados no se aplicaron: .* y 2 más$/);

    const h = presentarHistorial({ id: 1, estado: 'aplicado', fecha_efectiva: new Date('2026-12-15T00:00:00Z'), jefe_anterior: 'Laura', jefe_nuevo: 'Jesus', jefe: 'Kevin' });
    assert.equal(h.fecha_efectiva, '2026-12-15');
    assert.equal(h.realizado_por, 'Kevin');
    assert.equal(h.nota, null);
});

test('mensaje al jefe: hoy o programado con la fecha dd/mm/aaaa', () => {
    assert.equal(mensajeCambio({ cantidad: 1, destino: 'Jesus', fecha: '2026-12-15', inmediato: true }), '1 persona pasó a Jesus');
    assert.equal(mensajeCambio({ cantidad: 3, destino: 'Jesus', fecha: '2026-12-22', inmediato: false }),
        'Quedaron programados 3 cambios a Jesus para el 22/12/2026');
});

test('§178: para el director, quien tiene de jefe inmediato a uno de sus jefes sale sin coordinador', () => {
    const { agruparPorCoordinador } = require('../../domain/asistencia/cambioCoordinador');
    const personas = [{ id: 5, nombre: 'Ana', jefe_inmediato_id: 60, jefe_inmediato_vigente: 1 }];
    const director = agruparPorCoordinador({ jefeId: 20, jefeIds: [20, 60], coordinadores: [], personas });
    assert.equal(director.sin_coordinador.length, 1);
    assert.equal(director.otros.length, 0);
    const otroJefe = agruparPorCoordinador({ jefeId: 20, coordinadores: [], personas });
    assert.equal(otroJefe.otros.length, 1);
});

test('§178: el cambio que programó el director se aplica si la persona sigue con uno de sus jefes', () => {
    const { revisarAlAplicar } = require('../../domain/asistencia/cambioCoordinador');
    const cambio = { jefe_users_company_id: 20, jefe_anterior_id: 1, jefe_nuevo_id: 2 };
    const actual = { destino_vigente: 1, gestor_id: 60, jefe_inmediato_id: 1 };
    assert.equal(revisarAlAplicar(cambio, actual, [20, 60]).aplicar, true);
    assert.equal(revisarAlAplicar(cambio, actual, [20]).aplicar, false);
    assert.equal(revisarAlAplicar(cambio, actual).aplicar, false);
});
