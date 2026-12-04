# CLAUDE.md

Backend del **Gestor Técnico** (Asiste Ingeniería): soporte técnico, inventario de activos,
empleados/RRHH, diseños y chat, para un call center con sedes en Bogotá, Barranquilla y
Villavicencio.

## Stack

Node.js 24 · **Express 5** · MySQL vía `mysql2` (pool de 10, **sin ORM**) · JWT en header
`x-auth-token` (expira 10 h; 5 h los agentes que entran con cédula sin personal a cargo, `asistencia.md` §81) · Socket.IO 4 · multer · bcryptjs.
Puerto **5001**. Base de datos **`call_center_support`**.

```bash
npm run dev     # nodemon, NODE_ENV=development
npm start       # NODE_ENV=production
```

`npm test` corre `node --test tests/**/*.test.js` — hoy cubre el dominio puro del módulo de
asistencia, de la conexión con Hydra y de la integración AsisLock, más las reglas de campos por tipo de traspaso y del cargue masivo de novedades y de la pantalla gris de AsisLock y del reporte de horas extras y de la clasificación automática de la hora extra y de las pausas de AsisLock y del relato de hora extra en la trazabilidad y del resumen mensual del equipo y del Home de financiera con su costo de nómina y de las solicitudes de cambio de turno y de la aprobación jefe → director y de los exámenes médicos de SST y del lector de la plantilla de cargue masivo de empleados y de la integración con el molinete y de la malla de horarios en Excel y del expediente documental del empleado y del historial de novedades del equipo y de la consulta de AsisLock por cédula y de la Red Maestra de Claro y de los retiros de Claro del equipo y del monitor del equipo del coordinador y del "no ha llegado" en vivo y de la consulta de todas las campañas del Director de Tecnología y del cruce de empleados con Aware y del PPT sin prefijo en AsisLock y de la descarga en Excel de empleados por estado y fechas y de los filtros y la descarga de novedades y de los mantenimientos, alertas, traslados y bajas de equipos y del pasivo vacacional calculado y de la modalidad de la novedad de Vacaciones y de las fechas reales en los Excel y del pasivo vacacional del equipo y de la plantilla de cargue de la malla con el equipo del jefe y del rol Workforce, su histórico de asistencia y sus horarios y del día en que se registró el retiro y del ajuste de la primera marcación del molinete y de la última conexión de los retirados (573 tests, con la cobertura de la malla (§110), el cumplimiento de las horas extra (§113), el catálogo de cargos y la búsqueda de jefes por nombre incompleto; sin servidor ni base de datos; el glob va entre comillas para que node lo expanda y no el shell, que se saltaba los tests sueltos de `tests/`). `npm run test:e2e` es la prueba de punta a punta de asistencia contra el backend y la BD local (135 checks, ver `asistencia.md` §20, §23-§26, §30, §51 y §98). El resto del repo
sigue sin pruebas.

## Arquitectura

Patrón vigente en los 13 módulos existentes, de dos capas:

```
routes/<modulo>.js  →  controllers/<modulo>Controller.js  →  models/<Modelo>.js  →  MySQL
```

- `models/` son clases con métodos **estáticos async** que escriben SQL directo.
- Los controllers mezclan validación, reglas y respuesta HTTP, cada método con su propio
  `try/catch → console.error → res.status(500)`.
- Las transacciones se hacen a mano con `db.getConnection()` + `beginTransaction()`
  (ver `models/Incident.js` y `models/UserCompany.js`).
- Un módulo nuevo **no existe** hasta que se registra en `index.js` con `app.use('/api/...')`.

**Excepción — módulo de asistencia**: está implementado (backend y frontend completos) en
cuatro capas (`domain/` → `repositories/` → `services/` → `controllers/asistencia/`), montado
en `app.use('/api/asistencia', ...)`. Ver [`asistencia.md`](asistencia.md) (incluye notas de
implementación al final de cada fase) y la skill `.claude/skills/arquitectura-asistencia/`.
No apliques el patrón de dos capas ahí, ni el de cuatro capas en los módulos viejos.

## Reglas que hay que conocer antes de tocar nada

### Migraciones

- **No hay runner.** Los `.sql` de `migrations/` se aplican **a mano** en orden numérico.
  Nada registra cuáles ya corrieron.
- **Collation distinto en producción:** `users` y `users_company` son `utf8mb4_unicode_ci` en
  producción y una tabla nueva toma el default del servidor (`utf8mb4_0900_ai_ci`). Comparar texto
  entre ellas da el error 1267 (pasó con la 065, `asistencia.md` §26): en migraciones, comparar con
  `BINARY` o `COLLATE` explícito. En local todo es `0900`, así que no se ve.
- **Hay números duplicados** por merges con repos personales: `015` (×3), `016`, `026`, `027`
  y `028`. Antes de crear una migración, revisa `ls migrations/` y toma el siguiente número
  realmente libre.
