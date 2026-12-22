const express = require('express');
const router = express.Router();
// Bloqueo de escritura por estado del empleado: inhabilitado y retirado (recursoshumanos §80-§81).
const { porEmpleado, porContrato, porNovedad, porTraspaso, porVacaciones } = require('../middleware/empleadoEditable');
const userCompanyController = require('../controllers/userCompanyController');
const cargoController = require('../controllers/cargoController');
const { verifyToken } = require('../middleware/auth');
const asyncHandler = require('../middleware/asyncHandler');
const uploadEmpleados = require('../middleware/uploadEmpleados');
const { soportesNovedad, soportesTraspaso, documentosEmpleado } = require('../middleware/uploadSoportesRrhh');
const { archivoExpediente } = require('../middleware/uploadExpediente');

// Lectura de la ficha de empleados: RRHH, financiera y admin, más cualquier usuario con el
// permiso de solo lectura `ver_empleados_rrhh` (migración 095), p. ej. un técnico puntual.
// El admin y los usuarios con el permiso la usan en SOLO LECTURA: ven la lista, la ficha
// completa y los documentos, pero NO crean, editan, eliminan ni importan (eso lo bloquea
// verificarGestionRRHH).
const verificarRecursosHumanos = (req, res, next) => {
    // financiera administra RRHH igual que recursosHumanos (asistencia.md §32).
    if (['recursosHumanos', 'financiera', 'admin'].includes(req.user.role) || req.user.ver_empleados_rrhh || req.user.consulta_rrhh) {
        return next();
    }
    return res.status(403).json({
        success: false,
        message: 'Acceso denegado. Solo Recursos Humanos puede acceder a esta funcionalidad.'
    });
};

// Consulta (solo lectura) de novedades, traspasos, pasivo vacacional y la descarga de empleados: RRHH y
// financiera, más la Directora de Gestión Humana por su cargo (`consulta_rrhh`, recursoshumanos §64). Las
// escrituras siguen en verificarGestionRRHH; verifyToken además le cierra todo lo que no sea GET.
const verificarConsultaRRHH = (req, res, next) => {
    if (['recursosHumanos', 'financiera'].includes(req.user.role) || req.user.consulta_rrhh) {
        return next();
    }
    return res.status(403).json({
        success: false,
        message: 'Acceso denegado. Esta consulta es solo para Recursos Humanos.'
    });
};

// Consulta de novedades, traspasos y pasivo vacacional que además abre a Workforce (migración 114,
// recursoshumanos §65). Workforce los recibe sin diagnóstico, sin salarios y sin pesos (lo recorta el
// controller con utils/workforce.js); los soportes y la ficha completa siguen en verificarConsultaRRHH.
const verificarConsultaRRHHoWorkforce = (req, res, next) => {
    if (req.user.role === 'workforce') return next();
    return verificarConsultaRRHH(req, res, next);
};

// Personal con solo información laboral (§65): Workforce, RRHH y financiera.
const verificarPersonalLaboral = (req, res, next) => {
    if (['workforce', 'recursosHumanos', 'financiera'].includes(req.user.role)) return next();
    return res.status(403).json({ success: false, message: 'Acceso denegado.' });
};

// Descarga del pasivo vacacional: financiera (con pesos, §58.2) y Workforce (en días, §65).
const verificarDescargaPasivo = (req, res, next) => {
    if (['financiera', 'workforce'].includes(req.user.role)) return next();
    return res.status(403).json({ success: false, message: 'Solo financiera puede hacer esta acción.' });
};

// Gestión (escritura) del módulo de empleados y de sus submódulos (novedades, traspasos,
// vacaciones): solo recursosHumanos y financiera. El admin NO entra aquí: su acceso al módulo
// es de solo lectura sobre empleados y documentos. (Quitarle al admin la escritura en RRHH era
// la decisión pendiente de CLAUDE.md "Roles"; se toma aquí: en RRHH el admin es solo lectura.)
const verificarGestionRRHH = (req, res, next) => {
    if (!['recursosHumanos', 'financiera'].includes(req.user.role)) {
        return res.status(403).json({
            success: false,
            message: 'Acceso denegado. Esta acción es solo para Recursos Humanos.'
        });
    }
    next();
};

