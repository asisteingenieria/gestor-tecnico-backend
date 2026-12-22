const db = require('../../config/db');

// Empleados inhabilitados (migración 127, recursoshumanos §80): el último contrato de la ficha está en 'inhabilitado'.
const ULTIMO_CONTRATO = 'c.idcontrato = (SELECT MAX(cv.idcontrato) FROM contrato cv WHERE cv.users_company_id = c.users_company_id)';

async function listar(conn = db) {
    const [filas] = await conn.query(
        `SELECT c.users_company_id, c.inhabilitado_en
           FROM contrato c
           JOIN estado_contrato ec ON ec.idestado_contrato = c.estado_contrato_idestado_contrato
          WHERE ec.nombre = 'inhabilitado' AND ${ULTIMO_CONTRATO}`
    );
    return filas;
}

// Nombre, documento y jefaturas del contrato para el aviso a la campana.
async function datosParaAviso(empleadoId, conn = db) {
    const [filas] = await conn.query(
        `SELECT uc.id AS empleado_id, uc.nombre_propio AS nombre, uc.numero_identificacion AS cedula,
                c.jefe_inmediato_id, c.jefe_area_id, c.director_area_id
           FROM users_company uc
           JOIN contrato c ON c.users_company_id = uc.id AND ${ULTIMO_CONTRATO}
          WHERE uc.id = ?`,
        [empleadoId]
    );
    return filas[0] || null;
}

module.exports = { listar, datosParaAviso };
