const db = require('../../config/db');

// Agregados mensuales de asistencia por empleado, con su campaña (asistencia.md §35, vista de
// financiera). Una sola consulta agregada (no un recorrido por empleado) para toda la organización
// o una campaña. Los días pasados ya los cierra el cron diario, así que aquí no se normaliza.

const NOMBRE = "TRIM(CONCAT_WS(' ', uc.primer_nombre, uc.segundo_nombre, uc.primer_apellido, uc.segundo_apellido))";
// inhabilitado (127, recursoshumanos §80): próximo a retirarse, sigue vigente hasta su retiro.
const ESTADOS_CONTRATO_ACTIVOS = ['activo', 'periodo_prueba', 'inhabilitado'];
// 00:00 de Bogotá del día de la jornada en UTC (Colombia es UTC-5 todo el año): ventana del día para buscar la
// primera marcación del molinete por el índice (users_company_id, ocurrido_en), §137.
const INICIO_DIA = "TIMESTAMP(j.fecha, '05:00:00')";
const TRABAJADO = "j.estado IN ('en_curso', 'en_pausa', 'finalizada')";

// Contrato activo más reciente del dueño de la jornada (de ahí campaña y cargo). Estado por nombre,
// sin depender del collation.
const CONTRATO_ACTIVO = `c.idcontrato = (SELECT MAX(c2.idcontrato) FROM contrato c2
                          JOIN estado_contrato ec2 ON ec2.idestado_contrato = c2.estado_contrato_idestado_contrato
                         WHERE c2.users_company_id = j.users_company_id AND ec2.nombre IN (?, ?, ?))`;

/** Una fila por empleado con los totales del mes y su campaña. `campaniaId` opcional (null = todas). */
async function agregadosPorEmpleado({ campaniaId = null, desde, hasta }, conn = db) {
    const condiciones = ['j.fecha BETWEEN ? AND ?'];
    const parametros = [...ESTADOS_CONTRATO_ACTIVOS, desde, hasta];
    if (campaniaId != null) {
        condiciones.push('c.campania_idcampania = ?');
        parametros.push(campaniaId);
    }

    const [filas] = await conn.query(
        `SELECT uc.id AS users_company_id,
                uc.numero_identificacion AS documento,
                ${NOMBRE} AS nombre,
                cam.idcampania,
                cam.nombre AS campania,
                car.nombre AS cargo,
                SUM(${TRABAJADO}) AS dias_trabajados,
                SUM(${TRABAJADO} AND j.minutos_tarde = 0) AS dias_puntuales,
                SUM(${TRABAJADO} AND j.minutos_tarde > 0) AS dias_tarde,
                SUM(j.estado = 'ausente') AS ausencias,
                SUM(j.minutos_trabajados) AS minutos_trabajados,
                SUM(j.minutos_tarde) AS minutos_tarde,
                SUM(j.segundos_tarde) AS segundos_tarde,
                SUM(j.minutos_extra) AS minutos_extra,
                SUM(j.minutos_pausa_bano) AS minutos_bano,
                SUM(j.minutos_break) AS minutos_break,
                SUM(j.minutos_pausa_almuerzo) AS minutos_almuerzo,
                SUM(j.minutos_capacitacion) AS minutos_capacitacion,
                SUM(j.minutos_salida_anticipada) AS minutos_salida_anticipada
         FROM jornada j
         JOIN users_company uc ON uc.id = j.users_company_id
         JOIN contrato c ON ${CONTRATO_ACTIVO}
         LEFT JOIN campania cam ON cam.idcampania = c.campania_idcampania
         LEFT JOIN cargo car ON car.idcargo = c.cargo_idcargo
         WHERE ${condiciones.join(' AND ')}
         GROUP BY uc.id, uc.numero_identificacion, nombre, cam.idcampania, cam.nombre, car.nombre
         ORDER BY cam.nombre, nombre`,
        parametros
    );

    const CAMPOS = ['dias_trabajados', 'dias_puntuales', 'dias_tarde', 'ausencias', 'minutos_trabajados',
        'minutos_tarde', 'segundos_tarde', 'minutos_extra', 'minutos_bano', 'minutos_break', 'minutos_almuerzo',
        'minutos_capacitacion', 'minutos_salida_anticipada'];
    return filas.map((f) => {
        const fila = {
            users_company_id: f.users_company_id,
            documento: f.documento,
            nombre: f.nombre,
            idcampania: f.idcampania,
            campania: f.campania,
            cargo: f.cargo
        };
        for (const c of CAMPOS) fila[c] = Number(f[c]) || 0;
        fila.porcentaje_puntualidad = fila.dias_trabajados > 0
            ? Math.round((fila.dias_puntuales / fila.dias_trabajados) * 100)
            : null;
        return fila;
    });
}

