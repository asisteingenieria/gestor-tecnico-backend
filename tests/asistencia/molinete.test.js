const { test } = require('node:test');
const assert = require('node:assert/strict');

const calcularJornada = require('../../domain/asistencia/calcularJornada');
const {
    sentidoDeLector,
    departamentosDe,
    decidirMarcacion,
    salidaDeCierre,
    resumenDelDia
} = require('../../domain/asistencia/molinete');
const { combinarFechaHora, textoBogotaAInstante, instanteATextoBogota } = require('../../utils/fechaBogota');

const FECHA = '2026-11-03';
const HORARIO = {
    fecha: FECHA,
    hora_entrada: '08:00:00',
    hora_salida: '17:00:00',
    minutos_almuerzo: 60,
    hora_almuerzo_inicio: null,
    tolerancia_entrada_min: 0,
    es_descanso: 0
};
const PARAMETROS = { ...calcularJornada.PARAMETROS_DEFECTO, minutos_habilitar_salida: 10 };

const h = (hhmmss) => combinarFechaHora(FECHA, hhmmss);
const ev = (tipo, hora) => ({ tipo, ocurrido_en: h(hora), origen: 'molinete' });
const decidir = (eventos, hora, sentido, extra = {}) =>
    decidirMarcacion({ eventos, horario: HORARIO, instante: h(hora), sentido, fecha: FECHA, parametros: PARAMETROS, ...extra });

// --- Lectura de los datos del molinete ---

test('sentidoDeLector toma el sufijo -In / -Out o -Entrada / -Salida del reader_name', () => {
    assert.equal(sentidoDeLector('10.255.255.249-1-In'), 'entrada');
    assert.equal(sentidoDeLector('10.255.255.252-2-Out'), 'salida');
    assert.equal(sentidoDeLector('10.255.255.249-1-Entrada'), 'entrada');
    assert.equal(sentidoDeLector('10.255.255.252-2-Salida'), 'salida');
    assert.equal(sentidoDeLector('Other'), 'desconocido');
    assert.equal(sentidoDeLector(null), 'desconocido');
});

test('departamentosDe normaliza la lista del parámetro y cae a los de defecto si está vacía', () => {
    assert.deepEqual(departamentosDe('staff, Administrativo ,TECNOLOGIA'), ['STAFF', 'ADMINISTRATIVO', 'TECNOLOGIA']);
    assert.deepEqual(departamentosDe(''), ['STAFF', 'ADMINISTRATIVO', 'TECNOLOGIA']);
    assert.deepEqual(departamentosDe(undefined), ['STAFF', 'ADMINISTRATIVO', 'TECNOLOGIA']);
});

test('la hora del molinete (Bogotá, sin zona) se convierte a UTC y de vuelta', () => {
    const instante = textoBogotaAInstante('2026-11-03 11:12:58');
    assert.equal(instante.toISOString(), '2026-11-03T16:12:58.000Z');
    assert.equal(instanteATextoBogota(instante), '2026-11-03 11:12:58.000');
    assert.equal(textoBogotaAInstante('2026-11-03 11:12:58.387').toISOString(), '2026-11-03T16:12:58.387Z');
    assert.equal(textoBogotaAInstante('03/11/2026 11:12'), null);
});

// --- Decisión por marcación ---

test('la primera marcación del día es la entrada, por cualquier lector', () => {
    assert.deepEqual(decidir([], '07:55:00', 'entrada'), { accion: 'entrada', eventos: ['entrada'], motivo: null });
    // La primera marcación real de la persona de STAFF revisada fue por un lector de salida.
    assert.deepEqual(decidir([], '06:34:07', 'salida'), { accion: 'entrada', eventos: ['entrada'], motivo: null });
});

test('una marcación anterior a la entrada registrada (equipo que entregó tarde) la adelanta', () => {
    const r = decidir([ev('entrada', '08:10:00')], '07:58:00', 'entrada');
    assert.equal(r.accion, 'entrada');
});

test('las marcaciones intermedias son cruces: no producen eventos ni descuentan', () => {
    const eventos = [ev('entrada', '07:55:00')];
    assert.deepEqual(decidir(eventos, '10:30:00', 'salida'), { accion: 'cruce', eventos: [], motivo: null });
    assert.deepEqual(decidir(eventos, '10:46:00', 'entrada'), { accion: 'cruce', eventos: [], motivo: null });
    // Una salida antes de la ventana (16:50) sigue siendo cruce.
    assert.equal(decidir(eventos, '16:49:59', 'salida').accion, 'cruce');
});