// Catálogo de cargos (§61.4): solo recursosHumanos. Financiera no lo ve ni lo edita.
const verificarSoloRecursosHumanos = (req, res, next) => {
    if (req.user.role !== 'recursosHumanos') {
        return res.status(403).json({
            success: false,
            message: 'Acceso denegado. El catálogo de cargos es solo para Recursos Humanos.'
        });
    }
    next();
};

// Lectura del listado de empleados: además de RRHH, gestorActivos la necesita
// (solo lectura) para el selector de "agente asignado" al crear/editar un activo.
const verificarLecturaEmpleados = (req, res, next) => {
    if (['gestorActivos', 'recursosHumanos', 'financiera', 'admin'].includes(req.user.role) || req.user.ver_empleados_rrhh || req.user.consulta_rrhh) {
        return next();
    }
    return res.status(403).json({
        success: false,
        message: 'Acceso denegado.'
    });
};

// Gasto total en salarios: solo financiera y admin. recursosHumanos ve contratación, no costos.
// Solo el rol financiera (sin el admin del sistema): ajuste del saldo y descarga del pasivo vacacional (§58.2).
const verificarSoloFinanciera = (req, res, next) => {
    if (req.user.role !== 'financiera') {
        return res.status(403).json({ success: false, message: 'Solo financiera puede hacer esta acción.' });
    }
    next();
};

const verificarFinanciera = (req, res, next) => {
    if (!['financiera', 'admin'].includes(req.user.role)) {
        return res.status(403).json({
            success: false,
            message: 'Acceso denegado.'
        });
    }
    next();
};

router.use(verifyToken);

router.get('/',                          verificarLecturaEmpleados, userCompanyController.getAll);
router.get('/catalogos',                 verificarRecursosHumanos, userCompanyController.getCatalogos);
// Catálogo de cargos, solo Recursos Humanos (§61, §61.4): antes de las rutas '/:id'.
router.get('/cargos',                    verificarSoloRecursosHumanos, cargoController.listar);
router.post('/cargos',                   verificarSoloRecursosHumanos, cargoController.crear);
router.put('/cargos/:cargoId',           verificarSoloRecursosHumanos, cargoController.actualizar);
router.delete('/cargos/:cargoId',        verificarSoloRecursosHumanos, cargoController.eliminar);
// Excel con la jefatura de cada empleado vigente y quién le sube el horario (§51). Antes de '/:id'.
router.get('/export/jefaturas',          verificarRecursosHumanos, userCompanyController.exportarJefaturas);
// Excel de empleados con toda su información, por estado y rango de fechas (§56): solo RRHH y financiera.
router.get('/export/empleados',          verificarConsultaRRHH, userCompanyController.exportarEmpleados);
// Personal con solo información laboral (Workforce, §65).
router.get('/laboral',                   verificarPersonalLaboral, userCompanyController.getPersonalLaboral);
router.get('/laboral/export',            verificarPersonalLaboral, userCompanyController.exportarPersonalLaboral);
router.get('/gasto-total',               verificarFinanciera, userCompanyController.getGastoTotal);

// Import masivo de empleados desde Excel (escritura: no admin)
router.post('/import-excel/preview',     verificarGestionRRHH, uploadEmpleados.single('archivo'), asyncHandler(userCompanyController.previewImportExcel));
router.post('/import-excel/commit',      verificarGestionRRHH, uploadEmpleados.single('archivo'), asyncHandler(userCompanyController.commitImportExcel));

