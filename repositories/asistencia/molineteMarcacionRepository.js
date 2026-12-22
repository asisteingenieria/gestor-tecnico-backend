const db = require('../../config/db');

// Copia en el Gestor de las marcaciones del molinete (migración 091, asistencia.md §54).

/** create_time (UTC) de la última marcación copiada: desde ahí sigue la siguiente lectura. */
async function ultimoRegistradoEnOrigen(conn = db) {
    const [filas] = await conn.query('SELECT MAX(registrado_en_origen) AS ultimo FROM molinete_marcacion');
    return filas[0]?.ultimo ?? null;
}

/** ¿Ya se procesó esta marcación? Bloquea la fila para que dos pasadas no la procesen a la vez. */
async function existeParaActualizar(uniqueKey, conn = db) {
    const [filas] = await conn.query(
        'SELECT idmolinete_marcacion FROM molinete_marcacion WHERE unique_key = ? FOR UPDATE',
        [uniqueKey]
    );
    return filas.length > 0;
}

async function guardar(m, conn = db) {
    await conn.query(
        `INSERT INTO molinete_marcacion
            (unique_key, pin, cedula, departamento, lector, sentido, ocurrido_en, registrado_en_origen,
             users_company_id, jornada_id, resultado, accion, motivo)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
            m.uniqueKey, m.pin, m.cedula, m.departamento, m.lector, m.sentido, m.ocurridoEn, m.registradoEnOrigen,
            m.usersCompanyId, m.jornadaId, m.resultado, m.accion, m.motivo
        ]
    );
}

/**
 * Guarda en una consulta las marcaciones que no entran a la asistencia (agentes en un área que se lee por
 * persona, asistencia.md §112), como `ignorado` y sin ficha, solo para que la marca de agua avance y no se
 * vuelvan a leer en cada pasada. Las que ya estaban se saltan (unique_key). Devuelve cuántas eran nuevas.
 */
async function guardarIgnoradas(marcaciones, conn = db) {
    if (marcaciones.length === 0) return 0;
    const [r] = await conn.query(
        `INSERT IGNORE INTO molinete_marcacion
            (unique_key, pin, cedula, departamento, lector, sentido, ocurrido_en, registrado_en_origen, users_company_id, resultado, motivo)
         VALUES ?`,
        [marcaciones.map((m) => [m.uniqueKey, m.pin, m.cedula, m.departamento, m.lector, m.sentido, m.ocurridoEn,
            m.registradoEnOrigen, m.usersCompanyId ?? null, 'ignorado', m.motivo])]
    );
    return r.affectedRows;
}

/**
 * Marcaciones de uno o varios empleados en un día de Bogotá, [desde, hasta) en UTC.
 * Incluye las rechazadas para la auditoría; quien las use decide si las filtra.
 */
async function findDelDia(usersCompanyIds, desde, hasta, conn = db) {
    if (usersCompanyIds.length === 0) return [];
    // La trazabilidad y el cierre del día de TODOS pasan por aquí: si el backend se despliega antes
    // que la migración 091, sin la tabla se responde vacío en vez de romperlos.
    const [filas] = await conn.query(
        `SELECT users_company_id, ocurrido_en, sentido, lector, resultado, accion, motivo
           FROM molinete_marcacion
          WHERE users_company_id IN (?)
            AND ocurrido_en >= ? AND ocurrido_en < ?
          ORDER BY ocurrido_en, idmolinete_marcacion`,
        [usersCompanyIds, desde, hasta]
    ).catch((error) => {
        if (error.code === 'ER_NO_SUCH_TABLE') return [[]];
        throw error;
    });
    return filas;
}

/**
 * Marcaciones registradas (las que entraron a la jornada o son cruces) de un empleado en un día, [desde, hasta) en
 * UTC, bloqueadas para el ajuste de la primera marcación (§99). Requiere una transacción.
 */
async function findRegistradasDelDiaParaActualizar(usersCompanyId, desde, hasta, conn) {
    const [filas] = await conn.query(
        `SELECT idmolinete_marcacion, unique_key, cedula, ocurrido_en, lector, accion, jornada_id
           FROM molinete_marcacion
          WHERE users_company_id = ? AND resultado = ?
            AND ocurrido_en >= ? AND ocurrido_en < ?
          ORDER BY ocurrido_en, idmolinete_marcacion
          FOR UPDATE`,
        [usersCompanyId, 'registrado', desde, hasta]
    );
    return filas;
}

/** Las marcaciones registradas del día, sin bloqueo (para saber con qué cédula buscar en ZKBio). */
async function findRegistradasDelDia(usersCompanyId, desde, hasta, conn = db) {
    const [filas] = await conn.query(
        `SELECT idmolinete_marcacion, unique_key, cedula, ocurrido_en
           FROM molinete_marcacion
          WHERE users_company_id = ? AND resultado = ?
            AND ocurrido_en >= ? AND ocurrido_en < ?
          ORDER BY ocurrido_en, idmolinete_marcacion`,
        [usersCompanyId, 'registrado', desde, hasta]
    );
    return filas;
}

/** id de la fila que ya tiene esa unique_key, o null. */
async function findIdPorUniqueKey(uniqueKey, conn = db) {
    const [filas] = await conn.query('SELECT idmolinete_marcacion FROM molinete_marcacion WHERE unique_key = ?', [uniqueKey]);
    return filas[0]?.idmolinete_marcacion ?? null;
}

/** Copia de la marcación (resultado y motivo), o null si no se ha copiado. */
async function findCopiaPorUniqueKey(uniqueKey, conn = db) {
    const [filas] = await conn.query('SELECT resultado, motivo FROM molinete_marcacion WHERE unique_key = ?', [uniqueKey]);
    return filas[0] ?? null;
}

// Recuperación retroactiva (§134): la copia que se guardó como agente (ignorada, no_staff) se quita para procesarla
// de nuevo. Las registradas o ignoradas por otro motivo no se tocan.
async function borrarIgnoradaNoStaff(uniqueKey, conn = db) {
    const [r] = await conn.query(
        "DELETE FROM molinete_marcacion WHERE unique_key = ? AND resultado = 'ignorado' AND motivo = 'no_staff'",
        [uniqueKey]
    );
    return r.affectedRows;
}

/** La fila toma la hora, el create_time y la unique_key corregidos en ZKBio (§99). */
async function actualizarDesdeOrigen(idmolineteMarcacion, { uniqueKey, ocurridoEn, registradoEnOrigen, lector }, conn) {
    await conn.query(
        `UPDATE molinete_marcacion
            SET unique_key = ?, ocurrido_en = ?, registrado_en_origen = ?, lector = COALESCE(?, lector)
          WHERE idmolinete_marcacion = ?`,
        [uniqueKey, ocurridoEn, registradoEnOrigen, lector, idmolineteMarcacion]
    );
}

/**
 * Primera marcación válida del molinete (no rechazada; también las de los agentes, que se guardan ignoradas con su
 * ficha, §137) de cada empleado en un día de Bogotá, [desde, hasta) en UTC. { users_company_id → Date }.
 */
async function primerasDelDia(usersCompanyIds, desde, hasta, conn = db) {
    if (usersCompanyIds.length === 0) return {};
    const [filas] = await conn.query(
        `SELECT users_company_id, MIN(ocurrido_en) AS primera
           FROM molinete_marcacion
          WHERE users_company_id IN (?) AND resultado <> ?
            AND ocurrido_en >= ? AND ocurrido_en < ?
          GROUP BY users_company_id`,
        [usersCompanyIds, 'rechazado', desde, hasta]
    ).catch((error) => {
        if (error.code === 'ER_NO_SUCH_TABLE') return [[]];
        throw error;
    });
    return Object.fromEntries(filas.map((f) => [f.users_company_id, f.primera]));
}

/**
 * Primera y última marcación válida del molinete (no rechazada; también las informativas de los agentes, §137) por
 * empleado y día de Bogotá en [desde, hasta) UTC, con cuántas hubo (§138). El día resta las 5 h de Colombia.
 */
async function resumenPorDia(usersCompanyIds, desde, hasta, conn = db) {
    if (usersCompanyIds.length === 0) return [];
    const [filas] = await conn.query(
        `SELECT users_company_id,
                DATE_FORMAT(DATE_SUB(ocurrido_en, INTERVAL 5 HOUR), '%Y-%m-%d') AS fecha,
                MIN(ocurrido_en) AS primera, MAX(ocurrido_en) AS ultima, COUNT(*) AS marcaciones
           FROM molinete_marcacion
          WHERE users_company_id IN (?) AND resultado <> ?
            AND ocurrido_en >= ? AND ocurrido_en < ?
          GROUP BY users_company_id, fecha`,
        [usersCompanyIds, 'rechazado', desde, hasta]
    ).catch((error) => {
        if (error.code === 'ER_NO_SUCH_TABLE') return [[]];
        throw error;
    });
    return filas;
}

/**
 * Marcaciones guardadas como agente (`ignorado / no_staff`) de quienes hoy tienen un cargo de backoffice (§139) o de
 * coordinador (§156) con contrato activo: pasaron a medirse por el biométrico y sus días pasados se rehacen con
 * recuperarMarcacionesMolinete --backoffice-guardadas / --coordinadores-guardadas. En orden cronológico.
 */
async function findIgnoradasDeSoloBiometrico(conn = db) {
    const [filas] = await conn.query(
        `SELECT mm.unique_key, mm.pin, mm.cedula, mm.departamento, mm.lector, mm.ocurrido_en, mm.registrado_en_origen
           FROM molinete_marcacion mm
          WHERE mm.resultado = ? AND mm.motivo = ?
            AND mm.users_company_id IN (
                SELECT c.users_company_id
                  FROM contrato c
                  JOIN estado_contrato ec ON ec.idestado_contrato = c.estado_contrato_idestado_contrato
                  JOIN cargo car ON car.idcargo = c.cargo_idcargo
                 WHERE ec.nombre IN (?, ?, ?)
                   AND (UPPER(car.nombre) LIKE ? OR UPPER(car.nombre) LIKE ?) AND UPPER(car.nombre) NOT LIKE ?)
          ORDER BY mm.ocurrido_en, mm.idmolinete_marcacion`,
        ['ignorado', 'no_staff', 'activo', 'periodo_prueba', 'inhabilitado', '%BACKOFFICE%', '%COORDINADOR%', '%JEFE%']
    );
    return filas;
}

/**
 * Marcaciones con ficha en las áreas indicadas desde un instante (alerta de área, §150). Registradas o ignoradas: un
 * agente de AsisLock también queda con su ficha (§137).
 */
async function findConFichaEnAreas(departamentos, desde, conn = db) {
    if (departamentos.length === 0) return [];
    const [filas] = await conn.query(
        `SELECT users_company_id, departamento, ocurrido_en
           FROM molinete_marcacion
          WHERE users_company_id IS NOT NULL
            AND ocurrido_en >= ?
            AND resultado <> 'rechazado'
            AND UPPER(TRIM(departamento)) IN (?)`,
        [desde, departamentos]
    );
    return filas;
}

/** Marcaciones con ficha desde un instante, de todas las áreas (estado biométrico, §151; pin para duplicados, §153). */
async function findConFichaDesde(desde, usersCompanyIds = null, conn = db) {
    if (usersCompanyIds && usersCompanyIds.length === 0) return [];
    const [filas] = await conn.query(
        `SELECT users_company_id, pin, departamento, ocurrido_en
           FROM molinete_marcacion
          WHERE users_company_id IS NOT NULL
            AND ocurrido_en >= ?
            AND resultado <> 'rechazado'${usersCompanyIds ? ' AND users_company_id IN (?)' : ''}`,
        usersCompanyIds ? [desde, usersCompanyIds] : [desde]
    );
    return filas;
}

/** Última marcación desde un instante de cada ficha (cualquier área), §150. */
async function ultimasPorEmpleado(usersCompanyIds, desde, conn = db) {
    if (usersCompanyIds.length === 0) return [];
    const [filas] = await conn.query(
        `SELECT mm.users_company_id, mm.departamento, mm.ocurrido_en
           FROM molinete_marcacion mm
           JOIN (SELECT users_company_id, MAX(ocurrido_en) AS ultima
                   FROM molinete_marcacion
                  WHERE users_company_id IN (?) AND ocurrido_en >= ? AND resultado <> 'rechazado'
                  GROUP BY users_company_id) u
             ON u.users_company_id = mm.users_company_id AND u.ultima = mm.ocurrido_en
          WHERE mm.resultado <> 'rechazado'`,
        [usersCompanyIds, desde]
    );
    return filas;
}

module.exports = {
    findConFichaEnAreas, findConFichaDesde, ultimasPorEmpleado,
    primerasDelDia, resumenPorDia, findIgnoradasDeSoloBiometrico,
    guardarIgnoradas,
    ultimoRegistradoEnOrigen, existeParaActualizar, guardar, findDelDia,
    findRegistradasDelDia, findRegistradasDelDiaParaActualizar, findIdPorUniqueKey, actualizarDesdeOrigen,
    findCopiaPorUniqueKey, borrarIgnoradaNoStaff
};
