const inhabilitadoRepo = require('../../repositories/asistencia/inhabilitadoRepository');
const notificacionRepo = require('../../repositories/asistencia/notificacionAsistenciaRepository');
const notificacionService = require('./notificacionAsistenciaService');
const { destinatariosAviso, mensajeAviso, mensajeCancelado } = require('../../domain/asistencia/inhabilitado');

// Empleados inhabilitados (migración 127, recursoshumanos §80), para el distintivo de histórico, horarios y hoy.
// Solo ids y fecha: cada pantalla ya tiene el nombre de su gente.
async function listar() {
    const filas = await inhabilitadoRepo.listar();
    return { success: true, inhabilitados: filas.map((f) => ({ users_company_id: f.users_company_id, inhabilitado_en: f.inhabilitado_en })) };
}

// Aviso a la campana del coordinador, el jefe de área y el director: "Tienes un empleado pendiente por paz y
// salvo". Lo llama el controller de RRHH después de inhabilitar.
async function avisarInhabilitado(empleadoId) {
    return avisar(empleadoId, 'empleado_inhabilitado', mensajeAviso);
}

// Financiera quitó el inhabilitado (§82): los mismos jefes reciben "Se canceló el paz y salvo de …".
async function avisarCancelado(empleadoId) {
    return avisar(empleadoId, 'inhabilitacion_cancelada', mensajeCancelado);
}

async function avisar(empleadoId, tipo, armarMensaje) {
    const datos = await inhabilitadoRepo.datosParaAviso(empleadoId);
    if (!datos) return { avisados: 0 };
    const mensaje = armarMensaje(datos);
    const notificaciones = destinatariosAviso({ empleadoId, ...datos })
        .map((id) => ({ usersCompanyId: id, tipo, mensaje }));
    if (!notificaciones.length) return { avisados: 0 };
    await notificacionRepo.insertarVarias(notificaciones);
    notificacionService.avisarEnVivo(notificaciones);
    return { avisados: notificaciones.length };
}

module.exports = { listar, avisarInhabilitado, avisarCancelado };