- **`026_add_directivo_financiero_role.sql` es obsoleta — no la ejecutes.**
- **104** = mantenimientos de equipos del técnico de inventario: `activo_mantenimiento` (preventivo con casillas pasta térmica/limpieza/formateo o correctivo con descripción, foto de componentes y puesto, quién y cuándo), `activo_solicitud_baja` (observación obligatoria del técnico y decisión del admin) y `activos_historial.campo_modificado` + `puesto`/`site` (traslados); **pendiente en producción, va ANTES del código**, idempotente. Probada en una base temporal; la BD local no la tiene porque le faltan las tablas de inventario (`activos_historial`, `inventario_observaciones`, migraciones 021-026).
- La BD local va aplicada hasta la **115** (115 = traza de los horarios asignados: `horario_asignado.asignado_en` y `modificado_por_user_id`/`modificado_por_cuenta_id`/`modificado_en`, quién y cuándo asignó o editó cada día; `claude/modulo recursoshumanos.md` §67, **pendiente en producción, va ANTES del código**, idempotente; 114 = rol `workforce` en el ENUM de `users.role`; `claude/modulo recursoshumanos.md` §65, **pendiente en producción, va ANTES del código**, idempotente; 113 = solo datos: el Director de Formación (por cargo) pasa a gestor de asistencia de los formadores y de quien tenga como jefe inmediato —caso Julissa Díaz, que asignaba Nuncira—; además, por código, todo cargo FORMADOR lo gestiona siempre el Director de Formación (`gestorDe`, §96.1); `asistencia.md` §96, **pendiente en producción**, no depende del código, idempotente; 112 = solo datos: el contrato cuyo `gestor_asistencia_id` está retirado pasa a su jefe inmediato vigente —caso de los 4 de mantenimiento con Edwin Bello retirado, que Geraldin veía en Equipo pero no en Horarios—; `asistencia.md` §95, **pendiente en producción**, no depende del código, idempotente; 111 = `asistencia_parametro.max_horas_extra_diarias` = 2 y `max_horas_extra_semanales` = 12: topes legales de la solicitud de horas extra en Excel; `asistencia.md` §91.1, **pendiente en producción, va ANTES del código**, idempotente; 110 = `asistencia_parametro.horas_semanales_malla` = 42: la malla en Excel exige 42 h y un descanso por semana; `asistencia.md` §90, **pendiente en producción, va ANTES del código**, idempotente; 109 = novedades de asistencia que piden los coordinadores: `solicitud_cambio_turno.tipo` suma `'libre'` y `horario_asignado.es_libre`; `asistencia.md` §86, **desplegada en producción el 2026-11-26** con el código (backend `a7dd528`, frontend `88d8a4a`), idempotente; 108 = ajuste del saldo del pasivo vacacional por financiera —`vacaciones_saldo.origen/nota/ajustado_por_user_id/ajustado_en` y el historial `vacaciones_saldo_ajuste`—; `claude/modulo recursoshumanos.md` §58.2, **pendiente en producción, va ANTES del código y después de la 107**, idempotente; 107 = modalidad de la novedad de Vacaciones —`novedad_rrhh.modalidad_vacaciones` disfrutadas/compensadas/las dos, `dias_disfrutados`, `dias_compensados`; las existentes quedan disfrutadas—; el pasivo descuenta disfrutados y compensados desde ellas; `claude/modulo recursoshumanos.md` §59, **pendiente en producción, va ANTES del código y después de la 106**, idempotente; 106 = `vacaciones_saldo`: saldo inicial del pasivo vacacional —disfrutados y compensados al corte del Excel de Gestión Humana— para el pasivo calculado con la fórmula del Excel; se carga con `scripts/cargarPasivoVacacional.js`; `claude/modulo recursoshumanos.md` §58, **pendiente en producción, va ANTES del código**, idempotente; 104 = mantenimientos de inventario (`104_mantenimientos_hoja_vida.sql`, línea de arriba); además hay dos SQL de datos con esos números que no están en `migrations/`, en Descargas (`104_jefes_retirados.sql`, `105_personal_staff_produccion.sql`); 105 no existe en `migrations/`; 103 = `jornada.segundos_tarde`: el retraso exacto de la llegada (45:41 en vez de "46 min") en todas las pantallas y roles, relleno del histórico incluido; `minutos_tarde` sigue redondeado y decide puntual/tarde; `asistencia.md` §72, **pendiente en producción, va ANTES del código** —`actualizarTotales` nombra la columna—, idempotente; 102 = fecha de **retiro en la Red Maestra** de los retirados de Claro: `red_maestra.fecha_retiro_rm` y quién la registró; los jefes reciben aviso en la campana y la registran en Equipo → Retiros (`/api/asistencia/retiros-equipo`), el admin la ve y corrige en la pestaña Retiros del módulo, que además trae totales por tipo de personal y el historial de nuevos ingresos; `asistencia.md` §59 y `claude/modulo recursoshumanos.md` §53, **pendiente en producción, va ANTES del código, después de la 101**, idempotente; 101 = módulo **Red Maestra** de Claro para el admin: `red_maestra`, `red_maestra_requerimiento` y las listas editables `red_maestra_opcion`, `/api/red-maestra` solo rol `admin`; `claude/modulo recursoshumanos.md` §52, **pendiente en producción, va ANTES del código**, idempotente; 100 = `horario_asignado.modalidad` (`presencial`/`virtual`, NULL = la del contrato): AsisLock consulta por cédula el horario con su modalidad y los estados del día (`GET /api/integraciones/asislock/v1/empleados/:cedula/horario` y `/estado`), la malla la lee de "Modelo Trabajo"; `asistencia.md` §58, **pendiente en producción, va ANTES del código** —el upsert de horarios nombra la columna—, idempotente; 099 no existe en `migrations/`: es el SQL de datos `Descargas/099_gestor_asistencia_quien_sube_horario.sql` —con cédulas, no se versiona—; 098 = `empleado_archivo.novedad_rrhh_id`: documento del expediente enlazado a una novedad por el cargue masivo `scripts/cargarNovedadesExcel.js` —387 novedades de ago-nov 2026 cargadas en local, 199 con documento—; `claude/modulo recursoshumanos.md` §50, **aplicada en producción el 2026-11-06** junto con el código y el cargue —374 novedades, 192 con documento; 13 ya estaban cargadas a mano, 26 cédulas sin ficha y la fila 345 quedan pendientes de RRHH; las 182 sin documento no tienen su PDF en la carpeta compartida o lo tienen con otra fecha, ver §50—; el formulario de novedad cuenta el documento del expediente como soporte (frontend `36466c5`, pendiente de merge/despliegue), idempotente; 097 = expediente documental del empleado: `users_company.expediente_carpeta` y tabla `empleado_archivo`, archivos en `storage/expedientes/<año>/<APELLIDOS NOMBRES>/1.SELECCION…6.NOVEDADES` copiados de la carpeta compartida de Gestión Humana; `claude/modulo recursoshumanos.md` §49, **aplicada en producción el 2026-11-06** junto con el código y `registrarExpedientes.js --aplicar` (4.520 archivos en 396 fichas; 14 carpetas sin ficha quedan en disco sin asociar, se asocian volviendo a correr el script cuando tengan ficha), idempotente; 096 no existe en `migrations/`: es la carga **aditiva** de ciudades DIVIPOLA que faltaban en producción —la migración 049 (§12.5) nunca se aplicó allá, `ciudad` tenía solo 129—, `Descargas/096_ciudades_divipola_aditivo.sql` —aditivo/idempotente, solo `INSERT` de los ~1000 municipios que falten comparando por nombre sin tildes/mayúsculas, sin tocar ids ni FKs (por eso no es la 049 tal cual, que fusiona/borra por id fijo); no lleva cédulas pero igual va en Descargas—; `claude/modulo recursoshumanos.md` §48, **corrida en producción el 2026-11-05**; el género en palabra completa del cargue masivo (MASCULINO/FEMENINO además de M/F, backend `988a61f`) es código, no migración, §48; 095 = `users.ver_empleados_rrhh` (TINYINT 0/1, DEFAULT 0): permiso por usuario para ver el módulo de empleados de RRHH en SOLO LECTURA, independiente del rol —ver la nota de "Roles" sobre el admin de solo lectura y este permiso—; `claude/modulo recursoshumanos.md` §47, **aplicada en producción el 2026-11-05** junto con el código (back y front a la vez: el token lleva la bandera y el checkbox del panel la escribe), idempotente; 094 no existe en `migrations/`: es el cargue de retiros de sept-octubre, `Descargas/094_retiros_sept_octubre.sql` —con cédulas, no se versiona—; 093 = centros de costo oficiales de Financiera desde octubre: `centro_costo.vigente`, 19 vigentes, renombres y unión de las direcciones en ADMINISTRATIVO; los formularios y el cargue en Excel solo ofrecen los vigentes; la asignación por empleado va en `Descargas/093b_centros_costo_octubre_empleados.sql` —con cédulas, no se versiona— después de la 093; `claude/modulo recursoshumanos.md` §46, **aplicada en producción el 2026-11-04 con la 093b y el código**, idempotente; 092 no existe en `migrations/`: es el ajuste de datos de Tecnología, `Descargas/092_tecnologia_desarrollo_a_cargo_de_anderson.sql`, `asistencia.md` §55; 091 = asistencia del staff —STAFF, ADMINISTRATIVO, TECNOLOGIA— por molinete: el backend lee cada 2 s la base del molinete ZKBioSecurity (PostgreSQL 9.2, `MOLINETE_PG_*` en `.env`; sin ellas está apagado), primera marcación = entrada, cruces intermedios sin descuento, salida por lector de salida en la ventana del horario o en la última marcación al cierre; `jornada_evento.origen` + `'molinete'` y tabla `molinete_marcacion`; `asistencia.md` §54, **aplicada en producción el 2026-11-03** junto con el código, idempotente; la lectura está apagada en producción porque el servidor no alcanza la IP privada `10.255.255.18` y falta el intermediario de §54.1; 090 = `salario_referencia` cargada por nombre de cliente y cargo —en producción estaba vacía desde el 2026-10-01, sin sueldo sugerido ni filtro de cargo por cliente—; `claude/modulo recursoshumanos.md` §44, **pendiente en producción**, idempotente; 089 = rol `sst` y exámenes médicos de contratación: SST marca asistencia y resultado de los exámenes de los candidatos de Hydra, `hydra_candidato.examen_estado`, la traza `hydra_candidato_examen`, estado `no_apto` y envío `candidato_examen`; RRHH solo registra a los aprobados; `conexionhydra.md` §16, **corrida en producción el 2026-10-30 en dos partes**: Workbench paró con el error 1175 después de los dos `ALTER` y el resto va en `Descargas/089b_sst_examenes_medicos_resto.sql` (falta confirmar que terminó; ver §16.6); la del repo ya trae `SET SQL_SAFE_UPDATES`; no idempotente: pasa los candidatos `listo` a `pendiente`; **las migraciones de Hydra (021/022) van en la base de Hydra, no en `call_center_support`**; 088 = `empleado_documento`: documentación del empleado y contrato y anexos, dos PDF unificados de hasta 50 MB que RRHH carga en la ficha después del alta, archivos en `storage/empleados/`; `claude/modulo recursoshumanos.md` §42, **pendiente en producción, va ANTES del código** —el listado de empleados cuenta `documentos_cargados`— y nginx necesita `client_max_body_size 50m`, idempotente; 087 = `hydra_candidato_documento`: hoja de vida y tratamiento de datos firmados y soportes de antecedentes que envía Hydra al pasar a contratación, archivos en `storage/contratacion-hydra/`; `conexionhydra.md` §15, **pendiente en producción, va antes que la 021 de Hydra**, idempotente; 086 = sin tolerancia de entrada: `tolerancia_entrada_min` en 0 en el parámetro, en los DEFAULT y en las filas de plantillas, horarios y solicitudes de cambio de turno; después `node scripts/recalcularJornadas.js --desde=2026-10-01`; `asistencia.md` §52, **aplicada en producción el 2026-10-29** (en Workbench necesita `SET SQL_SAFE_UPDATES = 0`, ya incluido en el archivo; el código —backend `2acd291`, frontend `f9ae2ec`— y el recálculo están pendientes de despliegue), idempotente; 085 = horas extra que solicita el jefe y aprueba su director: `hora_extra.solicitante_users_company_id`/`aprobador_users_company_id` y `notificacion_asistencia.hora_extra_id`; `asistencia.md` §51, **aplicada en producción el 2026-10-29** junto con el código de §50-§51, no idempotente; 084 = solicitudes de cambio de turno y `notificacion_asistencia`, la campana del portal —desde §51 las pide el jefe de operaciones y las aprueba su director—; `asistencia.md` §50, **aplicada en producción el 2026-10-29**; 083 = `horario_plantilla.centro_costo_id`: plantillas de horario por centro de costo, NULL = general; es sugerencia, no restricción; `asistencia.md` §45, **aplicada en producción** (confirmado el 2026-10-29: al correrla de nuevo dio error 1060, columna duplicada), sin dependencias; el código que la usa —§45-§47, backend `4da7fee`, frontend `1da8c4d` en `sebas-branch`— se despliega junto, backend y frontend a la vez porque `/mi-horario` cambió de forma (§48); 082 = `contrato.gestor_asistencia_id`: quién gestiona la asistencia de un empleado cuando su jefe de área no usa el sistema —German Arias, dueño—; NULL = el jefe de área; `asistencia.md` §44, **aplicada en producción el 2026-10-27** junto con el código y la carga del HeadCount (60 ingresos + 7 bajas de "Personal pend", `scripts/headcountRRHH.js`); 081 = `tipo_contrato` sin duplicados —el seed de la 035 se había corrido dos veces— y `UNIQUE` en `nombre`; reasigna `contrato`, `traspaso` y el JSON de `hydra_candidato`; `claude/modulo recursoshumanos.md` §38, **pendiente en producción**, sin dependencias; 080 = auxilio de transporte en el costo de nómina: `salario_minimo.auxilio_transporte` por año —2024 $162.000, 2025 $200.000, 2026 $249.095, actualizar cada enero— y `factor_costo_nomina.incluye_auxilio` para cesantías, intereses y prima; `asistencia.md` §40, **pendiente en producción, va después de 079**; 079 = aportes de seguridad social y parafiscales en el costo de nómina —salud 8,5, pensión 12, ARL con la tarifa de cada empleado, caja 4, ICBF 3, SENA 2; salud/ICBF/SENA marcados `exonerable` por debajo de 10 SMMLV— y tabla `salario_minimo` por año, que hay que alimentar cada enero; `asistencia.md` §39, **pendiente en producción, va después de 078**; 078 = `factor_costo_nomina`: porcentajes de prestaciones sociales —cesantías 8,33, intereses 1, prima 8,33, vacaciones 4,17— para el costo de nómina mes a mes del Home de financiera, editables sin tocar código; `asistencia.md` §38, **pendiente en producción**, sin dependencias; 077 = `hora_extra.creado_en`: marca de cuándo se solicitó la hora extra, para el relato de la trazabilidad —fase 2 de §34: la traza muestra la solicitud/aprobación, la hora real de ingreso al tiempo extra y el desborde; un login tras la salida dentro de una franja de hora extra aprobada reabre la jornada como `inicio_extra` en vez de ignorarse—; `asistencia.md` §34, **pendiente en producción, después de 074**; 076 = pausas de AsisLock: el Gestor interpreta los estados `Break`, `Almuerzo`, `Capacitación`, `Baño` que AsisLock manda en `estado_conexion` —antes solo Conectado/Desconectado y las pausas se marcaban en el portal—; agrega los tipos de evento `inicio_break/fin_break` e `inicio_capacitacion/fin_capacitacion` y las columnas `jornada.minutos_break`/`minutos_capacitacion`; baño/break/almuerzo descuentan del tiempo trabajado, **capacitación cuenta como laborada**; `asistencia.md` §34, **pendiente en producción, va después de 071**; 075 = usuarios de pantalla gris de AsisLock sin cambio de contraseña obligatorio: la clave por defecto = cédula se queda y no se pide cambiarla —`debe_cambiar_password` DEFAULT 0 y apagada en los ya creados—, para que el agente no quede bloqueado si la olvida; no toca `cuenta_empleado`; `asistencia.md` §31, **pendiente en producción**; 074 = clasificación automática de la hora extra: el agente ingresa la franja —hora inicio/fin— y el servidor determina la clase según turno, umbral nocturno con vigencia —reforma Ley 2466/2025 a las 7 p.m.— y festivos; agrega `hora_extra.hora_inicio/hora_fin`, la tabla de tramos `hora_extra_tramo`, `festivo_colombia` 2025-2030 y `ventana_nocturna`; `asistencia.md` §32, **pendiente en producción, va DESPUÉS de 072+073**; 073 = `hora_extra.clase` y reporte de horas extras automático —el jefe ya no lo envía, financiera lo ve en vivo con el dinero por campaña— que elimina las tablas de la 072, `asistencia.md` §32, **pendiente en producción**; 072 = rol `financiera` (ENUM de `users.role`; sus tablas las borra la 073), `asistencia.md` §32, **pendiente en producción, y 072+073 deben correr ANTES de subir el código**: sin el valor en el ENUM no se puede crear el usuario; 071 = usuarios de la pantalla gris de AsisLock y outbox de avisos a AsisLock, `asistencia.md` §31, **aplicada en producción el 2026-10-21** con el backfill de 390 usuarios; 070 = traspasos por tipo con documentos y alertas a la campana del portal de asistencia, `claude/modulo recursoshumanos.md` §35, **pendiente en producción**; 069 = tipos de novedad oficiales y soportes documentales por tipo, archivos en `storage/novedades/`, `claude/modulo recursoshumanos.md` §34, **pendiente en producción**; 068 = EPS/AFP/cesantías/cajas/ARL oficiales con columna `vigente` y duplicados unificados, `claude/modulo recursoshumanos.md` §33, **pendiente en producción**; 065 = cuentas de empleado en su propia tabla `cuenta_empleado`, fuera de `users` — `asistencia.md` §24; 066 = plantillas de horario con dueño, cada jefe ve solo las suyas — §25; 067 = `users.activo` y desactivación de las cuentas `director_operaciones`, los jefes entran con su cédula — §26; **las tres aplicadas en producción el 2026-10-20** junto con el código — ver el final de §26). Antes, hasta la **064** (062 = integración AsisLock → asistencia, §18; 063 = cuentas de empleado automáticas, §19; 064 = copia de `login_biometrico` de AsisLock, §21 de `asistencia.md`; **las tres aplicadas en producción el 2026-10-19** vía `migraciones_produccion_062_064.sql` — la 062 ya estaba, 063 y 064 entraron ese día; el código —backend `4cfc7e6`, frontend `9bb3f2f`— se desplegó también ese día y AsisLock ya registra jornadas en producción. **Pendientes vigentes de asistencia/AsisLock: `asistencia.md` §28**). Antes iba hasta la **061** (módulo de asistencia + campos/catálogos de RRHH —
  ver `claude/modulo recursoshumanos.md`; 059-061 son el staging de la conexión con Hydra, ver
  [`conexionhydra.md`](conexionhydra.md), **todavía no aplicadas en producción**). **Producción, desde el 2026-10-01, también tiene
  043-058 aplicadas** (043-048, 050-053, 055, 056, 058 corridas tal cual + un `CREATE TABLE
  salario_referencia` vacío agregado a mano porque `getCatalogos()` la consulta sin try/catch —
  ver `claude/modulo recursoshumanos.md` §29.3) — **excepto 049, 054 y 057**, que tienen IDs
  quemados contra el estado de la BD local y siguen pendientes de resembrar contra los IDs reales
  de producción. **Para `ciudad`, el faltante de la 049 se cubrió el 2026-11-05 con la carga aditiva
  `Descargas/096_...` (solo altas, sin tocar ids), que llevó producción de 129 a ~1000+ ciudades;
  resembrar la 049 completa —fusiones y limpieza de duplicados/sucios— sigue pendiente (§48).** Producción también recibió los 389 empleados reales vía un `.sql` generado
  aparte (nunca commiteado, PII real — ver §29.5-29.6), así que sus catálogos (`cliente`,
  `campania`, `cargo`, `centro_costo`, `oleada`, `ciudad`, `entidad_seguridad_social`) ya no son
  solo el seed genérico de 035/036.

