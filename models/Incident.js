const db = require('../config/db');

class Incident {
    static async getAll(status = null, assignedTo = null, userRole = null, userSede = null, userDepartamento = null, userId = null, filters = {}) {
        try {
            // Si se pasan datos del usuario, usar la lógica de visibilidad SIEMPRE
            if (userRole && userId) {
                return await this.getVisibleForUser(userRole, userSede, status, assignedTo, filters, userDepartamento, userId);
            }
            
            // Lógica sin restricciones SOLO para casos especiales (migraciones, scripts, etc.)
            let query = `
                SELECT 
                    i.id,
                    i.failure_type,
                    i.description,
                    i.status,
                    i.created_at,
                    i.updated_at,
                    w.station_code,
                    w.location_details,
                    w.sede,
                    w.departamento,
                    w.site,
                    w.anydesk_address,
                    w.advisor_cedula,
                    w.anydesk_password,
                    w.modalidad,
                    reporter.full_name AS reported_by_name,
                    assigned.full_name AS assigned_to_name,
                    assigned.id AS assigned_to_id
                FROM incidents i
                JOIN workstations w ON i.workstation_id = w.id
                JOIN users reporter ON i.reported_by_id = reporter.id
                LEFT JOIN users assigned ON i.assigned_to_id = assigned.id
                WHERE 1=1
            `;
            
            const params = [];
            
            if (status) {
                query += ' AND i.status = ?';
                params.push(status);
            }
            
            if (assignedTo) {
                query += ' AND i.assigned_to_id = ?';
                params.push(assignedTo);
            }
            
            query += ' ORDER BY i.created_at DESC';
            
            const [rows] = await db.query(query, params);
            return rows;
        } catch (error) {
            throw error;
        }
    }

    static async getById(id) {
        try {
            const [rows] = await db.query(`
                SELECT 
                    i.*,
                    w.station_code,
                    w.location_details,
                    w.sede,
                    w.departamento,
                    w.site,
                    w.anydesk_address,
                    w.advisor_cedula,
                    w.anydesk_password,
                    w.modalidad,
                    reporter.full_name AS reported_by_name,
                    assigned.full_name AS assigned_to_name
                FROM incidents i
                JOIN workstations w ON i.workstation_id = w.id
                JOIN users reporter ON i.reported_by_id = reporter.id
                LEFT JOIN users assigned ON i.assigned_to_id = assigned.id
                WHERE i.id = ?
            `, [id]);
            return rows[0];
        } catch (error) {
            throw error;
        }
    }

    static async create(incidentData) {
        const connection = await db.getConnection();
        
        try {
            await connection.beginTransaction();

            const { workstation_id, reported_by_id, failure_type, description } = incidentData;
            
            const [result] = await connection.query(`
                INSERT INTO incidents (workstation_id, reported_by_id, failure_type, description, status) 
                VALUES (?, ?, ?, ?, 'pendiente')
            `, [workstation_id, reported_by_id, failure_type, description]);

            const incidentId = result.insertId;

            // Registrar en el historial
            await connection.query(`
                INSERT INTO incident_history (incident_id, user_id, action, details) 
                VALUES (?, ?, 'Creación', 'Incidencia creada por el supervisor')
            `, [incidentId, reported_by_id]);

            await connection.commit();
            
            return { id: incidentId, ...incidentData, status: 'pendiente' };
        } catch (error) {
            await connection.rollback();
            throw error;
        } finally {
            connection.release();
        }
    }

