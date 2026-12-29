const db = require('../../config/db');
const horarioPlantillaRepo = require('../../repositories/asistencia/horarioPlantillaRepository');
const horarioAsignadoRepo = require('../../repositories/asistencia/horarioAsignadoRepository');
const equipoRepo = require('../../repositories/asistencia/equipoRepository');
const empleadoRepo = require('../../repositories/asistencia/empleadoRepository');
const equipoService = require('./equipoService');
const alcanceGestion = require('./alcanceGestionService');
const notificacionService = require('./notificacionService');
const mallaHorarios = require('../../domain/asistencia/mallaHorarios');
const plantillaMalla = require('../../domain/asistencia/plantillaMalla');
const mallaRetroactiva = require('../../domain/asistencia/mallaRetroactiva');
const semanaMalla = require('../../domain/asistencia/semanaMalla');
const { marcasHorario } = require('../../domain/asistencia/marcasHorario');
const { coberturaMalla } = require('../../domain/asistencia/coberturaMalla');
const solicitudCambioTurnoRepo = require('../../repositories/asistencia/solicitudCambioTurnoRepository');
const horaExtraRepo = require('../../repositories/asistencia/horaExtraRepository');
const parametroRepo = require('../../repositories/asistencia/parametroRepository');
const novedadEquipoRepo = require('../../repositories/asistencia/novedadEquipoRepository');
const festivoRepo = require('../../repositories/asistencia/festivoRepository');
const jornadaRepo = require('../../repositories/asistencia/jornadaRepository');
const cierreService = require('./cierreService');
const recalculoDiaService = require('./recalculoDiaService');
// Después de guardar días pasados, trae su biométrico de ZKBio en segundo plano (§155).
const biometricoDiasPasadosService = require('./biometricoDiasPasadosService');
const { calcularEstadoConDatos, construirTotales } = require('./jornadaCalculo');
const { agregarListas } = require('../../utils/excelListas');
const { horasComoTexto } = require('../../utils/excelFechas');
const { fechaLaboral, sumarDias, semanaCompleta } = require('../../utils/fechaBogota');
const { alcanceDeConsulta } = require('../../domain/asistencia/vistaTodasCampanias');
const reglasWorkforce = require('../../domain/asistencia/horarioWorkforce');
const XLSX = require('xlsx');
const reportesExcel = require('../../domain/asistencia/reportesExcel');
const { NoAutorizadoError, NoEncontradoError, ReglaAsistenciaError, ValidacionError } = require('../../errors/AppError');

function requireUsersCompanyId(usersCompanyId) {
    if (!usersCompanyId) throw new NoEncontradoError('Tu usuario no está vinculado a una ficha de RRHH');
}

// Cada jefe ve y usa solo sus plantillas (dueño = su ficha, migración 066, asistencia.md §25).
// El director usa y edita además las de sus jefes (§178).
// La de otro jefe responde 404, igual que una que no existe, para no revelar las ajenas.
async function plantillaPropia(id, directorUsersCompanyId) {
    const plantilla = await horarioPlantillaRepo.findById(id);
    const duenos = await alcanceGestion.jefesDe(directorUsersCompanyId);
    if (!plantilla || !plantilla.activo || !duenos.includes(Number(plantilla.dueno_users_company_id))) {
        throw new NoEncontradoError('Plantilla no encontrada');
    }
    return plantilla;
}

// Centro de costo al que aplica la plantilla (083, §45): null = general. Undefined = no se toca
// (al actualizar). Solo se valida que exista: la plantilla es una sugerencia, no restringe a quién
// se le asigna.
async function centroCostoValido(centroCostoId) {
    if (centroCostoId === undefined) return undefined;
    if (centroCostoId === null || centroCostoId === '') return null;
    const id = Number(centroCostoId);
    if (!(await horarioPlantillaRepo.existeCentroCosto(id))) throw new ReglaAsistenciaError('El centro de costo no existe');
    return id;
}

// Las suyas primero: al cargar la malla, un turno igual se enlaza a la propia antes que a la de un jefe.
// `dueno` = el jefe dueño de la plantilla; null en las propias.
async function plantillasDe(directorUsersCompanyId) {
    const todas = await horarioPlantillaRepo.findPorDuenos(await alcanceGestion.jefesDe(directorUsersCompanyId));
    const esPropia = (p) => Number(p.dueno_users_company_id) === Number(directorUsersCompanyId);
    return [...todas.filter(esPropia).map((p) => ({ ...p, dueno: null })), ...todas.filter((p) => !esPropia(p))];
}

async function listarPlantillas({ directorUsersCompanyId }) {
    requireUsersCompanyId(directorUsersCompanyId);
    return plantillasDe(directorUsersCompanyId);
}

async function crearPlantilla({ directorUsersCompanyId, ...datos }) {
    requireUsersCompanyId(directorUsersCompanyId);
    const centroCostoId = await centroCostoValido(datos.centroCostoId);
    const id = await horarioPlantillaRepo.crear({ ...datos, centroCostoId, duenoUsersCompanyId: directorUsersCompanyId });
    return { success: true, idhorario_plantilla: id };
}

async function actualizarPlantilla({ directorUsersCompanyId, id, campos }) {
    requireUsersCompanyId(directorUsersCompanyId);
    await plantillaPropia(id, directorUsersCompanyId);
    await horarioPlantillaRepo.actualizar(id, { ...campos, centroCostoId: await centroCostoValido(campos.centroCostoId) });
    return { success: true };
}

async function eliminarPlantilla({ directorUsersCompanyId, id }) {
    requireUsersCompanyId(directorUsersCompanyId);
    await plantillaPropia(id, directorUsersCompanyId);
    await horarioPlantillaRepo.desactivar(id);
    return { success: true };
}

// Fechas del rango [desde, hasta] que caen en los días de la semana pedidos (1=lunes..7=domingo).
function generarFechas(desde, hasta, diasSemana) {
    const fechas = [];
    const cursor = new Date(`${desde}T00:00:00Z`);
    const fin = new Date(`${hasta}T00:00:00Z`);
    while (cursor <= fin) {
        const diaIso = cursor.getUTCDay() === 0 ? 7 : cursor.getUTCDay();
        if (!diasSemana || diasSemana.length === 0 || diasSemana.includes(diaIso)) {
            fechas.push(cursor.toISOString().slice(0, 10));
        }
        cursor.setUTCDate(cursor.getUTCDate() + 1);
    }
    return fechas;
}

async function asignarMasivo({ directorUsersCompanyId, empleados, desde, hasta, diasSemana, plantillaId, valores, modalidad = null, creadoPor }) {
    requireUsersCompanyId(directorUsersCompanyId);
    // Todo el equipo en una consulta (con "Seleccionar todos" pueden ser 100+ personas).
    const idsPedidos = [...new Set(empleados.map(Number))];
    const aCargo = new Set(await alcanceGestion.gestionadosEntre(directorUsersCompanyId, idsPedidos));
    if (idsPedidos.some((id) => !aCargo.has(id))) throw new NoAutorizadoError('El empleado no está a su cargo');

    let datosHorario = valores;
    if (plantillaId) {
        const plantilla = await plantillaPropia(plantillaId, directorUsersCompanyId);
        datosHorario = {
            horaEntrada: plantilla.hora_entrada,
            horaSalida: plantilla.hora_salida,
            minutosAlmuerzo: plantilla.minutos_almuerzo,
            horaAlmuerzoInicio: plantilla.hora_almuerzo_inicio,
            toleranciaEntradaMin: plantilla.tolerancia_entrada_min
        };
    }
    if (!datosHorario || !datosHorario.horaEntrada || !datosHorario.horaSalida) {
        throw new ReglaAsistenciaError('Debe indicar plantilla_id o los valores de horario (hora_entrada, hora_salida)');
    }

    const fechas = generarFechas(desde, hasta, diasSemana);
    const filas = idsPedidos.flatMap((empleadoId) => fechas.map((fecha) => ({
        usersCompanyId: empleadoId,
        fecha,
        horarioPlantillaId: plantillaId ?? null,
        horaEntrada: datosHorario.horaEntrada,
        horaSalida: datosHorario.horaSalida,
        minutosAlmuerzo: datosHorario.minutosAlmuerzo,
        horaAlmuerzoInicio: datosHorario.horaAlmuerzoInicio,
        toleranciaEntradaMin: datosHorario.toleranciaEntradaMin,
        esDescanso: false,
        // null conserva la modalidad que ya tuviera el día (§58).
        modalidad,
        creadoPor,
        notas: null
    })));

    // Todo o nada: una asignación a medio camino dejaría parte del equipo sin horario.
    const conn = await db.getConnection();
    try {
        await conn.beginTransaction();
        await horarioAsignadoRepo.insertarVarios(filas, conn);
        await conn.commit();
    } catch (error) {
        await conn.rollback();
        throw error;
    } finally {
        conn.release();
    }
    return { success: true, horarios_creados: filas.length };
}