### Roles

Viven en el `ENUM` de `users.role`. **MySQL no permite agregar un valor suelto**: para
sumar un rol hay que **reescribir el ENUM completo** con todos los valores anteriores —
ver `migrations/037_add_recursos_humanos_role.sql` como plantilla.

Roles vigentes: `admin`, `supervisor`, `coordinador`, `jefe_operaciones`, `technician`,
`administrativo`, `anonimo`, `gestorActivos`, `tecnicoInventario`, `directivoFinanciero`,
`disenador`, `recursosHumanos`, `director_operaciones`, `empleado` (estos dos últimos,
migración 043, módulo de asistencia), `financiera` (migración 072: todo RRHH, reportes de horas
extras de los jefes y trazabilidad por campaña, `asistencia.md` §32), `sst` (migración 089: recibe los
candidatos de Hydra y marca los exámenes médicos; ve Contratación Hydra y su asistencia, `conexionhydra.md` §16), `workforce` (migración 114: consulta en solo lectura con Excel de personal —solo información laboral, sin datos personales, salario ni documentos—, novedades sin diagnóstico, traspasos sin salarios, pasivo en días, horas extra en horas, novedades de asistencia e histórico de asistencia de todos; además ve, asigna y edita horarios de cualquier empleado por campaña y centro de costo, a mano o con la malla en Excel, de hoy en adelante, con quién y cuándo los asignó —su única escritura— y los descarga en Excel, viéndolos una campaña a la vez y viendo quién no tiene horario; `claude/modulo recursoshumanos.md` §65-§70). **`director_operaciones` ya no se crea** (§26): sus cuentas
quedaron desactivadas (`users.activo = 0`, migración 067) y los jefes gestionan su equipo con su
cuenta por cédula.

