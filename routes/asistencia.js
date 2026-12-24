const express = require('express');
const router = express.Router();
const { verifyToken, verifyRole, canRegistrarAsistencia, canDirigirEquipo, canVerEquipo, canSolicitarCambioTurno, isFinanciera, isFinancieraOWorkforce, isWorkforce } = require('../middleware/auth');
const validar = require('../middleware/validar');
const asyncHandler = require('../middleware/asyncHandler');
const uploadExcel = require('../middleware/uploadEmpleados');
const { ValidacionError } = require('../errors/AppError');

// Archivo Excel en memoria (campo `archivo`). Un error de multer (tipo o tamaño) responde 400 con su
// mensaje en vez de caer como 500 en el errorHandler.
function subirMalla(req, res, next) {
    uploadExcel.single('archivo')(req, res, (error) => next(error ? new ValidacionError(error.message) : undefined));
}

const marcajeController = require('../controllers/asistencia/marcajeController');
const marcajeCasaController = require('../controllers/asistencia/marcajeCasaController');
const consultaController = require('../controllers/asistencia/consultaController');
const horaExtraController = require('../controllers/asistencia/horaExtraController');
const horarioController = require('../controllers/asistencia/horarioController');
const equipoController = require('../controllers/asistencia/equipoController');
const alertaController = require('../controllers/asistencia/alertaController');
const reporteHorasExtraController = require('../controllers/asistencia/reporteHorasExtraController');
const vistaHorasExtraController = require('../controllers/asistencia/vistaHorasExtraController');
const financieraController = require('../controllers/asistencia/financieraController');
const cambioTurnoController = require('../controllers/asistencia/cambioTurnoController');
const novedadEquipoController = require('../controllers/asistencia/novedadEquipoController');
const pasivoEquipoController = require('../controllers/asistencia/pasivoEquipoController');
const retiroEquipoController = require('../controllers/asistencia/retiroEquipoController');
const personalEquipoController = require('../controllers/asistencia/personalEquipoController');
const molineteAjusteController = require('../controllers/asistencia/molineteAjusteController');
const cambioCoordinadorController = require('../controllers/asistencia/cambioCoordinadorController');
const inhabilitadoController = require('../controllers/asistencia/inhabilitadoController');

const {
    iniciarPausaSchema,
    trazabilidadParamsSchema,
    rangoQuerySchema,
    plantillaMallaQuerySchema,
    solicitarHoraExtraSchema,
    previsualizarHoraExtraSchema,
    misHorasExtraQuerySchema,
    idParamSchema,
    empleadoIdParamSchema,
    trazabilidadEquipoParamsSchema,
    crearPlantillaSchema,
    actualizarPlantillaSchema,
    consultarHorariosQuerySchema,
    asignarHorarioSchema,
    actualizarAsignacionSchema,
    horariosWorkforceQuerySchema,
    horariosVistaEquipoQuerySchema,
    entradasBiometricoQuerySchema,
    estadoBiometricoQuerySchema,
    plantillaMallaVistaEquipoQuerySchema,
    centrosWorkforceQuerySchema,
    plantillaMallaWorkforceQuerySchema,
    asignarHorarioWorkforceSchema,
    actualizarHorarioWorkforceSchema,
    bandejaHorasExtraQuerySchema,
    aprobarHoraExtraSchema,
    aprobarVariasHoraExtraSchema,
    rechazarHoraExtraSchema,
    vistaHorasExtraQuerySchema,
    eventoManualSchema,
    ajustePrimeraMarcacionSchema,
    miAjustePrimeraMarcacionSchema,
    periodoQuerySchema,
    reporteFinancieraQuerySchema,
    empleadosFinancieraQuerySchema,
    equipoQuerySchema,
    jornadasEmpleadoSchema,
    solicitarCambioTurnoSchema,
    aprobarVariasCambioTurnoSchema,
    estadoCambioTurnoQuerySchema,
    financieraCambiosTurnoQuerySchema,
    plantillasCambioTurnoQuerySchema,
    horariosCambioTurnoQuerySchema,
    aprobarCambioTurnoSchema,
    rechazarCambioTurnoSchema,
    novedadesEquipoQuerySchema,
    pasivoEquipoQuerySchema,
    retirosEquipoQuerySchema,
    retiroRmSchema,
    cambioCoordinadorSchema,
    cancelarCambioCoordinadorSchema
} = require('../validators/asistenciaSchemas');

