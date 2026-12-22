const db = require('../../config/db');

// Vista de horas extra (asistencia.md §170). Lo que la vista necesita además del reporte: los ids de campaña,
// centro de costo y cargo para los filtros, la línea de mando (coordinador, jefe de área y director) y la traza
// de cada solicitud (quién la pidió y cuándo, quién la aprueba y cuándo se decidió).

const NOMBRE = "TRIM(CONCAT_WS(' ', uc.primer_nombre, uc.segundo_nombre, uc.primer_apellido, uc.segundo_apellido))";
const ESTADOS_CONTRATO = ['activo', 'periodo_prueba', 'inhabilitado'];

/**
 * Ficha laboral de cada persona (contrato vigente más reciente; si no tiene, el último): campaña, centro de costo y
 * cargo con sus ids, y su coordinador (jefe inmediato), jefe de área y director con su nombre.
 */
async function fichas(ids, conn = db) {
    if (!ids || ids.length === 0) return [];
    const [filas] = await conn.query(
        `SELECT uc.id AS users_company_id, ${NOMBRE} AS nombre, uc.numero_identificacion AS documento,
                c.campania_idcampania AS idcampania, cam.nombre AS campania,
                c.centro_costo_idcentro_costo AS idcentro_costo, cc.nombre AS centro_costo,
                c.cargo_idcargo AS idcargo, car.nombre AS cargo,
                c.jefe_inmediato_id, ji.nombre_propio AS jefe_inmediato,
                c.jefe_area_id, ja.nombre_propio AS jefe_area,
                c.director_area_id, da.nombre_propio AS director_area
           FROM users_company uc
           JOIN contrato c ON c.idcontrato = COALESCE(
                (SELECT MAX(c2.idcontrato) FROM contrato c2
                   JOIN estado_contrato ec2 ON ec2.idestado_contrato = c2.estado_contrato_idestado_contrato
                  WHERE c2.users_company_id = uc.id AND ec2.nombre IN (?)),
                (SELECT MAX(c3.idcontrato) FROM contrato c3 WHERE c3.users_company_id = uc.id))
           LEFT JOIN campania cam ON cam.idcampania = c.campania_idcampania
           LEFT JOIN centro_costo cc ON cc.idcentro_costo = c.centro_costo_idcentro_costo
           LEFT JOIN cargo car ON car.idcargo = c.cargo_idcargo
           LEFT JOIN users_company ji ON ji.id = c.jefe_inmediato_id
           LEFT JOIN users_company ja ON ja.id = c.jefe_area_id
           LEFT JOIN users_company da ON da.id = c.director_area_id
          WHERE uc.id IN (?)`,
        [ESTADOS_CONTRATO, ids]
    );
    return filas;
}

/** Traza de unas horas extra: quién las pidió y cuándo, quién las aprueba y cuándo se decidió, con su comentario. */
async function trazaDe(ids, conn = db) {
    if (!ids || ids.length === 0) return [];
    const [filas] = await conn.query(
        `SELECT he.idhora_extra, he.estado, he.creado_en, he.fecha_decision, he.comentario_director,
                he.solicitante_users_company_id, s.nombre_propio AS solicitante,
                he.aprobador_users_company_id, a.nombre_propio AS aprobador
           FROM hora_extra he
           LEFT JOIN users_company s ON s.id = he.solicitante_users_company_id
           LEFT JOIN users_company a ON a.id = he.aprobador_users_company_id
          WHERE he.idhora_extra IN (?)`,
        [ids]
    );
    return filas;
}

module.exports = { fichas, trazaDe };
