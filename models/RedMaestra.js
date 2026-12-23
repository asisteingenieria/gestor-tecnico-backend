const db = require('../config/db');
const { CAMPOS_OPCION, tipoPersonal, estadoAgente, tieneRequerimiento } = require('../utils/redMaestra');
const { aplicaFechaRetiroRm } = require('../domain/asistencia/retirosEquipo');
const { fechaLaboral } = require('../utils/fechaBogota');
const { accionRM, mejorAccion, esReqRetiro, esReqOtroMovimiento, inicioDeMes, gestionRM } = require('../utils/redMaestraBajas');

// Requerimiento que cuenta para la acción de un movimiento (§74): para un retiro, el último que no es de otro
// movimiento (ingreso, cambio, ascenso); para un ingreso, el último que no es de retiro. Solo los enviados desde el
// ingreso del contrato (o sin fecha), para que un retiro de un contrato anterior no cuente.
function reqDelMovimiento(reqs, tipo, desde) {
    return (reqs || []).find((q) => (!desde || !q.fecha_envio || q.fecha_envio >= desde)
        && (tipo === 'retiro' ? (esReqRetiro(q.observacion) || !esReqOtroMovimiento(q.observacion)) : !esReqRetiro(q.observacion)))
        || null;
}

/**
 * Red Maestra (RM) de Claro (claude/modulo recursoshumanos.md §52, migración 101).
 *
 * Quién aparece: los empleados cuyo contrato más reciente es de Claro y está vigente
 * (activo / periodo_prueba), y cualquier empleado que ya tenga datos de RM (ficha o requerimientos),
 * para poder marcar como INACTIVO RM a quien se retiró o cambió de cliente.
 * El cliente es el de la campaña del contrato (o el del contrato si no tiene campaña); se busca por
 * NOMBRE ('CLARO'), no por id, porque los ids de catálogo difieren entre local y producción.
 */
const CLIENTE_RM = 'CLARO';
const ESTADOS_VIGENTES = ['activo', 'periodo_prueba', 'inhabilitado'];

// Contrato más reciente de cada empleado: la misma regla de UserCompany.getJefaturas().
const FROM_EMPLEADO = `
    FROM users_company uc
    JOIN contrato c ON c.idcontrato = (SELECT MAX(c2.idcontrato) FROM contrato c2 WHERE c2.users_company_id = uc.id)
    JOIN estado_contrato esc ON esc.idestado_contrato = c.estado_contrato_idestado_contrato
    LEFT JOIN campania cam ON cam.idcampania = c.campania_idcampania
    LEFT JOIN cliente cl ON cl.idCliente = COALESCE(cam.Cliente_idCliente, c.Cliente_idCliente)
    LEFT JOIN centro_costo cc ON cc.idcentro_costo = c.centro_costo_idcentro_costo
    LEFT JOIN cargo car ON car.idcargo = c.cargo_idcargo
    LEFT JOIN tipo_identificacion ti ON ti.idtipo_identificacion = uc.tipo_identificacion_idtipo_identificacion`;

const ES_CLARO_VIGENTE = `(UPPER(TRIM(cl.nombre)) = ? AND esc.nombre IN (?, ?, ?))`;
const PARAMS_CLARO_VIGENTE = [CLIENTE_RM, ...ESTADOS_VIGENTES];

// Nombre como lo escribe la RM: apellidos y luego nombres.
const NOMBRE_RM = `TRIM(CONCAT_WS(' ', uc.primer_apellido, uc.segundo_apellido, uc.primer_nombre, uc.segundo_nombre))`;

const ULTIMO_REQ = `(SELECT r2.id FROM red_maestra_requerimiento r2 WHERE r2.users_company_id = uc.id
                      ORDER BY r2.fecha_envio IS NULL, r2.fecha_envio DESC, r2.id DESC LIMIT 1)`;

// Textos que pueden sacar a la persona de la gestión de la RM (§74.6): observaciones de sus requerimientos y novedades /
// observación de sus filas del Excel de bajas. Las novedades de su ficha RM van aparte (rm.novedades).
const TEXTOS_GESTION = `(SELECT GROUP_CONCAT(CONCAT_WS(' ', q9.observacion) SEPARATOR ' | ')
                           FROM red_maestra_requerimiento q9 WHERE q9.users_company_id = uc.id) AS req_observaciones,
                        (SELECT GROUP_CONCAT(CONCAT_WS(' ', b9.novedades, b9.observacion) SEPARATOR ' | ')
                           FROM red_maestra_baja b9 WHERE b9.users_company_id = uc.id) AS bajas_textos`;

/** Gestión en la RM de una fila que trae campania, campania_rm, novedades, req_observaciones y bajas_textos (§74.6). */
const gestionDe = (r, ...extra) => gestionRM({
    campanias: [r.campania, r.campania_rm],
    textos: [r.novedades, r.req_observaciones, r.bajas_textos, ...extra]
});

// Quita los campos de apoyo de la gestión antes de responder.
const sinApoyo = ({ req_observaciones: _q, bajas_textos: _b, ...resto }) => resto;

class RedMaestra {
    /**
     * Ingreso automático a la RM (§73.4): todo AGENTE vigente de Claro en RRHH (cargo de agente/asesor por
     * tipoPersonal) que aún no tiene ficha RM recibe una vacía. Cédula, nombre, campaña y estado agente se leen
     * de RRHH; el resto (sede, cargo RM, estado RM, requerimiento…) queda para que lo registre la encargada.
     * Como la ficha queda guardada, el agente sigue en la RM cuando se retira (filtro "Retirados").
     * Idempotente (UNIQUE por empleado + INSERT IGNORE). Devuelve cuántas fichas creó.
     */
    static async sincronizarIngresos() {
        const [rows] = await db.query(
            `SELECT uc.id, car.nombre AS cargo
             ${FROM_EMPLEADO}
             LEFT JOIN red_maestra rm ON rm.users_company_id = uc.id
             WHERE ${ES_CLARO_VIGENTE} AND rm.id IS NULL`,
            PARAMS_CLARO_VIGENTE
        );
        const ids = rows.filter((r) => tipoPersonal(r.cargo) === 'agente').map((r) => [r.id]);
        if (!ids.length) return 0;
        const [res] = await db.query('INSERT IGNORE INTO red_maestra (users_company_id) VALUES ?', [ids]);
        return res.affectedRows;
    }

