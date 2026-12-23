const db = require('../../config/db');

async function findAprobadasPorEmpleadoYFecha(usersCompanyId, fecha, conn = db) {
    const [filas] = await conn.query(
        "SELECT * FROM hora_extra WHERE users_company_id = ? AND fecha = ? AND estado = 'aprobada'",
        [usersCompanyId, fecha]
    );
    return filas;
}

// Las aprobadas de un día de varias personas en una consulta (tableros en vivo, §47).
async function findAprobadasPorEmpleadosYFecha(usersCompanyIds, fecha, conn = db) {
    if (usersCompanyIds.length === 0) return [];
    const [filas] = await conn.query(
        "SELECT * FROM hora_extra WHERE users_company_id IN (?) AND fecha = ? AND estado = 'aprobada'",
        [usersCompanyIds, fecha]
    );
    return filas;
}

// `solicitante`/`aprobador` (fichas, 085): el jefe que la pide y el director que la aprueba (§51).
async function insertarSolicitud({
    usersCompanyId, fecha, horaInicio, horaFin, minutosEstimados, clase, motivo, solicitadoPor, solicitanteUsersCompanyId, aprobadorUsersCompanyId
}, conn = db) {
    const [resultado] = await conn.query(
        `INSERT INTO hora_extra (users_company_id, fecha, hora_inicio, hora_fin, tipo, clase, minutos_estimados, estado, motivo,
                                 solicitante_users_company_id, aprobador_users_company_id, solicitado_por_user_id, solicitado_por_cuenta_id, creado_en)
         VALUES (?, ?, ?, ?, 'solicitada', ?, ?, 'pendiente', ?, ?, ?, ?, ?, NOW())`,
        [
            usersCompanyId, fecha, horaInicio ?? null, horaFin ?? null, clase, minutosEstimados, motivo,
            solicitanteUsersCompanyId ?? null, aprobadorUsersCompanyId ?? null, solicitadoPor?.userId ?? null, solicitadoPor?.cuentaId ?? null
        ]
    );
    return resultado.insertId;
}

// Tramos: la clasificación (1..n clases) de una hora extra. El UNIQUE (idhora_extra, clase) garantiza
// una fila por clase. `reemplazarTramos` los vuelve a escribir cuando el jefe ajusta al aprobar.
async function insertarTramos(idhoraExtra, tramos, conn = db) {
    const filas = (tramos || []).filter((t) => (Number(t.minutos) || 0) > 0);
    if (filas.length === 0) return;
    await conn.query(
        'INSERT INTO hora_extra_tramo (idhora_extra, clase, minutos) VALUES ?',
        [filas.map((t) => [idhoraExtra, t.clase, t.minutos])]
    );
}

async function reemplazarTramos(idhoraExtra, tramos, conn = db) {
    await conn.query('DELETE FROM hora_extra_tramo WHERE idhora_extra = ?', [idhoraExtra]);
    await insertarTramos(idhoraExtra, tramos, conn);
}

async function findTramos(idhoraExtra, conn = db) {
    const [filas] = await conn.query(
        'SELECT clase, minutos FROM hora_extra_tramo WHERE idhora_extra = ?',
        [idhoraExtra]
    );
    return filas;
}

/**
 * Horas extra pendientes o aprobadas desde `desde` con franja y minutos de extra dominical (HED-F): las que pueden tener
 * noche que desde §173 es extra nocturna dominical (HEN-F).
 */
async function conExtraDominicalDesde(desde, conn = db) {
    const [filas] = await conn.query(
        `SELECT he.idhora_extra, he.users_company_id, DATE_FORMAT(he.fecha, '%Y-%m-%d') AS fecha,
                TIME_FORMAT(he.hora_inicio, '%H:%i') AS hora_inicio, TIME_FORMAT(he.hora_fin, '%H:%i') AS hora_fin, he.estado
         FROM hora_extra he
         WHERE he.fecha >= ? AND he.hora_inicio IS NOT NULL AND he.hora_fin IS NOT NULL
           AND he.estado IN ('pendiente', 'aprobada')
           AND EXISTS (SELECT 1 FROM hora_extra_tramo t WHERE t.idhora_extra = he.idhora_extra AND t.clase = 'extras_dominicales_festivas')
         ORDER BY he.fecha, he.idhora_extra`,
        [desde]
    );
    return filas;
}

async function findTramosPorHorasExtra(ids, conn = db) {
    if (!ids || ids.length === 0) return [];
    const [filas] = await conn.query(
        `SELECT idhora_extra, clase, minutos FROM hora_extra_tramo
         WHERE idhora_extra IN (${ids.map(() => '?').join(',')})`,
        ids
    );
    return filas;
}