router.use(verifyToken);

// --- Empleado (y director sobre sí mismo) ---
router.get('/mi-horario', canRegistrarAsistencia, validar(rangoQuerySchema), asyncHandler(consultaController.miHorario));
router.get('/mi-calendario', canRegistrarAsistencia, validar(rangoQuerySchema), asyncHandler(consultaController.miCalendario));
router.get('/mi-jornada/hoy', canRegistrarAsistencia, asyncHandler(consultaController.estadoDeHoy));
// POST /mi-jornada/entrada ya no existe (§165): la jornada la abren AsisLock, el molinete o, los días en casa, el
// panel del portal (/mi-jornada/casa/entrada, §164). La salida y las pausas de "Mi jornada" siguen.
router.post('/mi-jornada/pausa', canRegistrarAsistencia, validar(iniciarPausaSchema), asyncHandler(marcajeController.iniciarPausa));
router.post('/mi-jornada/pausa/fin', canRegistrarAsistencia, asyncHandler(marcajeController.finalizarPausa));
router.post('/mi-jornada/salida', canRegistrarAsistencia, asyncHandler(marcajeController.marcarSalida));
// Días en casa del staff (§164): entrada y salida en el portal, solo las cédulas del parámetro y el día que toca.
router.get('/mi-jornada/casa', canRegistrarAsistencia, asyncHandler(marcajeCasaController.estado));
router.post('/mi-jornada/casa/entrada', canRegistrarAsistencia, asyncHandler(marcajeCasaController.marcarEntrada));
router.post('/mi-jornada/casa/salida', canRegistrarAsistencia, asyncHandler(marcajeCasaController.marcarSalida));
// Ajuste de la primera marcación del molinete (§118), por cargo (Director de Tecnología); cualquier cédula (§118.1).
router.get('/mi-jornada/molinete/ajuste', canRegistrarAsistencia, asyncHandler(molineteAjusteController.miAjuste));
router.post('/mi-jornada/molinete/primera-marcacion', canRegistrarAsistencia, validar(miAjustePrimeraMarcacionSchema), asyncHandler(molineteAjusteController.ajustarMiPrimeraMarcacion));
router.get('/mi-jornada/:fecha/trazabilidad', canRegistrarAsistencia, validar(trazabilidadParamsSchema), asyncHandler(consultaController.trazabilidad));
router.get('/mis-jornadas', canRegistrarAsistencia, validar(rangoQuerySchema), asyncHandler(consultaController.misJornadas));
router.get('/mis-estadisticas', canRegistrarAsistencia, validar(rangoQuerySchema), asyncHandler(consultaController.misEstadisticas));
// El empleado solo consulta sus horas extra: desde §51 las solicita su jefe.
router.get('/mis-horas-extra', canRegistrarAsistencia, validar(misHorasExtraQuerySchema), asyncHandler(horaExtraController.misHorasExtra));
// Campana: alertas de traspasos dirigidas a mi ficha (evaluación del encargo, retorno del trabajo en casa)
router.get('/mis-alertas', canRegistrarAsistencia, asyncHandler(alertaController.misAlertas));
router.post('/mis-alertas/:id/leida', canRegistrarAsistencia, validar(idParamSchema), asyncHandler(alertaController.marcarLeida));
// Empleados inhabilitados (127, recursoshumanos §80): distintivo en histórico, horarios y hoy. Solo ids y fecha.
router.get('/inhabilitados', verifyRole(['empleado', 'director_operaciones', 'recursosHumanos', 'financiera', 'sst', 'admin', 'workforce']), asyncHandler(inhabilitadoController.listar));

