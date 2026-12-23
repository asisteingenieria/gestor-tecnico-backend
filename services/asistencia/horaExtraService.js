const db = require('../../config/db');
const cumplimiento = require('../../domain/asistencia/cumplimientoHoraExtra');
const horaExtraRepo = require('../../repositories/asistencia/horaExtraRepository');
const equipoRepo = require('../../repositories/asistencia/equipoRepository');
const horarioAsignadoRepo = require('../../repositories/asistencia/horarioAsignadoRepository');
const festivoRepo = require('../../repositories/asistencia/festivoRepository');
const ventanaNocturnaRepo = require('../../repositories/asistencia/ventanaNocturnaRepository');
const notificacionRepo = require('../../repositories/asistencia/notificacionAsistenciaRepository');
const notificacionAsistenciaService = require('./notificacionAsistenciaService');
const notificacionService = require('./notificacionService');
const jornadaRepo = require('../../repositories/asistencia/jornadaRepository');
const { calcularEstadoConDatos, construirTotales } = require('./jornadaCalculo');
const { clasificarHoraExtra, totalMinutos, claseDominante } = require('../../domain/asistencia/clasificarHoraExtra');
const { CLASES } = require('../../domain/asistencia/reporteHorasExtra');
const { aprobadorHoraExtra, autoapruebaHorasExtra, mensajesHoraExtra } = require('../../domain/asistencia/aprobacionJerarquica');
const parametroRepo = require('../../repositories/asistencia/parametroRepository');
const { sumarDias, normalizarFecha } = require('../../utils/fechaBogota');
const { NoAutorizadoError, NoEncontradoError, ConflictoJornadaError, ValidacionError } = require('../../errors/AppError');

// Horas extra (asistencia.md §32, flujo de §51): el jefe de operaciones las solicita por su personal
// —el empleado ya no las pide— y las aprueba su director, quien gestiona la asistencia del jefe. Las
// del flujo anterior (sin aprobador) las sigue resolviendo quien gestiona al empleado.

function requireUsersCompanyId(usersCompanyId) {
    if (!usersCompanyId) throw new NoEncontradoError('Tu usuario no está vinculado a una ficha de RRHH');
}

// Festivo del negocio: festivo nacional (tabla) o domingo (día de la semana, en UTC para no derivar).
function esDomingo(fecha) {
    return new Date(`${fecha}T00:00:00Z`).getUTCDay() === 0;
}

// Clasifica la franja solicitada en tramos, resolviendo antes el turno, los festivos y la ventana
// nocturna vigente. Puro cálculo del dominio con los datos ya leídos de la BD.
async function calcularTramos(usersCompanyId, fecha, horaInicio, horaFin, conn = db) {
    const siguiente = sumarDias(fecha, 1);
    const [turno, festivos, ventanaNocturna, parametros] = await Promise.all([
        horarioAsignadoRepo.findByEmpleadoYFecha(usersCompanyId, fecha, conn),
        festivoRepo.sonFestivos([fecha, siguiente], conn),
        ventanaNocturnaRepo.vigenteEn(fecha, conn),
        parametroRepo.obtener()
    ]);
    if (!ventanaNocturna) throw new ValidacionError('No hay una ventana nocturna configurada para esa fecha');
    // §173: desde el parámetro recargo_nocturno_desde, la noche de domingo o festivo fuera del turno es HEN-F.
    const inicioNoche = String(parametros.recargo_nocturno_desde ?? '').trim();
    return clasificarHoraExtra({
        inicio: horaInicio,
        fin: horaFin,
        turno: turno ? { entrada: turno.hora_entrada, salida: turno.hora_salida, esDescanso: !!turno.es_descanso } : null,
        dia0EsFestivo: festivos.has(fecha) || esDomingo(fecha),
        dia1EsFestivo: festivos.has(siguiente) || esDomingo(siguiente),
        ventanaNocturna,
        nocheFestiva: /^\d{4}-\d{2}-\d{2}$/.test(inicioNoche) && normalizarFecha(fecha) >= inicioNoche
    });
}