    /** Una fila por empleado con su ficha RM y su último requerimiento. */
    static async listar() {
        const [rows] = await db.query(
            `SELECT
                uc.id,
                uc.numero_identificacion AS cedula,
                ti.codigo AS tipo_documento,
                ${NOMBRE_RM} AS nombre,
                uc.usuario_ssff,
                cam.nombre AS campania,
                cc.nombre AS centro_costo,
                car.nombre AS cargo,
                cl.nombre AS cliente,
                esc.nombre AS estado_contrato,
                ${ES_CLARO_VIGENTE} AS es_claro_vigente,
                rm.id AS rm_id,
                rm.cedula_rm, rm.nombre_rm, rm.sede_rm, rm.campania_rm, rm.estado_agente_rm,
                rm.novedades,
                rm.cargo_rm_id, ocr.valor AS cargo_rm,
                rm.estado_rm_id, oer.valor AS estado_rm,
                rm.updated_at AS rm_actualizado,
                req.id AS req_id,
                req.numero AS req_numero,
                DATE_FORMAT(req.fecha_envio, '%Y-%m-%d') AS req_fecha_envio,
                req.fecha_envio_texto AS req_fecha_envio_texto,
                req.observacion AS req_observacion,
                oes.valor AS req_estado,
                (SELECT COUNT(*) FROM red_maestra_requerimiento r3 WHERE r3.users_company_id = uc.id) AS total_requerimientos,
                DATE_FORMAT(rt.fecha_retiro, '%Y-%m-%d') AS fecha_retiro,
                DATE_FORMAT(rm.fecha_retiro_rm, '%Y-%m-%d') AS fecha_retiro_rm,
                -- Para ordenar (§73.6): cuándo RRHH registró la ficha y cuándo registró/modificó el retiro (UTC).
                uc.created_at AS registrado_en,
                rt.created_at AS retiro_registrado_en,
                rt.updated_at AS retiro_modificado_en,
                ${TEXTOS_GESTION}
             ${FROM_EMPLEADO}
             LEFT JOIN retiro rt ON rt.contrato_idcontrato = c.idcontrato
             LEFT JOIN red_maestra rm ON rm.users_company_id = uc.id
             LEFT JOIN red_maestra_opcion ocr ON ocr.id = rm.cargo_rm_id
             LEFT JOIN red_maestra_opcion oer ON oer.id = rm.estado_rm_id
             LEFT JOIN red_maestra_requerimiento req ON req.id = ${ULTIMO_REQ}
             LEFT JOIN red_maestra_opcion oes ON oes.id = req.estado_requerimiento_id
             WHERE ${ES_CLARO_VIGENTE}
                OR rm.id IS NOT NULL
                OR req.id IS NOT NULL
             ORDER BY uc.primer_apellido, uc.segundo_apellido, uc.primer_nombre`,
            [...PARAMS_CLARO_VIGENTE, ...PARAMS_CLARO_VIGENTE]
        );
        return rows.map((r) => ({
            ...sinApoyo(r),
            // Pymes = escalado a especialista; NUNCA / FRAUDE = no se gestiona (§74.6).
            gestion_rm: gestionDe(r),
            es_claro_vigente: Boolean(r.es_claro_vigente),
            // Está en la Red Maestra (vino en la plantilla de Claro o se le abrió ficha/requerimiento). Los
            // vigentes de Claro en RRHH que no están en la RM solo cuentan para los totales por tipo (§73.1).
            // Desde §74.2 "en la RM" = con datos de la RM (vino en la plantilla o tiene estado, cargo, novedades o
            // requerimiento): la ficha vacía del ingreso automático (§73.4) o la que solo tiene la fecha de retiro del
            // Excel de bajas no cuenta; esos agentes se ven en Nuevos ingresos.
            en_rm: Boolean(r.cedula_rm || r.estado_rm_id || r.cargo_rm_id || r.novedades || r.req_id),
            tipo_personal: tipoPersonal(r.cargo),
            estado_agente: estadoAgente(r.estado_contrato)
        }));
    }

    /** Ficha RM + datos del Gestor de un empleado, o null si no existe. */
    static async getEmpleado(usersCompanyId) {
        const [rows] = await db.query(
            `SELECT
                uc.id, uc.numero_identificacion AS cedula, ti.codigo AS tipo_documento, ti.nombre AS tipo_documento_nombre,
                ${NOMBRE_RM} AS nombre, uc.usuario_ssff,
                cam.nombre AS campania, cc.nombre AS centro_costo, car.nombre AS cargo, cl.nombre AS cliente,
                esc.nombre AS estado_contrato, ${ES_CLARO_VIGENTE} AS es_claro_vigente,
                rm.cedula_rm, rm.nombre_rm, rm.sede_rm, rm.campania_rm, rm.estado_agente_rm,
                rm.novedades, rm.cargo_rm_id, rm.estado_rm_id, rm.updated_at AS rm_actualizado,
                u.full_name AS rm_actualizado_por,
                DATE_FORMAT(c.fecha_ingreso, '%Y-%m-%d') AS fecha_ingreso,
                DATE_FORMAT(rt.fecha_retiro, '%Y-%m-%d') AS fecha_retiro, tr.nombre AS tipo_retiro,
                DATE_FORMAT(rm.fecha_retiro_rm, '%Y-%m-%d') AS fecha_retiro_rm, rm.retiro_rm_registrado_en,
                COALESCE(rmf.nombre_propio, rmu.full_name) AS retiro_rm_registrado_por,
                ${TEXTOS_GESTION}
             ${FROM_EMPLEADO}
             LEFT JOIN retiro rt ON rt.contrato_idcontrato = c.idcontrato
             LEFT JOIN tipo_retiro tr ON tr.idtipo_retiro = rt.tipo_retiro_idtipo_retiro
             LEFT JOIN red_maestra rm ON rm.users_company_id = uc.id
             LEFT JOIN users u ON u.id = rm.actualizado_por
             LEFT JOIN users_company rmf ON rmf.id = rm.retiro_rm_por_users_company_id
             LEFT JOIN users rmu ON rmu.id = rm.retiro_rm_por_user_id
             WHERE uc.id = ?`,
            [...PARAMS_CLARO_VIGENTE, usersCompanyId]
        );
        if (!rows[0]) return null;
        return {
            ...sinApoyo(rows[0]),
            gestion_rm: gestionDe(rows[0]),
            es_claro_vigente: Boolean(rows[0].es_claro_vigente),
            estado_agente: estadoAgente(rows[0].estado_contrato),
            requerimientos: await this.getRequerimientos(usersCompanyId)
        };
    }

