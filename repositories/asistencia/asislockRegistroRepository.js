const db = require('../../config/db');

// Bitácora de avisos de AsisLock (migración 062). La pareja (llave, evento) es única: es la
// llave de idempotencia de la integración. `llave` es el id de AsisLock o, si no vino,
// cédula + fecha + hora del evento (migración 064).

// Requiere una conexión activa: bloquea la fila para que dos reenvíos simultáneos del mismo
// registro no lo procesen dos veces.
async function findParaActualizar(llave, evento, conn) {
    const [filas] = await conn.query(
        'SELECT * FROM asislock_registro WHERE llave = ? AND evento = ? FOR UPDATE',
        [llave, evento]
    );
    return filas[0] ?? null;
}

// Inserta o, si el aviso ya existía (solo se reprocesan los rechazados), lo sobrescribe.
async function guardar(r, conn = db) {
    await conn.query(
        `INSERT INTO asislock_registro
            (llave, asislock_id, evento, usuario, fecha_reportada, hora_reportada, ocurrido_en,
             users_company_id, jornada_id, resultado, accion, motivo,
             estado_conexion, ip_local, ip_publica, aplicativo, conectado_biometrico)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE
            usuario = VALUES(usuario), fecha_reportada = VALUES(fecha_reportada),
            hora_reportada = VALUES(hora_reportada), ocurrido_en = VALUES(ocurrido_en),
            users_company_id = VALUES(users_company_id), jornada_id = VALUES(jornada_id),
            resultado = VALUES(resultado), accion = VALUES(accion), motivo = VALUES(motivo),
            estado_conexion = VALUES(estado_conexion), ip_local = VALUES(ip_local),
            ip_publica = VALUES(ip_publica), aplicativo = VALUES(aplicativo),
            conectado_biometrico = VALUES(conectado_biometrico)`,
        [
            r.llave, r.asislockId, r.evento, r.usuario, r.fechaReportada, r.horaReportada, r.ocurridoEn,
            r.usersCompanyId, r.jornadaId, r.resultado, r.accion, r.motivo,
            r.estadoConexion, r.ipLocal, r.ipPublica, r.aplicativo, r.conectadoBiometrico
        ]
    );
}

// Avisos de AsisLock de un día laboral para una o varias fichas: los asociados a la jornada de
// ese día (incluye un logout pasada la medianoche) y los que no tienen jornada pero se
// reportaron con esa fecha (p. ej. un logout ignorado por `sin_entrada`).
async function findDelDia(usersCompanyIds, fecha, conn = db) {
    if (usersCompanyIds.length === 0) return [];
    const [filas] = await conn.query(
        `SELECT ar.users_company_id, ar.evento, ar.ocurrido_en, ar.resultado, ar.accion, ar.motivo,
                ar.estado_conexion, ar.ip_local, ar.ip_publica, ar.aplicativo, ar.conectado_biometrico
         FROM asislock_registro ar
         LEFT JOIN jornada j ON j.idjornada = ar.jornada_id
         WHERE ar.users_company_id IN (?)
           AND (j.fecha = ? OR (ar.jornada_id IS NULL AND ar.fecha_reportada = ?))
         ORDER BY ar.ocurrido_en, ar.idasislock_registro`,
        [usersCompanyIds, fecha, fecha]
    );
    return filas;
}

// Avisos rechazados de unas cédulas con un motivo (asistencia.md §69: recuperar los logins de un
// PPT que no se encontraba). En orden cronológico, el login antes que el logout del mismo instante.
async function findRechazados({ usuarios, motivo, desde = null, hasta = null }, conn = db) {
    if (usuarios.length === 0) return [];
    const condiciones = ['resultado = ?', 'motivo = ?', 'usuario IN (?)'];
    const parametros = ['rechazado', motivo, usuarios];
    if (desde) { condiciones.push('ocurrido_en >= ?'); parametros.push(desde); }
    if (hasta) { condiciones.push('ocurrido_en < ?'); parametros.push(hasta); }
    const [filas] = await conn.query(
        `SELECT * FROM asislock_registro
          WHERE ${condiciones.join(' AND ')}
          ORDER BY ocurrido_en, FIELD(evento, 'login', 'logout'), idasislock_registro`,
        parametros
    );
    return filas;
}

/**
 * Resumen de AsisLock por empleado y día de Bogotá en [desde, hasta) UTC, sin los rechazados (§138, Excel de conexiones
 * de los agentes): primer login, último registro con su evento, cuántos logins y el conectado_biometrico del primer login.
 * El día sale de restar las 5 h de Colombia (UTC-5 todo el año) a la hora del evento.
 */
async function resumenPorDia(usersCompanyIds, desde, hasta, conn = db) {
    if (usersCompanyIds.length === 0) return [];
    const [filas] = await conn.query(
        `SELECT users_company_id,
                DATE_FORMAT(DATE_SUB(ocurrido_en, INTERVAL 5 HOUR), '%Y-%m-%d') AS fecha,
                MIN(CASE WHEN evento = 'login' THEN ocurrido_en END) AS primer_login,
                MAX(ocurrido_en) AS ultimo_registro,
                SUBSTRING_INDEX(GROUP_CONCAT(evento ORDER BY ocurrido_en DESC, idasislock_registro DESC), ',', 1) AS ultimo_evento,
                SUM(evento = 'login') AS logins,
                SUBSTRING_INDEX(GROUP_CONCAT(CASE WHEN evento = 'login' THEN conectado_biometrico END ORDER BY ocurrido_en), ',', 1) AS conectado_biometrico
           FROM asislock_registro
          WHERE users_company_id IN (?) AND resultado <> ?
            AND ocurrido_en >= ? AND ocurrido_en < ?
          GROUP BY users_company_id, fecha`,
        [usersCompanyIds, 'rechazado', desde, hasta]
    );
    return filas;
}

module.exports = { resumenPorDia, findParaActualizar, guardar, findDelDia, findRechazados };
