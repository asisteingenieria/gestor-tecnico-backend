const db = require('../../config/db');
const XLSX = require('xlsx');
const reportesExcel = require('../../domain/asistencia/reportesExcel');
const { fechasReales } = require('../../utils/excelFechas');
const solicitudRepo = require('../../repositories/asistencia/solicitudCambioTurnoRepository');
const notificacionRepo = require('../../repositories/asistencia/notificacionAsistenciaRepository');
const horarioAsignadoRepo = require('../../repositories/asistencia/horarioAsignadoRepository');
const horarioPlantillaRepo = require('../../repositories/asistencia/horarioPlantillaRepository');
const equipoRepo = require('../../repositories/asistencia/equipoRepository');
const recalculoDiaService = require('./recalculoDiaService');
const notificacionAsistenciaService = require('./notificacionAsistenciaService');
const { notificarCambioJornada } = require('./notificacionService');
const {
    MAX_DIAS_CAMBIO_TURNO, MAX_EMPLEADOS_NOVEDAD, assertFechasSolicitables, horarioNuevo, diasCambioHorario, diasIntercambio, diasLibre,
    resumenSolicitud, resumenVarias, mensajes, formatearNombre
} = require('../../domain/asistencia/cambioTurno');
const { assertAprobador, aprobadorDeNovedad, puedeResolverNovedad, esCargoDirector } = require('../../domain/asistencia/aprobacionJerarquica');
const horaExtraService = require('./horaExtraService');
const { fechaLaboral, sumarDias, normalizarFecha } = require('../../utils/fechaBogota');
const {
    NoAutorizadoError, NoEncontradoError, ConflictoJornadaError, ReglaAsistenciaError, ValidacionError
} = require('../../errors/AppError');

// Solicitudes de cambio de turno (migración 084, asistencia.md §50; flujo de §51). El jefe de
// operaciones —quien gestiona la asistencia del empleado— pide el cambio de alguien de su equipo; le
// llega a SU jefe, el director, que lo aprueba —y el horario se reemplaza solo— o lo rechaza con un
// motivo. Cada paso deja una notificación en la campana: al director, al jefe, a los empleados
// afectados y a financiera.
//
// Novedades de asistencia (§86): el coordinador (jefe inmediato) también pide, por su gente directa, un cambio
// de turno o días libres (tipo 'libre'); le llegan a quien gestiona al empleado, el jefe de operaciones
// (`aprobadorDeNovedad`). La traza queda en la solicitud: `creado_en` (enviada) y `resuelta_en` (aprobada o
// rechazada), con quién pidió y quién resolvió.

function requireUsersCompanyId(usersCompanyId) {
    if (!usersCompanyId) throw new NoEncontradoError('Tu usuario no está vinculado a una ficha de RRHH');
}

// Solicita solo el coordinador: cargo de coordinador y jefe inmediato de alguien a quien no gestiona (§86). El jefe de operaciones aprueba
// y no pide; el agente no tiene gente. No hay roles: sale de RRHH (§23).
async function puedeSolicitar(usersCompanyId) {
    if (!usersCompanyId) return false;
    if (await equipoRepo.tieneSolicitables(usersCompanyId)) return true;
    return (await esDirector(usersCompanyId)) && (await equipoRepo.idsDelArbol(usersCompanyId)).length > 0;
}

// El director (por cargo, como en horas extra, §94) registra novedades para todo su árbol y nacen aprobadas (§176).
const esDirector = async (usersCompanyId, conn = db) => esCargoDirector(await equipoRepo.cargoDe(usersCompanyId, conn));

// De una lista de fichas, por cuáles puede pedir, con quién gestiona a cada una y si la novedad nace aprobada: la de
// quien gestiona a la persona (§102) y la del director para cualquiera de su árbol (§176).
async function solicitablesEntre(usersCompanyId, empleadoIds, conn = db) {
    if (empleadoIds.length === 0) return [];
    if (await esDirector(usersCompanyId, conn)) {
        const pedidos = new Set(empleadoIds.map(Number));
        return (await equipoRepo.listaEmpleadosDelArbol(usersCompanyId, conn))
            .filter((e) => pedidos.has(e.users_company_id))
            .map((e) => ({ users_company_id: e.users_company_id, gestor_id: e.gestor_id, nombre: e.nombre_propio, autoaprobada: true }));
    }
    return (await equipoRepo.solicitablesEntre(usersCompanyId, empleadoIds, conn))
        .map((f) => ({ ...f, autoaprobada: f.gestor_id === usersCompanyId }));
}

