-- 124: Los traspasos cambian la ficha (claude/modulo recursoshumanos.md §79).
--
-- Un traspaso nuevo pasa lo que cambia (área, campaña, centro de costo, cargo, SSFF, salario y bonos, jefes, modalidad)
-- al contrato en su fecha de inicio; Encargo y Trabajo en casa vuelven a lo anterior al día siguiente de su fecha fin.
--   aplica_ficha          1 = el traspaso toca la ficha. Los que ya existían quedan en 0: se registraron cuando la
--                         ficha se editaba a mano, y aplicarlos ahora pisaría lo que RRHH ya corrigió.
--   aplicado_en / _por    cuándo y quién lo pasó a la ficha (NULL = pendiente)
--   revertido_en          cuándo volvió a lo anterior (Encargo, Trabajo en casa)
--
-- Va ANTES del código: el modelo lee y escribe estas columnas. Idempotente: la marca de los existentes solo corre la
-- primera vez, cuando se crea la columna.

SET @existe := (SELECT COUNT(*) FROM information_schema.COLUMNS
                 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'traspaso' AND COLUMN_NAME = 'aplica_ficha');

SET @sql := IF(@existe = 0,
    'ALTER TABLE traspaso
        ADD COLUMN aplica_ficha TINYINT(1) NOT NULL DEFAULT 1,
        ADD COLUMN aplicado_en DATETIME NULL,
        ADD COLUMN aplicado_por_user_id INT NULL,
        ADD COLUMN revertido_en DATETIME NULL',
    'DO 0');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- Solo la primera vez: los traspasos que ya existían no tocan la ficha.
SET @sql := IF(@existe = 0, 'UPDATE traspaso SET aplica_ficha = 0 WHERE idtraspaso > 0', 'DO 0');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
