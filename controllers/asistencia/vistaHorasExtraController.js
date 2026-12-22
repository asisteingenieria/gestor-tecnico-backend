const vistaService = require('../../services/asistencia/vistaHorasExtraService');
const { enviarExcel } = require('./excel');

// Vista de horas extra (asistencia.md §170): una sola vista para todos los roles. El alcance y el dinero los decide el
// servicio con el usuario de la sesión; aquí solo se pasa la consulta.

async function resumen(req, res) {
    res.json(await vistaService.resumen(req.user, req.query));
}

async function grupos(req, res) {
    res.json(await vistaService.grupos(req.user, req.query));
}

async function empleados(req, res) {
    res.json(await vistaService.empleadosDelGrupo(req.user, req.query));
}

async function empleado(req, res) {
    res.json(await vistaService.empleado(req.user, req.params.empleadoId, req.query));
}

async function excel(req, res) {
    const { nombre, buffer } = await vistaService.excel(req.user, req.query);
    enviarExcel(res, nombre, buffer);
}

module.exports = { resumen, grupos, empleados, empleado, excel };
