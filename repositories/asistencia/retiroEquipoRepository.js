const db = require('../../config/db');
const { CAMPANIAS_FECHA_RETIRO_RM } = require('../../domain/asistencia/retirosEquipo');
const { PATRON_NO_GESTIONABLE } = require('../../utils/redMaestraBajas');

// Retiros de Claro para la Red Maestra (asistencia.md §59, migración 102): desde §122 solo campaña T&T y desde
// §122.1 sin árbol de mando (los ve y registra solo quien está en `retiro_rm_cedulas`). Se cruza por el CONTRATO
// RETIRADO (el del retiro, que debe ser el más reciente).

// Solo Claro (la Red Maestra es de Claro), por nombre del cliente: los ids difieren entre local y producción.
const CLIENTE_RM = 'CLARO';

const FROM_RETIRO = `
    FROM retiro r
    JOIN contrato c ON c.idcontrato = r.contrato_idcontrato
    JOIN users_company uc ON uc.id = c.users_company_id
    LEFT JOIN campania cam ON cam.idcampania = c.campania_idcampania
    LEFT JOIN cliente cl ON cl.idCliente = COALESCE(cam.Cliente_idCliente, c.Cliente_idCliente)`;

// El retiro es del contrato más reciente: si lo recontrataron, ese retiro ya no le toca a la Red Maestra.
// Solo campaña T&T (§122): las demás campañas de Claro no registran la fecha de retiro en la RM.
// Desde §74.6 (recursoshumanos) tampoco entra quien no se gestiona en la RM: una observación de NUNCA / FRAUDE en las
// novedades de su ficha RM, en un requerimiento o en sus filas del Excel de bajas (la misma regla de
// utils/redMaestraBajas.gestionRM). No le aparece al jefe, no cuenta como pendiente y no se le avisa.
const ES_RETIRO_VIGENTE_CLARO = `UPPER(TRIM(cl.nombre)) = ? AND UPPER(TRIM(cam.nombre)) IN (?)
    AND c.idcontrato = (SELECT MAX(c2.idcontrato) FROM contrato c2 WHERE c2.users_company_id = c.users_company_id)
    AND NOT EXISTS (SELECT 1 FROM red_maestra rmx WHERE rmx.users_company_id = uc.id AND rmx.novedades REGEXP ?)
    AND NOT EXISTS (SELECT 1 FROM red_maestra_requerimiento qx WHERE qx.users_company_id = uc.id AND qx.observacion REGEXP ?)
    AND NOT EXISTS (SELECT 1 FROM red_maestra_baja bx WHERE bx.users_company_id = uc.id
                     AND CONCAT_WS(' ', bx.novedades, bx.observacion) REGEXP ?)`;
const PARAMS_VIGENTE_CLARO = [CLIENTE_RM, CAMPANIAS_FECHA_RETIRO_RM,
    PATRON_NO_GESTIONABLE, PATRON_NO_GESTIONABLE, PATRON_NO_GESTIONABLE];

// Última conexión (§100): el último día con jornada que tuvo una entrada real (AsisLock, molinete o portal), para
// saber cuál fue su último día laborado. Una jornada sin entrada (p. ej. una ausencia del cierre) no cuenta.
const ULTIMA_CONEXION = `(SELECT MAX(j.fecha) FROM jornada j
      WHERE j.users_company_id = uc.id
        AND EXISTS (SELECT 1 FROM jornada_evento je WHERE je.jornada_id = j.idjornada AND je.tipo = 'entrada'))`;