// Sin alcance: los horarios de su equipo. Con `alcance` 'todas' o una `campaniaId`, quien ve todas las
// campañas (§68) consulta los de esa gente, en solo lectura (§74): asignar, editar y borrar siguen
// exigiendo que el empleado esté a su cargo.
async function consultarHorarios({ directorUsersCompanyId, empleadoId, desde, hasta, alcance, campaniaId }) {
    requireUsersCompanyId(directorUsersCompanyId);
    const consulta = alcanceDeConsulta({ alcance, campaniaId });
    if (consulta.tipo !== 'equipo') {
        // Todas las campañas (§68) o el centro de costo del coordinador (§101), en solo lectura.
        const roster = await equipoService.rosterDeConsulta(directorUsersCompanyId, consulta);
        return horarioAsignadoRepo.findConTrazaPorEmpleados(roster.map((e) => e.users_company_id), desde, hasta);
    }
    // Cada horario trae quién lo subió y quién lo editó (asignado_por / modificado_por, §157).
    if (empleadoId) {
        await equipoService.assertEmpleadoACargo(directorUsersCompanyId, empleadoId);
        return horarioAsignadoRepo.findConTrazaPorEmpleados([empleadoId], desde, hasta);
    }
    const empleados = await alcanceGestion.listaGestionados(directorUsersCompanyId);
    return horarioAsignadoRepo.findConTrazaPorEmpleados(empleados.map((e) => e.users_company_id), desde, hasta);
}

/**
 * Marcas de la grilla de Horarios (§108): novedades de asistencia (cambio de horario, intercambio, libre) pendientes o
 * aprobadas y horas extra pendientes o aprobadas de las mismas personas y días que `consultarHorarios`.
 */
async function marcasDeHorarios({ directorUsersCompanyId, desde, hasta, alcance, campaniaId }) {
    requireUsersCompanyId(directorUsersCompanyId);
    const consulta = alcanceDeConsulta({ alcance, campaniaId });
    const personas = consulta.tipo !== 'equipo'
        ? await equipoService.rosterDeConsulta(directorUsersCompanyId, consulta)
        : await alcanceGestion.listaGestionados(directorUsersCompanyId);
    return marcasDe(personas.map((e) => e.users_company_id), desde, hasta);
}

async function marcasDe(ids, desde, hasta) {
    if (ids.length === 0) return { cambios: [], horas_extra: [], novedades: [] };
    const [diasSolicitud, horasExtra, novedades] = await Promise.all([
        solicitudCambioTurnoRepo.findDiasEntre(ids, desde, hasta),
        horaExtraRepo.findActivasPorEmpleadosEntre(ids, desde, hasta),
        // Novedades de RRHH (§161): esos días no le faltan horario a la persona. Solo tipo y fechas.
        novedadEquipoRepo.vigentesDe(ids, desde, hasta)
    ]);
    const intercambios = [...new Set(diasSolicitud.filter((d) => d.tipo === 'intercambio').map((d) => d.solicitud_id))];
    const [diasContraparte, tramos] = await Promise.all([
        solicitudCambioTurnoRepo.findDias(intercambios),
        horaExtraRepo.findTramosPorHorasExtra(horasExtra.map((h) => h.idhora_extra))
    ]);
    return { ...marcasHorario({ diasSolicitud, diasContraparte, horasExtra, tramos }), novedades: novedades.map(novedadDelRango) };
}

// --- Horarios del equipo en solo consulta (§146) ------------------------------------------------
// El coordinador ve los horarios de las mismas personas que en "Equipo hoy": su equipo y el resto de su centro de
// costo. Solo lectura: no hay ruta de escritura con este alcance.
const MAX_DIAS_CONSULTA_HORARIOS = 62;

async function idsVistaEquipo(usersCompanyId, desde, hasta) {
    requireUsersCompanyId(usersCompanyId);
    if (!desde || !hasta || hasta < desde) throw new ValidacionError('Indique el rango de fechas (desde y hasta)');
    if (sumarDias(desde, MAX_DIAS_CONSULTA_HORARIOS) < hasta) {
        throw new ReglaAsistenciaError(`Se consultan hasta ${MAX_DIAS_CONSULTA_HORARIOS} días de horarios a la vez`);
    }
    const personas = await equipoService.personasVistaEquipo(usersCompanyId);
    return [...new Set(personas.map((e) => Number(e.users_company_id)))];
}

async function horariosVistaEquipo({ usersCompanyId, desde, hasta }) {
    const ids = await idsVistaEquipo(usersCompanyId, desde, hasta);
    if (ids.length === 0) return [];
    return horarioAsignadoRepo.findConTrazaPorEmpleados(ids, desde, hasta);
}

/**
 * Plantilla de la malla para el coordinador (§152), solo descarga: la misma de los jefes (§75) con la gente que ve en
 * Equipo —su equipo y el resto de su centro de costo—, o solo la gente directa de un coordinador (`coordinadorId`, su
 * jefe inmediato). Días pasados hasta 62 atrás y futuros; hasta 62 días por plantilla. No hay ruta para cargarla.
 */
async function plantillaMallaVistaEquipo({ usersCompanyId, desde, hasta, coordinadorId = null }) {
    requireUsersCompanyId(usersCompanyId);
    const coordinador = coordinadorId ? Number(coordinadorId) : null;
    const equipoDe = async () => {
        const personas = await equipoService.personasVistaEquipo(usersCompanyId);
        const ids = personas
            .filter((p) => coordinador == null || Number(p.coordinador_id) === coordinador)
            .map((p) => Number(p.users_company_id));
        return equipoRepo.listaEmpleadosPorIds([...new Set(ids)]);
    };
    return plantillaMallaDe({
        desde, hasta, equipoDe,
        sinPersonal: coordinador == null ? 'No hay personas en tu equipo ni en tu centro de costo' : 'Ese coordinador no tiene personas a cargo en tu centro de costo',
        prefijo: coordinador == null ? 'plantilla_malla_equipo' : `plantilla_malla_coordinador_${coordinador}`,
        desdeMinimo: desdeMinimoWorkforce(fechaLaboral(new Date()))
    });
}

async function marcasVistaEquipo({ usersCompanyId, desde, hasta }) {
    return marcasDe(await idsVistaEquipo(usersCompanyId, desde, hasta), desde, hasta);
}

async function actualizarAsignacion({ directorUsersCompanyId, idhorarioAsignado, campos, modificadoPor = null }) {
    requireUsersCompanyId(directorUsersCompanyId);
    const asignacion = await horarioAsignadoRepo.findById(idhorarioAsignado);
    if (!asignacion) throw new NoEncontradoError('Horario asignado no encontrado');
    await equipoService.assertEmpleadoACargo(directorUsersCompanyId, asignacion.users_company_id);
    // Quién y cuándo lo editó (§67, migración 115).
    await horarioAsignadoRepo.actualizar(idhorarioAsignado, campos, undefined, modificadoPor);
    return { success: true };
}

async function eliminarAsignacion({ directorUsersCompanyId, idhorarioAsignado }) {
    requireUsersCompanyId(directorUsersCompanyId);
    const asignacion = await horarioAsignadoRepo.findById(idhorarioAsignado);
    if (!asignacion) throw new NoEncontradoError('Horario asignado no encontrado');
    await equipoService.assertEmpleadoACargo(directorUsersCompanyId, asignacion.users_company_id);
    await horarioAsignadoRepo.eliminar(idhorarioAsignado);
    return { success: true };
}

// --- Malla de horarios en Excel (§55) ---------------------------------------------------------

