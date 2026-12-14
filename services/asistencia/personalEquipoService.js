const personalEquipoRepo = require('../../repositories/asistencia/personalEquipoRepository');
const equipoRepo = require('../../repositories/asistencia/equipoRepository');
const personalEquipo = require('../../utils/personalEquipo');
const { fechaHoraBogota } = require('../../utils/reporteEmpleados');
const { fechaLaboral } = require('../../utils/fechaBogota');
const { veraPersonalEquipo } = require('../../domain/asistencia/vistaTodasCampanias');
const { NoAutorizadoError } = require('../../errors/AppError');

// Personal del equipo (asistencia.md §115): la información laboral de la gente vigente del árbol de quien consulta
// —jefe de área, gestor o director; la ruta exige canDirigirEquipo—, para la pestaña "Personal" de Equipo y su Excel.
// Un coordinador no la ve aunque gestione a alguien (veraPersonalEquipo, por el cargo de su contrato).
async function personalDe(usersCompanyId) {
    const cargo = await equipoRepo.cargoDe(usersCompanyId);
    if (!veraPersonalEquipo({ gestiona: true, cargo })) {
        throw new NoAutorizadoError('La vista de personal es solo para jefes de área y directores');
    }
    const ids = await equipoRepo.idsDelArbol(usersCompanyId);
    const [filas, retirados] = await Promise.all([
        personalEquipoRepo.laboralesDe(ids, usersCompanyId),
        personalEquipoRepo.retiradosDe(ids, usersCompanyId)
    ]);
    return {
        empleados: filas.map((f) => personalEquipo.empleadoPersonal(f)),
        // Retirados que tenía a cargo (§133).
        retirados: retirados.map(personalEquipo.empleadoRetirado)
    };
}

async function listar({ usersCompanyId }) {
    return { success: true, ...(await personalDe(usersCompanyId)) };
}

async function excel({ usersCompanyId }) {
    const ahora = new Date();
    const { empleados, retirados } = await personalDe(usersCompanyId);
    return {
        buffer: personalEquipo.libroPersonalEquipo(empleados, fechaHoraBogota(ahora), undefined, retirados),
        nombre: personalEquipo.nombreArchivo(fechaLaboral(ahora)),
        total: empleados.length
    };
}

module.exports = { listar, excel };
