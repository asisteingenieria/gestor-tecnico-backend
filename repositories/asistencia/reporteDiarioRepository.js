const db = require('../../config/db');

/**
 * Datos del reporte de asistencia día a día por empleado (formato de la plantilla de Workforce, asistencia.md §141).
 * Las personas las decide quien llama (equipo del jefe o campaña de financiera/Workforce); aquí solo se leen por id.
 */

const NOMBRE = "TRIM(CONCAT_WS(' ', uc.primer_apellido, uc.segundo_apellido, uc.primer_nombre, uc.segundo_nombre))";
const NOMBRE_JEFE = "TRIM(CONCAT_WS(' ', ji.primer_apellido, ji.segundo_apellido, ji.primer_nombre, ji.segundo_nombre))";

/** Ficha laboral de cada persona con su contrato más reciente: cargo, campaña, centro, jefe directo, ciudad, modalidad. */
async function fichas(usersCompanyIds, conn = db) {
    if (usersCompanyIds.length === 0) return [];
    const [filas] = await conn.query(
        `SELECT uc.id AS users_company_id, uc.numero_identificacion AS cedula, ${NOMBRE} AS nombre,
                car.nombre AS cargo, cam.nombre AS campania, cc.nombre AS centro_costo,
                ${NOMBRE_JEFE} AS jefe_directo, ciu.nombre AS ciudad, mo.nombre AS modalidad
           FROM users_company uc
           JOIN contrato c ON c.idcontrato = (SELECT MAX(c2.idcontrato) FROM contrato c2 WHERE c2.users_company_id = uc.id)
           LEFT JOIN cargo car ON car.idcargo = c.cargo_idcargo
           LEFT JOIN campania cam ON cam.idcampania = c.campania_idcampania
           LEFT JOIN centro_costo cc ON cc.idcentro_costo = c.centro_costo_idcentro_costo
           LEFT JOIN users_company ji ON ji.id = c.jefe_inmediato_id
           LEFT JOIN ciudad ciu ON ciu.idciudad = c.ciudad_idciudad
           LEFT JOIN modalidad mo ON mo.idmodalidad = c.modalidad_idmodalidad
          WHERE uc.id IN (?)`,
        [usersCompanyIds]
    );
    return filas;
}

/** Jornadas del rango con su entrada y salida reales, de dónde salieron y los minutos de almuerzo y trabajados. */
async function jornadas(usersCompanyIds, desde, hasta, conn = db) {
    if (usersCompanyIds.length === 0) return [];
    const [filas] = await conn.query(
        `SELECT j.users_company_id, DATE_FORMAT(j.fecha, '%Y-%m-%d') AS fecha, j.estado,
                j.hora_entrada_real, j.hora_salida_real, j.minutos_tarde, j.segundos_tarde,
                j.minutos_trabajados, j.minutos_pausa_almuerzo, j.minutos_extra,
                (SELECT je.origen FROM jornada_evento je
                  WHERE je.jornada_id = j.idjornada AND je.tipo = 'entrada'
                  ORDER BY je.ocurrido_en ASC LIMIT 1) AS origen_entrada,
                (SELECT je.origen FROM jornada_evento je
                  WHERE je.jornada_id = j.idjornada AND je.tipo = 'salida'
                  ORDER BY je.ocurrido_en DESC LIMIT 1) AS origen_salida
           FROM jornada j
          WHERE j.users_company_id IN (?) AND j.fecha BETWEEN ? AND ?`,
        [usersCompanyIds, desde, hasta]
    );
    return filas;
}

module.exports = { fichas, jornadas };
