const db = require('../../config/db');
const equipoRepo = require('../../repositories/asistencia/equipoRepository');
const empleadoRepo = require('../../repositories/asistencia/empleadoRepository');
const jornadaRepo = require('../../repositories/asistencia/jornadaRepository');
const eventoRepo = require('../../repositories/asistencia/jornadaEventoRepository');
const horarioAsignadoRepo = require('../../repositories/asistencia/horarioAsignadoRepository');
const { fechaLaboral, rangoDelMes, semanaCompleta, sumarDias } = require('../../utils/fechaBogota');
const XLSX = require('xlsx');
const reporteDiarioService = require('./reporteDiarioService');
const { NoAutorizadoError, NoEncontradoError, ValidacionError } = require('../../errors/AppError');
const { resumenConSemanas, totalesEquipo, aprobadasPorFecha } = require('../../domain/asistencia/resumenMensual');
const { calcularEstadoConDatos, calcularEstadosDelDia, construirTotales } = require('./jornadaCalculo');
const cierreService = require('./cierreService');
const { noHaLlegado } = require('../../domain/asistencia/reglasJornada');
const { veTodasLasCampanias, esCoordinador, veraPersonalEquipo, alcanceDeConsulta } = require('../../domain/asistencia/vistaTodasCampanias');
const asislockVista = require('./asislockVista');
const molineteVista = require('./molineteVista');
const novedadAsistenciaVista = require('./novedadAsistenciaVista');
const novedadEquipoRepo = require('../../repositories/asistencia/novedadEquipoRepository');
const { novedadDelDia, porEmpleado, novedadesPorFecha } = require('../../domain/asistencia/novedadesAsistencia');
const { usaAsislock } = require('../../domain/asistencia/fuenteMarcaje');
const { novedadDelHorario } = require('../../domain/asistencia/cambioTurno');

const alcanceGestion = require('./alcanceGestionService');

function requireUsersCompanyId(usersCompanyId) {
    if (!usersCompanyId) throw new NoEncontradoError('Tu usuario no está vinculado a una ficha de RRHH');
}

async function assertEmpleadoACargo(directorUsersCompanyId, empleadoId, conn) {
    // El director también responde por la gente de sus jefes (§178).
    const aCargo = await alcanceGestion.gestiona(directorUsersCompanyId, empleadoId, conn);
    if (!aCargo) throw new NoAutorizadoError('El empleado no está a su cargo');
}

// Para consultar basta con que la persona cuelgue de él en cualquier nivel (el director ve a la gente
// de sus jefes, §51). Para escribir —horarios, horas extra, correcciones— sigue siendo assertEmpleadoACargo.
// Quien ve todas las campañas (§68) consulta además a cualquier empleado con contrato activo.
async function assertEmpleadoEnArbol(directorUsersCompanyId, empleadoId) {
    if (await equipoRepo.esDelArbol(directorUsersCompanyId, empleadoId)) return;
    const extra = await consultaExtraDe(directorUsersCompanyId);
    if (extra) {
        const empleado = await empleadoRepo.findActivo(empleadoId);
        const visible = extra.todas || Boolean(extra.centroCostoIds?.includes(Number(empleado?.centro_costo_id)));
        if (empleado && visible) return;
    }
    throw new NoAutorizadoError('El empleado no está a su cargo');
}

// Qué más consulta, fuera de su equipo, y siempre en solo lectura:
//   - { todas: true }: los cargos que ven todas las campañas (§68, Director de Tecnología).
//   - { todas: false, campanias, centroCostoId }: el coordinador con equipo ve el resto del personal de SU CENTRO DE
//     COSTO (§101; en §98 era toda la campaña), para cubrir el equipo de un coordinador que faltó. `campanias` trae una
//     sola entrada para el filtro de la pantalla: la campaña de su contrato como clave y el centro de costo como nombre.
//   - null: solo su equipo.
// Se calcula en cada petición, por el cargo de su contrato activo, para que siga a RRHH.
async function consultaExtraDe(usersCompanyId) {
    if (!usersCompanyId) return null;
    const cargo = await equipoRepo.cargoDe(usersCompanyId);
    if (veTodasLasCampanias(cargo)) return { todas: true, campanias: null };
    if (!esCoordinador(cargo)) return null;
    const [tienePersonal, [centro], extras] = await Promise.all([
        equipoRepo.tienePersonalACargo(usersCompanyId),
        empleadoRepo.findCentroDeCoordinador(usersCompanyId),
        empleadoRepo.findCentrosExtraDeCoordinador(usersCompanyId)
    ]);
    // Sin gente a cargo solo ve su centro si tiene la excepción de §174 (caso Karen Camacho, §174.2).
    if (!tienePersonal && extras.length === 0) return null;
    return alcanceCoordinador(centro, extras);
}