test('una salida por lector de salida desde la ventana de salida cierra la jornada', () => {
    const eventos = [ev('entrada', '07:55:00')];
    assert.deepEqual(decidir(eventos, '16:50:00', 'salida'), { accion: 'salida', eventos: ['salida'], motivo: null });
    assert.deepEqual(decidir(eventos, '17:20:00', 'salida'), { accion: 'salida', eventos: ['salida'], motivo: null });
    // Por un lector de entrada no cierra.
    assert.equal(decidir(eventos, '17:20:00', 'entrada').accion, 'cruce');
});

test('sin horario o en día de descanso la salida no se cierra en vivo: la pone el cierre del día', () => {
    const eventos = [ev('entrada', '07:55:00')];
    assert.equal(decidir(eventos, '18:00:00', 'salida', { horario: null }).accion, 'cruce');
    assert.equal(decidir(eventos, '18:00:00', 'salida', { horario: { ...HORARIO, es_descanso: 1 } }).accion, 'cruce');
});

test('después de la salida se ignora, salvo en la franja de una hora extra aprobada', () => {
    const cerrada = [ev('entrada', '07:55:00'), ev('salida', '17:05:00')];
    assert.deepEqual(decidir(cerrada, '19:00:00', 'entrada'), { accion: null, eventos: [], motivo: 'jornada_finalizada' });

    const horasExtraAprobadas = [{ hora_inicio: '18:00:00', hora_fin: '20:00:00' }];
    assert.deepEqual(
        decidir(cerrada, '18:02:00', 'entrada', { horasExtraAprobadas }),
        { accion: 'entrada_extra', eventos: ['inicio_extra'], motivo: null }
    );
    const enExtra = [...cerrada, ev('inicio_extra', '18:02:00')];
    assert.equal(decidir(enExtra, '19:00:00', 'entrada', { horasExtraAprobadas }).accion, 'cruce');
    assert.deepEqual(
        decidir(enExtra, '20:01:00', 'salida', { horasExtraAprobadas }),
        { accion: 'fin_extra', eventos: ['fin_extra'], motivo: null }
    );
});

test('los cruces intermedios no descuentan tiempo trabajado', () => {
    // Solo entrada y salida llegan a jornada_evento; el cálculo da el día completo.
    const eventos = [ev('entrada', '08:00:00'), ev('salida', '17:00:00')];
    const estado = calcularJornada(eventos, HORARIO, h('20:00:00'), [], PARAMETROS);
    assert.equal(estado.minutosTrabajados, 9 * 60);
    assert.equal(estado.minutosTarde, 0);
});

// --- Cierre del día y resumen ---

test('salidaDeCierre toma la última marcación válida posterior a la entrada', () => {
    const marcaciones = [
        { ocurrido_en: h('08:00:00'), resultado: 'registrado' },
        { ocurrido_en: h('12:00:00'), resultado: 'registrado' },
        { ocurrido_en: h('15:30:00'), resultado: 'registrado' },
        { ocurrido_en: h('16:00:00'), resultado: 'rechazado' }
    ];
    assert.deepEqual(salidaDeCierre(marcaciones, h('08:00:00')), h('15:30:00'));
    assert.equal(salidaDeCierre([{ ocurrido_en: h('08:00:00'), resultado: 'registrado' }], h('08:00:00')), null);
});

test('resumenDelDia cuenta las marcaciones, los cruces y el último sentido', () => {
    const r = resumenDelDia([
        { ocurrido_en: 'a', sentido: 'entrada', accion: 'entrada', resultado: 'registrado' },
        { ocurrido_en: 'b', sentido: 'salida', accion: 'cruce', resultado: 'registrado' },
        { ocurrido_en: 'c', sentido: 'entrada', accion: 'cruce', resultado: 'registrado' },
        { ocurrido_en: 'd', sentido: 'salida', accion: 'salida', resultado: 'registrado' },
        { ocurrido_en: 'e', sentido: 'entrada', accion: null, resultado: 'rechazado' }
    ]);
    assert.deepEqual(r, {
        total: 4,
        cruces_intermedios: 2,
        primera: 'a',
        ultima: { ocurrido_en: 'd', sentido: 'salida' },
        entradas: 2,
        salidas: 2
    });
    assert.equal(resumenDelDia([]), null);
});

// --- Áreas que se aceptan por persona (asistencia.md §112) ---
const {
    areasDeLectura,
    tratamientoPorArea,
    aceptarPorFicha,
    departamentosPorPersonaDe
} = require('../../domain/asistencia/molinete');

const P_AREAS = { molinete_departamentos: 'STAFF,ADMINISTRATIVO,TECNOLOGIA' };

