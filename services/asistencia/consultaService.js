const jornadaRepo = require('../../repositories/asistencia/jornadaRepository');
const eventoRepo = require('../../repositories/asistencia/jornadaEventoRepository');
const horarioRepo = require('../../repositories/asistencia/horarioAsignadoRepository');
const empleadoRepo = require('../../repositories/asistencia/empleadoRepository');
const horaExtraRepo = require('../../repositories/asistencia/horaExtraRepository');
const parametroRepo = require('../../repositories/asistencia/parametroRepository');
const { calcularJornada } = require('../../domain/asistencia');
const { resumenHoraExtra } = require('../../domain/asistencia/resumenHoraExtra');
const { fechaLaboral } = require('../../utils/fechaBogota');
const { usaAsislock } = require('../../domain/asistencia/fuenteMarcaje');
const { NoEncontradoError, ReglaAsistenciaError } = require('../../errors/AppError');
const cierreService = require('./cierreService');
const asislockVista = require('./asislockVista');
const molineteVista = require('./molineteVista');
const novedadAsistenciaVista = require('./novedadAsistenciaVista');
const novedadEquipoRepo = require('../../repositories/asistencia/novedadEquipoRepository');
const solicitudCambioTurnoRepo = require('../../repositories/asistencia/solicitudCambioTurnoRepository');
const { armarCalendario } = require('../../domain/asistencia/miCalendario');

function requireUsersCompanyId(usersCompanyId) {
    if (!usersCompanyId) throw new NoEncontradoError('Tu usuario no está vinculado a una ficha de RRHH');
}

function rangoSemanaActual() {
    const hoy = fechaLaboral(new Date());
    const fecha = new Date(`${hoy}T00:00:00Z`);
    const diaSemana = fecha.getUTCDay(); // 0 = domingo
    const offsetLunes = diaSemana === 0 ? 6 : diaSemana - 1;
    const lunes = new Date(fecha);
    lunes.setUTCDate(fecha.getUTCDate() - offsetLunes);
    const domingo = new Date(lunes);
    domingo.setUTCDate(lunes.getUTCDate() + 6);
    return { desde: lunes.toISOString().slice(0, 10), hasta: domingo.toISOString().slice(0, 10) };
}

// Quien no marca por AsisLock (staff: jefes, directores, administrativos, tecnología…, §121 con la regla de §83):
// Mi jornada no le muestra baño, break, almuerzo ni capacitación y el servidor no le deja iniciar pausas. Se decide
// por cargo y centro de costo de su ficha; si hoy tiene registros de AsisLock, sí los ve.
async function soloMolinete(usersCompanyId, fecha) {
    const [ficha, origenesHoy] = await Promise.all([
        empleadoRepo.findActivo(usersCompanyId),
        eventoRepo.origenesDesde(usersCompanyId, fecha)
    ]);
    if (!ficha) return false;
    return !usaAsislock({ cargo: ficha.cargo, centroCosto: ficha.centro_costo, tieneAsislockHoy: origenesHoy.includes('asislock') });
}

