-- =====================================================================
-- 119_red_maestra_bajas.sql — Bajas de la Red Maestra (RM) de Claro: el histórico del Excel de bajas
-- (claude/modulo recursoshumanos.md §74).
--
-- * red_maestra_baja: las filas del Excel "BAJAS PLANTILLA RM ASISTE" tal cual (cédula, nombre, cargo, campaña,
--   novedades, estado, ESTA REAL RM, ESTADO RM, RQ ESCALADO, FECHA DE ENVIO, OBSERVACIÓN, ESTADO RQ). Muchas son
--   de antes del Gestor y no tienen ficha: users_company_id queda NULL. Cada cargue reemplaza todas las filas.
-- * red_maestra_baja_cargue: quién cargó el Excel, cuándo y cuántas filas (la pestaña Bajas dice "al día según
--   el Excel del …").
--
-- Solo une por id entero con users_company/users: la cédula se cruza en el código, sin comparar texto entre
-- tablas (el collation distinto de producción, CLAUDE.md, error 1267, no aplica).
-- Va ANTES del código. Idempotente: CREATE TABLE IF NOT EXISTS.
-- =====================================================================

CREATE TABLE IF NOT EXISTS red_maestra_baja_cargue (
    id INT AUTO_INCREMENT PRIMARY KEY,
    archivo VARCHAR(255) NULL,
    filas INT NOT NULL DEFAULT 0,
    enlazadas INT NOT NULL DEFAULT 0,
    cargado_por INT NULL,
    cargado_en DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_rm_baja_cargue_usuario FOREIGN KEY (cargado_por) REFERENCES users (id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS red_maestra_baja (
    id INT AUTO_INCREMENT PRIMARY KEY,
    cargue_id INT NOT NULL,
    fila INT NOT NULL,
    cedula VARCHAR(30) NOT NULL,
    users_company_id INT NULL,
    nombre VARCHAR(200) NULL,
    cargo VARCHAR(120) NULL,
    campania VARCHAR(120) NULL,
    novedades VARCHAR(500) NULL,
    estado VARCHAR(60) NULL,
    estado_real_rm VARCHAR(120) NULL,
    estado_rm VARCHAR(120) NULL,
    requerimiento VARCHAR(60) NULL,
    fecha_envio DATE NULL,
    fecha_envio_texto VARCHAR(120) NULL,
    observacion VARCHAR(500) NULL,
    estado_rq VARCHAR(120) NULL,
    KEY idx_rm_baja_cedula (cedula),
    KEY idx_rm_baja_empleado (users_company_id),
    CONSTRAINT fk_rm_baja_cargue FOREIGN KEY (cargue_id) REFERENCES red_maestra_baja_cargue (id) ON DELETE CASCADE,
    CONSTRAINT fk_rm_baja_empleado FOREIGN KEY (users_company_id) REFERENCES users_company (id) ON DELETE SET NULL
);