// Desde §122.1 la fecha la registra solo quien está en `retiro_rm_cedulas` (Kevin Buitrago) y ve TODOS los retiros
// de T&T de Claro, no solo los de su árbol: el listado ya no filtra por línea de mando.
// `desde` (primer día del mes en curso, §74): solo los retiros con fecha desde ese día. Los de meses anteriores ya no
// los registra ningún jefe: se cruzan con el Excel de bajas en la Red Maestra del admin.
async function listar({ soloPendientes = false, desde = null } = {}, conn = db) {
    const [filas] = await conn.query(
        `SELECT uc.id AS empleado_id, uc.nombre_propio AS empleado_nombre, uc.numero_identificacion AS empleado_identificacion,
                car.nombre AS cargo, cam.nombre AS campania, cc.nombre AS centro_costo, ji.nombre_propio AS jefe_inmediato,
                c.fecha_ingreso, r.fecha_retiro, tr.nombre AS tipo_retiro,
                oer.valor AS estado_rm, rm.fecha_retiro_rm, rm.retiro_rm_registrado_en,
                rmf.nombre_propio AS retiro_rm_por_ficha, rmu.full_name AS retiro_rm_por_usuario,
                ${ULTIMA_CONEXION} AS ultima_conexion
         ${FROM_RETIRO}
         LEFT JOIN cargo car ON car.idcargo = c.cargo_idcargo
         LEFT JOIN centro_costo cc ON cc.idcentro_costo = c.centro_costo_idcentro_costo
         LEFT JOIN users_company ji ON ji.id = c.jefe_inmediato_id
         LEFT JOIN tipo_retiro tr ON tr.idtipo_retiro = r.tipo_retiro_idtipo_retiro
         LEFT JOIN red_maestra rm ON rm.users_company_id = uc.id
         LEFT JOIN red_maestra_opcion oer ON oer.id = rm.estado_rm_id
         LEFT JOIN users_company rmf ON rmf.id = rm.retiro_rm_por_users_company_id
         LEFT JOIN users rmu ON rmu.id = rm.retiro_rm_por_user_id
         WHERE ${ES_RETIRO_VIGENTE_CLARO}
           ${soloPendientes ? 'AND rm.fecha_retiro_rm IS NULL' : ''}
           AND (? IS NULL OR r.fecha_retiro >= ?)
         ORDER BY rm.fecha_retiro_rm IS NOT NULL, r.fecha_retiro DESC, uc.nombre_propio`,
        [...PARAMS_VIGENTE_CLARO, desde, desde]
    );
    return filas;
}

async function contarPendientes({ desde = null } = {}, conn = db) {
    const [[fila]] = await conn.query(
        `SELECT COUNT(*) AS total
         ${FROM_RETIRO}
         LEFT JOIN red_maestra rm ON rm.users_company_id = uc.id
         WHERE ${ES_RETIRO_VIGENTE_CLARO} AND rm.fecha_retiro_rm IS NULL
           AND (? IS NULL OR r.fecha_retiro >= ?)`,
        [...PARAMS_VIGENTE_CLARO, desde, desde]
    );
    return Number(fila.total);
}

// El retiro de T&T de Claro de este empleado (para validar la escritura), o null.
async function retiroDe(empleadoId, { desde = null } = {}, conn = db) {
    const [filas] = await conn.query(
        `SELECT uc.id AS empleado_id, c.fecha_ingreso, r.fecha_retiro
         ${FROM_RETIRO}
         WHERE ${ES_RETIRO_VIGENTE_CLARO} AND uc.id = ?
           AND (? IS NULL OR r.fecha_retiro >= ?)
         LIMIT 1`,
        [...PARAMS_VIGENTE_CLARO, empleadoId, desde, desde]
    );
    return filas[0] || null;
}

// Fichas de las cédulas autorizadas (retiro_rm_cedulas), para avisarles en la campana.
async function fichasPorCedulas(cedulas, conn = db) {
    if (!cedulas.length) return [];
    const [filas] = await conn.query('SELECT id FROM users_company WHERE numero_identificacion IN (?)', [cedulas]);
    return filas.map((f) => f.id);
}

// Fecha del retiro en la Red Maestra (NULL la borra). Quién la registró: la ficha del jefe o el usuario.
async function guardarFechaRetiroRm({ empleadoId, fecha, porUsersCompanyId = null, porUserId = null }, conn = db) {
    await conn.query(
        `INSERT INTO red_maestra (users_company_id, fecha_retiro_rm, retiro_rm_por_users_company_id, retiro_rm_por_user_id, retiro_rm_registrado_en)
         VALUES (?, ?, ?, ?, IF(? IS NULL, NULL, NOW()))
         ON DUPLICATE KEY UPDATE
            fecha_retiro_rm = VALUES(fecha_retiro_rm),
            retiro_rm_por_users_company_id = VALUES(retiro_rm_por_users_company_id),
            retiro_rm_por_user_id = VALUES(retiro_rm_por_user_id),
            retiro_rm_registrado_en = VALUES(retiro_rm_registrado_en)`,
        [empleadoId, fecha, fecha ? porUsersCompanyId : null, fecha ? porUserId : null, fecha]
    );
}

// Datos del contrato recién retirado para avisar a sus jefes, o null si no es un retiro de Claro.
async function contratoRetiradoParaAviso(empleadoId, conn = db) {
    const [filas] = await conn.query(
        `SELECT uc.id AS empleado_id, uc.nombre_propio AS nombre, r.fecha_retiro,
                c.jefe_inmediato_id, c.jefe_area_id, c.gestor_asistencia_id
         ${FROM_RETIRO}
         WHERE uc.id = ? AND ${ES_RETIRO_VIGENTE_CLARO}
         LIMIT 1`,
        [empleadoId, ...PARAMS_VIGENTE_CLARO]
    );
    return filas[0] || null;
}

module.exports = { listar, contarPendientes, retiroDe, fichasPorCedulas, guardarFechaRetiroRm, contratoRetiradoParaAviso };
