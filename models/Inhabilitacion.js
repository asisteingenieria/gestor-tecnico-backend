const db = require('../config/db');
const { ESTADO_INHABILITADO, errorAlInhabilitar, errorAlQuitar, estadoAlQuitar } = require('../domain/asistencia/inhabilitado');

// Empleado inhabilitado (migración 127, claude/modulo recursoshumanos.md §80): próximo a retirarse. Mientras lo está,
// RRHH solo puede registrar su retiro, que lo pasa a 'retirado' (Retiro.registrar). Los bloqueos de escritura
// (inhabilitado y retirado, §81) los aplica middleware/empleadoEditable.js con estadoDe().

const conStatus = (mensaje, status) => Object.assign(new Error(mensaje), { status });

const SELECT_ESTADO = `
    SELECT c.idcontrato, ec.nombre AS estado, c.estado_contrato_idestado_contrato AS estado_id
      FROM contrato c
      JOIN estado_contrato ec ON ec.idestado_contrato = c.estado_contrato_idestado_contrato`;

class Inhabilitacion {
    // Pasa el último contrato a 'inhabilitado' con quién y cuándo. Lanza 409 si ya está inhabilitado o retirado.
    static async inhabilitar(ucId, userId) {
        const conn = await db.getConnection();
        try {
            await conn.beginTransaction();
            const [[contrato]] = await conn.query(
                `${SELECT_ESTADO} WHERE c.users_company_id = ? ORDER BY c.idcontrato DESC LIMIT 1 FOR UPDATE`,
                [ucId]
            );
            const error = errorAlInhabilitar(contrato?.estado);
            if (error) throw conStatus(error, 409);
            const [[estado]] = await conn.query('SELECT idestado_contrato FROM estado_contrato WHERE nombre = ?', [ESTADO_INHABILITADO]);
            if (!estado) throw new Error("No existe el estado de contrato 'inhabilitado' (ejecutar migración 127)");
            // Guarda el estado que tenía, para devolverlo si financiera lo quita (§82).
            await conn.query(
                `UPDATE contrato SET estado_contrato_idestado_contrato = ?, inhabilitado_en = NOW(), inhabilitado_por_user_id = ?,
                        inhabilitado_estado_anterior_id = ?, inhabilitacion_quitada_en = NULL, inhabilitacion_quitada_por_user_id = NULL,
                        updated_at = CURRENT_TIMESTAMP
                  WHERE idcontrato = ?`,
                [estado.idestado_contrato, userId || null, contrato.estado_id, contrato.idcontrato]
            );
            await conn.commit();
        } catch (error) {
            await conn.rollback();
            throw error;
        } finally {
            conn.release();
        }
    }

    // Quitar el inhabilitado (§82, solo financiera): por si se inhabilitó por error. Vuelve al estado que tenía antes
    // ('activo' si no se guardó) y deja quién y cuándo. Lanza 409 si no está inhabilitado. Devuelve el estado nuevo.
    static async quitar(ucId, userId) {
        const conn = await db.getConnection();
        try {
            await conn.beginTransaction();
            const [[contrato]] = await conn.query(
                `SELECT c.idcontrato, ec.nombre AS estado, ea.nombre AS estado_anterior
                   FROM contrato c
                   JOIN estado_contrato ec ON ec.idestado_contrato = c.estado_contrato_idestado_contrato
                   LEFT JOIN estado_contrato ea ON ea.idestado_contrato = c.inhabilitado_estado_anterior_id
                  WHERE c.users_company_id = ? ORDER BY c.idcontrato DESC LIMIT 1 FOR UPDATE`,
                [ucId]
            );
            const error = errorAlQuitar(contrato?.estado);
            if (error) throw conStatus(error, 409);
            const nombreEstado = estadoAlQuitar(contrato.estado_anterior);
            const [[estado]] = await conn.query('SELECT idestado_contrato FROM estado_contrato WHERE nombre = ?', [nombreEstado]);
            if (!estado) throw new Error(`No existe el estado de contrato '${nombreEstado}'`);
            await conn.query(
                `UPDATE contrato SET estado_contrato_idestado_contrato = ?, inhabilitacion_quitada_en = NOW(),
                        inhabilitacion_quitada_por_user_id = ?, updated_at = CURRENT_TIMESTAMP
                  WHERE idcontrato = ?`,
                [estado.idestado_contrato, userId || null, contrato.idcontrato]
            );
            await conn.commit();
            return nombreEstado;
        } catch (error) {
            await conn.rollback();
            throw error;
        } finally {
            conn.release();
        }
    }

    // Estado del último contrato del empleado dueño de una ficha, un contrato, una novedad, un traspaso o un registro
    // de vacaciones (§80-§81). null si no se encuentra (la ruta responde su propio 404).
    static async estadoDe({ ucId = null, contratoId = null, novedadId = null, traspasoId = null, vacacionesId = null }) {
        const fuentes = [
            [ucId, '?'],
            [contratoId, '(SELECT users_company_id FROM contrato WHERE idcontrato = ?)'],
            [novedadId, '(SELECT k.users_company_id FROM novedad_rrhh n JOIN contrato k ON k.idcontrato = n.contrato_idcontrato WHERE n.idnovedad_rrhh = ?)'],
            [traspasoId, '(SELECT k.users_company_id FROM traspaso t JOIN contrato k ON k.idcontrato = t.contrato_idcontrato WHERE t.idtraspaso = ?)'],
            [vacacionesId, '(SELECT k.users_company_id FROM vacaciones v JOIN contrato k ON k.idcontrato = v.contrato_idcontrato WHERE v.idvacaciones = ?)']
        ];
        const fuente = fuentes.find(([valor]) => valor != null && valor !== '');
        if (!fuente) return null;
        const [[fila]] = await db.query(`${SELECT_ESTADO} WHERE c.users_company_id = ${fuente[1]} ORDER BY c.idcontrato DESC LIMIT 1`, [fuente[0]]);
        return fila?.estado ?? null;
    }

    static async idEstadoInhabilitado() {
        const [[fila]] = await db.query('SELECT idestado_contrato FROM estado_contrato WHERE nombre = ?', [ESTADO_INHABILITADO]);
        return fila?.idestado_contrato ?? null;
    }
}

module.exports = Inhabilitacion;