    static async assignTechnician(incidentId, technicianId, assignedBy) {
        const connection = await db.getConnection();
        
        try {
            await connection.beginTransaction();

            const [result] = await connection.query(`
                UPDATE incidents 
                SET assigned_to_id = ?, status = 'en_proceso', updated_at = CURRENT_TIMESTAMP 
                WHERE id = ? AND status = 'pendiente'
            `, [technicianId, incidentId]);

            if (result.affectedRows === 0) {
                throw new Error('No se pudo asignar técnico. La incidencia no existe o no está pendiente.');
            }

            // Registrar en el historial
            const [techUser] = await connection.query('SELECT full_name FROM users WHERE id = ?', [technicianId]);
            const techName = techUser[0]?.full_name || 'Técnico';

            await connection.query(`
                INSERT INTO incident_history (incident_id, user_id, action, details) 
                VALUES (?, ?, 'Asignación de técnico', ?)
            `, [incidentId, assignedBy, `Asignado a: ${techName}`]);

            await connection.commit();
            return true;
        } catch (error) {
            await connection.rollback();
            throw error;
        } finally {
            connection.release();
        }
    }

    static async reassignTechnician(incidentId, newTechnicianId, reassignedBy, reason = '') {
        const connection = await db.getConnection();
        
        try {
            await connection.beginTransaction();

            // Obtener información actual de la incidencia
            const [currentIncident] = await connection.query(`
                SELECT i.*, u.full_name as current_tech_name 
                FROM incidents i 
                LEFT JOIN users u ON i.assigned_to_id = u.id 
                WHERE i.id = ? AND i.status != 'aprobado'
            `, [incidentId]);

            if (currentIncident.length === 0) {
                throw new Error('No se pudo reasignar. La incidencia no existe o ya fue aprobada.');
            }

            const incident = currentIncident[0];

            // Actualizar la asignación (funciona en cualquier estado excepto 'aprobado')
            // Si está en 'pendiente', cambiarlo a 'en_proceso'
            let newStatus = incident.status;
            if (incident.status === 'pendiente') {
                newStatus = 'en_proceso';
            }

            const [result] = await connection.query(`
                UPDATE incidents 
                SET assigned_to_id = ?, status = ?, updated_at = CURRENT_TIMESTAMP 
                WHERE id = ? AND status != 'aprobado'
            `, [newTechnicianId, newStatus, incidentId]);

            if (result.affectedRows === 0) {
                throw new Error('No se pudo reasignar técnico.');
            }

            // Obtener información del nuevo técnico
            const [newTechUser] = await connection.query('SELECT full_name FROM users WHERE id = ?', [newTechnicianId]);
            const newTechName = newTechUser[0]?.full_name || 'Técnico';

            // Registrar en el historial
            const details = `Reasignado de "${incident.current_tech_name || 'Técnico anterior'}" a "${newTechName}"${reason ? `. Motivo: ${reason}` : ''}`;
            
            await connection.query(`
                INSERT INTO incident_history (incident_id, user_id, action, details) 
                VALUES (?, ?, 'Reasignación de técnico', ?)
            `, [incidentId, reassignedBy, details]);

            await connection.commit();
            return true;
        } catch (error) {
            await connection.rollback();
            throw error;
        } finally {
            connection.release();
        }
    }

    static async markAsResolved(incidentId, technicianId, resolutionNotes = '') {
        const connection = await db.getConnection();
        
        try {
            await connection.beginTransaction();

            const [result] = await connection.query(`
                UPDATE incidents 
                SET status = 'en_supervision', updated_at = CURRENT_TIMESTAMP 
                WHERE id = ? AND assigned_to_id = ? AND status = 'en_proceso'
            `, [incidentId, technicianId]);

            if (result.affectedRows === 0) {
                throw new Error('No se pudo marcar como resuelto. Verifica que tengas asignada esta incidencia.');
            }

            // Registrar en el historial
            await connection.query(`
                INSERT INTO incident_history (incident_id, user_id, action, details) 
                VALUES (?, ?, 'Marcado como resuelto', ?)
            `, [incidentId, technicianId, `Técnico reporta solución: ${resolutionNotes}`]);

            await connection.commit();
            return true;
        } catch (error) {
            await connection.rollback();
            throw error;
        } finally {
            connection.release();
        }
    }