// Hoja con la malla: la primera cuyas columnas se reconocen (Mallas1.xlsx trae además una "Hoja1"
// vacía). Si ninguna, la primera con datos, para que el error diga qué columnas faltan.
function leerArchivoMalla(buffer) {
    if (!buffer || buffer.length === 0) throw new ValidacionError('Adjunte el archivo de Excel con la malla');
    let libro;
    try {
        libro = XLSX.read(buffer, { type: 'buffer' });
    } catch {
        throw new ValidacionError('No se pudo leer el archivo: verifique que sea un Excel (.xlsx o .xls)');
    }
    let primeraConDatos = null;
    for (const nombre of libro.SheetNames) {
        const filas = XLSX.utils.sheet_to_json(libro.Sheets[nombre], { raw: true, defval: null });
        if (filas.length === 0) continue;
        const lectura = mallaHorarios.leerMalla(filas);
        if (lectura.faltantes.length === 0) return { hoja: nombre, ...lectura };
        primeraConDatos ??= { hoja: nombre, ...lectura };
    }
    if (!primeraConDatos) throw new ValidacionError('El archivo no tiene filas');
    throw new ValidacionError(
        `La hoja "${primeraConDatos.hoja}" no tiene las columnas obligatorias: ${primeraConDatos.faltantes.join(', ')}. ` +
        'Se esperan al menos Cedula, Fecha, Entrada (o Entrada_Final) y Salida (o Salida_Final).'
    );
}

const claveFecha = (fecha) => (fecha instanceof Date ? fecha.toISOString().slice(0, 10) : String(fecha).slice(0, 10));

async function planDeMalla(directorUsersCompanyId, buffer, rango = null) {
    requireUsersCompanyId(directorUsersCompanyId);
    return planDeMallaCon({
        buffer, rango,
        equipoDe: () => alcanceGestion.listaGestionados(directorUsersCompanyId),
        plantillasDe: () => plantillasDe(directorUsersCompanyId)
    });
}

/**
 * Plan de la malla contra un "equipo": el del jefe, o todos los vigentes para Workforce (§67). Sin `plantillasDe`
 * no se buscan ni se crean plantillas: los horarios quedan sin plantilla (Workforce no tiene plantillas propias).
 */
async function planDeMallaCon({ buffer, rango = null, equipoDe, plantillasDe = null, desdeMinimo = null }) {
    const leida = leerArchivoMalla(buffer);
    // Carga retroactiva (§76): solo los días del rango (registros y errores), y el rango cuenta como "de hoy en adelante".
    const enRango = (f) => !rango || (f && f >= rango.desde && f <= rango.hasta);
    const lectura = rango
        ? { ...leida, registros: leida.registros.filter((r) => enRango(r.fecha)), errores: leida.errores.filter((e) => !e.fecha || enRango(e.fecha)) }
        : leida;
    // Desde qué día se carga: hoy (jefes), el inicio del rango (§76) o `desdeMinimo` (Workforce, 62 días atrás, §78).
    const hoyReal = fechaLaboral(new Date());
    const hoy = rango ? rango.desde : (desdeMinimo ?? hoyReal);

    const equipoLista = await equipoDe();
    const equipo = new Map(equipoLista
        .filter((e) => e.numero_identificacion)
        .map((e) => [String(e.numero_identificacion).trim(), e]));
    // PPT con los 7 dígitos en la malla → la ficha con 600 (§69, §76).
    lectura.registros = mallaHorarios.homologarPpt(lectura.registros, equipo);
    const cedulas = [...new Set(lectura.registros.map((r) => r.cedula))];
    const [existentesRrhh, retiradas] = await Promise.all([
        empleadoRepo.findNumerosExistentes(cedulas), empleadoRepo.findNumerosRetirados(cedulas)
    ]);
    const cedulasRrhh = new Set(existentesRrhh);
    const cedulasRetiradas = new Set(retiradas);

    const vigentes = lectura.registros.filter((r) => r.fecha >= hoy && equipo.has(r.cedula));
    const ids = [...new Set(vigentes.map((r) => equipo.get(r.cedula).users_company_id))];
    const fechas = vigentes.map((r) => r.fecha).sort();
    const existentes = new Map();
    if (ids.length > 0) {
        for (const h of await horarioAsignadoRepo.findRangoPorEmpleados(ids, fechas[0], fechas[fechas.length - 1])) {
            existentes.set(`${h.users_company_id}|${claveFecha(h.fecha)}`, h);
        }
    }
    const plantillas = plantillasDe ? await plantillasDe() : [];
    const plan = mallaHorarios.planificar({ registros: lectura.registros, hoy, equipo, cedulasRrhh, cedulasRetiradas, existentes, plantillas });
    if (!plantillasDe) {
        plan.plantillasNuevas = [];
        for (const f of plan.filas) { f.plantillaNueva = null; f.plantilla = null; }
    }
    // 42 h ordinarias por semana (menos solo con festivo, §168) y los domingos al 90 % o 115 % (§90, §160). La carga retroactiva (§76) no lo exige: corrige días
    // que ya pasaron. Workforce (§78) tampoco en las semanas que ya terminaron: solo desde el lunes de esta semana.
    plan.semanas = rango ? { desajustes: [], sinValidar: [], domingos: [] }
        : await validarSemanasDelPlan(plan, semanaCompleta(hoyReal, hoyReal).lunes);
    return { lectura, plan, hoy: rango ? hoy : hoyReal, equipo: equipoLista };
}

// Semanas completas (lunes a domingo) de cada persona del equipo que trae el Excel: lo del Excel más lo ya cargado
// en los días que no trae, y las novedades de RRHH de esas semanas (§90).
async function validarSemanasDelPlan(plan, desde = null) {
    const { horas_semanales_malla: horasSemana } = await parametroRepo.obtener();
    if (!Number.isFinite(horasSemana) || horasSemana <= 0) {
        throw new ReglaAsistenciaError('Falta el parámetro horas_semanales_malla (migración 110): no se puede validar la malla');
    }
    const filas = plan.filas.filter((f) => ['nuevo', 'reemplaza', 'igual'].includes(f.estado) && (!desde || f.fecha >= desde));
    const rango = semanaMalla.rangoDeSemanas(filas.map((f) => f.fecha));
    if (!rango) return { desajustes: [], sinValidar: [], domingos: [] };
    const ids = [...new Set(filas.map((f) => f.users_company_id))];
    const diasRango = [];
    for (let f = rango.desde; f <= rango.hasta; f = sumarDias(f, 1)) diasRango.push(f);
    const [horarios, novedadesRrhh, festivos] = await Promise.all([
        horarioAsignadoRepo.findRangoPorEmpleados(ids, rango.desde, rango.hasta),
        novedadEquipoRepo.vigentesDe(ids, rango.desde, rango.hasta),
        festivoRepo.sonFestivos(diasRango)
    ]);
    const existentes = new Map(horarios.map((h) => [`${h.users_company_id}|${claveFecha(h.fecha)}`, h]));
    return semanaMalla.validarSemanas({ filas, existentes, novedadesRrhh, minutosSemana: horasSemana * 60, festivos });
}

// Mensaje cuando la malla no cuadra: no se carga nada.
const mensajeDesajustes = (desajustes) => {
    const personas = new Set(desajustes.map((d) => d.users_company_id)).size;
    return `No se cargó la malla: ${personas} ${personas === 1 ? 'persona no cumple' : 'personas no cumplen'} las horas semanales. Corrige las filas indicadas y vuelve a subirla.`;
};

// Personas omitidas (retiradas, antes de su ingreso, no están a cargo o no existen en RRHH), una línea por persona.
const ESTADOS_OMITIDOS = ['retirado', 'antes_ingreso', 'no_a_cargo', 'no_encontrado'];
function omitidosPorPersona(filas) {
    const porCedula = new Map();
    for (const f of filas) {
        if (!ESTADOS_OMITIDOS.includes(f.estado)) continue;
        const p = porCedula.get(f.cedula) ?? { cedula: f.cedula, nombre: f.nombre, estado: f.estado, dias: 0 };
        p.dias++;
        porCedula.set(f.cedula, p);
    }
    return [...porCedula.values()].sort((a, b) => (a.nombre ?? '').localeCompare(b.nombre ?? ''));
}