// El alcance del coordinador: su centro de costo (§101) más los centros extra de la excepción por persona (§174,
// migración 133). `centroCostoIds` = todos sin repetir; el filtro de la pantalla lleva sus nombres unidos.
function alcanceCoordinador(centro, extras = []) {
    const ids = [...new Set([centro?.centro_costo_id, ...extras.map((e) => e.centro_costo_id)]
        .filter((id) => id != null).map(Number))];
    if (ids.length === 0) return null;
    const propio = centro ? Number(centro.centro_costo_id) : null;
    const otros = extras.filter((e) => Number(e.centro_costo_id) !== propio).map((e) => e.nombre);
    const filtro = centro ? [{ ...centro, nombre: [centro.nombre, ...otros].join(' + ') }] : [];
    return { todas: false, campanias: filtro, centroCostoId: ids[0], centroCostoIds: ids, conCentrosExtra: extras.length > 0 };
}

// Personal activo de todos sus centros, solo para el coordinador con centros extra (§174): las novedades de RRHH y el
// pasivo vacacional del equipo, que se arman con su árbol, suman a esa gente. Para los demás, nadie.
async function idsDeSusCentrosExtra(usersCompanyId) {
    const extra = await consultaExtraDe(usersCompanyId);
    if (!extra?.conCentrosExtra) return [];
    const roster = await empleadoRepo.findActivosPorCentroCosto(extra.centroCostoIds);
    return roster.map((e) => Number(e.users_company_id)).filter((id) => id !== Number(usersCompanyId));
}

// ¿Puede consultar ese alcance (todas las campañas o una) fuera de su equipo? Devuelve los empleados activos de ese
// alcance: los de la campaña (§68) o, para el coordinador, los de su centro de costo (§101).
async function rosterDeConsulta(usersCompanyId, consulta) {
    const extra = await consultaExtraDe(usersCompanyId);
    if (extra?.todas) return empleadoRepo.findActivosPorCampania(consulta.campaniaId);
    if (extra && consulta.tipo === 'campania' && extra.campanias.some((c) => Number(c.idcampania) === consulta.campaniaId)) {
        return empleadoRepo.findActivosPorCentroCosto(extra.centroCostoIds);
    }
    throw new NoAutorizadoError(extra ? 'Solo puedes consultar el personal de tu centro de costo' : 'Solo puedes consultar la asistencia de tu equipo');
}

// Cargos con consulta de la asistencia de todas las campañas (§68), por el cargo de su contrato activo.
// Se calcula en cada petición, como el resto de permisos del equipo, para que siga a RRHH.
async function veTodasLasCampaniasDe(usersCompanyId) {
    if (!usersCompanyId) return false;
    return veTodasLasCampanias(await equipoRepo.cargoDe(usersCompanyId));
}

// Campañas para el filtro de "Equipo": todas (§68) o, para el coordinador, su centro de costo (§101).
async function campaniasVisibles(usersCompanyId) {
    requireUsersCompanyId(usersCompanyId);
    const extra = await consultaExtraDe(usersCompanyId);
    if (!extra) throw new NoAutorizadoError('Solo puedes consultar la asistencia de tu equipo');
    return extra.todas ? empleadoRepo.findCampaniasConEmpleados() : extra.campanias;
}

// Personas activas del alcance (todas las campañas, una, o el centro de costo del coordinador), con la forma de
// las pantallas de equipo.
async function empleadosDeConsulta(usersCompanyId, consulta) {
    const roster = await rosterDeConsulta(usersCompanyId, consulta);
    return roster.map((e) => ({ ...e, jefe_inmediato: null, directo: null }));
}

