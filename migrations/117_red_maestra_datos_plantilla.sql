-- =====================================================================
-- 117_red_maestra_datos_plantilla.sql — La Red Maestra guarda la plantilla de Claro tal cual
-- (claude/modulo recursoshumanos.md §73).
--
-- Hasta la 101/102 el cargue solo tomaba la cédula (llave) y lo que ingresa el admin; CEDULA, NOMBRE,
-- CAMPAÑA y ESTADO AGENTE se mostraban desde la ficha de RRHH y lo del archivo se perdía. Ahora se guarda
-- también como lo escribe la RM, para que la pantalla y la descarga devuelvan la plantilla tal cual:
--
--   red_maestra.cedula_rm         cédula como viene en la RM (un PPT de 7 dígitos sin el prefijo 600)
--   red_maestra.nombre_rm         nombre completo como viene en la RM
--   red_maestra.sede_rm           SEDE RM ("ASISTE ING")
--   red_maestra.campania_rm       CAMPAÑA de la RM ("T&T INBOUND", "WCB MOVIL"…), distinta de la del Gestor
--   red_maestra.estado_agente_rm  ESTADO AGENTE de la RM (ACTIVO / BAJA); el de RRHH se sigue mostrando aparte
--   red_maestra_requerimiento.fecha_envio_texto  lo que trae FECHA DE ENVIO cuando no es una fecha ("PENDIENTE")
--   red_maestra_requerimiento.numero pasa a NULL: filas con estado/observación pero sin número de requerimiento
--   red_maestra_requerimiento.observacion  OBSERVACIÓN es texto libre, no lista (§73.2): se copia el valor de la
--                                          lista que tenía (observacion_id, que queda sin uso)
--
-- Requiere la 101 y la 102. Idempotente: cada cambio se aplica solo si falta. No compara texto entre tablas.
-- =====================================================================

SET @falta := (
    SELECT COUNT(*) = 0 FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'red_maestra' AND COLUMN_NAME = 'cedula_rm'
);
SET @sql := IF(@falta,
    'ALTER TABLE red_maestra
        ADD COLUMN cedula_rm VARCHAR(40) NULL AFTER users_company_id,
        ADD COLUMN nombre_rm VARCHAR(200) NULL AFTER cedula_rm,
        ADD COLUMN sede_rm VARCHAR(120) NULL AFTER nombre_rm,
        ADD COLUMN campania_rm VARCHAR(120) NULL AFTER sede_rm,
        ADD COLUMN estado_agente_rm VARCHAR(40) NULL AFTER campania_rm',
    'DO 0'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @falta := (
    SELECT COUNT(*) = 0 FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'red_maestra_requerimiento' AND COLUMN_NAME = 'fecha_envio_texto'
);
SET @sql := IF(@falta,
    'ALTER TABLE red_maestra_requerimiento
        ADD COLUMN fecha_envio_texto VARCHAR(120) NULL AFTER fecha_envio,
        MODIFY COLUMN numero VARCHAR(40) NULL',
    'DO 0'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @falta := (
    SELECT COUNT(*) = 0 FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'red_maestra_requerimiento' AND COLUMN_NAME = 'observacion'
);
SET @sql := IF(@falta,
    'ALTER TABLE red_maestra_requerimiento ADD COLUMN observacion VARCHAR(500) NULL AFTER fecha_envio_texto',
    'DO 0'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- Copia la observación que estaba en la lista (solo donde aún no hay texto; repetirla no cambia nada).
SET @safe_previo := @@SQL_SAFE_UPDATES;
SET SQL_SAFE_UPDATES = 0;
UPDATE red_maestra_requerimiento q
JOIN red_maestra_opcion o ON o.id = q.observacion_id
SET q.observacion = o.valor
WHERE q.observacion IS NULL;
SET SQL_SAFE_UPDATES = @safe_previo;
