const inhabilitadoService = require('../../services/asistencia/inhabilitadoService');

// Empleados inhabilitados (recursoshumanos §80): ids y fecha, para el distintivo de las pantallas de asistencia.
async function listar(req, res) {
    res.json(await inhabilitadoService.listar());
}

module.exports = { listar };