// Coordinador (jefe inmediato) de cada persona, sin ocultar a quien consulta: el filtro "Coordinador" de Hoy y del
// Histórico lo usa para separar al equipo de cada coordinador del mismo centro de costo (§142).
const coordinadorDe = (e) => ({ coordinador_id: e.jefe_inmediato_id ?? null, coordinador: e.jefe_inmediato ?? null });

// La gente del árbol con la forma que esperan las pantallas de equipo. `jefe_area` = quién la gestiona,
// solo para la que no es directa (en la directa es él mismo). `jefe_inmediato` = su coordinador, salvo
// cuando es quien consulta (§57).
async function empleadosDelArbol(directorUsersCompanyId) {
    const empleados = await equipoRepo.listaEmpleadosDelArbol(directorUsersCompanyId);
    // `gestiona`: a quién le puede asignar horario. En un director, también la gente de sus jefes (§178).
    const gestionados = new Set(await alcanceGestion.gestionadosEntre(directorUsersCompanyId, empleados.map((e) => e.users_company_id)));
    return empleados.map((e) => ({
        ...e,
        gestiona: gestionados.has(e.users_company_id),
        nombre: e.nombre_propio,
        cedula: e.numero_identificacion,
        jefe_area: e.directo ? null : e.jefe,
        jefe_inmediato: e.jefe_inmediato_id === directorUsersCompanyId ? null : e.jefe_inmediato,
        ...coordinadorDe(e)
    }));
}

// Jefe de equipo = ficha que es jefe de área de algún contrato activo. Se calcula en cada
// consulta (no se guarda) para que siga a RRHH cuando cambia la jerarquía.
async function esJefeDeEquipo(usersCompanyId) {
    if (!usersCompanyId) return false;
    return equipoRepo.tieneEmpleadosACargo(usersCompanyId);
}

// Quién ve la vista "Equipo" (§57): jefe inmediato (coordinador), jefe de área o gestor de alguien.
// `puede_gestionar` = además gestiona la asistencia de alguien (horarios, horas extra, correcciones).
async function puedeVerEquipo(usersCompanyId) {
    if (!usersCompanyId) return false;
    if (await equipoRepo.tienePersonalACargo(usersCompanyId)) return true;
    // Quien ve todas las campañas (§68) o el coordinador con la excepción de centros de §174 aunque no tenga gente a cargo.
    return Boolean(await consultaExtraDe(usersCompanyId));
}

async function permisosEquipo(usersCompanyId) {
    if (!usersCompanyId) return { puede_ver: false, puede_gestionar: false, ver_todas_campanias: false, ver_campania: false, ver_personal: false, ver_retiros: false, ver_coordinadores: false };
    const [tienePersonal, puedeGestionar, extra, cargo] = await Promise.all([
        equipoRepo.tienePersonalACargo(usersCompanyId),
        equipoRepo.tieneEmpleadosACargo(usersCompanyId),
        consultaExtraDe(usersCompanyId),
        equipoRepo.cargoDe(usersCompanyId)
    ]);
    const verTodas = Boolean(extra?.todas);
    // ver_retiros (§122.1): la pestaña Retiros solo para quien está en `retiro_rm_cedulas` (Kevin Buitrago).
    const retiros = await require('./retiroEquipoService').pendientes({ usersCompanyId });
    // ver_coordinadores (§135): la pestaña Coordinadores solo para quien está en `cambio_coordinador_cedulas` y gestiona.
    const coordinadores = puedeGestionar && await require('./cambioCoordinadorService').autorizado(usersCompanyId);
    // ver_campania (§98, §101): el coordinador consulta además el personal de su centro de costo.
    // ver_personal (§115): pestaña Personal, solo jefes de área y directores (no coordinadores).
    return {
        puede_ver: tienePersonal || Boolean(extra), puede_gestionar: puedeGestionar, ver_todas_campanias: verTodas,
        ver_campania: Boolean(extra && !extra.todas), ver_personal: veraPersonalEquipo({ gestiona: puedeGestionar, cargo }),
        ver_retiros: Boolean(retiros?.aplica), ver_coordinadores: Boolean(coordinadores)
    };
}

async function cargoDe(usersCompanyId) {
    if (!usersCompanyId) return null;
    return equipoRepo.cargoDe(usersCompanyId);
}