const MAX_ERRORES_RESPUESTA = 500;

/** Lee la malla y dice qué haría, sin escribir nada. */
async function previsualizarMalla({ directorUsersCompanyId, buffer }) {
    return respuestaPrevia(await planDeMalla(directorUsersCompanyId, buffer));
}

function respuestaPrevia({ lectura, plan, hoy }) {
    const delEquipo = plan.filas.filter((f) => ['nuevo', 'reemplaza', 'igual'].includes(f.estado));
    return {
        success: true,
        hoja: lectura.hoja,
        hoy,
        resumen: {
            ...plan.resumen, errores: lectura.errores.length, sin_diligenciar: lectura.sinDiligenciar ?? 0,
            desajustes_semana: plan.semanas.desajustes.length, semanas_sin_validar: plan.semanas.sinValidar.length,
            domingos: plan.semanas.domingos.length
        },
        // §90: con un solo desajuste no se carga nada. `puede_aplicar` lo dice para que la pantalla no ofrezca el botón.
        puede_aplicar: plan.semanas.desajustes.length === 0,
        desajustes_semana: plan.semanas.desajustes.slice(0, MAX_ERRORES_RESPUESTA),
        semanas_sin_validar: plan.semanas.sinValidar.slice(0, MAX_ERRORES_RESPUESTA),
        // §107: domingos trabajados de las semanas que cuadran, con sus minutos al 90 % y al 115 %.
        domingos: plan.semanas.domingos.slice(0, MAX_ERRORES_RESPUESTA),
        horarios: delEquipo.map((f) => ({
            fila: f.fila,
            users_company_id: f.users_company_id,
            cedula: f.cedula,
            nombre: f.nombre_rrhh ?? f.nombre,
            fecha: f.fecha,
            estado: f.estado,
            es_descanso: f.esDescanso,
            hora_entrada: f.horaEntrada,
            hora_salida: f.horaSalida,
            minutos_almuerzo: f.minutosAlmuerzo,
            modalidad: f.modalidad ?? null,
            notas: f.notas,
            plantilla: f.plantilla,
            plantilla_nueva: Boolean(f.plantillaNueva),
            anterior: f.anterior
        })),
        plantillas_nuevas: plan.plantillasNuevas.map((p) => ({
            nombre: p.nombre, hora_entrada: p.horaEntrada, hora_salida: p.horaSalida, minutos_almuerzo: p.minutosAlmuerzo
        })),
        omitidos: omitidosPorPersona(plan.filas),
        errores: lectura.errores.slice(0, MAX_ERRORES_RESPUESTA),
        truncado: Boolean(lectura.truncado)
    };
}

// --- Plantilla de cargue de la malla (§75) -------------------------------------------------------

const INSTRUCCIONES = (desde, hasta) => [
    ['Plantilla de la malla de horarios de tu equipo'],
    [`Del ${desde.split('-').reverse().join('/')} al ${hasta.split('-').reverse().join('/')}. Una fila por persona y día.`],
    [],
    ['Cómo llenarla'],
    ['1. Entrada y Salida en hora de 24 horas: 08:00, 17:00. Almuerzo es la duración: 00:30 = 30 minutos, 01:00 = una hora.'],
    ['2. Modelo Trabajo: elige de la lista Presencial o Trabajo en casa. Viene precargado con el del día o el del contrato; cámbialo si ese día es distinto.'],
    ['3. Descanso: deja Entrada y Salida vacías y elige en Novedad DESCANSO. Las incapacidades, vacaciones y licencias las registra RRHH como novedad.'],
    ['4. Si la persona ya tenía horario ese día, viene precargado: cámbialo solo si hace falta.'],
    ['5. Las filas que dejes sin Entrada, Salida ni Novedad no se cargan: ese día queda como estaba.'],
    ['6. No cambies Cedula ni Fecha. Nombre, Cargo y Centro de costo son informativos.'],
    ['7. Los turnos que cruzan la medianoche (salida antes de la entrada) no se pueden cargar.'],
    ['8. Horas por semana (lunes a domingo, sin el almuerzo): 42 horas ordinarias, ni más ni menos. Solo una semana con algún día festivo puede tener menos de 42. Si una sola persona no cumple, no se carga nada y la vista previa dice qué filas corregir. Las semanas con vacaciones, incapacidad u otra novedad no se revisan.'],
    ['9. Caso 1 - Trabaja de lunes a domingo sin ningún descanso: las 42 horas se cuentan de lunes a sábado y todo el domingo se paga como extra dominical al 115 %.'],
    ['10. Caso 2 - Descansa el domingo: las 42 horas se cuentan de lunes a sábado.'],
    ['11. Caso 3 - Descansa cualquier día entre semana y trabaja el domingo: el domingo cuenta dentro de las 42 horas y se paga como dominical al 90 %.'],
    ['12. Festivos: sus horas cuentan dentro de las 42, pero no es obligatorio trabajarlos: la semana con festivo puede quedar en menos de 42. Si se trabajan, se pagan con el recargo festivo. Un festivo sin horas cuenta como día de descanso.'],
    [],
    ['Cuando termines, súbela en Horarios → Cargar malla. Primero verás una vista previa y después la aplicas.']
];

/** Libro de la plantilla: hoja Malla (primera, la que se lee al subirla) e Instrucciones. */
function libroPlantillaMalla(filas, desde, hasta) {
    const { ENCABEZADOS } = plantillaMalla;
    const ws = XLSX.utils.json_to_sheet(filas, { header: ENCABEZADOS });
    // Fecha real (número de serie con formato), para que Excel la filtre por año/mes/día.
    const colFecha = ENCABEZADOS.indexOf('Fecha');
    filas.forEach((f, i) => {
        const celda = ws[XLSX.utils.encode_cell({ r: i + 1, c: colFecha })];
        const [a, m, d] = f.Fecha.split('-').map(Number);
        Object.assign(celda, { t: 'n', v: Date.UTC(a, m - 1, d) / 86400000 + 25569, z: 'dd/mm/yyyy' });
    });
    // Horas como texto: 00:30 se ve 00:30 también en la barra de fórmulas (§90.2).
    horasComoTexto(ws, XLSX, ['Entrada', 'Salida', 'Almuerzo']);
    ws['!cols'] = [14, 34, 28, 26, 12, 10, 10, 10, 14, 18].map((wch) => ({ wch }));
    ws['!autofilter'] = { ref: XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: Math.max(filas.length, 1), c: ENCABEZADOS.length - 1 } }) };

    const instrucciones = XLSX.utils.aoa_to_sheet(INSTRUCCIONES(desde, hasta));
    instrucciones['!cols'] = [{ wch: 130 }];

    const libro = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(libro, ws, 'Malla');
    XLSX.utils.book_append_sheet(libro, instrucciones, 'Instrucciones');
    const buffer = XLSX.write(libro, { type: 'buffer', bookType: 'xlsx', compression: true });

    const ultima = Math.max(filas.length + 1, 2);
    const col = (nombre) => XLSX.utils.encode_col(ENCABEZADOS.indexOf(nombre));
    return agregarListas(buffer, 1, [
        {
            rango: `${col('Novedad')}2:${col('Novedad')}${ultima}`,
            // Solo DESCANSO (§90.1): las ausencias (incapacidad, vacaciones, licencias…) las registra RRHH como novedad,
            // no el jefe en la malla. El cargue sigue aceptando las demás si vienen escritas o precargadas.
            opciones: ['DESCANSO'],
            titulo: 'Novedad',
            mensaje: 'Solo para días de descanso: deja Entrada y Salida vacías.'
        },
        {
            rango: `${col('Modelo Trabajo')}2:${col('Modelo Trabajo')}${ultima}`,
            opciones: Object.values(plantillaMalla.MODELOS),
            titulo: 'Modelo de trabajo',
            mensaje: 'Presencial o Trabajo en casa ese día.'
        }
    ]);
}

/**
 * Plantilla de cargue de la malla con el equipo directo del jefe (§75): cédula, nombre, cargo y centro de costo de
 * cada persona, una fila por día del rango (por defecto, hoy y los 6 días siguientes), con lo que ya tenga asignado.
 */