// Normaliza y valida los tramos que manda el director al aprobar (ajuste manual): una fila por clase
// válida, con minutos enteros positivos; si repite una clase, se suman.
function normalizarTramos(tramos) {
    const porClase = new Map();
    for (const t of tramos || []) {
        const minutos = Math.round(Number(t.minutos) || 0);
        if (!CLASES.includes(t.clase) || minutos <= 0) continue;
        porClase.set(t.clase, (porClase.get(t.clase) || 0) + minutos);
    }
    return CLASES.filter((c) => porClase.has(c)).map((c) => ({ clase: c, minutos: porClase.get(c) }));
}

// Adjunta a cada hora extra sus tramos (clasificación), en una sola consulta.
async function adjuntarTramos(filas) {
    const ids = filas.map((f) => f.idhora_extra);
    const tramos = await horaExtraRepo.findTramosPorHorasExtra(ids);
    const porId = new Map();
    for (const t of tramos) {
        if (!porId.has(t.idhora_extra)) porId.set(t.idhora_extra, []);
        porId.get(t.idhora_extra).push({ clase: t.clase, minutos: t.minutos });
    }
    const jornadas = await horaExtraRepo.jornadasDe(filas.filter((f) => f.estado === 'aprobada').map((f) => f.idhora_extra));
    const ahora = new Date();
    const minimo = Number((await parametroRepo.obtener()).minutos_minimos_hora_extra);
    const opciones = { minimoMinutos: Number.isFinite(minimo) && minimo > 0 ? minimo : cumplimiento.MINIMO_HORA_POR_DEFECTO };
    return filas.map((f) => ({ ...f, tramos: porId.get(f.idhora_extra) || [], ...cumplimientoDe(f, jornadas.get(f.idhora_extra) ?? null, ahora, opciones) }));
}

const fechaTexto = (fecha) => (fecha instanceof Date ? fecha.toISOString().slice(0, 10) : String(fecha).slice(0, 10));

// Para los filtros de "Horas extra" (§113.1): la categoría (pendiente, por_cumplir, cumplida, no_cumplida,
// rechazada, cancelada) y, de las aprobadas, cuánto se cumplió y el último registro del día.
function cumplimientoDe(f, jornada, ahora, opciones) {
    if (f.estado !== 'aprobada') return { categoria: cumplimiento.categoriaDe(f.estado), cumplimiento: null };
    const r = cumplimiento.evaluarCumplimiento({ ...f, fecha: fechaTexto(f.fecha) }, jornada, ahora, opciones);
    return {
        categoria: cumplimiento.categoriaDe(f.estado, r.estado),
        cumplimiento: { estado: r.estado, minutos_cumplidos: r.minutos_cumplidos, minutos_pagados: r.minutos_pagados, ultimo_registro: r.ultimo_registro, ultimo_origen: r.ultimo_origen }
    };
}

// Solo a la gente que el jefe gestiona directamente (una consulta para todos).
async function assertEquipoDirecto(jefeUsersCompanyId, empleados, conn = db) {
    const ids = [...new Set(empleados.map(Number))];
    if (ids.length === 0) throw new ValidacionError('Elija al menos un empleado');
    // Director o cédula autorizada (§148): todo su árbol. Los demás, solo la gente que gestionan.
    const aCargo = new Set(await creaHorasExtraAprobadas(jefeUsersCompanyId, conn)
        ? await equipoRepo.idsDelArbol(jefeUsersCompanyId, conn)
        : await equipoRepo.subordinadosDe(jefeUsersCompanyId, ids, conn));
    if (ids.some((id) => !aCargo.has(id))) throw new NoAutorizadoError('El empleado no está a su cargo');
    return ids;
}

/**
 * A quién le puede pedir horas extra esta ficha (formulario y Excel, §148). Un jefe: la gente que gestiona; su director
 * las aprueba. Quien crea horas extra que nacen aprobadas —director por cargo o cédula autorizada (§94, §113.2)—: todo
 * su árbol, la misma gente que ve en Equipo y cuyas horas extra ya aprueba (caso Santiago Nuncira, que en el cargue
 * masivo solo veía a los 12 que gestiona directamente y no al resto de sus centros de costo).
 */