// "Equipo hoy": toda la gente que cuelga de él. `directo` dice a quién gestiona él mismo (a esos les
// asigna horarios y les pide horas extra). Con `alcance` 'todas' o una `campaniaId`, quien ve todas las
// campañas (§68) consulta esa gente en vez de su equipo.
async function equipo(directorUsersCompanyId, { alcance, campaniaId } = {}) {
    requireUsersCompanyId(directorUsersCompanyId);
    const consulta = alcanceDeConsulta({ alcance, campaniaId });
    if (consulta.tipo === 'equipo') return estadoEnVivo(await personasVistaEquipo(directorUsersCompanyId));
    return estadoEnVivo(await empleadosDeConsulta(directorUsersCompanyId, consulta));
}

// La gente de "Equipo hoy" sin alcance: su árbol y, para el coordinador, el resto de su centro de costo (§101.1).
// La usan Hoy y los Horarios de consulta del coordinador (§146), para que las dos muestren a las mismas personas.
async function personasVistaEquipo(usersCompanyId) {
    requireUsersCompanyId(usersCompanyId);
    const arbol = await empleadosDelArbol(usersCompanyId);
    const delCentro = (await restoDeSuCentro(usersCompanyId, arbol)).map((e) => ({
        ...e,
        jefe_inmediato: e.jefe_inmediato_id === usersCompanyId ? null : e.jefe_inmediato,
        ...coordinadorDe(e),
        directo: null
    }));
    return [...arbol, ...delCentro];
}

// Coordinador (§101.1): su vista de Equipo es, sin desplegable, su equipo más el resto de su centro de costo (los de
// otros coordinadores del mismo centro), en solo consulta. Devuelve esos otros, sin repetir a los de su árbol. Para
// cualquier otro (jefe, director, quien ve todas las campañas) no agrega a nadie.
async function restoDeSuCentro(usersCompanyId, yaIncluidos) {
    const extra = await consultaExtraDe(usersCompanyId);
    if (!extra || extra.todas) return [];
    const ids = new Set(yaIncluidos.map((e) => Number(e.users_company_id)));
    const roster = await empleadoRepo.findActivosPorCentroCosto(extra.centroCostoIds);
    return roster.filter((e) => !ids.has(Number(e.users_company_id)) && Number(e.users_company_id) !== Number(usersCompanyId));
}

