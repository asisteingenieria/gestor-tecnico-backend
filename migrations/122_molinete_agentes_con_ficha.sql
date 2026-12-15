-- =====================================================================
-- 122 · Marcaciones del molinete de los agentes con su ficha (asistencia.md §137)
-- ---------------------------------------------------------------------
-- Las marcaciones de los agentes (áreas AGENTES CLARO, AGENTE OBAMA… de ZKBio) se guardan como
-- `ignorado / no_staff` desde el 2026-12-04 pero sin `users_company_id`, solo con la cédula. Desde §137 el
-- código las guarda con la ficha para mostrar su paso por el molinete junto a la entrada de AsisLock; esta
-- migración enlaza las que ya estaban. Solo datos, no toca la jornada: la entrada del agente sigue siendo AsisLock
-- y el cierre nocturno no usa estas marcaciones.
--
-- Igual que el código: cédula exacta con UNA sola ficha; si no hay, la de 7 dígitos como PPT con el 600 (§69).
-- La comparación de texto va con COLLATE porque users_company es utf8mb4_unicode_ci en producción (CLAUDE.md).
-- Idempotente: solo toca filas sin ficha. Puede ir antes o después del código.
-- =====================================================================

SET SQL_SAFE_UPDATES = 0;

-- 1. Cédula exacta, con una sola ficha.
UPDATE molinete_marcacion mm
JOIN (
    SELECT numero_identificacion COLLATE utf8mb4_unicode_ci AS numero, MIN(id) AS id
      FROM users_company
     GROUP BY numero_identificacion COLLATE utf8mb4_unicode_ci
    HAVING COUNT(*) = 1
) uc ON uc.numero = mm.cedula COLLATE utf8mb4_unicode_ci
   SET mm.users_company_id = uc.id
 WHERE mm.users_company_id IS NULL
   AND mm.resultado = 'ignorado'
   AND mm.motivo = 'no_staff';

-- 2. PPT de 7 dígitos guardado en RRHH con el prefijo 600.
UPDATE molinete_marcacion mm
JOIN (
    SELECT u.numero_identificacion COLLATE utf8mb4_unicode_ci AS numero, MIN(u.id) AS id
      FROM users_company u
      JOIN tipo_identificacion ti ON ti.idtipo_identificacion = u.tipo_identificacion_idtipo_identificacion
     WHERE ti.codigo = 'PPT'
     GROUP BY u.numero_identificacion COLLATE utf8mb4_unicode_ci
    HAVING COUNT(*) = 1
) uc ON uc.numero = CONCAT('600', mm.cedula) COLLATE utf8mb4_unicode_ci
   SET mm.users_company_id = uc.id
 WHERE mm.users_company_id IS NULL
   AND mm.resultado = 'ignorado'
   AND mm.motivo = 'no_staff'
   AND mm.cedula REGEXP '^[0-9]{7}$';

SET SQL_SAFE_UPDATES = 1;

-- Verificación: cuántas quedaron con ficha y cuántas sin (cédulas sin ficha en RRHH).
SELECT users_company_id IS NOT NULL AS con_ficha, COUNT(*) AS marcaciones
  FROM molinete_marcacion
 WHERE resultado = 'ignorado' AND motivo = 'no_staff'
 GROUP BY 1;