async function equipoHorasExtraDe(jefeUsersCompanyId, conn = db) {
    return (await creaHorasExtraAprobadas(jefeUsersCompanyId, conn))
        ? equipoRepo.listaEmpleadosDelArbol(jefeUsersCompanyId, conn)
        : equipoRepo.listaEmpleadosACargo(jefeUsersCompanyId, conn);
}

// Quién aprueba lo que pide este jefe (§94): si es director (por cargo), él mismo y la solicitud nace
// aprobada; si no, su gestor (§51). Lo usan la pantalla y el Excel (§91).
/** ¿Las horas extra que crea esta ficha nacen aprobadas? Director (§94) o excepción por cédula (§113.2). */
async function creaHorasExtraAprobadas(usersCompanyId, conn = db) {
    const [cargo, cedula, params] = await Promise.all([
        equipoRepo.cargoDe(usersCompanyId, conn), equipoRepo.cedulaDe(usersCompanyId, conn), parametroRepo.obtener(conn)
    ]);
    return autoapruebaHorasExtra({ cargo, cedula, cedulasAutoaprobadas: params.horas_extra_autoaprobadas_cedulas });
}

async function aprobadorDeSolicitud(jefeUsersCompanyId, conn = db) {
    const [cargo, gestor, autoaprueba] = await Promise.all([
        equipoRepo.cargoDe(jefeUsersCompanyId, conn), equipoRepo.jefeAreaDe(jefeUsersCompanyId, conn), creaHorasExtraAprobadas(jefeUsersCompanyId, conn)
    ]);
    return aprobadorHoraExtra({ solicitanteId: jefeUsersCompanyId, cargoSolicitante: cargo, gestorDelSolicitanteId: gestor, autoaprueba });
}

const COMENTARIO_AUTOAPROBADA = 'Aprobada al crearla: la creó un director o un jefe autorizado';

// Aprueba, dentro de la transacción de quien la crea, una solicitud que pidió un director (§94): mismo
// camino que la aprobación del director (§88, recalcula la jornada del día) con la clasificación calculada.
// Devuelve el aviso al empleado ("Tienes horas extra aprobadas…"), o null si la solicitud no tiene franja.
async function aprobarAlSolicitar(idhoraExtra, tramos, aprobadoPor, conn) {
    const solicitud = await horaExtraRepo.findDetalle(idhoraExtra, conn);
    await aprobarEnConexion(solicitud, { ajuste: [], efectivos: tramos, comentario: COMENTARIO_AUTOAPROBADA, aprobadoPor }, conn);
    if (!solicitud.hora_inicio || !solicitud.hora_fin) return null;
    return {
        usersCompanyId: solicitud.users_company_id, tipo: 'hora_extra_aprobada', horaExtraId: idhoraExtra,
        mensaje: mensajesHoraExtra.paraEmpleado(normalizarFecha(solicitud.fecha), solicitud.hora_inicio, solicitud.hora_fin)
    };
}

// Después del commit: avisos en vivo y, si nacieron aprobadas, las pantallas de jornada de cada empleado.
function avisarDespuesDeSolicitar(notificaciones, autoaprobada, empleadosIds) {
    notificacionAsistenciaService.avisarEnVivo(notificaciones);
    if (!autoaprobada) return;
    for (const id of new Set(empleadosIds)) notificacionService.notificarCambioJornada(id, 'hora_extra_aprobada');
}

