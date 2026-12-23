const db = require('../../config/db');

// Fichas de RRHH con ese número de identificación. Puede haber más de una si la misma cifra
// existe con dos tipos de documento distintos (CC y CE, p. ej.): quien llama decide qué hacer.
async function findPorNumeroIdentificacion(numero, conn = db) {
    const [filas] = await conn.query(
        'SELECT id FROM users_company WHERE numero_identificacion = ?',
        [numero]
    );
    return filas.map((f) => f.id);
}

// Fichas de extranjeros (PPT, pasaporte o PEP) con ese número (asistencia.md §69). RRHH también guarda con el
// prefijo 600 a personas registradas como PA, no solo como PPT (caso Jessika Lugo, PA 6006407231, §162).
const TIPOS_CON_PREFIJO_600 = ['PPT', 'PA', 'PEP'];
async function findPptPorNumero(numero, conn = db) {
    const [filas] = await conn.query(
        `SELECT uc.id
           FROM users_company uc
           JOIN tipo_identificacion ti ON ti.idtipo_identificacion = uc.tipo_identificacion_idtipo_identificacion
          WHERE uc.numero_identificacion = ? AND ti.codigo IN (?)`,
        [numero, TIPOS_CON_PREFIJO_600]
    );
    return filas.map((f) => f.id);
}

// Fichas con esa identificación secundaria (p. ej. principal PA y cédula venezolana como secundaria, §162).
async function findPorIdentificacionSecundaria(numero, conn = db) {
    const [filas] = await conn.query(
        'SELECT id FROM users_company WHERE numero_identificacion_secundaria = ?',
        [numero]
    );
    return filas.map((f) => f.id);
}

// inhabilitado (127, recursoshumanos §80): próximo a retirarse, sigue vigente hasta su retiro.
const ESTADOS_CONTRATO_ACTIVOS = ['activo', 'periodo_prueba', 'inhabilitado'];
const NOMBRE = "TRIM(CONCAT_WS(' ', uc.primer_nombre, uc.segundo_nombre, uc.primer_apellido, uc.segundo_apellido))";

// Contrato activo más reciente de cada ficha (para financiera, que ve a todos por campaña, §32).
const CONTRATO_ACTIVO = `c.idcontrato = (SELECT MAX(c2.idcontrato) FROM contrato c2
                          JOIN estado_contrato ec2 ON ec2.idestado_contrato = c2.estado_contrato_idestado_contrato
                         WHERE c2.users_company_id = c.users_company_id AND ec2.nombre IN (?, ?, ?))`;

/** Campañas con su número de empleados activos. */
async function findCampaniasConEmpleados(conn = db) {
    const [filas] = await conn.query(
        `SELECT cam.idcampania, cam.nombre, COUNT(DISTINCT c.users_company_id) AS empleados
         FROM contrato c
         JOIN estado_contrato ec ON ec.idestado_contrato = c.estado_contrato_idestado_contrato
         JOIN campania cam ON cam.idcampania = c.campania_idcampania
         WHERE ec.nombre IN (?, ?, ?)
         GROUP BY cam.idcampania
         ORDER BY cam.nombre`,
        ESTADOS_CONTRATO_ACTIVOS
    );
    return filas.map((f) => ({ ...f, empleados: Number(f.empleados) }));
}

/**
 * Centro de costo del coordinador (§101, antes §98 era toda su campaña): el de su propio contrato activo, con sus
 * empleados activos. Es lo que consulta además de su equipo; un centro puede tener varios coordinadores y uno cubre
 * al que faltó. Sale con la forma del filtro de campañas de "Equipo": `idcampania` = la campaña de su contrato (la
 * clave que usa la pantalla) y `nombre` = el centro de costo. Sin centro de costo, nada.
 */
