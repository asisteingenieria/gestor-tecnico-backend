const cambioCoordinadorService = require('../../services/asistencia/cambioCoordinadorService');
const { autorDe } = require('./autor');

// Cambio de coordinador por el jefe (asistencia.md §135): pestaña "Coordinadores" de Equipo.

async function vista(req, res) {
    res.json(await cambioCoordinadorService.vista({ usersCompanyId: req.user.users_company_id }));
}

const datosDelCambio = (req) => ({
    usersCompanyId: req.user.users_company_id,
    empleadoIds: req.body.empleados,
    destinoId: Number(req.body.destino_id),
    fecha: req.body.fecha
});

async function previsualizar(req, res) {
    res.json(await cambioCoordinadorService.previsualizar(datosDelCambio(req)));
}

async function cambiar(req, res) {
    res.json(await cambioCoordinadorService.cambiar({ ...datosDelCambio(req), autor: autorDe(req) }));
}

async function cancelar(req, res) {
    res.json(await cambioCoordinadorService.cancelar({ usersCompanyId: req.user.users_company_id, ids: req.body.ids }));
}

module.exports = { vista, previsualizar, cambiar, cancelar };