// Equipo del formulario "Solicitar horas extra" (§94): la gente que gestiona el jefe —la misma que valida
// `assertEquipoDirecto` y que trae la plantilla Excel—, con quién aprueba. Antes el formulario la pedía a
// /cambios-turno/empleados, que desde §86 es solo del coordinador y dejaba al jefe con "No se pudo cargar tu equipo".
async function equipoParaSolicitar({ jefeUsersCompanyId }) {
    requireUsersCompanyId(jefeUsersCompanyId);
    const [empleados, gestor, autoaprobada] = await Promise.all([
        equipoHorasExtraDe(jefeUsersCompanyId),
        equipoRepo.gestorConNombreDe(jefeUsersCompanyId),
        creaHorasExtraAprobadas(jefeUsersCompanyId)
    ]);
    const gestorValido = gestor?.gestor_id && gestor.gestor_id !== jefeUsersCompanyId;
    return empleados.map((e) => ({
        users_company_id: e.users_company_id,
        nombre: e.nombre_propio,
        cedula: e.numero_identificacion,
        cargo: e.cargo,
        campania: e.campania,
        centro_costo_id: e.centro_costo_id,
        centro_costo: e.centro_costo,
        // Director: él mismo aprueba (nace aprobada). Si no, su gestor; null = no tiene quién le apruebe.
        gestor_id: autoaprobada ? jefeUsersCompanyId : gestorValido ? gestor.gestor_id : null,
        gestor: autoaprobada ? null : gestorValido ? gestor.gestor : null,
        autoaprobada
    }));
}

// El jefe pide horas extra para uno o varios de su equipo, en la misma franja. Cada persona queda en
// su propia solicitud porque la clasificación depende de su turno de ese día.
async function solicitar({ jefeUsersCompanyId, empleados, fecha, horaInicio, horaFin, motivo, solicitadoPor }) {
    requireUsersCompanyId(jefeUsersCompanyId);
    const motivoLimpio = String(motivo || '').trim();
    if (!motivoLimpio) throw new ValidacionError('El motivo es obligatorio');
    const fechaStr = normalizarFecha(fecha);
    const ids = await assertEquipoDirecto(jefeUsersCompanyId, empleados);
    const { aprobadorId: aprobador, autoaprobada } = await aprobadorDeSolicitud(jefeUsersCompanyId);

    const clasificadas = await Promise.all(ids.map(async (id) => ({ id, tramos: await calcularTramos(id, fechaStr, horaInicio, horaFin) })));
    if (clasificadas.some((c) => totalMinutos(c.tramos) <= 0)) throw new ValidacionError('La franja de horas extra no suma tiempo');

    const conn = await db.getConnection();
    const creadas = [];
    let notificaciones;
    try {
        await conn.beginTransaction();
        for (const { id, tramos } of clasificadas) {
            const idhoraExtra = await horaExtraRepo.insertarSolicitud({
                usersCompanyId: id, fecha: fechaStr, horaInicio, horaFin, minutosEstimados: totalMinutos(tramos), clase: claseDominante(tramos),
                motivo: motivoLimpio, solicitadoPor, solicitanteUsersCompanyId: jefeUsersCompanyId, aprobadorUsersCompanyId: aprobador
            }, conn);
            await horaExtraRepo.insertarTramos(idhoraExtra, tramos, conn);
            const avisoEmpleado = autoaprobada ? await aprobarAlSolicitar(idhoraExtra, tramos, solicitadoPor, conn) : null;
            creadas.push({ ...(await horaExtraRepo.findDetalle(idhoraExtra, conn)), avisoEmpleado });
        }
        // El director no se avisa a sí mismo: el aviso va a cada empleado, ya aprobada (§94).
        notificaciones = autoaprobada
            ? creadas.map((c) => c.avisoEmpleado).filter(Boolean)
            : [{
                usersCompanyId: aprobador,
                tipo: 'hora_extra_solicitada',
                horaExtraId: creadas[0].idhora_extra,
                mensaje: mensajesHoraExtra.solicitada(creadas[0].solicitante, creadas.map((c) => c.empleado), fechaStr, horaInicio, horaFin)
            }];
        await notificacionRepo.insertarVarias(notificaciones, conn);
        await conn.commit();
    } catch (e) {
        await conn.rollback();
        throw e;
    } finally {
        conn.release();
    }
    avisarDespuesDeSolicitar(notificaciones, autoaprobada, ids);
    refrescarVista();
    return { success: true, ids: creadas.map((c) => c.idhora_extra), aprobador: creadas[0].aprobador, autoaprobada };
}

