-- 120: Fecha de retiro en SSFF (SuccessFactors de Claro), opcional (claude/modulo recursoshumanos.md §75).
--
-- Contratación (recursosHumanos) o financiera la registran al crear o editar el retiro. No es obligatoria: NULL = no
-- se ha registrado. Se ve en la ficha del empleado y sale en el Excel de empleados.
--
-- Va ANTES del código: el INSERT/UPDATE del retiro nombran la columna. Idempotente.

SET @existe := (SELECT COUNT(*) FROM information_schema.COLUMNS
                 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'retiro' AND COLUMN_NAME = 'fecha_retiro_ssff');
SET @sql := IF(@existe = 0,
    'ALTER TABLE retiro ADD COLUMN fecha_retiro_ssff DATE NULL AFTER fecha_retiro',
    'DO 0');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
