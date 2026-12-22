-- =====================================================================
-- 130 — Mínimo de minutos para pagar una hora extra a medias (asistencia.md §171)
--
-- Una hora extra aprobada que se cumplió en parte se paga por horas: cada hora completa se paga y, de la hora
-- que quedó a medias, si la persona estuvo 35 minutos o más se paga la hora entera; con 34 o menos esa hora no se
-- paga. Si solo tenía una hora y estuvo menos de 35 minutos, queda "No cumplida" y no se paga, pero el detalle
-- (minutos que estuvo y último registro del molinete o de AsisLock) se sigue viendo.
--
-- No depende del código: sin el parámetro el código usa 35. Idempotente: si ya existe, no lo toca.
-- =====================================================================

INSERT INTO asistencia_parametro (clave, valor, tipo_dato, descripcion) VALUES
  ('minutos_minimos_hora_extra', '35', 'entero', 'Minutos mínimos de una hora extra a medias para pagarla completa (§171)')
ON DUPLICATE KEY UPDATE clave = clave;
