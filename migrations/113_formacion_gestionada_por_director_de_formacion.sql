-- 113 · El Director de Formación gestiona la asistencia de todo Formación (asistencia.md §96)
--
-- Caso 2026-11-30: Giovanny Ospina (DIRECTOR DE FORMACION) no podía asignar horario a Julissa Díaz (TEAM LEADER
-- OPERACIONES): es su jefe inmediato, pero su jefe de área es Nuncira y no tenía gestor de asistencia, así que
-- Horarios / horas extra / malla (escritura, `COALESCE(gestor_asistencia_id, jefe_area_id)`) la daban a Nuncira.
--
-- Regla: contrato vigente (último de la ficha) con cargo de FORMADOR o cuyo jefe inmediato es el Director de
-- Formación pasa a tener como gestor de asistencia al Director de Formación vigente. No toca al director mismo.
-- Equipo (consulta, §57) no cambia: Nuncira la sigue viendo por ser su jefe de área.
--
-- Sin cédulas: el director se busca por cargo. Idempotente. En Workbench necesita SQL_SAFE_UPDATES = 0 (incluido).

DROP TEMPORARY TABLE IF EXISTS tmp_director_113;
CREATE TEMPORARY TABLE tmp_director_113 AS
SELECT MIN(c.users_company_id) AS director_id
FROM contrato c
JOIN cargo cg ON cg.idcargo = c.cargo_idcargo
JOIN estado_contrato ec ON ec.idestado_contrato = c.estado_contrato_idestado_contrato
WHERE UPPER(cg.nombre) = 'DIRECTOR DE FORMACION'
  AND ec.nombre NOT IN ('retirado', 'inactivo')
  AND c.idcontrato = (SELECT MAX(z.idcontrato) FROM contrato z WHERE z.users_company_id = c.users_company_id);

-- 1) Vista previa: qué contratos cambian (si director_id sale NULL, no hay Director de Formación vigente y no cambia nada).
DROP TEMPORARY TABLE IF EXISTS tmp_formacion_113;
CREATE TEMPORARY TABLE tmp_formacion_113 AS
SELECT c.idcontrato, c.users_company_id, cg.nombre AS cargo, c.gestor_asistencia_id AS gestor_anterior,
       c.jefe_area_id, d.director_id
FROM contrato c
JOIN tmp_director_113 d ON d.director_id IS NOT NULL
JOIN estado_contrato ec ON ec.idestado_contrato = c.estado_contrato_idestado_contrato
LEFT JOIN cargo cg ON cg.idcargo = c.cargo_idcargo
WHERE ec.nombre NOT IN ('retirado', 'inactivo')
  AND c.idcontrato = (SELECT MAX(z.idcontrato) FROM contrato z WHERE z.users_company_id = c.users_company_id)
  AND c.users_company_id <> d.director_id
  AND (UPPER(cg.nombre) LIKE '%FORMADOR%' OR c.jefe_inmediato_id = d.director_id)
  AND NOT (COALESCE(c.gestor_asistencia_id, c.jefe_area_id) <=> d.director_id);

SELECT t.idcontrato, t.users_company_id, uc.nombre_propio, t.cargo, t.gestor_anterior, t.jefe_area_id, t.director_id
FROM tmp_formacion_113 t JOIN users_company uc ON uc.id = t.users_company_id;

-- 2) Cambio.
SET SQL_SAFE_UPDATES = 0;
UPDATE contrato c
JOIN tmp_formacion_113 t ON t.idcontrato = c.idcontrato
SET c.gestor_asistencia_id = t.director_id;
SET SQL_SAFE_UPDATES = 1;

DROP TEMPORARY TABLE IF EXISTS tmp_formacion_113;
DROP TEMPORARY TABLE IF EXISTS tmp_director_113;
