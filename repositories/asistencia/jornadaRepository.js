const db = require('../../config/db');

// Requiere una conexión activa: solo tiene sentido dentro de una transacción.
async function findHoyParaActualizar(usersCompanyId, fecha, conn) {
    const [filas] = await conn.query(
        'SELECT * FROM jornada WHERE users_company_id = ? AND fecha = ? FOR UPDATE',
        [usersCompanyId, fecha]
    );
    return filas[0] ?? null;
}

// Requiere una conexión activa: solo tiene sentido dentro de una transacción.
async function findByIdParaActualizar(idjornada, conn) {
    const [filas] = await conn.query('SELECT * FROM jornada WHERE idjornada = ? FOR UPDATE', [idjornada]);
    return filas[0] ?? null;
}

async function findPorFecha(usersCompanyId, fecha, conn = db) {
    const [filas] = await conn.query(
        'SELECT * FROM jornada WHERE users_company_id = ? AND fecha = ?',
        [usersCompanyId, fecha]
    );
    return filas[0] ?? null;
}

// Las jornadas de un día de varias personas en una consulta (tableros en vivo, §47).
async function findPorFechaVarios(usersCompanyIds, fecha, conn = db) {
    if (usersCompanyIds.length === 0) return [];
    const [filas] = await conn.query(
        'SELECT * FROM jornada WHERE users_company_id IN (?) AND fecha = ?',
        [usersCompanyIds, fecha]
    );
    return filas;
}

async function findRango(usersCompanyId, desde, hasta, conn = db) {
    const [filas] = await conn.query(
        'SELECT * FROM jornada WHERE users_company_id = ? AND fecha BETWEEN ? AND ? ORDER BY fecha',
        [usersCompanyId, desde, hasta]
    );
    return filas;
}

async function crear({ usersCompanyId, fecha, horarioAsignadoId }, conn) {
    const [resultado] = await conn.query(
        "INSERT INTO jornada (users_company_id, fecha, horario_asignado_id, estado) VALUES (?, ?, ?, 'pendiente')",
        [usersCompanyId, fecha, horarioAsignadoId]
    );
    return resultado.insertId;
}

async function actualizarTotales(idjornada, totales, conn) {
    await conn.query(
        `UPDATE jornada SET
            estado = ?,
            hora_entrada_real = ?,
            hora_salida_real = ?,
            minutos_tarde = ?,
            segundos_tarde = ?,
            minutos_trabajados = ?,
            minutos_pausa_bano = ?,
            minutos_pausa_almuerzo = ?,
            minutos_break = ?,
            minutos_capacitacion = ?,
            minutos_desconexion = ?,
            minutos_extra = ?,
            minutos_salida_anticipada = ?,
            desviacion_almuerzo_min = ?
         WHERE idjornada = ?`,
        [
            totales.estado,
            totales.horaEntradaReal,
            totales.horaSalidaReal,
            totales.minutosTarde,
            totales.segundosTarde ?? 0,
            totales.minutosTrabajados,
            totales.minutosPausaBano,
            totales.minutosPausaAlmuerzo,
            totales.minutosBreak ?? 0,
            totales.minutosCapacitacion ?? 0,
            totales.minutosDesconexion ?? 0,
            totales.minutosExtra,
            totales.minutosSalidaAnticipada,
            totales.desviacionAlmuerzoMin,
            idjornada
        ]
    );
}

// Quiénes tienen la jornada de un día todavía abierta (en curso o en pausa), estén activos o no: el cierre nocturno
// también cierra la de quien se retiró después de marcar entrada (§131).
async function findAbiertasDelDia(fecha, conn = db) {
    const [filas] = await conn.query(
        "SELECT users_company_id FROM jornada WHERE fecha = ? AND estado IN ('en_curso', 'en_pausa')",
        [fecha]
    );
    return filas.map((f) => f.users_company_id);
}

async function marcarCerradaAutomaticamente(idjornada, conn = db) {
    await conn.query('UPDATE jornada SET cerrada_automaticamente = 1 WHERE idjornada = ?', [idjornada]);
}

// Enlaza la jornada con el horario del día (carga retroactiva de la malla, §76: la jornada se creó sin horario).
async function vincularHorario(idjornada, horarioAsignadoId, conn = db) {
    await conn.query('UPDATE jornada SET horario_asignado_id = ? WHERE idjornada = ?', [horarioAsignadoId, idjornada]);
}

// Quita la jornada 'ausente' que dejó el cierre cuando el horario de ese día cambió después (novedad de asistencia
// aprobada tarde, §103): un libre no es ausencia y un turno nuevo se vuelve a cerrar contra él. Solo una ausencia
// sin eventos —nunca una jornada con marcaciones—. Devuelve si la quitó.
async function eliminarAusenciaSinEventos(idjornada, conn = db) {
    const [resultado] = await conn.query(
        `DELETE FROM jornada
          WHERE idjornada = ? AND estado = 'ausente'
            AND NOT EXISTS (SELECT 1 FROM jornada_evento je WHERE je.jornada_id = ?)`,
        [idjornada, idjornada]
    );
    return resultado.affectedRows > 0;
}

module.exports = {
    eliminarAusenciaSinEventos,
    vincularHorario,
    findHoyParaActualizar,
    findByIdParaActualizar,
    findPorFecha,
    findPorFechaVarios,
    findRango,
    crear,
    actualizarTotales,
    findAbiertasDelDia,
    marcarCerradaAutomaticamente
};