async function findCentroDeCoordinador(usersCompanyId, conn = db) {
    const [filas] = await conn.query(
        `SELECT p.campania_idcampania AS idcampania, p.centro_costo_idcentro_costo AS centro_costo_id,
                cc.nombre AS nombre, cam.nombre AS campania,
                (SELECT COUNT(DISTINCT c.users_company_id)
                   FROM contrato c
                   JOIN estado_contrato ec ON ec.idestado_contrato = c.estado_contrato_idestado_contrato
                  WHERE ec.nombre IN (?, ?, ?) AND ${CONTRATO_ACTIVO}
                    AND c.centro_costo_idcentro_costo = p.centro_costo_idcentro_costo) AS empleados
         FROM contrato p
         JOIN estado_contrato ep ON ep.idestado_contrato = p.estado_contrato_idestado_contrato
         JOIN centro_costo cc ON cc.idcentro_costo = p.centro_costo_idcentro_costo
         LEFT JOIN campania cam ON cam.idcampania = p.campania_idcampania
         WHERE p.users_company_id = ? AND ep.nombre IN (?, ?, ?) AND p.campania_idcampania IS NOT NULL
         ORDER BY p.idcontrato DESC
         LIMIT 1`,
        [...ESTADOS_CONTRATO_ACTIVOS, ...ESTADOS_CONTRATO_ACTIVOS, usersCompanyId, ...ESTADOS_CONTRATO_ACTIVOS]
    );
    return filas.map((f) => ({ ...f, empleados: Number(f.empleados) }));
}

/**
 * Centros de costo extra de un coordinador (§174, migración 133): excepción por persona para consultar y pedir
 * novedades por el personal de esos centros además del suyo. Sin filas, ninguno.
 */
async function findCentrosExtraDeCoordinador(usersCompanyId, conn = db) {
    const [filas] = await conn.query(
        `SELECT x.centro_costo_id, cc.nombre
         FROM coordinador_centro_costo_extra x
         JOIN centro_costo cc ON cc.idcentro_costo = x.centro_costo_id
         WHERE x.users_company_id = ?
         ORDER BY cc.nombre`,
        [usersCompanyId]
    );
    return filas.map((f) => ({ centro_costo_id: Number(f.centro_costo_id), nombre: f.nombre }));
}

/** Empleados activos de una campaña (o de todas, con campaniaId null), con su jefe de área. */
function findActivosPorCampania(campaniaId, conn = db) {
    return findActivosDonde({ campaniaId }, conn);
}

/**
 * Empleados activos de uno o varios centros de costo, de cualquier campaña (lo que consulta el coordinador, §101; varios
 * con los centros extra de §174).
 */
function findActivosPorCentroCosto(centroCostoIds, conn = db) {
    return findActivosDonde({ centroCostoId: centroCostoIds }, conn);
}

async function findActivosDonde({ campaniaId = null, centroCostoId = null, usersCompanyIds = null }, conn = db) {
    const condiciones = ['ec.nombre IN (?, ?, ?)', CONTRATO_ACTIVO];
    const parametros = [...ESTADOS_CONTRATO_ACTIVOS, ...ESTADOS_CONTRATO_ACTIVOS];
    if (campaniaId) {
        condiciones.push('c.campania_idcampania = ?');
        parametros.push(campaniaId);
    }
    if (Array.isArray(centroCostoId)) {
        if (centroCostoId.length === 0) return [];
        condiciones.push('c.centro_costo_idcentro_costo IN (?)');
        parametros.push(centroCostoId);
    } else if (centroCostoId) {
        condiciones.push('c.centro_costo_idcentro_costo = ?');
        parametros.push(centroCostoId);
    }
    if (usersCompanyIds) {
        if (usersCompanyIds.length === 0) return [];
        condiciones.push('uc.id IN (?)');
        parametros.push(usersCompanyIds);
    }
    const [filas] = await conn.query(
        `SELECT uc.id AS users_company_id, uc.numero_identificacion AS cedula, ${NOMBRE} AS nombre,
                cam.idcampania, cam.nombre AS campania, car.nombre AS cargo,
                c.centro_costo_idcentro_costo AS centro_costo_id, cc.nombre AS centro_costo,
                TRIM(CONCAT_WS(' ', j.primer_nombre, j.primer_apellido)) AS jefe_area,
                c.jefe_inmediato_id, TRIM(CONCAT_WS(' ', ji.primer_nombre, ji.primer_apellido)) AS jefe_inmediato
         FROM contrato c
         JOIN users_company uc ON uc.id = c.users_company_id
         JOIN estado_contrato ec ON ec.idestado_contrato = c.estado_contrato_idestado_contrato
         LEFT JOIN campania cam ON cam.idcampania = c.campania_idcampania
         LEFT JOIN centro_costo cc ON cc.idcentro_costo = c.centro_costo_idcentro_costo
         LEFT JOIN cargo car ON car.idcargo = c.cargo_idcargo
         LEFT JOIN users_company j ON j.id = c.jefe_area_id
         LEFT JOIN users_company ji ON ji.id = c.jefe_inmediato_id
         WHERE ${condiciones.join(' AND ')}
         ORDER BY nombre`,
        parametros
    );
    return filas;
}

