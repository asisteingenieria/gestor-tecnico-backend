const marcajeCasaService = require('../../services/asistencia/marcajeCasaService');
const { autorDe } = require('./autor');

// Marcaje desde el portal en los días en casa (asistencia.md §164).
const contextoDe = (req) => ({ autor: autorDe(req), ip: req.ip, userAgent: req.get('user-agent') });

async function estado(req, res) {
    res.json(await marcajeCasaService.estado({ usersCompanyId: req.user.users_company_id }));
}

async function marcarEntrada(req, res) {
    res.json(await marcajeCasaService.marcarEntrada({ usersCompanyId: req.user.users_company_id, contexto: contextoDe(req) }));
}

async function marcarSalida(req, res) {
    res.json(await marcajeCasaService.marcarSalida({ usersCompanyId: req.user.users_company_id, contexto: contextoDe(req) }));
}

module.exports = { estado, marcarEntrada, marcarSalida };
