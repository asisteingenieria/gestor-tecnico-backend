-- 115: Traza de los horarios asignados: quién y a qué hora (claude/modulo recursoshumanos.md §67).
--
-- Workforce asigna y edita horarios de cualquier empleado por campaña y centro de costo, y ve quién asignó cada
-- horario y cuándo. `horario_asignado` ya guardaba quién (`creado_por_user_id` / `creado_por_cuenta_id`, el último
-- que lo asignó: el upsert lo reemplaza), pero no cuándo ni quién lo editó a mano.
--
-- 1. `asignado_en`: cuándo se asignó (o se volvió a asignar) el día, en UTC con NOW(3) del servidor. Los horarios
--    anteriores a esta migración quedan en NULL: no hay forma de saberlo.
-- 2. `modificado_por_user_id` / `modificado_por_cuenta_id` / `modificado_en`: la última edición manual del día
--    (PUT de un horario ya asignado). Una nueva asignación del día las limpia.
--
-- Va ANTES del código: el upsert y la edición de horarios nombran las columnas. Idempotente.

SET @existe := (SELECT COUNT(*) FROM information_schema.COLUMNS
                 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'horario_asignado' AND COLUMN_NAME = 'asignado_en');
SET @sql := IF(@existe = 0,
    'ALTER TABLE horario_asignado ADD COLUMN asignado_en DATETIME(3) NULL AFTER creado_por_cuenta_id',
    'DO 0');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @existe := (SELECT COUNT(*) FROM information_schema.COLUMNS
                 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'horario_asignado' AND COLUMN_NAME = 'modificado_por_user_id');
SET @sql := IF(@existe = 0,
    'ALTER TABLE horario_asignado ADD COLUMN modificado_por_user_id INT NULL AFTER asignado_en',
    'DO 0');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @existe := (SELECT COUNT(*) FROM information_schema.COLUMNS
                 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'horario_asignado' AND COLUMN_NAME = 'modificado_por_cuenta_id');
SET @sql := IF(@existe = 0,
    'ALTER TABLE horario_asignado ADD COLUMN modificado_por_cuenta_id INT NULL AFTER modificado_por_user_id',
    'DO 0');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @existe := (SELECT COUNT(*) FROM information_schema.COLUMNS
                 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'horario_asignado' AND COLUMN_NAME = 'modificado_en');
SET @sql := IF(@existe = 0,
    'ALTER TABLE horario_asignado ADD COLUMN modificado_en DATETIME(3) NULL AFTER modificado_por_cuenta_id',
    'DO 0');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