// Campana: notificaciones de asistencia (084: cambios de turno) a mi ficha o a mi usuario (financiera)
router.get('/mis-notificaciones', canRegistrarAsistencia, asyncHandler(alertaController.misNotificaciones));
router.post('/mis-notificaciones/leidas', canRegistrarAsistencia, asyncHandler(alertaController.marcarTodasLeidas));
router.post('/mis-notificaciones/:id/leida', canRegistrarAsistencia, validar(idParamSchema), asyncHandler(alertaController.marcarNotificacionLeida));

// --- Cambios de turno (§50): el coordinador pide, el jefe que gestiona al empleado aprueba o rechaza ---
router.get('/cambios-turno/permisos', canRegistrarAsistencia, asyncHandler(cambioTurnoController.permisos));
router.get('/cambios-turno/empleados', canSolicitarCambioTurno, asyncHandler(cambioTurnoController.empleados));
router.get('/cambios-turno/plantillas', canSolicitarCambioTurno, validar(plantillasCambioTurnoQuerySchema), asyncHandler(cambioTurnoController.plantillas));
router.get('/cambios-turno/horarios', canSolicitarCambioTurno, validar(horariosCambioTurnoQuerySchema), asyncHandler(cambioTurnoController.horarios));
router.get('/cambios-turno/mias', canSolicitarCambioTurno, asyncHandler(cambioTurnoController.misSolicitudes));
// Las de su centro de costo, solo consulta (§147): las pidió él o un coordinador de su centro, o tocan a su gente.
router.get('/cambios-turno/centro', canVerEquipo, asyncHandler(cambioTurnoController.delCentro));
// Traza de todo el árbol del director (§176); `puede_resolver` marca las pendientes que puede aprobar o rechazar (§177).
router.get('/cambios-turno/arbol', canVerEquipo, asyncHandler(cambioTurnoController.delArbol));
router.post('/cambios-turno', canSolicitarCambioTurno, validar(solicitarCambioTurnoSchema), asyncHandler(cambioTurnoController.solicitar));
router.get('/cambios-turno/bandeja', canDirigirEquipo, validar(estadoCambioTurnoQuerySchema), asyncHandler(cambioTurnoController.bandeja));
// Aprobar todas las pendientes que el jefe tiene en pantalla (§144). Va antes de /:id.
router.put('/cambios-turno/aprobar-varias', canDirigirEquipo, validar(aprobarVariasCambioTurnoSchema), asyncHandler(cambioTurnoController.aprobarVarias));
router.put('/cambios-turno/:id/aprobar', canDirigirEquipo, validar(aprobarCambioTurnoSchema), asyncHandler(cambioTurnoController.aprobar));
router.put('/cambios-turno/:id/rechazar', canDirigirEquipo, validar(rechazarCambioTurnoSchema), asyncHandler(cambioTurnoController.rechazar));