// El jefe ve antes de enviar cómo quedaría clasificada la franja para cada persona (sin guardar nada).
async function previsualizar({ jefeUsersCompanyId, empleados, fecha, horaInicio, horaFin }) {
    requireUsersCompanyId(jefeUsersCompanyId);
    const fechaStr = normalizarFecha(fecha);
    const ids = await assertEquipoDirecto(jefeUsersCompanyId, empleados);
    return Promise.all(ids.map(async (id) => {
        const tramos = await calcularTramos(id, fechaStr, horaInicio, horaFin);
        return { users_company_id: id, tramos, minutos: totalMinutos(tramos) };
    }));
}

// Las del empleado, solo para consultar: desde §51 no las pide él.
async function misHorasExtra({ usersCompanyId, estado }) {
    requireUsersCompanyId(usersCompanyId);
    const filas = await horaExtraRepo.findPorEmpleado(usersCompanyId, { estado });
    return adjuntarTramos(filas);
}

// Las que pidió este jefe y las de la gente que gestiona aunque las haya pedido otro (§113.1), con su estado.
async function misSolicitudes({ jefeUsersCompanyId, estado }) {
    requireUsersCompanyId(jefeUsersCompanyId);
    const equipo = (await equipoRepo.listaEmpleadosACargo(jefeUsersCompanyId)).map((e) => e.users_company_id);
    return adjuntarTramos(await horaExtraRepo.findPorSolicitante(jefeUsersCompanyId, { estado, equipo }));
}

// El coordinador (§147): las horas extra de su equipo y su centro de costo, las mismas personas de Equipo hoy, en solo
// consulta, con quién las pidió, quién las aprueba y su cumplimiento.
async function vistaEquipo({ usersCompanyId, estado }) {
    requireUsersCompanyId(usersCompanyId);
    const personas = await require('./equipoService').personasVistaEquipo(usersCompanyId);
    const ids = [...new Set(personas.map((e) => Number(e.users_company_id)))];
    return adjuntarTramos(await horaExtraRepo.findPorEmpleados(ids, { estado }));
}

async function bandeja({ directorUsersCompanyId, estado }) {
    requireUsersCompanyId(directorUsersCompanyId);
    const directos = await equipoRepo.listaEmpleadosACargo(directorUsersCompanyId);
    const filas = await horaExtraRepo.findBandeja(directorUsersCompanyId, directos.map((e) => e.users_company_id), { estado });
    return adjuntarTramos(filas);
}

// ¿Le toca a este director? La de otro responde 404, como en §25. Las del flujo anterior (sin
// aprobador) son de quien gestiona hoy al empleado.
async function solicitudParaResolver(directorUsersCompanyId, idhoraExtra) {
    const solicitud = await horaExtraRepo.findDetalle(idhoraExtra);
    if (!solicitud) throw new NoEncontradoError('Solicitud de hora extra no encontrada');
    if (solicitud.aprobador_users_company_id) {
        if (solicitud.aprobador_users_company_id !== directorUsersCompanyId) throw new NoEncontradoError('Solicitud de hora extra no encontrada');
    } else if (!(await equipoRepo.esSubordinado(directorUsersCompanyId, solicitud.users_company_id))) {
        throw new NoEncontradoError('Solicitud de hora extra no encontrada');
    }
    if (solicitud.estado !== 'pendiente') throw new ConflictoJornadaError(`La solicitud de hora extra ya está ${solicitud.estado}`);
    return solicitud;
}

