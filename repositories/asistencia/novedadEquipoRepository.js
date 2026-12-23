const db = require('../../config/db');
const { DEL_ARBOL_SQL } = require('./equipoRepository');

// inhabilitado (127, recursoshumanos §80): próximo a retirarse, sigue vigente hasta su retiro.
const ESTADOS_CONTRATO_ACTIVOS = ['activo', 'periodo_prueba', 'inhabilitado'];

// Historial de novedades del equipo (asistencia.md §56). Quién cuelga de quién lo resuelve
// equipoRepository.idsDelArbol: las tres líneas de mando (jefe inmediato, jefe de área, gestor), §57.

// Novedades cuyo contrato tenía como jefe (inmediato, de área o gestor) a alguien del árbol. Se cruza
// por el contrato de la novedad, así que salen también las de quienes ya se retiraron. Sin diagnóstico
// ni documentos: el SELECT nombra solo lo que el jefe puede ver.
// `idsExtra` (§174): personas que se suman aunque no cuelguen del árbol (centros extra del coordinador).
async function listarDelArbol({ idsArbol, idsExtra = [], raizUsersCompanyId, desde, hasta, empleadoId, tipoNovedadId }, conn = db) {
    if (idsArbol.length === 0 && idsExtra.length === 0) return [];
    const condiciones = [
        idsExtra.length ? `(${DEL_ARBOL_SQL('c')} OR c.users_company_id IN (?))` : DEL_ARBOL_SQL('c'),
        'c.users_company_id <> ?'
    ];
    const params = [idsArbol, idsArbol, idsArbol, ...(idsExtra.length ? [idsExtra] : []), raizUsersCompanyId];
    // Se cruzan con el rango: una incapacidad que empezó antes y sigue dentro del periodo también sale.
    if (desde) {
        condiciones.push('COALESCE(nr.fecha_final, nr.fecha_inicial) >= ?');
        params.push(desde);
    }
    if (hasta) {
        condiciones.push('nr.fecha_inicial <= ?');
        params.push(hasta);
    }
    if (empleadoId) {
        condiciones.push('c.users_company_id = ?');
        params.push(empleadoId);
    }
    if (tipoNovedadId) {
        condiciones.push('nr.tipo_novedad_idtipo_novedad = ?');
        params.push(tipoNovedadId);
    }

    const [filas] = await conn.query(
        `SELECT nr.idnovedad_rrhh, nr.fecha_inicial, nr.fecha_final, nr.fecha_retorno, nr.total_dias, nr.created_at,
                nr.origen_incapacidad, nr.accidente_transito, nr.observaciones,
                tn.idtipo_novedad AS tipo_novedad_id, tn.nombre AS tipo_novedad,
                uc.id AS empleado_id, uc.nombre_propio AS empleado_nombre,
                uc.numero_identificacion AS empleado_identificacion,
                car.nombre AS cargo, cam.nombre AS campania, cc.nombre AS centro_costo,
                ji.nombre_propio AS jefe_inmediato,
                (ec.nombre IN (?, ?, ?)) AS contrato_vigente,
                (SELECT COUNT(*) FROM tipo_novedad_soporte tns WHERE tns.tipo_novedad_id = nr.tipo_novedad_idtipo_novedad) AS soportes_requeridos,
                (SELECT COUNT(*) FROM novedad_rrhh_soporte nrs
                   JOIN tipo_novedad_soporte tns ON tns.tipo_soporte_novedad_id = nrs.tipo_soporte_novedad_id
                                                AND tns.tipo_novedad_id = nr.tipo_novedad_idtipo_novedad
                  WHERE nrs.novedad_rrhh_id = nr.idnovedad_rrhh) AS soportes_cargados,
                (SELECT COUNT(*) FROM empleado_archivo ea WHERE ea.novedad_rrhh_id = nr.idnovedad_rrhh) AS documentos_expediente
           FROM novedad_rrhh nr
           JOIN contrato c ON c.idcontrato = nr.contrato_idcontrato
           JOIN estado_contrato ec ON ec.idestado_contrato = c.estado_contrato_idestado_contrato
           JOIN users_company uc ON uc.id = c.users_company_id
           JOIN tipo_novedad tn ON tn.idtipo_novedad = nr.tipo_novedad_idtipo_novedad
           LEFT JOIN cargo car ON car.idcargo = c.cargo_idcargo
           LEFT JOIN campania cam ON cam.idcampania = c.campania_idcampania
           LEFT JOIN centro_costo cc ON cc.idcentro_costo = c.centro_costo_idcentro_costo
           LEFT JOIN users_company ji ON ji.id = c.jefe_inmediato_id
          WHERE ${condiciones.join(' AND ')}
          ORDER BY nr.created_at DESC, nr.idnovedad_rrhh DESC`,
        [...ESTADOS_CONTRATO_ACTIVOS, ...params]
    );
    return filas;
}

// Novedades de RRHH de unas personas que se cruzan con [desde, hasta], para marcar los días con novedad en
// Hoy y en el histórico (§71). Una sola consulta para todo el equipo. Sin fecha final = un solo día. Solo
// tipo y fechas: nada de diagnóstico.
async function vigentesDe(usersCompanyIds, desde, hasta, conn = db) {
    if (!usersCompanyIds || usersCompanyIds.length === 0) return [];
    const [filas] = await conn.query(
        `SELECT c.users_company_id, nr.idnovedad_rrhh, tn.nombre AS tipo,
                nr.fecha_inicial, COALESCE(nr.fecha_final, nr.fecha_inicial) AS fecha_final
           FROM novedad_rrhh nr
           JOIN contrato c ON c.idcontrato = nr.contrato_idcontrato
           JOIN tipo_novedad tn ON tn.idtipo_novedad = nr.tipo_novedad_idtipo_novedad
          WHERE c.users_company_id IN (?)
            AND nr.fecha_inicial <= ?
            AND COALESCE(nr.fecha_final, nr.fecha_inicial) >= ?
          ORDER BY nr.fecha_inicial`,
        [usersCompanyIds, hasta, desde]
    );
    return filas;
}

module.exports = { listarDelArbol, vigentesDe };
