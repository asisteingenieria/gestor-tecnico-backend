const molineteAjusteService = require('../../services/asistencia/molineteAjusteService');

// Ajuste de la primera marcación del molinete a la hora corregida en ZKBio (asistencia.md §99).
async function ajustarPrimeraMarcacion(req, res) {
    const resultado = await molineteAjusteService.ajustarPrimeraMarcacion({
        cedula: req.body.cedula,
        fecha: req.body.fecha
    });
    res.json({ success: true, ...resultado });
}

// Mi jornada → Estadísticas (§118): su propia marcación; la cédula la pone el servidor.
async function miAjuste(req, res) {
    res.json({ success: true, ...(await molineteAjusteService.miAjuste(req.user.users_company_id)) });
}

async function ajustarMiPrimeraMarcacion(req, res) {
    const resultado = await molineteAjusteService.ajustarMiPrimeraMarcacion({
        usersCompanyId: req.user.users_company_id,
        fecha: req.body.fecha
    });
    res.json({ success: true, ...resultado });
}

module.exports = { ajustarPrimeraMarcacion, miAjuste, ajustarMiPrimeraMarcacion };
