const db = require('../../config/db');
const { gestorDe, CONTRATO_VIGENTE, ESTADOS_CONTRATO_ACTIVOS } = require('./equipoRepository');

// Cambio de coordinador por el jefe (asistencia.md §135, migración 121).

const GESTOR = gestorDe('c');

// Gente que gestiona el jefe (contrato vigente), con su jefe inmediato actual, el cargo de ese jefe y si sigue vigente.
// Los coordinadores salen aquí también: el servicio los separa por cargo (dominio `esCargoCoordinador`).
// `jefeIds`: el jefe, o el director con los jefes de su cadena (§178); el primero es quien consulta.
async function personasDe(jefeIds, conn = db) {
    const [filas] = await conn.query(
        `SELECT uc.id, uc.nombre_propio AS nombre, uc.numero_identificacion AS cedula, car.nombre AS cargo,
                c.idcontrato AS contrato_id, c.campania_idcampania AS campania_id, cam.nombre AS campania,
                c.centro_costo_idcentro_costo AS centro_costo_id, cc.nombre AS centro_costo,
                c.jefe_inmediato_id, ji.nombre_propio AS jefe_inmediato, carj.nombre AS jefe_inmediato_cargo,
                (cj.idcontrato IS NOT NULL) AS jefe_inmediato_vigente
           FROM contrato c
           JOIN users_company uc ON uc.id = c.users_company_id
           JOIN estado_contrato ec ON ec.idestado_contrato = c.estado_contrato_idestado_contrato
           LEFT JOIN cargo car ON car.idcargo = c.cargo_idcargo
           LEFT JOIN campania cam ON cam.idcampania = c.campania_idcampania
           LEFT JOIN centro_costo cc ON cc.idcentro_costo = c.centro_costo_idcentro_costo
           LEFT JOIN users_company ji ON ji.id = c.jefe_inmediato_id
           LEFT JOIN contrato cj ON cj.users_company_id = c.jefe_inmediato_id AND ${CONTRATO_VIGENTE('cj')}
                AND cj.estado_contrato_idestado_contrato IN (SELECT ecj.idestado_contrato FROM estado_contrato ecj WHERE ecj.nombre IN (?, ?, ?))
           LEFT JOIN cargo carj ON carj.idcargo = cj.cargo_idcargo
          WHERE ${GESTOR} IN (?) AND uc.id <> ? AND ec.nombre IN (?, ?, ?) AND ${CONTRATO_VIGENTE('c')}
          ORDER BY uc.nombre_propio`,
        [...ESTADOS_CONTRATO_ACTIVOS, jefeIds, jefeIds[0], ...ESTADOS_CONTRATO_ACTIVOS]
    );
    return filas;
}

// Bloquea los contratos vigentes de estas personas mientras dura la transacción del cambio (un doble clic o dos
// pestañas no cruzan cambios).
async function bloquearContratos(empleadoIds, conn) {
    if (empleadoIds.length === 0) return;
    await conn.query(
        `SELECT c.idcontrato FROM contrato c WHERE c.users_company_id IN (?) AND ${CONTRATO_VIGENTE('c')} FOR UPDATE`,
        [empleadoIds]
    );
}

async function cambiarJefeInmediato(contratoIds, jefeNuevoId, conn) {
    if (contratoIds.length === 0) return;
    await conn.query(
        'UPDATE contrato SET jefe_inmediato_id = ?, updated_at = CURRENT_TIMESTAMP WHERE idcontrato IN (?)',
        [jefeNuevoId, contratoIds]
    );
}

const SELECT_CAMBIO = `
    SELECT cc.idcambio_coordinador AS id, cc.lote, cc.users_company_id, cc.contrato_id, cc.jefe_anterior_id,
           cc.jefe_nuevo_id, cc.fecha_efectiva, cc.estado, cc.nota_estado, cc.jefe_users_company_id,
           cc.creado_en, cc.aplicado_en,
           e.nombre_propio AS empleado, ja.nombre_propio AS jefe_anterior, jn.nombre_propio AS jefe_nuevo,
           j.nombre_propio AS jefe
      FROM cambio_coordinador cc
      JOIN users_company e ON e.id = cc.users_company_id
      LEFT JOIN users_company ja ON ja.id = cc.jefe_anterior_id
      LEFT JOIN users_company jn ON jn.id = cc.jefe_nuevo_id
      LEFT JOIN users_company j ON j.id = cc.jefe_users_company_id`;

// Cambios programados (aún sin aplicar) de estas personas.
async function programadosDe(empleadoIds, conn = db) {
    if (empleadoIds.length === 0) return [];
    const [filas] = await conn.query(
        `${SELECT_CAMBIO} WHERE cc.estado = 'programado' AND cc.users_company_id IN (?) ORDER BY cc.fecha_efectiva, e.nombre_propio`,
        [empleadoIds]
    );
    return filas;
}