// Estado de hoy de una lista de personas, con su turno del día (§46-§47). Lo usan "Equipo hoy" del
// jefe y "Asistencia en vivo" de financiera. Sin chequeo de permisos: quien llama ya armó la lista
// con lo que puede ver. Todo en lote: financiera puede pedir cientos de personas a la vez.
async function estadoEnVivo(empleados) {
    const ahora = new Date();
    const fecha = fechaLaboral(ahora);
    const ids = empleados.map((e) => e.users_company_id);
    const [asislockPorEmpleado, estados, novedades, molinetePorEmpleado] = await Promise.all([
        asislockVista.resumenesDelDia(ids, fecha),
        calcularEstadosDelDia(ids, fecha, ahora),
        novedadEquipoRepo.vigentesDe(ids, fecha, fecha),
        molineteVista.primerasDelDia(ids, fecha)
    ]);
    const novedadesDe = porEmpleado(novedades);

    return empleados.map((empleado) => {
        const { estadoCalculado, horario, origenEntrada } = estados.get(empleado.users_company_id);
        // Novedad de RRHH de hoy (incapacidad, vacaciones, licencia…, §71): si cubre el día, no es "No ha llegado".
        const novedad = novedadDelDia(novedadesDe.get(empleado.users_company_id), fecha);
        return {
            users_company_id: empleado.users_company_id,
            nombre: empleado.nombre,
            cedula: empleado.cedula,
            cargo: empleado.cargo,
            campania: empleado.campania,
            centro_costo_id: empleado.centro_costo_id,
            centro_costo: empleado.centro_costo,
            jefe_area: empleado.jefe_area ?? null,
            jefe_inmediato: empleado.jefe_inmediato ?? null,
            coordinador_id: empleado.coordinador_id ?? null,
            coordinador: empleado.coordinador ?? null,
            directo: empleado.directo ?? null,
            gestiona: empleado.gestiona ?? null,
            turno: horario ? {
                plantilla: horario.plantilla,
                hora_entrada: horario.hora_entrada,
                hora_salida: horario.hora_salida,
                es_descanso: !!horario.es_descanso,
                // Día libre aprobado (novedad de asistencia, §86): un descanso que se muestra como "Libre".
                es_libre: !!horario.es_libre,
                // Turno que dejó una novedad de asistencia aprobada (cambio de turno, intercambio o libre, §103).
                novedad_asistencia: novedadDelHorario(horario.notas)
            } : null,
            estado: estadoCalculado.estado,
            // Sin entrada y su turno de hoy ya empezó (§62): en el monitor, 'No ha llegado' en vez de 'Sin iniciar'.
            // Con una novedad que cubre el día, tampoco (§71).
            no_ha_llegado: !novedad?.cubre_dia && noHaLlegado(estadoCalculado, horario, ahora),
            novedad,
            minutos_trabajados: estadoCalculado.minutosTrabajados,
            minutos_tarde: estadoCalculado.minutosTarde,
            segundos_tarde: estadoCalculado.segundosTarde,
            pausa_activa: estadoCalculado.pausaActiva,
            desconexion_activa: estadoCalculado.desconexionActiva,
            // Monitor del equipo (Hora Login · Nombre · Estado · Tiempo): la entrada del día y desde
            // cuándo está en su estado actual, con los segundos ya contados contra la hora del servidor.
            entrada_en: estadoCalculado.entradaEn ?? null,
            estado_desde: estadoCalculado.estadoDesde ?? null,
            segundos_en_estado: estadoCalculado.segundosEnEstado ?? null,
            // Acumulado del día por estado (conectado, break, baño, almuerzo, capacitación, desconectado).
            segundos_por_estado: estadoCalculado.segundosPorEstado ?? null,
            veces_por_estado: estadoCalculado.vecesPorEstado ?? null,
            // Tiempo total desde la entrada (primer login) y si sigue corriendo: hasta la salida, o hasta el
            // tope de una desconexión (fin de turno, §42).
            segundos_en_jornada: estadoCalculado.entradaEn ? estadoCalculado.segundosEnJornada : null,
            jornada_corre: !!estadoCalculado.cuentaJornada,
            alertas: estadoCalculado.alertas,
            asislock: asislockPorEmpleado[empleado.users_company_id] ?? null,
            // Primera marcación del molinete hoy (§137): al agente su entrada se la da AsisLock, pero si llegó a la
            // sede antes de conectarse, aquí se ve a qué hora pasó el molinete.
            primer_molinete: molinetePorEmpleado[empleado.users_company_id] ?? null,
            // Quien entra solo con el biométrico (molinete) no trae modalidad de AsisLock: la pantalla lo muestra así (§89).
            origen_entrada: origenEntrada ?? null,
            // Staff (técnicos, desarrolladores, analistas, jefes…): no entra a AsisLock y el monitor no le
            // muestra las columnas de pausas (§83).
            usa_asislock: usaAsislock({
                cargo: empleado.cargo,
                centroCosto: empleado.centro_costo,
                tieneAsislockHoy: !!asislockPorEmpleado[empleado.users_company_id]
            })
        };
    });
}

async function jornadasDe({ directorUsersCompanyId, empleadoId, desde, hasta }) {
    requireUsersCompanyId(directorUsersCompanyId);
    await assertEmpleadoEnArbol(directorUsersCompanyId, empleadoId);
    return jornadasDeEmpleado(empleadoId, desde, hasta);
}

async function trazabilidadDe({ directorUsersCompanyId, empleadoId, fecha }) {
    requireUsersCompanyId(directorUsersCompanyId);
    await assertEmpleadoEnArbol(directorUsersCompanyId, empleadoId);
    // Con el horario del día: el coordinador y el director (con gente de sus jefes) no pueden pedir
    // GET /horarios, que es de quien gestiona (§57).
    const [trazabilidad, [horario]] = await Promise.all([
        trazabilidadDeEmpleado(empleadoId, fecha),
        horarioAsignadoRepo.findRango(empleadoId, fecha, fecha)
    ]);
    return { ...trazabilidad, horario: horario ?? null };
}

// Sin chequeo de permisos: quien llama ya validó que puede ver a este empleado (el jefe con
// assertEmpleadoEnArbol, financiera por su rol).
async function jornadasDeEmpleado(empleadoId, desde, hasta) {
    await cierreService.normalizarRangoSiEsPasado(empleadoId, desde, hasta, new Date());
    return jornadaRepo.findRango(empleadoId, desde, hasta);
}