/** Jornadas día a día de una campaña (para la grilla del calendario cuando se abre una campaña). */
async function jornadasDiaPorCampania({ campaniaId, desde, hasta }, conn = db) {
    const [filas] = await conn.query(
        `SELECT j.users_company_id,
                DATE_FORMAT(j.fecha, '%Y-%m-%d') AS fecha,
                j.estado, j.minutos_tarde, j.segundos_tarde, j.minutos_trabajados, j.minutos_extra, j.hora_entrada_real,
                (SELECT MIN(mm.ocurrido_en) FROM molinete_marcacion mm
                  WHERE mm.users_company_id = j.users_company_id AND mm.resultado <> 'rechazado'
                    AND mm.ocurrido_en >= ${INICIO_DIA} AND mm.ocurrido_en < ${INICIO_DIA} + INTERVAL 1 DAY) AS primer_molinete
         FROM jornada j
         JOIN contrato c ON ${CONTRATO_ACTIVO}
         WHERE j.fecha BETWEEN ? AND ? AND c.campania_idcampania = ?
         ORDER BY j.users_company_id, j.fecha`,
        [...ESTADOS_CONTRATO_ACTIVOS, desde, hasta, campaniaId]
    );
    return filas.map((f) => ({
        users_company_id: f.users_company_id,
        fecha: f.fecha,
        estado: f.estado,
        minutos_tarde: Number(f.minutos_tarde) || 0,
        segundos_tarde: Number(f.segundos_tarde) || 0,
        minutos_trabajados: Number(f.minutos_trabajados) || 0,
        minutos_extra: Number(f.minutos_extra) || 0,
        hora_entrada_real: f.hora_entrada_real,
        primer_molinete: f.primer_molinete
    }));
}

/**
 * Novedades de RRHH que se cruzan con [desde, hasta] de los empleados con contrato activo, con la campaña y el
 * cargo de ese contrato (los mismos con que agrupa agregadosPorEmpleado). Para corregir ausencias y contar los
 * días con novedad en el histórico de financiera (§71.1). Solo tipo y fechas: nada de diagnóstico.
 */
async function novedadesDeActivos({ desde, hasta }, conn = db) {
    const [filas] = await conn.query(
        `SELECT uc.id AS users_company_id,
                uc.numero_identificacion AS documento,
                ${NOMBRE} AS nombre,
                cam.idcampania,
                cam.nombre AS campania,
                car.nombre AS cargo,
                nr.idnovedad_rrhh, tn.nombre AS tipo,
                nr.fecha_inicial, COALESCE(nr.fecha_final, nr.fecha_inicial) AS fecha_final
         FROM novedad_rrhh nr
         JOIN contrato cn ON cn.idcontrato = nr.contrato_idcontrato
         JOIN tipo_novedad tn ON tn.idtipo_novedad = nr.tipo_novedad_idtipo_novedad
         JOIN users_company uc ON uc.id = cn.users_company_id
         JOIN contrato c ON c.idcontrato = (SELECT MAX(c2.idcontrato) FROM contrato c2
                          JOIN estado_contrato ec2 ON ec2.idestado_contrato = c2.estado_contrato_idestado_contrato
                         WHERE c2.users_company_id = uc.id AND ec2.nombre IN (?, ?, ?))
         LEFT JOIN campania cam ON cam.idcampania = c.campania_idcampania
         LEFT JOIN cargo car ON car.idcargo = c.cargo_idcargo
         WHERE nr.fecha_inicial <= ? AND COALESCE(nr.fecha_final, nr.fecha_inicial) >= ?
         ORDER BY nr.fecha_inicial`,
        [...ESTADOS_CONTRATO_ACTIVOS, hasta, desde]
    );
    return filas;
}

/** Estado de cada jornada de unas personas en el rango (para saber qué días con novedad trabajaron). */
async function estadosDia({ usersCompanyIds, desde, hasta }, conn = db) {
    if (!usersCompanyIds || usersCompanyIds.length === 0) return [];
    const [filas] = await conn.query(
        `SELECT j.users_company_id, DATE_FORMAT(j.fecha, '%Y-%m-%d') AS fecha, j.estado
         FROM jornada j
         WHERE j.users_company_id IN (?) AND j.fecha BETWEEN ? AND ?`,
        [usersCompanyIds, desde, hasta]
    );
    return filas;
}

/**
 * Cada jornada del rango de los empleados con contrato activo, con su campaña, centro de costo, cargo y el horario
 * que tenían asignado. Para el Excel del histórico de asistencia (financiera y Workforce, recursoshumanos §66).
 * `campaniaId` opcional (null = todas).
 */