**`financiera` es la administradora de los módulos de RRHH y asistencia.** Cuando el usuario dice
"el admin" o "admin o financiera" en esos módulos se refiere a `financiera`, no al `admin` del
sistema, que administra los otros módulos. Por eso solo `financiera` recibe los avisos en vivo de
todos los empleados (`asistencia.md` §43). Los middlewares globales `isFinanciera`/`isRecursosHumanos`
(`middleware/auth.js`) todavía dejan pasar al `admin` en otros módulos (asistencia, reportes), y eso
sigue pendiente de decisión. **En la ficha de empleados (`routes/usersCompany.js`) ya NO:** el `admin`
tiene SOLO LECTURA (ve la lista, la ficha completa y los documentos —ver y descargar—, no crea, edita,
elimina, importa, retira ni traspasa, y no entra a novedades/traspasos/vacaciones). La escritura y esos
submódulos usan el middleware local `verificarGestionRRHH` (solo `recursosHumanos`/`financiera`); la
lectura de la ficha usa `verificarRecursosHumanos` (incluye admin). En el frontend, el admin (Hanny Admin,
`hannycita10`) entra por la opción de menú "Empleados RRHH" (`/empleados-consulta`, `<AgentManagement soloLectura />`);
`claude/modulo recursoshumanos.md` §47.