// --- Jefe de equipo (director_operaciones o ficha con empleados a cargo, §23) ---
// Consulta del equipo (§57): coordinadores (jefe inmediato), jefes de área y directores, con canVerEquipo.
// Lo que escribe (corrección manual, horarios, horas extra) sigue con canDirigirEquipo.
router.get('/equipo/permisos', asyncHandler(equipoController.permisos));
// Historial de novedades de RRHH del equipo (§56).
router.get('/novedades-equipo', canVerEquipo, validar(novedadesEquipoQuerySchema), asyncHandler(novedadEquipoController.historial));
// Pasivo vacacional de su gente, solo en días (claude/modulo recursoshumanos.md §58.6).
router.get('/pasivo-vacacional-equipo', canVerEquipo, validar(pasivoEquipoQuerySchema), asyncHandler(pasivoEquipoController.pasivo));
// Retiros de Claro del equipo y su fecha de retiro en la Red Maestra (§59). Solo quien gestiona
// un equipo (jefe como Kevin Buitrago); el coordinador no la ve ni la registra (§61).
router.get('/retiros-equipo', canDirigirEquipo, validar(retirosEquipoQuerySchema), asyncHandler(retiroEquipoController.listar));
router.get('/retiros-equipo/pendientes', canDirigirEquipo, asyncHandler(retiroEquipoController.pendientes));
router.put('/retiros-equipo/:empleadoId/retiro-rm', canDirigirEquipo, validar(retiroRmSchema), asyncHandler(retiroEquipoController.registrarRetiroRm));
// Personal del equipo: solo información laboral de su árbol vigente, y su Excel (§115). Jefes y directores
// (quien gestiona un equipo), como Retiros; el coordinador no la ve.
router.get('/personal-equipo', canDirigirEquipo, asyncHandler(personalEquipoController.listar));
router.get('/personal-equipo/excel', canDirigirEquipo, asyncHandler(personalEquipoController.excel));
// Coordinadores del jefe y su gente; pasar personas de un coordinador a otro, hoy o desde una fecha (§135). Solo quien
// gestiona el equipo y además está en `cambio_coordinador_cedulas` (Kevin Buitrago y Mayra Barbosa).
router.get('/coordinadores-equipo', canDirigirEquipo, asyncHandler(cambioCoordinadorController.vista));
router.post('/coordinadores-equipo/previsualizar', canDirigirEquipo, validar(cambioCoordinadorSchema), asyncHandler(cambioCoordinadorController.previsualizar));
router.post('/coordinadores-equipo/cambiar', canDirigirEquipo, validar(cambioCoordinadorSchema), asyncHandler(cambioCoordinadorController.cambiar));
router.post('/coordinadores-equipo/programados/cancelar', canDirigirEquipo, validar(cancelarCambioCoordinadorSchema), asyncHandler(cambioCoordinadorController.cancelar));

// Horarios del equipo en solo consulta (§146): el coordinador ve los de su equipo y su centro de costo, como en Hoy.
// Van antes de /equipo/:empleadoId. No hay escritura con este alcance.
router.get('/equipo/horarios', canVerEquipo, validar(horariosVistaEquipoQuerySchema), asyncHandler(horarioController.horariosVistaEquipo));
// Horas extra de su equipo y su centro de costo con su cumplimiento, solo consulta (§147).
router.get('/equipo/horas-extra', canVerEquipo, validar(misHorasExtraQuerySchema), asyncHandler(horaExtraController.vistaEquipo));
// Plantilla de la malla del coordinador, solo descarga (§152): su equipo y su centro de costo, o la gente de un coordinador.
router.get('/equipo/horarios/malla/plantilla', canVerEquipo, validar(plantillaMallaVistaEquipoQuerySchema), asyncHandler(horarioController.plantillaMallaVistaEquipo));
router.get('/equipo/horarios/marcas', canVerEquipo, validar(horariosVistaEquipoQuerySchema), asyncHandler(horarioController.marcasVistaEquipo));
// El Director de Tecnología (§68) además consulta todas las campañas: `alcance=todas` o `campania_id`.
router.get('/equipo', canVerEquipo, validar(equipoQuerySchema), asyncHandler(equipoController.equipo));
router.get('/equipo/campanias', canVerEquipo, asyncHandler(equipoController.campanias));
router.get('/equipo/:empleadoId/jornadas', canVerEquipo, validar(empleadoIdParamSchema), asyncHandler(equipoController.jornadasDe));
router.get('/equipo/:empleadoId/jornada/:fecha/trazabilidad', canVerEquipo, validar(trazabilidadEquipoParamsSchema), asyncHandler(equipoController.trazabilidadDe));
router.get('/equipo/estadisticas', canVerEquipo, validar(rangoQuerySchema), asyncHandler(equipoController.estadisticasEquipo));
router.get('/equipo/resumen-mensual', canVerEquipo, validar(reporteFinancieraQuerySchema),asyncHandler(equipoController.resumenMensual));
router.get('/equipo/resumen-mensual/excel', canVerEquipo, validar(reporteFinancieraQuerySchema), asyncHandler(equipoController.resumenMensualExcel));
router.post('/equipo/jornada/:id/evento', canDirigirEquipo, validar(eventoManualSchema), asyncHandler(equipoController.registrarEventoManual));