/**
 * La jornada del día de cada hora extra, para medir si se cumplió (asistencia.md §113): estado, entrada y
 * último registro —último evento de la jornada o última marcación válida del molinete, lo más tarde—.
 * Map idhora_extra → { estado, entrada, ultimo_registro }; sin jornada ese día, no está.
 */
async function jornadasDe(ids, conn = db) {
    if (!ids || ids.length === 0) return new Map();
    const [filas] = await conn.query(
        `SELECT he.idhora_extra, j.estado, j.hora_entrada_real,
                (SELECT MAX(je.ocurrido_en) FROM jornada_evento je WHERE je.jornada_id = j.idjornada) AS ultimo_evento,
                (SELECT je.origen FROM jornada_evento je WHERE je.jornada_id = j.idjornada ORDER BY je.ocurrido_en DESC LIMIT 1) AS ultimo_evento_origen,
                (SELECT MAX(mm.ocurrido_en) FROM molinete_marcacion mm
                  WHERE mm.jornada_id = j.idjornada AND mm.resultado <> 'rechazado') AS ultima_marcacion
           FROM hora_extra he
           JOIN jornada j ON j.users_company_id = he.users_company_id AND j.fecha = he.fecha
          WHERE he.idhora_extra IN (?)`,
        [ids]
    );
    return new Map(filas.map((f) => [f.idhora_extra, jornadaComoCumplimiento(f)]));
}

// Fila con estado, hora_entrada_real, ultimo_evento y ultima_marcacion → la jornada que espera cumplimientoHoraExtra.
function jornadaComoCumplimiento(f) {
    const instante = (v) => (v ? new Date(v) : null);
    const evento = instante(f.ultimo_evento);
    const marcacion = instante(f.ultima_marcacion);
    const esMarcacion = Boolean(marcacion) && (!evento || marcacion > evento);
    return {
        estado: f.estado,
        entrada: instante(f.hora_entrada_real),
        ultimo_registro: esMarcacion ? marcacion : evento,
        // De dónde salió el último registro (§171): la marcación del molinete o el origen del último evento.
        ultimo_origen: esMarcacion ? 'molinete' : (f.ultimo_evento_origen ?? null)
    };
}

async function findPorEmpleado(usersCompanyId, { estado } = {}, conn = db) {
    const condiciones = ['users_company_id = ?'];
    const parametros = [usersCompanyId];
    if (estado) {
        condiciones.push('estado = ?');
        parametros.push(estado);
    }
    const [filas] = await conn.query(
        `SELECT * FROM hora_extra WHERE ${condiciones.join(' AND ')} ORDER BY fecha DESC`,
        parametros
    );
    return filas;
}

async function findById(id, conn = db) {
    const [filas] = await conn.query('SELECT * FROM hora_extra WHERE idhora_extra = ?', [id]);
    return filas[0] ?? null;
}

// Con los nombres que muestran las bandejas: el director no tiene a la gente del jefe en su lista.
const CON_NOMBRES = `SELECT he.*, e.nombre_propio AS empleado, s.nombre_propio AS solicitante, a.nombre_propio AS aprobador
         FROM hora_extra he
         JOIN users_company e ON e.id = he.users_company_id
         LEFT JOIN users_company s ON s.id = he.solicitante_users_company_id
         LEFT JOIN users_company a ON a.id = he.aprobador_users_company_id`;

// Lo que le toca resolver a esta ficha: las que la tienen de aprobador y, del flujo anterior (sin
// aprobador), las de su propia gente (`empleadosDirectos`), que siguen siendo del jefe (§51).
async function findBandeja(aprobadorUsersCompanyId, empleadosDirectos, { estado } = {}, conn = db) {
    const condiciones = [
        empleadosDirectos.length > 0
            ? '(he.aprobador_users_company_id = ? OR (he.aprobador_users_company_id IS NULL AND he.users_company_id IN (?)))'
            : 'he.aprobador_users_company_id = ?'
    ];
    const parametros = empleadosDirectos.length > 0 ? [aprobadorUsersCompanyId, empleadosDirectos] : [aprobadorUsersCompanyId];
    if (estado) {
        condiciones.push('he.estado = ?');
        parametros.push(estado);
    }
    const [filas] = await conn.query(
        `${CON_NOMBRES} WHERE ${condiciones.join(' AND ')} ORDER BY he.estado = 'pendiente' DESC, he.fecha DESC LIMIT 500`,
        parametros
    );
    return filas;
}