// Avisos al resolver una del flujo nuevo: al jefe que la pidió y, si se aprobó, al empleado.
function avisosDeResolucion(solicitud, aprobada, motivo) {
    if (!solicitud.solicitante_users_company_id) return [];
    const fecha = normalizarFecha(solicitud.fecha);
    const base = { horaExtraId: solicitud.idhora_extra };
    const avisos = [{
        ...base,
        usersCompanyId: solicitud.solicitante_users_company_id,
        tipo: aprobada ? 'hora_extra_aprobada' : 'hora_extra_rechazada',
        mensaje: aprobada
            ? mensajesHoraExtra.aprobada(solicitud.empleado, fecha, solicitud.aprobador)
            : mensajesHoraExtra.rechazada(solicitud.empleado, fecha, solicitud.aprobador, motivo)
    }];
    if (aprobada && solicitud.hora_inicio && solicitud.hora_fin) {
        avisos.push({
            ...base, usersCompanyId: solicitud.users_company_id, tipo: 'hora_extra_aprobada',
            mensaje: mensajesHoraExtra.paraEmpleado(fecha, solicitud.hora_inicio, solicitud.hora_fin)
        });
    }
    return avisos;
}

// Al aprobar, la jornada de ese día cuenta la hora extra (§88): se recalculan sus totales guardados
// (`minutos_extra`, que leen estadísticas, histórico y financiera) aunque la jornada ya esté cerrada, y la alerta
// "Hora extra sin aprobar" desaparece. Una ausencia no tiene eventos y se queda como está (§77). Devuelve si recalculó.
async function recalcularJornadaDe(usersCompanyId, fecha, conn) {
    const jornada = await jornadaRepo.findPorFecha(usersCompanyId, fecha, conn);
    if (!jornada || jornada.estado === 'ausente') return false;
    const { estadoCalculado, eventos } = await calcularEstadoConDatos(usersCompanyId, fecha, jornada.idjornada, new Date(), conn);
    await jornadaRepo.actualizarTotales(jornada.idjornada, construirTotales(estadoCalculado, eventos), conn);
    return true;
}

// Escribe la aprobación de una solicitud dentro de la transacción de quien llama: estado, tramos
// ajustados (si los hay) y el recálculo de la jornada de ese día (§88).
async function aprobarEnConexion(solicitud, { ajuste, efectivos, comentario, aprobadoPor }, conn) {
    const resuelta = await horaExtraRepo.resolver(
        solicitud.idhora_extra,
        { estado: 'aprobada', minutosAprobados: totalMinutos(efectivos), clase: claseDominante(efectivos), comentario, aprobadoPor },
        conn
    );
    if (!resuelta) throw new ConflictoJornadaError('La solicitud de hora extra ya está resuelta');
    if (ajuste.length > 0) await horaExtraRepo.reemplazarTramos(solicitud.idhora_extra, efectivos, conn);
    await recalcularJornadaDe(solicitud.users_company_id, normalizarFecha(solicitud.fecha), conn);
}

// Aprobar: el director confirma la clasificación o la ajusta (manda `tramos`). Los minutos aprobados
// son la suma de los tramos efectivos. Si no manda tramos, se quedan los que calculó el servidor.
async function aprobar({ directorUsersCompanyId, idhoraExtra, tramos, comentario, aprobadoPor }) {
    requireUsersCompanyId(directorUsersCompanyId);
    const solicitud = await solicitudParaResolver(directorUsersCompanyId, idhoraExtra);

    const ajuste = normalizarTramos(tramos);
    const efectivos = ajuste.length > 0 ? ajuste : await horaExtraRepo.findTramos(idhoraExtra);
    if (totalMinutos(efectivos) <= 0) throw new ValidacionError('La hora extra aprobada no suma tiempo');

    const notificaciones = avisosDeResolucion(solicitud, true);
    const conn = await db.getConnection();
    try {
        await conn.beginTransaction();
        await aprobarEnConexion(solicitud, { ajuste, efectivos, comentario, aprobadoPor }, conn);
        await notificacionRepo.insertarVarias(notificaciones, conn);
        await conn.commit();
    } catch (e) {
        await conn.rollback();
        throw e;
    } finally {
        conn.release();
    }
    notificacionAsistenciaService.avisarEnVivo(notificaciones);
    // Las pantallas en vivo (Equipo hoy, monitor) quitan la alerta sin esperar la resincronización.
    notificacionService.notificarCambioJornada(solicitud.users_company_id, 'hora_extra_aprobada');
    refrescarVista();
    return { success: true };
}