async function trazabilidadDeEmpleado(empleadoId, fecha) {
    await cierreService.normalizarSiEsPasada(empleadoId, fecha, new Date());

    const jornada = await jornadaRepo.findPorFecha(empleadoId, fecha);
    if (!jornada) throw new NoEncontradoError('No hay jornada registrada para esa fecha');

    const eventos = await eventoRepo.findByJornada(jornada.idjornada);
    const { estadoCalculado } = await calcularEstadoConDatos(empleadoId, fecha, jornada.idjornada, new Date());

    return {
        fecha,
        jornada: { ...jornada, ...estadoCalculado },
        asislock: await asislockVista.delDia(empleadoId, fecha),
        molinete: await molineteVista.delDia(empleadoId, fecha),
        // Cambios de turno y libres que tocan el día, con a qué hora se pidieron y se resolvieron (§86).
        novedades_asistencia: await novedadAsistenciaVista.delDia(empleadoId, fecha),
        eventos: eventos.map((e) => ({
            tipo: e.tipo,
            ocurrido_en: e.ocurrido_en.toISOString(),
            origen: e.origen,
            registrado_por_user_id: e.registrado_por_user_id,
            registrado_por_cuenta_id: e.registrado_por_cuenta_id ?? null,
            nota: e.nota
        }))
    };
}

async function estadisticasEquipo({ directorUsersCompanyId, desde, hasta }) {
    requireUsersCompanyId(directorUsersCompanyId);
    const empleados = await equipoRepo.listaEmpleadosDelArbol(directorUsersCompanyId);

    const porEmpleado = await Promise.all(empleados.map(async (empleado) => {
        await cierreService.normalizarRangoSiEsPasado(empleado.users_company_id, desde, hasta, new Date());
        const jornadas = await jornadaRepo.findRango(empleado.users_company_id, desde, hasta);
        const diasTrabajados = jornadas.filter((j) => j.estado !== 'pendiente' && j.estado !== 'ausente').length;
        const diasPuntuales = jornadas.filter((j) => j.minutos_tarde === 0 && j.estado !== 'pendiente').length;
        return {
            users_company_id: empleado.users_company_id,
            nombre: empleado.nombre_propio,
            dias_trabajados: diasTrabajados,
            ausencias: jornadas.filter((j) => j.estado === 'ausente').length,
            minutos_tarde_acumulados: jornadas.reduce((acc, j) => acc + j.minutos_tarde, 0),
            segundos_tarde_acumulados: jornadas.reduce((acc, j) => acc + (Number(j.segundos_tarde) || 0), 0),
            minutos_extra_acumulados: jornadas.reduce((acc, j) => acc + j.minutos_extra, 0),
            porcentaje_puntualidad: diasTrabajados > 0 ? Math.round((diasPuntuales / diasTrabajados) * 100) : null
        };
    }));

    return { desde, hasta, empleados: porEmpleado };
}

// Resumen mensual del equipo (asistencia.md §35): por empleado, los totales del mes y la grilla
// día a día, para que el jefe lleve la traza mes a mes. Normaliza los días pasados (cierre) para
// que las ausencias queden bien antes de agregar.
// Las filas base del histórico: su árbol, o la gente activa de una campaña (§68).
async function personasDelMes(directorUsersCompanyId, campaniaId) {
    const consulta = alcanceDeConsulta({ campaniaId });
    if (consulta.tipo === 'equipo') {
        const empleados = await equipoRepo.listaEmpleadosDelArbol(directorUsersCompanyId);
        const delArbol = empleados.map((empleado) => ({
            users_company_id: empleado.users_company_id,
            nombre: empleado.nombre_propio,
            documento: empleado.numero_identificacion,
            cargo: empleado.cargo,
            centro_costo: empleado.centro_costo,
            jefe_area: empleado.directo ? null : empleado.jefe,
            jefe_inmediato: empleado.jefe_inmediato_id === directorUsersCompanyId ? null : empleado.jefe_inmediato,
            ...coordinadorDe(empleado)
        }));
        const delCentro = (await restoDeSuCentro(directorUsersCompanyId, delArbol)).map((empleado) => ({
            users_company_id: empleado.users_company_id,
            nombre: empleado.nombre,
            documento: empleado.cedula,
            cargo: empleado.cargo,
            centro_costo: empleado.centro_costo,
            jefe_area: empleado.jefe_area,
            jefe_inmediato: empleado.jefe_inmediato_id === directorUsersCompanyId ? null : empleado.jefe_inmediato,
            ...coordinadorDe(empleado)
        }));
        return [...delArbol, ...delCentro];
    }
    const roster = await rosterDeConsulta(directorUsersCompanyId, consulta);
    return roster.map((empleado) => ({
        users_company_id: empleado.users_company_id,
        nombre: empleado.nombre,
        documento: empleado.cedula,
        cargo: empleado.cargo,
        campania: empleado.campania,
        centro_costo: empleado.centro_costo,
        jefe_area: empleado.jefe_area,
        jefe_inmediato: null
    }));
}