    static async approve(incidentId, supervisorId, approvalNotes = '') {
        const connection = await db.getConnection();
        
        try {
            await connection.beginTransaction();

            const [result] = await connection.query(`
                UPDATE incidents 
                SET status = 'aprobado', updated_at = CURRENT_TIMESTAMP 
                WHERE id = ? AND status = 'en_supervision'
            `, [incidentId]);

            if (result.affectedRows === 0) {
                throw new Error('No se pudo aprobar. La incidencia no está en supervisión.');
            }

            // Registrar en el historial
            await connection.query(`
                INSERT INTO incident_history (incident_id, user_id, action, details) 
                VALUES (?, ?, 'Aprobado por supervisor', ?)
            `, [incidentId, supervisorId, `Incidencia aprobada: ${approvalNotes}`]);

            await connection.commit();
            return true;
        } catch (error) {
            await connection.rollback();
            throw error;
        } finally {
            connection.release();
        }
    }

    static async reject(incidentId, supervisorId, rejectionReason) {
        const connection = await db.getConnection();

        try {
            await connection.beginTransaction();

            const [result] = await connection.query(`
                UPDATE incidents
                SET status = 'en_proceso', updated_at = CURRENT_TIMESTAMP
                WHERE id = ? AND status = 'en_supervision'
            `, [incidentId]);

            if (result.affectedRows === 0) {
                throw new Error('No se pudo rechazar. La incidencia no está en supervisión.');
            }

            // Registrar en el historial
            await connection.query(`
                INSERT INTO incident_history (incident_id, user_id, action, details)
                VALUES (?, ?, 'Rechazado por supervisor', ?)
            `, [incidentId, supervisorId, `Motivo del rechazo: ${rejectionReason}`]);

            await connection.commit();
            return true;
        } catch (error) {
            await connection.rollback();
            throw error;
        } finally {
            connection.release();
        }
    }

    static async returnToCreator(incidentId, technicianId, returnReason) {
        const connection = await db.getConnection();

        try {
            await connection.beginTransaction();

            // Obtener información actual de la incidencia
            const [currentIncident] = await connection.query(`
                SELECT i.*, u.full_name as technician_name, creator.full_name as creator_name
                FROM incidents i
                LEFT JOIN users u ON i.assigned_to_id = u.id
                LEFT JOIN users creator ON i.reported_by_id = creator.id
                WHERE i.id = ? AND i.assigned_to_id = ? AND i.status = 'en_proceso'
            `, [incidentId, technicianId]);

            if (currentIncident.length === 0) {
                throw new Error('No se pudo devolver. La incidencia no está asignada a ti o no está en proceso.');
            }

            const incident = currentIncident[0];
            const newReturnCount = (incident.return_count || 0) + 1;

            // Actualizar incidencia: cambiar estado a 'devuelto' y registrar devolución
            // IMPORTANTE: Mantener assigned_to_id para que el mismo técnico continúe después de la corrección
            const [result] = await connection.query(`
                UPDATE incidents
                SET
                    status = 'devuelto',
                    returned_by_id = ?,
                    return_reason = ?,
                    returned_at = CURRENT_TIMESTAMP,
                    return_count = ?,
                    updated_at = CURRENT_TIMESTAMP
                WHERE id = ? AND assigned_to_id = ? AND status = 'en_proceso'
            `, [technicianId, returnReason, newReturnCount, incidentId, technicianId]);

            if (result.affectedRows === 0) {
                throw new Error('No se pudo devolver la incidencia.');
            }

            // Registrar en el historial
            const techName = incident.technician_name || 'Técnico';
            await connection.query(`
                INSERT INTO incident_history (incident_id, user_id, action, details)
                VALUES (?, ?, 'Devuelto por técnico', ?)
            `, [incidentId, technicianId, `${techName} devolvió la incidencia. Motivo: ${returnReason}`]);

            await connection.commit();
            return true;
        } catch (error) {
            await connection.rollback();
            throw error;
        } finally {
            connection.release();
        }
    }