// Novedades RRHH (deben ir antes de '/:id' para no colisionar con ella). Submódulo cerrado al
// admin: su solo lectura es sobre empleados y documentos, no sobre novedades.
router.get('/novedades',                 verificarConsultaRRHHoWorkforce, userCompanyController.getNovedades);
router.get('/novedades/export',          verificarConsultaRRHHoWorkforce, userCompanyController.exportarNovedades);
router.post('/novedades',                verificarGestionRRHH, porContrato, userCompanyController.createNovedad);
router.get('/novedades/:novedadId',      verificarConsultaRRHHoWorkforce, userCompanyController.getNovedadById);
router.put('/novedades/:novedadId',      verificarGestionRRHH, porNovedad, porContrato, userCompanyController.updateNovedad);
router.delete('/novedades/:novedadId',   verificarGestionRRHH, porNovedad, userCompanyController.deleteNovedad);
// Soportes documentales (PDF o imagen) de una novedad, uno por tipo de soporte (migración 069)
router.get('/novedades/:novedadId/soportes',                               verificarConsultaRRHH, userCompanyController.getSoportesNovedad);
router.post('/novedades/:novedadId/soportes/:tipoSoporteId',               verificarGestionRRHH, porNovedad, soportesNovedad.middleware, userCompanyController.subirSoporteNovedad);
router.get('/novedades/:novedadId/soportes/:tipoSoporteId/archivo',        verificarConsultaRRHH, userCompanyController.descargarSoporteNovedad);
router.delete('/novedades/:novedadId/soportes/:tipoSoporteId',             verificarGestionRRHH, porNovedad, userCompanyController.eliminarSoporteNovedad);
// Documento del expediente enlazado a la novedad (migración 098)
router.get('/novedades/:novedadId/expediente/:archivoId/archivo',          verificarConsultaRRHH, userCompanyController.descargarDocumentoExpedienteNovedad);

// Traspasos (submódulo cerrado al admin)
router.get('/traspasos',                 verificarConsultaRRHHoWorkforce, userCompanyController.getTraspasos);
router.get('/traspasos/export',          verificarConsultaRRHHoWorkforce, userCompanyController.exportarTraspasos);
// Alertas de traspasos (evaluación del encargo, retorno del trabajo en casa — migración 070)
router.get('/traspasos/alertas',         verificarConsultaRRHHoWorkforce, userCompanyController.getAlertasTraspasos);
router.post('/traspasos',                verificarGestionRRHH, porContrato, userCompanyController.createTraspaso);
router.get('/traspasos/:traspasoId',     verificarConsultaRRHHoWorkforce, userCompanyController.getTraspasoById);
router.put('/traspasos/:traspasoId',     verificarGestionRRHH, porTraspaso, porContrato, userCompanyController.updateTraspaso);
router.delete('/traspasos/:traspasoId',  verificarGestionRRHH, porTraspaso, userCompanyController.deleteTraspaso);
router.post('/traspasos/:traspasoId/alertas/evaluacion',                   verificarGestionRRHH, userCompanyController.reenviarAlertaEvaluacion);
// Documentos (PDF o imagen) de un traspaso, uno por tipo de documento (migración 070)
router.get('/traspasos/:traspasoId/soportes',                              verificarConsultaRRHH, userCompanyController.getSoportesTraspaso);
router.post('/traspasos/:traspasoId/soportes/:tipoSoporteId',              verificarGestionRRHH, porTraspaso, soportesTraspaso.middleware, userCompanyController.subirSoporteTraspaso);
router.get('/traspasos/:traspasoId/soportes/:tipoSoporteId/archivo',       verificarConsultaRRHH, userCompanyController.descargarSoporteTraspaso);
router.delete('/traspasos/:traspasoId/soportes/:tipoSoporteId',            verificarGestionRRHH, porTraspaso, userCompanyController.eliminarSoporteTraspaso);

// Pasivo vacacional (submódulo cerrado al admin)
// Pasivo vacacional calculado (§58): fórmula del Excel de Gestión Humana + saldo inicial de la migración 106
router.get('/pasivo-vacacional',                      verificarConsultaRRHHoWorkforce, userCompanyController.getPasivoVacacional);
router.get('/pasivo-vacacional/export',               verificarDescargaPasivo, userCompanyController.exportarPasivoVacacional);
router.put('/pasivo-vacacional/:empleadoId/saldo',     verificarSoloFinanciera, userCompanyController.ajustarSaldoPasivo);
router.get('/pasivo-vacacional/:empleadoId/ajustes',   verificarSoloFinanciera, userCompanyController.historialSaldoPasivo);
router.get('/vacaciones',                verificarGestionRRHH, userCompanyController.getVacaciones);
router.post('/vacaciones',               verificarGestionRRHH, porContrato, userCompanyController.createVacaciones);
router.get('/vacaciones/:vacacionesId',  verificarGestionRRHH, userCompanyController.getVacacionesById);
router.put('/vacaciones/:vacacionesId',  verificarGestionRRHH, porVacaciones, porContrato, userCompanyController.updateVacaciones);
router.delete('/vacaciones/:vacacionesId', verificarGestionRRHH, porVacaciones, userCompanyController.deleteVacaciones);

