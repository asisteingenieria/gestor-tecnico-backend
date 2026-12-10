const retiroRepo = require('../../repositories/asistencia/retiroEquipoRepository');
const equipoRepo = require('../../repositories/asistencia/equipoRepository');
const notificacionRepo = require('../../repositories/asistencia/notificacionAsistenciaRepository');
const notificacionService = require('./notificacionAsistenciaService');
const parametroRepo = require('../../repositories/asistencia/parametroRepository');
const { presentarRetiro, mensajeAvisoRetiro, errorFechaRetiroRm, cedulasDe, registraFechaRetiroRm } = require('../../domain/asistencia/retirosEquipo');
const { fechaLaboral } = require('../../utils/fechaBogota');
const { NoEncontradoError, NoAutorizadoError, ReglaAsistenciaError } = require('../../errors/AppError');

// Retiros de Claro para la Red Maestra (asistencia.md §59). Desde §122 solo campaña T&T y desde §122.1 solo para
// quien está en el parámetro `retiro_rm_cedulas` (Kevin Buitrago): esa persona ve todos los retiros de T&T, recibe
// el aviso y registra la fecha; los demás jefes no ven nada (la ruta exige además canDirigirEquipo).

async function autorizado(usersCompanyId) {
    if (!usersCompanyId) return false;
    const [cedula, params] = await Promise.all([equipoRepo.cedulaDe(usersCompanyId), parametroRepo.obtener()]);
    return registraFechaRetiroRm({ cedula, cedulasAutorizadas: params.retiro_rm_cedulas });
}

async function listar({ usersCompanyId, soloPendientes }) {
    if (!(await autorizado(usersCompanyId))) return [];
    return (await retiroRepo.listar({ soloPendientes })).map(presentarRetiro);
}

// `aplica`: puede registrar la fecha; si no, el portal no le muestra Retiros (§122.1).
async function pendientes({ usersCompanyId }) {
    if (!(await autorizado(usersCompanyId))) return { pendientes: 0, aplica: false };
    return { pendientes: await retiroRepo.contarPendientes(), aplica: true };
}

// `fecha` null borra la fecha (el retiro vuelve a quedar pendiente). Se guarda por la ficha de quien la registra
// (regla 16 de la arquitectura): la misma persona la ve igual entre con su usuario o con su cédula.
async function registrarRetiroRm({ usersCompanyId, empleadoId, fecha }) {
    if (!(await autorizado(usersCompanyId))) throw new NoAutorizadoError('No tienes permiso para registrar la fecha de retiro en la Red Maestra');
    const retiro = await retiroRepo.retiroDe(empleadoId);
    if (!retiro) throw new NoEncontradoError('Retiro de T&T no encontrado');
    const error = errorFechaRetiroRm(fecha || null, { hoy: fechaLaboral(new Date()), fechaIngreso: retiro.fecha_ingreso });
    if (error) throw new ReglaAsistenciaError(error);
    await retiroRepo.guardarFechaRetiroRm({ empleadoId, fecha: fecha || null, porUsersCompanyId: usersCompanyId });
    const filas = await retiroRepo.listar();
    return presentarRetiro(filas.find((f) => f.empleado_id === empleadoId));
}

// Aviso a la campana cuando RRHH registra un retiro de Claro de la campaña T&T (§122): solo a quienes registran la
// fecha (`retiro_rm_cedulas`, §122.1). Lo llama el controller de RRHH después de guardar el retiro.
async function avisarRetiro(empleadoId) {
    const contrato = await retiroRepo.contratoRetiradoParaAviso(empleadoId);
    if (!contrato) return { avisados: 0 };
    const params = await parametroRepo.obtener();
    const destinatarios = (await retiroRepo.fichasPorCedulas(cedulasDe(params.retiro_rm_cedulas)))
        .filter((id) => id !== empleadoId);
    const mensaje = mensajeAvisoRetiro({ nombre: contrato.nombre, fechaRetiro: contrato.fecha_retiro });
    const notificaciones = destinatarios.map((id) => ({ usersCompanyId: id, tipo: 'retiro_empleado', mensaje }));
    if (!notificaciones.length) return { avisados: 0 };
    await notificacionRepo.insertarVarias(notificaciones);
    notificacionService.avisarEnVivo(notificaciones);
    return { avisados: notificaciones.length };
}

module.exports = { listar, pendientes, registrarRetiroRm, avisarRetiro };