    static async correctAndResubmit(incidentId, creatorId, corrections) {
        const connection = await db.getConnection();
        
        try {
            await connection.beginTransaction();
            
            // Verificar que el usuario sea el creador y la incidencia esté devuelta
            const [currentIncident] = await connection.query(`
                SELECT * FROM incidents 
                WHERE id = ? AND reported_by_id = ? AND status = 'devuelto'
            `, [incidentId, creatorId]);
            
            if (currentIncident.length === 0) {
                throw new Error('No puedes corregir esta incidencia. Verifica que seas el creador y que esté devuelta.');
            }

            // Preparar campos para actualizar
            let updateFields = [];
            let updateValues = [];

            if (corrections.description !== undefined) {
                updateFields.push('description = ?');
                updateValues.push(corrections.description);
            }

            if (corrections.anydesk_address !== undefined) {
                updateFields.push('anydesk_address = ?');
                updateValues.push(corrections.anydesk_address);
            }

            if (corrections.advisor_cedula !== undefined) {
                updateFields.push('advisor_cedula = ?');
                updateValues.push(corrections.advisor_cedula);
            }

            if (corrections.puesto_numero !== undefined) {
                updateFields.push('puesto_numero = ?');
                updateValues.push(corrections.puesto_numero);
            }

            if (corrections.failure_type !== undefined) {
                updateFields.push('failure_type = ?');
                updateValues.push(corrections.failure_type);
            }

            // Campos obligatorios para resetear el estado
            // IMPORTANTE: Volver a 'en_proceso' para que continúe con el mismo técnico
            updateFields.push('status = ?', 'returned_by_id = ?', 'return_reason = ?', 'returned_at = ?', 'updated_at = CURRENT_TIMESTAMP');
            updateValues.push('en_proceso', null, null, null);
            updateValues.push(incidentId);

            // Actualizar la incidencia con las correcciones
            const [result] = await connection.query(`
                UPDATE incidents 
                SET ${updateFields.join(', ')}
                WHERE id = ?
            `, updateValues);

            if (result.affectedRows === 0) {
                throw new Error('No se pudo actualizar la incidencia');
            }
            
            // Registrar en el historial
            const correctionDetails = Object.keys(corrections)
                .filter(key => corrections[key] !== undefined)
                .map(key => `${key}: ${corrections[key]}`)
                .join(', ');

            await connection.query(`
                INSERT INTO incident_history (incident_id, user_id, action, details)
                VALUES (?, ?, 'Corregido y reenviado', ?)
            `, [incidentId, creatorId, `Correcciones aplicadas: ${correctionDetails}. Devuelto al técnico asignado para continuar.`]);
            
            await connection.commit();
            return true;
        } catch (error) {
            await connection.rollback();
            throw error;
        } finally {
            connection.release();
        }
    }

    static async getHistory(incidentId) {
        try {
            const [rows] = await db.query(`
                SELECT 
                    ih.*,
                    u.full_name AS user_name,
                    tr.rating as technician_rating,
                    tr.feedback as rating_feedback,
                    rater.full_name as rated_by_name
                FROM incident_history ih
                JOIN users u ON ih.user_id = u.id
                LEFT JOIN technician_ratings tr ON ih.incident_id = tr.incident_id 
                    AND ih.action = 'approved'
                LEFT JOIN users rater ON tr.rated_by_id = rater.id
                WHERE ih.incident_id = ?
                ORDER BY ih.timestamp ASC
            `, [incidentId]);
            return rows;
        } catch (error) {
            throw error;
        }
    }

    static async getApprovedIncidents() {
        try {
            const [rows] = await db.query(`
                SELECT 
                    i.id,
                    i.failure_type,
                    i.description,
                    i.created_at,
                    i.updated_at,
                    w.station_code,
                    w.location_details,
                    w.sede,
                    w.departamento,
                    w.site,
                    w.anydesk_address,
                    w.advisor_cedula,
                    w.anydesk_password,
                    w.modalidad,
                    reporter.full_name AS reported_by_name,
                    assigned.full_name AS technician_name
                FROM incidents i
                JOIN workstations w ON i.workstation_id = w.id
                JOIN users reporter ON i.reported_by_id = reporter.id
                LEFT JOIN users assigned ON i.assigned_to_id = assigned.id
                WHERE i.status = 'aprobado'
                ORDER BY i.updated_at DESC
            `);
            return rows;
        } catch (error) {
            throw error;
        }
    }

