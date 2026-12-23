-- =====================================================================
-- 132 — Recargo nocturno del turno y noche en domingos y festivos (asistencia.md §173)
--
-- 1. Clase nueva de hora extra: extra nocturna dominical o festiva (HEN-F), 100 + 75 + 90 = 265 % del valor hora.
--    MySQL no agrega un valor suelto a un ENUM: se reescribe completo, con los cinco de antes en su orden.
-- 2. Parámetro recargo_nocturno_desde = 2026-12-01: desde esa fecha se paga el recargo nocturno (35 %) del turno
--    ordinario según lo trabajado (sin pasar de la malla), la noche de domingos y festivos dentro del turno lleva el
--    35 % además del 190 %, y la noche de domingo o festivo fuera del turno (o del domingo sin descanso) va como HEN-F.
--    Antes de esa fecha todo sale como antes. Nada guardado se recalcula: el recargo del turno se calcula al consultar.
--
-- Va ANTES del código: el código nuevo guarda tramos con la clase nueva. Idempotente.
-- =====================================================================

ALTER TABLE `hora_extra_tramo`
    MODIFY COLUMN `clase` ENUM(
        'recargo_nocturno',
        'extras_diurnas',
        'extras_nocturnas',
        'dominicales_festivas',
        'extras_dominicales_festivas',
        'extras_nocturnas_dominicales_festivas'
    ) NOT NULL;

ALTER TABLE `hora_extra`
    MODIFY COLUMN `clase` ENUM(
        'recargo_nocturno',
        'extras_diurnas',
        'extras_nocturnas',
        'dominicales_festivas',
        'extras_dominicales_festivas',
        'extras_nocturnas_dominicales_festivas'
    ) NOT NULL DEFAULT 'extras_diurnas';

INSERT INTO asistencia_parametro (clave, valor, tipo_dato, descripcion) VALUES
  ('recargo_nocturno_desde', '2026-12-01', 'texto', 'Desde qué fecha se paga el recargo nocturno del turno y la noche de domingos y festivos (§173)')
ON DUPLICATE KEY UPDATE clave = clave;