router.get('/horarios/plantillas', canDirigirEquipo, asyncHandler(horarioController.listarPlantillas));
router.post('/horarios/plantillas', canDirigirEquipo, validar(crearPlantillaSchema), asyncHandler(horarioController.crearPlantilla));
router.put('/horarios/plantillas/:id', canDirigirEquipo, validar(actualizarPlantillaSchema), asyncHandler(horarioController.actualizarPlantilla));
router.delete('/horarios/plantillas/:id', canDirigirEquipo, validar(idParamSchema), asyncHandler(horarioController.eliminarPlantilla));

// Malla de horarios en Excel (§55). Van antes de /horarios/:id para no confundirse con un id.
// Plantilla de cargue con el equipo directo, una fila por persona y día (§75).
router.get('/horarios/malla/plantilla', canDirigirEquipo, validar(plantillaMallaQuerySchema), asyncHandler(horarioController.plantillaMalla));
router.post('/horarios/malla/previsualizar', canDirigirEquipo, subirMalla, asyncHandler(horarioController.previsualizarMalla));
router.post('/horarios/malla/aplicar', canDirigirEquipo, subirMalla, asyncHandler(horarioController.aplicarMalla));
// Horarios de Workforce (recursoshumanos §67): por campaña y centro de costo, con quién y cuándo los asignó;
// asigna a mano o con la malla en Excel y edita, de hoy en adelante. Únicas escrituras de Workforce (verifyToken).
router.get('/workforce/horarios', isWorkforce, validar(horariosWorkforceQuerySchema), asyncHandler(horarioController.horariosWorkforce));
router.get('/workforce/horarios/excel', isWorkforce, validar(horariosWorkforceQuerySchema), asyncHandler(horarioController.excelHorariosWorkforce));
// Hora de entrada y salida del personal que se mide solo por biométrico, por campaña o todas, en un rango (§136).
router.get('/workforce/biometrico/excel', isWorkforce, validar(entradasBiometricoQuerySchema), asyncHandler(financieraController.entradasBiometricoExcel));
// Conexiones de los agentes por día: primer login y último registro de AsisLock, primera y última del molinete (§138).
router.get('/workforce/biometrico/estado', isFinancieraOWorkforce, validar(estadoBiometricoQuerySchema), asyncHandler(financieraController.estadoBiometrico));
router.get('/workforce/biometrico/areas', isFinancieraOWorkforce, asyncHandler(financieraController.alertasAreaBiometrico));
router.get('/workforce/agentes/conexiones/excel', isWorkforce, validar(entradasBiometricoQuerySchema), asyncHandler(financieraController.conexionesAgentesExcel));
router.get('/workforce/horarios/sin-horario', isWorkforce, validar(horariosWorkforceQuerySchema), asyncHandler(horarioController.sinHorarioWorkforce));
router.get('/workforce/horarios/centros', isWorkforce, validar(centrosWorkforceQuerySchema), asyncHandler(horarioController.centrosWorkforce));
router.get('/workforce/horarios/malla/plantilla', isWorkforce, validar(plantillaMallaWorkforceQuerySchema), asyncHandler(horarioController.plantillaMallaWorkforce));
router.post('/workforce/horarios/malla/previsualizar', isWorkforce, subirMalla, asyncHandler(horarioController.previsualizarMallaWorkforce));
router.post('/workforce/horarios/malla/aplicar', isWorkforce, subirMalla, asyncHandler(horarioController.aplicarMallaWorkforce));
router.post('/workforce/horarios', isWorkforce, validar(asignarHorarioWorkforceSchema), asyncHandler(horarioController.asignarWorkforce));
router.put('/workforce/horarios/:id', isWorkforce, validar(actualizarHorarioWorkforceSchema), asyncHandler(horarioController.actualizarWorkforce));
// Avance de la consulta al biométrico (ZKBio) de los días pasados que se acaban de guardar (§155).
router.get('/workforce/horarios/biometrico/:id', isWorkforce, asyncHandler(horarioController.biometricoDiasPasados));
// Quién no tiene horario en todas las campañas, para quien las consulta todas (Director de Tecnología, §123): la
// misma consulta de Workforce (§70), en solo lectura. El permiso por cargo lo valida el servicio.
router.get('/horarios/sin-horario', canDirigirEquipo, validar(horariosWorkforceQuerySchema), asyncHandler(horarioController.sinHorarioTodasCampanias));
router.get('/horarios', canDirigirEquipo, validar(consultarHorariosQuerySchema), asyncHandler(horarioController.consultarHorarios));
router.get('/horarios/marcas', canDirigirEquipo, validar(consultarHorariosQuerySchema), asyncHandler(horarioController.marcasHorarios));
router.post('/horarios', canDirigirEquipo, validar(asignarHorarioSchema), asyncHandler(horarioController.asignarMasivo));
router.put('/horarios/:id', canDirigirEquipo, validar(actualizarAsignacionSchema), asyncHandler(horarioController.actualizarAsignacion));
router.delete('/horarios/:id', canDirigirEquipo, validar(idParamSchema), asyncHandler(horarioController.eliminarAsignacion));