**Esa misma vista de solo lectura se puede dar a un usuario de cualquier rol sin tocar su rol**, con la
bandera por usuario `users.ver_empleados_rrhh` (migración 095, 0/1, independiente del rol). Un usuario con
la bandera en 1 ve lo mismo que el admin en "Empleados RRHH" (lista, ficha y documentos; sin escritura):
viaja en el JWT (`authController.firmarSesion`), los middlewares de lectura (`verificarRecursosHumanos`,
`verificarLecturaEmpleados`) la dejan pasar, `verificarGestionRRHH` no (bloqueo real de escritura). El admin
la activa/desactiva con un checkbox en `/users` (`UserManagement.jsx`); en el front el permiso se expone como
`canVerEmpleadosRrhh` (`AuthContext.jsx`), gatea el ítem de menú (`Layout.jsx`) y la ruta (`EmpleadosConsultaRoute`
en `App.jsx`). Pensado para habilitarle la consulta a un técnico puntual sin abrirle el rol completo.
`claude/modulo recursoshumanos.md` §47.

**Para asistencia no se crean roles:** quién gestiona un equipo sale de `contrato.jefe_area_id`
(middleware `canDirigirEquipo`, §23; desde §51 horas extra y cambios de turno los solicita quien gestiona
al empleado y los aprueba quien gestiona a ese jefe —el director—, que además ve la asistencia de todo su
árbol) y cada empleado entra con su cuenta por cédula de
`cuenta_empleado` (§24), no de `users`.

Un rol nuevo toca **cinco lugares**, y si falta uno el rol queda a medias:
1. el ENUM en una migración,
2. un middleware en `middleware/auth.js` (patrón `verifyRole([...])`),
3. la lista blanca `validRoles` en `controllers/userController.js` (`createUser` y
   `updateUser`) — sin esto el ENUM ya lo acepta pero el admin no puede crear el usuario desde
   `/users`. **Se nos olvidó con `director_operaciones`/`empleado`** (vivieron desde la
   migración 043 sin poder crearse desde el panel, hasta corregirlo el 2026-09-16 — ver
   `asistencia.md` §15),
4. el frontend: flag en `AuthContext.jsx`, layout y guard en `App.jsx`,
5. el selector de rol en `UserManagement.jsx` (array `roles` + `<option>` del filtro), o el
   admin tampoco puede elegirlo al crear/editar un usuario.

Si además el rol necesita quedar vinculado a una ficha de RRHH (como `director_operaciones`/
`empleado`, vía `users.users_company_id`), agregarlo también a `ROLES_VINCULADOS_A_EMPLEADO`
en `userController.js` y en `UserManagement.jsx` — así el admin elige la ficha desde un
selector al crear la cuenta, en vez de crearla huérfana y tener que correr
`scripts/vincularUsuariosEmpleados.js` después. Detalle en `asistencia.md` §15.

### Zona horaria

`config/db.js` fuerza `timezone: '+00:00'` y cada conexión ejecuta `SET time_zone = '+00:00'`.
**La BD está en UTC; el negocio opera en Colombia (UTC-5, sin horario de verano).**
`NOW()` y `CURDATE()` devuelven UTC: entre las 19:00 y las 23:59 hora local, `CURDATE()` ya
está en el día siguiente. Cualquier lógica con fechas de negocio debe convertir explícitamente.

### Seguridad

- `.env` tiene `DB_PASSWORD` y `JWT_SECRET` en claro. Está en `.gitignore`; **no lo edites ni
  vuelques su contenido.**
- Todo SQL va **parametrizado con `?`**. Nunca interpoles valores en la cadena de la consulta,
  tampoco al armar filtros dinámicos.

### Módulo legacy

`routes/agentes.js`, `controllers/agenteController.js` y `models/Agente.js` **no están
registrados en `index.js`**. Son el módulo "agentes" que reemplazó `users_company`
(empleados). No los uses como referencia.

## Datos de prueba