test('se leen las áreas de staff y las de por persona, sin repetir', () => {
    const areas = areasDeLectura({ ...P_AREAS, molinete_departamentos_por_persona: 'AGENTES CLARO, staff' });
    assert.deepEqual(areas, ['STAFF', 'ADMINISTRATIVO', 'TECNOLOGIA', 'AGENTES CLARO']);
});

test('sin parámetro, por persona trae SERVGENERALES y AGENTES CLARO; con "-" ninguna', () => {
    assert.ok(departamentosPorPersonaDe(undefined).includes('SERVGENERALES'));
    assert.ok(departamentosPorPersonaDe('').includes('AGENTES CLARO'));
    assert.ok(departamentosPorPersonaDe(undefined).includes('VISITANTES')); // §150
    assert.deepEqual(departamentosPorPersonaDe('-'), []);
});

test('el área decide si se procesa, se mira la ficha o se descarta', () => {
    assert.equal(tratamientoPorArea(' staff ', P_AREAS), 'procesar');
    assert.equal(tratamientoPorArea('AGENTES CLARO', P_AREAS), 'por_persona');
    assert.equal(tratamientoPorArea('SERVGENERALES', P_AREAS), 'por_persona');
    assert.equal(tratamientoPorArea('CASINO', P_AREAS), 'descartar');
    assert.equal(tratamientoPorArea(null, P_AREAS), 'descartar');
});

test('en un área por persona entra el staff y no el agente', () => {
    // Mayra: jefe de operaciones en AGENTES CLARO; Maritza: servicios generales.
    assert.equal(aceptarPorFicha({ cargo: 'JEFE DE OPERACIONES', centro_costo: 'DIRECCION OPERATIVA' }), true);
    assert.equal(aceptarPorFicha({ cargo: 'AUXILIAR DE SERVICIOS GENERALES', centro_costo: 'ADMINISTRATIVO' }), true);
    assert.equal(aceptarPorFicha({ cargo: 'AGENTE', centro_costo: 'CLARO HOGAR' }), false);
    assert.equal(aceptarPorFicha({ cargo: 'COORDINADOR', centro_costo: 'CLARO HOGAR' }), true); // §156: biométrico
    assert.equal(aceptarPorFicha(null), false);
});

test('jornada cerrada: una marcación anterior a la entrada es la entrada real del día (§139.1)', () => {
    const cerrada = [ev('entrada', '13:37:00'), ev('salida', '17:05:00')];
    assert.deepEqual(decidir(cerrada, '07:55:00', 'entrada'), { accion: 'entrada', eventos: ['entrada'], motivo: null });
    assert.deepEqual(decidir(cerrada, '14:00:00', 'entrada'), { accion: null, eventos: [], motivo: 'jornada_finalizada' });
});

// §150: VISITANTES se lee por persona y dispara la alerta de área de Workforce.
const { departamentosAlertaDe, alertasDeArea: alertasArea } = require('../../domain/asistencia/molinete');

test('VISITANTES e INFRAESTRUCTURA se leen por persona (§150)', () => {
    assert.equal(tratamientoPorArea('visitantes', P_AREAS), 'por_persona');
    assert.equal(tratamientoPorArea('INFRAESTRUCTURA', P_AREAS), 'por_persona');
    assert.deepEqual(departamentosAlertaDe(undefined), ['VISITANTES']);
    assert.deepEqual(departamentosAlertaDe('-'), []);
});

test('alerta de área: solo quien sigue marcando en el área de alerta (§150)', () => {
    const t = (h) => new Date(`2026-12-16T${h}:00Z`);
    const enAlerta = [
        { users_company_id: 1, departamento: 'VISITANTES', fecha: '2026-12-15', ocurrido_en: t('13:00') },
        { users_company_id: 1, departamento: 'visitantes ', fecha: '2026-12-16', ocurrido_en: t('14:00') },
        { users_company_id: 2, departamento: 'VISITANTES', fecha: '2026-12-15', ocurrido_en: t('10:00') }
    ];
    const ultimas = new Map([
        [1, { departamento: 'VISITANTES' }],
        [2, { departamento: 'AGENTES CLARO' }] // ya la movieron en ZKBio
    ]);
    const r = alertasArea(enAlerta, ultimas, ['VISITANTES']);
    assert.equal(r.length, 1);
    assert.deepEqual(r[0], { users_company_id: 1, departamento: 'VISITANTES', marcaciones: 2, dias: 2, primera: t('13:00'), ultima: t('14:00') });
});

