-- =====================================================================
-- 129 — Índices de la vista de horas extra (asistencia.md §170)
--
-- La vista lee el mes completo una vez por minuto (caché) y filtra, agrupa y pagina en el servidor.
-- Estas consultas buscaban por rango de fechas sin índice que empezara por la fecha:
--   1. hora_extra por estado y rango de fechas (todas las del mes en cualquier estado).
--   2. horario_asignado por rango de fechas (domingos y festivos de la malla del mes).
--   3. historial_salarial: el salario vigente del contrato (fecha_vigencia_fin IS NULL).
-- Solo índices: no cambia datos. Idempotente (revisa information_schema antes de crear cada uno).
-- Va antes o después del código; sin ella todo funciona, más lento.
-- =====================================================================

SET @existe := (SELECT COUNT(*) FROM information_schema.STATISTICS
                 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'hora_extra' AND INDEX_NAME = 'idx_hora_extra_estado_fecha');
SET @sql := IF(@existe = 0, 'ALTER TABLE hora_extra ADD INDEX idx_hora_extra_estado_fecha (estado, fecha)', 'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @existe := (SELECT COUNT(*) FROM information_schema.STATISTICS
                 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'horario_asignado' AND INDEX_NAME = 'idx_horario_asignado_fecha');
SET @sql := IF(@existe = 0, 'ALTER TABLE horario_asignado ADD INDEX idx_horario_asignado_fecha (fecha, es_descanso)', 'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @existe := (SELECT COUNT(*) FROM information_schema.STATISTICS
                 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'historial_salarial' AND INDEX_NAME = 'idx_historial_salarial_vigente');
SET @sql := IF(@existe = 0, 'ALTER TABLE historial_salarial ADD INDEX idx_historial_salarial_vigente (contrato_idcontrato, fecha_vigencia_fin)', 'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;
