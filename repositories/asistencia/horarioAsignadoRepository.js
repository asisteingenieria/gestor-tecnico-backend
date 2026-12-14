const db = require('../../config/db');

// Cada horario trae el nombre de su plantilla (`plantilla`), para que el agente, el jefe y
// financiera vean qué turno tiene y no solo las horas (§46). NULL si se asignó sin plantilla.
const CON_PLANTILLA = `SELECT ha.*, hp.nombre AS plantilla
                       FROM horario_asignado ha
                       LEFT JOIN horario_plantilla hp ON hp.idhorario_plantilla = ha.horario_plantilla_id`;

async function findByEmpleadoYFecha(usersCompanyId, fecha, conn = db) {
    const [filas] = await conn.query(
        `${CON_PLANTILLA} WHERE ha.users_company_id = ? AND ha.fecha = ?`,
        [usersCompanyId, fecha]
    );
    return filas[0] ?? null;
}

async function findRango(usersCompanyId, desde, hasta, conn = db) {
    const [filas] = await conn.query(
        `${CON_PLANTILLA} WHERE ha.users_company_id = ? AND ha.fecha BETWEEN ? AND ? ORDER BY ha.fecha`,
        [usersCompanyId, desde, hasta]
    );
    return filas;
}

// Los horarios de varias personas en un rango, en una sola consulta (detalle mensual de financiera).
async function findRangoPorEmpleados(empleadoIds, desde, hasta, conn = db) {
    if (empleadoIds.length === 0) return [];
    const [filas] = await conn.query(
        `${CON_PLANTILLA} WHERE ha.users_company_id IN (?) AND ha.fecha BETWEEN ? AND ? ORDER BY ha.users_company_id, ha.fecha`,
        [empleadoIds, desde, hasta]
    );
    return filas;
}

async function findById(id, conn = db) {
    const [filas] = await conn.query('SELECT * FROM horario_asignado WHERE idhorario_asignado = ?', [id]);
    return filas[0] ?? null;
}

// `es_libre` (109, §86): día libre aprobado de una novedad de asistencia. Siempre va con `es_descanso`; toda
// asignación que no lo traiga lo deja en 0, así que reasignar el día quita el libre.
// Igual que `insertar` pero varias filas por sentencia (asignación masiva: un equipo grande
// por un mes son miles de filas). Mismas columnas y mismo upsert por (users_company_id, fecha).
const LOTE_INSERCION = 500;
async function insertarVarios(filas, conn = db) {
    for (let i = 0; i < filas.length; i += LOTE_INSERCION) {
        const lote = filas.slice(i, i + LOTE_INSERCION);
        // `VALUES ?` no admite NOW(3) por fila: se usa la hora del servidor de BD, leída una vez por lote (§67).
        const [[{ ahora }]] = await conn.query('SELECT NOW(3) AS ahora');
        await conn.query(
            `INSERT INTO horario_asignado
                (users_company_id, fecha, horario_plantilla_id, hora_entrada, hora_salida, minutos_almuerzo, hora_almuerzo_inicio, tolerancia_entrada_min, es_descanso, es_libre, modalidad, creado_por_user_id, creado_por_cuenta_id, notas, asignado_en)
             VALUES ?
             ON DUPLICATE KEY UPDATE
                horario_plantilla_id = VALUES(horario_plantilla_id),
                hora_entrada = VALUES(hora_entrada),
                hora_salida = VALUES(hora_salida),
                minutos_almuerzo = VALUES(minutos_almuerzo),
                hora_almuerzo_inicio = VALUES(hora_almuerzo_inicio),
                tolerancia_entrada_min = VALUES(tolerancia_entrada_min),
                es_descanso = VALUES(es_descanso),
                es_libre = VALUES(es_libre),
                modalidad = COALESCE(VALUES(modalidad), modalidad),
                creado_por_user_id = VALUES(creado_por_user_id),
                creado_por_cuenta_id = VALUES(creado_por_cuenta_id),
                notas = VALUES(notas),
                asignado_en = NOW(3),
                modificado_por_user_id = NULL,
                modificado_por_cuenta_id = NULL,
                modificado_en = NULL`,
            [lote.map((f) => [
                f.usersCompanyId, f.fecha, f.horarioPlantillaId ?? null, f.horaEntrada, f.horaSalida,
                f.minutosAlmuerzo ?? 60, f.horaAlmuerzoInicio ?? null, f.toleranciaEntradaMin ?? 0,
                f.esDescanso ? 1 : 0, f.esLibre ? 1 : 0, f.modalidad ?? null, f.creadoPor?.userId ?? null, f.creadoPor?.cuentaId ?? null, f.notas ?? null,
                ahora
            ])]
        );
    }
}

