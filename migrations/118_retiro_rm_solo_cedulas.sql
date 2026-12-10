-- =====================================================================
-- 118 — Fecha de retiro en la Red Maestra solo para personas puntuales (asistencia.md §122.1)
--
-- Desde §122 la fecha de retiro en la RM es solo de la campaña T&T. Desde §122.1 la registra solo quien esté en
-- este parámetro (cédulas separadas por comas): hoy Kevin Buitrago. Esa persona ve TODOS los retiros de T&T de
-- Claro (no solo su línea de mando), recibe el aviso de la campana y es la única que registra la fecha; nadie más
-- ve Equipo → Retiros. El admin sigue viéndolos y corrigiéndolos en la Red Maestra.
--
-- Se crea vacío (nadie); la cédula se pone con un UPDATE aparte que no se versiona
-- (Descargas/118b_retiro_rm_cedula_kevin.sql). Después del UPDATE: pm2 restart gestor-backend (los parámetros se
-- leen una vez y quedan en memoria). Va ANTES del código. Idempotente: si ya existe, no lo toca.
-- =====================================================================

INSERT INTO asistencia_parametro (clave, valor, tipo_dato, descripcion)
VALUES ('retiro_rm_cedulas', '', 'texto',
        'Cédulas (separadas por comas) de quienes registran la fecha de retiro en la Red Maestra de los retiros de T&T')
ON DUPLICATE KEY UPDATE clave = clave;
