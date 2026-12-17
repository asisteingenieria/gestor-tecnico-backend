// Auditoría de áreas del molinete (asistencia.md §149.1): quién marca por biométrico según su ficha pero está en
// ZKBio en un área que el Gestor no lee —como Ana Trejos en VISITANTES—, y por eso sale "No ha llegado". Solo lee.
const parametroRepo = require('../../repositories/asistencia/parametroRepository');
const empleadoRepo = require('../../repositories/asistencia/empleadoRepository');
const marcacionRepo = require('../../repositories/asistencia/molineteMarcacionRepository');
const { asislock, molinete } = require('../../domain/asistencia');
const { usaAsislock } = require('../../domain/asistencia/fuenteMarcaje');
const { fechaLaboral } = require('../../utils/fechaBogota');
const { fichasPorCedula } = require('./fichaPorCedulaService');

/**
 * @param {Array<{cedula, departamento, marcaciones, dias, ultima}>} filas  una por cédula y área de ZKBio
 * @returns {{ perdidas: Array, areasNoLeidas: Object, sinFicha: number }}
 *   perdidas: fichas activas que marcan por biométrico con marcaciones en un área que no se lee.
 */
async function auditarAreas(filas) {
    const params = await parametroRepo.obtener();
    const fichas = new Map();
    const fichaDe = async (cedula) => {
        if (!fichas.has(cedula)) {
            const ids = await fichasPorCedula(cedula);
            fichas.set(cedula, ids.length === 1 ? await empleadoRepo.findActivo(ids[0]) : null);
        }
        return fichas.get(cedula);
    };
    const perdidas = [];
    const areasNoLeidas = {};
    let sinFicha = 0;
    for (const fila of filas) {
        if (molinete.tratamientoPorArea(fila.departamento, params) !== 'descartar') continue;
        const area = String(fila.departamento ?? '').trim().toUpperCase() || '(sin área)';
        areasNoLeidas[area] = (areasNoLeidas[area] || 0) + 1;
        const cedula = asislock.normalizarCedula(fila.cedula);
        const ficha = cedula ? await fichaDe(cedula) : null;
        if (!ficha) { sinFicha++; continue; }
        if (!molinete.aceptarPorFicha(ficha)) continue; // agente de AsisLock: el molinete no cuenta para él
        perdidas.push({ ...fila, area, users_company_id: ficha.users_company_id, nombre: ficha.nombre,
            cargo: ficha.cargo, centro_costo: ficha.centro_costo, campania: ficha.campania });
    }
    perdidas.sort((a, b) => a.area.localeCompare(b.area) || String(a.nombre).localeCompare(String(b.nombre)));
    return { perdidas, areasNoLeidas, sinFicha };
}

/**
 * Alerta para Workforce (§150): empleados contratados que en ZKBio están en un área que no les corresponde
 * (VISITANTES por defecto, `molinete_departamentos_alerta`), según su última marcación de los últimos días
 * (`molinete_dias_alerta_area`, 7). Su asistencia se lee igual por la cédula; la alerta es para que el área encargada
 * los pase a su departamento. `afecta_asistencia`: se mide por biométrico (para un agente de AsisLock es informativo).
 */
async function alertasDeArea({ ahora = new Date() } = {}) {
    const params = await parametroRepo.obtener();
    const areas = molinete.departamentosAlertaDe(params.molinete_departamentos_alerta);
    const dias = Number(params.molinete_dias_alerta_area) || molinete.DIAS_ALERTA_AREA_DEFECTO;
    const desde = new Date(ahora.getTime() - dias * 24 * 3600 * 1000);
    const enAlerta = (await marcacionRepo.findConFichaEnAreas(areas, desde))
        .map((m) => ({ ...m, fecha: fechaLaboral(m.ocurrido_en) }));
    const ids = [...new Set(enAlerta.map((m) => m.users_company_id))];
    const ultimas = new Map((await marcacionRepo.ultimasPorEmpleado(ids, desde)).map((u) => [u.users_company_id, u]));
    const alertas = molinete.alertasDeArea(enAlerta, ultimas, areas);
    const fichas = new Map((await empleadoRepo.findActivosDonde({ usersCompanyIds: alertas.map((a) => a.users_company_id) }))
        .map((f) => [f.users_company_id, f]));
    const personas = alertas
        .filter((a) => fichas.has(a.users_company_id))
        .map((a) => {
            const f = fichas.get(a.users_company_id);
            return {
                ...a, cedula: f.cedula, nombre: f.nombre, cargo: f.cargo, campania: f.campania, centro_costo: f.centro_costo,
                jefe_inmediato: f.jefe_inmediato, afecta_asistencia: !usaAsislock({ cargo: f.cargo, centroCosto: f.centro_costo })
            };
        })
        .sort((a, b) => Number(b.afecta_asistencia) - Number(a.afecta_asistencia) || String(a.nombre).localeCompare(String(b.nombre)));
    return { areas, dias, personas };
}

const DIAS_ESTADO = { defecto: 7, maximo: 31 };

/**
 * Estado biométrico (§151, Workforce): cada empleado activo —de una campaña o de todas— con el departamento de ZKBio
 * de su última marcación en los últimos `dias`, cuántas marcaciones, en cuántos días, otros departamentos y si se mide
 * por biométrico o por AsisLock. 'errado' = su último departamento es un área de alerta (VISITANTES).
 */
async function estadoBiometrico({ campaniaId = null, dias = DIAS_ESTADO.defecto, ahora = new Date() } = {}) {
    const periodo = Math.min(Math.max(Number(dias) || DIAS_ESTADO.defecto, 1), DIAS_ESTADO.maximo);
    const params = await parametroRepo.obtener();
    const areas = molinete.departamentosAlertaDe(params.molinete_departamentos_alerta);
    const desde = new Date(ahora.getTime() - periodo * 24 * 3600 * 1000);
    const empleados = await empleadoRepo.findActivosDonde({ campaniaId });
    const ids = empleados.map((e) => e.users_company_id);
    const marcaciones = (await marcacionRepo.findConFichaDesde(desde, campaniaId ? ids : null))
        .map((m) => ({ ...m, fecha: fechaLaboral(m.ocurrido_en) }));
    const estados = new Map(molinete.estadoBiometrico(ids, marcaciones, areas).map((e) => [e.users_company_id, e]));
    const personas = empleados.map((e) => ({
        users_company_id: e.users_company_id, cedula: e.cedula, nombre: e.nombre, cargo: e.cargo, campania: e.campania,
        centro_costo: e.centro_costo, jefe_inmediato: e.jefe_inmediato,
        se_mide_por: usaAsislock({ cargo: e.cargo, centroCosto: e.centro_costo }) ? 'asislock' : 'biometrico',
        ...estados.get(e.users_company_id)
    }));
    return { dias: periodo, areas_alerta: areas, personas };
}

module.exports = { auditarAreas, alertasDeArea, estadoBiometrico };