    static async getRequerimientos(usersCompanyId) {
        const [rows] = await db.query(
            `SELECT q.id, q.numero, DATE_FORMAT(q.fecha_envio, '%Y-%m-%d') AS fecha_envio, q.fecha_envio_texto,
                    q.observacion,
                    q.estado_requerimiento_id, oes.valor AS estado_requerimiento,
                    q.created_at, q.updated_at, u.full_name AS creado_por
             FROM red_maestra_requerimiento q
             LEFT JOIN red_maestra_opcion oes ON oes.id = q.estado_requerimiento_id
             LEFT JOIN users u ON u.id = q.creado_por
             WHERE q.users_company_id = ?
             ORDER BY q.fecha_envio IS NULL, q.fecha_envio DESC, q.id DESC`,
            [usersCompanyId]
        );
        return rows;
    }

    /** Todos los requerimientos, para la hoja "Requerimientos" de la descarga. */
    static async getTodosRequerimientos() {
        const [rows] = await db.query(
            `SELECT q.users_company_id, uc.numero_identificacion AS cedula, ${NOMBRE_RM} AS nombre, rm.cedula_rm, rm.nombre_rm,
                    q.numero, DATE_FORMAT(q.fecha_envio, '%Y-%m-%d') AS fecha_envio, q.fecha_envio_texto,
                    q.observacion, oes.valor AS estado_requerimiento
             FROM red_maestra_requerimiento q
             JOIN users_company uc ON uc.id = q.users_company_id
             LEFT JOIN red_maestra rm ON rm.users_company_id = uc.id
             LEFT JOIN red_maestra_opcion oes ON oes.id = q.estado_requerimiento_id
             ORDER BY uc.primer_apellido, uc.primer_nombre, q.fecha_envio DESC, q.id DESC`
        );
        return rows;
    }

    /** Cédula, tipo de documento, nombre y si es vigente de Claro de TODOS los empleados (para resolver el cargue). */
    static async getEmpleadosParaCargue() {
        const [rows] = await db.query(
            `SELECT uc.id, uc.numero_identificacion AS cedula, ti.codigo AS tipo_documento, ${NOMBRE_RM} AS nombre,
                    uc.numero_identificacion_secundaria AS cedula_secundaria,
                    ${ES_CLARO_VIGENTE} AS es_claro_vigente
             ${FROM_EMPLEADO}`,
            PARAMS_CLARO_VIGENTE
        );
        return rows.map((r) => ({ ...r, es_claro_vigente: Boolean(r.es_claro_vigente) }));
    }

    static async existeEmpleado(usersCompanyId) {
        const [rows] = await db.query('SELECT id FROM users_company WHERE id = ?', [usersCompanyId]);
        return rows.length > 0;
    }

    // ── Nuevos ingresos y retiros (§53) ──────────────────────────────────────────────────────

    /**
     * Nuevos ingresos (§74.2): agentes VIGENTES de Claro cuyo ingreso todavía no está hecho en la RM (falta acción o
     * en trámite), sin importar cuándo se registraron; al quedar en ACTIVO RM pasan a la pestaña Red Maestra.
     * desdeUtc/hastaUtc (opcionales) acotan por cuándo RRHH registró la ficha.
     */
    static async ingresos({ desdeUtc = null, hastaUtc = null } = {}) {
        const [rows] = await db.query(
            `SELECT uc.id, uc.numero_identificacion AS cedula, ti.codigo AS tipo_documento, ${NOMBRE_RM} AS nombre,
                    uc.usuario_ssff, cam.nombre AS campania, cc.nombre AS centro_costo, car.nombre AS cargo,
                    esc.nombre AS estado_contrato, DATE_FORMAT(c.fecha_ingreso, '%Y-%m-%d') AS fecha_ingreso,
                    uc.created_at AS registrado_en,
                    oer.valor AS estado_rm, rm.campania_rm, rm.novedades,
                    (SELECT COUNT(*) FROM red_maestra_requerimiento q WHERE q.users_company_id = uc.id) AS total_requerimientos,
                    ${TEXTOS_GESTION}
             ${FROM_EMPLEADO}
             LEFT JOIN red_maestra rm ON rm.users_company_id = uc.id
             LEFT JOIN red_maestra_opcion oer ON oer.id = rm.estado_rm_id
             WHERE ${ES_CLARO_VIGENTE}
               AND (? IS NULL OR uc.created_at >= ?) AND (? IS NULL OR uc.created_at < ?)
             ORDER BY uc.created_at DESC, uc.id DESC`,
            [...PARAMS_CLARO_VIGENTE, desdeUtc, desdeUtc, hastaUtc, hastaUtc]
        );
        // Solo agentes (cargo de agente/asesor): coordinadores, backoffice y otros cargos no son nuevos ingresos de
        // la Red Maestra (§73.8).
        const agentes = rows.map((r) => ({ ...r, tipo_personal: tipoPersonal(r.cargo) })).filter((r) => r.tipo_personal === 'agente');
        // Acción en la RM del ingreso (§74): hecha con ACTIVO RM o el requerimiento de ingreso finalizado.
        const reqs = await this._requerimientosDe(agentes.map((r) => r.id));
        return agentes.map((r) => {
            const q = reqDelMovimiento(reqs.get(r.id), 'ingreso', null);
            const gestion = gestionDe(r);
            const calculada = accionRM({ tipo: 'ingreso', estado_rm: r.estado_rm, requerimiento: q?.numero,
                observacion: q?.observacion, estado_rq: q?.estado_requerimiento });
            return {
                ...sinApoyo(r),
                req_numero: q?.numero ?? null,
                req_estado: q?.estado_requerimiento ?? null,
                gestion_rm: gestion,
                hecho: calculada === 'hecha',
                // Pymes y NUNCA / FRAUDE mandan sobre la acción calculada (§74.6): no quedan como "falta".
                accion_rm: gestion || calculada
            };
        // El ingreso ya hecho (ACTIVO RM) sale de la lista, también el de Pymes.
        }).filter((r) => !r.hecho).map(({ hecho: _h, ...r }) => r);
    }

