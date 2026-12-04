-- =====================================================================
-- 116 — Horas extra autoaprobadas por persona (asistencia.md §113.2)
--
-- Las horas extra que crea un director nacen aprobadas (§94). Este parámetro suma la excepción por persona:
-- las cédulas de los jefes cuyas horas extra para su equipo también nacen aprobadas (lista separada por comas).
-- Se crea vacío (nadie); la cédula se pone con un UPDATE aparte, que no se versiona. Después del UPDATE hay que
-- reiniciar el backend (pm2 restart gestor-backend): los parámetros se leen una vez y quedan en memoria.
--
-- Sin esta migración el código funciona igual que antes (solo directores). Idempotente: si ya existe, no lo toca.
-- =====================================================================

INSERT INTO asistencia_parametro (clave, valor, tipo_dato, descripcion)
VALUES ('horas_extra_autoaprobadas_cedulas', '', 'texto',
        'Cédulas (separadas por comas) de los jefes cuyas horas extra nacen aprobadas al crearlas, además de los directores')
ON DUPLICATE KEY UPDATE clave = clave;