// `puede_aprobar`: tiene jefes a su cargo (el director); lo usa también la pantalla de horas extra (§51).
// `puede_aprobar_novedades` (§86): gestiona a alguien, así que le pueden llegar las novedades de sus coordinadores.
async function permisos({ usersCompanyId }) {
    if (!usersCompanyId) return { puede_solicitar: false, puede_aprobar: false, puede_aprobar_novedades: false, ver_arbol: false, horas_extra_autoaprobadas: false };
    const [puedeSolicitarNovedad, gestiona, tieneJefes, director, horasExtraAutoaprobadas] = await Promise.all([
        puedeSolicitar(usersCompanyId),
        equipoRepo.tieneEmpleadosACargo(usersCompanyId),
        equipoRepo.tieneJefesACargo(usersCompanyId),
        esDirector(usersCompanyId),
        horaExtraService.creaHorasExtraAprobadas(usersCompanyId)
    ]);
    return {
        puede_solicitar: puedeSolicitarNovedad, puede_aprobar: tieneJefes, puede_aprobar_novedades: gestiona || tieneJefes,
        // Ve la traza de todas las novedades de su árbol, también las que piden y aprueban sus jefes (§176).
        ver_arbol: tieneJefes || (director && puedeSolicitarNovedad),
        // Las horas extra que crea un director (§94) o un jefe autorizado (§113.2) nacen aprobadas: la pantalla no dice "La aprueba…".
        horas_extra_autoaprobadas: horasExtraAutoaprobadas
    };
}

// Quién aprueba cada empleado que pide esta ficha (§86). `gestorPropio` = { gestor_id, gestor } de quien pide.
function conAprobador(solicitanteId, gestorPropio) {
    return (fila) => {
        const aprobadorId = aprobadorDeNovedad({
            solicitanteId, gestorDelEmpleadoId: fila.gestor_id, gestorDelSolicitanteId: gestorPropio?.gestor_id ?? null
        });
        const esElGestorDelEmpleado = Boolean(fila.gestor_id) && aprobadorId === fila.gestor_id && fila.gestor_id !== solicitanteId;
        return { aprobadorId, aprobador: esElGestorDelEmpleado ? fila.gestor : gestorPropio?.gestor ?? null };
    };
}

// La gente directa del coordinador. `gestor_id`/`gestor` es a quién le llega la solicitud de cada uno: el jefe de
// operaciones que gestiona al empleado.
async function empleadosSolicitables({ usersCompanyId }) {
    requireUsersCompanyId(usersCompanyId);
    if (await esDirector(usersCompanyId)) {
        // Todo su árbol (§176). `jefe` = quién gestiona a la persona, solo informativo: nadie más la aprueba.
        return (await equipoRepo.listaEmpleadosDelArbol(usersCompanyId)).map((e) => ({
            users_company_id: e.users_company_id, nombre: e.nombre_propio, cedula: e.numero_identificacion, cargo: e.cargo,
            campania: e.campania, centro_costo_id: e.centro_costo_id, centro_costo: e.centro_costo,
            gestor_id: null, gestor: null, autoaprobada: true, jefe: e.directo ? null : e.jefe
        }));
    }
    const [empleados, gestorPropio] = await Promise.all([
        equipoRepo.solicitablesDe(usersCompanyId),
        equipoRepo.gestorConNombreDe(usersCompanyId)
    ]);
    const aprobadorDe = conAprobador(usersCompanyId, gestorPropio);
    return empleados.map((e) => {
        // La gestiona él (jefe de área, §102): la novedad queda aprobada al subirla, no le llega a nadie.
        if (e.gestor_id === usersCompanyId) {
            return {
                users_company_id: e.users_company_id, nombre: e.nombre_propio, cedula: e.numero_identificacion, cargo: e.cargo,
                campania: e.campania, centro_costo_id: e.centro_costo_id, centro_costo: e.centro_costo,
                gestor_id: null, gestor: null, autoaprobada: true
            };
        }
        const { aprobadorId, aprobador } = aprobadorDe(e);
        const valido = aprobadorId && aprobadorId !== usersCompanyId;
        return {
            autoaprobada: false,
            users_company_id: e.users_company_id,
            nombre: e.nombre_propio,
            cedula: e.numero_identificacion,
            cargo: e.cargo,
            campania: e.campania,
            centro_costo_id: e.centro_costo_id,
            centro_costo: e.centro_costo,
            gestor_id: valido ? aprobadorId : null,
            gestor: valido ? aprobador : null
        };
    });
}

// Plantillas que se le ofrecen: las suyas (dueño = su ficha, §25) y, si pide por un empleado, las de quien lo
// gestiona: el coordinador no tiene plantillas y usa las de su jefe de operaciones (§86).
async function plantillasPara({ solicitanteUsersCompanyId, empleadoId }) {
    requireUsersCompanyId(solicitanteUsersCompanyId);
    const duenos = new Set([solicitanteUsersCompanyId]);
    if (empleadoId) {
        const [fila] = await solicitablesEntre(solicitanteUsersCompanyId, [Number(empleadoId)]);
        if (fila?.gestor_id) duenos.add(fila.gestor_id);
    }
    const listas = await Promise.all([...duenos].map((d) => horarioPlantillaRepo.findPorDueno(d)));
    return listas.flat();
}

// El turno actual de gente por la que puede pedir (vista previa antes de pedir).
async function horariosDe({ solicitanteUsersCompanyId, empleados, desde, hasta }) {
    requireUsersCompanyId(solicitanteUsersCompanyId);
    const propios = (await solicitablesEntre(solicitanteUsersCompanyId, empleados)).map((f) => f.users_company_id);
    const filas = await horarioAsignadoRepo.findRangoPorEmpleados(propios, desde, hasta);
    return filas.map((h) => ({ ...h, fecha: normalizarFecha(h.fecha) }));
}