async function estadoDeHoy(usersCompanyId) {
    requireUsersCompanyId(usersCompanyId);
    const ahora = new Date();
    const fecha = fechaLaboral(ahora);

    const jornada = await jornadaRepo.findPorFecha(usersCompanyId, fecha);
    const eventos = jornada ? await eventoRepo.findByJornada(jornada.idjornada) : [];
    const horario = await horarioRepo.findByEmpleadoYFecha(usersCompanyId, fecha);
    const horasExtraAprobadas = await horaExtraRepo.findAprobadasPorEmpleadoYFecha(usersCompanyId, fecha);
    const parametros = await parametroRepo.obtener();

    const estado = calcularJornada(eventos, horario, ahora, horasExtraAprobadas, parametros);
    const entrada = eventos.find((e) => e.tipo === 'entrada');
    const { resumen: asislockResumen } = await asislockVista.delDia(usersCompanyId, fecha);
    const esSoloMolinete = await soloMolinete(usersCompanyId, fecha);

    return {
        jornada_id: jornada?.idjornada ?? null,
        fecha,
        estado: estado.estado,
        servidor_ahora: ahora.toISOString(),
        horario: horario ? {
            plantilla: horario.plantilla,
            hora_entrada: horario.hora_entrada,
            hora_salida: horario.hora_salida,
            hora_almuerzo_inicio: horario.hora_almuerzo_inicio,
            minutos_almuerzo: horario.minutos_almuerzo
        } : null,
        hora_entrada_real: entrada ? entrada.ocurrido_en.toISOString() : null,
        minutos_tarde: estado.minutosTarde,
        segundos_tarde: estado.segundosTarde,
        minutos_trabajados: estado.minutosTrabajados,
        segundos_trabajados: estado.segundosTrabajados,
        segundos_en_jornada: estado.segundosEnJornada,
        cuenta_jornada: estado.cuentaJornada,
        cuenta_tiempo: estado.cuentaTiempo,
        minutos_pausa_bano: estado.minutosPausaBano,
        minutos_pausa_almuerzo: estado.minutosPausaAlmuerzo,
        minutos_break: estado.minutosBreak,
        minutos_capacitacion: estado.minutosCapacitacion,
        minutos_desconexion: estado.minutosDesconexion,
        pausa_activa: estado.pausaActiva,
        desconexion_activa: estado.desconexionActiva,
        minutos_extra: estado.minutosExtra,
        puede_marcar_salida: estado.puedeMarcarSalida,
        segundos_para_habilitar_salida: estado.segundosParaHabilitarSalida,
        alertas: estado.alertas,
        asislock: asislockResumen,
        solo_molinete: esSoloMolinete
    };
}

// Los turnos del agente con el centro de costo y la campaña de su contrato: los horarios se
// definen por centro de costo (§45-§46).
async function miHorario({ usersCompanyId, desde, hasta }) {
    requireUsersCompanyId(usersCompanyId);
    const rango = desde && hasta ? { desde, hasta } : rangoSemanaActual();
    const [empleado, horarios] = await Promise.all([
        empleadoRepo.findActivo(usersCompanyId),
        horarioRepo.findRango(usersCompanyId, rango.desde, rango.hasta)
    ]);
    return { campania: empleado?.campania ?? null, centro_costo: empleado?.centro_costo ?? null, horarios };
}

// Calendario de Mi jornada → Estadísticas (§120): horario, novedad de RRHH y novedades de asistencia por día.
const MAX_DIAS_CALENDARIO = 62;
async function miCalendario({ usersCompanyId, desde, hasta }) {
    requireUsersCompanyId(usersCompanyId);
    const rango = desde && hasta ? { desde, hasta } : rangoSemanaActual();
    const dias = (Date.parse(rango.hasta) - Date.parse(rango.desde)) / 86400000;
    if (!(dias >= 0) || dias > MAX_DIAS_CALENDARIO) {
        throw new ReglaAsistenciaError(`El rango del calendario debe ir de desde a hasta y no pasar de ${MAX_DIAS_CALENDARIO} días`);
    }
    const [horarios, novedades, solicitudes] = await Promise.all([
        horarioRepo.findRango(usersCompanyId, rango.desde, rango.hasta),
        novedadEquipoRepo.vigentesDe([usersCompanyId], rango.desde, rango.hasta),
        solicitudCambioTurnoRepo.findDiasEntre([usersCompanyId], rango.desde, rango.hasta)
    ]);
    return { desde: rango.desde, hasta: rango.hasta, dias: armarCalendario({ ...rango, horarios, novedades, solicitudes }) };
}