    static async getApprovedIncidentsForUser(userRole, userSede, userDepartamento = null, userId = null) {
        try {
            let query = `
                SELECT 
                    i.id,
                    i.failure_type,
                    i.description,
                    i.created_at,
                    i.updated_at,
                    w.station_code,
                    w.location_details,
                    w.sede,
                    w.departamento,
                    w.site,
                    w.anydesk_address,
                    w.advisor_cedula,
                    w.anydesk_password,
                    w.modalidad,
                    reporter.full_name AS reported_by_name,
                    assigned.full_name AS technician_name
                FROM incidents i
                JOIN workstations w ON i.workstation_id = w.id
                JOIN users reporter ON i.reported_by_id = reporter.id
                LEFT JOIN users assigned ON i.assigned_to_id = assigned.id
                WHERE i.status = 'aprobado'
            `;
            
            const params = [];
            
            // Filtros de visibilidad por rol y sede
            if (userRole === 'technician') {
                // Técnicos de Bogotá y Villavicencio pueden ver Barranquilla (trabajo remoto)
                if (userSede === 'bogota') {
                    query += ' AND w.sede IN ("bogota", "barranquilla")';
                } else {
                    // Otros técnicos solo ven su sede
                    query += ' AND w.sede = ?';
                    params.push(userSede);
                }
            } else if (userRole === 'supervisor') {
                // Supervisores ven incidencias de su sede (mantener lógica original)
                if (userSede === 'bogota') {
                    query += ' AND w.sede IN ("bogota", "barranquilla")';
                } else {
                    query += ' AND w.sede = ?';
                    params.push(userSede);
                }
            } else if (userRole === 'jefe_operaciones') {
                // Jefes de operaciones ven incidencias de su sede y departamento, y siempre las que ellos
                // mismos reportaron aunque el puesto sea de otro departamento (si no, no podían aprobarlas).
                query += ' AND ((w.sede = ? AND w.departamento = ?) OR i.reported_by_id = ?)';
                params.push(userSede);
                params.push(userDepartamento);
                params.push(userId);
            }
            
            // GARANTIZADO: Solo admins, técnicos, supervisores y jefes de operaciones pueden ver más incidencias
            // TODOS los demás (coordinadores, administrativos, etc.) solo ven SUS PROPIAS incidencias
            if (userRole !== 'admin' && userRole !== 'technician' && userRole !== 'supervisor' && userRole !== 'jefe_operaciones') {
                query += ' AND i.reported_by_id = ?';
                params.push(userId);
            }
            // Solo admin ve todo
            
            query += ' ORDER BY i.updated_at DESC';
            
            const [rows] = await db.query(query, params);
            return rows;
        } catch (error) {
            throw error;
        }
    }