// Horas extra (§51): el jefe las solicita por su equipo y las aprueba su director (bandeja = las que
// le toca aprobar; también las del flujo anterior de su propia gente).
// Equipo del formulario de horas extra (§94): la gente que gestiona el jefe, con quién aprueba.
// Vista de horas extra (§170): una sola vista para todos los roles. Pasa cualquier sesión; el servicio decide el
// alcance (financiera y Workforce todos, el jefe su árbol, el coordinador su equipo y su centro, el empleado él mismo)
// y solo a financiera le devuelve dinero.
router.get('/horas-extra/vista/resumen', validar(vistaHorasExtraQuerySchema), asyncHandler(vistaHorasExtraController.resumen));
router.get('/horas-extra/vista/grupos', validar(vistaHorasExtraQuerySchema), asyncHandler(vistaHorasExtraController.grupos));
router.get('/horas-extra/vista/empleados', validar(vistaHorasExtraQuerySchema), asyncHandler(vistaHorasExtraController.empleados));
router.get('/horas-extra/vista/empleado/:empleadoId', validar(empleadoIdParamSchema), asyncHandler(vistaHorasExtraController.empleado));
router.get('/horas-extra/vista/excel', validar(vistaHorasExtraQuerySchema), asyncHandler(vistaHorasExtraController.excel));
router.put('/horas-extra/:id/cancelar', canDirigirEquipo, validar(idParamSchema), asyncHandler(horaExtraController.cancelar));
router.get('/horas-extra/equipo', canDirigirEquipo, asyncHandler(horaExtraController.equipoParaSolicitar));
router.post('/horas-extra/solicitar', canDirigirEquipo, validar(solicitarHoraExtraSchema), asyncHandler(horaExtraController.solicitar));
// Solicitud masiva en Excel (§91): plantilla, vista previa y envío (todo o nada).
router.get('/horas-extra/excel/plantilla', canDirigirEquipo, validar(rangoQuerySchema), asyncHandler(horaExtraController.plantillaExcel));
router.post('/horas-extra/excel/previsualizar', canDirigirEquipo, subirMalla, asyncHandler(horaExtraController.previsualizarExcel));
router.post('/horas-extra/excel/enviar', canDirigirEquipo, subirMalla, asyncHandler(horaExtraController.enviarExcel));
router.post('/horas-extra/previsualizar', canDirigirEquipo, validar(previsualizarHoraExtraSchema), asyncHandler(horaExtraController.previsualizar));
router.get('/horas-extra/mias', canDirigirEquipo, validar(misHorasExtraQuerySchema), asyncHandler(horaExtraController.misSolicitudes));
router.get('/horas-extra', canDirigirEquipo, validar(bandejaHorasExtraQuerySchema), asyncHandler(horaExtraController.bandeja));
// Aprobar todas las pendientes que el director tiene en pantalla (§93). Va antes de /:id.
router.put('/horas-extra/aprobar-varias', canDirigirEquipo, validar(aprobarVariasHoraExtraSchema), asyncHandler(horaExtraController.aprobarVarias));
router.put('/horas-extra/:id/aprobar', canDirigirEquipo, validar(aprobarHoraExtraSchema), asyncHandler(horaExtraController.aprobar));
router.put('/horas-extra/:id/rechazar', canDirigirEquipo, validar(rechazarHoraExtraSchema), asyncHandler(horaExtraController.rechazar));

