-- =====================================================================
-- 127_empleado_inhabilitado.sql — Estado "inhabilitado": empleado próximo a retirarse
-- (claude/modulo recursoshumanos.md §80 y §82).
--
-- RRHH o financiera inhabilitan a un empleado que se va a retirar (renuncia, despido, fin de contrato…).
-- Su coordinador (jefe inmediato), su jefe de área y su director reciben en la campana del portal
-- "Tienes un empleado pendiente por paz y salvo" con su nombre y documento (notificacion_asistencia,
-- tipo 'empleado_inhabilitado', sin columnas nuevas). Mientras está inhabilitado sigue vigente para la
-- asistencia, RRHH no puede editar su ficha, traspasarlo ni registrarle novedades: solo su retiro, que
-- lo pasa a 'retirado'. Si fue un error, financiera lo quita (§82): vuelve al estado que tenía y los
-- mismos jefes reciben el aviso de que se canceló (tipo 'inhabilitacion_cancelada').
--
--   estado_contrato 'inhabilitado'                  estado nuevo del catálogo
--   contrato.inhabilitado_en                        cuándo se inhabilitó (UTC); se conserva después del retiro
--   contrato.inhabilitado_por_user_id               usuario de RRHH o financiera que lo inhabilitó
--   contrato.inhabilitado_estado_anterior_id        estado que tenía al inhabilitarlo, para quitarlo (§82)
--   contrato.inhabilitacion_quitada_en              cuándo financiera lo quitó (UTC)
--   contrato.inhabilitacion_quitada_por_user_id     usuario de financiera que lo quitó
--
-- Va ANTES del código. Idempotente: cada columna se agrega solo si falta (la BD local tenía la primera
-- versión, con solo las dos primeras). No compara texto entre tablas.
-- =====================================================================

INSERT INTO `estado_contrato` (`nombre`)
SELECT 'inhabilitado' FROM DUAL
WHERE NOT EXISTS (SELECT 1 FROM `estado_contrato` WHERE `nombre` = 'inhabilitado');

-- inhabilitado_en + inhabilitado_por_user_id
SET @existe := (SELECT COUNT(*) FROM information_schema.COLUMNS
                WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'contrato' AND COLUMN_NAME = 'inhabilitado_en');
SET @sql := IF(@existe = 0,
    'ALTER TABLE contrato
        ADD COLUMN inhabilitado_en DATETIME NULL,
        ADD COLUMN inhabilitado_por_user_id INT NULL,
        ADD CONSTRAINT fk_contrato_inhabilitado_por FOREIGN KEY (inhabilitado_por_user_id) REFERENCES users (id) ON DELETE SET NULL',
    'DO 0');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- inhabilitado_estado_anterior_id
SET @existe := (SELECT COUNT(*) FROM information_schema.COLUMNS
                WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'contrato' AND COLUMN_NAME = 'inhabilitado_estado_anterior_id');
SET @sql := IF(@existe = 0,
    'ALTER TABLE contrato
        ADD COLUMN inhabilitado_estado_anterior_id INT NULL,
        ADD CONSTRAINT fk_contrato_inhabilitado_estado_anterior FOREIGN KEY (inhabilitado_estado_anterior_id) REFERENCES estado_contrato (idestado_contrato) ON DELETE SET NULL',
    'DO 0');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- inhabilitacion_quitada_en + inhabilitacion_quitada_por_user_id
SET @existe := (SELECT COUNT(*) FROM information_schema.COLUMNS
                WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'contrato' AND COLUMN_NAME = 'inhabilitacion_quitada_en');
SET @sql := IF(@existe = 0,
    'ALTER TABLE contrato
        ADD COLUMN inhabilitacion_quitada_en DATETIME NULL,
        ADD COLUMN inhabilitacion_quitada_por_user_id INT NULL,
        ADD CONSTRAINT fk_contrato_inhabilitacion_quitada_por FOREIGN KEY (inhabilitacion_quitada_por_user_id) REFERENCES users (id) ON DELETE SET NULL',
    'DO 0');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