// Aprobar todas (§93): el director aprueba de una vez las pendientes que tiene en pantalla, cada una con
// la clasificación que calculó el servidor (sin ajuste de tramos). Se mandan los ids que ve, no "todo lo
// pendiente", para no aprobar una que llegó después de abrir la bandeja. Las que ya no le tocan o ya se
// resolvieron se omiten y se informan; el resto se aprueba en una sola transacción, todo o nada.
const MAX_APROBAR_TODAS = 300;

async function aprobarVarias({ directorUsersCompanyId, ids, comentario, aprobadoPor }) {
    requireUsersCompanyId(directorUsersCompanyId);
    const unicos = [...new Set((Array.isArray(ids) ? ids : []).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
    if (unicos.length === 0) throw new ValidacionError('No hay solicitudes para aprobar');
    if (unicos.length > MAX_APROBAR_TODAS) throw new ValidacionError(`Se pueden aprobar hasta ${MAX_APROBAR_TODAS} solicitudes a la vez`);

    const aAprobar = [];
    const omitidas = [];
    for (const id of unicos) {
        try {
            const solicitud = await solicitudParaResolver(directorUsersCompanyId, id);
            const efectivos = await horaExtraRepo.findTramos(id);
            if (totalMinutos(efectivos) <= 0) {
                omitidas.push({ id, motivo: 'No suma tiempo: revísala una por una' });
                continue;
            }
            aAprobar.push({ solicitud, efectivos });
        } catch (e) {
            if (e instanceof NoEncontradoError || e instanceof ConflictoJornadaError) omitidas.push({ id, motivo: e.message });
            else throw e;
        }
    }

    const notificaciones = aAprobar.flatMap(({ solicitud }) => avisosDeResolucion(solicitud, true));
    if (aAprobar.length > 0) {
        const conn = await db.getConnection();
        try {
            await conn.beginTransaction();
            for (const { solicitud, efectivos } of aAprobar) {
                await aprobarEnConexion(solicitud, { ajuste: [], efectivos, comentario, aprobadoPor }, conn);
            }
            await notificacionRepo.insertarVarias(notificaciones, conn);
            await conn.commit();
        } catch (e) {
            await conn.rollback();
            throw e;
        } finally {
            conn.release();
        }
        notificacionAsistenciaService.avisarEnVivo(notificaciones);
        for (const ucId of new Set(aAprobar.map(({ solicitud }) => solicitud.users_company_id))) {
            notificacionService.notificarCambioJornada(ucId, 'hora_extra_aprobada');
        }
    }
    refrescarVista();
    return { success: true, aprobadas: aAprobar.length, omitidas };
}

async function rechazar({ directorUsersCompanyId, idhoraExtra, comentario, aprobadoPor }) {
    requireUsersCompanyId(directorUsersCompanyId);
    // El motivo es obligatorio (§170): el jefe lo ve en su solicitud y en la campana.
    const motivo = String(comentario || '').trim() || null;
    if (!motivo) throw new ValidacionError('Escribe el motivo del rechazo');
    const solicitud = await solicitudParaResolver(directorUsersCompanyId, idhoraExtra);

    const notificaciones = avisosDeResolucion(solicitud, false, motivo);
    const conn = await db.getConnection();
    try {
        await conn.beginTransaction();
        const resuelta = await horaExtraRepo.resolver(idhoraExtra, { estado: 'rechazada', minutosAprobados: null, comentario: motivo, aprobadoPor }, conn);
        if (!resuelta) throw new ConflictoJornadaError('La solicitud de hora extra ya está resuelta');
        await notificacionRepo.insertarVarias(notificaciones, conn);
        await conn.commit();
    } catch (e) {
        await conn.rollback();
        throw e;
    } finally {
        conn.release();
    }
    notificacionAsistenciaService.avisarEnVivo(notificaciones);
    refrescarVista();
    return { success: true };
}

// La vista de horas extra (§170) guarda el mes un minuto: después de escribir se olvida para que se vea ya.
// Carga diferida: la vista usa este servicio (vía el reporte) y así no hay ciclo al cargar.
function refrescarVista() {
    require('./vistaHorasExtraService').invalidar();
}

/**
 * El jefe cancela una hora extra que pidió y que sigue pendiente (§170). Las ya aprobadas las cancela el director.
 * La de otro, o una que no existe, responde 404.
 */
async function cancelar({ jefeUsersCompanyId, idhoraExtra }) {
    requireUsersCompanyId(jefeUsersCompanyId);
    const he = await horaExtraRepo.findById(idhoraExtra);
    if (!he || Number(he.solicitante_users_company_id) !== Number(jefeUsersCompanyId)) {
        throw new NoEncontradoError('Hora extra no encontrada');
    }
    if (he.estado !== 'pendiente') {
        throw new ConflictoJornadaError('Solo puedes cancelar las que siguen pendientes. Las aprobadas las cancela tu director.');
    }
    if (!(await horaExtraRepo.cancelar(idhoraExtra, jefeUsersCompanyId))) {
        throw new ConflictoJornadaError('La solicitud de hora extra ya está resuelta');
    }
    refrescarVista();
    return { success: true };
}

/**
 * §173: las horas extra ya guardadas desde `desde` con extra dominical (HED-F) que cae de noche pasan esa parte a extra
 * nocturna dominical (HEN-F). Solo mueve minutos de HED-F a HEN-F: el total y los ajustes del aprobador se conservan.
 * Sin `aplicar` solo dice qué cambiaría.
 */
async function reclasificarNocheFestiva({ desde, aplicar = false }) {
    const HEDF = 'extras_dominicales_festivas';
    const HENF = 'extras_nocturnas_dominicales_festivas';
    const cambios = [];
    for (const he of await horaExtraRepo.conExtraDominicalDesde(desde)) {
        const nuevos = await calcularTramos(he.users_company_id, he.fecha, he.hora_inicio, he.hora_fin);
        const noche = nuevos.find((t) => t.clase === HENF)?.minutos || 0;
        if (noche <= 0) continue;
        const actuales = (await horaExtraRepo.findTramos(he.idhora_extra)).map((t) => ({ clase: t.clase, minutos: Number(t.minutos) || 0 }));
        const hedf = actuales.find((t) => t.clase === HEDF)?.minutos || 0;
        // Solo lo que falta: la noche que ya está como HEN-F no se vuelve a mover (se puede correr varias veces).
        const mover = Math.min(noche - (actuales.find((t) => t.clase === HENF)?.minutos || 0), hedf);
        if (mover <= 0) continue;
        const porClase = new Map(actuales.map((t) => [t.clase, t.minutos]));
        porClase.set(HEDF, hedf - mover);
        porClase.set(HENF, (porClase.get(HENF) || 0) + mover);
        const tramos = CLASES.filter((c) => porClase.get(c) > 0).map((c) => ({ clase: c, minutos: porClase.get(c) }));
        cambios.push({ ...he, antes: actuales, despues: tramos, minutos_movidos: mover });
        if (aplicar) {
            const conn = await db.getConnection();
            try {
                await conn.beginTransaction();
                await horaExtraRepo.reemplazarTramos(he.idhora_extra, tramos, conn);
                await conn.commit();
            } catch (e) {
                await conn.rollback();
                throw e;
            } finally {
                conn.release();
            }
        }
    }
    return cambios;
}

module.exports = {
    reclasificarNocheFestiva,
    cancelar,
    creaHorasExtraAprobadas,
    equipoHorasExtraDe,
    vistaEquipo,
    solicitar, previsualizar, misHorasExtra, misSolicitudes, bandeja, aprobar, aprobarVarias, rechazar, calcularTramos,
    aprobadorDeSolicitud, aprobarAlSolicitar, avisarDespuesDeSolicitar, equipoParaSolicitar
};
