const db = require('../../config/db');
const { gestorDe } = require('./equipoRepository');
const { jornadaComoCumplimiento } = require('./horaExtraRepository');

// Reporte mensual de horas extras calculado en vivo desde `hora_extra` (asistencia.md §32). No hay
// tablas de reporte: se leen las horas aprobadas del mes con la jornada de su día, y el servicio suma
// lo cumplido (§113). El salario sale del historial salarial vigente (para que financiera calcule el
// dinero). Todo parametrizado.

const NOMBRE = "TRIM(CONCAT_WS(' ', uc.primer_nombre, uc.segundo_nombre, uc.primer_apellido, uc.segundo_apellido))";
// inhabilitado (127, recursoshumanos §80): próximo a retirarse, sigue vigente hasta su retiro.
const ESTADOS_CONTRATO_ACTIVOS = ['activo', 'periodo_prueba', 'inhabilitado'];

// Contrato activo más reciente del empleado dueño de la hora extra (de ahí salen campaña, cargo,
// centro de costo y el jefe de área). Comparar el estado por nombre, sin depender del collation.
const contratoDe = (columna) => `c.idcontrato = (SELECT MAX(c2.idcontrato) FROM contrato c2
                      JOIN estado_contrato ec2 ON ec2.idestado_contrato = c2.estado_contrato_idestado_contrato
                     WHERE c2.users_company_id = ${columna} AND ec2.nombre IN (?, ?, ?))`;
const CONTRATO_HE = contratoDe('he.users_company_id');

// Salario mensual vigente del contrato (el renglón sin fecha de fin, el más reciente).
const SALARIO_VIGENTE = `(SELECT hs.salario FROM historial_salarial hs
                          WHERE hs.contrato_idcontrato = c.idcontrato AND hs.fecha_vigencia_fin IS NULL
                          ORDER BY hs.idhistorial_salarial DESC LIMIT 1)`;

/**
 * Cada hora extra del mes en los `estados` pedidos (por defecto las aprobadas, las del reporte; la auditoría de
 * financiera las pide todas), con los datos del empleado y la jornada de ese día para medir si se cumplió
 * (asistencia.md §113): su estado, la entrada y el último registro —el último evento de la
 * jornada o la última marcación válida del molinete, lo que sea más tarde—. Mismos filtros que el
 * reporte. Los tramos aprobados se leen aparte (horaExtraRepository.findTramosPorHorasExtra).
 */
