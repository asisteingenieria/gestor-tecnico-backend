-- =====================================================================
-- 125 — Marcaciones del logeo de la intranet (asistencia.md §163)
--
-- Tecnología y otro staff que se mide por el molinete trabajan algunos días desde la casa (los sábados) y se loguean
-- en la intranet. Ese logeo se carga con scripts/cargarLogeoIntranet.js como entrada y salida del día, con
-- jornada_evento.origen = 'intranet', para que el detalle del día y los Excel digan "Intranet".
--
-- Va ANTES del código (el script inserta ese origen). Idempotente.
-- =====================================================================

SET @db := DATABASE();

SET @sql := IF(
  (SELECT COLUMN_TYPE FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'jornada_evento' AND COLUMN_NAME = 'origen') LIKE '%''intranet''%',
  'SELECT ''jornada_evento.origen ya tiene intranet'' AS aviso',
  'ALTER TABLE jornada_evento
     MODIFY COLUMN `origen` ENUM(''empleado'',''director'',''sistema'',''asislock'',''molinete'',''intranet'') NOT NULL DEFAULT ''empleado''');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;