    /** Requerimientos de varias fichas, el más reciente primero: Map users_company_id → [requerimientos]. */
    static async _requerimientosDe(ids) {
        const mapa = new Map();
        if (!ids.length) return mapa;
        const [rows] = await db.query(
            `SELECT q.users_company_id, q.numero, DATE_FORMAT(q.fecha_envio, '%Y-%m-%d') AS fecha_envio, q.fecha_envio_texto,
                    q.observacion, oes.valor AS estado_requerimiento
             FROM red_maestra_requerimiento q
             LEFT JOIN red_maestra_opcion oes ON oes.id = q.estado_requerimiento_id
             WHERE q.users_company_id IN (?)
             ORDER BY q.fecha_envio IS NULL, q.fecha_envio DESC, q.id DESC`,
            [ids]
        );
        for (const r of rows) {
            if (!mapa.has(r.users_company_id)) mapa.set(r.users_company_id, []);
            mapa.get(r.users_company_id).push(r);
        }
        return mapa;
    }

    /**
     * Filas del Excel de bajas (§74) de unos retirados: por la ficha enlazada en el cargue o por la cédula (con o sin
     * el prefijo 600 del PPT), por si la ficha se creó después del cargue. Map users_company_id → [filas].
     */
    static async _bajasExcelDe(retirados) {
        const mapa = new Map();
        if (!retirados.length) return mapa;
        const sinPrefijo = (c) => String(c || '').replace(/^600(?=\d{7}$)/, '');
        const cedulas = [...new Set(retirados.flatMap((r) => [String(r.cedula || ''), sinPrefijo(r.cedula)]).filter(Boolean))];
        const [rows] = await db.query(
            `SELECT id, users_company_id, cedula, estado_rm, requerimiento, DATE_FORMAT(fecha_envio, '%Y-%m-%d') AS fecha_envio,
                    fecha_envio_texto, observacion, estado_rq, novedades, campania
             FROM red_maestra_baja
             WHERE users_company_id IN (?) OR cedula IN (?)
             ORDER BY fecha_envio IS NULL, fecha_envio DESC, fila DESC`,
            [retirados.map((r) => r.id), cedulas]
        );
        for (const r of retirados) {
            const propias = new Set([String(r.cedula || ''), sinPrefijo(r.cedula)]);
            mapa.set(r.id, rows.filter((b) => b.users_company_id === r.id || (!b.users_company_id && propias.has(b.cedula))));
        }
        return mapa;
    }

    /**
     * Acción en la RM de cada retiro (§74): la más avanzada entre la RM del Gestor (estado RM y requerimiento de
     * retiro) y las filas del Excel de bajas de esa persona enviadas desde su ingreso. Devuelve las filas con
     * accion_rm, fuente_accion ('excel' | 'rm' | null) y el requerimiento que se muestra.
     */
    static async _conAccionRetiro(rows) {
        const [reqs, bajas] = await Promise.all([this._requerimientosDe(rows.map((r) => r.id)), this._bajasExcelDe(rows)]);
        return rows.map((r) => {
            const q = reqDelMovimiento(reqs.get(r.id), 'retiro', r.fecha_ingreso);
            const accionRm = accionRM({ tipo: 'retiro', estado_rm: r.estado_rm, requerimiento: q?.numero,
                observacion: q?.observacion, estado_rq: q?.estado_requerimiento });
            const delExcel = (bajas.get(r.id) || []).filter((b) => !r.fecha_ingreso || !b.fecha_envio || b.fecha_envio >= r.fecha_ingreso)
                .map((b) => ({ ...b, accion: accionRM({ tipo: 'retiro', ...b }) }));
            // La fecha de retiro en la RM (del jefe, del admin o del Excel de bajas, §74.1) es al menos "en trámite".
            const calculada = mejorAccion(accionRm, ...delExcel.map((b) => b.accion), r.fecha_retiro_rm ? 'en_tramite' : 'falta');
            // Pymes = escalado a especialista y NUNCA / FRAUDE = no se gestiona, también con lo que diga el Excel (§74.6).
            const gestion = gestionDe(r, ...(bajas.get(r.id) || []).flatMap((b) => [b.novedades, b.observacion]))
                || gestionRM({ campanias: (bajas.get(r.id) || []).map((b) => b.campania) });
            const accion = gestion || calculada;
            // Lo que se muestra: la fila del Excel que dio la acción, si la hay; si no, el requerimiento de la RM.
            const excel = delExcel.find((b) => b.accion === calculada) || null;
            const usarExcel = excel && (calculada !== accionRm || !q);
            return {
                ...sinApoyo(r),
                gestion_rm: gestion,
                accion_rm: accion,
                // §74.8: el retiro pasa de Retiros a Bajas solo con su requerimiento de retiro FINALIZADA (en la RM o
                // en el Excel de bajas), sin importar el mes.
                finalizado: calculada === 'hecha',
                // Lo que no se gestiona en la RM no queda pendiente de la fecha de retiro (§74.6).
                pendiente: r.pendiente && !gestion,
                fuente_accion: usarExcel ? 'excel' : (q || r.estado_rm ? 'rm' : null),
                estado_rm_excel: excel?.estado_rm ?? null,
                req_numero: usarExcel ? excel.requerimiento : (q?.numero ?? null),
                req_fecha_envio: usarExcel ? (excel.fecha_envio || excel.fecha_envio_texto) : (q?.fecha_envio || q?.fecha_envio_texto || null),
                req_observacion: usarExcel ? excel.observacion : (q?.observacion ?? null),
                req_estado: usarExcel ? excel.estado_rq : (q?.estado_requerimiento ?? null)
            };
        });
    }