/**
 * Plantilla de la malla del jefe (§75) con su equipo directo; con `centroCostoId` (§111), solo las personas de ese centro
 * de costo. Sin centro, todo el equipo, como antes.
 */
async function plantillaMallaExcel({ directorUsersCompanyId, desde, hasta, centroCostoId = null }) {
    requireUsersCompanyId(directorUsersCompanyId);
    const centro = centroCostoId == null || centroCostoId === '' ? null : Number(centroCostoId);
    const equipoDe = async () => {
        const equipo = await alcanceGestion.listaGestionados(directorUsersCompanyId);
        return centro == null ? equipo : equipo.filter((e) => Number(e.centro_costo_id) === centro);
    };
    return plantillaMallaDe({
        desde, hasta, equipoDe,
        sinPersonal: centro == null ? 'No tienes personal a cargo para armar la plantilla' : 'No tienes personal a cargo en ese centro de costo',
        prefijo: centro == null ? 'plantilla_malla' : `plantilla_malla_cc${centro}`
    });
}

async function plantillaMallaDe({ desde, hasta, equipoDe, sinPersonal, prefijo = 'plantilla_malla', desdeMinimo = null }) {
    const hoy = fechaLaboral(new Date());
    const inicio = desde || hoy;
    const fin = hasta || sumarDias(inicio, 6);
    const fechas = [];
    for (let f = inicio; f <= fin && fechas.length <= plantillaMalla.MAX_DIAS; f = sumarDias(f, 1)) fechas.push(f);
    const error = plantillaMalla.errorDeRango(inicio, fin, hoy, fechas.length, desdeMinimo ?? hoy);
    if (error) throw new ReglaAsistenciaError(error);

    const equipo = await equipoDe();
    if (equipo.length === 0) throw new ReglaAsistenciaError(sinPersonal);
    const existentes = new Map();
    for (const h of await horarioAsignadoRepo.findRangoPorEmpleados(equipo.map((e) => e.users_company_id), inicio, fin)) {
        existentes.set(`${h.users_company_id}|${claveFecha(h.fecha)}`, h);
    }
    const filas = plantillaMalla.filasPlantilla({ equipo, fechas, existentes });
    return {
        nombre: `${prefijo}_${inicio}_a_${fin}.xlsx`,
        buffer: libroPlantillaMalla(filas, inicio, fin),
        personas: new Set(filas.map((f) => f.Cedula)).size
    };
}

/**
 * Aplica la malla: los días de hoy en adelante del equipo directo, en una sola transacción. Los turnos
 * sin plantilla igual del jefe se vuelven plantillas suyas (generales) en la misma transacción.
 */
async function aplicarMalla({ directorUsersCompanyId, buffer, creadoPor }) {
    const { plan, hoy } = await planDeMalla(directorUsersCompanyId, buffer);
    const resultado = await aplicarPlanMalla({ plan, hoy, directorUsersCompanyId, creadoPor });
    return { ...resultado, cobertura: await coberturaDespuesDeMalla({ directorUsersCompanyId, plan, hoy }) };
}

/**
 * Después de cargar la malla (§110): quién del equipo directo del jefe quedó con días sin horario en los días que cubre
 * la malla, de hoy en adelante. Los horarios ya están guardados: si esta consulta falla, el cargue sigue siendo exitoso
 * y la pantalla simplemente no muestra la alerta (null).
 */
async function coberturaDespuesDeMalla({ directorUsersCompanyId, plan, hoy }) {
    try {
        const fechasMalla = plan.filas.map((f) => f.fecha).filter((f) => f && f >= hoy).sort();
        if (fechasMalla.length === 0) return null;
        const fechas = [];
        for (let f = fechasMalla[0]; f <= fechasMalla[fechasMalla.length - 1]; f = sumarDias(f, 1)) fechas.push(f);
        const equipo = await alcanceGestion.listaGestionados(directorUsersCompanyId);
        const ids = equipo.map((e) => e.users_company_id);
        const [horarios, novedadesRrhh] = ids.length === 0 ? [[], []] : await Promise.all([
            horarioAsignadoRepo.findRangoPorEmpleados(ids, fechas[0], fechas[fechas.length - 1]),
            novedadEquipoRepo.vigentesDe(ids, fechas[0], fechas[fechas.length - 1])
        ]);
        return coberturaMalla({ equipo, fechas, horarios, novedadesRrhh });
    } catch (error) {
        console.error('Cobertura de la malla (§110):', error);
        return null;
    }
}

async function aplicarPlanMalla({ plan, hoy, directorUsersCompanyId, creadoPor }) {
    // Todo o nada (§90): si una persona no cuadra sus horas o su descanso en alguna semana, no se carga ningún horario.
    if (plan.semanas.desajustes.length > 0) throw new ReglaAsistenciaError(mensajeDesajustes(plan.semanas.desajustes));
    const aAplicar = plan.filas.filter((f) => f.estado === 'nuevo' || f.estado === 'reemplaza');
    if (aAplicar.length === 0) {
        return { success: true, horarios_aplicados: 0, plantillas_creadas: [], resumen: plan.resumen, message: 'No hay horarios nuevos ni cambios para aplicar' };
    }

    const conn = await db.getConnection();
    try {
        await conn.beginTransaction();
        await guardarPlan({ plan, aAplicar, directorUsersCompanyId, creadoPor, nota: 'Malla' }, conn);
        await conn.commit();
    } catch (error) {
        await conn.rollback();
        throw error;
    } finally {
        conn.release();
    }

    // Si cambió el turno de hoy, el monitor y "Equipo hoy" lo muestran sin recargar.
    for (const id of new Set(aAplicar.filter((f) => f.fecha === hoy).map((f) => f.users_company_id))) {
        notificacionService.notificarCambioJornada(id, 'horario');
    }
    return {
        success: true,
        horarios_aplicados: aAplicar.length,
        plantillas_creadas: plan.plantillasNuevas.map((p) => p.nombre),
        resumen: plan.resumen
    };
}

/** Plantillas nuevas + horarios del plan, dentro de la transacción de quien llama. */
async function guardarPlan({ plan, aAplicar, directorUsersCompanyId, creadoPor, nota }, conn) {
    const idsNuevas = new Map();
    for (const p of plan.plantillasNuevas) {
        idsNuevas.set(p.clave, await horarioPlantillaRepo.crear({
            nombre: p.nombre,
            horaEntrada: p.horaEntrada,
            horaSalida: p.horaSalida,
            minutosAlmuerzo: p.minutosAlmuerzo,
            horaAlmuerzoInicio: null,
            toleranciaEntradaMin: 0,
            centroCostoId: null,
            duenoUsersCompanyId: directorUsersCompanyId,
            creadoPor
        }, conn));
    }
    await horarioAsignadoRepo.insertarVarios(aAplicar.map((f) => ({
        usersCompanyId: f.users_company_id,
        fecha: f.fecha,
        horarioPlantillaId: f.horarioPlantillaId ?? idsNuevas.get(f.plantillaNueva) ?? null,
        horaEntrada: f.horaEntrada,
        horaSalida: f.horaSalida,
        minutosAlmuerzo: f.minutosAlmuerzo,
        horaAlmuerzoInicio: null,
        toleranciaEntradaMin: 0,
        esDescanso: f.esDescanso,
        modalidad: f.modalidad ?? null,
        creadoPor,
        notas: f.notas ? `${nota}: ${f.notas}` : nota
    })), conn);
}

/**
 * Carga retroactiva de la malla (asistencia.md §76), solo por script: guarda los horarios de días que ya pasaron
 * del equipo directo del jefe (activos, sin retiro, desde su ingreso) y recalcula cada día:
 *   - con jornada (se logueó): se enlaza al horario y se recalculan los totales → puntual o tarde;
 *   - sin jornada y con turno: se crea la jornada 'ausente' (cierreService.normalizarJornada);
 *   - descanso: no genera ausencia.
 * Todo en una transacción. Sin `aplicar` se deshace al final: la simulación da exactamente el mismo resultado.
 */