async function horasExtraDelMes({ jefeId = null, campaniaId = null, desde, hasta, estados = ['aprobada'] }, conn = db) {
    const condiciones = ['he.estado IN (?)', 'he.fecha BETWEEN ? AND ?'];
    const parametros = [...ESTADOS_CONTRATO_ACTIVOS, estados, desde, hasta];
    if (jefeId != null) {
        condiciones.push(`${gestorDe('c')} = ?`);
        parametros.push(jefeId);
    }
    if (campaniaId != null) {
        condiciones.push('c.campania_idcampania = ?');
        parametros.push(campaniaId);
    }
    const [filas] = await conn.query(
        `SELECT he.idhora_extra,
                DATE_FORMAT(he.fecha, '%Y-%m-%d') AS fecha,
                TIME_FORMAT(he.hora_inicio, '%H:%i:%s') AS hora_inicio,
                TIME_FORMAT(he.hora_fin, '%H:%i:%s') AS hora_fin,
                he.estado,
                he.minutos_estimados,
                he.minutos_aprobados,
                he.motivo,
                he.comentario_director,
                uc.id AS users_company_id,
                uc.numero_identificacion AS documento,
                ${NOMBRE} AS nombre,
                cam.idcampania,
                cam.nombre AS campania,
                cc.nombre AS centro_costo,
                car.nombre AS cargo,
                ${SALARIO_VIGENTE} AS salario,
                j.estado AS jornada_estado,
                j.hora_entrada_real AS jornada_entrada,
                (SELECT MAX(je.ocurrido_en) FROM jornada_evento je WHERE je.jornada_id = j.idjornada) AS ultimo_evento,
                (SELECT je.origen FROM jornada_evento je WHERE je.jornada_id = j.idjornada ORDER BY je.ocurrido_en DESC LIMIT 1) AS ultimo_evento_origen,
                (SELECT MAX(mm.ocurrido_en) FROM molinete_marcacion mm
                  WHERE mm.jornada_id = j.idjornada AND mm.resultado <> 'rechazado') AS ultima_marcacion
         FROM hora_extra he
         JOIN users_company uc ON uc.id = he.users_company_id
         JOIN contrato c ON ${CONTRATO_HE}
         LEFT JOIN campania cam ON cam.idcampania = c.campania_idcampania
         LEFT JOIN centro_costo cc ON cc.idcentro_costo = c.centro_costo_idcentro_costo
         LEFT JOIN cargo car ON car.idcargo = c.cargo_idcargo
         LEFT JOIN jornada j ON j.users_company_id = he.users_company_id AND j.fecha = he.fecha
         WHERE ${condiciones.join(' AND ')}
         ORDER BY cam.nombre, nombre, he.fecha, he.hora_inicio, he.idhora_extra`,
        parametros
    );
    return filas.map((f) => {
        return {
            idhora_extra: f.idhora_extra,
            estado: f.estado,
            minutos_estimados: Number(f.minutos_estimados) || 0,
            comentario_director: f.comentario_director,
            fecha: f.fecha,
            hora_inicio: f.hora_inicio,
            hora_fin: f.hora_fin,
            minutos_aprobados: Number(f.minutos_aprobados) || 0,
            motivo: f.motivo,
            users_company_id: f.users_company_id,
            documento: f.documento,
            nombre: f.nombre,
            idcampania: f.idcampania,
            campania: f.campania,
            centro_costo: f.centro_costo,
            cargo: f.cargo,
            salario: f.salario != null ? Number(f.salario) : null,
            jornada: f.jornada_estado ? jornadaComoCumplimiento({
                estado: f.jornada_estado, hora_entrada_real: f.jornada_entrada,
                ultimo_evento: f.ultimo_evento, ultima_marcacion: f.ultima_marcacion, ultimo_evento_origen: f.ultimo_evento_origen
            }) : null
        };
    });
}

/**
 * Domingos del mes con turno (no descanso), hayan venido o no (§107, §125), con el turno programado, la jornada de ese
 * día (estado, entrada real, último registro —último evento o última marcación válida del molinete— y minutos
 * trabajados) y los datos del empleado. El dominio decide si cumplió, fue parcial, no cumplió o sigue programado
 * (`semanaMalla.evaluarDomingo`) y clasifica lo pagado al 90 % o 115 % con el horario de toda la semana. Mismos
 * filtros que `horasExtraDelMes`.
 */
// Desde §130 también los festivos de lunes a sábado con turno (`es_domingo` = 0): se pagan aparte, al 90 %.
async function domingosConTurno({ jefeId = null, campaniaId = null, desde, hasta }, conn = db) {
    return turnosConJornada({ jefeId, campaniaId, desde, hasta,
        extra: ['(DAYOFWEEK(ha.fecha) = 1 OR ha.fecha IN (SELECT fc.fecha FROM festivo_colombia fc))'], extraParametros: [] }, conn);
}

/**
 * Turnos del mes que tocan la noche (§173): los que cruzan la medianoche, terminan después del inicio de la noche o
 * empiezan antes de su fin (`nocheInicio`/`nocheFin` 'HH:MM:SS', la ventana vigente). Misma forma que
 * `domingosConTurno`, más `es_festivo`. El dominio cuenta cuántos minutos de noche se trabajaron.
 */
async function turnosNocturnos({ jefeId = null, campaniaId = null, desde, hasta, nocheInicio, nocheFin }, conn = db) {
    return turnosConJornada({ jefeId, campaniaId, desde, hasta,
        extra: ['(ha.hora_salida <= ha.hora_entrada OR ha.hora_salida > ? OR ha.hora_entrada < ?)'],
        extraParametros: [nocheInicio, nocheFin] }, conn);
}