async function trazabilidad({ usersCompanyId, fecha }) {
    requireUsersCompanyId(usersCompanyId);
    await cierreService.normalizarSiEsPasada(usersCompanyId, fecha, new Date());

    const jornada = await jornadaRepo.findPorFecha(usersCompanyId, fecha);
    if (!jornada) throw new NoEncontradoError('No hay jornada registrada para esa fecha');

    const eventos = await eventoRepo.findByJornada(jornada.idjornada);
    const horario = await horarioRepo.findByEmpleadoYFecha(usersCompanyId, fecha);
    const horasExtraAprobadas = await horaExtraRepo.findAprobadasPorEmpleadoYFecha(usersCompanyId, fecha);
    const parametros = await parametroRepo.obtener();

    const ahora = new Date();
    const estado = calcularJornada(eventos, horario, ahora, horasExtraAprobadas, parametros);

    // Relato de la hora extra del día (franja aprobada, ingreso real, desborde). §34 fase 2.
    const tramosFilas = await horaExtraRepo.findTramosPorHorasExtra(horasExtraAprobadas.map((h) => h.idhora_extra));
    const tramosPorHe = {};
    for (const t of tramosFilas) (tramosPorHe[t.idhora_extra] ||= []).push({ clase: t.clase, minutos: t.minutos });
    const horaExtra = resumenHoraExtra({ eventos, horario, horasExtraAprobadas, tramosPorHe, fecha, ahora });

    return {
        fecha,
        jornada: { ...jornada, ...estado },
        hora_extra: horaExtra,
        asislock: await asislockVista.delDia(usersCompanyId, fecha),
        molinete: await molineteVista.delDia(usersCompanyId, fecha),
        novedades_asistencia: await novedadAsistenciaVista.delDia(usersCompanyId, fecha),
        eventos: eventos.map((e) => ({
            tipo: e.tipo,
            ocurrido_en: e.ocurrido_en.toISOString(),
            origen: e.origen,
            nota: e.nota
        }))
    };
}

async function misJornadas({ usersCompanyId, desde, hasta }) {
    requireUsersCompanyId(usersCompanyId);
    const rango = desde && hasta ? { desde, hasta } : rangoSemanaActual();
    await cierreService.normalizarRangoSiEsPasado(usersCompanyId, rango.desde, rango.hasta, new Date());
    return jornadaRepo.findRango(usersCompanyId, rango.desde, rango.hasta);
}

async function misEstadisticas({ usersCompanyId, desde, hasta }) {
    requireUsersCompanyId(usersCompanyId);
    await cierreService.normalizarRangoSiEsPasado(usersCompanyId, desde, hasta, new Date());

    const jornadas = await jornadaRepo.findRango(usersCompanyId, desde, hasta);

    const diasTrabajados = jornadas.filter((j) => j.estado !== 'pendiente' && j.estado !== 'ausente').length;
    const ausencias = jornadas.filter((j) => j.estado === 'ausente').length;
    const diasPuntuales = jornadas.filter((j) => j.minutos_tarde === 0 && j.estado !== 'pendiente' && j.estado !== 'ausente').length;

    return {
        desde,
        hasta,
        dias_trabajados: diasTrabajados,
        ausencias,
        dias_puntuales: diasPuntuales,
        porcentaje_puntualidad: diasTrabajados > 0 ? Math.round((diasPuntuales / diasTrabajados) * 100) : null,
        minutos_tarde_acumulados: jornadas.reduce((acc, j) => acc + j.minutos_tarde, 0),
        segundos_tarde_acumulados: jornadas.reduce((acc, j) => acc + (Number(j.segundos_tarde) || 0), 0),
        minutos_trabajados_acumulados: jornadas.reduce((acc, j) => acc + j.minutos_trabajados, 0),
        minutos_extra_acumulados: jornadas.reduce((acc, j) => acc + j.minutos_extra, 0)
    };
}

module.exports = { soloMolinete, miCalendario, estadoDeHoy, miHorario, trazabilidad, misJornadas, misEstadisticas };