    static async getVisibleForUser(userRole, userSede, status = null, assignedTo = null, filters = {}, userDepartamento = null, userId = null) {
        try {
            let query = `
                SELECT 
                    i.id,
                    i.failure_type,
                    i.description,
                    i.status,
                    i.created_at,
                    i.updated_at,
                    w.station_code,
                    w.location_details,
                    w.sede,
                    w.departamento,
                    w.site,
                    w.anydesk_address,
                    w.advisor_cedula,
                    w.anydesk_password,
                    w.modalidad,
                    reporter.full_name AS reported_by_name,
                    assigned.full_name AS assigned_to_name,
                    assigned.id AS assigned_to_id,
                    latest_reassign.timestamp as last_reassign_date,
                    CASE 
                        WHEN latest_reassign.timestamp IS NOT NULL 
                        AND latest_reassign.timestamp > DATE_SUB(NOW(), INTERVAL 48 HOUR)
                        THEN 1 
                        ELSE 0 
                    END as is_recently_reassigned
                FROM incidents i
                JOIN workstations w ON i.workstation_id = w.id
                JOIN users reporter ON i.reported_by_id = reporter.id
                LEFT JOIN users assigned ON i.assigned_to_id = assigned.id
                LEFT JOIN (
                    SELECT 
                        ih1.incident_id,
                        ih1.timestamp
                    FROM incident_history ih1
                    WHERE ih1.action = 'Reasignación de técnico'
                    AND ih1.timestamp = (
                        SELECT MAX(ih2.timestamp)
                        FROM incident_history ih2
                        WHERE ih2.incident_id = ih1.incident_id
                        AND ih2.action = 'Reasignación de técnico'
                    )
                ) latest_reassign ON i.id = latest_reassign.incident_id
                WHERE 1=1
            `;
            
            const params = [];
            
            // Filtros de visibilidad por rol y sede
            if (userRole === 'technician') {
                // Técnicos de Bogotá y Villavicencio pueden ver Barranquilla (trabajo remoto)
                if (userSede === 'bogota') {
                    query += ' AND w.sede IN ("bogota", "barranquilla")';
                } else {
                    // Otros técnicos solo ven su sede
                    query += ' AND w.sede = ?';
                    params.push(userSede);
                }
            } else if (userRole === 'supervisor') {
                // Supervisores ven incidencias de su sede (mantener lógica original)
                if (userSede === 'bogota') {
                    query += ' AND w.sede IN ("bogota", "barranquilla")';
                } else {
                    query += ' AND w.sede = ?';
                    params.push(userSede);
                }
            } else if (userRole === 'jefe_operaciones') {
                // Jefes de operaciones ven todas las incidencias de su departamento en su sede, y siempre las
                // que ellos mismos reportaron aunque el puesto sea de otro departamento: antes una incidencia
                // en un puesto de Obama de un jefe de Claro quedaba en supervisión sin que pudiera verla ni aprobarla.
                query += ' AND ((w.sede = ? AND w.departamento = ?) OR i.reported_by_id = ?)';
                params.push(userSede);
                params.push(userDepartamento);
                params.push(userId);
            }
            
            // GARANTIZADO: Solo roles administrativos específicos ven sus propias incidencias
            // Coordinadores y administrativos solo ven SUS PROPIAS incidencias
            // Jefes de operaciones ven TODAS las incidencias de su departamento/sede (pueden supervisar a coordinadores)
            if (userRole === 'coordinador' || userRole === 'administrativo') {
                query += ' AND i.reported_by_id = ?';
                params.push(userId);
            }
            // Solo admin ve todo
            
            // Lógica especial para incidencias en supervisión:
            // Admin y jefe_operaciones ven todas las incidencias en supervisión de su ámbito
            // Otros roles (coordinadores, administrativos, etc.) solo ven las que reportaron
            if (status === 'en_supervision' && userRole !== 'admin' && userRole !== 'jefe_operaciones') {
                query += ' AND i.status = ? AND i.reported_by_id = ?';
                params.push(status);
                params.push(userId);
            } else if (status) {
                query += ' AND i.status = ?';
                params.push(status);
            }
            
            if (assignedTo) {
                query += ' AND i.assigned_to_id = ?';
                params.push(assignedTo);
            }
            
            // Filtros de campaña y sede (solo para admin)
            if (filters.departamento) {
                if (filters.departamento === 'administrativo') {
                    // Para administrativo, filtrar por el rol del reporter
                    query += ' AND reporter.role = "administrativo"';
                } else {
                    // Para otros departamentos, filtrar por el departamento de la workstation
                    query += ' AND w.departamento = ?';
                    params.push(filters.departamento);
                }
            }
            
            if (filters.sede && userRole === 'admin') {
                // Solo admin puede filtrar por sede
                query += ' AND w.sede = ?';
                params.push(filters.sede);
            }

            // Filtro por rol del creador (para admin en vista de supervisión)
            if (filters.creador && userRole === 'admin') {
                query += ' AND reporter.role = ?';
                params.push(filters.creador);
            }

            // Filtro por tiempo en supervisión (para admin en vista de supervisión)
            if (filters.tiempo_supervision && userRole === 'admin') {
                const now = new Date();
                if (filters.tiempo_supervision === 'hoy') {
                    // Incidencias resueltas hoy
                    query += ' AND DATE(i.updated_at) = CURDATE()';
                } else if (filters.tiempo_supervision === '3dias') {
                    // Más de 3 días en supervisión
                    query += ' AND TIMESTAMPDIFF(HOUR, i.updated_at, NOW()) > 72';
                } else if (filters.tiempo_supervision === 'semana') {
                    // Más de 7 días en supervisión
                    query += ' AND TIMESTAMPDIFF(HOUR, i.updated_at, NOW()) > 168';
                } else if (filters.tiempo_supervision === 'mes') {
                    // Más de 30 días en supervisión
                    query += ' AND TIMESTAMPDIFF(HOUR, i.updated_at, NOW()) > 720';
                }
            }
            
            query += ' ORDER BY i.created_at DESC';
            
            const [rows] = await db.query(query, params);
            return rows;
        } catch (error) {
            throw error;
        }
    }