// Turnos (no descanso) de la malla con la jornada de su día y los datos del empleado; `extra` son condiciones más.
async function turnosConJornada({ jefeId, campaniaId, desde, hasta, extra, extraParametros }, conn = db) {
    const condiciones = ['ha.fecha BETWEEN ? AND ?', 'ha.es_descanso = 0', ...extra];
    const parametros = [...ESTADOS_CONTRATO_ACTIVOS, desde, hasta, ...extraParametros];
    if (jefeId != null) {
        condiciones.push(`${gestorDe('c')} = ?`);
        parametros.push(jefeId);
    }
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
                cc.nombre AS centro_costo,
                car.nombre AS cargo,
                ${SALARIO_VIGENTE} AS salario,
                DATE_FORMAT(ha.fecha, '%Y-%m-%d') AS fecha,
                DAYOFWEEK(ha.fecha) = 1 AS es_domingo,
                EXISTS (SELECT 1 FROM festivo_colombia fc2 WHERE fc2.fecha = ha.fecha) AS es_festivo,
                TIME_FORMAT(ha.hora_entrada, '%H:%i:%s') AS hora_entrada,
                TIME_FORMAT(ha.hora_salida, '%H:%i:%s') AS hora_salida,
                ha.minutos_almuerzo,
                j.estado AS jornada_estado,
                j.hora_entrada_real AS jornada_entrada,
                j.minutos_trabajados,
                (SELECT MAX(je.ocurrido_en) FROM jornada_evento je WHERE je.jornada_id = j.idjornada) AS ultimo_evento,
                (SELECT je.origen FROM jornada_evento je WHERE je.jornada_id = j.idjornada ORDER BY je.ocurrido_en DESC LIMIT 1) AS ultimo_evento_origen,
                (SELECT MAX(mm.ocurrido_en) FROM molinete_marcacion mm
                  WHERE mm.jornada_id = j.idjornada AND mm.resultado <> 'rechazado') AS ultima_marcacion
         FROM horario_asignado ha
         JOIN users_company uc ON uc.id = ha.users_company_id
         JOIN contrato c ON ${contratoDe('ha.users_company_id')}
         LEFT JOIN campania cam ON cam.idcampania = c.campania_idcampania
         LEFT JOIN centro_costo cc ON cc.idcentro_costo = c.centro_costo_idcentro_costo
         LEFT JOIN cargo car ON car.idcargo = c.cargo_idcargo
         LEFT JOIN jornada j ON j.users_company_id = ha.users_company_id AND j.fecha = ha.fecha
         WHERE ${condiciones.join(' AND ')}
         ORDER BY uc.id, ha.fecha`,
        parametros
    );
    return filas.map((f) => ({
        users_company_id: f.users_company_id,
        documento: f.documento,
        nombre: f.nombre,
        idcampania: f.idcampania,
        campania: f.campania,
        centro_costo: f.centro_costo,
        cargo: f.cargo,
        salario: f.salario != null ? Number(f.salario) : null,
        fecha: f.fecha,
        es_domingo: Boolean(f.es_domingo),
        es_festivo: Boolean(f.es_festivo),
        hora_entrada: f.hora_entrada,
        hora_salida: f.hora_salida,
        minutos_almuerzo: Number(f.minutos_almuerzo) || 0,
        jornada: f.jornada_estado ? {
            ...jornadaComoCumplimiento({
                estado: f.jornada_estado, hora_entrada_real: f.jornada_entrada,
                ultimo_evento: f.ultimo_evento, ultima_marcacion: f.ultima_marcacion, ultimo_evento_origen: f.ultimo_evento_origen
            }),
            minutos_trabajados: Number(f.minutos_trabajados) || 0
        } : null
    }));
}

module.exports = { horasExtraDelMes, domingosConTurno, turnosNocturnos };