async function jornadasDelRango({ campaniaId = null, desde, hasta }, conn = db) {
    const condiciones = ['j.fecha BETWEEN ? AND ?'];
    const parametros = [...ESTADOS_CONTRATO_ACTIVOS, desde, hasta];
    if (campaniaId != null) {
        condiciones.push('c.campania_idcampania = ?');
        parametros.push(campaniaId);
    }
    const [filas] = await conn.query(
        `SELECT DATE_FORMAT(j.fecha, '%Y-%m-%d') AS fecha,
                uc.numero_identificacion AS documento,
                ${NOMBRE} AS nombre,
                cam.nombre AS campania,
                cc.nombre AS centro_costo,
                car.nombre AS cargo,
                j.estado, j.hora_entrada_real, j.hora_salida_real,
                ha.hora_entrada, ha.hora_salida, ha.es_descanso,
                j.minutos_tarde, j.segundos_tarde, j.minutos_trabajados, j.minutos_extra,
                j.minutos_pausa_bano, j.minutos_break, j.minutos_pausa_almuerzo, j.minutos_capacitacion,
                j.minutos_salida_anticipada, j.cerrada_automaticamente,
                (SELECT MIN(mm.ocurrido_en) FROM molinete_marcacion mm
                  WHERE mm.users_company_id = j.users_company_id AND mm.resultado <> 'rechazado'
                    AND mm.ocurrido_en >= ${INICIO_DIA} AND mm.ocurrido_en < ${INICIO_DIA} + INTERVAL 1 DAY) AS primer_molinete
         FROM jornada j
         JOIN users_company uc ON uc.id = j.users_company_id
         JOIN contrato c ON ${CONTRATO_ACTIVO}
         LEFT JOIN campania cam ON cam.idcampania = c.campania_idcampania
         LEFT JOIN centro_costo cc ON cc.idcentro_costo = c.centro_costo_idcentro_costo
         LEFT JOIN cargo car ON car.idcargo = c.cargo_idcargo
         LEFT JOIN horario_asignado ha ON ha.idhorario_asignado = j.horario_asignado_id
         WHERE ${condiciones.join(' AND ')}
         ORDER BY cam.nombre, nombre, j.fecha`,
        parametros
    );
    return filas;
}

/**
 * Entrada y salida de cada jornada del rango de los empleados con contrato activo, con el origen del evento de
 * entrada (el más temprano) y del de salida (el último): molinete, cierre automático, ajuste…, y la última
 * marcación válida del molinete con cuántas hubo (sirve también con la jornada sin cerrar). Para el Excel del
 * personal que se mide solo por biométrico (Workforce, asistencia.md §136); el filtro de quién es biométrico lo
 * hace el servicio con la regla de dominio. `campaniaId` opcional (null = todas).
 */
async function entradasSalidasDelRango({ campaniaId = null, desde, hasta }, conn = db) {
    const condiciones = ['j.fecha BETWEEN ? AND ?'];
    const parametros = [...ESTADOS_CONTRATO_ACTIVOS, desde, hasta];
    if (campaniaId != null) {
        condiciones.push('c.campania_idcampania = ?');
        parametros.push(campaniaId);
    }
    const [filas] = await conn.query(
        `SELECT j.users_company_id, DATE_FORMAT(j.fecha, '%Y-%m-%d') AS fecha,
                uc.numero_identificacion AS documento,
                ${NOMBRE} AS nombre,
                cam.nombre AS campania,
                cc.nombre AS centro_costo,
                car.nombre AS cargo,
                j.estado, j.hora_entrada_real, j.hora_salida_real, j.segundos_tarde,
                ha.hora_entrada, ha.hora_salida, ha.es_descanso,
                (SELECT je.origen FROM jornada_evento je
                  WHERE je.jornada_id = j.idjornada AND je.tipo = 'entrada'
                  ORDER BY je.ocurrido_en ASC LIMIT 1) AS origen_entrada,
                (SELECT je.origen FROM jornada_evento je
                  WHERE je.jornada_id = j.idjornada AND je.tipo = 'salida'
                  ORDER BY je.ocurrido_en DESC LIMIT 1) AS origen_salida,
                (SELECT MAX(mm.ocurrido_en) FROM molinete_marcacion mm
                  WHERE mm.jornada_id = j.idjornada AND mm.resultado <> 'rechazado') AS ultima_marcacion,
                (SELECT COUNT(*) FROM molinete_marcacion mm
                  WHERE mm.jornada_id = j.idjornada AND mm.resultado <> 'rechazado') AS marcaciones
         FROM jornada j
         JOIN users_company uc ON uc.id = j.users_company_id
         JOIN contrato c ON ${CONTRATO_ACTIVO}
         LEFT JOIN campania cam ON cam.idcampania = c.campania_idcampania
         LEFT JOIN centro_costo cc ON cc.idcentro_costo = c.centro_costo_idcentro_costo
         LEFT JOIN cargo car ON car.idcargo = c.cargo_idcargo
         LEFT JOIN horario_asignado ha ON ha.idhorario_asignado = j.horario_asignado_id
         WHERE ${condiciones.join(' AND ')}
         ORDER BY cam.nombre, nombre, j.fecha`,
        parametros
    );
    return filas;
}

module.exports = { agregadosPorEmpleado, jornadasDiaPorCampania, novedadesDeActivos, estadosDia, jornadasDelRango, entradasSalidasDelRango };
