// Cargos que, además de su equipo, consultan la asistencia de todas las campañas (asistencia.md §68).
// Es solo lectura: en vivo, histórico, trazabilidad y los horarios asignados (§74). Gestionar (asignar
// horarios, horas extra, correcciones) sigue siendo solo para su equipo. Se comparan sin tildes ni mayúsculas, como vienen del catálogo `cargo`.
const CARGOS_VISTA_TODAS_CAMPANIAS = ['DIRECTOR DE TECNOLOGIA'];

function normalizarCargo(cargo) {
    return String(cargo ?? '')
        .normalize('NFD')
        .replace(/[̀-ͯ]/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .toUpperCase();
}

function veTodasLasCampanias(cargo) {
    const normalizado = normalizarCargo(cargo);
    return normalizado !== '' && CARGOS_VISTA_TODAS_CAMPANIAS.includes(normalizado);
}

// Coordinadores (§98): además de su equipo consultan, en solo lectura, el resto del personal de su campaña, para
// cubrir el equipo de un coordinador que faltó. Se reconoce por el cargo (COORDINADOR…), como en §86.
function esCoordinador(cargo) {
    return /\bCOORDINADOR/.test(normalizarCargo(cargo));
}

// Pestaña "Personal" de Equipo (§115): solo jefes de área y directores, es decir, quien gestiona un equipo y no tiene
// cargo de coordinador. Un coordinador que figure como gestor de alguien tampoco la ve.
function veraPersonalEquipo({ gestiona, cargo }) {
    return Boolean(gestiona) && !esCoordinador(cargo);
}

// Alcance pedido por la pantalla de Equipo: su equipo (por defecto), todas las campañas o una.
// `alcance` = 'todas' gana sobre `campania_id`.
function alcanceDeConsulta({ alcance, campaniaId } = {}) {
    if (alcance === 'todas') return { tipo: 'todas', campaniaId: null };
    if (campaniaId != null && campaniaId !== '') return { tipo: 'campania', campaniaId: Number(campaniaId) };
    return { tipo: 'equipo', campaniaId: null };
}

module.exports = { CARGOS_VISTA_TODAS_CAMPANIAS, normalizarCargo, veTodasLasCampanias, esCoordinador, veraPersonalEquipo, alcanceDeConsulta };