    static async hasActiveIncident(workstationId) {
        try {
            const [rows] = await db.query(`
                SELECT id, status FROM incidents
                WHERE workstation_id = ?
                AND status IN ('pendiente', 'en_proceso', 'en_supervision', 'devuelto')
                LIMIT 1
            `, [workstationId]);
            return rows[0] || null;
        } catch (error) {
            throw error;
        }
    }

    static async hasActiveIncidentByAnydesk(anydeskAddress) {
        try {
            const [rows] = await db.query(`
                SELECT i.id, i.status, w.station_code
                FROM incidents i
                JOIN workstations w ON i.workstation_id = w.id
                WHERE w.anydesk_address = ?
                AND i.status IN ('pendiente', 'en_proceso', 'en_supervision', 'devuelto')
                LIMIT 1
            `, [anydeskAddress]);
            return rows[0] || null;
        } catch (error) {
            throw error;
        }
    }

    static async getReturnedIncidents(userRole, userSede, userDepartamento, userId) {
        try {
            let query = `
                SELECT 
                    i.id,
                    i.failure_type,
                    i.description,
                    i.status,
                    i.created_at,
                    i.updated_at,
                    i.return_reason,
                    i.returned_at,
                    i.return_count,
                    w.station_code,
                    w.location_details,
                    w.sede,
                    w.departamento,
                    w.site,
                    w.anydesk_address,
                    w.advisor_cedula,
                    w.anydesk_password,
                    w.modalidad,
                    reporter.full_name AS reported_by_name,
                    returned_by.full_name AS returned_by_name
                FROM incidents i
                JOIN workstations w ON i.workstation_id = w.id
                JOIN users reporter ON i.reported_by_id = reporter.id
                LEFT JOIN users returned_by ON i.returned_by_id = returned_by.id
                WHERE i.status = 'devuelto'
            `;
            
            const params = [];
            
            // Aplicar filtros según el rol y permisos del usuario
            if (userRole === 'admin') {
                // Admin ve todas las incidencias devueltas
            } else if (userRole === 'coordinador' || userRole === 'jefe_operaciones' || userRole === 'supervisor' || userRole === 'administrativo') {
                // Solo ver incidencias devueltas que ellos crearon
                query += ' AND i.reported_by_id = ?';
                params.push(userId);
            } else {
                // Otros roles no deberían ver incidencias devueltas
                return [];
            }
            
            query += ' ORDER BY i.returned_at DESC';
            
            const [rows] = await db.query(query, params);
            return rows;
        } catch (error) {
            throw error;
        }
    }
}

module.exports = Incident;