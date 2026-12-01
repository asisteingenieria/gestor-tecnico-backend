// Respuesta HTTP de una descarga en Excel: cabeceras y nombre del archivo visibles para el frontend.
function enviarExcel(res, nombre, buffer) {
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${nombre}"`);
    res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition');
    res.send(buffer);
}

module.exports = { enviarExcel };
