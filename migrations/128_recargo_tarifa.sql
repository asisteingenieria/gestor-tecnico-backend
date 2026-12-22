-- =====================================================================
-- 128 — Tarifas de recargos y horas extra con vigencia (asistencia.md §169)
--
-- El dinero de las horas extra se calculaba con salario / 240 y el dominical al 90 % (solo el
-- recargo). Desde ahora sale de esta tabla, igual que la hoja LIQUIDACION de Formulas.xlsx de nómina:
--   valor hora = salario / horas_mes  (Ley 2101/2021: 47 h → 235, 46 h → 230, 44 h → 220, 42 h → 210)
--   recargo nocturno            = pct_recargo_nocturno              (35 %)
--   extra diurna                = 100 % + pct_extra_diurna          (125 %)
--   extra nocturna              = 100 % + pct_extra_nocturna        (175 %)
--   dominical / festivo:
--     festivo de lunes a sábado trabajado = 100 % + pct_dominical (190 %, Formulas): el sueldo paga el
--       descanso del festivo, no el trabajo (festivo_paga_hora = 1).
--     domingo de malla con descanso en la semana (caso 3 de §160) = solo pct_dominical (90 %): esas horas
--       son de su semana ordinaria y ya están en el sueldo (domingo_paga_hora = 0). Festivo en domingo = domingo.
--     El domingo sin descanso en la semana (caso 1) ya va como extra dominical.
--   extra dominical / festiva   = 100 % + pct_extra_diurna + pct_dominical         (215 %)
-- El recargo dominical sube por la Ley 2466/2025: 75 % → 80 % (1-jul-2025) → 90 % (1-jul-2026) →
-- 100 % (1-jul-2027). Cada hora se paga con la tarifa vigente en su fecha.
--
-- Para un cambio de ley: INSERT de una fila nueva con su vigente_desde, sin tocar código.
-- Idempotente (CREATE IF NOT EXISTS + INSERT IGNORE). Va ANTES del código; sin ella el código usa la
-- tarifa vigente por defecto (210 h, 90 %), que solo es correcta desde el 15-jul-2026.
-- Antes de producción se rediseñó una vez (festivo_paga_hora/domingo_paga_hora): si en local ya estaba la
-- versión con dominical_paga_hora, hacer DROP TABLE recargo_tarifa y correrla de nuevo.
-- =====================================================================

CREATE TABLE IF NOT EXISTS `recargo_tarifa` (
  `vigente_desde` DATE NOT NULL COMMENT 'desde qué fecha rige (hora de Colombia)',
  `horas_mes` SMALLINT NOT NULL COMMENT 'divisor del valor hora: salario / horas_mes',
  `pct_recargo_nocturno` DECIMAL(5,2) NOT NULL,
  `pct_extra_diurna` DECIMAL(5,2) NOT NULL,
  `pct_extra_nocturna` DECIMAL(5,2) NOT NULL,
  `pct_dominical` DECIMAL(5,2) NOT NULL COMMENT 'recargo dominical/festivo',
  `festivo_paga_hora` TINYINT(1) NOT NULL DEFAULT 1 COMMENT 'festivo de lunes a sábado trabajado: 1 = hora + recargo (Formulas.xlsx)',
  `domingo_paga_hora` TINYINT(1) NOT NULL DEFAULT 0 COMMENT 'domingo con descanso en la semana: 0 = solo el recargo',
  `norma` VARCHAR(255) NULL,
  PRIMARY KEY (`vigente_desde`)
) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4;

INSERT IGNORE INTO `recargo_tarifa`
  (`vigente_desde`, `horas_mes`, `pct_recargo_nocturno`, `pct_extra_diurna`, `pct_extra_nocturna`, `pct_dominical`, `festivo_paga_hora`, `domingo_paga_hora`, `norma`) VALUES
  ('2000-01-01', 240, 35, 25, 75,  75, 1, 0, 'CST: 48 h semanales, dominical 75 %'),
  ('2023-07-15', 235, 35, 25, 75,  75, 1, 0, 'Ley 2101/2021: 47 h'),
  ('2024-07-15', 230, 35, 25, 75,  75, 1, 0, 'Ley 2101/2021: 46 h'),
  ('2025-07-01', 230, 35, 25, 75,  80, 1, 0, 'Ley 2466/2025: dominical 80 %'),
  ('2025-07-15', 220, 35, 25, 75,  80, 1, 0, 'Ley 2101/2021: 44 h'),
  ('2026-07-01', 220, 35, 25, 75,  90, 1, 0, 'Ley 2466/2025: dominical 90 %'),
  ('2026-07-15', 210, 35, 25, 75,  90, 1, 0, 'Ley 2101/2021: 42 h'),
  ('2027-07-01', 210, 35, 25, 75, 100, 1, 0, 'Ley 2466/2025: dominical 100 %');