// Con una `campaniaId`, quien ve todas las campañas (§68) consulta el mes de esa campaña. Todas a la vez
// no: el histórico va campaña por campaña (el comparativo de toda la empresa es el de financiera).
async function resumenMensualEquipo({ directorUsersCompanyId, periodo, campaniaId = null }) {
    requireUsersCompanyId(directorUsersCompanyId);
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(periodo || '')) {
        throw new ValidacionError('El periodo debe tener el formato AAAA-MM');
    }
    const { desde, hasta } = rangoDelMes(periodo);
    const personas = await personasDelMes(directorUsersCompanyId, campaniaId);
    const ahora = new Date();

    const hoy = fechaLaboral(ahora);
    // Se lee de lunes a domingo de las semanas que cruzan el mes (§105): la estadística semanal cuenta la semana entera.
    const { lunes, domingo } = semanaCompleta(desde, hasta);
    const hastaHoy = domingo < hoy ? domingo : hoy;
    // Novedades de RRHH de todo el equipo en una consulta (§71): los días cubiertos no son ausencias.
    const ids = personas.map((p) => p.users_company_id);
    const [novedades, horarios, ingresos] = await Promise.all([
        novedadEquipoRepo.vigentesDe(ids, lunes, domingo),
        // Días de descanso del rango completo (§73): son la malla, no hechos, así que se ven también los que vienen.
        horarioAsignadoRepo.findRangoPorEmpleados(ids, lunes, domingo),
        // Fecha de ingreso (§167): lo anterior sale como "No vinculado", no como sin horario.
        empleadoRepo.fechasIngreso(ids)
    ]);
    const novedadesDe = porEmpleado(novedades);
    const descansosDe = descansosPorEmpleado(horarios);
    const libresDe = descansosPorEmpleado(horarios.filter((h) => h.es_libre));

    const filas = await Promise.all(personas.map(async (persona) => {
        await cierreService.normalizarRangoSiEsPasado(persona.users_company_id, lunes, domingo, ahora);
        const jornadas = await jornadaRepo.findRango(persona.users_company_id, lunes, domingo);
        // Hasta hoy: unas vacaciones que siguen la próxima semana no cuentan días que aún no pasan.
        const novedadesSemanas = novedadesPorFecha(novedadesDe.get(persona.users_company_id), lunes, hastaHoy);
        // Las que vienen solo se ven en la grilla (§166).
        const proximas = hastaHoy < domingo ? novedadesPorFecha(novedadesDe.get(persona.users_company_id), lunes <= hastaHoy ? sumarDias(hastaHoy, 1) : lunes, domingo) : new Map();
        // Novedades de asistencia aprobadas, también las que vienen (§103.2).
        const aprobadas = aprobadasPorFecha(horarios.filter((h) => h.users_company_id === persona.users_company_id));
        return {
            ...persona,
            ...resumenConSemanas({
                jornadas, novedades: novedadesSemanas, descansos: descansosDe.get(persona.users_company_id),
                libres: libresDe.get(persona.users_company_id), aprobadas, proximas, ingreso: ingresos.get(persona.users_company_id) || null
            }, desde, hasta)
        };
    }));
    filas.sort((a, b) => String(a.nombre).localeCompare(String(b.nombre)));

    return { periodo, desde, hasta, semanas_desde: lunes, semanas_hasta: domingo, empleados: filas, totales: totalesEquipo(filas) };
}