// `filas`: [{ lote, empleadoId, contratoId, jefeAnteriorId, jefeNuevoId, fecha, estado, jefeId, userId, cuentaId }].
// `creado_en` lo pone la BD (DEFAULT CURRENT_TIMESTAMP(3)); los aplicados al instante reciben `aplicado_en` con NOW(3).
async function insertarVarios(filas, conn) {
    if (filas.length === 0) return;
    await conn.query(
        `INSERT INTO cambio_coordinador
            (lote, users_company_id, contrato_id, jefe_anterior_id, jefe_nuevo_id, fecha_efectiva, estado,
             jefe_users_company_id, creado_por_user_id, creado_por_cuenta_id)
         VALUES ?`,
        [filas.map((f) => [
            f.lote, f.empleadoId, f.contratoId ?? null, f.jefeAnteriorId ?? null, f.jefeNuevoId, f.fecha, f.estado,
            f.jefeId, f.userId ?? null, f.cuentaId ?? null
        ])]
    );
    const lotes = [...new Set(filas.filter((f) => f.estado === 'aplicado').map((f) => f.lote))];
    if (lotes.length > 0) {
        await conn.query(
            "UPDATE cambio_coordinador SET aplicado_en = NOW(3) WHERE lote IN (?) AND estado = 'aplicado' AND aplicado_en IS NULL",
            [lotes]
        );
    }
}

// Solo los programados que hizo este jefe (o, para el director, también los de sus jefes, §178); devuelve cuántos canceló.
async function cancelar(ids, jefeIds, conn = db) {
    if (ids.length === 0) return 0;
    const [resultado] = await conn.query(
        `UPDATE cambio_coordinador SET estado = 'cancelado', cancelado_en = NOW(3)
          WHERE idcambio_coordinador IN (?) AND jefe_users_company_id IN (?) AND estado = 'programado'`,
        [ids, jefeIds]
    );
    return resultado.affectedRows;
}

// Programados cuya fecha ya llegó (hoy o antes), bloqueados para que dos corridas del script no los apliquen dos veces.
async function programadosVencidos(hoy, conn) {
    const [filas] = await conn.query(
        `${SELECT_CAMBIO} WHERE cc.estado = 'programado' AND cc.fecha_efectiva <= ?
          ORDER BY cc.fecha_efectiva, cc.idcambio_coordinador FOR UPDATE`,
        [hoy]
    );
    return filas;
}

// Lo que hay hoy en RRHH de estas personas: contrato vigente, jefe inmediato y quién las gestiona.
async function estadoActualDe(empleadoIds, conn = db) {
    if (empleadoIds.length === 0) return [];
    const [filas] = await conn.query(
        `SELECT c.users_company_id AS empleado_id, c.idcontrato AS contrato_id, c.jefe_inmediato_id, ${GESTOR} AS gestor_id
           FROM contrato c
           JOIN estado_contrato ec ON ec.idestado_contrato = c.estado_contrato_idestado_contrato
          WHERE c.users_company_id IN (?) AND ec.nombre IN (?, ?, ?) AND ${CONTRATO_VIGENTE('c')}`,
        [empleadoIds, ...ESTADOS_CONTRATO_ACTIVOS]
    );
    return filas;
}

// De estas fichas, las que tienen contrato vigente.
async function vigentesEntre(ids, conn = db) {
    if (ids.length === 0) return [];
    const [filas] = await conn.query(
        `SELECT c.users_company_id AS id
           FROM contrato c
           JOIN estado_contrato ec ON ec.idestado_contrato = c.estado_contrato_idestado_contrato
          WHERE c.users_company_id IN (?) AND ec.nombre IN (?, ?, ?) AND ${CONTRATO_VIGENTE('c')}`,
        [ids, ...ESTADOS_CONTRATO_ACTIVOS]
    );
    return filas.map((f) => Number(f.id));
}

async function marcarAplicados(aplicados, conn) {
    if (aplicados.length === 0) return;
    const casos = aplicados.map(() => 'WHEN ? THEN ?').join(' ');
    await conn.query(
        `UPDATE cambio_coordinador
            SET estado = 'aplicado', aplicado_en = NOW(3), contrato_id = CASE idcambio_coordinador ${casos} END
          WHERE idcambio_coordinador IN (?)`,
        [...aplicados.flatMap((a) => [a.id, a.contratoId]), aplicados.map((a) => a.id)]
    );
}

async function marcarDescartados(descartados, conn) {
    if (descartados.length === 0) return;
    const casos = descartados.map(() => 'WHEN ? THEN ?').join(' ');
    await conn.query(
        `UPDATE cambio_coordinador
            SET estado = 'descartado', nota_estado = CASE idcambio_coordinador ${casos} END
          WHERE idcambio_coordinador IN (?)`,
        [...descartados.flatMap((d) => [d.id, d.nota]), descartados.map((d) => d.id)]
    );
}

async function nombreDe(usersCompanyId, conn = db) {
    const [filas] = await conn.query('SELECT nombre_propio FROM users_company WHERE id = ?', [usersCompanyId]);
    return filas[0]?.nombre_propio || null;
}

// Historial de jefe inmediato de una persona (ficha de RRHH): lo más reciente primero.
async function historialDe(empleadoId, conn = db) {
    const [filas] = await conn.query(
        `${SELECT_CAMBIO} WHERE cc.users_company_id = ? ORDER BY cc.fecha_efectiva DESC, cc.idcambio_coordinador DESC`,
        [empleadoId]
    );
    return filas;
}

module.exports = {
    personasDe, bloquearContratos, cambiarJefeInmediato, programadosDe, insertarVarios, cancelar,
    programadosVencidos, estadoActualDe, vigentesEntre, marcarAplicados, marcarDescartados, nombreDe, historialDe
};
