-- =====================================================================
-- Migración 114: rol `workforce` (consulta de RRHH y asistencia en solo lectura)
-- Motor: InnoDB | Charset: utf8mb4
-- Ver claude/modulo recursoshumanos.md §65.
--
-- Workforce consulta, sin escribir nada:
--   - Personal: solo información laboral (sin datos personales, salario ni documentos);
--   - Novedades de RRHH (sin diagnóstico ni soportes);
--   - Traspasos (sin soportes);
--   - Pasivo vacacional en días (sin valores en pesos);
--   - Reporte de horas extras en horas (sin dinero ni salario);
--   - Novedades de asistencia (cambios de turno, intercambios y libres).
-- Todo con descarga en Excel.
--
-- Va ANTES del código: sin el valor en el ENUM no se puede crear el usuario.
-- Idempotente: reescribe el ENUM completo con los mismos valores más `workforce`.
-- =====================================================================

-- MySQL no admite agregar un valor suelto al ENUM: se reescribe completo (ver 089).
ALTER TABLE `users` MODIFY COLUMN `role` ENUM(
    'admin',
    'supervisor',
    'coordinador',
    'jefe_operaciones',
    'technician',
    'administrativo',
    'anonimo',
    'gestorActivos',
    'tecnicoInventario',
    'directivoFinanciero',
    'disenador',
    'recursosHumanos',
    'director_operaciones',
    'empleado',
    'financiera',
    'sst',
    'workforce'
) NOT NULL DEFAULT 'technician';