// Se corta un día después del máximo: basta para que assertFechasSolicitables rechace el rango.
function fechasDelRango(desde, hasta) {
    const fechas = [];
    for (let f = desde; f <= hasta && fechas.length <= MAX_DIAS_CAMBIO_TURNO; f = sumarDias(f, 1)) fechas.push(f);
    return fechas;
}

function porEmpleadoYFecha(horarios) {
    const mapa = new Map();
    for (const h of horarios) mapa.set(`${h.users_company_id}|${normalizarFecha(h.fecha)}`, h);
    return mapa;
}

// Las solicitudes con sus días (una consulta para todos los días).
async function conDias(solicitudes, conn = db) {
    const dias = await solicitudRepo.findDias(solicitudes.map((s) => s.idsolicitud_cambio_turno), conn);
    const porSolicitud = new Map();
    for (const d of dias) {
        if (!porSolicitud.has(d.solicitud_id)) porSolicitud.set(d.solicitud_id, []);
        porSolicitud.get(d.solicitud_id).push(d);
    }
    return solicitudes.map((s) => ({ ...s, dias: porSolicitud.get(s.idsolicitud_cambio_turno) || [] }));
}

async function notificar(notificaciones, conn) {
    await notificacionRepo.insertarVarias(notificaciones, conn);
}

const paraFinanciera = (idsFinanciera, datos) => idsFinanciera.map((userId) => ({ userId, ...datos }));

// Errores de un caso dentro de un envío de varios: llevan el nombre de la persona para saber cuál corregir (§145).
function conNombre(error, nombre) {
    if (!nombre || !(error instanceof ReglaAsistenciaError || error instanceof ValidacionError || error instanceof NoEncontradoError)) return error;
    const Clase = error.constructor;
    const nuevo = new Clase(`${nombre}: ${error.message}`);
    if (error.detalles) nuevo.detalles = error.detalles;
    return nuevo;
}