// Reporte mensual de horas extras (§32). Se llena solo con las horas aprobadas: solo lectura.
router.get('/reporte-horas-extra', canDirigirEquipo, validar(periodoQuerySchema), asyncHandler(reporteHorasExtraController.miReporte));

// --- Financiera (§32): reportes de horas extras y trazabilidad de todos por campaña ---
// Workforce (migración 114, recursoshumanos §65) consulta y descarga el reporte en horas, sin dinero.
router.get('/financiera/reporte-horas-extra', isFinancieraOWorkforce, validar(reporteFinancieraQuerySchema), asyncHandler(financieraController.reporte));
router.get('/financiera/reporte-horas-extra/excel', isFinancieraOWorkforce, validar(reporteFinancieraQuerySchema), asyncHandler(financieraController.reporteExcel));
// Histórico de asistencia de todos (§35, §71.1); Workforce también lo consulta y descarga (recursoshumanos §66).
router.get('/financiera/resumen-mensual', isFinancieraOWorkforce, validar(reporteFinancieraQuerySchema), asyncHandler(financieraController.resumenMensual));
router.get('/financiera/resumen-mensual/excel', isFinancieraOWorkforce, validar(reporteFinancieraQuerySchema), asyncHandler(financieraController.resumenMensualExcel));
// Home de financiera/admin (§37): RRHH, asistencia, horas extra y costos del mes en una respuesta.
// Ajuste de la primera marcación del molinete a la hora corregida en ZKBio (§99), solo financiera.
router.post('/molinete/primera-marcacion', isFinanciera, validar(ajustePrimeraMarcacionSchema), asyncHandler(molineteAjusteController.ajustarPrimeraMarcacion));
router.get('/financiera/home', isFinanciera, validar(reporteFinancieraQuerySchema), asyncHandler(financieraController.home));
router.get('/financiera/campanias', isFinancieraOWorkforce, asyncHandler(financieraController.campanias));
// Asistencia en vivo de todos o de una campaña (§47); el histórico es el resumen mensual y la trazabilidad.
router.get('/financiera/en-vivo', isFinanciera, validar(empleadosFinancieraQuerySchema), asyncHandler(financieraController.enVivo));
router.get('/financiera/empleados', isFinanciera, validar(empleadosFinancieraQuerySchema), asyncHandler(financieraController.empleados));
router.get('/financiera/empleados/:empleadoId/jornadas', isFinancieraOWorkforce, validar(jornadasEmpleadoSchema), asyncHandler(financieraController.jornadasDe));
router.get('/financiera/empleados/:empleadoId/jornada/:fecha/trazabilidad', isFinancieraOWorkforce, validar(trazabilidadEquipoParamsSchema), asyncHandler(financieraController.trazabilidadDe));
// Todas las solicitudes de cambio de turno y su estado, solo lectura (§50).
router.get('/financiera/cambios-turno', isFinancieraOWorkforce, validar(financieraCambiosTurnoQuerySchema), asyncHandler(cambioTurnoController.todas));
router.get('/financiera/cambios-turno/excel', isFinancieraOWorkforce, validar(financieraCambiosTurnoQuerySchema), asyncHandler(cambioTurnoController.todasExcel));

module.exports = router;
