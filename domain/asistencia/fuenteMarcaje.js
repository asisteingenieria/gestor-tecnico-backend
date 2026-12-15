/**
 * Quién marca por AsisLock y quién no (asistencia.md §83). Puro, sin E/S.
 *
 * AsisLock (con sus estados Conectado, Break, Baño, Almuerzo, Capacitación y Desconectado) es de la
 * operación: agentes, coordinadores y backoffice de las campañas. El staff (técnicos, desarrolladores,
 * analistas, formadores, jefes, directores, administrativos…) no entra a AsisLock: marca por molinete
 * o por el portal, y en el monitor del equipo no tiene pausas que mostrar.
 *
 * Regla, en orden:
 *   0. Cargo de backoffice (BACKOFFICE, BACKOFFICE OBAMACARE, COORDINADOR BACKOFFICE…) → no, aunque se conecte a
 *      AsisLock: el backoffice se mide solo por el biométrico (asistencia.md §139).
 *   1. Si hoy tiene registros de AsisLock, usa AsisLock (nunca se esconde un dato real).
 *   2. Centro de costo de staff (ADMINISTRATIVO, DIRECCION …, y los nombres anteriores a la 093) → no.
 *   2b. Centro de costo de una campaña que marca solo por biométrico (Pymes de Claro, CBAP …, §134) → no.
 *   3. Cargo de agente, asesor o coordinador → sí. Jefe, director o gerente → no.
 *   4. Cualquier otro cargo → no.
 */

const sinTildes = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().trim();

const CENTROS_STAFF = new Set(['ADMINISTRATIVO', 'ADMINISTRACION', 'STAFF', 'TECNOLOGIA', 'RECURSOS HUMANOS', 'WORKFORCE']);

function esCentroStaff(centroCosto) {
    const c = sinTildes(centroCosto);
    return CENTROS_STAFF.has(c) || c.startsWith('DIRECCION');
}

// Campañas de la operación que no usan AsisLock: marcan solo en el biométrico (molinete). Prefijo del centro
// de costo: Pymes de Claro = CBAP INBOUND, CBAP WEB CALL BACK, CBAP WHATSAPP… (asistencia.md §134).
const PREFIJOS_CENTRO_BIOMETRICO = ['CBAP'];

function esCentroBiometrico(centroCosto) {
    const c = sinTildes(centroCosto);
    return PREFIJOS_CENTRO_BIOMETRICO.some((p) => c === p || c.startsWith(`${p} `));
}

/** Cargo de backoffice (BACKOFFICE, BACK OFFICE, BACKOFFICE OBAMACARE, COORDINADOR BACKOFFICE PE…), §139. */
function esCargoBackoffice(cargo) {
    return /BACK\s*OFFICE/.test(sinTildes(cargo));
}

function esCargoOperativo(cargo) {
    const c = sinTildes(cargo);
    if (/\b(JEFE|DIRECTOR|GERENTE)\b/.test(c)) return false;
    if (esCargoBackoffice(c)) return false;
    return /COORDINADOR|\b(AGENTE|ASESOR)\b/.test(c);
}

function usaAsislock({ cargo, centroCosto, tieneAsislockHoy = false }) {
    // El backoffice se mide solo por el biométrico, aunque se conecte a AsisLock (§139).
    if (esCargoBackoffice(cargo)) return false;
    if (tieneAsislockHoy) return true;
    if (esCentroStaff(centroCosto)) return false;
    if (esCentroBiometrico(centroCosto)) return false;
    return esCargoOperativo(cargo);
}

module.exports = { usaAsislock, esCentroStaff, esCentroBiometrico, esCargoOperativo, esCargoBackoffice };
