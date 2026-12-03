const molineteAjusteService = require('../../services/asistencia/molineteAjusteService');

// Ajuste de la primera marcación del molinete a la hora corregida en ZKBio (asistencia.md §99).
async function ajustarPrimeraMarcacion(req, res) {
    const resultado = await molineteAjusteService.ajustarPrimeraMarcacion({
        cedula: req.body.cedula,
        fecha: req.body.fecha
    });
    res.json({ success: true, ...resultado });
}

module.exports = { ajustarPrimeraMarcacion };