async function cargarMallaRetroactiva({ directorUsersCompanyId, buffer, desde, hasta, aplicar = false, ahora = new Date() }) {
    const hoy = fechaLaboral(ahora);
    let dias = 0;
    for (let f = desde; f && hasta && f <= hasta && dias <= mallaRetroactiva.MAX_DIAS; f = sumarDias(f, 1)) dias++;
    const error = mallaRetroactiva.errorDeRango(desde, hasta, hoy, dias);
    if (error) throw new ReglaAsistenciaError(error);

    const { lectura, plan } = await planDeMalla(directorUsersCompanyId, buffer, { desde, hasta });
    const aAplicar = plan.filas.filter((f) => f.estado === 'nuevo' || f.estado === 'reemplaza');
    const creadoPor = { userId: null, cuentaId: null };

    const conn = await db.getConnection();
    const detalle = [];
    try {
        await conn.beginTransaction();
        await guardarPlan({ plan, aAplicar, directorUsersCompanyId, creadoPor, nota: 'Malla retroactiva' }, conn);
        for (const f of aAplicar) {
            const antes = await jornadaRepo.findPorFecha(f.users_company_id, f.fecha, conn);
            const horario = await horarioAsignadoRepo.findByEmpleadoYFecha(f.users_company_id, f.fecha, conn);
            if (antes && ['en_curso', 'en_pausa'].includes(antes.estado)) {
                await cierreService.normalizarJornada(f.users_company_id, f.fecha, ahora, conn);
            } else if (antes && antes.estado !== 'ausente') {
                // Una ausencia no tiene eventos: recalcularla la dejaría en "pendiente"; se queda como está (§77).
                const { estadoCalculado, eventos } = await calcularEstadoConDatos(f.users_company_id, f.fecha, antes.idjornada, ahora, conn);
                await jornadaRepo.actualizarTotales(antes.idjornada, construirTotales(estadoCalculado, eventos), conn);
            } else {
                await cierreService.normalizarJornada(f.users_company_id, f.fecha, ahora, conn);
            }
            const despues = await jornadaRepo.findPorFecha(f.users_company_id, f.fecha, conn);
            if (despues && horario) await jornadaRepo.vincularHorario(despues.idjornada, horario.idhorario_asignado, conn);
            detalle.push({
                users_company_id: f.users_company_id,
                cedula: f.cedula,
                nombre: f.nombre_rrhh ?? f.nombre,
                fecha: f.fecha,
                horario: f.esDescanso ? 'Descanso' : `${f.horaEntrada.slice(0, 5)}-${f.horaSalida.slice(0, 5)}`,
                antes: antes ? `${antes.estado}${Number(antes.minutos_tarde) > 0 ? ` (${antes.minutos_tarde} min tarde)` : ''}` : 'sin jornada',
                resultado: mallaRetroactiva.resultadoDelDia(f, despues),
                minutos_tarde: despues ? Number(despues.minutos_tarde) || 0 : 0,
                entrada_real: despues?.hora_entrada_real ?? null
            });
        }
        if (aplicar) await conn.commit(); else await conn.rollback();
    } catch (err) {
        await conn.rollback();
        throw err;
    } finally {
        conn.release();
    }
    return {
        aplicado: aplicar,
        hoja: lectura.hoja,
        plan: { ...plan.resumen, errores: lectura.errores.length },
        errores: lectura.errores,
        omitidos: omitidosPorPersona(plan.filas),
        resultado: mallaRetroactiva.resumir(detalle),
        detalle
    };
}

// --- Horarios de Workforce (claude/modulo recursoshumanos.md §67) -----------------------------------------------
// Workforce no tiene ficha ni equipo: ve, asigna y edita los horarios de cualquier empleado vigente, por campaña y
// centro de costo. Sin plantillas propias: los turnos quedan sin plantilla. La malla en Excel sigue las mismas reglas
// que la del jefe (máximo 42 h por semana y domingos de §160, todo o nada, §90) desde el lunes de esta semana.
// Días pasados (recursoshumanos §78): solo Workforce, hasta 62 días atrás. Cada día pasado que se asigna, edita o
// trae la malla se recalcula en la misma transacción (recalculoDiaService) y la respuesta trae la verificación de
// cada día: puntual, tarde, ausente, novedad de RRHH, descanso o trabajo en descanso, y si cambió.

const idOpcional = (v) => (v === null || v === undefined || v === '' ? null : Number(v));

function assertRegla(error, Clase = ReglaAsistenciaError) {
    if (error) throw new Clase(error);
}

/** Primer día que Workforce puede tocar: hoy menos MAX_DIAS_ATRAS (§78). */
const desdeMinimoWorkforce = (hoy) => sumarDias(hoy, -reglasWorkforce.MAX_DIAS_ATRAS);

// Filas de la verificación que viajan en la respuesta; el resumen cuenta todas.
const MAX_FILAS_VERIFICACION = 5000;

/**
 * Rehace los días pasados ({ empleadoId, fecha }) dentro de la transacción `conn` y arma su verificación (§78).
 * `empleados`: Map users_company_id → empleado (nombre, cédula, campaña, centro de costo). null si no hay días.
 */
async function verificarDiasPasados(dias, empleados, hoy, conn) {
    if (dias.length === 0) return null;
    const rehechos = await recalculoDiaService.rehacerDias(dias, { hoy }, conn);
    const ids = [...new Set(rehechos.map((r) => r.empleadoId))];
    const fechas = rehechos.map((r) => r.fecha).sort();
    const novedades = await novedadEquipoRepo.vigentesDe(ids, fechas[0], fechas[fechas.length - 1], conn);
    const filas = rehechos.map((r) => reglasWorkforce.verificacionDia({
        empleado: empleados.get(Number(r.empleadoId)) ?? { users_company_id: r.empleadoId },
        fecha: r.fecha,
        horario: r.horario,
        antes: r.antes,
        despues: r.despues,
        novedad: reglasWorkforce.novedadDelDia(novedades, r.empleadoId, r.fecha)
    }));
    const ordenadas = reglasWorkforce.ordenarVerificacion(filas);
    return {
        resumen: reglasWorkforce.resumenVerificacion(filas),
        detalle: ordenadas.slice(0, MAX_FILAS_VERIFICACION),
        truncado: ordenadas.length > MAX_FILAS_VERIFICACION
    };
}

const porId = (lista) => new Map(lista.map((e) => [Number(e.users_company_id), e]));

/** Empleados vigentes del filtro y sus horarios del rango, con quién los asignó y cuándo. */
async function horariosWorkforce({ campaniaId, centroCostoId, desde, hasta }) {
    assertRegla(reglasWorkforce.errorRangoConsulta(desde, hasta), ValidacionError);
    const empleados = await equipoRepo.listaEmpleadosVigentes({ campaniaId: idOpcional(campaniaId), centroCostoId: idOpcional(centroCostoId) });
    const ids = empleados.map((e) => e.users_company_id);
    const [horarios, novedades] = await Promise.all([
        horarioAsignadoRepo.findConTrazaPorEmpleados(ids, desde, hasta),
        // Novedades de RRHH del rango (§161): esos días no le faltan horario a la persona.
        novedadEquipoRepo.vigentesDe(ids, desde, hasta)
    ]);
    return { desde, hasta, hoy: fechaLaboral(new Date()), empleados, horarios, novedades: novedades.map(novedadDelRango) };
}

// Novedad de RRHH para la grilla de Workforce (§161): solo el tipo y las fechas, sin diagnóstico ni documentos.
const novedadDelRango = (n) => ({
    users_company_id: Number(n.users_company_id),
    tipo: n.tipo,
    fecha_inicial: claveFecha(n.fecha_inicial),
    fecha_final: claveFecha(n.fecha_final ?? n.fecha_inicial)
});

/**
 * Quién no tiene horario en el rango (recursoshumanos §70): todas las campañas (o la del filtro), por centro de costo,
 * y las personas con algún día sin horario. Máximo 31 días, como la vista.
 */
