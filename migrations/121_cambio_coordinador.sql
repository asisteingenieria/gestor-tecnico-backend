-- =====================================================================
-- 121 — Cambio de coordinador por el jefe (asistencia.md §135)
--
-- El jefe que gestiona un equipo con coordinadores (Kevin Buitrago, Mayra Barbosa) ve a sus coordinadores con su gente
-- y pasa a una o varias personas de un coordinador a otro, hoy o desde una fecha. Al aplicarse, el jefe inmediato del
-- contrato vigente (`contrato.jefe_inmediato_id`) cambia, así que la ficha de RRHH queda al día.
--
-- 1. `cambio_coordinador`: una fila por persona movida, agrupadas por `lote` (los que se movieron juntos). Guarda el
--    jefe inmediato anterior y el nuevo, la fecha efectiva y el estado:
--      programado → la fecha aún no llega (lo aplica scripts/aplicarCambiosCoordinador.js a las 00:05 de Bogotá);
--      aplicado   → ya se cambió el jefe inmediato del contrato;
--      cancelado  → el jefe lo canceló antes de la fecha;
--      descartado → al llegar la fecha ya no se podía aplicar (retirado, RRHH le cambió el jefe…), con la nota.
--    Es el historial de jefe inmediato que ve RRHH en la ficha.
-- 2. Parámetro `cambio_coordinador_cedulas`: quiénes tienen la pestaña. Se crea vacío (nadie); las cédulas van con un
--    UPDATE aparte que no se versiona (Descargas/121b_cambio_coordinador_cedulas.sql) y luego pm2 restart
--    gestor-backend (los parámetros quedan en memoria).
-- 3. Parámetro `cambio_coordinador_max_dias` = 60: hasta cuántos días adelante se puede programar.
--
-- Va ANTES del código. Idempotente. Tabla nueva sin comparar texto con users/users_company: no le afecta el collation.
-- =====================================================================

CREATE TABLE IF NOT EXISTS `cambio_coordinador` (
  `idcambio_coordinador` INT NOT NULL AUTO_INCREMENT,
  `lote` CHAR(36) NOT NULL COMMENT 'los que se movieron en la misma operación',
  `users_company_id` INT NOT NULL COMMENT 'la persona movida',
  `contrato_id` INT NULL COMMENT 'contrato al que se le cambió el jefe inmediato (al aplicarse)',
  `jefe_anterior_id` INT NULL COMMENT 'jefe inmediato al registrar el cambio',
  `jefe_nuevo_id` INT NOT NULL COMMENT 'coordinador nuevo',
  `fecha_efectiva` DATE NOT NULL COMMENT 'desde cuándo (hora de Bogotá)',
  `estado` ENUM('programado', 'aplicado', 'cancelado', 'descartado') NOT NULL DEFAULT 'programado',
  `nota_estado` VARCHAR(255) NULL COMMENT 'por qué se descartó',
  `jefe_users_company_id` INT NOT NULL COMMENT 'ficha del jefe que hizo el cambio',
  `creado_por_user_id` INT NULL,
  `creado_por_cuenta_id` INT NULL,
  `creado_en` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `aplicado_en` DATETIME(3) NULL,
  `cancelado_en` DATETIME(3) NULL,
  PRIMARY KEY (`idcambio_coordinador`),
  KEY `idx_cc_empleado` (`users_company_id`, `estado`),
  KEY `idx_cc_estado_fecha` (`estado`, `fecha_efectiva`),
  KEY `idx_cc_jefe` (`jefe_users_company_id`, `estado`),
  KEY `idx_cc_lote` (`lote`),
  CONSTRAINT `fk_cc_empleado` FOREIGN KEY (`users_company_id`) REFERENCES `users_company` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_cc_jefe_nuevo` FOREIGN KEY (`jefe_nuevo_id`) REFERENCES `users_company` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_cc_jefe_anterior` FOREIGN KEY (`jefe_anterior_id`) REFERENCES `users_company` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_cc_jefe` FOREIGN KEY (`jefe_users_company_id`) REFERENCES `users_company` (`id`) ON DELETE CASCADE
);

INSERT INTO asistencia_parametro (clave, valor, tipo_dato, descripcion)
VALUES ('cambio_coordinador_cedulas', '', 'texto',
        'Cédulas (separadas por comas) de los jefes que pasan personas de un coordinador a otro desde Equipo')
ON DUPLICATE KEY UPDATE clave = clave;

INSERT INTO asistencia_parametro (clave, valor, tipo_dato, descripcion)
VALUES ('cambio_coordinador_max_dias', '60', 'entero',
        'Hasta cuántos días adelante se puede programar un cambio de coordinador')
ON DUPLICATE KEY UPDATE clave = clave;