/** Nombre, campaña, centro de costo y modalidad del contrato activo de una ficha, o null si no tiene contrato activo. */
async function findActivo(usersCompanyId, conn = db) {
    const [filas] = await conn.query(
        `SELECT uc.id AS users_company_id, uc.numero_identificacion AS cedula, ${NOMBRE} AS nombre,
                cam.idcampania, cam.nombre AS campania, car.nombre AS cargo,
                c.centro_costo_idcentro_costo AS centro_costo_id, cc.nombre AS centro_costo,
                moda.nombre AS modalidad
         FROM contrato c
         JOIN users_company uc ON uc.id = c.users_company_id
         JOIN estado_contrato ec ON ec.idestado_contrato = c.estado_contrato_idestado_contrato
         LEFT JOIN campania cam ON cam.idcampania = c.campania_idcampania
         LEFT JOIN centro_costo cc ON cc.idcentro_costo = c.centro_costo_idcentro_costo
         LEFT JOIN cargo car ON car.idcargo = c.cargo_idcargo
         LEFT JOIN modalidad moda ON moda.idmodalidad = c.modalidad_idmodalidad
         WHERE uc.id = ? AND ec.nombre IN (?, ?, ?) AND ${CONTRATO_ACTIVO}`,
        [usersCompanyId, ...ESTADOS_CONTRATO_ACTIVOS, ...ESTADOS_CONTRATO_ACTIVOS]
    );
    return filas[0] ?? null;
}

// De una lista de cédulas, las que tienen ficha en RRHH (malla de horarios, §55).
async function findNumerosExistentes(numeros, conn = db) {
    if (numeros.length === 0) return [];
    const [filas] = await conn.query(
        'SELECT DISTINCT TRIM(numero_identificacion) AS numero FROM users_company WHERE TRIM(numero_identificacion) IN (?)',
        [numeros]
    );
    return filas.map((f) => f.numero);
}

// Cédulas cuyo último contrato no está activo o ya tiene retiro registrado (malla, §75.2).
async function findNumerosRetirados(numeros, conn = db) {
    if (numeros.length === 0) return [];
    const [filas] = await conn.query(
        `SELECT DISTINCT TRIM(uc.numero_identificacion) AS numero
           FROM users_company uc
           JOIN contrato c ON c.idcontrato = (SELECT MAX(c2.idcontrato) FROM contrato c2 WHERE c2.users_company_id = uc.id)
           LEFT JOIN estado_contrato ec ON ec.idestado_contrato = c.estado_contrato_idestado_contrato
          WHERE TRIM(uc.numero_identificacion) IN (?)
            AND (ec.nombre IS NULL OR ec.nombre NOT IN ('activo', 'periodo_prueba', 'inhabilitado')
                 OR EXISTS (SELECT 1 FROM retiro r WHERE r.contrato_idcontrato = c.idcontrato))`,
        [numeros]
    );
    return filas.map((f) => f.numero);
}

// Fecha de ingreso del último contrato de cada ficha (§167): Map users_company_id → 'AAAA-MM-DD'.
async function fechasIngreso(usersCompanyIds) {
    const mapa = new Map();
    if (!usersCompanyIds?.length) return mapa;
    const [filas] = await db.query(
        `SELECT c.users_company_id, DATE_FORMAT(c.fecha_ingreso, '%Y-%m-%d') AS fecha_ingreso
           FROM contrato c
          WHERE c.users_company_id IN (?) AND c.fecha_ingreso IS NOT NULL
            AND c.idcontrato = (SELECT MAX(cv.idcontrato) FROM contrato cv WHERE cv.users_company_id = c.users_company_id)`,
        [usersCompanyIds]
    );
    for (const f of filas) mapa.set(f.users_company_id, f.fecha_ingreso);
    return mapa;
}

module.exports = { fechasIngreso, findActivosDonde, findNumerosRetirados, findPorNumeroIdentificacion, findPptPorNumero, findPorIdentificacionSecundaria, findNumerosExistentes, findCampaniasConEmpleados, findCentroDeCoordinador, findCentrosExtraDeCoordinador, findActivosPorCampania, findActivosPorCentroCosto, findActivo };
