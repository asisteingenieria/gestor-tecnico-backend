const db = require('../config/db');
const aplicarTraspaso = require('../utils/aplicarTraspaso');
const CuentaEmpleado = require('./CuentaEmpleado');
const pantallaGrisService = require('../services/asistencia/pantallaGrisService');
const { carpetaExpediente } = require('../utils/expedientes');
const { crearEstructura } = require('../utils/expedienteDisco');

const SELECT_EMPLEADO = `
    SELECT
        uc.*,
        ti.nombre AS tipo_identificacion_nombre,
        ti.codigo AS tipo_identificacion_codigo,
        ec.nombre AS estado_civil_nombre,
        gs.nombre AS grupo_sanguineo_nombre,
        g.nombre  AS genero_nombre,
        cn.nombre AS ciudad_nacimiento_nombre,
        cex.nombre AS ciudad_expedicion_nombre,
        CONCAT_WS(' ', uc.primer_nombre, uc.segundo_nombre, uc.primer_apellido, uc.segundo_apellido) AS nombre_completo,
        (SELECT COUNT(*) FROM activos a WHERE a.agente_id = uc.id) AS total_activos,
        -- Cuántos de los dos documentos obligatorios tiene (0-2): el PDF de la 088 o, desde la 097, archivos en
        -- su carpeta del expediente (2.DOCUMENTOS / 3.CONTRATO). Lo usa el filtro "Documentos" del listado.
        ((EXISTS(SELECT 1 FROM empleado_documento ed WHERE ed.users_company_id = uc.id AND ed.tipo = 'documentacion_empleado')
            OR EXISTS(SELECT 1 FROM empleado_archivo ea WHERE ea.users_company_id = uc.id AND ea.categoria = 'documentos'))
         + (EXISTS(SELECT 1 FROM empleado_documento ed WHERE ed.users_company_id = uc.id AND ed.tipo = 'contrato_anexos')
            OR EXISTS(SELECT 1 FROM empleado_archivo ea WHERE ea.users_company_id = uc.id AND ea.categoria = 'contrato'))) AS documentos_cargados,
        c.idcontrato,
        c.fecha_ingreso,
        c.jefe_inmediato_id,
        c.jefe_area_id,
        c.director_area_id,
        r.fecha_retiro,
        r.created_at AS retiro_registrado_en, -- cuándo RRHH pasó la ficha a retirado ("Fecha de registro" de los retirados)
        cam.nombre  AS campania_nombre,
        car.nombre  AS cargo_nombre,
        ar.nombre   AS area_nombre,
        cco.nombre  AS centro_costo_nombre, -- Excel de la consulta del admin (recursoshumanos §72)
        tc.nombre   AS tipo_contrato_nombre,
        esc.nombre  AS estado_contrato_nombre,
        hs.salario  AS salario,
        CONCAT_WS(' ', ana.primer_nombre, ana.segundo_nombre, ana.primer_apellido, ana.segundo_apellido) AS analista_encargado_nombre
    FROM users_company uc
    JOIN tipo_identificacion ti ON uc.tipo_identificacion_idtipo_identificacion = ti.idtipo_identificacion
    LEFT JOIN estado_civil    ec  ON uc.estado_civil_idestado_civil = ec.idestado_civil
    LEFT JOIN grupo_sanguineo gs  ON uc.grupo_sanguineo_idgrupo_sanguineo = gs.idgrupo_sanguineo
    LEFT JOIN genero          g   ON uc.genero_idgenero = g.idgenero
    LEFT JOIN ciudad          cn  ON uc.ciudad_nacimiento_id = cn.idciudad
    LEFT JOIN ciudad          cex ON uc.ciudad_expedicion_id = cex.idciudad
    LEFT JOIN contrato c ON c.idcontrato = (
        SELECT MAX(c2.idcontrato) FROM contrato c2 WHERE c2.users_company_id = uc.id
    )
    LEFT JOIN campania        cam ON c.campania_idcampania = cam.idcampania
    LEFT JOIN cargo           car ON c.cargo_idcargo = car.idcargo
    LEFT JOIN area            ar  ON c.area_idarea = ar.idarea
    LEFT JOIN centro_costo    cco ON c.centro_costo_idcentro_costo = cco.idcentro_costo
    LEFT JOIN tipo_contrato   tc  ON c.tipo_contrato_idtipo_contrato = tc.idtipo_contrato
    LEFT JOIN estado_contrato esc ON c.estado_contrato_idestado_contrato = esc.idestado_contrato
    LEFT JOIN historial_salarial hs ON hs.contrato_idcontrato = c.idcontrato AND hs.fecha_vigencia_fin IS NULL
    LEFT JOIN users_company  ana ON c.analista_encargado_id = ana.id
    LEFT JOIN retiro          r   ON r.contrato_idcontrato = c.idcontrato
`;

// Mapea las claves del payload de seguridad social a su tipo en BD
const TIPOS_SEGURIDAD_SOCIAL = {
    eps_id: 'EPS',
    arl_id: 'ARL',
    afp_id: 'AFP',
    cesantias_id: 'CESANTIAS',
    caja_id: 'CAJA'
};

function val(x) {
    return x === undefined || x === null || x === '' ? null : x;
}

function nombrePropio(data) {
    return [data.primer_nombre, data.segundo_nombre, data.primer_apellido, data.segundo_apellido]
        .filter(Boolean)
        .join(' ');
}

function camposPersonales(data) {
    return [
        data.numero_identificacion, data.tipo_identificacion_id,
        val(data.numero_identificacion_secundaria), val(data.tipo_identificacion_secundaria_id),
        val(data.fecha_expedicion), val(data.ciudad_expedicion_id),
        data.primer_nombre, val(data.segundo_nombre), data.primer_apellido, val(data.segundo_apellido), nombrePropio(data),
        val(data.fecha_nacimiento), val(data.ciudad_nacimiento_id), data.numero_hijos ?? 0,
        val(data.estado_civil_id), val(data.grupo_sanguineo_id), val(data.genero_id),
        val(data.email), val(data.telefono), val(data.usuario_ssff), val(data.rut),
        data.declarante_renta ? 1 : 0, val(data.libreta_militar_numero)
    ];
}

async function clienteDeCampania(conn, campaniaId) {
    const [rows] = await conn.query('SELECT Cliente_idCliente FROM campania WHERE idcampania = ?', [campaniaId]);
    if (rows.length === 0) {
        const error = new Error('La campaña seleccionada no existe');
        error.status = 400; // dato inválido del cliente, no error del servidor
        throw error;
    }
    return rows[0].Cliente_idCliente;
}

async function estadoContratoActivo(conn) {
    const [rows] = await conn.query("SELECT idestado_contrato FROM estado_contrato WHERE nombre = 'activo'");
    if (rows.length === 0) throw new Error("No existe el estado de contrato 'activo' (ejecutar migración 035)");
    return rows[0].idestado_contrato;
}

