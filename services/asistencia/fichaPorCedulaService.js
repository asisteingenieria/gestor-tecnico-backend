const empleadoRepo = require('../../repositories/asistencia/empleadoRepository');
const { asislock } = require('../../domain/asistencia');

// Fichas de RRHH para una cédula que llega de AsisLock o del molinete (logins, marcaciones y consultas):
//   1. la identificación exacta;
//   2. si es un número de 7 dígitos, la forma con el prefijo 600 con la que RRHH guarda a los extranjeros
//      (6776237 → 6006776237), entre fichas PPT, PA o PEP (asistencia.md §69, §162);
//   3. la identificación secundaria (PA principal con la cédula venezolana como secundaria, §162).
async function fichasPorCedula(cedula, conn) {
    if (!cedula) return [];
    const exactas = await empleadoRepo.findPorNumeroIdentificacion(cedula, conn);
    if (exactas.length > 0) return exactas;
    const ppt = asislock.cedulaPptConPrefijo(cedula);
    const conPrefijo = ppt ? await empleadoRepo.findPptPorNumero(ppt, conn) : [];
    if (conPrefijo.length > 0) return conPrefijo;
    return empleadoRepo.findPorIdentificacionSecundaria(cedula, conn);
}

module.exports = { fichasPorCedula };
