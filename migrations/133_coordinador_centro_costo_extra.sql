-- 133 · Centros de costo extra de un coordinador (asistencia.md §174).
--
-- Excepción por persona: el coordinador consulta (Equipo hoy, histórico, horarios, horas extra, novedades de RRHH,
-- pasivo vacacional) y pide novedades de asistencia por el personal de su centro de costo (§101) y, además, por el
-- de los centros que tenga aquí. Caso: Valentina Barreto (2411114 CBAM WHATSAPP) y Jerson Limas (2411113 CBAM WEB
-- CALL BACK) comparten los dos centros. Las filas llevan cédulas: van en Descargas/133b_..., no en el repo.
--
-- Va ANTES del código: la consulta del alcance del coordinador nombra la tabla. Idempotente.

CREATE TABLE IF NOT EXISTS `coordinador_centro_costo_extra` (
  `users_company_id` INT NOT NULL,
  `centro_costo_id` INT NOT NULL,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`users_company_id`, `centro_costo_id`),
  KEY `ix_coordinador_centro_extra_centro` (`centro_costo_id`),
  CONSTRAINT `fk_coordinador_centro_extra_empleado`
    FOREIGN KEY (`users_company_id`) REFERENCES `users_company` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT `fk_coordinador_centro_extra_centro`
    FOREIGN KEY (`centro_costo_id`) REFERENCES `centro_costo` (`idcentro_costo`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE = InnoDB;