    /** Retirados de Claro (el retiro es de su contrato más reciente) con su fecha de retiro en la RM. */
    static async retiros({ desde, hasta, conAccion = true } = {}) {
        // Misma regla que Equipo → Retiros de los jefes (retiroEquipoRepository): un retiro de Claro en el contrato
        // más reciente, sin exigir que el contrato esté en 'retirado'. Si no, una fecha que puso el jefe podía no
        // salir aquí (§64).
        // Todas las campañas de Claro (§122.3); solo las de T&T quedan pendientes (aplica_fecha_rm, §122).
        const condiciones = ['UPPER(TRIM(cl.nombre)) = ?'];
        const params = [CLIENTE_RM];
        if (desde) { condiciones.push('rt.fecha_retiro >= ?'); params.push(desde); }
        if (hasta) { condiciones.push('rt.fecha_retiro <= ?'); params.push(hasta); }
        const [rows] = await db.query(
            `SELECT uc.id, uc.numero_identificacion AS cedula, ti.codigo AS tipo_documento, ${NOMBRE_RM} AS nombre,
                    uc.usuario_ssff, cam.nombre AS campania, cc.nombre AS centro_costo, car.nombre AS cargo,
                    DATE_FORMAT(c.fecha_ingreso, '%Y-%m-%d') AS fecha_ingreso,
                    DATE_FORMAT(rt.fecha_retiro, '%Y-%m-%d') AS fecha_retiro, tr.nombre AS tipo_retiro,
                    rt.created_at AS retiro_registrado_en,
                    ji.nombre_propio AS jefe_inmediato, ja.nombre_propio AS jefe_area,
                    oer.valor AS estado_rm,
                    DATE_FORMAT(rm.fecha_retiro_rm, '%Y-%m-%d') AS fecha_retiro_rm, rm.retiro_rm_registrado_en,
                    COALESCE(rmf.nombre_propio, rmu.full_name) AS retiro_rm_registrado_por,
                    -- La puso un jefe desde su portal (Equipo → Retiros) y no el admin: pestaña "Fechas de jefes" (§65).
                    (rm.fecha_retiro_rm IS NOT NULL AND rm.retiro_rm_por_users_company_id IS NOT NULL) AS registrado_por_jefe,
                    rm.retiro_rm_por_users_company_id AS retiro_rm_jefe_id,
                    rm.campania_rm, rm.novedades,
                    ${TEXTOS_GESTION}
             ${FROM_EMPLEADO}
             JOIN retiro rt ON rt.contrato_idcontrato = c.idcontrato
             LEFT JOIN tipo_retiro tr ON tr.idtipo_retiro = rt.tipo_retiro_idtipo_retiro
             LEFT JOIN users_company ji ON ji.id = c.jefe_inmediato_id
             LEFT JOIN users_company ja ON ja.id = c.jefe_area_id
             LEFT JOIN red_maestra rm ON rm.users_company_id = uc.id
             LEFT JOIN red_maestra_opcion oer ON oer.id = rm.estado_rm_id
             LEFT JOIN users_company rmf ON rmf.id = rm.retiro_rm_por_users_company_id
             LEFT JOIN users rmu ON rmu.id = rm.retiro_rm_por_user_id
             WHERE ${condiciones.join(' AND ')}
             -- Por cuándo RRHH registró el retiro, el más reciente primero (§122.3).
             ORDER BY rt.created_at DESC, rt.fecha_retiro DESC, uc.primer_apellido`,
            params
        );
        // Desde §74 la fecha de retiro en la RM solo queda pendiente para los retiros del mes en curso: los de meses
        // anteriores se cruzan con el Excel de bajas y ningún jefe les pone fecha.
        const inicioMes = inicioDeMes(fechaLaboral(new Date()));
        const filas = rows.map((r) => ({
            ...r,
            tipo_personal: tipoPersonal(r.cargo),
            mes_en_curso: r.fecha_retiro >= inicioMes,
            // Solo T&T registra la fecha de retiro en la RM (§122): los de otras campañas no quedan pendientes.
            aplica_fecha_rm: aplicaFechaRetiroRm(r.campania),
            pendiente: aplicaFechaRetiroRm(r.campania) && !r.fecha_retiro_rm && r.fecha_retiro >= inicioMes,
            registrado_por_jefe: !!r.registrado_por_jefe
        }));
        if (conAccion) return this._conAccionRetiro(filas);
        return filas.map((r) => {
            const gestion = gestionDe(r);
            return { ...sinApoyo(r), gestion_rm: gestion, pendiente: r.pendiente && !gestion };
        });
    }

    /**
     * El retiro se queda en la pestaña Retiros (§74.8): agente de Claro cuyo requerimiento de retiro todavía no está
     * FINALIZADA, de cualquier mes. Quien no se gestiona (NUNCA / FRAUDE) no espera: va a Bajas como histórico.
     */
    static sigueEnRetiros(r) {
        return r.tipo_personal === 'agente' && !r.finalizado && r.gestion_rm !== 'no_gestionable';
    }

    /** Retiro de Claro de su contrato más reciente, o null (para que el admin registre la fecha RM). */
    static async getRetiroClaro(usersCompanyId) {
        const [rows] = await db.query(
            `SELECT uc.id, c.fecha_ingreso, rt.fecha_retiro
             ${FROM_EMPLEADO}
             JOIN retiro rt ON rt.contrato_idcontrato = c.idcontrato
             WHERE uc.id = ? AND UPPER(TRIM(cl.nombre)) = ?`,
            [usersCompanyId, CLIENTE_RM]
        );
        return rows[0] || null;
    }

    /** Fecha del retiro en la RM registrada por el admin (null la borra). */
    static async guardarFechaRetiroRm(usersCompanyId, fecha, userId) {
        await db.query(
            `INSERT INTO red_maestra (users_company_id, fecha_retiro_rm, retiro_rm_por_users_company_id, retiro_rm_por_user_id, retiro_rm_registrado_en)
             VALUES (?, ?, NULL, ?, IF(? IS NULL, NULL, NOW()))
             ON DUPLICATE KEY UPDATE
                fecha_retiro_rm = VALUES(fecha_retiro_rm),
                retiro_rm_por_users_company_id = NULL,
                retiro_rm_por_user_id = VALUES(retiro_rm_por_user_id),
                retiro_rm_registrado_en = VALUES(retiro_rm_registrado_en)`,
            [usersCompanyId, fecha, fecha ? userId : null, fecha]
        );
    }

    // ── Bajas: el histórico del Excel de bajas (§74, migración 119) ────────────────────────────