async function sinHorarioWorkforce({ campaniaId, centroCostoId, desde, hasta }) {
    assertRegla(reglasWorkforce.errorRangoConsulta(desde, hasta), ValidacionError);
    const empleados = await equipoRepo.listaEmpleadosVigentes({ campaniaId: idOpcional(campaniaId), centroCostoId: idOpcional(centroCostoId) });
    const ids = empleados.map((e) => e.users_company_id);
    const fechas = [];
    for (let f = desde; f <= hasta; f = sumarDias(f, 1)) fechas.push(f);
    // Los días en una novedad de RRHH (vacaciones, incapacidad…) no cuentan como sin horario (§161).
    const [horarios, novedades] = await Promise.all([
        horarioAsignadoRepo.fechasPorEmpleados(ids, desde, hasta),
        novedadEquipoRepo.vigentesDe(ids, desde, hasta)
    ]);
    const conHorario = reglasWorkforce.diasCubiertos(horarios, novedades, fechas);
    const conteo = new Map();
    for (const f of conHorario) conteo.set(Number(f.users_company_id), (conteo.get(Number(f.users_company_id)) || 0) + 1);
    const conteos = [...conteo].map(([id, dias]) => ({ users_company_id: id, dias }));
    const cobertura = reglasWorkforce.coberturaHorarios(empleados, conteos, fechas.length);
    // Cada persona trae sus fechas sin horario, para el Excel del modal (§132).
    return { desde, hasta, ...cobertura, personas: reglasWorkforce.conFechasSinHorario(cobertura.personas, fechas, conHorario) };
}

/**
 * La misma consulta para quien ve todas las campañas por cargo (Director de Tecnología, asistencia.md §123), en solo
 * lectura. Cualquier otro jefe recibe 403: solo consulta los horarios de su equipo.
 */
async function sinHorarioTodasCampanias({ usersCompanyId, ...filtro }) {
    requireUsersCompanyId(usersCompanyId);
    if (!(await equipoService.veTodasLasCampaniasDe(usersCompanyId))) {
        throw new NoAutorizadoError('Solo puedes consultar los horarios de tu equipo');
    }
    return sinHorarioWorkforce(filtro);
}

/**
 * Excel de los horarios del filtro (recursoshumanos §68): una fila por empleado y día del rango, con los días sin
 * horario, quién asignó y editó cada día y cuándo. Sin campaña = todas. Máximo 31 días, como la vista.
 */
async function excelHorariosWorkforce({ campaniaId, centroCostoId, desde, hasta }) {
    assertRegla(reglasWorkforce.errorRangoConsulta(desde, hasta), ValidacionError);
    const empleados = await equipoRepo.listaEmpleadosVigentes({ campaniaId: idOpcional(campaniaId), centroCostoId: idOpcional(centroCostoId) });
    if (empleados.length === 0) throw new ReglaAsistenciaError('No hay empleados vigentes con ese filtro');
    const horarios = await horarioAsignadoRepo.findConTrazaPorEmpleados(empleados.map((e) => e.users_company_id), desde, hasta);
    const fechas = [];
    for (let f = desde; f <= hasta; f = sumarDias(f, 1)) fechas.push(f);
    empleados.sort((a, b) => String(a.campania || '').localeCompare(String(b.campania || ''))
        || String(a.centro_costo || '').localeCompare(String(b.centro_costo || ''))
        || String(a.nombre_propio || '').localeCompare(String(b.nombre_propio || '')));

    const header = reportesExcel.ENCABEZADOS_HORARIOS;
    const filas = reportesExcel.filasHorarios(empleados, fechas, horarios);
    const ws = XLSX.utils.json_to_sheet(filas, { header });
    const anchos = { Nombre: 34, 'Campaña': 22, 'Centro de costo': 24, Cargo: 26, Nota: 30, 'Asignado por': 26, 'Editado por': 26, 'Asignado el': 17, 'Editado el': 17, Turno: 14 };
    ws['!cols'] = header.map((h) => ({ wch: anchos[h] || Math.max(9, h.length + 2) }));
    ws['!autofilter'] = { ref: ws['!ref'] };
    const libro = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(libro, ws, 'Horarios');
    const campania = campaniaId ? (empleados[0]?.campania || String(campaniaId)) : null;
    const centro = centroCostoId ? (empleados[0]?.centro_costo || String(centroCostoId)) : null;
    const resumen = XLSX.utils.aoa_to_sheet([
        ['Desde', desde], ['Hasta', hasta], ['Campaña', campania || 'Todas'], ['Centro de costo', centro || 'Todos'],
        ['Empleados', empleados.length], ['Días con horario', horarios.length], ['Días sin horario', filas.length - horarios.length],
        ['Nota', 'Asignado por/el: el último que asignó el día. Los horarios cargados antes del 2026-12-01 no tienen la hora.']
    ]);
    resumen['!cols'] = [{ wch: 18 }, { wch: 90 }];
    XLSX.utils.book_append_sheet(libro, resumen, 'Filtros');
    const sufijo = campania ? `_${String(campania).normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-zA-Z0-9]+/g, '_').toLowerCase()}` : '';
    return {
        nombre: `horarios${sufijo}_${desde}_a_${hasta}.xlsx`,
        buffer: XLSX.write(libro, { type: 'buffer', bookType: 'xlsx', compression: true })
    };
}

/** Centros de costo con empleados vigentes de una campaña (o de todas), para el filtro. */
async function centrosWorkforce({ campaniaId }) {
    const empleados = await equipoRepo.listaEmpleadosVigentes({ campaniaId: idOpcional(campaniaId) });
    const centros = new Map();
    for (const e of empleados) {
        const clave = e.centro_costo_id ?? 'sin';
        const c = centros.get(clave) ?? { idcentro_costo: e.centro_costo_id ?? null, nombre: e.centro_costo || 'Sin centro de costo', empleados: 0 };
        c.empleados++;
        centros.set(clave, c);
    }
    return [...centros.values()].sort((a, b) => a.nombre.localeCompare(b.nombre));
}

/** Asignación manual a varias personas y días (todo o nada). Reemplaza lo que ya tuvieran esos días. */
/**
 * Asignación manual a varias personas y días (todo o nada). Reemplaza lo que ya tuvieran esos días. Los días antes del
 * ingreso de cada persona no se asignan; los días pasados (§78) se recalculan en la misma transacción.
 */
async function asignarWorkforce({ empleados, desde, hasta, diasSemana, turno, modalidad = null, notas = null, creadoPor }) {
    const hoy = fechaLaboral(new Date());
    const desdeMinimo = desdeMinimoWorkforce(hoy);
    const ids = [...new Set((empleados || []).map(Number))];
    const fechas = reglasWorkforce.errorRangoConsulta(desde, desde) ? null : generarFechas(desde, hasta, diasSemana);
    assertRegla(reglasWorkforce.errorAsignacion({ empleados: ids, desde, hasta, hoy, desdeMinimo, fechas, ...turno }));
    const vigentes = porId(await equipoRepo.listaEmpleadosVigentes());
    const ajenos = ids.filter((id) => !vigentes.has(id));
    if (ajenos.length) throw new ReglaAsistenciaError(`${ajenos.length === 1 ? 'Un empleado elegido no está' : `${ajenos.length} empleados elegidos no están`} vigente${ajenos.length === 1 ? '' : 's'}`);

    const valores = reglasWorkforce.valoresTurno(turno);
    const filas = [];
    let antesIngreso = 0;
    for (const empleadoId of ids) {
        const ingreso = vigentes.get(empleadoId).fecha_ingreso ? claveFecha(vigentes.get(empleadoId).fecha_ingreso) : null;
        for (const fecha of fechas) {
            // Un turno antes del ingreso dejaría una ausencia de cuando aún no trabajaba.
            if (ingreso && fecha < ingreso) { antesIngreso++; continue; }
            filas.push({
                usersCompanyId: empleadoId, fecha, horarioPlantillaId: null, ...valores,
                horaAlmuerzoInicio: null, toleranciaEntradaMin: 0, modalidad, creadoPor,
                notas: notas ? `Workforce: ${notas}` : 'Workforce'
            });
        }
    }
    if (filas.length === 0) throw new ReglaAsistenciaError('Todos los días elegidos son anteriores al ingreso de las personas');
    const pasados = filas.filter((f) => f.fecha < hoy).map((f) => ({ empleadoId: f.usersCompanyId, fecha: f.fecha }));
    assertRegla(reglasWorkforce.errorDiasPasados(pasados.length));
    const conn = await db.getConnection();
    let verificacion = null;
    try {
        await conn.beginTransaction();
        await horarioAsignadoRepo.insertarVarios(filas, conn);
        verificacion = await verificarDiasPasados(pasados, vigentes, hoy, conn);
        await conn.commit();
    } catch (error) {
        await conn.rollback();
        throw error;
    } finally {
        conn.release();
    }
    const avisar = new Set(filas.filter((f) => f.fecha <= hoy).map((f) => f.usersCompanyId));
    for (const id of avisar) notificacionService.notificarCambioJornada(id, 'horario');
    return {
        success: true, horarios_asignados: filas.length, personas: ids.length, dias: fechas.length,
        dias_antes_ingreso: antesIngreso, verificacion, biometrico: biometricoDiasPasadosService.iniciar(pasados)
    };
}