`node scripts/seedEmpleadosAsistencia.js` crea 1 jefe de área y 5 empleados a su cargo con todas
las tablas del módulo de empleados pobladas (cédulas `9000000001`–`9000000006`,
`users_company.id` 7–12), más sus logins con clave `Prueba123*`: el jefe entra con su cuenta por
cédula `9000000001` (`cuenta_empleado`, §26) y los empleados con `empleado1`…`empleado5` (en
`users`, vinculados vía `users.users_company_id`). La antigua `director.operaciones` quedó
desactivada por la 067. Es idempotente.

`node scripts/crearCuentasEmpleados.js [--aplicar]` crea la cuenta de empleado (usuario y clave inicial = cédula, cambio obligatorio al primer ingreso) de cada ficha vigente sin cuenta; los empleados nuevos la reciben solos al registrarse — ver `asistencia.md` §19. **Desde la 065 esas cuentas viven en `cuenta_empleado`, no en `users`** (§24): su sesión lleva `tipo_cuenta: 'empleado'`, su `id` no es un `users.id` y `verifyToken` la limita a `/api/auth` y `/api/asistencia`. No escribas cuentas de empleado en `users`. Todo empleado con gente a cargo (`contrato.jefe_area_id`) gestiona su equipo sin importar su rol (§23).

`node scripts/vincularUsuariosEmpleados.js` hace el backfill de `users.users_company_id` por
nombre normalizado para usuarios ya existentes; reporta los que no matchean para resolver a
mano. Sigue sirviendo para backfill masivo, pero desde el 2026-09-16 ya no es el único camino:
crear un usuario `director_operaciones`/`empleado` desde `/users` (admin) pide elegir la ficha
de RRHH en el momento y lo vincula directo — ver `asistencia.md` §15.
`node scripts/cerrarJornadasDelDia.js` (cron 23:30 Bogotá = `30 4 * * *` UTC; acepta `--fecha=AAAA-MM-DD` para un día pasado; hasta el 2026-11-23 producción no tenía crontab, `asistencia.md` §77) y
`node scripts/recalcularJornadas.js` son del cierre diario de asistencia — ver `asistencia.md` §10.

## Asistencia en vivo (Socket.IO)

Las pantallas de asistencia se suscriben con `asistencia:suscribir` y su JWT (`index.js`). Entran a
la sala de su ficha, `asistencia:<users_company_id>`, que sirve a cuentas de `users` y de
`cuenta_empleado`. Financiera entra además a `asistencia:monitores`. Cada cambio de jornada pasa por
`notificacionService.notificarCambioJornada` y avisa al empleado, a su jefe de área y a financiera;
la pantalla vuelve a pedir su estado a la API. En producción, nginx debe reenviar `/socket.io/`
con `Upgrade`. Si no, todo funciona igual, pero con resincronización cada 15 s
(`asistencia.md` §41-§43).

## Frontend

Repo hermano, **no es un monorepo**:
`C:\Users\juan.acosta\Desktop\FrontGestor\gestor-tecnico-frontend`
React 18 + Vite 7 + Tailwind 3 + axios + socket.io-client.

El contrato entre ambos repos es **manual**: no hay OpenAPI ni tipos compartidos. Un endpoint
nuevo en `routes/` exige su `*Service` correspondiente en `src/services/api.js`.

Ojo al mostrar datos de empleado: `GET /users-company/:id` devuelve **IDs de catálogo, no
nombres** (está pensado para el formulario de edición). Para mostrarlos hay que cargar también
`GET /users-company/catalogos` y resolverlos, como hacen `AgentForm.jsx` y
`EmpleadoPerfilModal.jsx`.

## Git y despliegue

- Remotos: `origin` (`asisteingenieria/gestor-tecnico-backend`) y `davidzarate`
  (repo personal con historia divergente, origen de las migraciones duplicadas).
- Producción: servidor `srv845606`. Backend en `/root/gestor-tecnico-backend` bajo **pm2**
  (`gestor-backend`); frontend en `/var/www/gestor-tecnico-frontend` servido por **nginx**
  desde `dist/`.
- ⚠️ **El `dist/` del frontend YA NO se versiona** (desde el 2026-10-22, frontend `9bcc5a6`, aún
  pendiente de merge/despliegue): está en `.gitignore` y lo genera `npm run build`. Esto quitó el
  choque de cada despliegue (`local changes to dist/index.html would be overwritten by merge`).
  **Todo pull al frontend sigue yendo seguido de `npm install && npm run build`, sin excepción**: sin
  el rebuild, nginx sirve el `dist/` viejo que quedó en el server (antes el pull sin build ya causó
  un bug real con el rol `disenador`). En el primer despliegue de este cambio, el server todavía
  tiene el `dist/` viejo trackeado y con cambios locales: hacer `git reset --hard HEAD` antes del
  pull, luego el pull (que borra el `dist/` versionado) y `npm run build` (que lo regenera). De ahí
  en adelante el pull no vuelve a tocar `dist/`.

## Documentación del proyecto

