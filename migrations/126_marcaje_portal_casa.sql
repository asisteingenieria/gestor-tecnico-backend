-- =====================================================================
-- 126 — Marcaje desde el portal en los días en casa (asistencia.md §164)
--
-- Tecnología y otro staff que se mide por el molinete trabajan los sábados desde la casa. Quien esté en
-- `marcaje_portal_cedulas` marca entrada y salida en el portal el día que es sábado o que su malla dice "Trabajo en
-- casa". Si no marca la salida, scripts/cerrarJornadasCasa.js (cron cada 15 min) la cierra a la hora programada
-- `marcaje_portal_cierre_min` minutos después de que termina el turno.
--
-- Las cédulas NO van aquí: van con Descargas/126b_marcaje_portal_cedulas.sql y luego `pm2 restart gestor-backend`
-- (los parámetros se leen una vez y quedan en memoria). Sin cédulas, nadie ve el botón.
-- Va ANTES del código. Idempotente.
-- =====================================================================

INSERT INTO asistencia_parametro (clave, valor, tipo_dato, descripcion)
VALUES ('marcaje_portal_cedulas', '', 'texto',
        'Cédulas (separadas por comas) del staff que marca entrada y salida en el portal los días en casa (sábados o malla en Trabajo en casa)')
ON DUPLICATE KEY UPDATE clave = clave;

INSERT INTO asistencia_parametro (clave, valor, tipo_dato, descripcion)
VALUES ('marcaje_portal_cierre_min', '30', 'entero',
        'Minutos después de la salida programada en que se cierra la jornada del portal que quedó sin salida')
ON DUPLICATE KEY UPDATE clave = clave;