/** Edita un horario ya asignado (hasta 62 días atrás, §78) y deja quién y cuándo. Un día pasado se recalcula. */
async function actualizarWorkforce({ idhorarioAsignado, turno, modalidad, notas, modificadoPor }) {
    const asignacion = await horarioAsignadoRepo.findById(idhorarioAsignado);
    if (!asignacion) throw new NoEncontradoError('Horario asignado no encontrado');
    const hoy = fechaLaboral(new Date());
    const desdeMinimo = desdeMinimoWorkforce(hoy);
    const fecha = claveFecha(asignacion.fecha);
    if (!reglasWorkforce.editable(fecha, desdeMinimo)) {
        throw new ReglaAsistenciaError(`Solo se editan horarios desde el ${desdeMinimo.split('-').reverse().join('/')} (${reglasWorkforce.MAX_DIAS_ATRAS} días atrás)`);
    }
    assertRegla(reglasWorkforce.errorTurno(turno));
    const valores = reglasWorkforce.valoresTurno(turno);
    const campos = { ...valores, modalidad, notas };
    const empleadoId = Number(asignacion.users_company_id);
    if (fecha >= hoy) {
        await horarioAsignadoRepo.actualizar(idhorarioAsignado, campos, undefined, modificadoPor);
        if (fecha === hoy) notificacionService.notificarCambioJornada(empleadoId, 'horario');
        return { success: true, verificacion: null };
    }
    const conn = await db.getConnection();
    let verificacion;
    try {
        await conn.beginTransaction();
        await horarioAsignadoRepo.actualizar(idhorarioAsignado, campos, conn, modificadoPor);
        verificacion = await verificarDiasPasados([{ empleadoId, fecha }], new Map(), hoy, conn);
        await conn.commit();
    } catch (error) {
        await conn.rollback();
        throw error;
    } finally {
        conn.release();
    }
    notificacionService.notificarCambioJornada(empleadoId, 'horario');
    return { success: true, verificacion, biometrico: biometricoDiasPasadosService.iniciar([{ empleadoId, fecha }]) };
}

const equipoWorkforce = (campaniaId, centroCostoId) => () =>
    equipoRepo.listaEmpleadosVigentes({ campaniaId: idOpcional(campaniaId), centroCostoId: idOpcional(centroCostoId) });

/** Plantilla de la malla con los empleados de la campaña y centro de costo elegidos (o todos). */
async function plantillaMallaWorkforce({ campaniaId, centroCostoId, desde, hasta }) {
    return plantillaMallaDe({
        desde, hasta, equipoDe: equipoWorkforce(campaniaId, centroCostoId),
        sinPersonal: 'No hay empleados vigentes con ese filtro', prefijo: 'malla_workforce',
        desdeMinimo: desdeMinimoWorkforce(fechaLaboral(new Date()))
    });
}

/** La malla de Workforce cubre a cualquier empleado vigente (la plantilla ya la acotó), hasta 62 días atrás (§78). */
const planMallaWorkforce = (buffer) => planDeMallaCon({
    buffer, equipoDe: equipoWorkforce(null, null), desdeMinimo: desdeMinimoWorkforce(fechaLaboral(new Date()))
});

// Días pasados de la malla que se recalculan (§78): los que cambian y también los que ya estaban iguales, porque un
// horario cargado después del día pudo quedar sin su jornada calculada (cuadritos en blanco, §139.1).
const ESTADOS_DEL_PLAN = ['nuevo', 'reemplaza', 'igual'];
const pasadosDelPlan = (plan, hoy) => plan.filas
    .filter((f) => f.fecha < hoy && ESTADOS_DEL_PLAN.includes(f.estado))
    .map((f) => ({ empleadoId: f.users_company_id, fecha: f.fecha }));

/**
 * Vista previa. Si la malla trae días pasados, los guarda y los recalcula en una transacción que se deshace al final:
 * la verificación muestra exactamente lo que quedaría al aplicar, sin escribir nada.
 */
async function previsualizarMallaWorkforce({ buffer }) {
    const planeado = await planMallaWorkforce(buffer);
    const { plan, hoy, equipo } = planeado;
    const respuesta = { ...respuestaPrevia(planeado), desde_minimo: desdeMinimoWorkforce(hoy), verificacion: null };
    const pasados = pasadosDelPlan(plan, hoy);
    if (pasados.length === 0) return respuesta;
    assertRegla(reglasWorkforce.errorDiasPasados(pasados.length));
    const aAplicar = plan.filas.filter((f) => f.fecha < hoy && (f.estado === 'nuevo' || f.estado === 'reemplaza'));
    const conn = await db.getConnection();
    try {
        await conn.beginTransaction();
        if (aAplicar.length) await guardarPlan({ plan, aAplicar, directorUsersCompanyId: null, creadoPor: { userId: null, cuentaId: null }, nota: 'Malla' }, conn);
        respuesta.verificacion = await verificarDiasPasados(pasados, porId(equipo), hoy, conn);
    } finally {
        await conn.rollback();
        conn.release();
    }
    return respuesta;
}

/**
 * Aplica la malla de Workforce en una transacción: guarda los horarios y recalcula los días pasados. Si una persona se
 * pasa de las 42 h en una semana de esta semana en adelante, no se carga nada (§90, §160).
 */
async function aplicarMallaWorkforce({ buffer, creadoPor }) {
    const { plan, hoy, equipo } = await planMallaWorkforce(buffer);
    if (plan.semanas.desajustes.length > 0) throw new ReglaAsistenciaError(mensajeDesajustes(plan.semanas.desajustes));
    const aAplicar = plan.filas.filter((f) => f.estado === 'nuevo' || f.estado === 'reemplaza');
    const pasados = pasadosDelPlan(plan, hoy);
    assertRegla(reglasWorkforce.errorDiasPasados(pasados.length));
    if (aAplicar.length === 0 && pasados.length === 0) {
        return { success: true, horarios_aplicados: 0, plantillas_creadas: [], resumen: plan.resumen, verificacion: null, message: 'No hay horarios nuevos ni cambios para aplicar' };
    }
    const conn = await db.getConnection();
    let verificacion = null;
    try {
        await conn.beginTransaction();
        if (aAplicar.length) await guardarPlan({ plan, aAplicar, directorUsersCompanyId: null, creadoPor, nota: 'Malla' }, conn);
        verificacion = await verificarDiasPasados(pasados, porId(equipo), hoy, conn);
        await conn.commit();
    } catch (error) {
        await conn.rollback();
        throw error;
    } finally {
        conn.release();
    }
    for (const id of new Set(aAplicar.filter((f) => f.fecha === hoy).map((f) => f.users_company_id))) {
        notificacionService.notificarCambioJornada(id, 'horario');
    }
    return {
        success: true, horarios_aplicados: aAplicar.length, plantillas_creadas: [], resumen: plan.resumen, verificacion,
        biometrico: biometricoDiasPasadosService.iniciar(pasados)
    };
}

module.exports = {
    plantillaMallaVistaEquipo,
    horariosVistaEquipo,
    marcasVistaEquipo,
    marcasDeHorarios,
    horariosWorkforce,
    sinHorarioWorkforce,
    sinHorarioTodasCampanias,
    excelHorariosWorkforce,
    centrosWorkforce,
    asignarWorkforce,
    actualizarWorkforce,
    plantillaMallaWorkforce,
    previsualizarMallaWorkforce,
    aplicarMallaWorkforce,
    previsualizarMalla,
    aplicarMalla,
    plantillaMallaExcel,
    cargarMallaRetroactiva,
    listarPlantillas,
    crearPlantilla,
    actualizarPlantilla,
    eliminarPlantilla,
    asignarMasivo,
    consultarHorarios,
    actualizarAsignacion,
    eliminarAsignacion
};
