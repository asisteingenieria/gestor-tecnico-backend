const personalEquipoService = require('../../services/asistencia/personalEquipoService');
const { enviarExcel } = require('./excel');

// Personal del equipo (asistencia.md §115): pestaña "Personal" de Equipo y su Excel.
async function listar(req, res) {
    res.json(await personalEquipoService.listar({ usersCompanyId: req.user.users_company_id }));
}

async function excel(req, res) {
    const r = await personalEquipoService.excel({ usersCompanyId: req.user.users_company_id });
    enviarExcel(res, r.nombre, r.buffer);
}

module.exports = { listar, excel };