| Archivo | Contenido |
|---|---|
| [`asistencia.md`](asistencia.md) | Plan del módulo de asistencia — **implementado** (backend Fases 0-4 y 6, frontend Fase 5). §86: novedades de asistencia —cambio de turno y libre— que pide solo el coordinador —cargo de coordinador— por su gente directa y aprueba el jefe de operaciones (el jefe no pide, el agente tampoco aunque figure como jefe inmediato), con traza de envío y aprobación (migración 109, desplegado el 2026-11-26). §87: los backoffice (cualquier cargo con BACKOFFICE) los gestiona la Jefe de Backoffice por regla de cargo —`gestorDe` en `equipoRepository`—, y los jefes de operaciones ya no los ven (sin migración). §56: novedades de RRHH del equipo para los jefes, sin diagnóstico ni documentos; §57: el coordinador (jefe inmediato) ve su Equipo en consulta —árbol de consulta por las tres líneas de mando, `canVerEquipo`; la gestión sigue con `canDirigirEquipo`—; ambos **desplegados el 2026-11-08** (backend `9a36624`, frontend `6163b86`); §58: AsisLock consulta por cédula el horario con modalidad presencial/virtual y los estados del día (migración 100), **en producción** (confirmado el 2026-11-14); §60-§66: monitor del coordinador, "No ha llegado", Retiros RM solo para jefes y pestaña "Fechas de jefes" del admin; §67: mallas del 14-20 nov cargadas por SQL directo (cuándo usar SQL en vez de la pantalla, el error de columna `modalidad` ambigua y los pendientes); §77: mallas del 21-27 nov por SQL y recálculo en producción (`cerrarJornadasDelDia.js --fecha=`, `recalcularJornadas` ya no toca las ausencias) y **producción no tenía crontab** (cierre nocturno y Hydra por instalar; el despachador de AsisLock espera URL y clave de AsisLock); §78: Asistencia en vivo con siete estados que suman el total y la llegada tarde como desglose de quienes llegaron, y menú de financiera en dos filas; §79: AsisLock manda `Teletrabajo` en todos los logins, también a los presenciales (falla de AsisLock, no de la malla); §80: el molinete llega al Gestor por un intermediario en su servidor (HADES), repo aparte `gestor-molinete`, endpoint `/api/integraciones/molinete/v1` con `MOLINETE_API_KEY`; §80.1: revisión de seguridad (cursor paginado, reintentos, HTTPS obligatorio en el intermediario y preparado en el Gestor con nginx, tarea como SERVICIO LOCAL, alerta si deja de reportar) |
| [`conexionhydra.md`](conexionhydra.md) | Plan de la conexión Hydra → RRHH (contratación). Rol SST y exámenes médicos en §16, qué es cada pestaña de la pantalla (Lotes recibidos, Avisos a Hydra, Equivalencias de catálogo) en §16.5 y despliegue del 2026-10-30 en §16.6 — **desplegado el 2026-10-11: Hydra completo; en Gestor, pull y `.env` hechos, falta confirmar las migraciones 059-061 y la verificación, ver §14.8** (Fases 1-8.5: backends de Gestor e Hydra, pantallas de RRHH en `src/components/contratacionHydra/` con la ruta `/recursos-humanos/contratacion-hydra`, y la pantalla "Contratación" en el frontend de Hydra; despliegue (Fase 9): guía en §14, estado en §14.8; antes de activar en un servidor: `npm run verificar-hydra`). Las reglas de catálogos de `AgentForm.jsx` están copiadas en `src/utils/catalogosRRHH.js` del frontend: si cambia una, hay que cambiar la otra. Las pruebas entre las dos apps se hacen primero en local con ambos backends corriendo (§13.6). API de RRHH en `/api/contratacion-hydra`; API máquina-a-máquina en `/api/integraciones/hydra/v1`, montada antes de `express.json()`; requiere `HYDRA_API_KEY`/`HYDRA_HMAC_SECRET` en `.env` (sin ellas responde 503). Avisos a Hydra por outbox: `node scripts/despacharEnviosHydra.js` (cron cada minuto; usa `HYDRA_CALLBACK_URL`/`_API_KEY`/`_HMAC_SECRET`). `UserCompany.create` ahora envuelve `crearEnConexion(conn, data)` y `validarObligatorios` vive en `utils/validarEmpleado.js`. Prueba local de Gestor solo: `node scripts/simularEnvioHydra.js` |
| [`claude/contextoriginal.md`](claude/contextoriginal.md) | Contexto completo de ambos repos, módulos, despliegue |
| [`claude/modulo recursoshumanos.md`](claude/modulo%20recursoshumanos.md) | Detalle del módulo de empleados/RRHH |
| [`docs/asislock/API_AsisLock.md`](docs/asislock/API_AsisLock.md) | Contrato de la API AsisLock → asistencia, para el equipo de AsisLock (`asistencia.md` §18) |
| [`claude/modulo recursoshumanos.md`](claude/modulo%20recursoshumanos.md) §49 | Expediente documental del empleado (migración 097): copia de las carpetas de Gestión Humana (Bogotá, ALTAS FORMATO) a `storage/expedientes/`, scripts `prepararExpedientes` → `empaquetarExpedientes` → `verificarCopiaExpedientes` → `registrarExpedientes`, sección "Expediente" en la pestaña Documentos — **desplegado el 2026-11-06** (4.520 archivos, 396 fichas) |
| [`claude/modulo recursoshumanos.md`](claude/modulo%20recursoshumanos.md) §52 | Módulo Red Maestra (RM) de Claro para el admin (migración 101): ficha RM + historial de requerimientos, listas editables, cargue/descarga con la plantilla RM — pendiente de despliegue |
| [`claude/modulo recursoshumanos.md`](claude/modulo%20recursoshumanos.md) §53 y [`asistencia.md`](asistencia.md) §59 | Red Maestra: totales por tipo (agentes/coordinadores/backoffice), nuevos ingresos de RRHH y retiros de Claro con su fecha de retiro en la RM, que registran los jefes desde su portal tras el aviso (migración 102) — pendiente de despliegue |
| [`claude/modulo recursoshumanos.md`](claude/modulo%20recursoshumanos.md) §56 | Descarga en Excel de empleados con toda su información para RRHH y financiera: `GET /api/users-company/export/empleados?estados=&campoFecha=ingreso|retiro|registro&desde=&hasta=` (`verificarGestionRRHH`, lógica en `utils/reporteEmpleados.js`), columnas de la plantilla de cargue + retiro y resto de la ficha; "Descargar jefaturas" ya no aparece a RRHH ni financiera (solo vista de solo lectura). §56.1: rango de fechas en la tabla de Personal de la empresa, combinable con los filtros; §56.2: KPI de activos/retirados según los filtros. Backend `f3a150b`, frontend `e1dd378`/`0628f40`/`2b22cef` en `sebas-branch`, sin migración, pendiente de merge/despliegue |
| [`claude/modulo recursoshumanos.md`](claude/modulo%20recursoshumanos.md) §57 | Consolidado de novedades: columna "Registrada", filtros Tipo/Campaña/Soportes y rango desde/hasta sobre la fecha de registro (o inicial/final), y "Descargar Excel" con los mismos filtros: `GET /api/users-company/novedades/export` (`verificarGestionRRHH`, lógica en `utils/reporteNovedades.js`). `FiltroChip` ahora vive en `src/components/FiltroChip.jsx`. Sin migración, sin commit todavía |
| [`claude/modulo recursoshumanos.md`](claude/modulo%20recursoshumanos.md) §58 | Pasivo vacacional calculado con la fórmula del Excel de Gestión Humana (DAYS360+1, 15/360): saldo inicial al corte del Excel (migración 106, `scripts/cargarPasivoVacacional.js`), disfrutados y compensados posteriores desde las novedades de Vacaciones según su modalidad (§59, migración 107), valor = días × salario / 30; `GET /api/users-company/pasivo-vacacional?fecha=` y `/export` (`utils/pasivoVacacional.js`). Pantalla reescrita en `PasivoVacacional.jsx`. Sin commit todavía |
| Pestaña "Empleados activos" del técnico de inventario | Cruce por cédula de los empleados (último contrato) con los usuarios activos de los 8 servidores Aware: `GET /api/aware-agentes/cruce` (`routes/awareAgentes.js`, roles `tecnicoInventario`/`gestorActivos`/`admin`), lógica pura en `utils/cruceAware.js` (con tests). Aware está en la red privada `10.255.255.x`, que este servidor no alcanza: los datos vienen de VoxPro (`GET /api/gestor/aware-agentes`, repo `voxpro-backend`, túnel SSH por Kraken, caché de 10 min). Requiere `VOXPRO_API_URL` y `VOXPRO_GESTOR_TOKEN` en `.env` (sin ellas responde 503) y `GESTOR_AWARE_TOKEN` con el mismo valor en el `.env` de VoxPro. Frontend: `/inventario-tecnico/empleados`, `EmpleadosAware.jsx` |
| Mantenimientos, hoja de vida y bajas del técnico de inventario (migración 104) | El técnico registra mantenimientos **preventivos** (casillas: pasta térmica, limpieza de componentes, formateo; solo `ECC-CPU`/`ECC-POR`/`ECC-SER`) o **correctivos** (descripción), traslada equipos de puesto y pide la baja **con observación obligatoria**; el admin la aprueba o rechaza desde "Historial de componentes" (rechazar devuelve el estado anterior; aprobar una solicitud vieja sin observación o dar de baja directo exige comentario). Alerta por fecha del último preventivo (o, de respaldo, la última nota de `inventario_observaciones`): 3 meses naranja, 6 meses rojo. Hoja de vida por equipo con PDF (`GET /api/activos-tecnico/:id/hoja-vida`, el PDF lo arma el frontend con jsPDF en `src/utils/hojaVidaPdf.js`). Rutas en `routes/activosTecnico.js`, lógica en `controllers/mantenimientoActivoController.js` + `models/MantenimientoActivo.js`, reglas puras en `utils/mantenimientoActivos.js` (con tests). El atajo `PUT /:id/estado-mantenimiento` ya no toca `pendiente_baja`, y el formulario del gestor (`PUT /api/activos/:id`) registra en el historial los cambios de puesto/site/estado/componentes, no crea ni saca bajas y no revive equipos dados de baja (solo admin) |
| [`claude/modulo recursoshumanos.md`](claude/modulo%20recursoshumanos.md) §61 | Pantalla "Cargos", solo de Recursos Humanos desde §61.4 (`/recursos-humanos/cargos`, API `/api/users-company/cargos`): tabla Cargo | Salario | editar | eliminar; crear, renombrar y eliminar cargos sin uso, con sus clientes y sueldo de referencia (`salario_referencia`, que filtra el cargo por cliente en el formulario). El cargue masivo encuentra jefes y analistas por nombre incompleto o cédula (`utils/personaPorNombre.js`), pero no con letras mal escritas (§61.3). Backend `43c5d8b`/`44af720`, frontend `62b2471`/`bb97d57`. Sin migración |
| [`claude/modulo recursoshumanos.md`](claude/modulo%20recursoshumanos.md) §62 | Novedades de Barranquilla por SQL (`Descargas/novedades_barranquilla_2026-11-25.sql`, con cédulas, no se versiona) y fecha de registro (`created_at`, UTC) de 5 novedades manuales movida al 6-nov 1:00 p. m. en producción |
| [`claude/modulo recursoshumanos.md`](claude/modulo%20recursoshumanos.md) §64 | El cargo DIRECTOR DE GESTION HUMANA (entra con cédula) ve en solo lectura empleados, novedades, traspasos y pasivo vacacional desde "Gestión Humana" en su portal: `consulta_rrhh` en el token por cargo (`utils/consultaRrhh.js`), `verifyToken` le abre solo GET de `/api/users-company`, `verificarConsultaRRHH` en las lecturas. Sin migración. Back `1b2e914`, front `5cf1a8e` en `sebas-branch`, pendiente merge |
| [`claude/modulo recursoshumanos.md`](claude/modulo%20recursoshumanos.md) §65 | Rol `workforce` (migración 114): consulta en solo lectura con Excel de personal laboral (`/api/users-company/laboral`, lista blanca de `utils/workforce.js`), novedades sin diagnóstico, traspasos sin salarios (Excel nuevo `/traspasos/export`), pasivo en días, horas extra sin dinero y novedades de asistencia (`/financiera/.../excel`). Frontend `/workforce/...` y `PersonalLaboral.jsx`. Back `144c9a3`, front `97c10f0` en `sebas-branch`, pendiente merge. §66: histórico de asistencia de todos con Excel de campañas, empleados y días (`/financiera/resumen-mensual/excel`), sin migración. §71: al filtrar retirados se ve el día en que se registró el retiro (`retiro.created_at`), con rango y Excel "Registro del retiro", sin migración. §70: "Sin horario" por campaña, centro de costo y persona (`/workforce/horarios/sin-horario`) y filtro en la grilla, sin migración (back `4b2d720`, front `a4becd3`, con §69). §69: la malla de Workforce se elige por centro de costo dentro del modal, con el listado de personas, solo frontend. §68: Excel de horarios (`/workforce/horarios/excel`) y la vista de una campaña a la vez con Anterior/Siguiente, sin migración (back `659d189`, front `b2d94e9`). §67: horarios por campaña y centro de costo con quién y cuándo, asignación manual y por malla y edición (`/api/asistencia/workforce/horarios`, migración 115), back `61d5789`, front `8a936fa` en `sebas-branch`, pendiente merge |
| [`claude/plan rendimiento.md`](claude/plan%20rendimiento.md) | Plan de rendimiento en producción (2026-11-25), **sin ejecutar**: compresión gzip (Express y nginx), documentos con enlace temporal firmado para abrirlos sin descargarlos completos, conteo de novedades y lista de empleados más liviana, frontend por pantalla y un índice por cédula; despliegue sin errores para quien está usando el programa (script de despliegue seguro del frontend, backend compatible primero, fuera de horario) |
| [`claude/plan refresco molinete.md`](claude/plan%20refresco%20molinete.md) | Plan **sin implementar** (2026-12-01): botón "Refrescar desde el molinete" por persona y día; el intermediario recoge la solicitud, reenvía el día desde ZKBio y el Gestor lo rehace (solo eventos de origen molinete, con foto antes/después). Mientras tanto, la receta SQL para una marcación corregida en ZKBio después de leída (caso de David López, `asistencia.md` §97) |
| `context/CONTEXT.md` | Detalle estable de incidentes, activos y analíticas (algo desactualizado) |
| `database/gestor.sql` | Dump de referencia del esquema |