// Upsert por (users_company_id, fecha): una reasignación sobre un día ya asignado lo reemplaza.
// La modalidad (§58) es la excepción: si la reasignación no la trae, se conserva la del día.
async function insertar({ usersCompanyId, fecha, horarioPlantillaId, horaEntrada, horaSalida, minutosAlmuerzo, horaAlmuerzoInicio, toleranciaEntradaMin, esDescanso, esLibre, modalidad, creadoPor, notas }, conn = db) {
    const [resultado] = await conn.query(
        `INSERT INTO horario_asignado
            (users_company_id, fecha, horario_plantilla_id, hora_entrada, hora_salida, minutos_almuerzo, hora_almuerzo_inicio, tolerancia_entrada_min, es_descanso, es_libre, modalidad, creado_por_user_id, creado_por_cuenta_id, notas, asignado_en)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(3))
         ON DUPLICATE KEY UPDATE
            horario_plantilla_id = VALUES(horario_plantilla_id),
            hora_entrada = VALUES(hora_entrada),
            hora_salida = VALUES(hora_salida),
            minutos_almuerzo = VALUES(minutos_almuerzo),
            hora_almuerzo_inicio = VALUES(hora_almuerzo_inicio),
            tolerancia_entrada_min = VALUES(tolerancia_entrada_min),
            es_descanso = VALUES(es_descanso),
            es_libre = VALUES(es_libre),
            modalidad = COALESCE(VALUES(modalidad), modalidad),
            creado_por_user_id = VALUES(creado_por_user_id),
            creado_por_cuenta_id = VALUES(creado_por_cuenta_id),
            notas = VALUES(notas),
            asignado_en = NOW(3),
            modificado_por_user_id = NULL,
            modificado_por_cuenta_id = NULL,
            modificado_en = NULL`,
        [
            usersCompanyId, fecha, horarioPlantillaId ?? null, horaEntrada, horaSalida,
            minutosAlmuerzo ?? 60, horaAlmuerzoInicio ?? null, toleranciaEntradaMin ?? 0,
            esDescanso ? 1 : 0, esLibre ? 1 : 0, modalidad ?? null, creadoPor?.userId ?? null, creadoPor?.cuentaId ?? null, notas ?? null
        ]
    );
    return resultado.insertId || null;
}

/**
 * Edita un horario ya asignado. Con `autor` ({ userId, cuentaId }, de autorDe) deja la traza de la edición manual
 * (§67, migración 115): quién y cuándo (NOW(3) del servidor).
 */
async function actualizar(id, campos, conn = db, autor = null) {
    const asignables = {
        hora_entrada: campos.horaEntrada,
        hora_salida: campos.horaSalida,
        minutos_almuerzo: campos.minutosAlmuerzo,
        hora_almuerzo_inicio: campos.horaAlmuerzoInicio,
        tolerancia_entrada_min: campos.toleranciaEntradaMin,
        es_descanso: campos.esDescanso === undefined ? undefined : (campos.esDescanso ? 1 : 0),
        // Editar el día a mano lo vuelve un día normal de la malla (§86).
        es_libre: campos.esDescanso === undefined ? undefined : 0,
        // null = vuelve a la modalidad del contrato (§58).
        modalidad: campos.modalidad,
        notas: campos.notas
    };
    const entradas = Object.entries(asignables).filter(([, valor]) => valor !== undefined);
    if (entradas.length === 0) return false;

    if (autor) {
        entradas.push(['modificado_por_user_id', autor.userId ?? null], ['modificado_por_cuenta_id', autor.cuentaId ?? null]);
    }
    const set = entradas.map(([columna]) => `${columna} = ?`).join(', ') + (autor ? ', modificado_en = NOW(3)' : '');
    const valores = entradas.map(([, valor]) => valor);
    const [resultado] = await conn.query(
        `UPDATE horario_asignado SET ${set} WHERE idhorario_asignado = ?`,
        [...valores, id]
    );
    return resultado.affectedRows > 0;
}