// Formato de lo que trae cada caso de `items`: el validador de la ruta solo revisa los campos de primer nivel.
const esFecha = (v) => {
    if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
    const d = new Date(`${v}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
};
const esHora = (v) => typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/.test(v);
function assertFormatoCaso(c) {
    for (const campo of ['fecha', 'desde', 'hasta']) {
        if (c[campo] != null && c[campo] !== '' && !esFecha(c[campo])) throw new ValidacionError(`Fecha no válida: ${c[campo]}`);
    }
    const v = c.valores || {};
    for (const campo of ['horaEntrada', 'horaSalida']) {
        if (v[campo] != null && v[campo] !== '' && !esHora(v[campo])) throw new ValidacionError(`Hora no válida: ${v[campo]}`);
    }
    if (v.minutosAlmuerzo != null && v.minutosAlmuerzo !== '' && !(Number.isInteger(Number(v.minutosAlmuerzo)) && Number(v.minutosAlmuerzo) >= 0)) {
        throw new ValidacionError('Los minutos de almuerzo deben ser un número entero');
    }
}

// Los casos del envío. Con `items` cada uno trae su persona (o su pareja), sus fechas y su turno (§145); sin `items`,
// los campos de siempre: una persona, varias con lo mismo (`empleadoIds`, §144) o una pareja.
function casosDelEnvio(tipo, { items, empleadoId, empleado2Id, empleadoIds, fecha, desde, hasta, plantillaId, valores, esDescanso }) {
    if (Array.isArray(items) && items.length > 0) return items;
    if (tipo === 'intercambio') return [{ empleadoId, empleado2Id, fecha }];
    const lista = Array.isArray(empleadoIds) && empleadoIds.length > 0 ? empleadoIds : [empleadoId];
    return lista.map((id) => ({ empleadoId: id, desde, hasta, plantillaId, valores, esDescanso }));
}

async function solicitar({
    solicitanteUsersCompanyId, tipo, motivo, empleadoId, empleado2Id, empleadoIds, items, fecha, desde, hasta, plantillaId, valores, esDescanso, solicitadoPor
}) {
    requireUsersCompanyId(solicitanteUsersCompanyId);
    const motivoGeneral = String(motivo || '').trim();
    const crudos = casosDelEnvio(tipo, { items, empleadoId, empleado2Id, empleadoIds, fecha, desde, hasta, plantillaId, valores, esDescanso });
    // Cada caso puede traer su propio motivo (§145.1); el general cubre a los que no.
    if (crudos.some((c) => !String(c.motivo || '').trim()) && !motivoGeneral) throw new ValidacionError('El motivo es obligatorio');
    if (crudos.length > MAX_EMPLEADOS_NOVEDAD) throw new ValidacionError(`Se pueden enviar hasta ${MAX_EMPLEADOS_NOVEDAD} casos por novedad`);

    // Cada caso: sus personas y sus fechas.
    const casos = crudos.map((c) => {
        assertFormatoCaso(c);
        if (tipo === 'intercambio') {
            const ids = [Number(c.empleadoId), Number(c.empleado2Id)];
            if (!ids[0] || !ids[1] || !c.fecha) throw new ValidacionError('Cada intercambio necesita los dos empleados y la fecha');
            if (ids[0] === ids[1]) throw new ReglaAsistenciaError('Para intercambiar turnos elija dos empleados distintos');
            return { ...c, ids, fechas: [c.fecha] };
        }
        const id = Number(c.empleadoId);
        if (!Number.isInteger(id) || id <= 0) throw new ValidacionError('Elija al menos un empleado');
        if (!c.desde) throw new ValidacionError('Indique la fecha (desde) del cambio');
        const fin = c.hasta || c.desde;
        if (fin < c.desde) throw new ValidacionError('La fecha final no puede ser anterior a la inicial');
        return { ...c, ids: [id], fechas: fechasDelRango(c.desde, fin) };
    });

    const ids = [...new Set(casos.flatMap((c) => c.ids))];
    if (ids.length > MAX_EMPLEADOS_NOVEDAD) throw new ValidacionError(`Se pueden elegir hasta ${MAX_EMPLEADOS_NOVEDAD} personas por novedad`);
    const filas = await solicitablesEntre(solicitanteUsersCompanyId, ids);
    const director = await esDirector(solicitanteUsersCompanyId);
    const propios = new Map(filas.map((f) => [f.users_company_id, f]));
    if (ids.some((id) => !propios.has(id))) {
        throw new NoAutorizadoError(ids.length > 2 ? 'Alguno de los empleados elegidos no está a su cargo' : 'El empleado no está a su cargo');
    }
    const varios = casos.length > 1;
    const nombreDe = (caso) => (varios ? caso.ids.map((id) => formatearNombre(propios.get(id).nombre)).join(' y ') : null);

    // Una persona no puede estar dos veces el mismo día en el envío.
    const vistos = new Set();
    for (const caso of casos) {
        for (const id of caso.ids) {
            for (const f of caso.fechas) {
                const clave = `${id}|${f}`;
                if (vistos.has(clave)) throw new ReglaAsistenciaError(`${formatearNombre(propios.get(id).nombre)} está dos veces el ${f} en esta novedad`);
                vistos.add(clave);
            }
        }
    }

    const hoy = fechaLaboral(new Date());
    for (const caso of casos) {
        try { assertFechasSolicitables(caso.fechas, hoy); } catch (e) { throw conNombre(e, nombreDe(caso)); }
    }

    // Aprueba el jefe de operaciones de cada persona (§86). Si quien pide es ese jefe —el jefe de área que la
    // gestiona— o el director del árbol (§176), la novedad nace aprobada por él mismo (§102). Un intercambio va entero a un solo aprobador.
    let aprobadorDe = null;
    const aprobacionDe = async (grupo) => {
        if (grupo.every((id) => propios.get(id).autoaprobada)) {
            return { autoaprobada: true, aprobador: solicitanteUsersCompanyId };
        }
        if (grupo.some((id) => propios.get(id).autoaprobada)) {
            throw new ReglaAsistenciaError('Para intercambiar turnos, las dos personas deben ser de tu equipo o las dos de otro jefe de operaciones');
        }
        if (!aprobadorDe) aprobadorDe = conAprobador(solicitanteUsersCompanyId, { gestor_id: await equipoRepo.jefeAreaDe(solicitanteUsersCompanyId) });
        const aprobadores = [...new Set(grupo.map((id) => aprobadorDe(propios.get(id)).aprobadorId))];
        if (aprobadores.length > 1) throw new ReglaAsistenciaError('Los dos empleados deben tener el mismo jefe de operaciones para intercambiar turnos');
        assertAprobador(solicitanteUsersCompanyId, aprobadores[0]);
        return { autoaprobada: false, aprobador: aprobadores[0] };
    };

    const todasLasFechas = [...new Set(casos.flatMap((c) => c.fechas))].sort();
    const actuales = porEmpleadoYFecha(await horarioAsignadoRepo.findRangoPorEmpleados(ids, todasLasFechas[0], todasLasFechas[todasLasFechas.length - 1]));
    const plantillas = new Map();
    const plantillaPara = async (caso) => {
        if (!caso.plantillaId || caso.esDescanso) return null;
        const pid = Number(caso.plantillaId);
        if (!plantillas.has(pid)) plantillas.set(pid, await horarioPlantillaRepo.findById(pid));
        const plantilla = plantillas.get(pid);
        // Solo plantillas de quien pide o del jefe de operaciones de la persona (§86); las de otro responden 404 (§25).
        const valida = plantilla && plantilla.activo && (plantilla.dueno_users_company_id === solicitanteUsersCompanyId
            || caso.ids.every((id) => propios.get(id).gestor_id === plantilla.dueno_users_company_id));
        if (!valida) throw new NoEncontradoError('Plantilla no encontrada');
        return plantilla;
    };

    // Una solicitud por caso: una persona con sus fechas y su turno, o una pareja del intercambio.
    const porCrear = [];
    for (const caso of casos) {
        try {
            const { autoaprobada, aprobador } = await aprobacionDe(caso.ids);
            const [a, b] = caso.ids;
            const delEmpleado = new Map(caso.fechas.map((f) => [f, actuales.get(`${a}|${f}`)]));
            let dias;
            if (tipo === 'intercambio') dias = diasIntercambio(a, b, caso.fecha, actuales.get(`${a}|${caso.fecha}`), actuales.get(`${b}|${caso.fecha}`));
            else if (tipo === 'libre') dias = diasLibre(a, caso.fechas, delEmpleado);
            else {
                const nuevo = horarioNuevo({ plantilla: await plantillaPara(caso), valores: caso.valores || {}, esDescanso: caso.esDescanso === true });
                dias = diasCambioHorario(a, caso.fechas, nuevo, delEmpleado);
            }
            porCrear.push({ dias, aprobador, autoaprobada, motivo: String(caso.motivo || '').trim().slice(0, 500) || motivoGeneral });
        } catch (e) {
            throw conNombre(e, nombreDe(caso));
        }
    }

    const choques = await solicitudRepo.findPendientesQueChocan(ids, todasLasFechas);
    const choque = choques.find((c) => vistos.has(`${c.users_company_id}|${c.fecha}`));
    if (choque) {
        const quien = varios ? ` para ${formatearNombre(propios.get(choque.users_company_id).nombre)}` : ' para ese empleado';
        throw new ConflictoJornadaError(`Ya hay una solicitud pendiente (#${choque.idsolicitud_cambio_turno})${quien} el ${choque.fecha}`);
    }

    const idsFinanciera = await notificacionRepo.usuariosFinanciera();
    const conn = await db.getConnection();
    const notificaciones = [];
    const creadas = [];
    const diasAprobados = [];
    try {
        await conn.beginTransaction();
        const pendientesPorAprobador = new Map();
        for (const { dias, aprobador, autoaprobada, motivo: motivoCaso } of porCrear) {
            const id = await solicitudRepo.insertar(
                { tipo, solicitanteUsersCompanyId, solicitadoPor, aprobadorUsersCompanyId: aprobador, motivo: motivoCaso },
                conn
            );
            await solicitudRepo.insertarDias(id, dias, conn);
            const [solicitud] = await conDias([await solicitudRepo.findById(id, conn)], conn);
            creadas.push({ id, autoaprobada });
            if (autoaprobada) {
                // El jefe de área (§102): se aplica ya, como si la hubiera aprobado, sin aviso para él mismo.
                notificaciones.push(...await aplicarAprobacion(solicitud, {
                    aprobadorUsersCompanyId: solicitanteUsersCompanyId,
                    comentario: `Aprobada al registrarla: la subió el ${director ? 'director' : 'jefe de área'}`,
                    resueltoPor: solicitadoPor,
                    idsFinanciera,
                    avisarSolicitante: false
                }, conn));
                await recalcularDias(solicitud.dias, hoy, conn);
                diasAprobados.push(...dias);
            } else {
                if (!pendientesPorAprobador.has(aprobador)) pendientesPorAprobador.set(aprobador, []);
                pendientesPorAprobador.get(aprobador).push(solicitud);
            }
        }
        // Un solo aviso por aprobador (y a financiera) aunque sean 20 personas: "… solicita cambio de turno para 20
        // personas del 18/12 al 20/12". El aviso enlaza la primera solicitud del envío.
        const avisos = [];
        for (const [aprobador, solicitudes] of pendientesPorAprobador) {
            const dias = solicitudes.flatMap((s) => s.dias);
            const resumen = solicitudes.length === 1 ? resumenSolicitud(tipo, dias) : resumenVarias(tipo, dias);
            const mensaje = mensajes.solicitada(solicitudes[0].solicitante, resumen);
            const datos = { tipo: 'cambio_turno_solicitado', solicitudCambioTurnoId: solicitudes[0].idsolicitud_cambio_turno, mensaje };
            avisos.push({ usersCompanyId: aprobador, ...datos }, ...paraFinanciera(idsFinanciera, datos));
        }
        await notificar(avisos, conn);
        notificaciones.push(...avisos);
        await conn.commit();
    } catch (e) {
        await conn.rollback();
        throw e;
    } finally {
        conn.release();
    }
    notificacionAsistenciaService.avisarEnVivo(notificaciones);
    if (diasAprobados.length > 0) await avisarTurnoDeHoy(diasAprobados, hoy);
    const autoaprobadas = creadas.filter((c) => c.autoaprobada).length;
    return {
        success: true,
        idsolicitud_cambio_turno: creadas[0].id,
        ids: creadas.map((c) => c.id),
        creadas: creadas.length,
        autoaprobadas,
        autoaprobada: autoaprobadas === creadas.length
    };
}

// Reemplaza los horarios de los días de la solicitud, la marca aprobada y deja los avisos (al que pidió, a los empleados
// y a financiera). Dentro de la transacción de quien llama: la aprobación del jefe de operaciones (`aprobar`) y la del
// jefe de área que la sube (`solicitar`, §102). Devuelve las notificaciones para el aviso en vivo después del commit.
async function aplicarAprobacion(solicitud, { aprobadorUsersCompanyId, comentario, resueltoPor, idsFinanciera, avisarSolicitante = true }, conn) {
    const id = solicitud.idsolicitud_cambio_turno;
    const empleados = [...new Set(solicitud.dias.map((d) => d.users_company_id))];
    await horarioAsignadoRepo.insertarVarios(solicitud.dias.map((d) => ({
        usersCompanyId: d.users_company_id,
        fecha: d.fecha,
        horarioPlantillaId: d.horario_plantilla_id,
        horaEntrada: d.hora_entrada,
        horaSalida: d.hora_salida,
        minutosAlmuerzo: d.minutos_almuerzo,
        horaAlmuerzoInicio: d.hora_almuerzo_inicio,
        toleranciaEntradaMin: d.tolerancia_entrada_min,
        esDescanso: Boolean(d.es_descanso),
        esLibre: solicitud.tipo === 'libre',
        creadoPor: resueltoPor,
        notas: solicitud.tipo === 'libre' ? `Libre #${id}` : `Cambio de turno #${id}`
    })), conn);
    const comentarioLimpio = String(comentario || '').trim() || null;
    await solicitudRepo.resolver(id, {
        estado: 'aprobada', comentario: comentarioLimpio, resueltoPorUsersCompanyId: aprobadorUsersCompanyId, resueltoPor
    }, conn);

    const resumen = resumenSolicitud(solicitud.tipo, solicitud.dias);
    const base = { solicitudCambioTurnoId: id };
    const { nombre, avisarA } = await quienResolvio(solicitud, aprobadorUsersCompanyId, conn);
    const paraOtros = mensajes.resueltaParaFinanciera(resumen, nombre, true);
    const notificaciones = [
        ...(avisarSolicitante
            ? [{ ...base, usersCompanyId: solicitud.solicitante_users_company_id, tipo: 'cambio_turno_aprobado', mensaje: mensajes.aprobada(resumen, nombre) }]
            : []),
        ...(avisarA ? [{ ...base, usersCompanyId: avisarA, tipo: 'cambio_turno_aprobado', mensaje: paraOtros }] : []),
        ...empleados.map((e) => {
            const suyos = solicitud.dias.filter((d) => d.users_company_id === e);
            return {
                ...base, usersCompanyId: e, tipo: 'turno_cambiado',
                mensaje: solicitud.tipo === 'libre' ? mensajes.libreAprobado(suyos) : mensajes.turnoCambiado(suyos)
            };
        }),
        ...paraFinanciera(idsFinanciera, { ...base, tipo: 'cambio_turno_aprobado', mensaje: paraOtros })
    ];
    await notificar(notificaciones, conn);
    return notificaciones;
}

// Días de hoy o anteriores de una novedad recién aprobada (§103): sus jornadas se rehacen contra el turno nuevo, como
// la malla retroactiva (§76). La ausencia que dejó el cierre se quita y el día se vuelve a cerrar: un libre queda sin
// ausencia y un turno nuevo sin entrada vuelve a quedar ausente. Una jornada con marcaciones recalcula llegada tarde y
// tiempo trabajado; una que quedó abierta de un día pasado se cierra. Los días futuros no tienen jornada todavía.
// La lógica vive en recalculoDiaService (compartida con los horarios de días pasados de Workforce).
async function recalcularDias(dias, hoy, conn) {
    const pasados = dias
        .map((d) => ({ empleadoId: d.users_company_id, fecha: normalizarFecha(d.fecha) }))
        .filter((d) => d.fecha <= hoy);
    await recalculoDiaService.rehacerDias(pasados, { hoy }, conn);
}

// El turno de hoy cambia el estado en vivo (tardanza, botón de salida): que las pantallas recarguen.
async function avisarTurnoDeHoy(dias, hoy) {
    const conTurnoHoy = new Set(dias.filter((d) => normalizarFecha(d.fecha) === hoy).map((d) => d.users_company_id));
    for (const empleado of conTurnoHoy) await notificarCambioJornada(empleado, 'cambio_turno');
}

async function misSolicitudes({ usersCompanyId }) {
    requireUsersCompanyId(usersCompanyId);
    return conDias(await solicitudRepo.findListado({ solicitanteUsersCompanyId: usersCompanyId }));
}

// El coordinador (§147): las novedades de su centro de costo —las que pidió él o un coordinador que comparte su centro, o
// que tocan a alguien de su equipo o su centro—, en solo consulta. Las personas son las de Equipo hoy.
async function delCentro({ usersCompanyId }) {
    requireUsersCompanyId(usersCompanyId);
    const personas = await require('./equipoService').personasVistaEquipo(usersCompanyId);
    const ids = [...new Set([Number(usersCompanyId), ...personas.map((e) => Number(e.users_company_id))])];
    return conDias(await solicitudRepo.findListado({ personas: ids }));
}

// La traza de su árbol (§176): todas las novedades, en cualquier estado, que pidió alguien de su árbol o él, o que tocan
// a alguien de su árbol. `puede_resolver` = pendiente que él puede aprobar o rechazar (§177).
const MAX_TRAZA_ARBOL = 2000;
async function delArbol({ usersCompanyId }) {
    requireUsersCompanyId(usersCompanyId);
    const [ids, director] = await Promise.all([equipoRepo.idsDelArbol(usersCompanyId), esDirector(usersCompanyId)]);
    const idsArbol = director ? new Set(ids) : null;
    const solicitudes = await conDias(await solicitudRepo.findListado({ personas: [Number(usersCompanyId), ...ids], limite: MAX_TRAZA_ARBOL }));
    return solicitudes.map((s) => ({
        ...s,
        puede_resolver: s.estado === 'pendiente'
            && puedeResolverNovedad({ resuelveId: usersCompanyId, aprobadorId: s.aprobador_users_company_id, idsArbol })
    }));
}

async function bandeja({ directorUsersCompanyId, estado }) {
    requireUsersCompanyId(directorUsersCompanyId);
    return conDias(await solicitudRepo.findListado({ aprobadorUsersCompanyId: directorUsersCompanyId, estado }));
}

// Financiera ve todas, sin aprobar (§50).
async function todas({ estado, desde, hasta }) {
    return conDias(await solicitudRepo.findListado({ estado, desde, hasta }));
}

// Las mismas solicitudes en Excel, una fila por empleado y día (financiera y Workforce, recursoshumanos §65).
async function excelTodas({ estado, desde, hasta }) {
    const filas = reportesExcel.filasCambiosTurno(await todas({ estado, desde, hasta }));
    const ws = XLSX.utils.json_to_sheet(filas, { header: reportesExcel.ENCABEZADOS_CAMBIOS_TURNO });
    ws['!cols'] = reportesExcel.ENCABEZADOS_CAMBIOS_TURNO.map((h) => ({ wch: ['Solicitante', 'Aprobador', 'Empleado', 'Resuelta por'].includes(h) ? 32 : h === 'Motivo' ? 40 : 16 }));
    ws['!autofilter'] = { ref: ws['!ref'] };
    fechasReales(ws, XLSX);
    const libro = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(libro, ws, 'Novedades asistencia');
    const resumen = XLSX.utils.aoa_to_sheet([
        ['Estado', estado || 'Todos'], ['Desde', desde || '—'], ['Hasta', hasta || '—'], ['Filas', filas.length],
        ['Nota', 'Se listan hasta 500 solicitudes, las pendientes primero y luego las más recientes']
    ]);
    resumen['!cols'] = [{ wch: 10 }, { wch: 80 }];
    XLSX.utils.book_append_sheet(libro, resumen, 'Filtros');
    const sufijo = [estado, desde && `desde_${desde}`, hasta && `hasta_${hasta}`].filter(Boolean).join('_');
    return {
        nombre: `novedades_asistencia${sufijo ? `_${sufijo}` : ''}.xlsx`,
        buffer: XLSX.write(libro, { type: 'buffer', bookType: 'xlsx', compression: true })
    };
}

// El árbol sobre el que un director resuelve novedades de sus jefes (§177); null para los demás.
async function arbolQueResuelve(usersCompanyId) {
    return (await esDirector(usersCompanyId)) ? new Set(await equipoRepo.idsDelArbol(usersCompanyId)) : null;
}

// Si la resolvió el director en lugar del aprobador, los avisos llevan el nombre del director y el aprobador se entera (§177).
async function quienResolvio(solicitud, resuelveId, conn) {
    if (solicitud.aprobador_users_company_id === resuelveId) return { nombre: solicitud.aprobador, avisarA: null };
    const { resuelto_por: nombre } = await solicitudRepo.findById(solicitud.idsolicitud_cambio_turno, conn);
    return { nombre, avisarA: solicitud.aprobador_users_company_id };
}

// Bloquea la solicitud y comprueba que la pueda resolver —su aprobador o el director de ese aprobador— y siga pendiente.
// La de otro jefe responde 404.
async function solicitudParaResolver(id, directorUsersCompanyId, idsArbol, conn) {
    const bloqueada = await solicitudRepo.findByIdParaActualizar(id, conn);
    if (!bloqueada || !puedeResolverNovedad({ resuelveId: directorUsersCompanyId, aprobadorId: bloqueada.aprobador_users_company_id, idsArbol })) throw new NoEncontradoError('Solicitud no encontrada');
    if (bloqueada.estado !== 'pendiente') throw new ConflictoJornadaError(`La solicitud ya está ${bloqueada.estado}`);
    const [solicitud] = await conDias([await solicitudRepo.findById(id, conn)], conn);
    return solicitud;
}

// `idsArbol` lo pasa aprobarVarias para no recalcular el árbol en cada solicitud.
async function aprobar({ directorUsersCompanyId, id, comentario, resueltoPor, idsArbol }) {
    requireUsersCompanyId(directorUsersCompanyId);
    const arbol = idsArbol === undefined ? await arbolQueResuelve(directorUsersCompanyId) : idsArbol;
    const hoy = fechaLaboral(new Date());
    const idsFinanciera = await notificacionRepo.usuariosFinanciera();
    const conn = await db.getConnection();
    let notificaciones;
    let solicitud;
    try {
        await conn.beginTransaction();
        solicitud = await solicitudParaResolver(id, directorUsersCompanyId, arbol, conn);
        const empleados = [...new Set(solicitud.dias.map((d) => d.users_company_id))];
        // Puede haber cambiado de jefe desde que se pidió: solo se aplica si quien lo pidió todavía puede pedir por
        // ellos (los gestiona o es su jefe inmediato, §86).
        const aCargo = new Set((await solicitablesEntre(solicitud.solicitante_users_company_id, empleados, conn)).map((f) => f.users_company_id));
        if (empleados.some((e) => !aCargo.has(e))) throw new NoAutorizadoError('El empleado ya no está en el equipo de quien pidió el cambio');
        // Se aprueba aunque sus días ya pasaron (§103): esos días se recalculan contra el turno nuevo.
        notificaciones = await aplicarAprobacion(solicitud, {
            aprobadorUsersCompanyId: directorUsersCompanyId, comentario, resueltoPor, idsFinanciera
        }, conn);
        await recalcularDias(solicitud.dias, hoy, conn);
        await conn.commit();
    } catch (e) {
        await conn.rollback();
        throw e;
    } finally {
        conn.release();
    }
    notificacionAsistenciaService.avisarEnVivo(notificaciones);
    await avisarTurnoDeHoy(solicitud.dias, hoy);
    return { success: true };
}

const MAX_APROBAR_TODAS = 300;

/**
 * "Aprobar todas" de la bandeja del jefe (§144): aprueba cada solicitud como `aprobar`, una por una y cada una en su
 * transacción, para que una que ya no se pueda aprobar (otro la resolvió, la persona cambió de equipo) no frene a las
 * demás. Devuelve cuántas se aprobaron y las omitidas con su motivo.
 */
async function aprobarVarias({ directorUsersCompanyId, ids, comentario, resueltoPor }) {
    requireUsersCompanyId(directorUsersCompanyId);
    const unicos = [...new Set((Array.isArray(ids) ? ids : []).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
    if (unicos.length === 0) throw new ValidacionError('No hay solicitudes para aprobar');
    if (unicos.length > MAX_APROBAR_TODAS) throw new ValidacionError(`Se pueden aprobar hasta ${MAX_APROBAR_TODAS} solicitudes a la vez`);
    const idsArbol = await arbolQueResuelve(directorUsersCompanyId);
    let aprobadas = 0;
    const omitidas = [];
    for (const id of unicos) {
        try {
            await aprobar({ directorUsersCompanyId, id, comentario, resueltoPor, idsArbol });
            aprobadas += 1;
        } catch (e) {
            if (e instanceof NoEncontradoError || e instanceof ConflictoJornadaError || e instanceof NoAutorizadoError) omitidas.push({ id, motivo: e.message });
            else throw e;
        }
    }
    return { success: true, aprobadas, omitidas };
}

async function rechazar({ directorUsersCompanyId, id, motivoRechazo, resueltoPor }) {
    requireUsersCompanyId(directorUsersCompanyId);
    const motivoLimpio = String(motivoRechazo || '').trim();
    if (!motivoLimpio) throw new ValidacionError('El motivo de rechazo es obligatorio');
    const idsArbol = await arbolQueResuelve(directorUsersCompanyId);
    const idsFinanciera = await notificacionRepo.usuariosFinanciera();
    const conn = await db.getConnection();
    let notificaciones;
    try {
        await conn.beginTransaction();
        const solicitud = await solicitudParaResolver(id, directorUsersCompanyId, idsArbol, conn);
        await solicitudRepo.resolver(id, {
            estado: 'rechazada', motivoRechazo: motivoLimpio, resueltoPorUsersCompanyId: directorUsersCompanyId, resueltoPor
        }, conn);
        const resumen = resumenSolicitud(solicitud.tipo, solicitud.dias);
        const base = { solicitudCambioTurnoId: id, tipo: 'cambio_turno_rechazado' };
        const { nombre, avisarA } = await quienResolvio(solicitud, directorUsersCompanyId, conn);
        const paraOtros = mensajes.resueltaParaFinanciera(resumen, nombre, false);
        notificaciones = [
            { ...base, usersCompanyId: solicitud.solicitante_users_company_id, mensaje: mensajes.rechazada(resumen, nombre, motivoLimpio) },
            ...(avisarA ? [{ ...base, usersCompanyId: avisarA, mensaje: paraOtros }] : []),
            ...paraFinanciera(idsFinanciera, { ...base, mensaje: paraOtros })
        ];
        await notificar(notificaciones, conn);
        await conn.commit();
    } catch (e) {
        await conn.rollback();
        throw e;
    } finally {
        conn.release();
    }
    notificacionAsistenciaService.avisarEnVivo(notificaciones);
    return { success: true };
}

module.exports = {
    puedeSolicitar, permisos, empleadosSolicitables, plantillasPara, horariosDe,
    solicitar, misSolicitudes, delCentro, delArbol, bandeja, todas, aprobar, aprobarVarias, rechazar, excelTodas };
