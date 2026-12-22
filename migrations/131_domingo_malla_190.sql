-- =====================================================================
-- 131 — Domingo de la malla al 190 %, como la liquidación de Formulas.xlsx (asistencia.md §172)
--
-- Hasta la 128 el domingo de la malla con descanso en la semana pagaba solo el recargo dominical (90 %), porque
-- esas horas son de la semana ordinaria y el sueldo ya las paga. Nómina liquida todo dominical o festivo con la hora
-- más el recargo (Formulas.xlsx, hoja LIQUIDACION: D-F = VH × 1,9), y el usuario pidió que el sistema haga lo mismo.
-- Pagar la hora además del recargo es más favorable al trabajador que el mínimo legal, así que está permitido.
--
-- Pone domingo_paga_hora = 1 en todas las vigencias (también la de julio de 2027: 200 %).
-- Va después de la 128. No depende del código (el código por defecto ya usa 1). Idempotente.
-- =====================================================================

SET SQL_SAFE_UPDATES = 0;
UPDATE recargo_tarifa SET domingo_paga_hora = 1 WHERE domingo_paga_hora <> 1;
SET SQL_SAFE_UPDATES = 1;