async function eliminar(id, conn = db) {
    const [resultado] = await conn.query('DELETE FROM horario_asignado WHERE idhorario_asignado = ?', [id]);
    return resultado.affectedRows > 0;
}

// Nombre de quien asignó o editó: la cuenta de `users` (full_name) o la ficha de la cuenta por cédula.
const NOMBRE_AUTOR = (u, ce, uc) => `COALESCE(NULLIF(TRIM(${u}.full_name), ''), ${u}.username,
    NULLIF(TRIM(CONCAT_WS(' ', ${uc}.primer_nombre, ${uc}.primer_apellido)), ''), ${ce}.usuario)`;

/**
 * Horarios de varias personas en un rango con su traza (§67): quién lo asignó y cuándo (`asignado_en`, NULL en los
 * anteriores a la migración 115) y la última edición manual. Para la vista de horarios de Workforce.
 */
async function findConTrazaPorEmpleados(empleadoIds, desde, hasta, conn = db) {
    if (empleadoIds.length === 0) return [];
    const [filas] = await conn.query(
        `SELECT ha.*, hp.nombre AS plantilla,
                ${NOMBRE_AUTOR('ua', 'ca', 'uca')} AS asignado_por,
                ${NOMBRE_AUTOR('um', 'cm', 'ucm')} AS modificado_por
         FROM horario_asignado ha
         LEFT JOIN horario_plantilla hp ON hp.idhorario_plantilla = ha.horario_plantilla_id
         LEFT JOIN users ua ON ua.id = ha.creado_por_user_id
         LEFT JOIN cuenta_empleado ca ON ca.idcuenta_empleado = ha.creado_por_cuenta_id
         LEFT JOIN users_company uca ON uca.id = ca.users_company_id
         LEFT JOIN users um ON um.id = ha.modificado_por_user_id
         LEFT JOIN cuenta_empleado cm ON cm.idcuenta_empleado = ha.modificado_por_cuenta_id
         LEFT JOIN users_company ucm ON ucm.id = cm.users_company_id
         WHERE ha.users_company_id IN (?) AND ha.fecha BETWEEN ? AND ?
         ORDER BY ha.users_company_id, ha.fecha`,
        [empleadoIds, desde, hasta]
    );
    return filas;
}

/** Días con horario (turno, descanso o libre) de cada empleado en el rango, para ver quién no tiene (§70). */
async function contarDiasPorEmpleados(empleadoIds, desde, hasta, conn = db) {
    if (empleadoIds.length === 0) return [];
    const [filas] = await conn.query(
        `SELECT users_company_id, COUNT(DISTINCT fecha) AS dias
         FROM horario_asignado
         WHERE users_company_id IN (?) AND fecha BETWEEN ? AND ?
         GROUP BY users_company_id`,
        [empleadoIds, desde, hasta]
    );
    return filas;
}

/** Días (sin repetir) con horario de cada empleado en el rango: para listar las fechas sin horario (§132). */
async function fechasPorEmpleados(empleadoIds, desde, hasta, conn = db) {
    if (empleadoIds.length === 0) return [];
    const [filas] = await conn.query(
        `SELECT DISTINCT users_company_id, DATE_FORMAT(fecha, '%Y-%m-%d') AS fecha
         FROM horario_asignado
         WHERE users_company_id IN (?) AND fecha BETWEEN ? AND ?`,
        [empleadoIds, desde, hasta]
    );
    return filas;
}

module.exports = { findByEmpleadoYFecha, findRango, findRangoPorEmpleados, findConTrazaPorEmpleados, contarDiasPorEmpleados, fechasPorEmpleados, findById, insertar, insertarVarios, actualizar, eliminar };