    /** Último cargue del Excel de bajas (archivo, filas, quién y cuándo), o null. */
    static async ultimoCargueBajas() {
        const [rows] = await db.query(
            `SELECT k.id, k.archivo, k.filas, k.enlazadas, k.cargado_en, u.full_name AS cargado_por
             FROM red_maestra_baja_cargue k
             LEFT JOIN users u ON u.id = k.cargado_por
             ORDER BY k.id DESC LIMIT 1`
        );
        return rows[0] || null;
    }

    /**
     * Pestaña Bajas: las filas del último Excel de bajas tal cual, con su acción en la RM según el Excel, y los
     * retiros de Claro con su requerimiento de retiro FINALIZADA que no vienen en el Excel (origen 'gestor').
     * Desde §74.8 el retiro que todavía no está finalizado se queda en la pestaña Retiros, de cualquier mes, y sus
     * filas del Excel no salen aquí hasta que se finalice. Quien no se gestiona (NUNCA / FRAUDE, §74.6) va directo
     * a Bajas, porque nadie lo va a finalizar.
     */
    static async bajas() {
        const [cargue, [filasExcel], retiros] = await Promise.all([
            this.ultimoCargueBajas(),
            db.query(
                `SELECT b.id, b.fila, b.cedula, b.users_company_id, b.nombre, b.cargo, b.campania, b.novedades, b.estado,
                        b.estado_real_rm, b.estado_rm, b.requerimiento, DATE_FORMAT(b.fecha_envio, '%Y-%m-%d') AS fecha_envio,
                        b.fecha_envio_texto, b.observacion, b.estado_rq
                 FROM red_maestra_baja b
                 ORDER BY b.fecha_envio IS NULL, b.fecha_envio DESC, b.fila DESC`
            ),
            this.retiros({})
        ]);
        const retiroDe = new Map(retiros.map((r) => [r.id, r]));
        // Retirados que siguen en la pestaña Retiros (§74.8): sus filas del Excel esperan a que se finalice.
        const enRetiros = new Set(retiros.filter(RedMaestra.sigueEnRetiros).map((r) => r.id));
        const excel = filasExcel.filter((b) => !enRetiros.has(b.users_company_id)).map((b) => {
            const rt = b.users_company_id ? retiroDe.get(b.users_company_id) : null;
            return {
                ...b,
                origen: 'excel',
                // Sin ficha en RRHH es solo histórico: no se le agrega nada más en la RM (§74.5). Con ficha, Pymes y
                // NUNCA / FRAUDE mandan sobre la acción (§74.6), por la fila del Excel o por la persona.
                accion_rm: b.users_company_id
                    ? (rt?.gestion_rm || gestionRM({ campanias: [b.campania], textos: [b.novedades, b.observacion] })
                        || accionRM({ tipo: 'retiro', ...b }))
                    : 'historico',
                fecha_retiro: rt?.fecha_retiro ?? null,
                campania_gestor: rt?.campania ?? null
            };
        });
        const enExcel = new Set(excel.map((b) => b.users_company_id).filter(Boolean));
        const cedulasExcel = new Set(excel.map((b) => b.cedula));
        const sinPrefijo = (c) => String(c || '').replace(/^600(?=\d{7}$)/, '');
        const delGestor = retiros
            // Desde §74.8, solo los finalizados (o los que no se gestionan), de cualquier mes.
            .filter((r) => r.tipo_personal === 'agente' && !RedMaestra.sigueEnRetiros(r) && !enExcel.has(r.id)
                && !cedulasExcel.has(String(r.cedula)) && !cedulasExcel.has(sinPrefijo(r.cedula)))
            .map((r) => ({
                id: `g${r.id}`,
                origen: 'gestor',
                users_company_id: r.id,
                cedula: r.cedula,
                nombre: r.nombre,
                cargo: r.cargo,
                campania: r.campania,
                estado: 'RETIRADO',
                estado_rm: r.estado_rm_excel || r.estado_rm,
                requerimiento: r.req_numero,
                fecha_envio: /^\d{4}-\d{2}-\d{2}$/.test(r.req_fecha_envio || '') ? r.req_fecha_envio : null,
                fecha_envio_texto: /^\d{4}-\d{2}-\d{2}$/.test(r.req_fecha_envio || '') ? null : r.req_fecha_envio,
                observacion: r.req_observacion,
                estado_rq: r.req_estado,
                accion_rm: r.accion_rm,
                fecha_retiro: r.fecha_retiro,
                campania_gestor: r.campania
            }));
        return { cargue, filas: [...delGestor, ...excel] };
    }

    /**
     * Cargue del Excel de bajas: reemplaza todas las filas por las del archivo (la pestaña queda al día según el
     * Excel). `filas` ya trae users_company_id (o null) resuelto por el controller. Devuelve el resumen.
     */
    static async aplicarCargueBajas(filas, { archivo, userId, fechasRetiroRm = [] }) {
        const conn = await db.getConnection();
        try {
            await conn.beginTransaction();
            const enlazadas = filas.filter((f) => f.users_company_id).length;
            const [k] = await conn.query(
                'INSERT INTO red_maestra_baja_cargue (archivo, filas, enlazadas, cargado_por) VALUES (?, ?, ?, ?)',
                [archivo || null, filas.length, enlazadas, userId || null]
            );
            await conn.query('DELETE FROM red_maestra_baja WHERE cargue_id <> ?', [k.insertId]);
            const COLS = ['fila', 'cedula', 'users_company_id', 'nombre', 'cargo', 'campania', 'novedades', 'estado',
                'estado_real_rm', 'estado_rm', 'requerimiento', 'fecha_envio', 'fecha_envio_texto', 'observacion', 'estado_rq'];
            for (let i = 0; i < filas.length; i += 500) {
                const lote = filas.slice(i, i + 500).map((f) => [k.insertId, ...COLS.map((c) => f[c] ?? null)]);
                await conn.query(`INSERT INTO red_maestra_baja (cargue_id, ${COLS.join(', ')}) VALUES ?`, [lote]);
            }
            // FECHA DE ENVIO del Excel = fecha de retiro en la RM (§74.1): se registra a quien no la tiene, a nombre de
            // quien cargó el Excel. COALESCE va de último para no pisar la que ya puso el jefe o el admin.
            let fechasRegistradas = 0;
            for (const { users_company_id: id, fecha } of fechasRetiroRm) {
                const [res] = await conn.query(
                    `INSERT INTO red_maestra (users_company_id, fecha_retiro_rm, retiro_rm_por_user_id, retiro_rm_registrado_en)
                     VALUES (?, ?, ?, NOW())
                     ON DUPLICATE KEY UPDATE
                        retiro_rm_por_user_id = IF(fecha_retiro_rm IS NULL, VALUES(retiro_rm_por_user_id), retiro_rm_por_user_id),
                        retiro_rm_por_users_company_id = IF(fecha_retiro_rm IS NULL, NULL, retiro_rm_por_users_company_id),
                        retiro_rm_registrado_en = IF(fecha_retiro_rm IS NULL, VALUES(retiro_rm_registrado_en), retiro_rm_registrado_en),
                        fecha_retiro_rm = COALESCE(fecha_retiro_rm, VALUES(fecha_retiro_rm))`,
                    [id, fecha, userId || null]
                );
                if (res.affectedRows) fechasRegistradas++;
            }
            await conn.commit();
            return { cargue_id: k.insertId, filas: filas.length, enlazadas, fechas_retiro_rm: fechasRegistradas };
        } catch (error) {
            await conn.rollback();
            throw error;
        } finally {
            conn.release();
        }
    }