// Map users_company_id → Set de fechas 'AAAA-MM-DD' marcadas como descanso en su horario (§73).
function descansosPorEmpleado(horarios) {
    const mapa = new Map();
    for (const h of horarios) {
        if (!h.es_descanso) continue;
        const fecha = h.fecha instanceof Date ? h.fecha.toISOString().slice(0, 10) : String(h.fecha).slice(0, 10);
        if (!mapa.has(h.users_company_id)) mapa.set(h.users_company_id, new Set());
        mapa.get(h.users_company_id).add(fecha);
    }
    return mapa;
}

async function registrarEventoManual({ directorUsersCompanyId, jornadaId, tipo, nota, registradoPor }) {
    requireUsersCompanyId(directorUsersCompanyId);

    const conn = await db.getConnection();
    try {
        await conn.beginTransaction();

        const jornada = await jornadaRepo.findByIdParaActualizar(jornadaId, conn);
        if (!jornada) throw new NoEncontradoError('Jornada no encontrada');
        await assertEmpleadoACargo(directorUsersCompanyId, jornada.users_company_id, conn);

        await eventoRepo.insertar(
            { jornadaId: jornada.idjornada, tipo, origen: 'director', registradoPor, nota },
            conn
        );

        const fecha = jornada.fecha instanceof Date ? jornada.fecha.toISOString().slice(0, 10) : jornada.fecha;
        const { estadoCalculado, eventos } = await calcularEstadoConDatos(jornada.users_company_id, fecha, jornada.idjornada, new Date(), conn);
        await jornadaRepo.actualizarTotales(jornada.idjornada, construirTotales(estadoCalculado, eventos), conn);

        await conn.commit();
        return { success: true };
    } catch (error) {
        await conn.rollback();
        throw error;
    } finally {
        conn.release();
    }
}

/**
 * Excel del histórico del equipo (§141): el día a día por empleado con la forma de la plantilla de Workforce, de las
 * mismas personas que ve en el histórico (su árbol y su centro de costo, o la campaña que consulta), del mes hasta hoy.
 */
async function excelMensualEquipo({ directorUsersCompanyId, periodo, campaniaId = null }) {
    requireUsersCompanyId(directorUsersCompanyId);
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(periodo || '')) {
        throw new ValidacionError('El periodo debe tener el formato AAAA-MM');
    }
    const { desde, hasta } = rangoDelMes(periodo);
    const personas = await personasDelMes(directorUsersCompanyId, campaniaId);
    if (personas.length === 0) throw new NoEncontradoError('No hay personas en tu equipo para ese mes');
    const ids = [...new Set(personas.map((p) => p.users_company_id))];
    const libro = XLSX.utils.book_new();
    const conteo = await reporteDiarioService.agregarHojas(libro, ids, desde, hasta);
    const notas = XLSX.utils.aoa_to_sheet([
        ['Periodo', periodo], ['Desde', desde], ['Hasta', hasta < fechaLaboral(new Date()) ? hasta : fechaLaboral(new Date())],
        ['Personas', ids.length],
        ['Agentes', `${conteo.agentes.personas} personas · ${conteo.agentes.filas} días`],
        ['Biométrico', `${conteo.biometrico.personas} personas · ${conteo.biometrico.filas} días`],
        ...reporteDiarioService.NOTAS
    ]);
    notas['!cols'] = [{ wch: 16 }, { wch: 130 }];
    XLSX.utils.book_append_sheet(libro, notas, 'Notas');
    return {
        nombre: `asistencia_equipo_${periodo}.xlsx`,
        buffer: XLSX.write(libro, { type: 'buffer', bookType: 'xlsx', compression: true })
    };
}

module.exports = {
    personasVistaEquipo,
    idsDeSusCentrosExtra,
    alcanceCoordinador,
    excelMensualEquipo,
    estadoEnVivo,
    assertEmpleadoACargo,
    assertEmpleadoEnArbol,
    esJefeDeEquipo,
    puedeVerEquipo,
    permisosEquipo,
    veTodasLasCampaniasDe,
    rosterDeConsulta,
    campaniasVisibles,
    cargoDe,
    equipo,
    jornadasDe,
    trazabilidadDe,
    jornadasDeEmpleado,
    trazabilidadDeEmpleado,
    estadisticasEquipo,
    resumenMensualEquipo,
    registrarEventoManual
};
