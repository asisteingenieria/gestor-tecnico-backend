/**
 * Cobertura de la malla (asistencia.md §110): después de cargar una malla, quién del equipo directo del jefe quedó con
 * días sin horario en los días que cubre la malla (de hoy en adelante). Puro: sin E/S.
 *
 * Un día no cuenta como faltante si la persona tiene horario (turno, descanso o libre), si está en una novedad de RRHH
 * (vacaciones, incapacidad, licencia…) o si es anterior a su fecha de ingreso.
 */

const clave = (f) => (f instanceof Date ? f.toISOString().slice(0, 10) : String(f).slice(0, 10));

/**
 * @param {Object} p
 * @param {Array}  p.equipo        { users_company_id, nombre_propio, numero_identificacion, cargo, centro_costo, fecha_ingreso }
 * @param {Array}  p.fechas        'YYYY-MM-DD' que cubre la malla, de hoy en adelante, en orden
 * @param {Array}  p.horarios      horario_asignado del equipo en esas fechas: { users_company_id, fecha }
 * @param {Array}  p.novedadesRrhh { users_company_id, tipo, fecha_inicial, fecha_final }
 * @returns {{ desde, hasta, total_personas, personas: Array<{ users_company_id, nombre, cedula, cargo, centro_costo, fechas }> }}
 */
function coberturaMalla({ equipo = [], fechas = [], horarios = [], novedadesRrhh = [] }) {
    if (fechas.length === 0) return { desde: null, hasta: null, total_personas: equipo.length, personas: [] };
    const con = new Set(horarios.map((h) => `${Number(h.users_company_id)}|${clave(h.fecha)}`));
    const novedades = new Map();
    for (const n of novedadesRrhh) {
        const id = Number(n.users_company_id);
        if (!novedades.has(id)) novedades.set(id, []);
        novedades.get(id).push([clave(n.fecha_inicial), clave(n.fecha_final ?? n.fecha_inicial)]);
    }
    const personas = [];
    for (const e of equipo) {
        const id = Number(e.users_company_id);
        const ingreso = e.fecha_ingreso ? clave(e.fecha_ingreso) : null;
        const enNovedad = (f) => (novedades.get(id) || []).some(([desde, hasta]) => f >= desde && f <= hasta);
        const faltan = fechas.filter((f) => !(ingreso && f < ingreso) && !con.has(`${id}|${f}`) && !enNovedad(f));
        if (faltan.length > 0) {
            personas.push({
                users_company_id: id, nombre: e.nombre_propio, cedula: e.numero_identificacion ?? null,
                cargo: e.cargo ?? null, centro_costo: e.centro_costo ?? null, fechas: faltan
            });
        }
    }
    personas.sort((a, b) => b.fechas.length - a.fechas.length || String(a.nombre ?? '').localeCompare(String(b.nombre ?? '')));
    return { desde: fechas[0], hasta: fechas[fechas.length - 1], total_personas: equipo.length, personas };
}

module.exports = { coberturaMalla };
