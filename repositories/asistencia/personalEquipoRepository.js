const db = require('../../config/db');
const { gestorDe } = require('./equipoRepository');

// Personal del equipo (asistencia.md §115): solo las columnas laborales del contrato vigente de las fichas dadas.
// A propósito no se leen datos personales (fecha de nacimiento, dirección, teléfono, correo, contactos), salario,
// seguridad social, cuentas ni documentos: lo que no se consulta no se puede filtrar por error.
// `directo` = esta ficha la gestiona (le asigna horario); el resto es de su árbol en consulta.
const persona = (alias) => `CONCAT_WS(' ', ${alias}.primer_nombre, ${alias}.segundo_nombre, ${alias}.primer_apellido, ${alias}.segundo_apellido)`;

async function laboralesDe(ids, raizUsersCompanyId, conn = db) {
    if (!ids.length) return [];
    const [filas] = await conn.query(
        `SELECT uc.id, uc.created_at AS registrado_en, uc.numero_identificacion, uc.primer_nombre, uc.segundo_nombre, uc.primer_apellido, uc.segundo_apellido,
                esc.nombre AS estado_contrato, cli.nombre AS cliente, cam.nombre AS campania, ar.nombre AS area,
                car.nombre AS cargo, cc.nombre AS centro_costo, cc.codigo AS centro_costo_codigo, ct.nombre AS ciudad_trabajo,
                c.piso, mo.nombre AS modalidad, ol.nombre AS oleada, emp.nombre AS empresa, tc.nombre AS tipo_contrato,
                c.fecha_ingreso, c.fecha_fin_periodo_prueba, c.fecha_fin_contrato,
                ${persona('da')} AS director_area, ${persona('ja')} AS jefe_area, ${persona('ji')} AS jefe_inmediato,
                ${persona('ga')} AS gestor_asistencia, ${persona('ana')} AS analista_encargado,
                (${gestorDe('c')} = ?) AS directo
           FROM users_company uc
           JOIN contrato c ON c.idcontrato = (SELECT MAX(c2.idcontrato) FROM contrato c2 WHERE c2.users_company_id = uc.id)
           JOIN estado_contrato esc ON esc.idestado_contrato = c.estado_contrato_idestado_contrato
           LEFT JOIN cliente cli ON cli.idCliente = c.Cliente_idCliente
           LEFT JOIN campania cam ON cam.idcampania = c.campania_idcampania
           LEFT JOIN area ar ON ar.idarea = c.area_idarea
           LEFT JOIN cargo car ON car.idcargo = c.cargo_idcargo
           LEFT JOIN centro_costo cc ON cc.idcentro_costo = c.centro_costo_idcentro_costo
           LEFT JOIN ciudad ct ON ct.idciudad = c.ciudad_idciudad
           LEFT JOIN modalidad mo ON mo.idmodalidad = c.modalidad_idmodalidad
           LEFT JOIN oleada ol ON ol.idoleada = c.oleada_idoleada
           LEFT JOIN empresa emp ON emp.idempresa = c.empresa_id
           LEFT JOIN tipo_contrato tc ON tc.idtipo_contrato = c.tipo_contrato_idtipo_contrato
           LEFT JOIN users_company da  ON da.id = c.director_area_id
           LEFT JOIN users_company ja  ON ja.id = c.jefe_area_id
           LEFT JOIN users_company ji  ON ji.id = c.jefe_inmediato_id
           LEFT JOIN users_company ga  ON ga.id = c.gestor_asistencia_id
           LEFT JOIN users_company ana ON ana.id = c.analista_encargado_id
          WHERE uc.id IN (?)
            AND esc.nombre IN ('activo', 'periodo_prueba')
            AND NOT EXISTS (SELECT 1 FROM retiro r WHERE r.contrato_idcontrato = c.idcontrato)
          ORDER BY uc.created_at DESC, uc.id DESC`, // del registro más reciente al más antiguo
        [raizUsersCompanyId, ids]
    );
    return filas;
}

module.exports = { laboralesDe };