// --- Lectura de la ficha del empleado (admin incluido) ---
router.get('/:id',                       verificarRecursosHumanos, userCompanyController.getById);
router.get('/:id/activos',               verificarRecursosHumanos, userCompanyController.getActivos);
router.get('/:id/retiro',                verificarRecursosHumanos, userCompanyController.getRetiro);
// Historial de jefe inmediato: cambios de coordinador hechos por el jefe desde Equipo (asistencia.md §135).
router.get('/:id/cambios-coordinador',   verificarRecursosHumanos, userCompanyController.getCambiosCoordinador);
// Documentación del empleado y contrato y anexos (migración 088): PDF de hasta 50 MB.
// Listar y descargar: lectura (admin incluido). Subir y eliminar: solo gestión (no admin).
router.get('/:id/documentos',                    verificarRecursosHumanos, userCompanyController.getDocumentosEmpleado);
router.get('/:id/documentos/:tipo/archivo',      verificarRecursosHumanos, userCompanyController.descargarDocumentoEmpleado);
router.put('/:id/documentos/:tipo',              verificarGestionRRHH, porEmpleado({ documentos: true }), documentosEmpleado.middleware, userCompanyController.subirDocumentoEmpleado);
router.delete('/:id/documentos/:tipo',           verificarGestionRRHH, porEmpleado({ documentos: true }), userCompanyController.eliminarDocumentoEmpleado);

// Expediente documental (migración 097, §49): carpetas 1.SELECCION … 6.NOVEDADES. Lectura como los
// documentos (incluye admin y ver_empleados_rrhh, solo lectura); subir y eliminar, solo RRHH/financiera.
router.get('/:id/expediente',                         verificarRecursosHumanos, userCompanyController.getExpediente);
router.get('/:id/expediente/:archivoId/archivo',      verificarRecursosHumanos, userCompanyController.descargarArchivoExpediente);
router.post('/:id/expediente/:categoria',             verificarGestionRRHH, porEmpleado({ documentos: true }), archivoExpediente, userCompanyController.subirArchivoExpediente);
router.delete('/:id/expediente/:archivoId',           verificarGestionRRHH, porEmpleado({ documentos: true }), userCompanyController.eliminarArchivoExpediente);

// --- Escritura de la ficha del empleado (no admin) ---
router.post('/',                         verificarGestionRRHH, userCompanyController.create);
router.post('/:id/retiro',               verificarGestionRRHH, userCompanyController.registrarRetiro);
router.post('/:id/inhabilitar',          verificarGestionRRHH, userCompanyController.inhabilitar);
// Quitar el inhabilitado por error (§82): solo financiera, como reactivar.
router.delete('/:id/inhabilitar',        verificarSoloFinanciera, userCompanyController.quitarInhabilitado);
router.put('/:id',                       verificarGestionRRHH, porEmpleado(), userCompanyController.update);
router.put('/:id/activos/:activoId',     verificarGestionRRHH, porEmpleado(), userCompanyController.assignActivo);
router.put('/:id/retiro',                verificarGestionRRHH, userCompanyController.actualizarRetiro);
router.delete('/:id',                    verificarGestionRRHH, porEmpleado(), userCompanyController.delete);
router.delete('/:id/activos/:activoId',  verificarGestionRRHH, userCompanyController.unassignActivo);
// Reactivar (borrar el retiro): solo financiera (§81). Editar el retiro (PUT) sigue para RRHH y financiera.
router.delete('/:id/retiro',             verificarSoloFinanciera, userCompanyController.reactivarEmpleado);

module.exports = router;