    // ── Listas ────────────────────────────────────────────────────────────────────────────────

    static async getOpciones({ soloActivas = false } = {}) {
        const [rows] = await db.query(
            `SELECT o.id, o.campo, o.valor, o.orden, o.activo,
                    (SELECT COUNT(*) FROM red_maestra r WHERE r.cargo_rm_id = o.id OR r.estado_rm_id = o.id)
                  + (SELECT COUNT(*) FROM red_maestra_requerimiento q WHERE q.observacion_id = o.id OR q.estado_requerimiento_id = o.id) AS usos
             FROM red_maestra_opcion o
             ${soloActivas ? 'WHERE o.activo = 1' : ''}
             ORDER BY o.campo, o.orden, o.valor`
        );
        return rows.map((o) => ({ ...o, activo: Boolean(o.activo) }));
    }

    static async getOpcion(id) {
        const [rows] = await db.query('SELECT id, campo, valor, orden, activo FROM red_maestra_opcion WHERE id = ?', [id]);
        return rows[0] || null;
    }

    static async buscarOpcionPorValor(campo, valor, excluirId = null) {
        const [rows] = await db.query(
            `SELECT id FROM red_maestra_opcion WHERE campo = ? AND UPPER(TRIM(valor)) = UPPER(TRIM(?))
             ${excluirId ? 'AND id <> ?' : ''}`,
            excluirId ? [campo, valor, excluirId] : [campo, valor]
        );
        return rows[0] || null;
    }

    static async crearOpcion({ campo, valor }, conn = db) {
        const [[{ siguiente }]] = await conn.query(
            'SELECT COALESCE(MAX(orden), 0) + 1 AS siguiente FROM red_maestra_opcion WHERE campo = ?',
            [campo]
        );
        const [res] = await conn.query(
            'INSERT INTO red_maestra_opcion (campo, valor, orden) VALUES (?, ?, ?)',
            [campo, valor, siguiente]
        );
        return res.insertId;
    }

    static async actualizarOpcion(id, { valor, activo }) {
        const sets = [];
        const params = [];
        if (valor !== undefined) { sets.push('valor = ?'); params.push(valor); }
        if (activo !== undefined) { sets.push('activo = ?'); params.push(activo ? 1 : 0); }
        if (!sets.length) return;
        await db.query(`UPDATE red_maestra_opcion SET ${sets.join(', ')} WHERE id = ?`, [...params, id]);
    }

    /**
     * Comprueba que cada id de lista pertenezca a su campo. Devuelve el primer campo inválido o null.
     * @param valores { campo: id|null }
     */
    static async validarOpciones(valores) {
        const pares = Object.entries(valores).filter(([, id]) => id !== null && id !== undefined);
        if (!pares.length) return null;
        const [rows] = await db.query(
            'SELECT id, campo FROM red_maestra_opcion WHERE id IN (?)',
            [pares.map(([, id]) => id)]
        );
        const campoDe = new Map(rows.map((r) => [r.id, r.campo]));
        const invalido = pares.find(([campo, id]) => campoDe.get(Number(id)) !== campo);
        return invalido ? invalido[0] : null;
    }

    // ── Ficha y requerimientos ───────────────────────────────────────────────────────────────

    /**
     * Guarda la ficha RM tal cual (un campo vacío se borra). Sede, campaña y estado agente de la RM se editan
     * aquí; la cédula y el nombre de la RM solo los pone el cargue (§73).
     */
    static async guardarFicha(usersCompanyId, data, userId) {
        await db.query(
            `INSERT INTO red_maestra (users_company_id, sede_rm, campania_rm, estado_agente_rm, novedades, cargo_rm_id, estado_rm_id, actualizado_por)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE sede_rm = VALUES(sede_rm), campania_rm = VALUES(campania_rm),
                estado_agente_rm = VALUES(estado_agente_rm), novedades = VALUES(novedades),
                cargo_rm_id = VALUES(cargo_rm_id), estado_rm_id = VALUES(estado_rm_id), actualizado_por = VALUES(actualizado_por)`,
            [usersCompanyId, data.sede_rm, data.campania_rm, data.estado_agente_rm, data.novedades,
                data.cargo_rm_id, data.estado_rm_id, userId]
        );
    }

    static async getRequerimiento(id) {
        const [rows] = await db.query('SELECT * FROM red_maestra_requerimiento WHERE id = ?', [id]);
        return rows[0] || null;
    }

    static async buscarRequerimiento(usersCompanyId, numero, excluirId = null) {
        const [rows] = await db.query(
            `SELECT id FROM red_maestra_requerimiento WHERE users_company_id = ? AND numero = ?
             ${excluirId ? 'AND id <> ?' : ''}`,
            excluirId ? [usersCompanyId, numero, excluirId] : [usersCompanyId, numero]
        );
        return rows[0] || null;
    }

    static async crearRequerimiento(usersCompanyId, data, userId) {
        const [res] = await db.query(
            `INSERT INTO red_maestra_requerimiento
                (users_company_id, numero, fecha_envio, observacion, estado_requerimiento_id, creado_por)
             VALUES (?, ?, ?, ?, ?, ?)`,
            [usersCompanyId, data.numero, data.fecha_envio, data.observacion, data.estado_requerimiento_id, userId]
        );
        return res.insertId;
    }