// Las que pidió este jefe y las de su gente (`equipo`), las haya pedido quien sea (§113.1): una hora extra que pidió
// otro —el director, otro jefe— para alguien de su equipo también es suya de vigilar.
async function findPorSolicitante(solicitanteUsersCompanyId, { estado, equipo = [] } = {}, conn = db) {
    const condiciones = [equipo.length > 0
        ? '(he.solicitante_users_company_id = ? OR he.users_company_id IN (?))'
        : 'he.solicitante_users_company_id = ?'];
    const parametros = equipo.length > 0 ? [solicitanteUsersCompanyId, equipo] : [solicitanteUsersCompanyId];
    if (estado) {
        condiciones.push('he.estado = ?');
        parametros.push(estado);
    }
    const [filas] = await conn.query(
        `${CON_NOMBRES} WHERE ${condiciones.join(' AND ')} ORDER BY he.estado = 'pendiente' DESC, he.fecha DESC LIMIT 500`,
        parametros
    );
    return filas;
}

// Las de unas personas, con quién las pidió y quién las aprueba: la consulta del coordinador por su equipo y su
// centro de costo (§147). Pendientes primero y luego de la más reciente.
async function findPorEmpleados(usersCompanyIds, { estado } = {}, conn = db) {
    if (usersCompanyIds.length === 0) return [];
    const condiciones = ['he.users_company_id IN (?)'];
    const parametros = [usersCompanyIds];
    if (estado) {
        condiciones.push('he.estado = ?');
        parametros.push(estado);
    }
    const [filas] = await conn.query(
        `${CON_NOMBRES} WHERE ${condiciones.join(' AND ')} ORDER BY he.estado = 'pendiente' DESC, he.fecha DESC LIMIT 1000`,
        parametros
    );
    return filas;
}

async function findDetalle(id, conn = db) {
    const [filas] = await conn.query(`${CON_NOMBRES} WHERE he.idhora_extra = ?`, [id]);
    return filas[0] ?? null;
}

async function resolver(id, { estado, minutosAprobados, clase, comentario, aprobadoPor }, conn = db) {
    // `clase` solo se toca al aprobar, cuando el jefe la ajusta; si no viene, se deja la que puso
    // el agente (COALESCE con el valor actual).
    const [resultado] = await conn.query(
        `UPDATE hora_extra
         SET estado = ?, minutos_aprobados = ?, clase = COALESCE(?, clase), comentario_director = ?,
             aprobado_por_user_id = ?, aprobado_por_cuenta_id = ?, fecha_decision = NOW()
         WHERE idhora_extra = ? AND estado = 'pendiente'`,
        [estado, minutosAprobados ?? null, clase ?? null, comentario ?? null, aprobadoPor?.userId ?? null, aprobadoPor?.cuentaId ?? null, id]
    );
    return resultado.affectedRows > 0;
}

// Cancelar una pendiente que pidió esta ficha (§170). Solo pasa si sigue pendiente y es suya.
async function cancelar(id, solicitanteUsersCompanyId, conn = db) {
    const [resultado] = await conn.query(
        `UPDATE hora_extra SET estado = 'cancelada', fecha_decision = NOW()
          WHERE idhora_extra = ? AND estado = 'pendiente' AND solicitante_users_company_id = ?`,
        [id, solicitanteUsersCompanyId]
    );
    return resultado.affectedRows > 0;
}

// Pendientes o aprobadas de varias personas en un rango: el Excel de horas extra (§91) no deja pedir una segunda el
// mismo día y la plantilla las muestra en "Ya solicitada".
async function findActivasPorEmpleadosEntre(usersCompanyIds, desde, hasta, conn = db) {
    if (usersCompanyIds.length === 0) return [];
    const [filas] = await conn.query(
        `SELECT idhora_extra, users_company_id, DATE_FORMAT(fecha, '%Y-%m-%d') AS fecha, hora_inicio, hora_fin, estado,
                motivo, minutos_estimados, minutos_aprobados
           FROM hora_extra
          WHERE users_company_id IN (?) AND fecha BETWEEN ? AND ? AND estado IN ('pendiente', 'aprobada')
          ORDER BY users_company_id, fecha, idhora_extra`,
        [usersCompanyIds, desde, hasta]
    );
    return filas;
}

module.exports = {
    cancelar,
    findPorEmpleados,
    jornadasDe, jornadaComoCumplimiento,
    findActivasPorEmpleadosEntre,
    findAprobadasPorEmpleadoYFecha,
    findAprobadasPorEmpleadosYFecha,
    insertarSolicitud,
    insertarTramos,
    reemplazarTramos,
    findTramos,
    findTramosPorHorasExtra,
    conExtraDominicalDesde,
    findPorEmpleado,
    findById,
    findBandeja,
    findPorSolicitante,
    findDetalle,
    resolver
};