test('estado biométrico: último departamento, otros, días y sin marcaciones (§151)', () => {
    const { estadoBiometrico } = require('../../domain/asistencia/molinete');
    const t = (d, h) => new Date(`2026-12-${d}T${h}:00Z`);
    const marcaciones = [
        { users_company_id: 1, departamento: 'FORMACION', fecha: '2026-12-15', ocurrido_en: t(15, '13:00') },
        { users_company_id: 1, departamento: 'VISITANTES', fecha: '2026-12-16', ocurrido_en: t(16, '13:00') },
        { users_company_id: 1, departamento: 'visitantes', fecha: '2026-12-16', ocurrido_en: t(16, '23:00') },
        { users_company_id: 2, departamento: 'AGENTES CLARO', fecha: '2026-12-16', ocurrido_en: t(16, '12:00') }
    ];
    const [a, b, c] = estadoBiometrico([1, 2, 3], marcaciones, ['VISITANTES']);
    const { usuarios, duplicado, ...resto } = a;
    assert.deepEqual(resto, { users_company_id: 1, estado: 'errado', departamento: 'VISITANTES', otros_departamentos: ['FORMACION'], marcaciones: 3, dias: 2, ultima: t(16, '23:00') });
    assert.equal(duplicado, false);
    assert.equal(usuarios.length, 1);
    assert.equal(b.estado, 'ok');
    assert.equal(b.departamento, 'AGENTES CLARO');
    assert.equal(c.estado, 'sin_marcaciones');
});

test('estado biométrico: dos usuarios (pin) en ZKBio = duplicado, el más reciente primero (§153)', () => {
    const { estadoBiometrico } = require('../../domain/asistencia/molinete');
    const t = (d, h) => new Date(`2026-12-${d}T${h}:00Z`);
    const [a] = estadoBiometrico([1], [
        { users_company_id: 1, pin: '21786', departamento: 'VISITANTES', fecha: '2026-12-16', ocurrido_en: t(16, '13:54') },
        { users_company_id: 1, pin: '21786', departamento: 'VISITANTES', fecha: '2026-12-16', ocurrido_en: t(16, '23:25') },
        { users_company_id: 1, pin: '21878', departamento: 'FORMACION', fecha: '2026-12-17', ocurrido_en: t(17, '13:52') }
    ], ['VISITANTES']);
    assert.equal(a.duplicado, true);
    assert.deepEqual(a.usuarios, [
        { pin: '21878', departamento: 'FORMACION', marcaciones: 1, ultima: t(17, '13:52') },
        { pin: '21786', departamento: 'VISITANTES', marcaciones: 2, ultima: t(16, '23:25') }
    ]);
    assert.equal(a.estado, 'ok'); // su última marcación fue en FORMACION
});

test('biométrico de días pasados: cédulas en ZKBio, lecturas por grupos y filtro por día (§155)', () => {
    const { cedulasEnZkbio, lecturasDeDias, marcacionesDeLosDias } = require('../../domain/asistencia/molinete');
    assert.deepEqual(cedulasEnZkbio('1007278583'), ['1007278583']);
    assert.deepEqual(cedulasEnZkbio('6006776237'), ['6006776237', '6776237']);
    assert.deepEqual(cedulasEnZkbio(null), []);

    const cedulaDe = new Map([[1, '111'], [2, '6006776237'], [3, '333'], [4, null]]);
    const dias = [
        { empleadoId: 1, fecha: '2026-12-02' }, { empleadoId: 1, fecha: '2026-12-05' },
        { empleadoId: 2, fecha: '2026-11-20' }, { empleadoId: 3, fecha: '2026-12-10' },
        { empleadoId: 4, fecha: '2026-12-01' }
    ];
    assert.deepEqual(lecturasDeDias(dias, cedulaDe, 2), [
        { cedulas: ['6006776237', '6776237', '111'], desde: '2026-11-20 00:00:00', hasta: '2026-12-06 00:00:00', personas: 2 },
        { cedulas: ['333'], desde: '2026-12-10 00:00:00', hasta: '2026-12-11 00:00:00', personas: 1 }
    ]);
    assert.deepEqual(lecturasDeDias([{ empleadoId: 1, fecha: '2026-12-31' }], cedulaDe)[0].hasta, '2027-01-01 00:00:00');

    const filas = [
        { cedula: '111', event_time: '2026-12-02 08:00:00' },
        { cedula: '111', event_time: '2026-12-03 08:00:00' },
        { cedula: '6776237', event_time: '2026-11-20 07:00:00' },
        { cedula: '999', event_time: '2026-12-02 08:00:00' }
    ];
    const diasPorCedula = new Map([['111', new Set(['2026-12-02'])], ['6776237', new Set(['2026-11-20'])]]);
    assert.deepEqual(marcacionesDeLosDias(filas, diasPorCedula).map((f) => `${f.cedula} ${f.event_time.slice(0, 10)}`), ['111 2026-12-02', '6776237 2026-11-20']);
});