async function insertarContrato(conn, ucId, contrato) {
    const clienteId = await clienteDeCampania(conn, contrato.campania_id);
    const estadoId = val(contrato.estado_contrato_id) || await estadoContratoActivo(conn);

    const [result] = await conn.query(
        `INSERT INTO contrato (
            users_company_id, Cliente_idCliente, campania_idcampania,
            area_idarea, centro_costo_idcentro_costo, cargo_idcargo, cargo_ssff,
            tipo_contrato_idtipo_contrato, modalidad_idmodalidad, oleada_idoleada,
            ciudad_idciudad, piso, estado_contrato_idestado_contrato,
            jefe_inmediato_id, jefe_area_id, director_area_id, analista_encargado_id,
            fecha_ingreso, fecha_fin_periodo_prueba, fecha_fin_contrato, observaciones,
            fecha_entrega_certificacion_laboral,
            empresa_id, clase_contrato_id, periodo_pago_id, clasificacion_dian_id,
            tipo_sena_id, tipo_cotizante_id, subtipo_cotizante_id, aplica_dotacion
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
            ucId, clienteId, contrato.campania_id,
            contrato.area_id, contrato.centro_costo_id, contrato.cargo_id, val(contrato.cargo_ssff),
            contrato.tipo_contrato_id, contrato.modalidad_id, contrato.oleada_id,
            contrato.ciudad_id, val(contrato.piso), estadoId,
            val(contrato.jefe_inmediato_id), val(contrato.jefe_area_id), val(contrato.director_area_id), val(contrato.analista_encargado_id),
            contrato.fecha_ingreso, val(contrato.fecha_fin_periodo_prueba),
            val(contrato.fecha_fin_contrato), val(contrato.observaciones),
            val(contrato.fecha_entrega_certificacion_laboral),
            val(contrato.empresa_id), val(contrato.clase_contrato_id), val(contrato.periodo_pago_id), val(contrato.clasificacion_dian_id),
            val(contrato.tipo_sena_id), val(contrato.tipo_cotizante_id), val(contrato.subtipo_cotizante_id),
            contrato.aplica_dotacion === false ? 0 : 1
        ]
    );
    return result.insertId;
}

async function insertarSalario(conn, contratoId, salario, fechaInicio) {
    await conn.query(
        `INSERT INTO historial_salarial (salario, bono_no_prestacional, bono_cafeteria, fecha_vigencia_inicio, contrato_idcontrato)
         VALUES (?, ?, ?, ?, ?)`,
        [salario.salario, salario.bono_no_prestacional ?? 0, salario.bono_cafeteria ?? 0, fechaInicio, contratoId]
    );
}

async function guardarSeguridadSocial(conn, ucId, seguridadSocial, fechaReferencia) {
    if (!seguridadSocial) return;

    for (const [clave, tipo] of Object.entries(TIPOS_SEGURIDAD_SOCIAL)) {
        const entidadId = val(seguridadSocial[clave]);
        if (!entidadId) continue;

        // Fecha de afiliación real del empleado (columna "Fecha Afil. X" del Excel de
        // nómina); si el formulario no la trae, se usa la fecha de referencia del
        // contrato como hasta ahora (comportamiento previo, sin romper el import masivo
        // ni datos ya cargados que no envían este campo).
        const fechaAfiliacion = val(seguridadSocial[`${clave.replace('_id', '')}_fecha_afiliacion`]) || fechaReferencia;

        const [actuales] = await conn.query(
            'SELECT idseguridad_social, entidad_seguridad_social_id, fecha_afiliacion FROM seguridad_social WHERE users_company_id = ? AND tipo = ? AND activa = 1',
            [ucId, tipo]
        );

        const tarifaArl = tipo === 'ARL' ? val(seguridadSocial.tarifa_arl) : null;
        const mismaEntidad = actuales.length > 0 && actuales[0].entidad_seguridad_social_id === Number(entidadId);
        const mismaFecha = actuales.length > 0 && String(actuales[0].fecha_afiliacion).substring(0, 10) === String(fechaAfiliacion).substring(0, 10);
        if (mismaEntidad && mismaFecha) continue;

        if (mismaEntidad) {
            // Solo cambió la fecha de afiliación (o la tarifa ARL): se actualiza en el
            // mismo registro, no es un traslado de entidad y no debe cerrar/abrir vigencia.
            await conn.query(
                'UPDATE seguridad_social SET fecha_afiliacion = ?, tarifa_arl = COALESCE(?, tarifa_arl), updated_at = CURRENT_TIMESTAMP WHERE idseguridad_social = ?',
                [fechaAfiliacion, tarifaArl, actuales[0].idseguridad_social]
            );
            continue;
        }

        if (actuales.length > 0) {
            await conn.query(
                'UPDATE seguridad_social SET activa = 0, fecha_fin = CURDATE() WHERE idseguridad_social = ?',
                [actuales[0].idseguridad_social]
            );
        }

        await conn.query(
            `INSERT INTO seguridad_social (tipo, fecha_afiliacion, tarifa_arl, fecha_inicio, activa, users_company_id, entidad_seguridad_social_id)
             VALUES (?, ?, ?, ?, 1, ?, ?)`,
            [tipo, fechaAfiliacion, tarifaArl, fechaReferencia, ucId, entidadId]
        );
    }
}

async function guardarCuentaBancaria(conn, ucId, cuenta) {
    if (!cuenta || !val(cuenta.numero_cuenta) || !val(cuenta.banco_id) || !val(cuenta.tipo_cuenta_id)) return;

    const [actuales] = await conn.query(
        'SELECT idcuenta_bancaria FROM cuenta_bancaria WHERE users_company_id = ? AND activa = 1',
        [ucId]
    );

    if (actuales.length > 0) {
        await conn.query(
            `UPDATE cuenta_bancaria SET numero_cuenta = ?, banco_idbanco = ?, tipo_cuenta_idtipo_cuenta = ?, updated_at = CURRENT_TIMESTAMP
             WHERE idcuenta_bancaria = ?`,
            [cuenta.numero_cuenta, cuenta.banco_id, cuenta.tipo_cuenta_id, actuales[0].idcuenta_bancaria]
        );
    } else {
        await conn.query(
            `INSERT INTO cuenta_bancaria (numero_cuenta, users_company_id, banco_idbanco, tipo_cuenta_idtipo_cuenta)
             VALUES (?, ?, ?, ?)`,
            [cuenta.numero_cuenta, ucId, cuenta.banco_id, cuenta.tipo_cuenta_id]
        );
    }
}

async function guardarDireccion(conn, ucId, direccion) {
    if (!direccion || !val(direccion.direccion)) return;
    // El formulario, el import y Hydra mandan "Residencia"; si llega sin tipo, la dirección se
    // perdía en silencio. Se toma "Residencia" por defecto.
    if (!val(direccion.tipo_direccion_id)) {
        const [[residencia]] = await conn.query("SELECT idtipo_direccion FROM tipo_direccion WHERE nombre = 'Residencia'");
        if (!residencia) return;
        direccion = { ...direccion, tipo_direccion_id: residencia.idtipo_direccion };
    }

    const [actuales] = await conn.query(
        'SELECT iddireccion FROM direccion WHERE users_company_id = ? AND es_principal = 1',
        [ucId]
    );

    if (actuales.length > 0) {
        await conn.query(
            `UPDATE direccion SET tipo_direccion_idtipo_direccion = ?, direccion = ?, barrio = ?, ciudad_idciudad = ?, zona_direccion_id = ?, tipo_vivienda_id = ?, updated_at = CURRENT_TIMESTAMP
             WHERE iddireccion = ?`,
            [direccion.tipo_direccion_id, direccion.direccion, val(direccion.barrio), val(direccion.ciudad_id), val(direccion.zona_direccion_id), val(direccion.tipo_vivienda_id), actuales[0].iddireccion]
        );
    } else {
        await conn.query(
            `INSERT INTO direccion (tipo_direccion_idtipo_direccion, direccion, barrio, ciudad_idciudad, zona_direccion_id, tipo_vivienda_id, es_principal, users_company_id)
             VALUES (?, ?, ?, ?, ?, ?, 1, ?)`,
            [direccion.tipo_direccion_id, direccion.direccion, val(direccion.barrio), val(direccion.ciudad_id), val(direccion.zona_direccion_id), val(direccion.tipo_vivienda_id), ucId]
        );
    }
}

async function guardarVacunacion(conn, ucId, vacunacion) {
    if (!vacunacion || (!val(vacunacion.tipo_vacuna_id) && !val(vacunacion.primera_dosis_fecha) && !val(vacunacion.segunda_dosis_fecha))) return;

    await conn.query(
        `INSERT INTO vacunacion_covid (users_company_id, tipo_vacuna_idtipo_vacuna, primera_dosis_fecha, segunda_dosis_fecha)
         VALUES (?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE tipo_vacuna_idtipo_vacuna = VALUES(tipo_vacuna_idtipo_vacuna),
            primera_dosis_fecha = VALUES(primera_dosis_fecha), segunda_dosis_fecha = VALUES(segunda_dosis_fecha),
            updated_at = CURRENT_TIMESTAMP`,
        [ucId, val(vacunacion.tipo_vacuna_id), val(vacunacion.primera_dosis_fecha), val(vacunacion.segunda_dosis_fecha)]
    );
}

// dotacion es un historial (1:N) por diseño — guardar la misma talla dos veces no debe
// crear una entrega nueva cada vez (mismo criterio que el import masivo).
async function guardarDotacion(conn, ucId, dotacion) {
    if (!dotacion || !(val(dotacion.talla_camisa) || val(dotacion.talla_pantalon) || val(dotacion.talla_calzado))) return;

    const [ultimas] = await conn.query(
        'SELECT talla_camisa, talla_pantalon, talla_calzado FROM dotacion WHERE users_company_id = ? ORDER BY iddotacion DESC LIMIT 1',
        [ucId]
    );
    const ultima = ultimas[0];
    const igual = ultima
        && ultima.talla_camisa === val(dotacion.talla_camisa)
        && ultima.talla_pantalon === val(dotacion.talla_pantalon)
        && ultima.talla_calzado === val(dotacion.talla_calzado);
    if (igual) return;

    await conn.query(
        `INSERT INTO dotacion (users_company_id, talla_camisa, talla_pantalon, talla_calzado)
         VALUES (?, ?, ?, ?)`,
        [ucId, val(dotacion.talla_camisa), val(dotacion.talla_pantalon), val(dotacion.talla_calzado)]
    );
}

// Igual que dotación: no crea una asignación activa duplicada del mismo recurso si ya
// hay una vigente con el mismo identificador para este empleado (mismo criterio que el
// import masivo — ver services/importEmpleadosService.js::guardarRecursos).
async function guardarRecursos(conn, ucId, recursos) {
    if (!recursos) return;

    const [tipos] = await conn.query('SELECT idtipo_recurso, nombre FROM tipo_recurso');
    const tipoIdPorNombre = (nombre) => tipos.find(t => t.nombre === nombre)?.idtipo_recurso ?? null;

    const candidatos = [];
    if (val(recursos.diadema_serial)) candidatos.push({ tipoRecursoId: tipoIdPorNombre('diadema'), identificador: val(recursos.diadema_serial) });
    if (val(recursos.locker_numero)) candidatos.push({ tipoRecursoId: tipoIdPorNombre('locker'), identificador: val(recursos.locker_numero) });
    if (recursos.carnet_entregado) candidatos.push({ tipoRecursoId: tipoIdPorNombre('carnet'), identificador: null });

    for (const { tipoRecursoId, identificador } of candidatos) {
        if (!tipoRecursoId) continue;
        const [activos] = await conn.query(
            `SELECT idasignacion_recurso FROM asignacion_recurso
             WHERE users_company_id = ? AND tipo_recurso_idtipo_recurso = ? AND activa = 1
                AND identificador ${identificador === null ? 'IS NULL' : '= ?'}`,
            identificador === null ? [ucId, tipoRecursoId] : [ucId, tipoRecursoId, identificador]
        );
        if (activos.length > 0) continue;
        await conn.query(
            `INSERT INTO asignacion_recurso (users_company_id, tipo_recurso_idtipo_recurso, identificador, activa)
             VALUES (?, ?, ?, 1)`,
            [ucId, tipoRecursoId, identificador]
        );
    }
}

async function guardarContactoEmergencia(conn, ucId, contacto) {
    if (!contacto || !val(contacto.nombre) || !val(contacto.telefono) || !val(contacto.parentesco_id)) return;

    const [actuales] = await conn.query(
        'SELECT idcontacto_emergencia FROM contacto_emergencia WHERE users_company_id = ? ORDER BY idcontacto_emergencia LIMIT 1',
        [ucId]
    );

    if (actuales.length > 0) {
        await conn.query(
            `UPDATE contacto_emergencia SET nombre = ?, telefono = ?, parentesco_idparentesco = ?, updated_at = CURRENT_TIMESTAMP
             WHERE idcontacto_emergencia = ?`,
            [contacto.nombre, contacto.telefono, contacto.parentesco_id, actuales[0].idcontacto_emergencia]
        );
    } else {
        await conn.query(
            `INSERT INTO contacto_emergencia (nombre, telefono, parentesco_idparentesco, users_company_id)
             VALUES (?, ?, ?, ?)`,
            [contacto.nombre, contacto.telefono, contacto.parentesco_id, ucId]
        );
    }
}

class UserCompany {
    // `soloSinUsuario`: excluye empleados que ya tienen una cuenta de login vinculada
    // (users.users_company_id) — usado por el selector de creación de usuarios de los
    // roles director_operaciones/empleado, para no ofrecer una ficha ya tomada.
    static async getAll({ soloSinUsuario = false } = {}) {
        let query = SELECT_EMPLEADO;
        if (soloSinUsuario) {
            query += ' LEFT JOIN users usr ON usr.users_company_id = uc.id WHERE usr.id IS NULL';
        }
        query += ' ORDER BY uc.primer_apellido ASC, uc.primer_nombre ASC';
        const [rows] = await db.query(query);
        return rows;
    }

    // Reporte de jefaturas (descarga en Excel): un registro por empleado con contrato vigente (su contrato
    // más reciente en activo/periodo_prueba) y las cuatro personas de su jefatura —jefe inmediato, jefe de
    // área, director de área y gestor de asistencia— con su cargo y si siguen vigentes. Quién sube el
    // horario es COALESCE(gestor_asistencia_id, jefe_area_id), la misma regla de asistencia (GESTOR en
    // repositories/asistencia/equipoRepository.js). Lo arma utils/reporteJefaturas.js.
    static async getJefaturas() {
        const persona = (alias) => `
            ${alias}.id AS ${alias}_id,
            ${alias}.numero_identificacion AS ${alias}_cedula,
            CONCAT_WS(' ', ${alias}.primer_nombre, ${alias}.segundo_nombre, ${alias}.primer_apellido, ${alias}.segundo_apellido) AS ${alias}_nombre,
            (SELECT car2.nombre FROM contrato c2 LEFT JOIN cargo car2 ON car2.idcargo = c2.cargo_idcargo
              WHERE c2.users_company_id = ${alias}.id ORDER BY c2.idcontrato DESC LIMIT 1) AS ${alias}_cargo,
            (SELECT ec2.nombre FROM contrato c2 JOIN estado_contrato ec2 ON ec2.idestado_contrato = c2.estado_contrato_idestado_contrato
              WHERE c2.users_company_id = ${alias}.id ORDER BY c2.idcontrato DESC LIMIT 1) AS ${alias}_estado`;
        const [rows] = await db.query(
            `SELECT
                uc.id,
                uc.numero_identificacion AS cedula,
                CONCAT_WS(' ', uc.primer_nombre, uc.segundo_nombre, uc.primer_apellido, uc.segundo_apellido) AS nombre,
                car.nombre AS cargo,
                cam.nombre AS campania,
                cc.nombre  AS centro_costo,
                esc.nombre AS estado_contrato,
                c.fecha_ingreso,
                ${persona('ji')},
                ${persona('ja')},
                ${persona('da')},
                ${persona('ga')}
             FROM users_company uc
             JOIN contrato c ON c.idcontrato = (SELECT MAX(c2.idcontrato) FROM contrato c2 WHERE c2.users_company_id = uc.id)
             JOIN estado_contrato esc ON esc.idestado_contrato = c.estado_contrato_idestado_contrato
             LEFT JOIN cargo car ON car.idcargo = c.cargo_idcargo
             LEFT JOIN campania cam ON cam.idcampania = c.campania_idcampania
             LEFT JOIN centro_costo cc ON cc.idcentro_costo = c.centro_costo_idcentro_costo
             LEFT JOIN users_company ji ON ji.id = c.jefe_inmediato_id
             LEFT JOIN users_company ja ON ja.id = c.jefe_area_id
             LEFT JOIN users_company da ON da.id = c.director_area_id
             LEFT JOIN users_company ga ON ga.id = c.gestor_asistencia_id
             WHERE esc.nombre IN (?, ?, ?)
             ORDER BY uc.primer_apellido, uc.segundo_apellido, uc.primer_nombre`,
            ['activo', 'periodo_prueba', 'inhabilitado']
        );
        return rows;
    }

    // Descarga de empleados con toda su información (utils/reporteEmpleados.js, §56). Una fila por empleado con
    // su contrato más reciente. Filtros combinables: `estados` (nombres de estado_contrato) y un rango
    // [desde, hasta] (días de Bogotá) sobre la fecha de ingreso, de retiro o de registro de la ficha.
    // `campoFecha` ya viene validado contra la lista blanca, nunca se interpola un valor del usuario.
    static async getParaExportar({ estados = [], campoFecha = null, desde = null, hasta = null } = {}) {
        const seguridad = (tipo, alias) => `
            (SELECT ess.nombre FROM seguridad_social ss
               JOIN entidad_seguridad_social ess ON ess.identidad_seguridad_social = ss.entidad_seguridad_social_id
              WHERE ss.users_company_id = uc.id AND ss.tipo = '${tipo}' AND ss.activa = 1
              ORDER BY ss.idseguridad_social DESC LIMIT 1) AS ${alias},
            (SELECT ss.fecha_afiliacion FROM seguridad_social ss
              WHERE ss.users_company_id = uc.id AND ss.tipo = '${tipo}' AND ss.activa = 1
              ORDER BY ss.idseguridad_social DESC LIMIT 1) AS ${alias}_fecha_afiliacion`;
        const recurso = (nombre) => `
            (SELECT ar.identificador FROM asignacion_recurso ar
               JOIN tipo_recurso tr ON tr.idtipo_recurso = ar.tipo_recurso_idtipo_recurso
              WHERE ar.users_company_id = uc.id AND ar.activa = 1 AND tr.nombre = '${nombre}'
              ORDER BY ar.idasignacion_recurso DESC LIMIT 1)`;
        const persona = (alias) => `CONCAT_WS(' ', ${alias}.primer_nombre, ${alias}.segundo_nombre, ${alias}.primer_apellido, ${alias}.segundo_apellido)`;
        const COLUMNA_FECHA = {
            ingreso: 'c.fecha_ingreso',
            retiro: 'r.fecha_retiro',
            registro: 'DATE(uc.created_at - INTERVAL 5 HOUR)', // created_at está en UTC; el día es el de Bogotá
            registro_retiro: 'DATE(r.created_at - INTERVAL 5 HOUR)' // cuándo RRHH registró el retiro (§71)
        };

        const condiciones = [];
        const params = [];
        if (estados.length) {
            condiciones.push(`esc.nombre IN (${estados.map(() => '?').join(', ')})`);
            params.push(...estados);
        }
        if (campoFecha && COLUMNA_FECHA[campoFecha]) {
            if (desde) { condiciones.push(`${COLUMNA_FECHA[campoFecha]} >= ?`); params.push(desde); }
            if (hasta) { condiciones.push(`${COLUMNA_FECHA[campoFecha]} <= ?`); params.push(hasta); }
        }

        const [rows] = await db.query(
            `SELECT
                uc.id, uc.numero_identificacion, uc.numero_identificacion_secundaria, uc.fecha_expedicion,
                uc.primer_nombre, uc.segundo_nombre, uc.primer_apellido, uc.segundo_apellido,
                uc.fecha_nacimiento, uc.numero_hijos, uc.email, uc.telefono, uc.usuario_ssff, uc.rut,
                uc.declarante_renta, uc.libreta_militar_numero, uc.created_at AS registrado_en,
                ti.codigo AS tipo_identificacion_codigo, ti.nombre AS tipo_identificacion,
                ti2.codigo AS tipo_identificacion_secundaria_codigo, ti2.nombre AS tipo_identificacion_secundaria,
                cex.nombre AS ciudad_expedicion, cn.nombre AS ciudad_nacimiento,
                g.nombre AS genero, gs.nombre AS grupo_sanguineo, ec.nombre AS estado_civil,
                cli.nombre AS cliente, cam.nombre AS campania, cc.nombre AS centro_costo, cc.codigo AS centro_costo_codigo,
                car.nombre AS cargo, ar.nombre AS area, tc.nombre AS tipo_contrato, mo.nombre AS modalidad,
                ol.nombre AS oleada, ct.nombre AS ciudad_trabajo, esc.nombre AS estado_contrato,
                emp.nombre AS empresa, pp.nombre AS periodo_pago, tco.nombre AS tipo_cotizante,
                c.fecha_ingreso, c.fecha_fin_periodo_prueba, c.fecha_fin_contrato, c.observaciones,
                c.cargo_ssff, c.piso, c.aplica_dotacion,
                ${persona('ji')} AS jefe_inmediato, ${persona('ja')} AS jefe_area, ${persona('da')} AS director_area,
                ${persona('ga')} AS gestor_asistencia, ${persona('ana')} AS analista_encargado,
                hs.salario, hs.bono_no_prestacional, hs.bono_cafeteria,
                ${seguridad('EPS', 'eps')},
                ${seguridad('ARL', 'arl')},
                ${seguridad('AFP', 'afp')},
                ${seguridad('CESANTIAS', 'cesantias')},
                ${seguridad('CAJA', 'caja')},
                (SELECT ss.tarifa_arl FROM seguridad_social ss
                  WHERE ss.users_company_id = uc.id AND ss.tipo = 'ARL' AND ss.activa = 1
                  ORDER BY ss.idseguridad_social DESC LIMIT 1) AS tarifa_arl,
                cb.numero_cuenta, ban.nombre AS banco, tcu.nombre AS tipo_cuenta,
                dir.direccion, dir.barrio, cdir.nombre AS ciudad_residencia, zd.nombre AS zona, tv.nombre AS tipo_vivienda,
                ce.nombre AS contacto_nombre, ce.telefono AS contacto_telefono, par.nombre AS contacto_parentesco,
                dot.talla_camisa, dot.talla_pantalon, dot.talla_calzado,
                ${recurso('diadema')} AS diadema,
                ${recurso('locker')} AS locker,
                EXISTS(SELECT 1 FROM asignacion_recurso ar
                         JOIN tipo_recurso tr ON tr.idtipo_recurso = ar.tipo_recurso_idtipo_recurso
                        WHERE ar.users_company_id = uc.id AND ar.activa = 1 AND tr.nombre = 'carnet') AS carnet_entregado,
                r.fecha_retiro, r.fecha_retiro_ssff, r.fecha_ultima_conexion, r.equipo_entregado, r.motivo_retiro,
                r.justificacion AS justificacion_retiro, r.created_at AS retiro_registrado_en, tret.nombre AS tipo_retiro
             FROM users_company uc
             JOIN tipo_identificacion ti ON ti.idtipo_identificacion = uc.tipo_identificacion_idtipo_identificacion
             LEFT JOIN tipo_identificacion ti2 ON ti2.idtipo_identificacion = uc.tipo_identificacion_secundaria_id
             LEFT JOIN ciudad cex ON cex.idciudad = uc.ciudad_expedicion_id
             LEFT JOIN ciudad cn  ON cn.idciudad = uc.ciudad_nacimiento_id
             LEFT JOIN genero g ON g.idgenero = uc.genero_idgenero
             LEFT JOIN grupo_sanguineo gs ON gs.idgrupo_sanguineo = uc.grupo_sanguineo_idgrupo_sanguineo
             LEFT JOIN estado_civil ec ON ec.idestado_civil = uc.estado_civil_idestado_civil
             LEFT JOIN contrato c ON c.idcontrato = (SELECT MAX(c2.idcontrato) FROM contrato c2 WHERE c2.users_company_id = uc.id)
             LEFT JOIN cliente cli ON cli.idCliente = c.Cliente_idCliente
             LEFT JOIN campania cam ON cam.idcampania = c.campania_idcampania
             LEFT JOIN centro_costo cc ON cc.idcentro_costo = c.centro_costo_idcentro_costo
             LEFT JOIN cargo car ON car.idcargo = c.cargo_idcargo
             LEFT JOIN area ar ON ar.idarea = c.area_idarea
             LEFT JOIN tipo_contrato tc ON tc.idtipo_contrato = c.tipo_contrato_idtipo_contrato
             LEFT JOIN modalidad mo ON mo.idmodalidad = c.modalidad_idmodalidad
             LEFT JOIN oleada ol ON ol.idoleada = c.oleada_idoleada
             LEFT JOIN ciudad ct ON ct.idciudad = c.ciudad_idciudad
             LEFT JOIN estado_contrato esc ON esc.idestado_contrato = c.estado_contrato_idestado_contrato
             LEFT JOIN empresa emp ON emp.idempresa = c.empresa_id
             LEFT JOIN periodo_pago pp ON pp.idperiodo_pago = c.periodo_pago_id
             LEFT JOIN tipo_cotizante tco ON tco.idtipo_cotizante = c.tipo_cotizante_id
             LEFT JOIN users_company ji  ON ji.id = c.jefe_inmediato_id
             LEFT JOIN users_company ja  ON ja.id = c.jefe_area_id
             LEFT JOIN users_company da  ON da.id = c.director_area_id
             LEFT JOIN users_company ga  ON ga.id = c.gestor_asistencia_id
             LEFT JOIN users_company ana ON ana.id = c.analista_encargado_id
             LEFT JOIN historial_salarial hs ON hs.idhistorial_salarial = (
                 SELECT MAX(h2.idhistorial_salarial) FROM historial_salarial h2
                  WHERE h2.contrato_idcontrato = c.idcontrato AND h2.fecha_vigencia_fin IS NULL)
             LEFT JOIN cuenta_bancaria cb ON cb.idcuenta_bancaria = (
                 SELECT MAX(cb2.idcuenta_bancaria) FROM cuenta_bancaria cb2 WHERE cb2.users_company_id = uc.id AND cb2.activa = 1)
             LEFT JOIN banco ban ON ban.idbanco = cb.banco_idbanco
             LEFT JOIN tipo_cuenta tcu ON tcu.idtipo_cuenta = cb.tipo_cuenta_idtipo_cuenta
             LEFT JOIN direccion dir ON dir.iddireccion = (
                 SELECT MAX(d2.iddireccion) FROM direccion d2 WHERE d2.users_company_id = uc.id AND d2.es_principal = 1)
             LEFT JOIN ciudad cdir ON cdir.idciudad = dir.ciudad_idciudad
             LEFT JOIN zona_direccion zd ON zd.idzona_direccion = dir.zona_direccion_id
             LEFT JOIN tipo_vivienda tv ON tv.idtipo_vivienda = dir.tipo_vivienda_id
             LEFT JOIN contacto_emergencia ce ON ce.idcontacto_emergencia = (
                 SELECT MIN(ce2.idcontacto_emergencia) FROM contacto_emergencia ce2 WHERE ce2.users_company_id = uc.id)
             LEFT JOIN parentesco par ON par.idparentesco = ce.parentesco_idparentesco
             LEFT JOIN dotacion dot ON dot.iddotacion = (
                 SELECT MAX(d3.iddotacion) FROM dotacion d3 WHERE d3.users_company_id = uc.id)
             LEFT JOIN retiro r ON r.idretiro = (
                 SELECT MAX(r2.idretiro) FROM retiro r2 WHERE r2.contrato_idcontrato = c.idcontrato)
             LEFT JOIN tipo_retiro tret ON tret.idtipo_retiro = r.tipo_retiro_idtipo_retiro
             ${condiciones.length ? `WHERE ${condiciones.join(' AND ')}` : ''}
             ORDER BY uc.primer_apellido, uc.segundo_apellido, uc.primer_nombre`,
            params
        );
        return rows;
    }

    static async getById(id) {
        const [rows] = await db.query(`
            ${SELECT_EMPLEADO}
            WHERE uc.id = ?
        `, [id]);
        return rows[0];
    }

    // Usado por el import masivo (services/importEmpleadosService.js) para decidir
    // si una fila del Excel es alta o actualización, por la misma llave única que ya
    // usa create()/update().
    static async getIdByIdentificacion(tipoIdentificacionId, numeroIdentificacion) {
        const [rows] = await db.query(
            'SELECT id FROM users_company WHERE tipo_identificacion_idtipo_identificacion = ? AND numero_identificacion = ?',
            [tipoIdentificacionId, numeroIdentificacion]
        );
        return rows[0]?.id ?? null;
    }

    // Mapa nombre_propio normalizado -> id, para resolver por nombre referencias como
    // jefe_area/jefe_inmediato/analista_encargado que el Excel trae como texto libre.
    static async getMapaIdsPorNombre() {
        const [rows] = await db.query(
            "SELECT id, CONCAT_WS(' ', primer_nombre, segundo_nombre, primer_apellido, segundo_apellido) AS nombre_completo FROM users_company"
        );
        const mapa = new Map();
        for (const r of rows) {
            const norm = r.nombre_completo.trim().toUpperCase().replace(/\s+/g, ' ');
            mapa.set(norm, r.id);
        }
        return mapa;
    }

    // Para buscar jefes/analistas del cargue por nombre o cédula (utils/personaPorNombre.js, §61): con la
    // cédula y si su último contrato está activo, para preferir a la ficha activa cuando hay homónimos.
    static async getEmpleadosParaBuscarPorNombre() {
        const [rows] = await db.query(`
            SELECT uc.id, uc.numero_identificacion AS cedula,
                   CONCAT_WS(' ', uc.primer_nombre, uc.segundo_nombre, uc.primer_apellido, uc.segundo_apellido) AS nombre_completo,
                   (SELECT ec.nombre FROM contrato c JOIN estado_contrato ec ON ec.idestado_contrato = c.estado_contrato_idestado_contrato
                     WHERE c.users_company_id = uc.id ORDER BY c.idcontrato DESC LIMIT 1) = 'activo' AS activo
            FROM users_company uc
        `);
        return rows;
    }

    // Empleado con todos sus registros relacionados (para el formulario de edición)
    static async getByIdCompleto(id) {
        const empleado = await this.getById(id);
        if (!empleado) return null;

        const [contratos] = await db.query(
            'SELECT * FROM contrato WHERE users_company_id = ? ORDER BY idcontrato DESC LIMIT 1',
            [id]
        );
        const contrato = contratos[0] || null;

        let salario = null;
        if (contrato) {
            const [salarios] = await db.query(
                'SELECT * FROM historial_salarial WHERE contrato_idcontrato = ? AND fecha_vigencia_fin IS NULL ORDER BY idhistorial_salarial DESC LIMIT 1',
                [contrato.idcontrato]
            );
            salario = salarios[0] || null;
        }

        const [segSocial] = await db.query(
            `SELECT ss.tipo, ss.entidad_seguridad_social_id, ss.tarifa_arl, ss.fecha_afiliacion, ess.nombre AS entidad_nombre
             FROM seguridad_social ss
             JOIN entidad_seguridad_social ess ON ss.entidad_seguridad_social_id = ess.identidad_seguridad_social
             WHERE ss.users_company_id = ? AND ss.activa = 1`,
            [id]
        );
        const seguridad_social = {};
        for (const [clave, tipo] of Object.entries(TIPOS_SEGURIDAD_SOCIAL)) {
            const row = segSocial.find(s => s.tipo === tipo);
            seguridad_social[clave] = row ? row.entidad_seguridad_social_id : null;
            seguridad_social[`${clave.replace('_id', '')}_fecha_afiliacion`] = row ? row.fecha_afiliacion : null;
            if (tipo === 'ARL' && row) seguridad_social.tarifa_arl = row.tarifa_arl;
        }

        const [cuentas] = await db.query(
            'SELECT * FROM cuenta_bancaria WHERE users_company_id = ? AND activa = 1 LIMIT 1',
            [id]
        );

        const [direcciones] = await db.query(
            'SELECT * FROM direccion WHERE users_company_id = ? AND es_principal = 1 LIMIT 1',
            [id]
        );

        const [contactos] = await db.query(
            'SELECT * FROM contacto_emergencia WHERE users_company_id = ? ORDER BY idcontacto_emergencia LIMIT 1',
            [id]
        );

        const [vacunaciones] = await db.query(
            `SELECT v.*, tv.nombre AS tipo_vacuna_nombre
             FROM vacunacion_covid v
             LEFT JOIN tipo_vacuna tv ON v.tipo_vacuna_idtipo_vacuna = tv.idtipo_vacuna
             WHERE v.users_company_id = ?`,
            [id]
        );

        const [dotaciones] = await db.query(
            'SELECT * FROM dotacion WHERE users_company_id = ? ORDER BY iddotacion DESC',
            [id]
        );

        const [recursos] = await db.query(
            `SELECT ar.*, tr.nombre AS tipo_recurso_nombre
             FROM asignacion_recurso ar
             JOIN tipo_recurso tr ON ar.tipo_recurso_idtipo_recurso = tr.idtipo_recurso
             WHERE ar.users_company_id = ? AND ar.activa = 1
             ORDER BY ar.idasignacion_recurso DESC`,
            [id]
        );

        return {
            ...empleado,
            contrato,
            salario_actual: salario,
            seguridad_social,
            cuenta_bancaria: cuentas[0] || null,
            direccion: direcciones[0] || null,
            contacto_emergencia: contactos[0] || null,
            vacunacion: vacunaciones[0] || null,
            dotaciones,
            recursos_asignados: recursos
        };
    }

    static async create(data) {
        const conn = await db.getConnection();
        try {
            await conn.beginTransaction();
            const ucId = await this.crearEnConexion(conn, data);
            await conn.commit();
            // La estructura de carpetas del expediente no bloquea el alta: si falla, se crea al consultarlo.
            crearEstructura(carpetaExpediente(data, data.contrato?.fecha_ingreso))
                .catch((e) => console.error('No se pudo crear la carpeta del expediente:', e.message));
            return { id: ucId, ...data };
        } catch (error) {
            await conn.rollback();
            throw error;
        } finally {
            conn.release();
        }
    }

    // Alta completa del empleado usando una conexión con transacción ya abierta por quien
    // llama (no hace begin/commit/rollback). La usa create() y el registro de lotes de
    // Hydra (services/contratacionHydra/registroService.js), que crea varios empleados en
    // una sola transacción todo-o-nada. Devuelve el id de users_company.
    static async crearEnConexion(conn, data) {
        const [existing] = await conn.query(
            'SELECT id FROM users_company WHERE tipo_identificacion_idtipo_identificacion = ? AND numero_identificacion = ?',
            [data.tipo_identificacion_id, data.numero_identificacion]
        );
        if (existing.length > 0) {
            throw new Error(`Ya existe un empleado con la identificación '${data.numero_identificacion}'`);
        }

        const [result] = await conn.query(
            `INSERT INTO users_company (
                numero_identificacion, tipo_identificacion_idtipo_identificacion,
                numero_identificacion_secundaria, tipo_identificacion_secundaria_id,
                fecha_expedicion, ciudad_expedicion_id,
                primer_nombre, segundo_nombre, primer_apellido, segundo_apellido, nombre_propio,
                fecha_nacimiento, ciudad_nacimiento_id, numero_hijos,
                estado_civil_idestado_civil, grupo_sanguineo_idgrupo_sanguineo, genero_idgenero,
                email, telefono, usuario_ssff, rut, declarante_renta, libreta_militar_numero
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            camposPersonales(data)
        );
        const ucId = result.insertId;

        // Carpeta del expediente documental (migración 097): "<año de ingreso>/<APELLIDOS NOMBRES>".
        // Las subcarpetas en disco se crean después del commit (create) o en la primera consulta.
        await conn.query('UPDATE users_company SET expediente_carpeta = ? WHERE id = ?',
            [carpetaExpediente(data, data.contrato?.fecha_ingreso), ucId]);

        const contratoId = await insertarContrato(conn, ucId, data.contrato);
        await insertarSalario(conn, contratoId, data.salario, data.contrato.fecha_ingreso);
        await guardarSeguridadSocial(conn, ucId, data.seguridad_social, data.contrato.fecha_ingreso);
        await guardarCuentaBancaria(conn, ucId, data.cuenta_bancaria);
        await guardarDireccion(conn, ucId, data.direccion);
        await guardarContactoEmergencia(conn, ucId, data.contacto_emergencia);
        await guardarVacunacion(conn, ucId, data.vacunacion);
        await guardarDotacion(conn, ucId, data.dotacion);
        await guardarRecursos(conn, ucId, data.recursos);

        // Todo empleado nuevo queda con su cuenta de empleado (cédula / cédula, cambio
        // obligatorio en el primer ingreso) para ver su asistencia. Cubre el alta manual, el
        // import masivo y el registro desde Hydra, que pasan todos por aquí. Desde la 065 la
        // cuenta va en cuenta_empleado, no en users. Ver asistencia.md §19 y §24.
        await CuentaEmpleado.crearEnConexion(conn, {
            usersCompanyId: ucId,
            cedula: data.numero_identificacion
        });

        // Y su usuario de la pantalla gris de AsisLock (credencial aparte, cédula / cédula), con el
        // aviso de alta a AsisLock en la misma transacción. Ver asistencia.md §31.
        await pantallaGrisService.crearEnConexion(conn, {
            usersCompanyId: ucId,
            cedula: data.numero_identificacion,
            nombre: [data.primer_nombre, data.segundo_nombre, data.primer_apellido, data.segundo_apellido]
                .map((p) => String(p ?? '').trim()).filter(Boolean).join(' ')
        });

        return ucId;
    }

    static async update(id, data) {
        const [existing] = await db.query(
            'SELECT id FROM users_company WHERE tipo_identificacion_idtipo_identificacion = ? AND numero_identificacion = ? AND id != ?',
            [data.tipo_identificacion_id, data.numero_identificacion, id]
        );
        if (existing.length > 0) {
            throw new Error(`Ya existe otro empleado con la identificación '${data.numero_identificacion}'`);
        }

        const conn = await db.getConnection();
        try {
            await conn.beginTransaction();

            const [result] = await conn.query(
                `UPDATE users_company SET
                    numero_identificacion = ?, tipo_identificacion_idtipo_identificacion = ?,
                    numero_identificacion_secundaria = ?, tipo_identificacion_secundaria_id = ?,
                    fecha_expedicion = ?, ciudad_expedicion_id = ?,
                    primer_nombre = ?, segundo_nombre = ?, primer_apellido = ?, segundo_apellido = ?, nombre_propio = ?,
                    fecha_nacimiento = ?, ciudad_nacimiento_id = ?, numero_hijos = ?,
                    estado_civil_idestado_civil = ?, grupo_sanguineo_idgrupo_sanguineo = ?, genero_idgenero = ?,
                    email = ?, telefono = ?, usuario_ssff = ?, rut = ?, declarante_renta = ?, libreta_militar_numero = ?,
                    updated_at = CURRENT_TIMESTAMP
                 WHERE id = ?`,
                [...camposPersonales(data), id]
            );

            // Contrato: actualizar el vigente o crearlo si no existe
            const [contratos] = await conn.query(
                'SELECT idcontrato, jefe_area_id FROM contrato WHERE users_company_id = ? ORDER BY idcontrato DESC LIMIT 1',
                [id]
            );
            let contratoId;
            if (contratos.length > 0) {
                contratoId = contratos[0].idcontrato;
                // Cambiar el jefe de área le quita el gestor de asistencia: pasa a gestionarla su jefe de área nuevo
                // (claude/modulo recursoshumanos.md §79, caso Karen Camacho). Va antes del UPDATE del contrato.
                if (aplicarTraspaso.quitaGestor(contratos[0].jefe_area_id, { jefe_area_id: val(data.contrato.jefe_area_id) })) {
                    await conn.query('UPDATE contrato SET gestor_asistencia_id = NULL WHERE idcontrato = ?', [contratoId]);
                }
                const clienteId = await clienteDeCampania(conn, data.contrato.campania_id);
                const estadoId = val(data.contrato.estado_contrato_id) || await estadoContratoActivo(conn);
                await conn.query(
                    `UPDATE contrato SET
                        Cliente_idCliente = ?, campania_idcampania = ?,
                        area_idarea = ?, centro_costo_idcentro_costo = ?, cargo_idcargo = ?, cargo_ssff = ?,
                        tipo_contrato_idtipo_contrato = ?, modalidad_idmodalidad = ?, oleada_idoleada = ?,
                        ciudad_idciudad = ?, piso = ?, estado_contrato_idestado_contrato = ?,
                        jefe_inmediato_id = ?, jefe_area_id = ?, director_area_id = ?, analista_encargado_id = ?,
                        fecha_ingreso = ?, fecha_fin_periodo_prueba = ?, fecha_fin_contrato = ?, observaciones = ?,
                        fecha_entrega_certificacion_laboral = ?,
                        empresa_id = ?, clase_contrato_id = ?, periodo_pago_id = ?, clasificacion_dian_id = ?,
                        tipo_sena_id = ?, tipo_cotizante_id = ?, subtipo_cotizante_id = ?, aplica_dotacion = ?,
                        updated_at = CURRENT_TIMESTAMP
                     WHERE idcontrato = ?`,
                    [
                        clienteId, data.contrato.campania_id,
                        data.contrato.area_id, data.contrato.centro_costo_id, data.contrato.cargo_id, val(data.contrato.cargo_ssff),
                        data.contrato.tipo_contrato_id, data.contrato.modalidad_id, data.contrato.oleada_id,
                        data.contrato.ciudad_id, val(data.contrato.piso), estadoId,
                        val(data.contrato.jefe_inmediato_id), val(data.contrato.jefe_area_id), val(data.contrato.director_area_id), val(data.contrato.analista_encargado_id),
                        data.contrato.fecha_ingreso, val(data.contrato.fecha_fin_periodo_prueba),
                        val(data.contrato.fecha_fin_contrato), val(data.contrato.observaciones),
                        val(data.contrato.fecha_entrega_certificacion_laboral),
                        val(data.contrato.empresa_id), val(data.contrato.clase_contrato_id), val(data.contrato.periodo_pago_id), val(data.contrato.clasificacion_dian_id),
                        val(data.contrato.tipo_sena_id), val(data.contrato.tipo_cotizante_id), val(data.contrato.subtipo_cotizante_id),
                        data.contrato.aplica_dotacion === false ? 0 : 1,
                        contratoId
                    ]
                );
            } else {
                contratoId = await insertarContrato(conn, id, data.contrato);
            }

            // Salario: si cambió, cerrar la vigencia actual y abrir una nueva (historial)
            const [vigentes] = await conn.query(
                'SELECT * FROM historial_salarial WHERE contrato_idcontrato = ? AND fecha_vigencia_fin IS NULL ORDER BY idhistorial_salarial DESC LIMIT 1',
                [contratoId]
            );
            const nuevoSalario = {
                salario: Number(data.salario.salario),
                bono_no_prestacional: Number(data.salario.bono_no_prestacional ?? 0),
                bono_cafeteria: Number(data.salario.bono_cafeteria ?? 0)
            };
            if (vigentes.length === 0) {
                await insertarSalario(conn, contratoId, nuevoSalario, data.contrato.fecha_ingreso);
            } else {
                const actual = vigentes[0];
                const cambio = Number(actual.salario) !== nuevoSalario.salario
                    || Number(actual.bono_no_prestacional) !== nuevoSalario.bono_no_prestacional
                    || Number(actual.bono_cafeteria) !== nuevoSalario.bono_cafeteria;
                if (cambio) {
                    await conn.query(
                        'UPDATE historial_salarial SET fecha_vigencia_fin = CURDATE() WHERE idhistorial_salarial = ?',
                        [actual.idhistorial_salarial]
                    );
                    await insertarSalario(conn, contratoId, nuevoSalario, new Date().toISOString().substring(0, 10));
                }
            }

            await guardarSeguridadSocial(conn, id, data.seguridad_social, data.contrato.fecha_ingreso);
            await guardarCuentaBancaria(conn, id, data.cuenta_bancaria);
            await guardarDireccion(conn, id, data.direccion);
            await guardarContactoEmergencia(conn, id, data.contacto_emergencia);
            await guardarVacunacion(conn, id, data.vacunacion);
            await guardarDotacion(conn, id, data.dotacion);
            await guardarRecursos(conn, id, data.recursos);

            await conn.commit();
            return result.affectedRows > 0;
        } catch (error) {
            await conn.rollback();
            throw error;
        } finally {
            conn.release();
        }
    }

    static async delete(id) {
        // contrato, cuenta_empleado (065) y horario_plantilla.dueno (066) no tienen ON DELETE hacia
        // users_company: se resuelven primero. La cuenta por cédula se borra con la ficha (lo que
        // registró en asistencia queda, con su autor en NULL por SET NULL); las plantillas de horario
        // de un jefe quedan sin dueño en vez de borrarse, para no tocar los horarios ya asignados.
        const conn = await db.getConnection();
        try {
            await conn.beginTransaction();
            await conn.query('DELETE FROM cuenta_empleado WHERE users_company_id = ?', [id]);
            // El usuario de la pantalla gris se va con la ficha y AsisLock recibe la baja (§31).
            await pantallaGrisService.eliminarEnConexion(conn, id);
            await conn.query('UPDATE horario_plantilla SET dueno_users_company_id = NULL WHERE dueno_users_company_id = ?', [id]);
            await conn.query('DELETE FROM contrato WHERE users_company_id = ?', [id]);
            const [result] = await conn.query('DELETE FROM users_company WHERE id = ?', [id]);
            await conn.commit();
            return result.affectedRows > 0;
        } catch (error) {
            await conn.rollback();
            throw error;
        } finally {
            conn.release();
        }
    }

    static async getCatalogos() {
        const [tiposIdentificacion] = await db.query('SELECT idtipo_identificacion AS id, nombre, codigo FROM tipo_identificacion ORDER BY nombre');
        const [estadosCiviles] = await db.query('SELECT idestado_civil AS id, nombre FROM estado_civil ORDER BY idestado_civil');
        const [gruposSanguineos] = await db.query('SELECT idgrupo_sanguineo AS id, nombre FROM grupo_sanguineo ORDER BY idgrupo_sanguineo');
        const [generos] = await db.query('SELECT idgenero AS id, nombre FROM genero ORDER BY idgenero');
        const [ciudades] = await db.query('SELECT idciudad AS id, nombre FROM ciudad ORDER BY nombre');
        const [campanias] = await db.query(`
            SELECT cam.idcampania AS id, cam.nombre, cam.Cliente_idCliente AS cliente_id, cli.nombre AS cliente_nombre
            FROM campania cam JOIN cliente cli ON cam.Cliente_idCliente = cli.idCliente
            ORDER BY cam.nombre
        `);
        const [areas] = await db.query('SELECT idarea AS id, nombre FROM area ORDER BY nombre');
        // Todos, con `vigente`: los formularios solo ofrecen los 19 oficiales de Financiera (migración
        // 093), pero un contrato que aún tenga uno viejo lo sigue mostrando en su ficha y al editarlo.
        const [centrosCosto] = await db.query('SELECT idcentro_costo AS id, codigo, nombre, vigente FROM centro_costo ORDER BY nombre');
        const [cargos] = await db.query('SELECT idcargo AS id, nombre FROM cargo ORDER BY nombre');
        const [tiposContrato] = await db.query('SELECT idtipo_contrato AS id, nombre FROM tipo_contrato ORDER BY idtipo_contrato');
        const [modalidades] = await db.query('SELECT idmodalidad AS id, nombre FROM modalidad ORDER BY idmodalidad');
        const [oleadas] = await db.query('SELECT idoleada AS id, nombre, fecha_inicio FROM oleada ORDER BY fecha_inicio DESC');
        const [estadosContrato] = await db.query('SELECT idestado_contrato AS id, nombre FROM estado_contrato ORDER BY idestado_contrato');
        // Todas, con `vigente`: los selectores del alta solo ofrecen las vigentes (hoja "EPS AFP
        // CESANTIAS", migración 068), pero un empleado ya afiliado a una no vigente debe seguir
        // viéndola en su ficha y al editarlo.
        const [entidades] = await db.query('SELECT identidad_seguridad_social AS id, tipo, nombre, vigente FROM entidad_seguridad_social ORDER BY tipo, nombre');
        const [bancos] = await db.query('SELECT idbanco AS id, nombre FROM banco ORDER BY nombre');
        const [tiposCuenta] = await db.query('SELECT idtipo_cuenta AS id, nombre FROM tipo_cuenta ORDER BY idtipo_cuenta');
        const [tiposDireccion] = await db.query('SELECT idtipo_direccion AS id, nombre FROM tipo_direccion ORDER BY idtipo_direccion');
        const [zonasDireccion] = await db.query('SELECT idzona_direccion AS id, nombre FROM zona_direccion ORDER BY idzona_direccion');
        const [tiposVivienda] = await db.query('SELECT idtipo_vivienda AS id, nombre FROM tipo_vivienda ORDER BY nombre');
        const [parentescos] = await db.query('SELECT idparentesco AS id, nombre FROM parentesco ORDER BY idparentesco');
        // Con `vigente` (los selectores solo ofrecen los de la hoja "Novedades", migración 069) y
        // `soportes`: los ids de tipos_soporte_novedad que aplican a cada tipo.
        const [tiposNovedad] = await db.query(`
            SELECT tn.idtipo_novedad AS id, tn.categoria, tn.nombre, tn.vigente,
                   GROUP_CONCAT(tns.tipo_soporte_novedad_id) AS soportes
            FROM tipo_novedad tn
            LEFT JOIN tipo_novedad_soporte tns ON tns.tipo_novedad_id = tn.idtipo_novedad
            GROUP BY tn.idtipo_novedad, tn.categoria, tn.nombre, tn.vigente
            ORDER BY tn.idtipo_novedad
        `);
        for (const t of tiposNovedad) t.soportes = t.soportes ? t.soportes.split(',').map(Number) : [];
        const [tiposSoporteNovedad] = await db.query('SELECT idtipo_soporte_novedad AS id, nombre, orden FROM tipo_soporte_novedad ORDER BY orden');
        // Tipos de traspaso (hoja "TRASPASOS", migración 070) con los ids de los documentos que aplican.
        const [tiposTraspaso] = await db.query(`
            SELECT tt.idtipo_traspaso AS id, tt.codigo, tt.nombre, tt.vigente,
                   GROUP_CONCAT(tts.tipo_soporte_traspaso_id) AS soportes
            FROM tipo_traspaso tt
            LEFT JOIN tipo_traspaso_soporte tts ON tts.tipo_traspaso_id = tt.idtipo_traspaso
            GROUP BY tt.idtipo_traspaso, tt.codigo, tt.nombre, tt.vigente, tt.orden
            ORDER BY tt.orden
        `);
        for (const t of tiposTraspaso) t.soportes = t.soportes ? t.soportes.split(',').map(Number) : [];
        const [tiposSoporteTraspaso] = await db.query('SELECT idtipo_soporte_traspaso AS id, codigo, nombre, orden FROM tipo_soporte_traspaso ORDER BY orden');
        const [tiposRetiro] = await db.query('SELECT idtipo_retiro AS id, nombre, motivo_sugerido, requiere_justificacion FROM tipo_retiro ORDER BY idtipo_retiro');
        const [salariosReferencia] = await db.query('SELECT Cliente_idCliente AS cliente_id, cargo_idcargo AS cargo_id, salario FROM salario_referencia');
        const [tiposVacuna] = await db.query('SELECT idtipo_vacuna AS id, nombre FROM tipo_vacuna ORDER BY nombre');
        const [tiposRecurso] = await db.query('SELECT idtipo_recurso AS id, nombre FROM tipo_recurso ORDER BY nombre');
        const [empresas] = await db.query('SELECT idempresa AS id, nombre FROM empresa ORDER BY nombre');
        const [clasesContrato] = await db.query('SELECT idclase_contrato AS id, nombre FROM clase_contrato ORDER BY nombre');
        const [periodosPago] = await db.query('SELECT idperiodo_pago AS id, nombre FROM periodo_pago ORDER BY nombre');
        const [clasificacionesDian] = await db.query('SELECT idclasificacion_dian AS id, nombre FROM clasificacion_dian ORDER BY nombre');
        const [tiposSena] = await db.query('SELECT idtipo_sena AS id, nombre FROM tipo_sena ORDER BY nombre');
        const [tiposCotizante] = await db.query('SELECT idtipo_cotizante AS id, nombre FROM tipo_cotizante ORDER BY nombre');
        const [subtiposCotizante] = await db.query('SELECT idsubtipo_cotizante AS id, nombre FROM subtipo_cotizante ORDER BY nombre');
        const [empleados] = await db.query(`
            SELECT id, CONCAT_WS(' ', primer_nombre, segundo_nombre, primer_apellido, segundo_apellido) AS nombre_completo
            FROM users_company ORDER BY primer_apellido, primer_nombre
        `);

        // "Jefe inmediato"/"Jefe de área"/"Director de área" en AgentForm.jsx no deben ofrecer los
        // ~400 empleados como candidatos: solo quienes YA son jefe/director de alguien en un
        // contrato real (34/8/4 personas respectivamente, no 397). Se deriva de los propios datos
        // de contrato en vez de mantener un catalogo aparte.
        //
        // Cada fila trae además la campaña y el cargo del contrato real que sustenta esa relación
        // -- una misma persona puede aparecer en varias filas si es jefe en más de una campaña o
        // cargo. El frontend filtra los 3 selectores por la Campaña+Cargo ya elegidos del
        // empleado que se está registrando. Los 3 roles varían por cargo dentro de la campaña,
        // no solo jefe inmediato (ej. T&T: Agente call center → jefe de área Kevin Buitrago,
        // Coordinador call → Nelson Acero). Ver claude/modulo recursoshumanos.md §29.2 y §32.
        // Desde 2026-12-14 (§77): solo jefes VIGENTES (su último contrato no está retirado ni inactivo) y solo de
        // contratos vigentes; antes ofrecía jefes ya retirados. Además entran los líderes vigentes por cargo aunque
        // todavía no tengan a nadie a cargo (un coordinador nuevo no aparecía nunca): llegan con su campaña y
        // cargo_id NULL = sirven para cualquier cargo de esa campaña (jefesCandidatos en el frontend).
        const VIGENTE = "NOT IN ('retirado', 'inactivo')";
        const empleadosPorRol = async (columna, cargosLider) => {
            const [rows] = await db.query(`
                SELECT u.id, CONCAT_WS(' ', u.primer_nombre, u.segundo_nombre, u.primer_apellido, u.segundo_apellido) AS nombre_completo,
                       c.campania_idcampania AS campania_id, c.cargo_idcargo AS cargo_id
                FROM contrato c
                JOIN estado_contrato ec ON ec.idestado_contrato = c.estado_contrato_idestado_contrato
                JOIN users_company u ON u.id = c.${columna}
                JOIN contrato cu ON cu.idcontrato = (SELECT MAX(c3.idcontrato) FROM contrato c3 WHERE c3.users_company_id = u.id)
                JOIN estado_contrato ecu ON ecu.idestado_contrato = cu.estado_contrato_idestado_contrato
                WHERE c.${columna} IS NOT NULL AND ec.nombre ${VIGENTE} AND ecu.nombre ${VIGENTE}
                UNION
                SELECT u.id, CONCAT_WS(' ', u.primer_nombre, u.segundo_nombre, u.primer_apellido, u.segundo_apellido),
                       cu.campania_idcampania, NULL
                FROM users_company u
                JOIN contrato cu ON cu.idcontrato = (SELECT MAX(c3.idcontrato) FROM contrato c3 WHERE c3.users_company_id = u.id)
                JOIN estado_contrato ecu ON ecu.idestado_contrato = cu.estado_contrato_idestado_contrato
                JOIN cargo car ON car.idcargo = cu.cargo_idcargo
                WHERE ecu.nombre ${VIGENTE} AND UPPER(car.nombre) REGEXP ?
                ORDER BY nombre_completo
            `, [cargosLider]);
            return rows;
        };
        // Cadenas de mando reales (Campaña + Cargo → jefe inmediato → jefe de área → director)
        // con cuántos contratos vigentes las siguen. El frontend sugiere con esto la jefatura de
        // un empleado nuevo: la cadena más común para su Campaña+Cargo, y al elegir el jefe
        // inmediato, el jefe de área y director de ese mismo equipo. Los contratos retirados o
        // inactivos no cuentan, para no sugerir equipos que ya no existen. Las cadenas vacías
        // (cargos de la cima, como un director, sin jefes) se incluyen a propósito: dicen "este
        // cargo no tiene jefes", distinto de "combinación sin historia".
        const [cadenasJefatura] = await db.query(`
            SELECT c.campania_idcampania AS campania_id, c.cargo_idcargo AS cargo_id,
                   c.jefe_inmediato_id, c.jefe_area_id, c.director_area_id, COUNT(*) AS total
            FROM contrato c
            JOIN estado_contrato ec ON ec.idestado_contrato = c.estado_contrato_idestado_contrato
            WHERE ec.nombre NOT IN ('retirado', 'inactivo')
            GROUP BY c.campania_idcampania, c.cargo_idcargo, c.jefe_inmediato_id, c.jefe_area_id, c.director_area_id
        `);
        const [jefesInmediatos, jefesArea, directoresArea] = await Promise.all([
            empleadosPorRol('jefe_inmediato_id', 'COORDINADOR|SUPERVISOR|LIDER|JEFE|DIRECTOR|GERENTE'),
            empleadosPorRol('jefe_area_id', 'JEFE|DIRECTOR|GERENTE'),
            empleadosPorRol('director_area_id', 'DIRECTOR|GERENTE')
        ]);

        return {
            tipos_identificacion: tiposIdentificacion,
            estados_civiles: estadosCiviles,
            grupos_sanguineos: gruposSanguineos,
            generos,
            ciudades,
            campanias,
            areas,
            centros_costo: centrosCosto,
            cargos,
            tipos_contrato: tiposContrato,
            modalidades,
            oleadas,
            estados_contrato: estadosContrato,
            entidades_eps: entidades.filter(e => e.tipo === 'EPS'),
            entidades_arl: entidades.filter(e => e.tipo === 'ARL'),
            entidades_afp: entidades.filter(e => e.tipo === 'AFP'),
            entidades_cesantias: entidades.filter(e => e.tipo === 'CESANTIAS'),
            entidades_caja: entidades.filter(e => e.tipo === 'CAJA'),
            bancos,
            tipos_cuenta: tiposCuenta,
            tipos_direccion: tiposDireccion,
            zonas_direccion: zonasDireccion,
            tipos_vivienda: tiposVivienda,
            parentescos,
            tipos_novedad: tiposNovedad,
            tipos_soporte_novedad: tiposSoporteNovedad,
            tipos_traspaso: tiposTraspaso,
            tipos_soporte_traspaso: tiposSoporteTraspaso,
            tipos_retiro: tiposRetiro,
            salarios_referencia: salariosReferencia,
            tipos_vacuna: tiposVacuna,
            tipos_recurso: tiposRecurso,
            empresas,
            clases_contrato: clasesContrato,
            periodos_pago: periodosPago,
            clasificaciones_dian: clasificacionesDian,
            tipos_sena: tiposSena,
            tipos_cotizante: tiposCotizante,
            subtipos_cotizante: subtiposCotizante,
            empleados,
            jefes_inmediatos: jefesInmediatos,
            jefes_area: jefesArea,
            directores_area: directoresArea,
            cadenas_jefatura: cadenasJefatura
        };
    }

    static async getGastoTotal() {
        const [rows] = await db.query(`
            SELECT
                (SELECT COUNT(*) FROM users_company) AS total_empleados,
                SUM(hs.salario)      AS gasto_mensual_total,
                SUM(hs.salario) * 12 AS gasto_anual_total,
                AVG(hs.salario)      AS salario_promedio
            FROM historial_salarial hs
            JOIN contrato c ON hs.contrato_idcontrato = c.idcontrato
            WHERE hs.fecha_vigencia_fin IS NULL
        `);
        return rows[0];
    }

    static async getActivos(ucId) {
        const [rows] = await db.query(`
            SELECT
                a.*,
                u.full_name AS created_by_name
            FROM activos a
            LEFT JOIN users u ON a.created_by_id = u.id
            WHERE a.agente_id = ?
            ORDER BY a.created_at DESC
        `, [ucId]);
        return rows;
    }

    static async assignActivo(ucId, activoId) {
        const [result] = await db.query(
            'UPDATE activos SET agente_id = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
            [ucId, activoId]
        );
        return result.affectedRows > 0;
    }

    static async unassignActivo(activoId) {
        const [result] = await db.query(
            'UPDATE activos SET agente_id = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
            [activoId]
        );
        return result.affectedRows > 0;
    }
}

module.exports = UserCompany;
