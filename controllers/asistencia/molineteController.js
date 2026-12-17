const molineteService = require('../../services/asistencia/molineteService');
const molineteAjusteService = require('../../services/asistencia/molineteAjusteService');
const biometricoDiasPasadosService = require('../../services/asistencia/biometricoDiasPasadosService');

// API del intermediario del molinete (asistencia.md §80).

async function salud(req, res) {
    res.json({ success: true, servicio: 'gestor-molinete', servidor_ahora: new Date().toISOString() });
}

// Desde dónde leer el molinete y qué áreas: el intermediario no guarda estado propio.
async function estadoLectura(req, res) {
    res.json({ success: true, ...(await molineteService.estadoLectura()) });
}

async function recibirMarcaciones(req, res) {
    res.json({ success: true, ...(await molineteService.recibirLote(req.body.marcaciones)) });
}

// Respuesta a una lectura de ZKBio que pidió el Gestor para ajustar la primera marcación (§117).
async function recibirLecturaAjuste(req, res) {
    res.json({ success: true, ...molineteAjusteService.recibirLectura(req.params.id, req.body) });
}

// Página de marcaciones de unas cédulas y días que pidió el Gestor (§155).
async function recibirLecturaMarcaciones(req, res) {
    res.json({ success: true, ...biometricoDiasPasadosService.recibirLectura(req.params.id, req.body) });
}

module.exports = { salud, estadoLectura, recibirMarcaciones, recibirLecturaAjuste, recibirLecturaMarcaciones };