    static async actualizarRequerimiento(id, data) {
        await db.query(
            // Una fecha real reemplaza el texto que traía la plantilla en FECHA DE ENVIO (§73).
            `UPDATE red_maestra_requerimiento
             SET numero = ?, fecha_envio = ?, fecha_envio_texto = IF(? IS NULL, fecha_envio_texto, NULL),
                 observacion = ?, estado_requerimiento_id = ?
             WHERE id = ?`,
            [data.numero, data.fecha_envio, data.fecha_envio, data.observacion, data.estado_requerimiento_id, id]
        );
    }

    static async eliminarRequerimiento(id) {
        await db.query('DELETE FROM red_maestra_requerimiento WHERE id = ?', [id]);
    }

    // ── Cargue masivo ────────────────────────────────────────────────────────────────────────

    /**
     * Aplica las filas resueltas (utils/redMaestra.resolverFilas) en una sola transacción.
     * Una celda vacía NO borra lo que ya hay: el cargue solo agrega o reemplaza.
     * Los valores que no existían en las listas se crean primero.
     */
    static async aplicarCargue(filas, opcionesNuevas, userId) {
        const conn = await db.getConnection();
        try {
            await conn.beginTransaction();

            const idNuevo = new Map(); // campo|VALOR → id
            for (const o of opcionesNuevas) {
                const [existe] = await conn.query(
                    'SELECT id FROM red_maestra_opcion WHERE campo = ? AND UPPER(TRIM(valor)) = UPPER(TRIM(?))',
                    [o.campo, o.valor]
                );
                idNuevo.set(`${o.campo}|${o.valor}`, existe[0] ? existe[0].id : await this.crearOpcion(o, conn));
            }
            const idDe = (campo, ref) => {
                if (!ref) return null;
                return ref.id ?? idNuevo.get(`${campo}|${ref.nuevo}`) ?? null;
            };

            let fichas = 0;
            let requerimientos = 0;
            for (const f of filas) {
                // Lo de la plantilla tal cual (§73): cédula, nombre, sede, campaña y estado agente de la RM.
                const ficha = [f.cedula, f.nombre, f.sede, f.campania, f.estado_agente,
                    f.novedades, idDe('cargo_rm', f.ids.cargo_rm), idDe('estado_rm', f.ids.estado_rm)];
                if (ficha.some((v) => v !== null)) {
                    await conn.query(
                        `INSERT INTO red_maestra (users_company_id, cedula_rm, nombre_rm, sede_rm, campania_rm, estado_agente_rm,
                                                  novedades, cargo_rm_id, estado_rm_id, actualizado_por)
                         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                         ON DUPLICATE KEY UPDATE
                            cedula_rm = COALESCE(VALUES(cedula_rm), cedula_rm),
                            nombre_rm = COALESCE(VALUES(nombre_rm), nombre_rm),
                            sede_rm = COALESCE(VALUES(sede_rm), sede_rm),
                            campania_rm = COALESCE(VALUES(campania_rm), campania_rm),
                            estado_agente_rm = COALESCE(VALUES(estado_agente_rm), estado_agente_rm),
                            novedades = COALESCE(VALUES(novedades), novedades),
                            cargo_rm_id = COALESCE(VALUES(cargo_rm_id), cargo_rm_id),
                            estado_rm_id = COALESCE(VALUES(estado_rm_id), estado_rm_id),
                            actualizado_por = VALUES(actualizado_por)`,
                        [f.users_company_id, ...ficha, userId]
                    );
                    fichas++;
                }
                if (tieneRequerimiento(f)) {
                    // FECHA DE ENVIO que no es fecha ("PENDIENTE") se guarda como texto.
                    const fechaTexto = f.fecha_envio ? null : f.fecha_envio_texto;
                    const valores = [f.fecha_envio, fechaTexto,
                        f.observacion, idDe('estado_requerimiento', f.ids.estado_requerimiento)];
                    // Sin número no aplica la UNIQUE (empleado, número): se reusa el requerimiento sin número del
                    // empleado para que recargar el archivo no lo duplique.
                    const [[sinNumero]] = f.requerimiento ? [[null]] : await conn.query(
                        'SELECT id FROM red_maestra_requerimiento WHERE users_company_id = ? AND numero IS NULL ORDER BY id LIMIT 1',
                        [f.users_company_id]
                    );
                    if (sinNumero) {
                        await conn.query(
                            `UPDATE red_maestra_requerimiento
                             SET fecha_envio = COALESCE(?, fecha_envio),
                                 fecha_envio_texto = IF(? IS NOT NULL, NULL, COALESCE(?, fecha_envio_texto)),
                                 observacion = COALESCE(?, observacion),
                                 estado_requerimiento_id = COALESCE(?, estado_requerimiento_id)
                             WHERE id = ?`,
                            [valores[0], valores[0], valores[1], valores[2], valores[3], sinNumero.id]
                        );
                    } else {
                        await conn.query(
                            `INSERT INTO red_maestra_requerimiento
                                (users_company_id, numero, fecha_envio, fecha_envio_texto, observacion, estado_requerimiento_id, creado_por)
                             VALUES (?, ?, ?, ?, ?, ?, ?)
                             ON DUPLICATE KEY UPDATE
                                fecha_envio = COALESCE(VALUES(fecha_envio), fecha_envio),
                                fecha_envio_texto = IF(VALUES(fecha_envio) IS NOT NULL, NULL, COALESCE(VALUES(fecha_envio_texto), fecha_envio_texto)),
                                observacion = COALESCE(VALUES(observacion), observacion),
                                estado_requerimiento_id = COALESCE(VALUES(estado_requerimiento_id), estado_requerimiento_id)`,
                            [f.users_company_id, f.requerimiento, ...valores, userId]
                        );
                    }
                    requerimientos++;
                }
            }

            await conn.commit();
            return { fichas, requerimientos, opciones_creadas: opcionesNuevas.length };
        } catch (error) {
            await conn.rollback();
            throw error;
        } finally {
            conn.release();
        }
    }
}

RedMaestra.CAMPOS_OPCION = CAMPOS_OPCION;

module.exports = RedMaestra;
