const equipoRepo = require('../../repositories/asistencia/equipoRepository');
const { esCargoDirector, cedulasDe } = require('../../domain/asistencia/aprobacionJerarquica');

// A quién le ESCRIBE cada quien (asistencia.md §178): asignar y editar horarios, cargar la malla, corregir marcaciones
// y cambiar coordinadores.
//   - Jefe: la gente que gestiona (GESTOR), como siempre.
//   - Director (cargo con DIRECTOR): además la que gestionan sus jefes, y los jefes de ellos. Puede lo mismo que cada
//     uno de sus jefes. Es más corto que el árbol de consulta (§57): no incluye a quien gestiona otro director aunque
//     lo vea por jefe inmediato o centro de costo.
// Se calcula en cada petición, para que siga a RRHH.

async function esDirector(usersCompanyId, conn) {
    return esCargoDirector(await equipoRepo.cargoDe(usersCompanyId, conn));
}

/** Fichas que gestiona, con las columnas de listaEmpleadosACargo. */
async function listaGestionados(usersCompanyId, conn) {
    if (!(await esDirector(usersCompanyId, conn))) return equipoRepo.listaEmpleadosACargo(usersCompanyId, conn);
    return equipoRepo.listaEmpleadosPorIds(await equipoRepo.idsEnCadenaDeGestion(usersCompanyId, conn), conn);
}

/** De una lista de fichas, las que gestiona. */
async function gestionadosEntre(usersCompanyId, empleadoIds, conn) {
    if (!(await esDirector(usersCompanyId, conn))) return equipoRepo.subordinadosDe(usersCompanyId, empleadoIds, conn);
    const cadena = new Set(await equipoRepo.idsEnCadenaDeGestion(usersCompanyId, conn));
    return empleadoIds.map(Number).filter((id) => cadena.has(id));
}

async function gestiona(usersCompanyId, empleadoId, conn) {
    return (await gestionadosEntre(usersCompanyId, [Number(empleadoId)], conn)).length > 0;
}

/** Los jefes por los que responde: él mismo y, si es director, los que gestionan gente en su cadena. */
async function jefesDe(usersCompanyId, conn) {
    const propio = Number(usersCompanyId);
    if (!(await esDirector(propio, conn))) return [propio];
    return [...new Set([propio, ...(await equipoRepo.jefesEnCadenaDeGestion(propio, conn))])];
}

/**
 * Permisos por cédula (cambio de coordinador §135, retiros RM §122.1): los tiene quien está en la lista y el director
 * que tiene en su cadena a alguien de la lista (David Acero por Kevin Buitrago, Santiago Nuncira por Mayra Barbosa).
 */
async function autorizadoPorCedula(usersCompanyId, listaCedulas) {
    const cedulas = cedulasDe(listaCedulas);
    if (!usersCompanyId || cedulas.length === 0) return false;
    if (cedulas.includes(String(await equipoRepo.cedulaDe(usersCompanyId) ?? '').trim())) return true;
    if (!(await esDirector(usersCompanyId))) return false;
    return (await listaGestionados(usersCompanyId)).some((e) => cedulas.includes(String(e.numero_identificacion ?? '').trim()));
}

module.exports = { listaGestionados, gestionadosEntre, gestiona, jefesDe, autorizadoPorCedula };
