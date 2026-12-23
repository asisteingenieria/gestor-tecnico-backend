# Módulo de Asistencia — Plan de implementación

Estado: **implementado y en producción**. Backend (Fases 0-4 y 6) y frontend (Fase 5) completos y
probados contra el servidor real. Mapa de las sesiones posteriores al plan:
- §14 qué se construyó y en qué se desvió del plan · §15 creación de `director_operaciones`/`empleado`
  desde el admin (2026-09-16) · §16 la jerarquía es `jefe_area_id` (2026-09-23) · §17 rediseño
  "Opción C", endpoint `mis-jornadas` y dos bugs (2026-09-24/25).
- §18 integración AsisLock (062) · §19 cuentas de empleado por cédula (063) · §20 prueba E2E ·
  §21 copia de `login_biometrico` e id opcional (064) · §22 despliegue del 2026-10-19 y ficha 1010.
- **2026-10-20:** §23 todo jefe de área gestiona su equipo sin rol · §24 cuentas de empleado en su
  propia tabla `cuenta_empleado` (065) · §25 plantillas por jefe (066) y tres arreglos de interfaz ·
  §26 fin de las cuentas `director_operaciones` (067) y **despliegue en producción** · §27
  "Seleccionar todos" y asignación masiva en una transacción.
- **Pendientes vigentes: §28** (reemplaza la lista de §22).
Fecha del plan: 2026-09-15 · Fecha de implementación: 2026-09-15
Repos involucrados:
- Backend: `C:\Users\juan.acosta\Desktop\BackGestor\gestor-tecnico-backend`
- Frontend: `C:\Users\juan.acosta\Desktop\FrontGestor\gestor-tecnico-frontend`

---

## 1. Objetivo

Módulo de control de asistencia con dos roles nuevos:

- **`director_operaciones`**: crea horarios para los empleados a su cargo, aprueba o asigna
  horas extra, ve la trazabilidad completa de su equipo y **registra su propia asistencia**
  igual que un empleado.
- **`empleado`**: al iniciar sesión marca su entrada según el horario asignado, ve un contador
  en vivo del tiempo laborado, pausa con los botones **Baño** y **Almuerzo**, cierra el turno
  con el botón **Salida** (habilitado 10 min antes del fin de turno) y al final del día
  consulta la trazabilidad completa de su jornada.

---

## 2. Decisiones ya tomadas

| Tema | Decisión |
|---|---|
| Vínculo login ↔ empleado | Nueva columna `users.users_company_id` (FK nullable a `users_company`) |
| Jerarquía director → empleados | Se lee de `contrato.jefe_area_id` del contrato activo (corregido 2026-09-23, ver §16 — la decisión original de esta fila era `jefe_inmediato_id`) |
| Fuente de verdad del contador | **Backend**, a partir de eventos con timestamp de servidor; el total se recalcula en cada consulta, nunca se guarda un acumulado mutable |
| Alcance | Backend + frontend |

### 2.1 Zona horaria (crítico)

`config/db.js` fuerza `timezone: '+00:00'` y cada conexión ejecuta `SET time_zone = '+00:00'`.
Colombia es **UTC-5 sin horario de verano**.

Regla del módulo:
- Todo `DATETIME` de evento se guarda en **UTC**.
- La **fecha laboral** (`jornada.fecha`, `horario_asignado.fecha`) es un `DATE` calculado en
  **America/Bogota** — nunca `CURDATE()` del servidor, porque entre 19:00 y 23:59 hora Bogotá
  el UTC ya está en el día siguiente.
- Las horas de horario (`hora_entrada`, `hora_salida`) se guardan como `TIME` **en hora local
  de Bogotá** y se combinan con `fecha` para producir el instante UTC comparable.
- Helper único: `utils/fechaBogota.js`. Ningún controller hace aritmética de fechas a mano.

---

## 3. Arquitectura en capas

### 3.1 Punto de partida

El repositorio hoy tiene **dos capas**: `routes → controllers → models`, donde el modelo es
una clase con métodos estáticos que escribe SQL directo, y el controller mezcla validación de
entrada, reglas de negocio, acceso a datos y armado de la respuesta HTTP. El resultado son
controllers de 400–1300 líneas (`controllers/incidentController.js` tiene 1347) con el mismo
bloque `try/catch → console.error → res.status(500)` repetido en cada método.

Asistencia tiene más lógica de dominio que cualquier módulo existente (cálculo de tiempos,
máquina de estados de la jornada, autorización jerárquica, zona horaria). Replicar el patrón
actual produciría otro controller inmanejable e imposible de probar.

**Decisión: este módulo se implementa en cuatro capas**, dentro de sus propias carpetas, sin
tocar la estructura de los módulos existentes. Convive con la convención actual en lugar de
imponer una refactorización global.

### 3.2 Las capas

```
HTTP
 │
 ▼
routes/asistencia.js ──────────── Capa 1 · Enrutamiento
 │   · define rutas y las encadena con middlewares
 │   · verifyToken + verifyRole + validador del DTO
 │   · NO contiene lógica
 ▼
controllers/asistencia/*.js ───── Capa 2 · Controlador (adaptador HTTP)
 │   · traduce req → argumentos de dominio
 │   · invoca UN método de servicio
 │   · traduce el resultado → código HTTP + JSON
 │   · NO tiene SQL, NO tiene reglas de negocio, NO tiene try/catch propio
 ▼
services/asistencia/*.js ──────── Capa 3 · Servicio (reglas de negocio)
 │   · orquesta el caso de uso completo
 │   · aplica las reglas de §7 y la autorización jerárquica
 │   · abre y cierra las transacciones
 │   · lanza errores de dominio tipados
 │   · NO conoce req/res, NO escribe SQL
 ▼
repositories/asistencia/*.js ──── Capa 4 · Repositorio (acceso a datos)
 │   · único lugar con SQL del módulo
 │   · recibe opcionalmente una `connection` para participar de una transacción
 │   · devuelve objetos planos, sin lógica
 ▼
MySQL
```

Transversal a todas, sin dependencias hacia arriba:

```
domain/asistencia/     · motor de cálculo puro y reglas sin E/S (§6)
utils/fechaBogota.js   · conversión de zona horaria
errors/                · clases de error de dominio
```

**Regla de dependencia**: cada capa solo conoce la que tiene debajo. El dominio no conoce a
nadie. Esto es lo que permite probar el cálculo de tiempos sin base de datos ni servidor.

### 3.3 Responsabilidad de cada capa, en concreto

| Capa | Sí hace | No hace |
|---|---|---|
| **Ruta** | Declarar verbo, path, middlewares de auth y validación | Lógica, acceso a datos |
| **Controller** | Extraer `req.user`, `req.params`, `req.body`; llamar al servicio; elegir el código HTTP | SQL, cálculos, validación de negocio, `try/catch` (lo cubre el manejador central) |
| **Servicio** | Reglas, autorización, transacciones, emisión de eventos de socket | Tocar `req`/`res`, escribir SQL |
| **Repositorio** | `SELECT`/`INSERT`/`UPDATE` parametrizados, mapeo fila → objeto | Decidir nada |
| **Dominio** | Cálculo puro, máquina de estados, validación de invariantes | E/S de cualquier tipo |

### 3.4 Ejemplo: `POST /api/asistencia/mi-jornada/pausa`

```js
// routes/asistencia.js — Capa 1
router.post('/mi-jornada/pausa',
    canRegistrarAsistencia,
    validar(iniciarPausaSchema),
    asyncHandler(marcajeController.iniciarPausa)
);

// controllers/asistencia/marcajeController.js — Capa 2
async function iniciarPausa(req, res) {
    const jornada = await marcajeService.iniciarPausa({
        usersCompanyId: req.user.users_company_id,
        tipo: req.body.tipo,
        contexto: { ip: req.ip, userAgent: req.get('user-agent'), io: req.io }
    });
    res.json(jornada);
}

// services/asistencia/marcajeService.js — Capa 3
async function iniciarPausa({ usersCompanyId, tipo, contexto }) {
    const conn = await db.getConnection();
    try {
        await conn.beginTransaction();

        // bloqueo de fila: evita que un doble clic genere dos pausas
        const jornada = await jornadaRepo.findHoyParaActualizar(usersCompanyId, conn);
        if (!jornada) throw new ConflictoJornadaError('No hay una jornada iniciada');

        const eventos = await eventoRepo.findByJornada(jornada.idjornada, conn);
        const horario = await horarioRepo.findByEmpleadoYFecha(usersCompanyId, jornada.fecha, conn);

        // la decisión la toma el dominio, no el servicio
        const estado = calcularJornada(eventos, horario, new Date());
        assertPuedeIniciarPausa(estado, tipo);   // lanza ReglaAsistenciaError

        await eventoRepo.insertar({ jornadaId: jornada.idjornada, tipo: `inicio_${tipo}` }, conn);
        await jornadaRepo.actualizarTotales(jornada.idjornada, estado, conn);

        await conn.commit();
        notificarDirector(contexto.io, usersCompanyId, `inicio_${tipo}`);
        return await consultaService.estadoDeHoy(usersCompanyId);
    } catch (e) {
        await conn.rollback();
        throw e;
    } finally {
        conn.release();
    }
}

// repositories/asistencia/jornadaEventoRepository.js — Capa 4
async function insertar({ jornadaId, tipo, origen = 'empleado', ... }, conn = db) {
    const [r] = await conn.query(
        `INSERT INTO jornada_evento (jornada_id, tipo, ocurrido_en, origen, registrado_por_user_id, ip, user_agent)
         VALUES (?, ?, NOW(3), ?, ?, ?, ?)`,
        [jornadaId, tipo, origen, registradoPor, ip, userAgent]
    );
    return r.insertId;
}
```

Nótese que el `NOW(3)` vive en el repositorio (es un detalle de persistencia), el bloqueo
transaccional en el servicio (es una decisión de consistencia) y la regla "no puede haber dos
pausas abiertas" en el dominio (es una invariante del negocio).

### 3.5 Manejo de errores

Se introducen errores de dominio con código HTTP asociado, y **un solo** manejador central.
Esto elimina los ~40 bloques `try/catch` idénticos que el patrón actual habría exigido.

```js
// errors/AppError.js
class AppError extends Error {
    constructor(mensaje, statusCode = 400, codigo = 'ERROR') { ... }
}
class NoAutorizadoError    extends AppError { /* 403 */ }
class NoEncontradoError    extends AppError { /* 404 */ }
class ConflictoJornadaError extends AppError { /* 409 */ }
class ReglaAsistenciaError extends AppError { /* 422 */ }
```

```js
// middleware/errorHandler.js  (montado al final de index.js)
module.exports = (err, req, res, next) => {
    if (err instanceof AppError) {
        return res.status(err.statusCode).json({ success: false, codigo: err.codigo, message: err.message });
    }
    console.error('[asistencia]', err);
    res.status(500).json({ success: false, message: 'Error interno del servidor' });
};
```

`asyncHandler(fn)` envuelve cada controller para que un `await` rechazado llegue al manejador
en vez de colgar la petición — necesario porque Express 5 sí propaga promesas rechazadas pero
el módulo no debe depender de ese detalle.

> El `errorHandler` se monta después de todas las rutas existentes. Como los demás módulos ya
> responden sus propios errores, no cambia su comportamiento; solo captura lo que hoy quedaría
> sin manejar.

### 3.6 Validación de entrada

La validación de forma (tipos, requeridos, rangos, formato de fecha) se declara por endpoint
y se aplica como middleware, **antes** del controller. La validación de negocio (¿puede pausar
ahora?) vive en el dominio. Son cosas distintas y no se mezclan.

```js
// validators/asistenciaSchemas.js
const iniciarPausaSchema = {
    body: { tipo: { requerido: true, enum: ['bano', 'almuerzo'] } }
};
const asignarHorarioSchema = {
    body: {
        empleados:   { requerido: true, tipo: 'array', minimo: 1 },
        desde:       { requerido: true, tipo: 'fecha' },
        hasta:       { requerido: true, tipo: 'fecha' },
        dias_semana: { tipo: 'array', valores: [1,2,3,4,5,6,7] },
        plantilla_id:{ tipo: 'entero' }
    }
};
```

Se implementa con un validador propio de ~60 líneas (`middleware/validar.js`) para no agregar
dependencias al `package.json`. Si más adelante se acepta una librería, `zod` o `joi` sustituyen
el archivo sin tocar rutas ni controllers.

### 3.7 Por qué esta arquitectura y no la actual

| Problema del patrón vigente | Cómo lo resuelve el de capas |
|---|---|
| El cálculo de tiempos quedaría enterrado en un controller y sería imposible de probar | Vive en `domain/`, es una función pura y se prueba sin servidor |
| La misma regla se duplicaría en el endpoint en vivo y en el cierre nocturno | Ambos llaman a la misma función de dominio |
| El script de cierre nocturno necesitaría re-implementar la lógica o simular un `req` | Llama directo al servicio; el servicio no conoce HTTP |
| `try/catch` + `res.status(500)` repetido en cada método | Un manejador central y errores tipados |
| Cambiar una consulta obliga a buscar SQL disperso entre controller y modelo | Todo el SQL del módulo está en `repositories/` |
| La autorización jerárquica se olvidaría en algún endpoint | Un único `assertEmpleadoACargo` en el servicio, invocado por todos los casos de uso del director |

---

## 4. Buenas prácticas aplicadas

**Diseño**
1. **Responsabilidad única por archivo**: un servicio por área funcional (`marcajeService`,
   `horarioService`, `horaExtraService`, `consultaService`), no un archivo con todo.
2. **Dominio sin E/S**: el motor de cálculo no importa `db`, ni `Date.now()` implícito — el
   instante de corte se le pasa como parámetro. Eso lo hace determinista y probable.
3. **Una sola definición de cada regla**. "Tiempo laborado", "llegada tarde" y "puede marcar
   salida" se calculan en un único lugar; el frontend nunca los recalcula, solo los muestra.
4. **Inyección de la conexión**: todo repositorio acepta `conn = db`, de modo que el mismo
   método sirve dentro y fuera de una transacción.
5. **Eventos inmutables**: `jornada_evento` no se actualiza ni se borra nunca; una corrección
   es un evento nuevo con autor y nota. La auditoría es una propiedad del modelo, no un extra.

**Corrección**
6. **Consultas siempre parametrizadas** (`?`), nunca interpolación de strings. Aplica también
   a los filtros dinámicos de los reportes, que se arman como lista de condiciones + arreglo
   de parámetros.
7. **Transacciones donde hay más de una escritura**: marcar un evento y actualizar los totales
   de la jornada ocurren juntos o no ocurren.
8. **Bloqueo optimista/pesimista en el marcaje**: `SELECT ... FOR UPDATE` sobre la fila de
   `jornada`, para que un doble clic o dos pestañas abiertas no generen dos eventos `entrada`.
9. **Idempotencia** en `POST /mi-jornada/entrada`: llamarlo dos veces no duplica el marcaje.
10. **Autorización en el servidor, siempre**. Ningún endpoint confía en que el front escondió
    un botón. El flag `puede_marcar_salida` es una ayuda visual; la validación real está en §7.
11. **Timestamps del servidor exclusivamente** (`NOW(3)`). El cliente nunca envía la hora.
12. **Zona horaria centralizada** en `utils/fechaBogota.js`; prohibido hacer aritmética de
    fechas en controllers o servicios.

**Mantenibilidad**
13. **Convenciones del repositorio**: español, `snake_case` en base de datos, `camelCase` en
    JavaScript, mensajes de error en español, respuestas con la forma
    `{ success, message, ...datos }` que ya usan los demás módulos.
14. **Sin números mágicos**: los 10 minutos del botón de salida, la tolerancia de entrada y
    los límites de pausa salen de la tabla `asistencia_parametro` (§5), no de literales
    dispersos por el código.
15. **Migraciones idempotentes y versionadas**, con la sección `-- UP` y el `DROP TABLE IF
    EXISTS` correspondiente, igual que la 034.
16. **Índices declarados desde el inicio** para los patrones de consulta reales (por empleado
    y rango de fechas, por estado, por jornada).
17. **Pruebas del dominio**: casos borde del motor de cálculo (turno que cruza medianoche,
    pausa sin cerrar, salida anticipada, extra sin aprobar, doble pausa) como archivos
    ejecutables bajo `tests/`. Hoy `npm test` no existe; se agrega para este módulo con el
    runner nativo de Node (`node --test`), sin dependencias nuevas.
18. **Contrato de API documentado** en §8 antes de escribir el frontend, para que ambos lados
    avancen en paralelo.

---

## 5. Modelo de datos

### Migración `043_add_asistencia_roles_y_vinculo_empleado.sql`

```sql
-- 1. Reescribir el ENUM de roles (MySQL no permite agregar un valor suelto).
--    Se conserva la lista completa vigente tras la migración 037.
ALTER TABLE users MODIFY COLUMN role ENUM(
    'admin','supervisor','coordinador','jefe_operaciones','technician',
    'administrativo','anonimo','gestorActivos','tecnicoInventario',
    'directivoFinanciero','disenador','recursosHumanos',
    'director_operaciones','empleado'
) NOT NULL DEFAULT 'technician';

-- 2. Vincular la cuenta de login con la ficha de RRHH.
ALTER TABLE users
  ADD COLUMN users_company_id INT NULL AFTER departamento,
  ADD CONSTRAINT fk_users_users_company
    FOREIGN KEY (users_company_id) REFERENCES users_company(id)
    ON DELETE SET NULL ON UPDATE CASCADE,
  ADD UNIQUE KEY uq_users_users_company (users_company_id);
```

> **Backfill**: script `scripts/vincularUsuariosEmpleados.js` que cruza por
> `users.full_name` ↔ `users_company.nombre_propio` / número de identificación y deja un
> reporte de los que no hicieron match para resolverlos a mano. La columna es nullable, así
> que los usuarios existentes (técnicos, coordinadores, etc.) no se rompen.

### Migración `044_create_asistencia_tables.sql`

#### `horario_plantilla` — turnos reutilizables

| Columna | Tipo | Notas |
|---|---|---|
| `idhorario_plantilla` | INT PK AI | |
| `nombre` | VARCHAR(80) | "Turno mañana 7-16" |
| `hora_entrada` | TIME NOT NULL | hora Bogotá |
| `hora_salida` | TIME NOT NULL | |
| `minutos_almuerzo` | SMALLINT NOT NULL DEFAULT 60 | |
| `hora_almuerzo_inicio` | TIME NULL | hora exacta de almuerzo, si aplica |
| `tolerancia_entrada_min` | SMALLINT NOT NULL DEFAULT 5 | |
| `creado_por_user_id` | INT FK users(id) | |
| `activo` | TINYINT(1) DEFAULT 1 | |

#### `horario_asignado` — el horario de un empleado en una fecha

| Columna | Tipo | Notas |
|---|---|---|
| `idhorario_asignado` | INT PK AI | |
| `users_company_id` | INT NOT NULL FK | el empleado |
| `fecha` | DATE NOT NULL | fecha laboral (Bogotá) |
| `horario_plantilla_id` | INT NULL FK | origen, si vino de plantilla |
| `hora_entrada` / `hora_salida` | TIME NOT NULL | copiadas de la plantilla, editables |
| `minutos_almuerzo` | SMALLINT DEFAULT 60 | |
| `hora_almuerzo_inicio` | TIME NULL | **si está definida, el almuerzo tiene hora exacta** |
| `tolerancia_entrada_min` | SMALLINT DEFAULT 5 | |
| `es_descanso` | TINYINT(1) DEFAULT 0 | día libre programado |
| `creado_por_user_id` | INT FK users(id) | el director |
| `notas` | VARCHAR(255) NULL | |

`UNIQUE KEY (users_company_id, fecha)` — un horario por empleado por día.

#### `jornada` — cabecera del día (cache derivado, recalculable)

| Columna | Tipo | Notas |
|---|---|---|
| `idjornada` | INT PK AI | |
| `users_company_id` | INT NOT NULL FK | |
| `horario_asignado_id` | INT NULL FK | puede no haber horario |
| `fecha` | DATE NOT NULL | |
| `estado` | ENUM('pendiente','en_curso','en_pausa','finalizada','ausente') | |
| `hora_entrada_real` / `hora_salida_real` | DATETIME(3) NULL | UTC |
| `minutos_tarde` | SMALLINT DEFAULT 0 | |
| `minutos_trabajados` | INT DEFAULT 0 | neto, sin pausas |
| `minutos_pausa_bano` | INT DEFAULT 0 | |
| `minutos_pausa_almuerzo` | INT DEFAULT 0 | |
| `minutos_extra` | INT DEFAULT 0 | solo tiempo con hora extra aprobada |
| `minutos_salida_anticipada` | INT DEFAULT 0 | |
| `desviacion_almuerzo_min` | INT DEFAULT 0 | vs. `hora_almuerzo_inicio` |
| `cerrada_automaticamente` | TINYINT(1) DEFAULT 0 | |
| `ajustada_por_user_id` | INT NULL FK users(id) | corrección manual del director |

`UNIQUE KEY (users_company_id, fecha)`.

> Estos totales son **derivados**: siempre se pueden reconstruir desde `jornada_evento`.
> Se persisten para que los reportes históricos y los rankings no tengan que reprocesar
> eventos. El endpoint de "mi jornada de hoy" recalcula al vuelo.

#### `jornada_evento` — append-only, **la fuente de verdad**

| Columna | Tipo | Notas |
|---|---|---|
| `idjornada_evento` | INT PK AI | |
| `jornada_id` | INT NOT NULL FK ON DELETE CASCADE | |
| `tipo` | ENUM('entrada','inicio_bano','fin_bano','inicio_almuerzo','fin_almuerzo','salida','inicio_extra','fin_extra') | |
| `ocurrido_en` | DATETIME(3) NOT NULL | **siempre `NOW(3)` del servidor**, jamás un timestamp del cliente |
| `origen` | ENUM('empleado','director','sistema') DEFAULT 'empleado' | |
| `registrado_por_user_id` | INT NULL FK users(id) | quién lo registró si no fue el propio empleado |
| `nota` | VARCHAR(255) NULL | motivo de ajuste manual |
| `ip` | VARCHAR(45) NULL | |
| `user_agent` | VARCHAR(255) NULL | |

Índice `(jornada_id, ocurrido_en)`. **Nunca se borran ni se editan**: una corrección se
registra como un evento nuevo con `origen='director'` y su nota.

#### `hora_extra`

| Columna | Tipo | Notas |
|---|---|---|
| `idhora_extra` | INT PK AI | |
| `users_company_id` | INT NOT NULL FK | |
| `fecha` | DATE NOT NULL | |
| `tipo` | ENUM('solicitada','asignada') | solicitada = la pide el empleado; asignada = la impone el director |
| `minutos_estimados` | INT NOT NULL | |
| `minutos_aprobados` | INT NULL | lo que realmente se autoriza |
| `minutos_ejecutados` | INT DEFAULT 0 | lo efectivamente trabajado, calculado desde eventos |
| `estado` | ENUM('pendiente','aprobada','rechazada','cancelada') DEFAULT 'pendiente' | |
| `motivo` | VARCHAR(255) | |
| `solicitado_por_user_id` | INT FK users(id) | |
| `aprobado_por_user_id` | INT NULL FK users(id) | |
| `fecha_decision` | DATETIME NULL | |
| `comentario_director` | VARCHAR(255) NULL | |

Índice `(users_company_id, fecha)`, `(estado)`.

#### `asistencia_parametro` — configuración, no constantes en el código

| Columna | Tipo | Notas |
|---|---|---|
| `clave` | VARCHAR(60) PK | |
| `valor` | VARCHAR(60) NOT NULL | |
| `tipo_dato` | ENUM('entero','decimal','booleano','texto') | |
| `descripcion` | VARCHAR(160) | |
| `actualizado_por_user_id` | INT NULL FK users(id) | |
| `updated_at` | DATETIME ON UPDATE CURRENT_TIMESTAMP | |

Semilla — migración `045_seed_asistencia_parametros.sql`:

| clave | valor | significado |
|---|---|---|
| `minutos_habilitar_salida` | 10 | ventana previa para el botón Salida |
| `tolerancia_entrada_min` | 5 | valor por defecto si el horario no lo define |
| `limite_bano_min_por_pausa` | 15 | umbral de alerta |
| `limite_bano_min_por_dia` | 30 | umbral de alerta |
| `desviacion_almuerzo_alerta_min` | 15 | vs. hora programada |
| `dias_edicion_retroactiva` | 7 | hasta cuántos días atrás puede ajustar el director |

Se lee una vez por proceso y se cachea en memoria con invalidación al escribir. Ningún
literal de estos valores aparece en el código.

---

### 5.1 Normalización

El esquema cumple **3FN**, y las tres tablas principales también **BCNF**. El análisis:

| Tabla | Clave | Dependencias funcionales | Forma |
|---|---|---|---|
| `horario_plantilla` | `idhorario_plantilla` | todos los atributos dependen solo de la PK | BCNF |
| `horario_asignado` | `idhorario_asignado`, con candidata `(users_company_id, fecha)` | los atributos dependen de la candidata completa; ninguno depende de otro no-clave | BCNF |
| `jornada` | `idjornada`, candidata `(users_company_id, fecha)` | atributos de identificación dependen de la candidata; los totales son derivados (ver excepción 2) | 3FN |
| `jornada_evento` | `idjornada_evento` | `jornada_id`, `tipo`, `ocurrido_en`, autor e IP dependen solo de la PK | BCNF |
| `hora_extra` | `idhora_extra` | idem; `minutos_ejecutados` es derivado (excepción 2) | 3FN |
| `asistencia_parametro` | `clave` | `valor`, `tipo_dato`, `descripcion` dependen de la clave | BCNF |

**Qué se evitó deliberadamente**

- **Nada de datos del empleado duplicados.** `jornada` y `horario_asignado` guardan solo
  `users_company_id`; nombre, cédula, cargo, área y jefe se leen de `users_company` y
  `contrato` por JOIN. No hay un `nombre_empleado` copiado en ninguna tabla del módulo.
- **La jerarquía no se duplica.** "Quién está a cargo de quién" existe una sola vez, en
  `contrato.jefe_area_id` (antes `jefe_inmediato_id`, corregido en §16). El módulo la
  consulta, no la copia — era el motivo para descartar la alternativa de una tabla
  `asistencia_equipo` propia.
- **No hay tabla `jornada_pausa`.** Una pausa es el par de eventos `inicio_x`/`fin_x` y se
  deriva de `jornada_evento`. Guardarla además como fila propia significaría mantener el
  mismo hecho en dos lugares, con el riesgo clásico de que diverjan. Si las consultas de
  reportes lo piden, se agrega una **VISTA** `v_jornada_pausa`, que no almacena nada.
- **Sin campos multivaluados.** Nada de listas separadas por comas; las alertas del día son
  calculadas, no un campo de texto.
- **Sin grupos repetitivos.** No existe `pausa1_inicio`, `pausa2_inicio`…; las pausas son
  filas, no columnas.

**Dos desnormalizaciones controladas, y su justificación**

1. **`horario_asignado` copia los valores de `horario_plantilla`** (`hora_entrada`,
   `hora_salida`, `minutos_almuerzo`, `tolerancia`) en vez de solo referenciarla.
   No es redundancia: es un **snapshot histórico**. Si el director edita la plantilla
   "Turno mañana" en octubre, los horarios de septiembre —y las jornadas calculadas contra
   ellos— no pueden cambiar retroactivamente. El `horario_plantilla_id` se conserva solo como
   trazabilidad del origen. Es el mismo criterio con el que una factura copia el precio del
   producto.
2. **`jornada` guarda totales derivables de `jornada_evento`** (`minutos_trabajados`,
   `minutos_tarde`, etc.), y `hora_extra.minutos_ejecutados` igual.
   Es una **caché derivada**, no una fuente de verdad. Las reglas que la mantienen honesta:
   - se recalcula siempre con la **misma** función de dominio que usa el endpoint en vivo;
   - se actualiza dentro de la misma transacción que inserta el evento;
   - existe `scripts/recalcularJornadas.js` que la reconstruye desde cero para cualquier
     rango, de modo que un total corrupto es reparable sin pérdida de información;
   - ninguna regla de negocio lee estos campos para decidir; solo los reportes los leen.

   La alternativa —recorrer todos los eventos de todos los empleados en cada reporte mensual—
   haría inviables las estadísticas de §9.

**Sobre los `ENUM`**

`jornada_evento.tipo`, `jornada.estado` y `hora_extra.estado` son `ENUM` y no tablas de
catálogo. Es intencional: son conjuntos **cerrados y acoplados al código** —agregar un valor
exige escribir la lógica que lo interpreta, así que una tabla editable daría una falsa
sensación de extensibilidad. Además es la convención del repositorio (`activos.estado`,
`users.role`). En cambio, lo que sí es **parametrizable por el negocio** —tolerancias y
límites— vive en `asistencia_parametro`, que es una tabla precisamente porque debe cambiarse
sin desplegar código.

**Índices**

```sql
-- patrones de consulta reales del módulo
UNIQUE (users_company_id, fecha)              -- en horario_asignado y en jornada
INDEX  (jornada_id, ocurrido_en)              -- reconstrucción de la línea de tiempo
INDEX  (users_company_id, fecha)              -- historial por empleado y rango
INDEX  (estado)                               -- bandeja de horas extra pendientes
INDEX  (fecha, estado)                        -- tablero del director "hoy"
```

---

## 6. Motor de cálculo

Archivo: **`domain/asistencia/calcularJornada.js`** — función pura, sin acceso a base de datos, para que
sea testeable y para que el mismo código sirva al endpoint en vivo y al cierre del día.

```js
/**
 * @param {Array}  eventos  ordenados por ocurrido_en ASC
 * @param {Object} horario  horario_asignado (puede ser null)
 * @param {Date}   ahora    instante de corte (NOW del servidor)
 * @returns {Object} totales + flags de UI
 */
calcularJornada(eventos, horario, ahora)
```

Devuelve:

```js
{
  estado: 'en_curso' | 'en_pausa' | 'finalizada' | 'pendiente',
  minutosTrabajados,        // contador principal
  minutosPausaBano,
  minutosPausaAlmuerzo,
  pausaActiva: null | { tipo: 'bano'|'almuerzo', desde, minutosTranscurridos },
  minutosTarde,
  minutosExtra,
  minutosSalidaAnticipada,
  desviacionAlmuerzoMin,
  puedeMarcarSalida: bool,  // ahora >= hora_salida - 10 min
  segundosParaHabilitarSalida,
  alertas: [ 'llegada_tarde', 'bano_excedido', 'almuerzo_fuera_de_horario', ... ]
}
```

**Algoritmo del contador principal**

1. Si no hay evento `entrada` → `minutosTrabajados = 0`, estado `pendiente`.
2. `fin = evento salida ?? ahora`.
3. `bruto = fin - entrada`.
4. Recorrer los eventos emparejando `inicio_*` con su `fin_*`. Una pausa sin cierre se cierra
   contra `fin`. Acumular por tipo.
5. `minutosTrabajados = bruto - (pausaBano + pausaAlmuerzo)`.
6. Si `fin > hora_salida` y existe una `hora_extra` aprobada para esa fecha:
   `minutosExtra = min(fin - hora_salida, minutos_aprobados)`.
   Si no hay aprobación, el excedente **no** cuenta como extra y se levanta la alerta
   `extra_sin_aprobar`.

**Por qué eventos y no un acumulado**: si el empleado refresca, cierra la pestaña, se le va
el internet o cambia el reloj de su PC, el total sigue siendo correcto porque se recalcula
desde marcas de tiempo del servidor.

---

## 7. Reglas de negocio

| Regla | Detalle |
|---|---|
| **Marcaje de entrada** | El front llama `POST /mi-jornada/entrada` al cargar la pantalla tras el login. El backend crea la `jornada` (si no existe) y el evento `entrada`. Idempotente: un segundo llamado el mismo día devuelve la jornada existente sin duplicar. |
| **Llegada tarde** | `minutos_tarde = max(0, entrada_real − (hora_entrada + tolerancia))`. Tolerancia por horario, default 5 min. |
| **Una pausa a la vez** | El servidor rechaza `inicio_bano` si hay una pausa abierta (422 `REGLA_ASISTENCIA`; el plan decía 409, ver §20). Igual para `inicio_almuerzo`. |
| **Almuerzo con hora exacta** | Si `hora_almuerzo_inicio` está definida, se calcula `desviacion_almuerzo_min = abs(inicio_real − hora_programada)`. **No se bloquea** el marcaje; se registra la desviación y se levanta alerta si supera 15 min. Si es NULL, el almuerzo es libre. |
| **Exceso de almuerzo** | Si la pausa de almuerzo supera `minutos_almuerzo`, el excedente descuenta del tiempo laborado (ya lo hace el cálculo) y genera alerta `almuerzo_excedido`. |
| **Baño** | Sin bloqueo. Alerta si una pausa supera 15 min o si el acumulado del día supera 30 min. Ambos configurables. |
| **Botón Salida** | Habilitado solo cuando `ahora >= hora_salida − 10 min`. **Validado en el servidor** (422 `REGLA_ASISTENCIA` si se intenta antes; el plan decía 403, ver §20); el front solo refleja el flag `puedeMarcarSalida`. |
| **Salida anticipada** | Entre −10 min y la hora de salida cuenta como salida anticipada: se registra `minutos_salida_anticipada` con alerta, pero se permite (es la ventana que pidió el negocio). |
| **Horas extra** | Solo cuentan tras la hora de salida y solo con un registro `hora_extra` en estado `aprobada`. El empleado puede pedirlas (`tipo='solicitada'`) y el director aprueba; o el director las asigna directamente (`tipo='asignada'`, ya nace `aprobada`). |
| **Jornada sin marcar** | Un empleado con horario y sin evento `entrada` al terminar el día queda `ausente`. Se resuelve de forma perezosa al consultar y con un cierre nocturno (ver §10). |
| **Turno sin marcar salida** | Cierre automático a la `hora_salida` con `cerrada_automaticamente = 1` y alerta `sin_marcar_salida`, para que el contador no crezca indefinidamente. |
| **Autorización** | Un director solo opera sobre empleados cuyo contrato activo tenga `jefe_area_id` = su `users_company_id` (corregido 2026-09-23, ver §16 — antes `jefe_inmediato_id`). Se valida en **cada** endpoint con un helper compartido, nunca solo en el front. |
| **Director como empleado** | El director usa exactamente los mismos endpoints `/mi-jornada/*`. Si tiene horario asignado, aplica igual. |

---

## 8. API — `/api/asistencia`

Todas las rutas pasan por `verifyToken`. Montaje en `index.js`:
`app.use('/api/asistencia', require('./routes/asistencia'));`

### 8.1 Empleado (y director sobre sí mismo)

| Método | Ruta | Descripción |
|---|---|---|
| `GET` | `/mi-horario?desde=&hasta=` | `{ campania, centro_costo, horarios }` del rango (default: semana actual); cada horario trae `plantilla`. Antes de §46 era un arreglo |
| `GET` | `/mi-jornada/hoy` | Estado en vivo: contadores calculados, pausa activa, flags de botones |
| `POST` | `/mi-jornada/entrada` | Marca entrada (idempotente) |
| `POST` | `/mi-jornada/pausa` | Body `{ tipo: 'bano' \| 'almuerzo' }` |
| `POST` | `/mi-jornada/pausa/fin` | Cierra la pausa activa |
| `POST` | `/mi-jornada/salida` | 422 si faltan más de 10 min |
| `GET` | `/mi-jornada/:fecha/trazabilidad` | Línea de tiempo del día + totales + alertas |
| `GET` | `/mis-jornadas?desde=&hasta=` | Filas crudas de `jornada` del rango (default: semana actual) — agregada 2026-09-25, ver §17 |
| `GET` | `/mis-estadisticas?desde=&hasta=` | Agregados del periodo (§9) |
| `POST` | `/horas-extra/solicitar` | `{ fecha, minutos_estimados, motivo }` |
| `GET` | `/mis-horas-extra?estado=` | Historial propio |

**Respuesta de `/mi-jornada/hoy`** (contrato para el front):

```json
{
  "jornada_id": 42,
  "fecha": "2026-09-15",
  "estado": "en_curso",
  "servidor_ahora": "2026-09-15T14:32:10.123Z",
  "horario": {
    "hora_entrada": "08:00:00",
    "hora_salida": "17:00:00",
    "hora_almuerzo_inicio": "12:30:00",
    "minutos_almuerzo": 60
  },
  "hora_entrada_real": "2026-09-15T13:07:42.000Z",
  "minutos_tarde": 2,
  "minutos_trabajados": 84,
  "minutos_pausa_bano": 6,
  "minutos_pausa_almuerzo": 0,
  "pausa_activa": null,
  "minutos_extra": 0,
  "puede_marcar_salida": false,
  "segundos_para_habilitar_salida": 9470,
  "alertas": ["llegada_tarde"]
}
```

El front arranca su contador local desde `minutos_trabajados` usando `servidor_ahora` como
referencia (evita depender del reloj del cliente) y resincroniza cada 60 s.

### 8.2 Director de operaciones

| Método | Ruta | Descripción |
|---|---|---|
| `GET` | `/equipo` | Empleados a cargo con su estado de hoy en vivo, campaña, centro de costo y `turno` (§45, §47) |
| `GET` | `/equipo/:empleadoId/jornadas?desde=&hasta=` | Historial de jornadas |
| `GET` | `/equipo/:empleadoId/jornada/:fecha/trazabilidad` | Trazabilidad completa del día |
| `GET` | `/equipo/estadisticas?desde=&hasta=` | Consolidado del equipo |
| `GET` | `/horarios/plantillas` · `POST` · `PUT /:id` · `DELETE /:id` | CRUD de plantillas |
| `GET` | `/horarios?empleadoId=&desde=&hasta=` | Consultar horarios asignados |
| `POST` | `/horarios` | Asignación **masiva**: `{ empleados: [id], desde, hasta, dias_semana: [1..5], plantilla_id }` o valores sueltos |
| `PUT` | `/horarios/:id` · `DELETE /:id` | Editar/eliminar una asignación |
| `GET` | `/horas-extra?estado=pendiente` | Bandeja de aprobación |
| `PUT` | `/horas-extra/:id/aprobar` | `{ minutos_aprobados, comentario }` |
| `PUT` | `/horas-extra/:id/rechazar` | `{ comentario }` |
| `POST` | `/horas-extra/asignar` | `{ empleados: [id], fecha, minutos, motivo }` → nace aprobada |
| `POST` | `/equipo/jornada/:id/evento` | Registro manual con `origen='director'` y nota obligatoria |

Financiera (`isFinanciera`) tiene sus rutas bajo `/financiera/…` (§32, §35-§37); la de la jornada de
hoy en vivo de todos es `GET /financiera/en-vivo?campania_id=` (§47).

### 8.3 Socket.IO

Reutilizando `global.sendMessageToUser` y `req.io` del `index.js` actual:

- Cada marcaje de un empleado emite `asistencia:evento` al socket de su director →
  el panel de equipo se actualiza sin polling.
- Una solicitud de hora extra emite `asistencia:hora_extra_solicitada` al director.
- Una aprobación/rechazo emite `asistencia:hora_extra_resuelta` al empleado.

---

## 9. Estadísticas

**Empleado — "mi trazabilidad del día"**
- Línea de tiempo de eventos con hora local (entrada 08:02, baño 10:15–10:21, almuerzo…, salida).
- Hora programada vs. hora real de entrada y los minutos de retraso.
- Tiempo laborado neto vs. tiempo esperado del turno, con el % de cumplimiento.
- Desglose de pausas: total baño, total almuerzo, desviación frente a la hora programada.
- Horas extra ejecutadas y su estado de aprobación.
- Alertas del día.

**Empleado — periodo (semana/mes)**
- Días trabajados, ausencias, descansos.
- Puntualidad: % de días a tiempo, minutos de retraso acumulados, hora promedio de entrada.
- Horas laboradas acumuladas vs. esperadas.
- Promedio diario en pausas, tendencia por día de la semana.
- Horas extra aprobadas vs. ejecutadas.
- Racha actual de días puntuales.

**Director — equipo**
- Tablero en vivo: quién está trabajando, en pausa, sin marcar, ausente.
- Ranking de puntualidad y de cumplimiento horario.
- Empleados con alertas activas (baño excedido, extra sin aprobar, sin marcar salida).
- Consolidado de horas extra del periodo por empleado y total.
- Exportación a Excel/PDF (el front ya tiene `xlsx` y `jspdf`).

---

## 10. Cierre del día

Se necesita cerrar jornadas sin `salida` y marcar ausencias. Dos mecanismos complementarios:

1. **Perezoso** (siempre activo): cualquier consulta a una jornada de una fecha pasada que
   siga `en_curso`/`pendiente` la normaliza antes de responder. No depende de ningún proceso
   externo.
2. **Programado**: `scripts/cerrarJornadasDelDia.js`, ejecutable por cron a las 23:30 Bogotá
   (04:30 UTC) en el servidor de despliegue. Recalcula y persiste los totales del día.

El mecanismo 1 hace que el módulo sea correcto aun si el cron no está configurado; el 2
mantiene los reportes rápidos.

---

## 11. Archivos a crear / modificar

### Backend

La estructura sigue las capas de §3. Cada carpeta nueva agrupa por módulo (`asistencia/`)
para que el módulo sea legible y removible como una unidad.

**Nuevos**
```
migrations/
  043_add_asistencia_roles_y_vinculo_empleado.sql
  044_create_asistencia_tables.sql
  045_seed_asistencia_parametros.sql

domain/asistencia/                    ← Capa transversal · sin E/S, 100% probable
  calcularJornada.js                  // motor de cálculo (§6)
  reglasJornada.js                    // assertPuedeIniciarPausa, assertPuedeMarcarSalida, ...
  estadosJornada.js                   // máquina de estados y transiciones válidas
  index.js                            // fachada del dominio

repositories/asistencia/              ← Capa 4 · único lugar con SQL del módulo
  horarioPlantillaRepository.js
  horarioAsignadoRepository.js
  jornadaRepository.js                // incluye findHoyParaActualizar (SELECT ... FOR UPDATE)
  jornadaEventoRepository.js
  horaExtraRepository.js
  equipoRepository.js                 // empleados a cargo vía contrato.jefe_area_id (§16)
  parametroRepository.js

services/asistencia/                  ← Capa 3 · reglas, transacciones, autorización
  marcajeService.js                   // entrada, pausas, salida
  consultaService.js                  // estado de hoy, trazabilidad, estadísticas
  horarioService.js                   // plantillas y asignación masiva
  horaExtraService.js                 // solicitud, aprobación, asignación
  equipoService.js                    // vistas del director + assertEmpleadoACargo
  cierreService.js                    // normalización de jornadas vencidas (§10)
  notificacionService.js              // emisión de eventos Socket.IO

controllers/asistencia/               ← Capa 2 · adaptadores HTTP, sin lógica
  marcajeController.js
  consultaController.js
  horarioController.js
  horaExtraController.js
  equipoController.js

routes/asistencia.js                  ← Capa 1

validators/asistenciaSchemas.js       // DTOs por endpoint (§3.6)
middleware/validar.js                 // validador genérico, ~60 líneas, sin dependencias
middleware/asyncHandler.js
middleware/errorHandler.js
errors/AppError.js                    // + NoAutorizado, NoEncontrado, ConflictoJornada, ReglaAsistencia

utils/fechaBogota.js                  // UTC ↔ Bogotá, fecha laboral, TIME+DATE → instante

scripts/vincularUsuariosEmpleados.js  // backfill de users.users_company_id
scripts/cerrarJornadasDelDia.js       // invoca cierreService, no reimplementa nada
scripts/recalcularJornadas.js         // reconstruye totales desde eventos (§5.1)

tests/asistencia/
  calcularJornada.test.js             // node --test
  reglasJornada.test.js
```

**Modificados**
```
index.js                       // app.use('/api/asistencia', ...) + app.use(errorHandler) al final
middleware/auth.js             // isDirectorOperaciones, isEmpleado, canRegistrarAsistencia
models/User.js                 // incluir users_company_id en los SELECT
controllers/authController.js  // users_company_id en el payload del JWT (evita un JOIN por request)
package.json                   // scripts "cerrar-jornadas", "recalcular-jornadas", "test"
```

`middleware/auth.js` — añadir junto a los middlewares existentes, respetando el patrón
`verifyRole` que ya existe:

```js
const isDirectorOperaciones  = verifyRole(['director_operaciones', 'admin']);
const isEmpleado             = verifyRole(['empleado', 'admin']);
const canRegistrarAsistencia = verifyRole(['empleado', 'director_operaciones', 'admin']);
```

La autorización jerárquica **no** es un middleware: depende del `empleadoId` del path o del
body y necesita consultar la base de datos, así que vive en el servicio, donde toda la capa
la comparte:

```js
// services/asistencia/equipoService.js
async function assertEmpleadoACargo(directorUsersCompanyId, empleadoId, conn) {
    const aCargo = await equipoRepo.esSubordinado(directorUsersCompanyId, empleadoId, conn);
    if (!aCargo) throw new NoAutorizadoError('El empleado no está a su cargo');
}
```

Todos los casos de uso del director la invocan como primera línea. Al estar en una sola
función, agregar un endpoint nuevo sin protección es un error visible en revisión de código.

### Frontend

**Nuevos**
```
src/components/asistencia/EmpleadoLayout.jsx          // nav del rol empleado
src/components/asistencia/DirectorOperacionesLayout.jsx
src/components/asistencia/MiJornada.jsx               // pantalla principal del empleado
src/components/asistencia/ContadorJornada.jsx         // reloj grande + estado
src/components/asistencia/BotonesPausa.jsx            // Baño / Almuerzo / Salida
src/components/asistencia/MiHorario.jsx               // calendario semanal
src/components/asistencia/MiTrazabilidad.jsx          // timeline del día
src/components/asistencia/MisEstadisticas.jsx
src/components/asistencia/EquipoAsistencia.jsx        // tablero en vivo del director
src/components/asistencia/GestionHorarios.jsx         // asignación individual y masiva
src/components/asistencia/HorasExtra.jsx              // bandeja aprobar/asignar
src/components/asistencia/TrazabilidadEmpleado.jsx    // vista del director
src/hooks/useJornada.js                               // estado + tick local + resync
```

**Modificados**
```
src/App.jsx                    // rutas nuevas, LayoutWrapper, RedirectByRole, DashboardRoute
src/context/AuthContext.jsx    // isDirectorOperaciones, isEmpleado
src/services/api.js            // asistenciaService
```

`src/services/api.js`:

```js
export const asistenciaService = {
  getMiJornadaHoy: () => api.get('/asistencia/mi-jornada/hoy'),
  marcarEntrada:   () => api.post('/asistencia/mi-jornada/entrada'),
  iniciarPausa:    (tipo) => api.post('/asistencia/mi-jornada/pausa', { tipo }),
  finPausa:        () => api.post('/asistencia/mi-jornada/pausa/fin'),
  marcarSalida:    () => api.post('/asistencia/mi-jornada/salida'),
  getMiHorario:    (params) => api.get('/asistencia/mi-horario', { params }),
  getTrazabilidad: (fecha) => api.get(`/asistencia/mi-jornada/${fecha}/trazabilidad`),
  // ... director
};
```

**`useJornada.js` — comportamiento del contador**

1. Al montar: `marcarEntrada()` (idempotente) y luego `getMiJornadaHoy()`.
2. Guarda `offset = Date.now() − servidor_ahora` para no confiar en el reloj local.
3. Tick de 1 s que **interpola** el contador; no llama a la API.
4. Resync con el servidor cada 60 s y después de cada marcaje.
5. Al recuperar el foco de la pestaña (`visibilitychange`), resync inmediato.

---

## 12. Fases de trabajo

| Fase | Contenido | Entregable verificable | Estado |
|---|---|---|---|
| **0. Andamiaje de capas** | `errors/`, `middleware/asyncHandler.js`, `middleware/errorHandler.js`, `middleware/validar.js` y el esqueleto de carpetas de §3 | Un endpoint trivial devuelve 422 con error tipado y 400 con error de validación | ✅ Hecho |
| **1. Base de datos y vínculo** | Migraciones 043, 044 y 045, script de backfill, `users_company_id` en el JWT | Roles creados, un usuario de prueba vinculado a su ficha de RRHH | ✅ Hecho |
| **2. Dominio** | `utils/fechaBogota.js` y `domain/asistencia/` (cálculo, reglas, máquina de estados) + pruebas de los casos borde (pausa sin cerrar, salida anticipada, extra sin aprobar) | `npm test` en verde, sin servidor ni base de datos | ✅ Hecho (26 tests; turno nocturno fuera de alcance, ver §13.1) |
| **3. API del empleado** | Repositorios de jornada/evento/horario, `marcajeService`, `consultaService`, controllers y rutas de marcaje y trazabilidad | Ciclo completo entrada → baño → almuerzo → salida probado | ✅ Hecho (probado con curl/fetch contra el servidor real, no Postman) |
| **4. API del director** | `horarioService` (plantillas + asignación masiva), `horaExtraService`, `equipoService` con `assertEmpleadoACargo` | El director crea horarios y aprueba extras; recibe 403 al consultar un empleado ajeno | ✅ Hecho |
| **5. Frontend** | Layouts y rutas de los dos roles, `useJornada`, pantalla de jornada con contador y botones, trazabilidad, estadísticas, tablero del director | Flujo end-to-end en el navegador | ✅ Hecho (probado en Chrome real, login empleado y director) |
| **6. Cierre y reportes** | Cierre perezoso + script nocturno, estadísticas agregadas | Reportes del periodo consistentes | ✅ Hecho (backend). Exportación Excel/PDF queda para cuando se aborde en el frontend — no es responsabilidad de este repo |

Ver §14 para el detalle línea por línea de cada fase (deviaciones del plan y bugs encontrados).

---

## 13. Puntos pendientes de definir

1. **Turnos nocturnos**: ¿existen turnos que cruzan medianoche (ej. 22:00–06:00)? El esquema
   los soporta (la jornada se ancla a la fecha de entrada), pero hay que confirmar si aplican
   antes de invertir en las pruebas de ese caso.
   **Resuelto (2026-09-15):** no existen por ahora. El dominio no tiene pruebas para ese caso;
   si se necesitan en el futuro, revisar primero `calcularJornada` (usa `fin = salida ??
   ahora` y compara contra `hora_salida` del mismo `fecha` — no contempla que `hora_salida`
   caiga al día siguiente de `hora_entrada`).
2. **Límites de pausa**: los valores por defecto propuestos son 15 min por visita al baño,
   30 min acumulados al día y almuerzo según horario. Falta confirmar con el negocio si se
   bloquea o solo se alerta. *(La propuesta actual: solo alerta.)*
3. **Geolocalización / IP**: ¿se restringe el marcaje a la red de la oficina? Hoy solo se
   guarda la IP como evidencia. Relevante para teletrabajo.
4. **Días festivos y vacaciones**: existe el módulo `Vacaciones` y `novedad_rrhh`. Hay que
   decidir si una jornada sin marcar se contrasta contra esas tablas antes de marcarla
   `ausente`. *(Recomendado para la fase 6, no bloquea el MVP.)*
5. **Recargos**: ¿las horas extra se clasifican en diurna/nocturna/dominical/festiva para
   nómina? Si sí, `hora_extra` necesita una columna `tipo_recargo` y su catálogo.
6. **Quién crea los usuarios `empleado`**: ¿RRHH desde el módulo de empleados genera la
   cuenta de login automáticamente, o el admin la crea a mano y la vincula?
   **Resuelto (2026-09-15):** el admin la crea a mano (`POST /users` o el script de seed) y
   `scripts/vincularUsuariosEmpleados.js` hace el backfill de `users_company_id` por nombre.
   No se tocó el flujo de creación de empleados de RRHH.
   **Actualizado (2026-09-16):** el admin ya no depende del backfill posterior — el panel
   `/users` deja elegir la ficha de RRHH al crear la cuenta y la vincula en el mismo paso.
   El script sigue vivo para backfill masivo. Ver §15.
7. **Retroactividad**: ¿el director puede editar jornadas de días ya cerrados? El esquema lo
   permite vía eventos con `origen='director'` y el límite ya está parametrizado en
   `asistencia_parametro.dias_edicion_retroactiva` (propuesta: 7 días); falta que el negocio
   confirme el valor y si RRHH necesita un permiso sin límite.
   **Nota de implementación (Fase 4):** `jornada_evento.ocurrido_en` es siempre `NOW(3)` del
   servidor (regla §7/no negociable), así que `POST /equipo/jornada/:id/evento` hoy solo sirve
   para corregir el mismo día / una jornada aún abierta — no puede backdatear un evento a la
   hora real en que ocurrió en un día ya cerrado. Se decidió dejarlo así por ahora; un campo de
   hora explícita para `origen='director'` queda pendiente para cuando se aborde este punto en
   la Fase 6.
8. **Refactorización de los módulos existentes**: el `errorHandler` y el `asyncHandler` que
   introduce este módulo son reutilizables por incidencias, activos y diseños. No se tocan
   ahora —está fuera del alcance— pero conviene decidir si a futuro los módulos viejos migran
   a este patrón o si el repositorio mantiene dos convenciones de forma permanente.

---

## 14. Notas de implementación (2026-09-15)

Registro de lo que efectivamente se construyó fase por fase, las desviaciones concretas
respecto a este documento y los bugs reales que aparecieron al probar contra el servidor real
(no solo con los tests del dominio). Léase junto con las tablas de §11 y §12.

### Fase 0-1 (andamiaje + BD)

- `routes/asistencia.js` arrancó como un router vacío con solo `verifyToken`, y las rutas
  reales se fueron agregando en las Fases 3/4 — no hubo un endpoint "trivial" permanente en el
  repo; la verificación de 400/422 se hizo con un servidor Express desechable en el
  scratchpad, no con una ruta de producción.
- `models/User.js#getById` sigue sin incluir `users_company_id` en su `SELECT` explícito (sí
  lo trae `getByUsername`, que usa `SELECT *`, usado en login). No se tocó porque no lo
  necesita el flujo de login/asistencia; si algún día se muestra el perfil del usuario logueado
  por `id` con ese método, hay que agregarlo ahí también.
- Migraciones 043/044/045 aplicadas y verificadas contra el local. Backfill corrido: los 24
  usuarios legacy (técnicos, coordinadores, admins de prueba) no tienen ficha de RRHH y
  quedaron sin vincular, como se esperaba.

### Fase 2 (dominio)

- **No existe `assertPuedeMarcarEntrada`.** `POST /mi-jornada/entrada` es idempotente (§7): un
  segundo llamado el mismo día debe devolver la jornada existente, no lanzar error. Esa
  comprobación vive en `marcajeService` contra el repositorio, no como regla de dominio.
- **Código HTTP de `ReglaAsistenciaError` (422)** para pausas y salida anticipada, aunque la
  tabla de §7 mencionaba 409/403 en prosa para esos mismos casos — se siguió el ejemplo de
  código de §3.4, que los contradecía.
- **`inicio_extra`/`fin_extra` no se usan.** Existen en el `ENUM` de `jornada_evento.tipo` pero
  el algoritmo de §6 nunca los referencia para calcular `minutosExtra` (solo compara `fin`
  contra `hora_salida` y la aprobación de `hora_extra`). Quedan sin implementar.
- **Bug real (corregido):** un evento posterior a `fin` (p. ej. una corrección manual
  registrada después de que la jornada ya se cerró con `salida`) generaba `minutosPausaBano`
  negativo. `calcularJornada` ahora ignora eventos fuera de la ventana `[entrada, fin]` y
  levanta la alerta `sin_marcar_salida` cuando la `salida` es `origen='sistema'` (esta alerta,
  prevista en §7, tampoco estaba implementada).

### Fase 3-4 (API empleado + director)

- `finalizarPausa` no recibe `tipo` del body (la ruta `/mi-jornada/pausa/fin` no lo lleva);
  el servicio infiere el tipo desde `pausaActiva.tipo` calculado por el dominio.
- `equipoRepository.directorUserIdDe`/`esSubordinado` filtran por
  `estado_contrato.nombre IN ('activo', 'periodo_prueba')` para decidir "contrato activo" —
  no estaba explícito en el plan, se definió a partir del catálogo real (`migrations/035`).
- `notificacionService.notificarDirector` no recibe `io` — el helper global
  `sendMessageToUser` de `index.js` ya tiene `io` en su clausura, así que se simplificó la
  firma respecto al ejemplo de §3.4.
- `services/asistencia/jornadaCalculo.js` (no está en la lista de archivos de §11) centraliza
  `calcularEstadoConDatos`/`construirTotales`, compartido por `marcajeService`,
  `equipoService` y `cierreService`, para que el cálculo en vivo, el ajuste manual del
  director y el cierre automático nunca diverjan.
- `GET /mis-estadisticas` y `GET /equipo/estadisticas` quedaron con una versión básica (días
  trabajados, ausencias, puntualidad, acumulados) leyendo los totales cacheados de `jornada`;
  las métricas más ricas de §9 (rankings, tendencias) no se implementaron.
- `horarioAsignadoRepository.insertar` hace upsert por `(users_company_id, fecha)`
  (`ON DUPLICATE KEY UPDATE`) para que la asignación masiva pueda reasignar un día ya asignado
  sin un paso previo de verificación.

### Fase 6 (cierre y reportes)

- El cierre perezoso (`cierreService.normalizarSiEsPasada`) solo actúa sobre fechas
  **estrictamente anteriores a hoy** — nunca sobre la jornada de hoy, aunque ya haya pasado la
  hora de salida programada. Cerrar "hoy" es trabajo exclusivo del cierre nocturno
  (`scripts/cerrarJornadasDelDia.js`), que sí fuerza el cierre de la fecha del día en curso al
  ejecutarse (pensado para correr a las 23:30 Bogotá).
- `jornadaEventoRepository.insertar` acepta un `ocurridoEn` opcional, usado únicamente por el
  cierre automático para escribir la hora de salida *programada* en vez de "ahora". Ningún
  endpoint HTTP lo expone.
- Verificado en vivo: una jornada de un día anterior que quedó `en_curso` (entrada marcada,
  sin salida) se cerró sola al consultarla, con la hora de salida programada del horario
  asignado, `cerrada_automaticamente=1` y la alerta `sin_marcar_salida`.

### Fase 5 (frontend)

- `src/components/asistencia/TrazabilidadView.jsx` (no está en la lista de §11) es la vista
  de línea de tiempo compartida entre `MiTrazabilidad` (empleado) y `TrazabilidadEmpleado`
  (director) — evita duplicar ~60 líneas de JSX.
- Rutas del director bajo `/operaciones/*` (no `/asistencia/*`, reservado para el empleado);
  `HorasExtra.jsx` es una sola pantalla que muestra "Mis solicitudes" siempre y, si
  `isDirectorOperaciones`, también la bandeja de aprobación del equipo.
- **Bug real (corregido):** `new Date(fechaPura).toLocaleDateString()` sobre un campo `DATE`
  (sin hora) mostraba el día anterior — MySQL serializa `DATE` como medianoche UTC, y el
  navegador la reconvierte a su zona horaria local (Bogotá, UTC-5) antes de formatear. Se
  centralizó el formateo en `src/utils/fecha.js#formatearFecha` con `timeZone: 'UTC'`, aplicado
  en `HorasExtra.jsx` y `MiHorario.jsx` (los únicos dos lugares con el patrón).
- El primer borrador de "aprobar hora extra" usaba `window.prompt` para pedir los minutos;
  se reemplazó por un input inline antes de dar la fase por cerrada.
- Probado con clicks reales en Chrome contra el backend real: login de `empleado1` y
  `director.operaciones`, las 5 pantallas de empleado, las 4 del director, asignación masiva
  de horario y el ciclo completo solicitar → bandeja → aprobar → el empleado ve el cambio.

---

## 15. Sesión 2026-09-16 — `director_operaciones`/`empleado` faltaban en la creación de usuarios del admin

**Síntoma reportado por el usuario:** al crear un usuario con rol `empleado` desde el panel de
administración (`/users`), la cuenta se creaba pero al entrar al módulo de asistencia mostraba
`"Tu usuario no está vinculado a una ficha de RRHH"` (mensaje de
`services/asistencia/consultaService.js` y equivalentes, cuando `req.user.users_company_id`
llega `null` en el JWT).

**Causa raíz — un gap real en la regla de "tres lugares" de `CLAUDE.md`:** el ENUM de
`users.role` (migración 043) y los middlewares de `middleware/auth.js` sí incluían
`director_operaciones`/`empleado` desde la implementación del 2026-09-15, pero **nadie los
agregó a `validRoles` en `controllers/userController.js`** (`createUser`/`updateUser`) ni al
array `roles` de `UserManagement.jsx` — el mismo gap ya documentado para `recursosHumanos` en
`claude/modulo recursoshumanos.md` §1.2 antes de corregirse ahí, repetido esta vez porque la
regla de "tres lugares" de `CLAUDE.md` no cubría esa lista blanca del backend ni el selector
del admin. Se corrigió la regla a "cinco lugares" (ver `CLAUDE.md` § Roles).

**Fix 1 — habilitar el rol en la creación de usuarios:**
- `controllers/userController.js`: `director_operaciones`/`empleado` agregados a `validRoles`
  en `createUser` y `updateUser`. Tratamiento de `sede`/`departamento` igual que
  `technician`/`administrativo`: conservan `sede`, sin `departamento` (coincide con cómo
  `scripts/seedEmpleadosAsistencia.js` ya creaba esos logins).
- `UserManagement.jsx`: agregados al array `roles`, al filtro de la lista y con un mensaje
  informativo propio.

**Fix 2 (pedido explícito del usuario) — vincular la ficha de RRHH en el mismo paso de
creación**, en vez de depender de `scripts/vincularUsuariosEmpleados.js` después:
- `models/User.js`: `create()`/`update()` ahora leen/escriben `users_company_id`; `getAll()`/
  `getById()` lo incluyen en el `SELECT` (cierra parcialmente la nota de la Fase 0-1 de §14
  sobre que `getById` no lo traía). Nuevo `getByUsersCompanyId(id, excludeUserId)` para
  detectar si una ficha ya está tomada por otra cuenta.
- `models/UserCompany.js`: `getAll({ soloSinUsuario })` — con el flag activo, agrega
  `LEFT JOIN users usr ON usr.users_company_id = uc.id WHERE usr.id IS NULL` para traer solo
  fichas sin cuenta de login vinculada.
- `controllers/userCompanyController.js`: `GET /users-company?sin_usuario=true` expone ese
  filtro (mismo router/middleware de siempre; `verificarLecturaEmpleados` ya incluía `admin`).
- `controllers/userController.js`: si el rol es `director_operaciones`/`empleado`, exige
  `users_company_id` en el body, valida que la ficha exista (`UserCompany.getById`) y que no
  esté vinculada a otra cuenta (`User.getByUsersCompanyId`), con mensajes 400 específicos.
  Cambiar el rol de un usuario a uno no vinculado a RRHH limpia `users_company_id` en el
  `UPDATE`. Fallback en el `catch` por si la constraint `uq_users_users_company` (migración
  043) salta por una condición de carrera: distingue ese mensaje del de username duplicado
  mirando si `err.message` contiene el nombre de la constraint.
- `UserManagement.jsx`: al elegir `director_operaciones`/`empleado` en el modal de crear/editar,
  aparece un selector **"Empleado (ficha de RRHH)"** poblado con `sin_usuario=true`; al elegir
  uno, autocompleta `full_name` con `nombre_completo`. Al editar un usuario que ya tenía ficha
  vinculada, esa ficha se agrega aparte a la lista (el filtro `sin_usuario` la excluye por
  estar vinculada a sí misma) vía `userCompanyService.getById`.
- `services/api.js`: `userCompanyService.getAll` ahora acepta `params` (antes no aceptaba
  ninguno).

**No se tocó:** `scripts/vincularUsuariosEmpleados.js` sigue existiendo y sirve para el
backfill masivo (usuarios legacy, migraciones de datos); no quedó redundante, solo dejó de ser
el único camino para el caso de "un usuario nuevo a la vez" desde el panel.

**Verificado:** `node -c` en los 4 archivos backend tocados; `eslint`/`vite build --mode
development` en frontend (solo warnings preexistentes, ninguno nuevo); `dist/` restaurado con
`git checkout -- dist/ && git clean -fd dist/` tras el build. **No probado end-to-end en
Chrome** contra el backend real (crear un `empleado` de prueba y confirmar que el error
desaparece) — pendiente si se quiere cerrar del todo.

---

## 16. Sesión 2026-09-23 — corrección: la jerarquía es `jefe_area_id`, no `jefe_inmediato_id`

**Contexto:** al probar el módulo con los 389 empleados reales importados desde Excel (ver
`claude/modulo recursoshumanos.md`), el usuario aclaró que en el negocio real es el **jefe de
área** quien crea los horarios y los asigna a los empleados a su cargo — no el jefe inmediato.
La decisión original de §2 (`jefe_inmediato_id`) era una suposición de diseño de la Fase 1 que
nunca se validó contra cómo opera RRHH realmente.

**Caso real que lo evidenció:** Kevin Yobany Buitrago Ladino aparece en los datos importados
como `jefe_area_id` de 106 empleados, pero como `jefe_inmediato_id` de solo 12 — con la regla
vieja, su cuenta `director_operaciones` de prueba solo hubiera visto a esos 12.

**Cambio aplicado — un solo archivo, `repositories/asistencia/equipoRepository.js`:** las tres
funciones (`directorUserIdDe`, `esSubordinado`, `listaEmpleadosACargo`) cambiaron su filtro de
`c.jefe_inmediato_id` a `c.jefe_area_id`. Es el único archivo del módulo que toca esta columna
(confirmado con `grep -rl` sobre `repositories/asistencia/`, `services/asistencia/` y
`tests/asistencia/` — cero resultados adicionales), así que el cambio no se propaga a ningún
otro sitio. Los nombres de las funciones y sus firmas no cambiaron, solo la columna que leen.

**No se tocó:** `jefe_inmediato_id` sigue existiendo como columna y sigue siendo editable desde
el formulario de RRHH (`AgentForm.jsx`) — el módulo de asistencia simplemente ya no lo lee. Si
en el futuro se necesita distinguir "jefe inmediato" de "jefe de área" para otro propósito
(ej. aprobaciones de nómina), ambos campos siguen disponibles en `contrato`.

**Verificado:** contra la BD local real — `listaEmpleadosACargo(25)` (Kevin) devuelve 106
empleados (antes 12), `esSubordinado(25, <un empleado de la lista>)` devuelve `true`, y
`directorUserIdDe(<uno de sus empleados>)` resuelve correctamente al `users.id` de la cuenta
`kevin.buitrago` (rol `director_operaciones`, creada para esta prueba). `node -c` sin errores.

---

## 17. Sesión 2026-09-24/25 — Rediseño de UI (Opción C), endpoint `mis-jornadas` y dos bugs de backend

**Contexto:** el usuario trajo un paquete de diseño externo prescriptivo
(`Descargas/asiste-ui-asistencia/`: instrucciones, `tokens.css`, `components.css`, capturas de
referencia) y pidió migrar **todo** el módulo de Asistencia al mismo look "Opción C"
(navy/Asiste ING) que ya tenía Recursos Humanos — la pasada anterior (documentada en memoria de
sesión, no en este archivo) había dejado Asistencia deliberadamente en el estilo "Claude"
(crema/terracota) de una migración previa. Este cambio es **solo del repo frontend**
(`FrontGestor\gestor-tecnico-frontend`); no toca endpoints, reglas de marcación, cálculos de
tiempo ni permisos — excepto el endpoint nuevo y los dos fixes que se describen abajo, que
salieron de probar el rediseño contra el servidor real, no del rediseño en sí.

### 17.1 Rediseño frontend (7 fases)

Reemplazó `EmpleadoLayout.jsx`/`DirectorOperacionesLayout.jsx` (sidebar crema) por un único
`AsistenciaLayout.jsx` con TopNav navy (pestañas de equipo solo para `director_operaciones`,
contador de alertas del equipo y de horas extra pendientes), y reescribió las 9 pantallas del
módulo (`MiJornada`, `ContadorJornada` + `TarjetaPausa` + `BotonesPausa` nuevos,
`TrazabilidadView`, `MisEstadisticas`, `EquipoAsistencia`, `GestionHorarios`, `HorasExtra`,
`MiHorario`) sobre las clases `.ai-*` de `tokens.css`/`components.css` (fusionados en
`src/styles/asiste-ui/`, mismo archivo que ya usaba RRHH — se le agregó el token `--lunch` y el
bloque "Módulo Asistencia" que traía el paquete nuevo).

**Efecto colateral bueno, no buscado:** Asistencia ya no usa ninguna clase Tailwind
`font-asistencia-*`/`bg-paper`/`text-clay`/etc. de la pasada "estilo Claude" — quedó resuelta,
solo para este módulo, la fuga de fuente documentada en memoria de sesión (RRHH también dejó de
tenerla desde su propia migración a Opción C). El `theme.extend.fontFamily` global en
`tailwind.config.js` sigue existiendo y sigue afectando a otros módulos no relacionados con
asistencia (`CopyableId`, `DirectivoDashboard`, etc.) — eso no se tocó.

**Decisiones tomadas por falta de dato en el backend** (no se inventó nada; se documentaron como
huecos en vez de rellenarlos):
- **"Equipo hoy"**: la tabla no muestra Campaña/Turno/Entrada porque `equipoService.equipo()`
  no las expone (solo `nombre, cedula, cargo, estado, minutos_trabajados, pausa_activa,
  alertas`). Traerlas requeriría cruzar con RRHH, para lo que `director_operaciones` no tiene
  permiso (`/users-company/:id` es de RRHH/admin), o extender `equipoService.equipo()`.
- **Colores de plantilla de horario**: no hay columna `color` en `horario_plantilla` (nunca
  existió, ver §5) — el frontend asigna los 5 tokens `--cat-*` **por orden de aparición**, tal
  como pedía el propio paquete de diseño. No es un dato que falte, es una convención de
  presentación.
- **Solicitar hora extra con hora inicio/fin**: `solicitarHoraExtraSchema` solo acepta
  `{ fecha, minutos_estimados, motivo }` (§8.1, sin cambios). El modal pide hora inicio/fin y
  calcula la duración en el cliente, pero al backend solo le llega `minutos_estimados`.

### 17.2 Endpoint nuevo — `GET /asistencia/mis-jornadas?desde=&hasta=`

El "Calendario del mes" y "Horas por día" de Mis Estadísticas necesitaban totales **por día**
de un rango para el propio usuario, y no existía (el equivalente del director,
`GET /equipo/:empleadoId/jornadas`, sí). Se agregó el mismo patrón, sin capa nueva:

- `routes/asistencia.js`: reutiliza `rangoQuerySchema` (ya existía, para `/mi-horario` y
  `/mis-estadisticas`).
- `controllers/asistencia/consultaController.js#misJornadas`.
- `services/asistencia/consultaService.js#misJornadas`: `requireUsersCompanyId` +
  `cierreService.normalizarRangoSiEsPasado` + `jornadaRepo.findRango` — las mismas tres piezas
  que ya usaba `equipoService.jornadasDe`. Cero SQL nuevo.

Devuelve las filas crudas de `jornada` (`estado`, `minutos_tarde`, `minutos_trabajados`, etc.),
igual que el endpoint del director. El frontend las usa para pintar el calendario
(Puntual/Tarde/Ausente por día, clic → trazabilidad de ese día) y las barras de horas por día.

### 17.3 Dos bugs de backend encontrados al probar el rediseño

**Bug 1 — Puntualidad mostraba >100% (p. ej. 125%).**
`consultaService.misEstadisticas` calculaba `diasPuntuales` con
`j.minutos_tarde === 0 && j.estado !== 'pendiente'`, sin excluir `'ausente'` — un día ausente
también tiene `minutos_tarde = 0` (nunca marcó), así que contaba como puntual sin contar como
trabajado en el denominador (`diasTrabajados` sí excluye `'ausente'`). Con solo un día ausente
en el rango, `diasPuntuales` podía superar a `diasTrabajados`. Fix de una línea: agregar
`&& j.estado !== 'ausente'` al filtro de `diasPuntuales`.

**Bug 2 — El servidor se caía con `ER_DUP_ENTRY` al pedir rangos de fechas solapados en
paralelo.**
`cierreService.normalizarJornada` hace "buscar jornada del día → si no existe, crearla" sin
transacción ni bloqueo. La pantalla de Mis Estadísticas dispara `mis-estadisticas` y
`mis-jornadas` casi al mismo tiempo, ambos con rangos que se solapan; si el rango incluye un día
pasado sin jornada (candidato a `'ausente'`), las dos peticiones pueden intentar `INSERT` la
misma fila de `jornada` a la vez. La segunda choca con la constraint única
`uq_jornada_empleado_fecha` y el error no queda atrapado por nada — tumba el proceso completo
(no es un 500 normal, es un crash de Node). Fix: en `normalizarJornada`, si el `INSERT` falla
con `err.code === 'ER_DUP_ENTRY'`, releer la fila que la petición concurrente ya insertó y
devolverla en vez de propagar el error. No se tocó el resto de la lógica de cierre ni se agregó
una transacción — el fix es mínimo y quirúrgico, pensado para la carrera específica que se
observó, no una reescritura del mecanismo de cierre perezoso.

**Verificado:** `npm test` sigue en 26/26 (no se tocó `domain/`). Probado en vivo con
`empleado1` y `director.operaciones`: calendario y barras con datos reales, clic en una celda
navega a `/asistencia/trazabilidad?fecha=YYYY-MM-DD` (soporte nuevo también en
`MiTrazabilidad.jsx` del frontend), puntualidad correcta después del fix, sin crashes tras
repetir la carga de la página varias veces seguidas.

**No se tocó:** el backend corría con `node index.js` suelto (sin autorecarga); se reinició con
`npm run dev` (nodemon) para poder iterar, y quedó así corriendo — session-only, no es un cambio
de archivo.

---

## 18. Sesión 2026-10-11 — Integración con AsisLock (login biométrico → jornada)

**Pedido:** que el login/logout en AsisLock (app de escritorio PyQt5 de acceso a las
aplicaciones del call center, repo `Desktop\AsislockBack\asislock`, base MySQL `asislock`)
alimente el tiempo laborado. AsisLock tiene la tabla `login_biometrico` (`id, usuario, fecha,
hora_login, hora_logout, estado_conexion, ip_local, ip_publica, aplicativo,
conectado_biometrico`). Ojo: el repo de AsisLock que se revisó **no** escribe esa tabla (usa
`login`/`registro_login`); la llena otro componente.

**Decisiones del usuario:**
- `usuario` = **cédula** → `users_company.numero_identificacion` (se ignoran puntos/espacios/guiones).
- Logout antes de la ventana de salida = **desconexión no laborada**; el siguiente login la cierra.
  Logout dentro de la ventana de salida (`minutos_habilitar_salida`, 10 min) o después = **salida**.
- Vale la **hora que reporta AsisLock** (hora de Bogotá), no la de llegada. Excepción documentada
  a la regla "el servidor pone la hora" (§2.1): solo para `origen='asislock'`.
- Baño y almuerzo **siguen en Gestor**; mientras está desconectado no puede iniciarlas (422).

**Contrato:** `POST /api/integraciones/asislock/v1/registros` con `{ registros: [filas de
login_biometrico] }` (máx. 500) y `GET /salud`; cabecera `x-api-key`. Documento para el equipo de
AsisLock, con script de envío de ejemplo: [`docs/asislock/API_AsisLock.md`](docs/asislock/API_AsisLock.md).
Respuesta 200 con un resultado por registro y por evento (`registrado | duplicado | ignorado |
rechazado` + `accion`/`motivo`). Idempotente por `(asislock_id, evento)`; un `rechazado` sí se
reprocesa al reenviarlo (p. ej. tras crear la ficha que faltaba).

**Migración `062_asistencia_asislock.sql`** (aplicada en local; en producción ya está `ASISLOCK_API_KEY` en el `.env`, **falta confirmar que la 062 se corrió**):
`jornada_evento.tipo` + `inicio_desconexion`/`fin_desconexion`, `jornada_evento.origen` + `asislock`
(ENUMs reescritos completos), `jornada.minutos_desconexion`, tabla `asislock_registro`
(bitácora/idempotencia) y parámetros `asislock_tolerancia_futuro_min` (5) y
`asislock_max_horas_atraso` (72). No es idempotente: correr una sola vez.

**Archivos (mismas 4 capas):**
- `domain/asistencia/asislock.js` — puro: normaliza fecha/hora/cédula, `instantesDelRegistro`
  (logout < login ⇒ día siguiente), `motivoRechazoHora`, `decidirLogin`/`decidirLogout`,
  `desconexionAbierta`. `calcularJornada` ahora descuenta `minutosDesconexion` y expone
  `desconexionActiva` (estado `en_pausa`); `assertPuedeIniciarPausa` bloquea si está desconectado.
- `repositories/asistencia/asislockRegistroRepository.js`, `empleadoRepository.js` (cédula → id).
- `services/asistencia/asislockService.js` — un login/logout = una transacción (`FOR UPDATE` sobre
  el registro y la jornada), eventos aplicados en orden cronológico, reintento ante
  `ER_DUP_ENTRY`/`ER_LOCK_DEADLOCK`. Si hay pausa de baño/almuerzo abierta al logout, la cierra
  antes de la desconexión.
- `cierreService.normalizarJornada`: si la jornada termina con una desconexión abierta, la salida
  se registra **a la hora de ese logout** (`origen='asislock'`, sin alerta `sin_marcar_salida`), no
  en la hora programada.
- `controllers/asistencia/asislockController.js`, `routes/integracionAsislock.js` (montada en
  `index.js` antes de `express.json()`, con su propio límite de 1 MB),
  `middleware/autenticarAsislock.js`, `config/integracionAsislock.js`,
  `validators/asislockSchemas.js`.
- `.env`: `ASISLOCK_API_KEY` (obligatoria; sin ella 503), `ASISLOCK_API_KEY_ANTERIOR` (rotación),
  `ASISLOCK_IPS_PERMITIDAS` (opcional, lista blanca).
- Frontend: etiquetas de los eventos nuevos y origen "AsisLock" en la trazabilidad, hueco en la
  barra durante la desconexión, aviso en Mi Jornada (se ocultan baño/almuerzo) y badge
  "Desconectado de AsisLock" en Equipo.

**Seguridad:** la clave **no** debe ir en el `.exe` de AsisLock (extraíble en cada PC); el envío lo
hace un proceso en servidor. El tráfico va por HTTP a la IP pública de Gestor (mismo caveat que
Hydra). Se vio además que el repo de AsisLock tiene credenciales de MySQL en el código y arma SQL
con `.format()` — fuera de este alcance, avisado al usuario.

**Verificado:** `npm test` 130/130 (24 nuevos en `tests/asistencia/asislock.test.js`). En vivo
contra el servidor local: 401 sin clave, 400 por forma, entrada → desconexión → reconexión →
salida (218 min = 233 brutos − 15 desconectado, 5 min de salida anticipada), duplicados,
`empleado_no_encontrado`, `hora_futura`, cierre del día con desconexión abierta (salida a la hora
del logout), y en Chrome la trazabilidad y el aviso de Mi Jornada. El script de ejemplo del
documento se ejecutó contra la API local.

---

## 19. Sesión 2026-10-11 — Cuenta de empleado automática para toda ficha de RRHH

**Pedido:** que todo empleado, sin importar su cargo, pueda ver su asistencia sin que el admin
cree las cuentas una por una.

**Decisiones del usuario:**
- Toda ficha de RRHH tiene un usuario de **empleado**: usuario = cédula, contraseña inicial =
  cédula, con **cambio obligatorio en el primer ingreso**.
- Quien ya tiene cuenta con otro rol (coordinador, jefe de operaciones, técnico…) **conserva la
  suya** y además recibe la de empleado (esas cuentas no estaban vinculadas a ninguna ficha, así
  que no chocan con `uq_users_users_company`).
- **RRHH** no recibe cuenta aparte: su cuenta ya está vinculada a su ficha porque
  `userCompanyController.create()` usa ese `users_company_id` como *analista encargado* del alta
  (no se puede desvincular). En cambio, su cuenta de RRHH ganó acceso a "Mi asistencia".
- `director_operaciones` y `empleado` que ya tenían cuenta vinculada no se tocan.
- Si RRHH retira al empleado (contrato más reciente `retirado` o `inactivo`, o sin contrato), la
  cuenta **deja de entrar** (403 en el login); si lo reintegran, vuelve a entrar sola.

**Migración `063_cuentas_empleado_automaticas.sql`** (se puede repetir): `users.debe_cambiar_password`.

**Backend:**
- `User.crearCuentaEmpleadoEnConexion(conn, …)`: crea la cuenta dentro de la transacción de quien
  llama; si la ficha ya tiene cuenta o la cédula ya es un usuario, no falla (devuelve el motivo).
- `UserCompany.crearEnConexion` la llama al final → la reciben solos los empleados nuevos del alta
  manual, del import masivo y del registro desde Hydra.
- `scripts/crearCuentasEmpleados.js` — backfill de las fichas existentes; **simula por defecto**,
  crea con `--aplicar`, idempotente, reporta cédulas que ya son usuario de otra cuenta.
- Login: bloquea cuentas vinculadas a una ficha retirada; el JWT y la respuesta llevan
  `debe_cambiar_password`. `verifyToken` responde 403 `CAMBIO_PASSWORD_REQUERIDO` a todo salvo
  `/api/auth/me` y `/api/auth/change-password` mientras la marca esté activa. `change-password`
  rechaza una nueva igual al usuario o a la actual, quita la marca y devuelve una sesión nueva.
- `canRegistrarAsistencia` incluye `recursosHumanos`.
- `scripts/seedEmpleadosAsistencia.js`: reemplaza la cuenta automática de sus fichas de prueba
  por el login fijo del seed, ya vinculado.

**Frontend:** pantalla `CambiarPasswordObligatorio` en `/cambiar-password` (todo `ProtectedRoute`
redirige ahí mientras haga falta; el interceptor de `api.js` también ante el 403); RRHH tiene
"Mi asistencia" en su menú, que abre las pantallas de asistencia con el layout de asistencia y un
enlace de vuelta a Recursos Humanos.

**Verificado en local:** migración aplicada dos veces sin error; backfill: 388 cuentas creadas,
10 fichas que ya tenían cuenta intactas (3 director, 5 empleado, 2 RRHH), re-ejecución sin cambios.
Contra el servidor: login con cédula → 403 en cualquier endpoint menos `me`/cambio → cambio con la
cédula rechazado → cambio válido devuelve token y desbloquea → la cédula ya no sirve → ficha
retirada = 403 / reintegrada = 200 → RRHH vinculado ve su asistencia y sigue con su módulo. Alta de
un empleado nuevo crea su cuenta (probado dentro de una transacción revertida). En Chrome: el
primer ingreso lleva a la pantalla de cambio y al guardar entra a Mi Jornada.

**Pendientes / a tener en cuenta:**
- Si RRHH corrige la cédula de una ficha, el usuario de la cuenta sigue siendo la cédula vieja.
- `MiJornada` sigue marcando la entrada al abrirse (comportamiento de la Fase 5). Con AsisLock como
  fuente, abrir Gestor para *consultar* crea una entrada a esa hora (si AsisLock ya marcó antes,
  manda la más temprana; pero en un día libre crearía una jornada). Decidir si se apaga el
  marcaje automático para quien marca por AsisLock.
- El login no tiene límite de intentos; con usuarios = cédula conviene agregarlo.

**Estado (2026-10-12):** probado en local, sin commitear ni desplegar. *(Commiteado y desplegado
el 2026-10-19, ver §22; falta confirmar que el script se corrió en producción.)* Orden para producción: 063 →
pull + `pm2 restart gestor-backend` → `node scripts/crearCuentasEmpleados.js` (revisar) → `--aplicar`
→ frontend `git pull && npm install && npm run build && chmod -R a+rX dist`.

---

## 20. Sesión 2026-10-19 — Prueba end-to-end y tres correcciones

**Prueba nueva:** `tests/e2e/asistencia.e2e.js` (`npm run test:e2e`). Hace peticiones HTTP reales
contra el backend y la BD local, con 86 verificaciones:
- permisos;
- plantillas y asignación de horarios;
- la jornada completa en Gestor, con pausas, salida, trazabilidad y estadísticas;
- horas extra;
- las vistas del director y el evento manual;
- la API de AsisLock (clave, `id` como texto o `null` → 400, entrada → desconexión → reconexión →
  salida = 209 min, duplicados, cédula inexistente, hora futura);
- la cuenta por cédula con cambio obligatorio de contraseña (063).

Si no recibe `E2E_BASE`, levanta su propio servidor en el puerto 5099 con una `ASISLOCK_API_KEY`
de prueba, sin tocar `.env`. Borra al empezar y al terminar lo que crea en el día para las fichas
7-11 del seed (`--conservar` lo deja para mirarlo en el frontend) y deja como estaba la cuenta por
cédula que usa. Hay que correrla entre las 04:00 y las 23:40 hora Bogotá. Va aparte de `npm test`,
que sigue sin servidor ni BD; por eso el archivo no termina en `.test.js`.

**Correcciones (la primera corrida dio 80/85):**
- **500 con fechas imposibles.** `middleware/validar.js` revisaba solo el formato del tipo `fecha`,
  así que `2026-13-45` llegaba a MySQL (`Incorrect DATE value`). Ahora también verifica que la fecha
  exista y responde 400. El middleware lo comparten las rutas de Hydra, que también se benefician.
- **Horas extra ya resueltas se podían volver a resolver.** Un director podía rechazar una aprobada,
  o reaprobarla con otros minutos. Ahora `horaExtraService.aprobar`/`rechazar` exigen `pendiente`
  (409 `CONFLICTO_JORNADA`), y `horaExtraRepository.resolver` lleva `AND estado = 'pendiente'` para
  cubrir dos decisiones simultáneas. El frontend (`HorasExtra.jsx`) ya ofrecía los botones solo para
  las pendientes.
- **`scripts/seedEmpleadosAsistencia.js` no corría** ("La campaña seleccionada no existe") porque
  tenía fija la campaña 1 de 035/036, que ya no existe tras cargar los catálogos reales. Ahora la
  resuelve al arrancar: usa la de las fichas de prueba o, si no hay, la primera. Además se quitó un
  aviso "Falta vincular users.users_company_id" que salía siempre, aunque el vínculo existiera.

**Diferencias con el plan, documentadas y no cambiadas:**
- Una segunda pausa y la salida antes de tiempo responden **422**, no 409/403 como decía §7 (ya
  corregido arriba).
- La salida anticipada se calcula y se guarda (`jornada.minutos_salida_anticipada`), pero no viaja
  en `/mi-jornada/hoy` ni genera la alerta que prometía §7.

**Pendiente — baño y almuerzo desde AsisLock:** el usuario confirmó que los botones de baño y
almuerzo también están en AsisLock. Hoy la API (§18) solo recibe login/logout de
`login_biometrico`, y las pausas que lleguen por esa vía no se registran. Falta saber de qué tabla y
con qué campos salen esos eventos en AsisLock: ni el repo local ni el remoto de AsisLock (último
commit de julio de 2026) tienen esos botones.

## 21. Sesión 2026-10-19 — Copia de `login_biometrico` en Gestor (migración 064)

El usuario pidió que Gestor guarde los datos que envía AsisLock en una tabla con la misma forma que
`login_biometrico` de AsisLock. Definición en AsisLock (dada por el usuario):
`id int AUTO_INCREMENT PK, usuario varchar(11), fecha varchar(20), hora_login time, hora_logout time,
estado_conexion varchar(20), ip_local varchar(50), ip_publica varchar(50), aplicativo varchar(80),
conectado_biometrico varchar(15)`.

- **Tabla nueva `login_biometrico`** (064): mismas columnas, una fila por `id` de AsisLock (no es
  autoincremental en Gestor), más `recibido_en`/`actualizado_en`. Diferencias deliberadas: `usuario`
  es `VARCHAR(20)` (lo que acepta la API) y las horas se guardan normalizadas a `HH:MM:SS`; una hora
  inválida queda `NULL` aquí y cruda en `asislock_registro`.
- **`asislock_registro` sigue igual** (una fila por login/logout, con resultado y motivo: es la llave de
  idempotencia). Solo `estado_conexion` pasa de `TINYINT` a `VARCHAR(20)`.
- `repositories/asistencia/loginBiometricoRepository.guardar` hace upsert. `hora_login`/`hora_logout`
  usan `COALESCE`: un reenvío atrasado sin logout no borra un logout ya recibido.
- `asislockService.recibirRegistros` guarda la copia de cada registro antes de procesar sus eventos,
  aunque luego se rechacen o ignoren. Un envío que no pasa la validación (400) no guarda nada.
- El validador acepta `estado_conexion` como texto de hasta 20 caracteres, número o `null` (antes
  solo entero: con el `varchar(20)` de AsisLock habría dado 400).
- `id` sigue exigiéndose como número JSON > 0. El 400 de `registros[0].id` que vio AsisLock se va
  con el `id int AUTO_INCREMENT` de su tabla, siempre que el envío no lo convierta en texto.
- E2E: 89/89 (3 checks nuevos sobre la copia); unitarios 130/130. 064 aplicada en local, **no en
  producción** (requiere la 062 antes).

**Mismo día — el cliente de AsisLock (proyecto `block`, fuera de este repo):** la tabla real en
AsisLock es `registro_login` (no `login_biometrico`): `id int AUTO_INCREMENT, usuario int, fecha
varchar(20), hora_login time, hora_logout time, estado_conexion tinyint`. El 400 de `id` venía de
`ConexionDB.envio_datos` (`connection/conexion.py`), que armaba el registro con la hora del equipo y
**sin `id`**; además el logout (`panelEstados.desconectar`) nunca se enviaba. Se corrigió en `block`:
`envio_datos` lee la última fila de `registro_login` del usuario y la manda con su `id`, y
`desconectar` la reenvía con `hora_logout` antes de apagar el equipo. Como el logout no conoce
`conectado_biometrico`, `loginBiometricoRepository` lo conserva con `COALESCE`. Probado contra
Gestor local: 200, la copia queda con login y logout.
**Origen de baño/almuerzo encontrado:** `panelEstados.cambiarEstado` guarda cada cambio de estado en
`asislock.conexion_asislock` (`estado_conexion` 1 Conectado, 2 Break, 3 Almuerzo, 4 Capacitación,
5 Baño, 0 Desconectar; `nombre_estado_conexion`, `fecha`, `hora_login`), una fila por clic, y hoy no
se envía a Gestor.

**Mismo día — `id` opcional (064 reescrita antes de desplegarse):** el usuario confirmó que otro
sistema enviará sin `id`. La identidad de cada evento pasa a una `llave`: `id:<id>` si vino el id;
si no, `cc:<cédula>|<fecha>|<hora del evento>` (`domain/asistencia/asislock.js`, `llaveEvento` y
`llaveSesion`). `asislock_registro` es única por `(llave, evento)` y `asislock_id` admite NULL.
`login_biometrico` pasa a tener PK propia (`idlogin_biometrico`), `llave` única y el id de AsisLock
en `asislock_id`. Un logout sin id ni `hora_login` cierra la sesión **sin id** abierta de esa cédula
ese día (la E2E encontró que, sin ese filtro, cerraba una sesión con id de la misma cédula). La
decisión de jornada (entrada/desconexión/salida) ya dependía solo del estado de la cédula, no del id.
Contrato actualizado (`docs/asislock/API_AsisLock.md` §3.3). Unitarios 132/132, E2E 97/97.

**Producción, 2026-10-19:** el usuario corrió `migraciones_produccion_062_064.sql` (062+063+064
consolidadas e idempotentes, generado en Descargas). Por el log: la 062 ya estaba aplicada (columna,
tabla y parámetros existían), la 063 y la 064 entraron ese día; `asislock_registro` tenía 10 filas, que
recibieron su `llave = 'id:<id>'`. Hasta desplegar el código nuevo, el backend viejo de producción no
llena `llave` (NOT NULL) y falla al recibir envíos de AsisLock. *(Ya desplegado el mismo día, ver
§22.)*

> Nota: los puntos de la lista del principio de §21 que dicen "una fila por `id`" y "`id` sigue
> exigiéndose" quedaron superados por el párrafo "`id` opcional". Lo vigente es la `llave`.

## 22. Sesión 2026-10-19/20 — Despliegue, prueba en producción con la ficha 1010 y pendientes

**Commits y despliegue (2026-10-19):**
- Backend `4cfc7e6` en `sebas-branch`: cuentas por cédula (063), copia de `login_biometrico` con id
  opcional (064), E2E de asistencia y las correcciones de §20.
- Frontend `9bb3f2f` en `sebas-branch`: `CambiarPasswordObligatorio.jsx`, `App.jsx`,
  `AuthContext.jsx`, `api.js`, `RecursosHumanosLayout.jsx`, `AsistenciaLayout.jsx` (pantalla de
  cambio obligatorio de contraseña de la 063).
- El usuario hizo el merge a `main` y desplegó ambos repos en producción. Las migraciones ya
  estaban (062-064, ver §21).

**Ficha de prueba en producción:** `Descargas\empleado_prueba_asislock_1010.sql` crea
"PRUEBA ASISLOCK", cédula `1010` (CC), con un contrato copiado del agente de Claro vigente más
reciente con `jefe_area_id` (mismo cliente, campaña, cargo, oleada, ciudad, empresa y los mismos
jefes). Usa nombres de catálogo, no IDs (los de producción no son los locales), corre en una
transacción y es idempotente. No crea cuenta de login. Trae comentado al final el `UPDATE` que
la retira (estado `retirado`, sin borrarla: su jornada y los registros de AsisLock la referencian).

**Resultado de la prueba (2026-10-19, horas Bogotá), en `asislock_registro`:**
- 14:42-14:54, cuatro `login rechazado empleado_no_encontrado`: aún no existía la ficha 1010.
- 14:55:30 `login registrado entrada`: abrió la jornada. **La integración funciona en producción.**
- 14:57:45 `login ignorado ya_conectado`: segundo login sin logout de por medio. Correcto.
- `asislock_id` vacío y ningún `logout`: la copia de AsisLock que se usó **no es la de `block`
  corregida** (§21), que manda el `id` y el logout al desconectar.
- Falta completar el flujo: un logout (debe dar `desconexion`) y otro login (`reconexion`). Se le
  pasó al usuario cómo enviarlos a mano con `Invoke-RestMethod` contra
  `/api/integraciones/asislock/v1/registros` mientras se porta el arreglo. Las horas deben ser
  pasadas (más de 5 min adelante = `hora_futura`) y posteriores al último evento
  (si no, `fuera_de_orden`).

**Pendientes (consolidado al 2026-10-20, mañana) — superada por §28:**

*Prueba y despliegue*
1. Terminar la prueba de la 1010 (logout → `desconexion`, login → `reconexion`) y luego retirar la
   ficha con el `UPDATE` comentado del script.
2. Portar los dos cambios de `block` a la copia de AsisLock que se usa de verdad:
   `ConexionDB.envio_datos` (lee la última fila de `registro_login` y manda su `id`) y la llamada en
   `panelEstados.desconectar` que envía el logout. Ojo: `desconectar` apaga el equipo
   (`shutdown /s /t 0`), probarlo en una máquina que se pueda apagar.
3. Confirmar en producción `node scripts/crearCuentasEmpleados.js` (revisar) y luego `--aplicar`
   (cuentas por cédula de las fichas existentes, §19). No hay constancia de que se haya corrido.

*Seguridad en `block` (cliente AsisLock)*
4. La API key de AsisLock y las credenciales de su BD están quemadas en el código de `block`:
   rotar la key y pasarlas a variables de entorno.
5. `block` arma SQL con `.format(...)`: parametrizarlo.

*Funcionalidad*
6. **Baño/almuerzo desde AsisLock.** Origen: `asislock.conexion_asislock` (una fila por clic;
   `estado_conexion` 1 Conectado, 2 Break, 3 Almuerzo, 4 Capacitación, 5 Baño, 0 Desconectar). Falta
   que el usuario decida qué hacer con Break y Capacitación (Gestor solo tiene pausas `bano` y
   `almuerzo`), y luego extender la API (o crear un endpoint de estados) y `block` para enviarlos.
7. Decidir si se apaga el marcaje automático de entrada al abrir "Mi jornada" para quien marca por
   AsisLock (§19; en la prueba en Chrome le marcó entrada al director sin horario).
8. Límite de intentos en el login (los usuarios ahora son cédulas).
9. Sincronizar el usuario de la cuenta cuando RRHH corrige la cédula.
10. Salida anticipada: se guarda en `jornada.minutos_salida_anticipada` pero no viaja en
    `/mi-jornada/hoy` ni genera la alerta de §7.

*Errores de interfaz de la prueba en Chrome (2026-10-19, todos del frontend, sin corregir)*
11. Los contadores saltan hasta ±30 s al recargar y en cada resincronización de 60 s:
    `src/hooks/useJornada.js` multiplica por 60 minutos que el servidor redondea. Para la pausa,
    usar `pausa_activa.desde`.
12. En "Equipo hoy" la tarjeta "En pausa" cuenta 0 mientras la pestaña "En pausa" cuenta 1: la
    tarjeta solo suma baño y almuerzo y deja fuera al desconectado de AsisLock
    (`EquipoAsistencia.jsx:76-77`).
13. ~~Los contadores del menú ("Horas extra", "Equipo hoy") no se actualizan~~ — corregido 2026-10-20 (§25). `AsistenciaLayout.jsx`
    los carga una sola vez al montarse.
14. Una jornada finalizada sigue mostrando "Salida programada 9:00 · en 9 min" y no la hora real de
    salida.
15. Menores: scroll horizontal en "Horas extra" del empleado; la plantilla acepta un almuerzo fuera
    del turno sin avisar; el botón de la tarjeta de pausa no respondió al primer clic dos veces
    (puede ser la herramienta de automatización, probar a mano).

*Arrastrados de antes*
16. Rotar el `JWT_SECRET` de producción y de pruebas (es el texto de ejemplo) y las claves que se
    pegaron en el chat (ver `claude/contextoriginal.md` §12.5).
17. Hydra: confirmar las migraciones 059-061 en producción (`conexionhydra.md` §14.8).

## 23. Sesión 2026-10-20 — Todo jefe de área gestiona su equipo, sin rol de director

**Pedido:** dejar de depender del rol `director_operaciones` para asignar horarios. Todo empleado
ya tiene su cuenta por cédula (§19); si además tiene empleados a cargo (ej. Kevin Buitrago), esa
misma cuenta debe poder gestionar a su equipo. Sin afectar las cuentas ya creadas.

**Decisión: el permiso se deriva, no se guarda.** Jefe de equipo = ficha que es `jefe_area_id` de
al menos un contrato `activo`/`periodo_prueba` (la misma jerarquía de §16). No hay tabla nueva ni
cambio de rol: una tabla de "jefes" se desincronizaría cada vez que RRHH cambie un jefe de área, y
el dato ya vive en `contrato`. El rol `director_operaciones` sigue funcionando igual (por rol pasa
siempre); simplemente deja de ser necesario. No confundir con `jefe_operaciones`, que es un rol del
módulo de incidentes y no se tocó.

**Backend:**
- `equipoRepository.tieneEmpleadosACargo` + `equipoService.esJefeDeEquipo`.
- `middleware/auth.js` → `canDirigirEquipo`: deja pasar a `director_operaciones`/`admin` por rol, o
  a cualquier cuenta cuya ficha tenga gente a cargo, **consultado en cada petición** (si RRHH le
  quita el equipo, pierde el acceso en el acto aunque su token siga vigente).
  `routes/asistencia.js` lo usa en las 17 rutas de equipo/horarios/horas extra en lugar de
  `isDirectorOperaciones` (que sigue exportado). Qué empleados puede tocar lo sigue validando
  `assertEmpleadoACargo` en cada servicio, como antes.
- `authController`: `login` y `change-password` devuelven `user.esJefeEquipo`; `/auth/me` devuelve
  `es_jefe_equipo`. Solo informa al frontend; no viaja en el JWT.
- Las notificaciones por socket al jefe (`directorUserIdDe`) ya funcionaban con cualquier cuenta
  vinculada a la ficha del jefe, así que no cambiaron.

**Frontend:** `AuthContext.isDirectorOperaciones` ahora es `role === 'director_operaciones'` **o**
`role === 'empleado'` con `esJefeEquipo`/`es_jefe_equipo`. Con eso el jefe entra a `/operaciones`
(`RedirectByRole`/`DashboardRoute`), ve "Equipo hoy", "Horarios" y la bandeja de horas extra, y
el layout lo rotula "Jefe de equipo". Se limitó a `empleado` a propósito: una cuenta de RRHH u otro
rol con gente a cargo no cambia de pantallas (los endpoints sí la dejarían pasar).

**Verificado:** unitarios 132/132; E2E 105/105 (sección 1b nueva: empleado1 recibe temporalmente a
empleado5, ve solo a él, le asigna y borra un horario, recibe 403 con empleado2, y pierde el acceso
con el mismo token al restaurar el contrato). En la BD local hay 6 jefes de área con cuenta
`empleado` que ganan el acceso y 2 con `director_operaciones` (Kevin entre ellos), sin cambios.

**Pendiente:** commit y despliegue de ambos repos (frontend con rebuild de `dist/`). No requiere
migración. En producción, los jefes solo tendrán su cuenta si ya se corrió
`crearCuentasEmpleados.js --aplicar` (pendiente 3 de §22).

## 24. Sesión 2026-10-20 — Cuentas de empleado en su propia tabla (`cuenta_empleado`, migración 065)

**Pedido:** que las cuentas de empleado (cédula / cédula, para ver su trazabilidad diaria) estén
separadas de los usuarios del sistema, para no afectar los usuarios ya creados.

**Decisiones del usuario:**
- Las cuentas que la 063 creó dentro de `users` **se mueven** a la tabla nueva y se borran de `users`.
- **Misma pantalla de login**: el backend busca primero en `users` y, si ese usuario no existe ahí,
  en `cuenta_empleado`. Si existe en `users`, solo vale la contraseña de `users`.
- Las cuentas vinculadas a mano (los 3 `director_operaciones` con Kevin, `empleado1..5` del seed,
  los 2 de RRHH) **se quedan en `users`** como están y su ficha no recibe cuenta en la tabla nueva.

**Migración `065_cuenta_empleado.sql`** (aplicada en local; **no en producción**):
- Tabla `cuenta_empleado`: `users_company_id` único, `usuario` (cédula) único, `password`,
  `debe_cambiar_password`, `ultimo_ingreso`, `movida_de_user_id` (de qué `users.id` vino).
- Columnas de autor paralelas a las `*_por_user_id`: `horario_plantilla.creado_por_cuenta_id`,
  `horario_asignado.creado_por_cuenta_id`, `hora_extra.solicitado_por_cuenta_id` y
  `aprobado_por_cuenta_id`, `jornada_evento.registrado_por_cuenta_id` (FK a la tabla nueva,
  `ON DELETE SET NULL`). `jornada.ajustada_por_user_id` no tiene paralela: ningún código la escribe.
- Mueve las cuentas de la 063 (rol `empleado` cuyo usuario es la cédula de su ficha), con su
  contraseña y su marca de cambio; reapunta la auditoría de asistencia y borra la fila de `users`.
  **No mueve** una cuenta que otra tabla fuera de asistencia referencie (incidentes, diseños,
  Hydra, activos…: varias tienen `ON DELETE CASCADE`); el `SELECT` final las lista.
- La parte de `ADD COLUMN` no es idempotente: correr **una sola vez**. Requiere la 063.

**Backend:**
- `models/CuentaEmpleado.js` (patrón de `models/`, porque lo usan el login, el alta de RRHH y los
  scripts). `User.crearCuentaEmpleadoEnConexion` se eliminó. `UserCompany.crearEnConexion` llama a
  `CuentaEmpleado.crearEnConexion`, que se salta la ficha si ya tiene cuenta (en cualquiera de las
  dos tablas) o si la cédula ya es un usuario.
- Sesión: el JWT de una cuenta de empleado lleva `tipo_cuenta: 'empleado'`, `role: 'empleado'` e
  `id` = `idcuenta_empleado`. La respuesta del login trae `user.tipoCuenta` y `/auth/me`
  `tipo_cuenta`. `change-password` tiene su rama para la tabla nueva. El login registra
  `ultimo_ingreso` y sigue bloqueando la ficha retirada.
- **Aislamiento:** `verifyToken` limita esas sesiones a `/api/auth/*` y `/api/asistencia/*` (403 en
  cualquier otra ruta), porque su `id` no es un `users.id` y puede coincidir con el de otro usuario.
- Autoría: `controllers/asistencia/autor.js` (`autorDe(req)` → `{ userId, cuentaId }`). Los
  parámetros `*PorUserId` de servicios y repositorios pasaron a `registradoPor`/`solicitadoPor`/
  `aprobadoPor`/`creadoPor` con ese objeto, y cada repositorio escribe las dos columnas.
- `userController.createUser`/`updateUser` rechazan (400) un nombre de usuario que ya es la cédula
  de una cuenta de empleado: el login la taparía.
- `scripts/crearCuentasEmpleados.js` crea en la tabla nueva (exige la 065).
  `scripts/seedEmpleadosAsistencia.js` borra la cuenta automática de sus fichas de
  `cuenta_empleado`.
- Las notificaciones por socket al jefe (`directorUserIdDe`) siguen yendo solo a cuentas de
  `users`. Hoy no afecta: ninguna pantalla de asistencia escucha esos eventos.

**Frontend:** sin cambios. La sesión de empleado se ve igual (`role: 'empleado'`), las pantallas de
asistencia solo llaman a `/api/asistencia`, y los hooks de incidentes y diseños están en `Layout`,
que el empleado no usa.

**Verificado en local:** respaldo de las 393 filas `empleado` de `users` antes de migrar; 065
aplicada: 388 cuentas movidas, ninguna quedó en `users`. Backfill en simulación: 0 por crear
(388 en `cuenta_empleado`, 10 vinculadas en `users`). Alta nueva dentro de una transacción
revertida: crea en `cuenta_empleado`, nada en `users`, y no duplica. Unitarios 132/132; E2E
112/112 (la sección 7 ahora: login por cédula en la tabla nueva, 403 en `/api/users` y
`/api/users-company`, y una cuenta de empleado jefe asigna un horario con
`creado_por_cuenta_id`).

**Para producción** (en este orden; la 065 y el código nuevo van juntos: el backend viejo con la
065 aplicada ya no podría crear cuentas de empleado nuevas, y el nuevo sin la 065 falla en el login
de cédulas):
1. Respaldo de `users`.
2. `065_cuenta_empleado.sql`; revisar el `SELECT` final (cuentas que no se pudieron mover).
3. Pull del backend + `pm2 restart gestor-backend`.
4. `node scripts/crearCuentasEmpleados.js` (revisar) y luego `--aplicar`, para las fichas que aún
   no tienen cuenta (pendiente 3 de §22).
5. Frontend con rebuild (por §23).

**Pendiente:** nadie puede restablecer la contraseña de una cuenta de empleado desde el panel (el
admin ya no las ve en `/users`). Hoy sería por SQL; si hace falta, una opción "Restablecer acceso"
en la ficha de RRHH.

**Prueba en Chrome (2026-10-20, local, datos ficticios del seed, revertidos al final):** una cuenta
de `cuenta_empleado` (ficha 12) con la ficha 11 a su cargo. Recorrido: login por cédula → cambio
obligatorio de clave → entra a `/operaciones` rotulado "Jefe de equipo" → entrada automática, pausa
de baño → Equipo hoy (solo su persona a cargo) → crea una plantilla y asigna 4 horarios → `/users`,
`/recursos-humanos` y la API de usuarios, RRHH e incidentes le dan 403 → la empleada (cuenta de
`users`) ve el horario asignado y pide horas extra → el jefe las aprueba → trazabilidad de la
empleada y la propia, estadísticas → `director.operaciones` sigue igual y ya no ve a la ficha 11.
En la BD, toda acción del jefe quedó en las columnas `*_por_cuenta_id` y la solicitud de la
empleada en `solicitado_por_user_id`.

Hallazgos nuevos (sin corregir):
- **Las plantillas de horario son globales**: cualquier jefe ve, edita y elimina las de los demás
  (`horario_plantilla` no tiene dueño ni equipo). Con todos los jefes de área entrando, conviene
  decidir si cada jefe ve solo las suyas.
- "Salida disponible en 374:02": la cuenta regresiva muestra minutos:segundos pasada la hora;
  debería decir "6 h 14 min".
- Al enviar una solicitud de horas extra no aparece aviso de confirmación (sí se guarda).
- Confirmado de nuevo el punto 13 de §22: el contador "Horas extra" del menú no baja al aprobar.

## 25. Sesión 2026-10-20 — Plantillas por jefe y tres correcciones de interfaz

**Plantillas de horario por jefe (migración `066_horario_plantilla_dueno.sql`, aplicada en local, no
en producción).** `horario_plantilla.dueno_users_company_id` = ficha del jefe que la creó. Es la ficha
y no la cuenta para que una persona con usuario del sistema y cuenta por cédula vea las mismas. La
066 asigna el dueño de las existentes por su creador (usuario vinculado o cuenta de empleado) y lista
las que quedan sin dueño, que nadie ve. Requiere la 065.
- `horarioPlantillaRepository.findAll` → `findPorDueno`; `crear` guarda el dueño.
- `horarioService`: `plantillaPropia(id, ficha)` responde **404** si la plantilla es de otro jefe (no
  revela las ajenas). La usan editar, eliminar y la asignación con `plantilla_id`. Listar y crear
  exigen ficha vinculada (antes no), igual que el resto de la gestión de equipo.
- E2E: 6 checks nuevos (el jefe ve solo las suyas; no edita ni elimina las del director; el director
  no ve las del jefe ni asigna con ellas). 118/118.

**Interfaz (frontend):**
- Cuenta regresiva de salida (`BotonesPausa.jsx`): desde una hora muestra "5 h 56 min" (antes
  "374:02"); en la última hora sigue en minutos:segundos.
- Confirmación al pedir horas extra: en `MiJornada.jsx` el aviso salía dentro del modal y se cerraba a
  los 1,2 s; ahora el modal se cierra y queda un aviso en la página por 6 s. En `HorasExtra.jsx` no
  había aviso; ahora sí. El texto dice "tu jefe" en vez de "el director".
- Contadores del menú (`AsistenciaLayout.jsx`, era el punto 13 de §22): se recargan al cambiar de
  pantalla y cuando `HorasExtra.jsx` aprueba o rechaza (evento de `src/utils/eventosAsistencia.js`).

**Verificado en Chrome** (datos ficticios del seed, revertidos): el jefe con cuenta por cédula ve
"Sin plantillas todavía" (ya no la del director), crea la suya y solo esa aparece al asignar; el
aviso de horas extra aparece; al aprobar el contador baja de 4 a 3 y al rechazar a 2; "Equipo hoy"
se actualiza al cambiar de pantalla; la empleada ve "Salida disponible en 5 h 56 min".

**Visto de paso, sin corregir:** el formulario de `HorasExtra.jsx` arranca la fecha con
`new Date().toISOString().slice(0, 10)`, que entre las 19:00 y las 23:59 de Bogotá ya es el día
siguiente (UTC).

## 26. Sesión 2026-10-20 — Fin de las cuentas `director_operaciones`: los jefes entran con su cédula

**Pedido:** que lo que estaba bajo el rol `director_operaciones` ya no funcione así. Kevin Buitrago
(y todo jefe) entra por defecto con su cuenta por cédula y desde ella gestiona a su equipo, como
cualquier jefe de área (§23).

**Decisiones del usuario:** las cuentas `director_operaciones` existentes se **desactivan** (no se
borran: conservan el historial de horarios, aprobaciones y eventos manuales) y el rol sale del
selector de `/users`.

**Migración `067_desactivar_cuentas_director.sql`** (aplicada en local; no en producción): agrega
`users.activo` (1 por defecto, ningún otro usuario cambia) y desactiva todas las cuentas
`director_operaciones`. No las desvincula de su ficha. Requiere la 065.

**Código:**
- Login: una cuenta de `users` con `activo = 0` responde 403 "Esta cuenta ya no está activa. Ingresa
  con tu número de cédula." (después de validar la clave).
- `CuentaEmpleado.crearEnConexion` y `scripts/crearCuentasEmpleados.js` ya no cuentan una cuenta
  desactivada como "la ficha ya tiene cuenta": esas fichas reciben su cuenta por cédula.
- `userController.createUser` ya no acepta `director_operaciones` (`updateUser` sí, para editar las
  existentes). `UserManagement.jsx` lo oculta del selector salvo al editar una cuenta que ya lo tiene.
- El rol sigue en el ENUM y en `canDirigirEquipo`; con las cuentas desactivadas ya no lo usa nadie.
- Seed: el jefe de prueba (ficha 7) entra con su cuenta por cédula `9000000001`, con la clave fija del
  seed y sin cambio obligatorio; `director.operaciones` quedó desactivada.

**Verificado en local:** 067 desactivó 4 cuentas (`director.operaciones`, `jefeprueba` y
`kevin.buitrago`, con ficha, y `Dprueba`, sin ficha, que no recibe cuenta). `crearCuentasEmpleados
--aplicar` creó las 2 que faltaban (Kevin, ficha 25 con 106 personas a cargo, y `jefeprueba`); la del
seed la creó el seed. Contra la API: Kevin entra con cédula/cédula, `esJefeEquipo: true`, y debe
cambiar la clave antes de ver su equipo. E2E 119/119 (la cuenta desactivada → 403; el jefe del seed
entra por cédula); unitarios 132/132.

**Para producción** (en este orden, seguido): respaldo de `users` → 065 → 066 → 067 → pull del backend
+ `pm2 restart gestor-backend` → `node scripts/crearCuentasEmpleados.js` (revisar) → `--aplicar` →
frontend con rebuild. Avisar a Kevin y a los demás jefes que desde ese momento entran con su cédula
(clave inicial = cédula) y que deben cambiarla al primer ingreso. Un token ya emitido de una cuenta
desactivada sigue valiendo hasta que expire (5 h): `verifyToken` no consulta la BD.

**Producción, 2026-10-20:** respaldo `/root/respaldo_antes_065_2026-10-20.sql` (2.7 MB) →
`Descargas\migraciones_produccion_065_067.sql` en Workbench. El primer intento se detuvo con el error
1267 (`users`/`users_company` en producción son `utf8mb4_unicode_ci` y la tabla nueva quedó con el
default del servidor, `utf8mb4_0900_ai_ci`) antes de mover nada; se corrigió comparando las cédulas
con `BINARY` (commit `07389cc`, que **aún no está en `main`**) y el segundo intento terminó sin
errores: 0 cuentas automáticas quedaron en `users` (producción no tenía, el script de la §19 nunca se
había corrido allí), 0 plantillas sin dueño, 1 cuenta `director_operaciones` desactivada. Backend
`main` = merge #14 (`891f0f8`, incluye `ed09eae`) + `pm2 restart`; frontend `git pull` + build.
`crearCuentasEmpleados.js --aplicar`: **389 cuentas creadas** (todas las fichas vigentes, Kevin y la
ficha de prueba 1010 incluidas); 1 ficha ya tenía cuenta (RRHH). Kevin: 107 personas a cargo.
Pendiente: que Kevin entre por primera vez con su cédula (su primer ingreso le corresponde a él),
merge de `07389cc` a `main`, rotar la `ASISLOCK_API_KEY` (se pegó en el chat) y avisar a los
empleados que su usuario y clave inicial son su cédula.

## 27. Sesión 2026-10-20 — "Seleccionar todos" al asignar horarios

**Pedido:** al asignar un horario, poder marcar a todo el equipo de una vez (Kevin tiene 107 personas).

- `GestionHorarios.jsx`: casilla "Seleccionar todos (N)" sobre la lista; con texto en el buscador
  actúa solo sobre lo visible ("Seleccionar los N de la búsqueda") y suma a lo ya marcado. Queda a
  medias (indeterminada) si solo hay algunos marcados. El filtro del buscador ya no se cae con un
  `nombre` vacío (`(e.nombre || '')`, mismo caso que tumbó Equipo en producción en §17).
- `horarioService.asignarMasivo`: valida todo el equipo con una sola consulta
  (`equipoRepository.subordinadosDe`) en vez de una por empleado, quita ids repetidos, e inserta en
  **una transacción** con `horarioAsignadoRepository.insertarVarios` (lotes de 500, mismo upsert por
  `(users_company_id, fecha)`). Antes eran inserciones sueltas sin transacción: un fallo a mitad dejaba
  parte del equipo sin horario. Si una persona no es del equipo, 403 y no se escribe nada.

**Verificado:** en Chrome, el jefe del seed marca a sus 5 con un clic, desmarca una (casilla a
medias), filtra y suma con "los 3 de la búsqueda", y asigna 25 horarios. Con el servicio en local,
la ficha de Kevin (106 personas) por un mes: 2.438 horarios en 0,18 s; con una persona ajena en la
lista, 403 y 0 filas. E2E 119/119, unitarios 132/132.


## 28. Pendientes vigentes (consolidado al 2026-10-20, noche)

Reemplaza la lista de §22. Estado de producción a esta fecha: migraciones hasta la 067; backend `main`
con `ed09eae` (merge #14) y el frontend reconstruido; 389 cuentas por cédula creadas en
`cuenta_empleado`; la cuenta `director_operaciones` que había, desactivada.

*Despliegue en curso*
1. §27 ("Seleccionar todos" y asignación masiva en transacción): backend `f75d87c` y frontend
   `c178dab` en `sebas-branch`; el usuario hace el merge, luego `git pull` + `pm2 restart` y
   rebuild del frontend. Sin migración. El merge del backend lleva también `07389cc` (corrección
   de collation de la 065), que no estaba en `main`.
2. El primer ingreso con la cuenta por cédula de Kevin lo hizo el usuario: que Kevin conozca o
   cambie esa contraseña.
3. Avisar a todos los empleados: usuario y clave inicial = cédula, cambio obligatorio al entrar.

*Prueba y AsisLock*
4. Ficha 1010: terminar la prueba (logout → `desconexion`, login → `reconexion`) y retirarla con
   el `UPDATE` comentado de `Descargas\empleado_prueba_asislock_1010.sql`.
5. Portar a la copia real de AsisLock los dos arreglos de `block` (envío del `id` y del logout).
6. Baño/almuerzo desde AsisLock (`asislock.conexion_asislock`): falta decidir Break y Capacitación.

*Seguridad*
7. **Rotar la `ASISLOCK_API_KEY` de producción**: se pegó en el chat el 2026-10-20. Usar
   `ASISLOCK_API_KEY_ANTERIOR` mientras AsisLock cambia la suya.
8. `block`: credenciales y API key quemadas en el código; SQL armado con `.format()`.
9. Rotar el `JWT_SECRET` de producción y de pruebas y las claves pegadas antes
   (`claude/contextoriginal.md` §12.5).
10. Login sin límite de intentos: ahora son 389 cuentas cuyo usuario es la cédula.
11. Un token de una cuenta desactivada vale hasta que expire (5 h): `verifyToken` no consulta la BD.
12. Nadie puede restablecer la contraseña de una cuenta de empleado desde la interfaz (el admin ya
    no las ve en `/users`): hoy es por SQL. Propuesta: "Restablecer acceso" en la ficha de RRHH.

*Funcionalidad*
13. Marcaje automático de entrada al abrir "Mi jornada" para quien marca por AsisLock.
14. Sincronizar `cuenta_empleado.usuario` cuando RRHH corrige una cédula.
15. Salida anticipada: se guarda pero no viaja en `/mi-jornada/hoy` ni genera alerta.
16. Notificaciones por socket al jefe: `directorUserIdDe` solo encuentra cuentas de `users`, así que
    a un jefe con cuenta por cédula no le llegan (hoy ninguna pantalla las escucha).
    **Resuelto en §41/§43 (2026-10-26):** los avisos van por sala de ficha (`asistencia:<users_company_id>`),
    que sirve a cuentas por cédula. El aviso viejo a `directorUserIdDe` sigue, pero ya no hace falta.
17. Una cuenta de RRHH u otro rol con gente a cargo pasa `canDirigirEquipo` en el backend, pero su
    interfaz no muestra la vista de equipo (decisión de §23).

*Interfaz (frontend)*
18. Contadores que saltan hasta ±30 s (`useJornada.js`); tarjeta "En pausa" que no cuenta al
    desconectado de AsisLock; jornada finalizada que sigue mostrando "Salida programada"; scroll
    horizontal en "Horas extra"; plantilla que acepta un almuerzo fuera del turno.
    **Los contadores que saltaban ±30 s quedaron resueltos en §41 (2026-10-26):** ahora usan
    segundos exactos del servidor. El resto de este punto sigue abierto.
19. `HorasExtra.jsx` arranca la fecha del formulario en UTC: entre 19:00 y 23:59 de Bogotá propone
    el día siguiente.

*Arrastrado*
20. Hydra: confirmar las migraciones 059-061 en producción (`conexionhydra.md` §14.8).

## 29. Sesión 2026-10-21 — Significado de `conectado_biometrico`

El usuario aclaró qué manda AsisLock en `conectado_biometrico`: en el **login**, `Presencial` (el
empleado puso la huella en el biométrico y cruzó el molinete) o `Teletrabajo` (solo se logueó en
AsisLock); en el **logout**, `close` (motivo del cierre: el logout no sabe cómo entró). Los registros
del 19-oct con el campo vacío son de la versión de prueba de AsisLock.

**Corrección:** en la copia por sesión (`login_biometrico`), el logout pisaba el valor del login con
`close`. `loginBiometricoRepository.guardar` y `cerrarSesion` ahora conservan el valor del login
cuando llega el logout (un reenvío del propio login sí puede corregirlo). `asislock_registro` sigue
guardando lo que trae cada evento. El dato no entra en el cálculo de la jornada. Contrato actualizado
en `docs/asislock/API_AsisLock.md`. Probado contra la BD local en una transacción revertida
(sesión sin id y con id); unitarios 139/139.

**Producción:** las sesiones ya guardadas con `close` se recuperan desde el login de la misma llave:
`UPDATE login_biometrico lb JOIN asislock_registro ar ON ar.llave = lb.llave AND ar.evento = 'login'
SET lb.conectado_biometrico = ar.conectado_biometrico WHERE lb.conectado_biometrico = 'close' AND
ar.conectado_biometrico IS NOT NULL AND lb.idlogin_biometrico > 0;`

## 30. Sesión 2026-10-21 — Lo que reporta AsisLock, visible para el empleado y su jefe

**Pedido:** mostrar los datos que envía AsisLock en la pantalla de cada empleado y en las de los
jefes que les asignan horario y los monitorean. (Las cédulas que llegan con `empleado_no_encontrado`
son personas que aún no tienen ficha; RRHH las agregará y AsisLock puede reenviar.)

**Backend (solo lectura, no cambia el cálculo de la jornada):**
- `domain/asistencia/asislock.js`: `modalidadIngreso` (`Presencial`/`Teletrabajo` → `presencial`/
  `teletrabajo`; `close` u otro → null) y `resumenDelDia(registros)` → `{ modalidad` (del último
  login), `modalidades` (si cambió en el día), `primer_login`, `ultimo_evento`, `conectado`,
  `ip_local`, `ip_publica`, `aplicativo }`, o null sin avisos válidos (los rechazados no cuentan).
- `asislockRegistroRepository.findDelDia(ids, fecha)`: avisos de la jornada de ese día (incluye un
  logout pasada la medianoche) o, sin jornada, los de esa fecha reportada. Una consulta para todo el
  equipo.
- `services/asistencia/asislockVista.js` (`resumenesDelDia`, `delDia`), usado por:
  - `GET /mi-jornada/hoy` → `asislock: resumen | null`;
  - `GET /equipo` → `asislock` por empleado;
  - las dos trazabilidades → `asislock: { resumen, registros }` (cada login/logout con resultado,
    acción o motivo, modalidad, `conectado_biometrico` crudo, estado, aplicativo e IP).

**Frontend:** `IngresoAsislock.jsx` (`BadgeIngreso`, `ResumenAsislock`, `RegistrosAsislock`) y
`src/utils/asislock.js` (`MODALIDAD_INGRESO`, `textoConexion`).
- Mi jornada: franja "AsisLock · Presencial/Teletrabajo · Primer login · Conectado/Desconectado desde".
- Equipo hoy: columna "Ingreso" (badge + hora del primer login; al pasar el mouse, el estado de
  conexión), conteo "X presencial · Y teletrabajo" bajo "En turno" y tres columnas más en el CSV.
- Trazabilidad (empleado y jefe): "Ingreso (AsisLock)" en la franja de KPIs, con "(cambió en el día)"
  si hubo las dos modalidades, y la tabla "Registros de AsisLock".
- Gestión de horarios no cambió: el monitoreo diario es Equipo hoy.

**Verificado:** unitarios 143/143 (4 nuevos); E2E 125/125 (sección 6c nueva: Equipo hoy con
teletrabajo/conectado, sin dato/desconectado y sin registros = null; trazabilidad con los 3 avisos y
su acción; Mi jornada con el último evento). Para correr la E2E en este equipo hubo que levantar el
servidor aparte y pasar `E2E_BASE`: con poca memoria tarda más de los 10 s que espera la prueba.
`eslint` sin errores y `vite build` ok. No se probó en el navegador.

**Para producción:** solo código (backend + frontend con rebuild), sin migración.

## 31. Sesión 2026-10-21 — Usuarios de la pantalla gris de AsisLock (migración 071)

**Pedido:** todo empleado que se contrate debe quedar con un usuario para la pantalla gris de
AsisLock, enviado a AsisLock por API, y AsisLock debe validar contra Gestor el inicio de sesión.
**Son credenciales distintas** de la cuenta por cédula del portal (`cuenta_empleado`, §24): cada
una tiene su propia clave.

**Decisiones:**
- Tabla propia `usuario_pantalla_gris` (una por ficha): usuario = cédula (la misma que AsisLock ya
  envía en `registros`), clave inicial = cédula en bcrypt, `debe_cambiar_password = 1`.
- **AsisLock no guarda claves**: valida cada inicio de sesión con `POST /pantalla-gris/validar`.
  El aviso a AsisLock nunca lleva la clave.
- 5 claves erradas seguidas bloquean 15 minutos (`config/integracionAsislock.js` → `pantallaGris`;
  son de la integración, no de `asistencia_parametro`). Usuario inexistente y clave errada
  responden igual (`credenciales_invalidas`) y tardan igual (bcrypt contra un hash señuelo).
- Quien no tiene contrato vigente (retirado/inactivo/sin contrato) responde `usuario_inactivo`, y
  solo si dio la clave correcta. Se calcula en vivo desde el último contrato: no hay columna
  `activo` que mantener.

**Backend:**
- `domain/asistencia/pantallaGris.js`: `contratoVigente`, `estaBloqueado`, `decidirValidacion`,
  `motivoClaveNuevaInvalida`, `cuerpoAviso`.
- `repositories/asistencia/usuarioPantallaGrisRepository.js` y `asislockEnvioRepository.js`
  (outbox `asislock_envio_saliente`, mismo esquema que el de Hydra).
- `services/asistencia/pantallaGrisService.js`: `crearEnConexion` (crea y encola `alta`; no lanza,
  devuelve el motivo, como `CuentaEmpleado.crearEnConexion`), `avisarEnConexion` (`baja`/
  `reactivacion`), `eliminarEnConexion`, `validar`, `cambiarClave`, `listarUsuarios`.
- `services/asistencia/asislockDespachoService.js`: `POST <ASISLOCK_CALLBACK_URL>/usuarios` con
  `x-api-key` e `Idempotency-Key`; reutiliza `decidirResultadoEnvio` del outbox de Hydra.
- Ganchos, todos dentro de la transacción existente: `UserCompany.crearEnConexion` (alta manual,
  Excel e Hydra), `Retiro.registrar` (`baja`), `Retiro.reactivar` (`reactivacion`),
  `UserCompany.delete` (`baja` y borra el usuario).
- Endpoints nuevos en `/api/integraciones/asislock/v1` (misma `x-api-key`):
  `POST /pantalla-gris/validar`, `POST /pantalla-gris/cambiar-clave`, `GET /pantalla-gris/usuarios`.
- Scripts: `node scripts/crearUsuariosPantallaGris.js [--aplicar]` (fichas vigentes que ya
  existían; simula por defecto; en local: 398) y `node scripts/despacharEnviosAsislock.js` (cron
  cada minuto). `.env`: `ASISLOCK_CALLBACK_URL` y `ASISLOCK_CALLBACK_API_KEY`; sin ellas los avisos
  esperan en el outbox.
- Contrato y guía de implementación para el equipo de AsisLock: `docs/asislock/API_AsisLock.md` §8
  (tareas de su lado en §8.1, endpoint de avisos con tabla y ejemplo Flask en §8.3 —el upsert que
  ignora avisos atrasados se probó en MySQL—, mensajes por motivo en §8.4-§8.5, intercambio de
  URL/claves y orden de puesta en marcha en §8.8).

**Verificado:** unitarios 150/150 (7 nuevos). Prueba local contra un servidor en 5099 y un AsisLock
falso, 26/26: alta sin duplicar, validación con clave inicial, inexistente, 400 y 401, bloqueo a
los 5 fallos (4 no bloquean), reglas de clave nueva, la clave del portal no cambia, lista sin claves,
retiro → `usuario_inactivo` y reactivación, despacho de alta/baja/reactivación en orden con
`x-api-key` e `Idempotency-Key` y sin clave, AsisLock caído → queda pendiente. Alta real por
`UserCompany.crearEnConexion` en una transacción revertida: crea la cuenta del portal, el usuario
de pantalla gris y el aviso. No se probó contra AsisLock real (su endpoint de avisos no existe aún).

**Para producción — orden obligatorio:** correr la 071 **antes** de subir el código: sin la tabla,
registrar un empleado falla (el gancho está dentro de la transacción del alta).

**Pendiente:**
- AsisLock: implementar su `POST /usuarios` (§8.4 del documento) y pasar URL y clave; cambiar la
  pantalla gris para validar con §8.1/§8.2.
- Decidir si se corre el backfill en producción (crea usuarios para todos los empleados vigentes
  y encola un alta por cada uno).
- Sin pantalla en Gestor todavía: RRHH no puede restablecer la clave de pantalla gris de un
  empleado que la olvidó (hoy: a mano en la BD).

**Revisión 2026-10-22 (migración 075) — sin cambio de contraseña obligatorio:** los usuarios de
pantalla gris se crean con clave por defecto = cédula y **ya no se les pide cambiarla**
(`debe_cambiar_password` DEFAULT 0, y apagada en los ~390 ya creados), para que el agente no quede
bloqueado si la olvida; quien quiera, igual puede cambiarla. El cambio es de una línea en
`usuarioPantallaGrisRepository.insertar` (0 en vez de 1) más la migración 075. **No toca
`cuenta_empleado`**, que sí sigue pidiendo el cambio al primer ingreso. Esto cubre en parte el
pendiente de arriba: al no caducar, se olvida menos; falta igual la pantalla de RRHH para
restablecerla. Pendiente en producción (va después de la 071, ya aplicada).

## 32. Sesión 2026-10-21 — Rol `financiera` y reporte de horas extras (migraciones 072 y 073)

**Pedido y evolución.** Primero se montó un flujo manual (072): el jefe armaba el reporte del mes
repartiendo las horas y se lo **enviaba** a financiera, que lo aprobaba o devolvía con fecha
límite y recordatorios en la campana. El mismo día el usuario lo replanteó: **el reporte se llena
solo** con las horas extra que el jefe aprueba, **no se envía**, y financiera lo ve **en tiempo
real**. Además, financiera ve el mismo reporte que el jefe **más el costo en dinero, por campaña y
totales**. La revisión se implementó en la **073**, que deja sin uso el andamiaje de la 072.

**Decisiones (confirmadas con el usuario):**
- **Clase de cada hora extra:** la elige el agente al solicitarla (las 5 del formato V.3) y el jefe
  la ajusta al aprobar. Vive en `hora_extra.clase` (073).
- **Sin envío ni aprobación:** el reporte del mes = agregación en vivo de las horas aprobadas por
  empleado y clase. Las aclaraciones salen del `motivo` de cada hora.
- **Dinero (solo financiera):** valor hora = salario vigente (`historial_salarial`,
  `fecha_vigencia_fin IS NULL`) ÷ 240. Factores de ley por clase: recargo nocturno 0,35; extra
  diurna 1,25; extra nocturna 1,75; dominical/festiva 0,90; extra dom/fest 2,15 (= 1 + 1,15). Los
  recargos pagan solo el %, las extras la hora + el %. El dinero se redondea por clase y luego se
  suma, para que las líneas cuadren con el total. Empleado sin salario → dinero 0.
- **Financiera = admin de RRHH y asistencia**, con su propia asistencia y la trazabilidad de
  cualquier empleado por campaña (esto no cambió entre 072 y 073).

**Migración 072** (sigue vigente solo por el rol): agrega `financiera` al ENUM de `users.role`.
Sus tablas (`periodo_horas_extra`, `reporte_horas_extra`, `reporte_horas_extra_detalle`) y el
parámetro `dias_aviso_reporte_horas_extra` las **elimina la 073**. Si la 072 no corrió en un
servidor, se aplica 072 y luego 073 (en ese orden); si ya corrió, basta la 073.

**Migración 073:** `hora_extra.clase` ENUM (default `extras_diurnas` para las filas viejas) y
`DROP` de las tres tablas de la 072 + borrado del parámetro. Idempotente. **Aplicada en local el
2026-10-21; 072 y 073 pendientes en producción.**

**Backend (cuatro capas):**
- `domain/asistencia/reporteHorasExtra.js`: puro. Clases, `FACTOR_DINERO`, `DIVISOR_HORAS_MES`,
  `valorHora`, `dineroDeClase/dineroDeFila`, `filaReporte` (minutos→horas y, con `conDinero`, pesos)
  y `totalesDe`.
- `repositories/asistencia/reporteHorasExtraRepository.js`: `reporteDelMes({ jefeId?, campaniaId?,
  desde, hasta })`, una fila por empleado con los minutos sumados por clase (SUM CASE), salario
  vigente y campaña. `horaExtraRepository` gana `clase` en insertar/resolver. Se eliminaron
  `periodoHorasExtraRepository`, `equipoRepository.datosParaReporte` y
  `horaExtraRepository.minutosAprobadosPorEmpleado` (eran del flujo 072).
- `services/asistencia/reporteHorasExtraService.js`: `miReporte` (jefe, sin dinero) y
  `reporteFinanciera` (todos/por campaña, con dinero y `por_campania`). `alertaService` volvió a
  traer solo traspasos.
- Rutas: jefe `GET /reporte-horas-extra?periodo` (solo lectura); financiera
  `GET /financiera/reporte-horas-extra?periodo&campania_id`, más campañas/empleados/trazabilidad.
  El flujo 072 (`PUT/POST /reporte-horas-extra`, `/enviar`, `reportes-horas-extra`, `/aprobar`,
  `/devolver`, `/periodos/:periodo`) se **quitó**. `solicitar`/`aprobar`/`asignar` aceptan `clase`.

**Frontend:**
- Jefe: `/operaciones/reporte-horas-extra` (`asistencia/ReporteHorasExtra.jsx`) solo lectura, se
  llena solo. `HorasExtra.jsx`: el agente elige la clase al solicitar y el jefe la ajusta al aprobar.
- Financiera (layout de RRHH): `/recursos-humanos/reportes-horas-extra`
  (`financiera/ReportesHorasExtra.jsx`) = reporte con dinero, resumen por campaña y totales, filtro
  por campaña y mes, export CSV; y `/recursos-humanos/trazabilidad`. Se eliminó
  `DetalleReporteHorasExtra.jsx` (aprobar/devolver) y la campana volvió a su forma simple.
- `src/utils/reporteHorasExtra.js`: clases, `OPCIONES_CLASE`, `formatearPesos`.

**Pruebas:** 10 tests unitarios del dominio (dinero por clase, factores, pivot y totales; total
**160**) y prueba e2e local (solicitar con clase, reclasificar al aprobar, reporte del jefe sin
dinero, reporte de financiera con dinero por campaña y totales coherentes, filtro por campaña,
rutas viejas → 404, campana sin recordatorios). El script quedó fuera del repo.

**Para producción:** aplicar 072 (si falta) y 073, desplegar backend y frontend (con
`npm run build`), y crear el usuario `financiera` desde `/users`. Para que el dinero cuadre, las
fichas deben tener salario en `historial_salarial`.

## 33. Sesión 2026-10-22 — Clasificación automática de la hora extra (migración 074)

El agente ya **no elige** la clase: ingresa la **franja** (fecha + hora inicio/fin) y el servidor la
clasifica solo. Quita el error humano de la 073 (donde el agente escogía la clase a ojo). Acotado a
lo que el agente solicita (los recargos de turnos nocturnos "automáticos" desde la jornada real
quedan como posible fase futura).

**Regla (confirmada con el usuario):** para cada minuto de la franja —festivo/domingo (tabla
`festivo_colombia` o día de la semana), dentro/fuera del turno asignado, y de día/noche según la
`ventana_nocturna` vigente— se mapea a una de las 5 clases:
- Festivo/domingo: dentro del turno → `dominicales_festivas` (90%); fuera → `extras_dominicales_festivas` (115%).
- Ordinario, dentro del turno: de noche → `recargo_nocturno`; de día → no aplica (jornada ordinaria).
- Ordinario, fuera del turno: de día → `extras_diurnas`; de noche → `extras_nocturnas`.
Sin turno asignado o día de descanso: todo cuenta como fuera del turno (extra). Una franja puede
cruzar límites (día↔noche, medianoche hacia un festivo) y partirse en **varios tramos**.

**Umbral nocturno:** `ventana_nocturna(vigente_desde, hora_inicio, hora_fin)`. Se siembra `21:00`
(histórico) y `19:00` desde la reforma (Ley 2466/2025); se toma la vigencia aplicable a la fecha,
para que un mes viejo se recalcule con el umbral que regía. **Confirmar la fecha exacta de entrada
en vigencia del tramo de las 7 p.m. y ajustarla si cambia.**

**Festivos:** `festivo_colombia` con 2025-2030, generados con Pascua (algoritmo gregoriano) + Ley
Emiliani (traslado al lunes). Los domingos no se guardan: salen del día de la semana.

**Migración 074:** `hora_extra.hora_inicio/hora_fin` (TIME), tabla `hora_extra_tramo`
(`idhora_extra`, `clase`, `minutos`; UNIQUE por clase, ON DELETE CASCADE), `festivo_colombia`,
`ventana_nocturna`, y backfill de un tramo por cada hora extra aprobada existente. Idempotente salvo
los `ALTER`. **Va DESPUÉS de 072+073. Aplicada en local el 2026-10-22; pendiente en producción.**

**Backend (cuatro capas):**
- `domain/asistencia/clasificarHoraExtra.js`: puro. `clasificarHoraExtra({ inicio, fin, turno,
  dia0EsFestivo, dia1EsFestivo, ventanaNocturna })` → `[{clase, minutos}]`; helpers `totalMinutos`,
  `claseDominante`, `aMinutos`. El servicio resuelve antes turno/festivos/ventana y se los pasa.
- `repositories/asistencia`: nuevos `festivoRepository.sonFestivos`, `ventanaNocturnaRepository.vigenteEn`;
  `horaExtraRepository` gana `hora_inicio/hora_fin` en la solicitud y `insertarTramos`/`reemplazarTramos`/
  `findTramos`/`findTramosPorHorasExtra`. El reporte (`reporteHorasExtraRepository`) suma desde
  `hora_extra_tramo` (LEFT JOIN) en vez de `he.clase`.
- `services/asistencia/horaExtraService.js`: `solicitar` clasifica y guarda solicitud + tramos en
  transacción; `previsualizar` (sin guardar); `aprobar` acepta `tramos` (ajuste del jefe) o conserva
  los calculados; `asignar` guarda un tramo único; `misHorasExtra`/`bandeja` adjuntan los tramos.
- Rutas: `POST /horas-extra/previsualizar` (nueva); `solicitar` pide `hora_inicio/hora_fin`; `aprobar`
  recibe `tramos`. Validador: tipo `hora` (`HH:MM`).

**Frontend:**
- `HorasExtra.jsx`: el agente ingresa franja y ve la **clasificación sugerida** (llamada a
  `previsualizar`), ya no un selector de clase. El jefe aprueba aceptando la propuesta o con un editor
  de **tramos** (clase + minutos, con agregar/quitar). `api.js`: `previsualizarHoraExtra`.
- `utils/reporteHorasExtra.js`: `etiquetaClase` para mostrar los tramos.

**Pruebas:** 12 tests unitarios del dominio (cruce día/noche, umbral parametrizado, turno nocturno =
recargo, sin turno, descanso, festivo dentro/fuera del turno, cruce de medianoche a festivo; total
**172**) y e2e (previsualizar, solicitar con franja que se clasifica sola, aprobar ajustando tramos,
reporte del jefe desde tramos; **127 checks**).

**Para producción:** aplicar 074 (después de 072+073), desplegar backend y frontend (con
`npm run build`). Para clasificar bien, los empleados deben tener **horario asignado** (si no, todo
cuenta como extra) y la `ventana_nocturna`/festivos ya quedan sembrados por la migración.

## 34. Sesión 2026-10-22 — Pausas de AsisLock: break y capacitación (migración 076)

AsisLock ya manda un registro por cada cambio de estado (`Conectado`, `Break`, `Almuerzo`,
`Capacitación`, `Baño`, `Desconectado`) como evento `login`, con el estado en `estado_conexion`
(confirmado con logs reales de `asislock_registro` en producción). Hasta ahora el Gestor solo usaba
Conectado/Desconectado y las pausas de baño/almuerzo se marcaban en el portal; los demás estados
caían como `ya_conectado`. Ahora el Gestor los interpreta.

**Regla de negocio (confirmada):** baño, break y almuerzo son **tiempo libre** y **descuentan** del
tiempo trabajado; **capacitación cuenta COMO LABORADA** (no descuenta).

**Migración 076:** `jornada_evento.tipo` suma `inicio_break/fin_break` e
`inicio_capacitacion/fin_capacitacion`; `jornada` suma `minutos_break` y `minutos_capacitacion`.
Pendiente en producción, va después de la 071.

**Dominio:**
- `asislock.js`: `normalizarEstado(estado_conexion)` → conectado/desconectado/bano/break/almuerzo/
  capacitacion; `pausaAbierta` cubre las 4 pausas; `decidirLogin({ eventos, instante, estado })`
  abre la pausa del estado (cerrando otra que estuviera abierta), y `Conectado` cierra la pausa
  abierta (o reconecta, o entra). Un estado desconocido/ausente se trata como `Conectado` (compat).
- `calcularJornada`: acumula las 4 pausas; resta baño+break+almuerzo+desconexión; **no** resta
  capacitación. Nuevos campos `minutosBreak`/`minutosCapacitacion` (también en `ESTADO_SIN_ENTRADA`,
  `construirTotales`, `jornadaRepository.actualizarTotales` y la respuesta de `estadoDeHoy`).

**Frontend:** la trazabilidad (`TrazabilidadView.jsx`) distingue break (color de pausa) y
capacitación (color de trabajo, porque es laborada), con etiquetas propias en la línea de tiempo y
la tabla de eventos. El agente marca en AsisLock; el portal del Gestor ya no necesita marcar pausas.

**Pruebas:** dominio (break descuenta, capacitación no, mezcla, pausa activa; decidirLogin con cada
estado, cambio entre pausas, repetición, sin entrada) — total **182** unitarias; e2e 127 sin
regresión.

**Fase 2 (hecha, migración 077 + código):** la traza muestra el relato de la hora extra:
- `GET /mi-jornada/:fecha/trazabilidad` devuelve `hora_extra` = { solicitudes (franja, tramos,
  `creado_en`/`fecha_decision`), franja_aprobada, extra (inicio_real, fin_real, minutos, en_curso,
  contiguo, excedio_min) }. Cálculo puro en `domain/asistencia/resumenHoraExtra.js`.
- La ingesta de AsisLock reabre la jornada: un login después de la `salida` que cae dentro de una
  franja de hora extra aprobada (con 15 min de gracia al inicio) genera `inicio_extra` en vez de
  ignorarse por `jornada_finalizada`; el logout siguiente genera `fin_extra`
  (`asislock.decidirLogin`/`decidirLogout`, `extraAbierto`, `dentroDeHoraExtra`). Solo se activa si
  hay hora extra aprobada, así que los días normales no cambian. El bloque extra no toca
  `calcularJornada` (queda después de la `salida`): el relato se arma aparte en la trazabilidad.
- `hora_extra.creado_en` (migración 077) guarda cuándo se solicitó; `insertarSolicitud`/
  `insertarAsignada` lo llenan con `NOW()`.
- Frontend: `TrazabilidadView.jsx` dibuja el segmento de hora extra en la línea de tiempo y un panel
  con el relato (solicitud/aprobación, hora real de ingreso, y "siguió N más allá del fin aprobado").

**Probado:** unitarias del dominio (`resumenHoraExtra` contiguo/no contiguo/en curso/desborde;
`decidirLogin` reabre con HE aprobada y la ignora sin ella; `decidirLogout` cierra con `fin_extra`)
— total **192**; e2e 127 sin regresión; prueba de integración real (entrada→salida→login en franja
→logout) que confirma `inicio_extra`/`fin_extra` y el resumen con la hora real de ingreso.

## 35. Sesión 2026-10-22 — Vista mensual del equipo para el jefe

El jefe tenía solo "Equipo hoy" (foto del día) y la trazabilidad de un empleado día a día; faltaba
un consolidado mes a mes del equipo. Se agrega una vista mensual (sin cambios de BD: usa las
jornadas ya calculadas).

**Backend:** `GET /asistencia/equipo/resumen-mensual?periodo=AAAA-MM` (`canDirigirEquipo`,
`periodoQuerySchema`). `equipoService.resumenMensualEquipo` normaliza los días pasados (cierre) por
empleado y agrega con el dominio puro `domain/asistencia/resumenMensual.js` (`resumenDeJornadas`,
`totalesEquipo`). Devuelve, por empleado: días trabajados, ausencias, días tarde, puntualidad %,
minutos trabajados/tarde/extra y por pausa (baño, break, almuerzo, capacitación), salida anticipada,
y la grilla `dias` (fecha + estado + tarde/trabajado/extra). Más los totales del equipo.

**Frontend:** `EquipoMensual.jsx` (`/operaciones/equipo/mes`, en el nav del jefe como "Equipo ·
mes"): KPIs del mes, un **calendario tipo heatmap** día × empleado (verde puntual, ámbar tarde, rojo
ausente, azul en curso, gris pendiente; cada celda enlaza a la trazabilidad de ese día vía
`?fecha=`), y la tabla detallada por empleado con totales y export CSV. `TrazabilidadEmpleado`
ahora acepta `?fecha=` para abrir un día concreto desde el calendario.

**Probado:** dominio `resumenMensual` (196 unitarias) + prueba de integración del endpoint contra la
BD. Sin migración.

**Financiera / admin (misma sesión):** la misma idea a nivel organización.
`GET /asistencia/financiera/resumen-mensual?periodo=&campania_id=` (`isFinanciera`): comparativo de
TODAS las campañas (empleados, puntualidad %, días trabajados, ausencias, horas trabajadas/extra) y,
si se pasa `campania_id`, el detalle de esa campaña (empleados + grilla día a día, como el jefe).
Hecho con consultas AGREGADAS (`repositories/asistencia/resumenMensualRepository.js`:
`agregadosPorEmpleado` con un `SUM(CASE…)` sobre `jornada` + contrato activo + campaña, y
`jornadasDiaPorCampania` para la grilla), no un recorrido por empleado; no normaliza (confía en el
cron diario). `financieraService.resumenMensual` agrupa con `totalesEquipo`. Frontend:
`financiera/AsistenciaMensual.jsx` (`/recursos-humanos/asistencia-mensual`, nav "Asistencia
mensual"): KPIs globales, comparativo por campaña con barras de puntualidad, y al abrir una campaña
su calendario + tabla; las celdas enlazan a la trazabilidad por campaña con `?fecha=`.
Verificado con prueba de integración (comparativo de 2 campañas + detalle). Sin migración.

**Tendencia mes contra mes:** el resumen de financiera también trae `periodo_anterior` y, por campaña, `anterior` (los mismos totales del mes previo, consulta agregada aparte), para mostrar la variación de puntualidad en puntos porcentuales.

**Ajuste (commit `5fcf46c`) — el comparativo incluye TODAS las campañas con dotación activa:**
la primera versión armaba el comparativo a partir de `agregadosPorEmpleado` (basado en `jornada`),
así que una campaña sin marcaciones ese mes (p. ej. Pymes, Vital, Asiste) desaparecía del tablero.
Ahora `financieraService.resumenMensual` parte de `empleadoRepo.findCampaniasConEmpleados()` (todas
las campañas con contrato activo, con su dotación real) y le pega el agregado del mes; las que no
tienen jornadas salen en 0 / — en vez de faltar. El detalle de una campaña (`campania_id`) también
lista a TODOS sus empleados activos vía `findActivosPorCampania`, con ceros para los que no marcaron.
Verificado en local: 18 campañas / 398 empleados. Sin migración.

**Topnav (frontend):** al sumar las pestañas "Asistencia mensual" y "Equipo · mes", el contenedor
`.ai-topnav-links` no se encogía y las pestañas se montaban sobre la lupa/campana. Corregido en
`RecursosHumanosLayout.jsx` y `asistencia/AsistenciaLayout.jsx`: las pestañas son flexibles con
scroll horizontal sin barra visible (`flex:1 1 auto; min-width:0; overflow-x:auto`) y el bloque de
acciones queda fijo (`[data-topnav-actions] { flex: none; }`).

## 36. Sesión 2026-10-23 — "Reporte Asistencia": reporte mensual y trazabilidad en una sola pestaña

Pedido: renombrar la pestaña "Asistencia mensual" de financiera a **"Reporte Asistencia"** y unificarle
la pestaña "Trazabilidad" (por campaña). Solo frontend.
- `RecursosHumanosLayout.jsx`: `NAV_FINANCIERA` queda con "Horas extra" y "Reporte Asistencia"
  (`/recursos-humanos/asistencia-mensual`, misma ruta). Sale "Trazabilidad".
- `financiera/AsistenciaMensual.jsx` (título "Reporte de asistencia"): al abrir una campaña, buscador
  por nombre o cédula que filtra el calendario diario y la tabla por empleado, y columna
  "Trazabilidad" con acceso directo a la traza diaria (además del clic en cada día del calendario y
  en el nombre, que ya existían).
- `financiera/TrazabilidadPorCampania.jsx` se borró. `/recursos-humanos/trazabilidad` redirige al
  reporte; `/recursos-humanos/trazabilidad/:empleadoId` (traza diaria) sigue igual y su "Volver al
  reporte" abre el mes y la campaña de la fecha que se estaba viendo.
- Lo que se pierde de la vista vieja: la columna "Jefe de área" (el resumen mensual no la trae).
  `GET /api/asistencia/financiera/empleados` queda sin uso en el frontend; no se quitó del backend.

Verificado: `eslint` sin errores nuevos, `vite build` ok. **No probado en el navegador.**

**Ajuste (mismo día):** el detalle de la campaña ya no se despliega debajo del comparativo: "Ver
detalle" abre una ventana (`DetalleCampaniaModal`, en el mismo archivo, 1200 px) con KPIs de la
campaña (puntualidad con tendencia, días trabajados, ausencias, días tarde, horas trabajadas y extra),
buscador, calendario diario, tabla por empleado y "Exportar empleados" (CSV). Se cierra con X, Esc o
clic fuera. La campaña abierta sigue en `?campania=`, así que "Volver al reporte" desde la
trazabilidad reabre la ventana. Mientras carga, el comparativo queda visible y solo la ventana
muestra el spinner.

## 37. Sesión 2026-10-23 — Home de financiera/admin: tablero de RRHH, asistencia, horas extra y costos

Pedido: una página "Home" para financiera (y admin) con estadísticas concretas que se lean a primera
vista: RRHH, asistencia, horas extra y su costo, y costo de nómina. Sin migración.

**Backend** (en capas, dentro del módulo de asistencia):
- `GET /api/asistencia/financiera/home?periodo=AAAA-MM` (`isFinanciera` = financiera + admin).
- `services/asistencia/homeFinancieraService.js → resumen()`: reutiliza `financieraService.resumenMensual`
  (mes y mes anterior) y `reporteHorasExtraService.reporteFinanciera` (últimos 6 meses), más el repo nuevo.
- `repositories/asistencia/indicadoresRrhhRepository.js`: nómina vigente por campaña (salario + bonos
  del `historial_salarial` abierto de cada contrato activo; cuenta los activos sin salario), ingresos
  por `contrato.fecha_ingreso`, retiros por `retiro.fecha_retiro` y novedades por tipo que se cruzan con el mes.
- `domain/asistencia/homeFinanciera.js` (puro, con `tests/asistencia/homeFinanciera.test.js`, 10 tests):
  `variacionPct`, `deltaPp`, `unirPorCampania` y `hallazgos` — frases de "lo que hay que mirar" (costo
  de horas extra ±10 % vs mes anterior, campaña que concentra ≥ 40 % del costo, puntualidad global ±3 pp,
  campañas bajo la meta de 90 %, más retiros que ingresos, activos sin salario, horas extra como % de
  la nómina). En el **mes en curso** no compara el costo contra el mes anterior completo.
- `utils/fechaBogota.js`: `sumarMeses` y `periodosHasta`.
- Ojo: la "nómina" es salario básico + bonos; **no incluye prestaciones ni aportes**. No es el mismo
  número que `GET /users-company/gasto-total` (ese suma todos los contratos con salario abierto, sin
  filtrar por estado).

**Frontend:** `financiera/HomeFinanciera.jsx` en `/recursos-humanos/home` (guard `HomeFinancieraRoute`:
financiera o admin). Financiera aterriza ahí al entrar y es su primera pestaña; el admin lo abre desde
"Tablero financiero" en su menú lateral. Contenido: hallazgos; KPIs (nómina, costo de horas extra con
variación, activos con ingresos/retiros, puntualidad con delta, ausencias con novedades); gráficas de
costo de horas extra 6 meses, ingresos vs retiros 6 meses, nómina por campaña, puntualidad por campaña
(énfasis: bajo la meta en naranja, resto gris, línea de meta), costo de horas extra por campaña, horas
por clase, novedades por tipo; y el top 10 de empleados por costo de horas extra. Chart.js con la guía
de visualización: azul `#2a78d6`/naranja `#eb6834` (oscuro `#3987e5`/`#d95926`) validados para
daltonismo sobre las superficies de la app, una escala por gráfica, fuente del dato y vista de tabla
en cada tarjeta, modo oscuro propio.

Verificado: `npm test` 206/206; servicio contra la BD local (oct y sep 2026); capturas en Chromium
headless como financiera (claro y oscuro) y admin, sin errores de consola. **No probado por el usuario.**

## 38. Sesión 2026-10-23 — Costo de nómina en el Home: nómina, prestaciones, bonos y total, en vivo y mes a mes

Pedido: ver por separado el costo de solo nómina, de prestaciones, de bonos y el costo total, en tiempo
real y con el histórico mes a mes.

**Migración `078_factor_costo_nomina.sql`** (aplicada en local, **pendiente en producción**, idempotente,
sin IDs): tabla `factor_costo_nomina` con los porcentajes de las prestaciones sociales sobre el salario
básico — cesantías 8,33 %, intereses sobre cesantías 1 %, prima 8,33 %, vacaciones 4,17 % (21,83 %).
Se ajustan con un `UPDATE` sin tocar código. **No incluye aportes** (salud, pensión, ARL, caja, ICBF,
SENA) ni auxilio de transporte: si se decide sumarlos, van como filas nuevas con su categoría.
**El backend nuevo sin la 078 rompe `GET /financiera/home`** (la consulta de factores falla).

**Cálculo** (`domain/asistencia/costoNomina.js`, puro, `tests/asistencia/costoNomina.test.js`):
- Se reconstruye desde `historial_salarial`: cada vigencia es un tramo recortado al ingreso y al retiro
  del contrato (`indicadoresRrhhRepository.tramosSalariales`). `fecha_vigencia_fin` es excluyente (ese
  día ya rige el salario nuevo). Un contrato retirado/inactivo sin fila en `retiro` termina en su
  `updated_at`.
- Prorrateo con mes comercial de 30 días: mes completo = 30 (también febrero), el 31 no cuenta.
- Nómina = salario prorrateado; prestaciones = nómina × factores; bonos = no prestacional + cafetería
  prorrateados (no son base de prestaciones); total = la suma.
- Mes en curso: **proyectado al cierre** con la nómina vigente hoy, más lo **causado a hoy** (corte en la
  fecha laboral de Bogotá). Los meses futuros no se calculan.
- La campaña es la actual del contrato (los traspasos no cambian el contrato, §35 de RRHH).

**Home:** KPI principal = costo total (en curso: proyectado + causado a hoy; cerrado: variación vs mes
anterior). Sección nueva "Costo de nómina": los cuatro valores con su variación, barras apiladas de 12
meses (nómina/prestaciones/bonos, azul/naranja/aqua, validado; el mes en curso más claro y con `*`),
vista de tabla con lo causado, exportar CSV y el detalle de cada prestación. "Costo total de nómina por
campaña" pasa a barras apiladas. Hallazgo nuevo cuando el costo total cambia ≥ 5 % vs el mes anterior.
**Tiempo real:** el mes en curso se recalcula solo cada 2 minutos y muestra la hora de actualización.

Verificado: `npm test` 213/213; en local octubre 2026 = nómina $ 774,9 M + prestaciones $ 169,2 M +
bonos $ 92,7 M = $ 1.036,7 M (causado al 23: $ 794,6 M), histórico nov 2025 → oct 2026; capturas en
Chromium claro/oscuro sin errores de consola. **No probado por el usuario.**

## 39. Sesión 2026-10-25 — Aportes de seguridad social y parafiscales en el costo de nómina

Pedido: sumar al costo de nómina los aportes del empleador.

**Migración `079_aportes_costo_nomina.sql`** (aplicada en local, **pendiente en producción, va después
de la 078**, idempotente, sin IDs):
- `factor_costo_nomina.categoria` pasa a `ENUM('prestacion','aporte')` y gana `exonerable`.
- Aportes: salud 8,5 % · pensión 12 % · ARL 0,522 % (respaldo) · caja 4 % · ICBF 3 % · SENA 2 %.
  Salud, ICBF y SENA llevan `exonerable = 1` (art. 114-1 E.T.: no se pagan por quien gana menos de
  10 SMMLV). **Si la empresa no aplica la exoneración**:
  `UPDATE factor_costo_nomina SET exonerable = 0 WHERE codigo IN ('salud','icbf','sena');`
- Tabla `salario_minimo` (SMMLV por año: 2024 $ 1.300.000, 2025 $ 1.423.500, 2026 $ 1.750.905).
  **Cada enero hay que insertar el del año nuevo**; si falta, se usa el último cargado. Sin ninguno,
  no se exonera nada (estimación conservadora).

**Cálculo** (`domain/asistencia/costoNomina.js`):
- Base de los aportes = IBC: el salario más lo que los bonos (no salariales) pasen del 40 % de la
  remuneración total (Ley 1393 de 2010, art. 30). Hoy ningún empleado supera ese 40 %.
- ARL: la `seguridad_social.tarifa_arl` de la afiliación ARL activa del empleado. Si falta o está fuera
  del rango legal 0,348-8,7 % (en local hay tarifas de 80 y 200, datos mal cargados) se usa la del factor.
- La exoneración se decide con el salario mensual del tramo contra 10 SMMLV del año del periodo.
- Prestaciones siguen sobre el salario básico. Total = nómina + prestaciones + aportes + bonos.
- Cada detalle trae `porcentaje_efectivo` (lo que de verdad pesó sobre su base en el mes).

**Home:** quinto valor "Aportes" (violeta; paleta azul/naranja/violeta/aqua validada en claro y oscuro,
adyacencias en el orden de apilado), en las barras apiladas de 12 meses, por campaña, en la tabla y el
CSV; fila de chips con cada aporte (los exonerados dicen "exonerado").

Verificado: `npm test` 218/218; en local octubre 2026 = nómina $ 774,9 M + prestaciones $ 169,2 M +
aportes $ 128,0 M (pensión $ 93 M, caja $ 31 M, ARL $ 4 M; salud/ICBF/SENA exonerados) + bonos
$ 92,7 M = $ 1.164,7 M. Capturas claro/oscuro sin errores. **No probado por el usuario.** Sin
auxilio de transporte todavía.

## 40. Sesión 2026-10-26 — Auxilio de transporte en el costo de nómina

Pedido: sumar el auxilio de transporte al costo de nómina.

**Migración `080_auxilio_transporte_costo_nomina.sql`** (aplicada en local, **pendiente en producción,
va después de la 079**, idempotente, sin IDs):
- `salario_minimo.auxilio_transporte`: 2024 $ 162.000, 2025 $ 200.000, 2026 $ 249.095. **Cada enero
  se actualiza junto con el SMMLV** (si falta el del año, se usa el último cargado).
- `factor_costo_nomina.incluye_auxilio = 1` en cesantías, intereses sobre cesantías y prima (el
  auxilio es base de esas tres, no de vacaciones).

**Cálculo** (`domain/asistencia/costoNomina.js`):
- Lo recibe quien tiene salario básico hasta 2 SMMLV del año del periodo (Ley 15 de 1959),
  prorrateado por los mismos días comerciales del tramo. Sin SMMLV o sin auxilio cargado, no se suma.
- No es base de aportes a seguridad social ni parafiscales.
- No se distingue el auxilio de conectividad del trabajo en casa (Ley 2088 de 2021): vale lo mismo.
- Total = nómina + auxilio + prestaciones + aportes + bonos. Nuevos campos `auxilio_transporte` y
  `empleados_con_auxilio` en el mes, el histórico, lo causado y por campaña.

**Home:** sexta tarjeta "Auxilio de transporte" (amarillo, al final de la pila; paleta de 5 validada
en claro y oscuro con las adyacencias del apilado), en barras de 12 meses, por campaña, tabla y CSV.
Las tarjetas comparan "vs <mes corto>" para que no se partan en dos líneas.

Verificado: `npm test` 221/221; en local octubre 2026 = nómina $ 774,9 M + auxilio $ 96,5 M (388
empleados) + prestaciones $ 186,2 M + aportes $ 128,0 M + bonos $ 92,7 M = $ 1.278,3 M. Capturas
claro/oscuro sin errores. **No probado por el usuario.**

## 41. Sesión 2026-10-26 — Monitor del empleado en vivo con AsisLock

Prueba del usuario en producción con un empleado de prueba y AsisLock. Encontró cuatro problemas:
1. Al loguearse, el contador corría pero el monitor no lo mostraba hasta recargar.
2. Igual con los cambios de estado: baño, break, etc.
3. Al recargar en break, el contador arrancaba desde cero.
4. En break, la etiqueta decía "En baño".

**Causas:**
- **Sin aviso al monitor:** el monitor solo se resincronizaba cada 60 s y al volver a la pestaña, y
  el backend no le avisaba. El aviso por socket existente (`notificarDirector`) iba solo a cuentas
  de `users` y a ninguna pantalla del empleado.
- **Contador de pausa mal calculado:** el contador de la pausa se armaba con
  `pausa_activa.minutosTranscurridos × 60`, y esos minutos vienen redondeados. Una pausa de 20 s
  daba 0 min, y por eso "desde cero". El contador principal tenía el mismo defecto (±30 s).
- **Etiquetas incompletas:** `TarjetaPausa` y "Equipo hoy" solo conocían baño y almuerzo.
  Cualquier otro tipo salía como "Baño", en la tarjeta, o como "Almuerzo", en Equipo hoy.

**Backend (sin migración):**
- `calcularJornada` devuelve `segundosTrabajados` exactos, `pausaActiva.segundosTranscurridos` /
  `desconexionActiva.segundosTranscurridos` y `cuentaTiempo`. Este último indica si el tiempo
  laborado suma en este instante: en curso y en **capacitación** sí, que cuenta como laborada
  aunque el estado sea `en_pausa`; en baño, break, almuerzo y desconectado, no.
  `/mi-jornada/hoy` los expone como `segundos_trabajados` y `cuenta_tiempo`. Hay 2 tests nuevos,
  223 en total.
- **Socket por ficha** (`index.js`): la pantalla emite `asistencia:suscribir` con su JWT. El
  servidor lo verifica y la une a la sala `asistencia:<users_company_id>` (dentro de
  `payload.user`). Así sirve igual para cuentas de `users` y de `cuenta_empleado`, cuyos ids pueden
  coincidir. `global.emitirAsistencia(ficha, evento, datos)`.
- **Aviso en cada cambio de jornada:** `notificacionService.notificarCambioJornada` reemplaza a
  `notificarDirector` en `asislockService` y `marcajeService`. Emite `asistencia:mi-jornada` a la
  ficha del empleado y `asistencia:equipo` a la de su jefe de área (`equipoRepo.jefeAreaDe`), y
  luego el aviso viejo al director. Solo avisa: cada pantalla vuelve a pedir su estado a la API.

**Frontend:**
- `src/utils/socketAsistencia.js`: un socket compartido que se suscribe con el token al conectar
  y al reconectar.
- `useJornada`:
  - recarga al recibir `asistencia:mi-jornada`;
  - el contador principal parte de `segundos_trabajados` y suma mientras `cuenta_tiempo`;
  - el de la pausa se calcula desde `pausa_activa.desde`, con el reloj del servidor;
  - sin socket, la resincronización baja de 60 s a 15 s.
- `src/utils/pausasAsistencia.js` reúne etiqueta, ícono y color de baño, break, almuerzo y
  capacitación:
  - `TarjetaPausa` dice "En break", "En capacitación", etc.;
  - en capacitación aclara que cuenta como laborada.
- `EquipoAsistencia`:
  - se recarga con `asistencia:equipo`;
  - la tarjeta "En pausa" suma break y capacitación;
  - el badge muestra el estado real.
- `ContadorJornada` muestra "Break hoy" y "Capacitación".
- La tabla "Registros de AsisLock" de la trazabilidad tiene la columna "Estado en AsisLock" y
  etiquetas para las acciones de pausa (`pausa_*`, `fin_pausa`, `entrada_extra`, `fin_extra`) y
  sus motivos (`ya_en_pausa`, `desconectado`, `en_hora_extra`, `empleado_no_encontrado`).

**Verificado en local:** backend con una `ASISLOCK_API_KEY` de prueba pasada por variable de
entorno, sin tocar `.env`, y envíos simulados para el empleado del seed. En Chrome, sin recargar,
el monitor pasó de "Sin iniciar" a "En turno", luego a "En break", "En baño" al instante,
"En capacitación" y de vuelta a "En turno". Al recargar en baño a 0:41 siguió en 0:44. La
trazabilidad lista cada estado. `npm test` 223/223 y `npm run test:e2e` 127/127. Los datos de la
prueba se borraron.

**Para producción:** solo código, backend + frontend con `npm run build`. El socket conecta a la
URL de `VITE_API_BASE_URL` sin `/api`. Si nginx publica la API por un proxy que solo reenvía
`/api`, también debe reenviar `/socket.io/` con `Upgrade`. Si no, el monitor igual se actualiza,
pero cada 15 s en vez de al instante.

**Ajuste del mismo día: el reloj grande es el tiempo en jornada.** El usuario vio que al volver
del break el contador "empezaba de cero". No se perdía tiempo. El reloj mostraba el tiempo
**laborado**, que descuenta el break, y en una prueba corta, con entrada y break enseguida, eso es
casi cero. Lo que se pidió es que el reloj siga corriendo desde la entrada y que al final del día
muestre las horas de la jornada, con el tiempo de cada estado aparte.

- **Backend:** `calcularJornada` devuelve `segundosEnJornada`, el tiempo desde la entrada hasta la
  salida o hasta ahora, con pausas y desconexión incluidas, y `/mi-jornada/hoy` lo expone como
  `segundos_en_jornada`. Hay 1 test nuevo, 224 en total.
- **Frontend:**
  - el reloj de `ContadorJornada` dice "TIEMPO EN JORNADA" y corre mientras la jornada está
    abierta, también en pausa;
  - el desglose muestra "Laborado" (lo que cuenta para nómina, sin cambios), baño, break,
    almuerzo, capacitación y "Desconectado" si lo hubo.
- **Verificado en local:** entrada hace 30 min y 10 min de break. El reloj muestra 0:30, Laborado
  20 min y Break 10 min.

## 42. Sesión 2026-10-26 — Desconexión de AsisLock: la jornada corre hasta la hora de salida

Regla pedida por el usuario: si el empleado se desconecta de AsisLock y no vuelve, el contador de
la jornada sigue hasta su hora de salida. La traza debe decir a qué hora se desconectó y cuánto
tiempo de la jornada estuvo sin conexión.

**Antes:**
- En vivo, el reloj seguía corriendo sin límite, también pasada la hora de salida.
- El cierre del día ponía la salida **en el logout**, así que el tramo entre el logout y la hora
  de salida desaparecía de la jornada.

**Ahora (sin migración):**
- **Con horario:** `calcularJornada` corre la jornada hasta la hora de salida programada si hay
  una desconexión abierta, sin reconexión ni salida, y ahí la detiene. Todo el tramo desde el
  logout es **desconectado**: no laborado, `minutosDesconexion`, y no genera hora extra. Expone
  `cuentaJornada`, que es `cuenta_jornada` en `/mi-jornada/hoy`, para que el monitor sepa cuándo
  parar el reloj.
- **Sin horario:** no hay hasta dónde llevarla, así que la jornada se detiene en la desconexión,
  igual que antes en el cierre.
- **Cierre del día** (`cierreService.normalizarJornada`): con una desconexión abierta, la salida
  va a la hora de salida programada si es posterior al logout. Lleva origen `asislock`, así que no
  levanta `sin_marcar_salida`, y la nota "desconectado de AsisLock sin reconexión hasta la hora de
  salida". Sin horario, va en el logout, como antes. El laborado no cambia, porque el tramo nuevo
  es todo desconexión.
- **Frontend:**
  - el aviso de Mi jornada explica que la jornada sigue hasta la hora de salida como tiempo
    desconectado, o que queda detenida si no hay horario;
  - el reloj se detiene con `cuenta_jornada`;
  - la trazabilidad suma la tarjeta "Desconectado de AsisLock". La fila de la desconexión ya
    mostraba su duración hasta la salida.
- **Pruebas:** 2 tests nuevos, 226 en total. `test:e2e` sigue en 127/127.
- **Verificado en local** con un horario de prueba de 11:50 a 12:28:
  - entrada a las 11:51 y logout a las 12:05;
  - el monitor siguió corriendo, se detuvo en 0:36:32 a las 12:28 y siguió así al recargar,
    con 23 min desconectado;
  - el cierre puso la salida a las 12:28 con la nota, y la traza quedó como entrada, desconexión
    de 23 min y salida.

## 43. Sesión 2026-10-26 — Pantallas de monitoreo en vivo: jefes y financiera

Pedido del usuario: que el cambio de pantalla según el estado (§41) también llegue a quienes
monitorean, es decir a los jefes de personal y al "admin o financiera". Aclaración del usuario:
**el admin de los módulos de asistencia y RRHH es financiera**, no el `admin` del sistema (que
administra los otros módulos).

**Backend (sin migración):**
- Al suscribirse, una sesión de `users` con rol `financiera` entra además a la sala
  `asistencia:monitores` (`ROLES_MONITOR_ASISTENCIA` en `index.js`; las cuentas de empleado y el
  `admin` del sistema no entran).
- `notificarCambioJornada` emite ahí `asistencia:monitor` `{ tipo, usersCompanyId }`, además del
  aviso de siempre al jefe de área, `asistencia:equipo`, que solo llega a la sala de su ficha.
  El equipo es de reportes directos (`jefe_area_id`), así que no hay cadena de jefes que avisar.

**Frontend:** `escucharCambiosEmpleados(handler, esperaMs)` en `socketAsistencia.js` escucha los
dos avisos y puede agrupar una ráfaga en una sola llamada.
- **Equipo hoy** (jefe): ya se actualizaba desde §41.
- **Trazabilidad de un empleado** (`TrazabilidadEmpleado`, la del jefe y la de financiera): se
  recarga sin spinner cuando el aviso es de ese empleado. El CSV ahora nombra break y
  capacitación.
- **Calendario mensual del equipo** (jefe) y **asistencia mensual** (financiera): solo en el mes
  en curso, recargan en silencio con los avisos agrupados cada 5 s. Una recarga fallida deja la
  tabla que ya se veía.
- **Home de financiera:** sigue con su refresco de 2 min. Muestra montos del mes, no estados
  en vivo.
- **Cambio de sesión sin recargar la página** (logout y login de otra persona): el socket
  compartido se reconecta al notar otro token, para no quedarse en las salas de la sesión
  anterior.

**Verificado en local:**
- Con tres sesiones suscritas a la vez y un cambio de AsisLock de `empleado1`, el jefe
  (9000000001) recibió `asistencia:equipo`, la sesión financiera recibió `asistencia:monitor` y
  `empleado2` no recibió nada.
- En Chrome, con el jefe en la trazabilidad de `empleado1`, el break apareció sin recargar.
- El calendario mensual del jefe volvió a pedir el resumen tras cada cambio.
- Pruebas: `npm test` 226/226, `test:e2e` 127/127. Los datos de prueba se borraron.
- Tras la aclaración de que "admin" es financiera, la sala de monitores quedó solo para
  `financiera`. Se repitió la prueba con cuatro sesiones (jefe, financiera, `admin` y `empleado2`)
  y un Conectado y un Break de `empleado1`: el jefe recibió `asistencia:equipo`, financiera
  `asistencia:monitor`, y el `admin` y `empleado2`, nada. `npm test` 226/226.

**Lo que no cambió:** los permisos de las pantallas. `isFinanciera` e `isRecursosHumanos`
(`middleware/auth.js`) siguen dejando pasar al `admin` del sistema, que todavía puede abrir lo de
financiera, aunque ya no recibe los avisos en vivo. Quitarle ese acceso es una decisión pendiente
del usuario: confirmar antes que nadie de sistemas lo necesite para soporte. El rol `recursosHumanos`
también administra RRHH, pero no ve lo exclusivo de financiera: el Home, los costos, las horas
extras por campaña y la trazabilidad de todos.

### Commits y despliegue de §41-§43

| Cambio | Backend | Frontend |
|---|---|---|
| §41 monitor del empleado en vivo | `11700dc` | `005f8a7` |
| §41 ajuste: reloj de tiempo en jornada | `cf42ebf` | `c050625` |
| §42 desconexión hasta la salida + §43 monitoreo en vivo | `5bf012d` | `6036bba` |

Todo en `sebas-branch`; el usuario hace el merge. **Sin migración.** Para producción:
1. Backend: `git pull` y `pm2 restart gestor-backend`.
2. Frontend: `git pull` y `npm install && npm run build`, sin excepción.
3. **Verificar el websocket por nginx.** Si nginx publica la API por un proxy de `/api`, debe
   reenviar también `/socket.io/` con los encabezados `Upgrade` y `Connection`. Para comprobarlo:
   en las herramientas del navegador, pestaña Red/WS, debe aparecer una conexión a `/socket.io/`
   con estado 101. Sin eso todo sigue funcionando, pero las pantallas se ponen al día cada 15 s
   en vez de al instante.
4. Prueba sugerida en producción: con el empleado de prueba, cambiar de estado en AsisLock
   mientras su jefe tiene abierta su trazabilidad y financiera la asistencia mensual. Ambas
   deben cambiar sin recargar. Luego desconectarlo de AsisLock en un día con horario: su reloj
   debe seguir hasta la hora de salida y detenerse ahí.

**Pendientes que deja esta tanda:**
- Decidir si el `admin` del sistema pierde el acceso a RRHH y asistencia (ver arriba).
- El Home de financiera no está en vivo: sigue con su refresco de 2 min, por diseño.
- Avisos agrupados de 5 s en las vistas mensuales: con mucha concurrencia, como el cambio de turno
  de cientos de agentes, cada pantalla abierta recarga el resumen del mes cada 5 s. Si pesa en
  producción, subir la espera o recargar solo la fila del empleado del aviso.

## 44. Sesión 2026-10-27 — Quién gestiona la asistencia cuando el jefe de área no usa el sistema

**Origen:** el HeadCount de RRHH (`Descargas/HeadCount.xlsx`, `claude/modulo recursoshumanos.md` §41)
pone a **German Stiven Arias Rojas**, dueño de la empresa, como jefe de área de 50 personas y jefe
inmediato de 8 directores. No tiene contrato ni cuenta: se le creó una ficha mínima (nombre y cédula
`0123456789`) para que figure como jefe. Como en asistencia el jefe de área es quien asigna horarios y
aprueba horas extra (§16, §23), su equipo quedaba sin nadie que lo gestionara.

**Decisión del negocio:**
- a sus directores (los que lo tienen como jefe inmediato) los gestiona **Geraldin Cruz Ortiz**
  (directora financiera, CC 1233489011), incluida ella misma;
- al resto, su **jefe inmediato** (ej. tecnología → David Lopez; workforce → Manuel Andres Quintero
  Barbosa, que reemplazó a Miguel Angel Bautista);
- en la ficha, en RRHH y en los reportes el jefe de área **sigue siendo German**.

**Migración `082_contrato_gestor_asistencia.sql`** (**aplicada en producción el 2026-10-27**, sin
dependencias): `contrato.gestor_asistencia_id` (FK a `users_company`, `ON DELETE SET NULL`). NULL = lo
gestiona el jefe de área, que es el caso de todos los demás empleados.

**Código:** `equipoRepository.js` calcula todo con `COALESCE(c.gestor_asistencia_id, c.jefe_area_id)`:
equipo, `canDirigirEquipo`, `assertEmpleadoACargo`, asignación masiva de horarios, horas extra, avisos en
vivo (`jefeAreaDe` devuelve ahora al gestor) y el reporte de horas extras del jefe
(`reporteHorasExtraRepository`). Lo que **muestra** el jefe de área (`empleadoRepository`) no cambió.

**Quién lo llena:** `node scripts/headcountRRHH.js sincronizar` (§41 de RRHH). No hay campo en el formulario
de RRHH: si entra alguien nuevo con German como jefe de área, hay que volver a correr el script o llenarlo
por SQL.

**Verificado en local:** German no gestiona a nadie; Geraldin, 16 personas (los 8 directores, ella incluida,
Manuel y los 7 de los que es jefe inmediata); Manuel, los 3 de workforce; David Lopez, 9. `npm test`
226/226; `npm run test:e2e` 127/127 (con el servidor levantado aparte y `E2E_BASE`: el arranque propio
de la prueba pasó los 10 s de espera).

**Despliegue a producción** (hecho el 2026-10-27, en este orden):
1. Migración `082`.
2. Deploy del backend (`equipoRepository.js`, `reporteHorasExtraRepository.js`, `scripts/headcountRRHH.js`)
   y `pm2 restart gestor-backend`.
3. Cargar `PersonalPend_para_cargar.xlsx` por RRHH → "Cargar Excel" (generado con
   `node scripts/headcountRRHH.js excel`), revisando antes la previsualización.
4. `node scripts/headcountRRHH.js sincronizar <HeadCount.xlsx>`, revisar y repetir con `--aplicar`.

**Desplegado el 2026-10-27** (backend `e74c966`, mergeado a `main` como `87f79b5`; sin cambios de
frontend). Se corrieron la `082`, el pull con `pm2 restart` y la carga del Excel. `sincronizar` dio en
producción exactamente lo mismo que en local: ficha de German creada, 394 contratos completados (42 jefes
inmediatos, 53 jefes de área, 52 directores, 389 analistas, 53 gestores) y 7 retiros. La segunda corrida
no encontró nada pendiente. El HeadCount se copió por `scp` a `/root/` solo para correr el script y se
borró después (confirmado el 2026-10-27).

**Pendiente:**
- Revisar en pantalla: Geraldin (Asistencia → Equipo) debe ver 16 personas y Manuel, 3.
- Si se vuelve a contratar a alguien con German como jefe de área, hay que llenar su
  `gestor_asistencia_id` a mano o volver a correr el script.

## 45. Sesión 2026-10-27 — Horarios por centro de costo

**Problema:** cada jefe de área crea los horarios de su equipo (salvo el de German, §44), pero su
equipo mezcla centros de costo con horarios distintos. Kevin Buitrago (Claro T&T) tiene 133 personas:
CBAT OUTBOUND 70, CBAT WHATSAPP 33, CBAT INBOUND 30. Mayra Barbosa tiene unos 14 centros en Hogar,
Móvil y Pymes. La pantalla de horarios mostraba al equipo como una sola lista por nombre.

**Qué se hizo:**
- **Migración 083**: `horario_plantilla.centro_costo_id`, que es NULL para una plantilla general y
  tiene FK a `centro_costo` con `ON DELETE SET NULL`. Una plantilla puede marcar el centro de costo al
  que aplica. Es una **sugerencia, no una restricción**: el servidor deja asignar cualquier plantilla
  del jefe a cualquier persona de su equipo, para los casos individuales.
- **Backend:**
  - `equipoRepository.listaEmpleadosACargo` devuelve `campania`, `centro_costo_id` y `centro_costo`,
    y `GET /equipo` los expone.
  - `horarioPlantillaRepository.findPorDueno` trae el nombre del centro y ordena por centro, con las
    generales al final.
  - Crear y editar una plantilla aceptan `centro_costo_id`: `null` la vuelve general y si se omite
    no se toca. `horarioService.centroCostoValido` revisa que el centro exista
    (`ReglaAsistenciaError` si no).
  - `asignarMasivo` no cambió: sigue validando con `subordinadosDe`.
- **Frontend (`GestionHorarios.jsx`):**
  - **Grilla semanal:** filtro por centro de costo, con conteo. Los empleados salen agrupados por
    centro, con una fila de encabezado (centro · campaña · personas).
  - **Panel de plantillas:** cada plantilla muestra su centro o "General". Con un centro filtrado
    se ven las de ese centro más las generales, y una plantilla nueva nace para ese centro.
  - **Modal de plantilla:** selector "Centro de costo" con los centros del equipo y "General".
  - **Modal "Asignar horario":**
    - Selector de centro de costo; abre con el centro filtrado en la grilla. Cambiarlo limpia la
      selección.
    - Las plantillas salen agrupadas: primero las de ese centro, luego las generales y al final las de
      otros centros.
    - "Seleccionar todo <centro> (n)", y con varios centros a la vista, un "seleccionar todo" por
      centro.
    - También se puede marcar a cada persona por separado.
  - **Celda individual:** para darle a un agente un horario distinto al de su centro, se pulsa su
    celda. Las plantillas de su centro salen primero. La asignación es un upsert por
    `(users_company_id, fecha)`, así que pisa la masiva de ese día.

**Verificado en local:**
- Con el equipo de Kevin se probó crear una plantilla para CBAT OUTBOUND, renombrarla sin perder el
  centro, volverla general y rechazar un centro inexistente.
- `npm test` 226/226, `npm run test:e2e` 127/127, `npm run build` y eslint del frontend limpios.

**Despliegue:**
1. Migración `083`. No tiene dependencias, no compara texto y corre una sola vez.
2. Backend: pull y `pm2 restart gestor-backend`.
3. Frontend: pull, `npm install && npm run build`.

El código sin la 083 falla al listar plantillas (`p.centro_costo_id` no existe), así que **la migración va
antes del backend**.

## 46. Sesión 2026-10-27 — El turno y su centro de costo, visibles para el agente y para financiera

**Objetivo:** que el agente y financiera vean qué turno tiene cada persona, con el nombre de la plantilla
(que ahora se define por centro de costo, §45), y no solo las horas. Sin migración.

**Backend:**
- `horarioAsignadoRepository`: `findByEmpleadoYFecha` y `findRango` traen `plantilla` (nombre de la
  plantilla, `LEFT JOIN`; NULL si se asignó sin plantilla). Nuevo `findRangoPorEmpleados`, que trae
  los horarios de muchas personas en una consulta.
- `empleadoRepository.findActivo` y `findActivosPorCampania` traen `centro_costo_id` y `centro_costo`.
- **`GET /mi-horario` cambia de forma:** antes devolvía un arreglo y ahora devuelve
  `{ campania, centro_costo, horarios }`. Se ajustaron sus dos consumidores, `MiHorario.jsx` y
  `MiTrazabilidad.jsx`. **Hay que desplegar el backend y el frontend juntos.**
- `GET /mi-jornada/hoy`: `horario.plantilla`.
- Financiera:
  - La trazabilidad (`/financiera/empleados/:id/jornada/:fecha/trazabilidad`) trae
    `empleado.centro_costo` y `horario.plantilla`.
  - El detalle de campaña de `/financiera/resumen-mensual` trae por empleado `centro_costo`, `turnos`
    (los turnos del mes, día a día) y `turno`, que es el último turno del mes sin contar descansos.

**Frontend:**
- **Agente:**
  - **Mi horario:** el centro de costo y la campaña en el subtítulo, y el nombre del turno hoy, en
    cada día de la semana y en el tooltip del mes.
  - **Mi jornada:** "Turno Outbound 7-4 · 7:00 a. m. – 4:00 p. m.".
- **Trazabilidad del empleado** (la de financiera y la del jefe): una línea "Turno programado: …"
  y el centro de costo en el subtítulo, este solo en la de financiera.
- **Financiera → asistencia mensual → detalle de campaña:**
  - Filtro por centro de costo y columna "Centro de costo · turno".
  - El turno de cada día en el tooltip del calendario.
  - Centro de costo y turno en el CSV.

**Verificado en local:**
- Con un turno de prueba "PRUEBA Outbound 7-4", asignado a un agente de CBAT OUTBOUND del equipo de
  Kevin y borrado después:
  - `miHorario` devolvió CBAT OUTBOUND · T&T con la plantilla;
  - `estadoDeHoy` trajo `horario.plantilla`;
  - la trazabilidad de financiera trajo el centro y el turno;
  - el resumen mensual de T&T (142 empleados) trajo el centro y el turno del agente.
- `npm test` 226/226, e2e 127/127, y el build y eslint del frontend limpios.

## 47. Sesión 2026-10-27 — Asistencia en vivo para financiera

**Pedido:** que financiera vea en vivo la jornada de hoy de cada empleado, además del histórico. Antes solo
tenía el histórico: el reporte mensual y la trazabilidad de cada persona. El tablero en vivo era solo el
"Equipo hoy" del jefe, y solo con su propio equipo.

**Backend (sin migración):**
- `GET /financiera/en-vivo?campania_id=` (`isFinanciera`): el estado de hoy de todos los empleados
  activos, o de una campaña. Devuelve lo mismo que `GET /equipo` más `jefe_area`.
- `equipoService.estadoEnVivo(empleados)` es la función que comparten "Equipo hoy" y financiera. Cada
  persona trae campaña, centro de costo, jefe de área y `turno` de hoy: plantilla, horas y descanso.
- **Cálculo en lote:** `jornadaCalculo.calcularEstadosDelDia(ids, fecha, ahora)` trae jornadas,
  eventos, horarios, horas extra y parámetros con una consulta cada uno, y llama a la misma
  `calcularJornada` por persona. Antes eran unas cinco consultas por persona. Repositorios nuevos:
  `jornadaRepository.findPorFechaVarios`, `jornadaEventoRepository.findByJornadas` y
  `horaExtraRepository.findAprobadasPorEmpleadosYFecha`. "Equipo hoy" del jefe también pasó a este
  camino.

**Frontend:**
- `EquipoAsistencia.jsx` sirve para los dos. Con la prop `financiera` es "Asistencia en vivo", en la
  ruta `/recursos-humanos/asistencia-en-vivo`, y aparece en el menú de financiera como "Asistencia
  en vivo".
- **Filtros:** campaña (solo financiera) y centro de costo (los dos). Los KPI y las pestañas cuentan
  lo filtrado.
- **Columna "Centro de costo · turno":** el turno de hoy y, para financiera, la campaña y el jefe de
  área.
- **Avisos en vivo:**
  - financiera escucha la sala de monitores (§43) y agrupa los avisos que llegan dentro de 3 s en una
    sola recarga;
  - el jefe sigue con `asistencia:equipo`;
  - los dos sondean cada 30 s.
- **Histórico:**
  - el botón "Histórico mensual" abre el reporte de asistencia en la campaña elegida;
  - el ícono de cada fila abre la trazabilidad. Esta muestra la jornada de hoy en vivo y se navega día
    a día hacia atrás. Desde ahí, "Volver a asistencia en vivo" regresa al tablero (`?origen=en-vivo`).
- El CSV suma campaña, centro de costo, jefe de área y turno.

**Verificado en local:**
- Toda la empresa (458 personas) cargó en 39 ms. El equipo de Kevin (133) cargó en 5 ms.
- En los tres días con más jornadas de la BD local, el cálculo en lote dio exactamente el mismo objeto
  de estado que el cálculo por persona: 0 diferencias.
- Sin token, el endpoint responde 401.
- `npm test` 226/226, e2e 127/127 (cubre `GET /equipo` por el camino nuevo) y build del frontend.
- **No se revisó en el navegador.**

## 48. Estado de §45-§47: commits y despliegue (2026-10-28)

**Commits en `sebas-branch`, ya pusheados; el usuario hace el merge:**

| Repo | Commit | Contenido |
|---|---|---|
| backend | `5c0dd30` | §45: migración 083, plantillas por centro de costo, `centro_costo_id` en crear/editar plantilla, equipo con campaña y centro |
| frontend | `aea0d69` | §45: `GestionHorarios.jsx` agrupado y filtrado por centro, "Seleccionar todo" por centro, selector de centro en la plantilla |
| backend | `4da7fee` | §46-§47: plantilla en los horarios, nueva forma de `/mi-horario`, centro y turno en financiera, `GET /financiera/en-vivo`, cálculo en lote `calcularEstadosDelDia` |
| frontend | `1da8c4d` | §46-§47: Mi horario, Mi jornada, trazabilidades, reporte mensual con centro y turno, pantalla "Asistencia en vivo" de financiera |

**Despliegue a producción, en este orden y en la misma ventana:**
1. Migración **083** (copia en `Descargas 83_horario_plantilla_centro_costo.sql`). Sin la 083 el backend
   nuevo falla al listar plantillas (`p.centro_costo_id` no existe).
2. Backend: pull + `pm2 restart gestor-backend`.
3. Frontend: pull + `npm install && npm run build`. **Va junto con el backend:** `/mi-horario` cambió
   de arreglo a objeto, así que con un solo lado nuevo "Mi horario" y "Mi trazabilidad" dejan de cargar.

**Pendiente después del despliegue:**
- Revisión en el navegador, que no se hizo en local: "Asistencia en vivo" con una cuenta de
  financiera, "Horarios del equipo" con un jefe (filtro y "Seleccionar todo" por centro) y "Mi horario"
  con un agente.
- Que los jefes creen sus plantillas por centro de costo: las existentes quedan como generales
  (`centro_costo_id` NULL) hasta que alguien les asigne un centro.
- Geraldin Cruz Ortiz debería ver 16 personas en su equipo y Manuel Quintero 3 (§44).

## 49. Sesión 2026-10-28/29 — Malla de octubre y coordinadores de los jefes de área

**Origen:** Kevin Buitrago filtraba "Horarios del equipo" por CBAT OUTBOUND y no veía a todos los de la
malla de octubre (`Descargas/Mallas1.xlsx`, hoja `tab_mallas_turnos_mes`: un registro por persona y día del
1 al 30, con `Entrada_Final`/`Salida_Final`/`Almuerzo_Final` y `Novedad`).

**Diagnóstico (el filtro está bien: usa el `centro_costo_id` del contrato):**
- La campaña T&T usa solo CBAT INBOUND, CBAT OUTBOUND y CBAT WHATSAPP. Los 30 + 70 + 34 que ve Kevin
  en producción son todos sus agentes.
- Kevin no ve a sus coordinadores (ADMINISTRATIVO CB) porque el HeadCount les pone como **jefe de área a
  Nelson Acero**, así que los gestiona él. Con Mayra Barbosa pasa lo mismo: su jefe de área es Andrés Nuncira.
- 58 personas de la malla tienen en el Gestor otro centro de costo que el del Excel (sobre todo líderes en
  ADMINISTRATIVO CB que la malla pone en el centro operativo). Sin corregir: decisión pendiente de RRHH.
- 29 de los 70 de CBAT OUTBOUND de Kevin no tienen malla en octubre: confirmar con RRHH si siguen activos.

**Regla del negocio confirmada:** el jefe de área gestiona a todos los que tiene a cargo, incluidos los
coordinadores, en todas las campañas.

**Coordinadores → su jefe (SQL, sin migración ni código):** `gestor_asistencia_id` = Kevin (9 contratos) o
Mayra (12) para quien les reporta directo (`jefe_inmediato_id`) y tiene otro jefe de área. No cambia
`jefe_area_id`. Archivo `Descargas/gestor_coordinadores_kevin_mayra.sql`, fuera del repo (por cédula, en
transacción, solo contratos activos sin gestor; idempotente). En local dio Kevin 133 → 142, Mayra 171 → 183,
Nelson 24 → 15 y Andrés 68 → 56; se revirtió en local a pedido del usuario y **no está aplicado en ningún
lado**. `headcountRRHH.js sincronizar` no lo pisa, pero tampoco lo calcula para un coordinador nuevo.

**Horarios del 24 al 30 de octubre desde la malla:** `Descargas/horarios_malla_24_30_oct.sql`, fuera del
repo porque trae cédulas. Tabla temporal + `INSERT … SELECT … ON DUPLICATE KEY UPDATE` sobre
`(users_company_id, fecha)`, así que **reemplaza** el horario ya asignado. Cruza por cédula con `BINARY`
(collation de producción) y solo fichas con contrato activo. Reglas de la malla:
- Entrada a las 00:00 (12 a. m.) = **día libre** (`es_descanso = 1`), igual que `Libre`.
- INC, VACACIONES, RETIRO y SUSPENSION = descanso con la novedad en `notas`.
- **05:00–13:00 es intencional:** es el horario provisional que la malla les pone a los ingresos nuevos para
  que al jefe le salte la alerta y lo cambie. Se carga tal cual, con la nota `PROVISIONAL: …` (31 días, 6
  personas). Del 24 al 28 les va a salir llegada tarde hasta que el jefe corrija esos días.
- 4 turnos con la salida antes de la entrada (07:00–02:30, etc.) se tomaron como error de 12 h y se les
  sumaron 12 h a la salida. El sistema no maneja turnos que cruzan la medianoche.
- La malla no trae el 31. Una persona de la malla no tiene ficha en el Gestor.

**Aplicado en local** (2026-10-29): 1.614 horarios de 232 personas, 310 descansos, 31 provisionales. El
`recalcularJornadas` no tuvo qué recalcular: la BD local no tiene jornadas reales después del 21.

**Para producción:**
1. `horarios_malla_24_30_oct.sql` y luego
   `node scripts/recalcularJornadas.js --desde=2026-10-24 --hasta=2026-10-31` (del 24 al 28 hay jornadas
   cerradas sin horario).
2. `gestor_coordinadores_kevin_mayra.sql`, cuando el usuario lo decida.

**Lo que trae la malla (revisado el 2026-10-29, en producción ya cargada):** `Mallas1.xlsx` es una copia,
sin filtros, de la tabla `tab_mallas_turnos_mes` de la base `db_asistencia` (Power Query por ODBC, DSN
`wf`). Trae de 227 a 241 personas por día (de 228 a 233 del 24 al 30) contra unas 400 fichas activas en
RRHH: 252 personas distintas, de las que 19 solo tienen turnos hasta el 9 o el 16 (retiros) y el SQL
cargó 233. Están todos los centros de costo, pero incompletos. Ejemplo: Carla Molina (ingreso 26 ago) y
Carlos Morales (11 sep), de CBAT y a cargo de Kevin, están activos en RRHH pero no aparecen en la malla.
A quien no tiene malla en `db_asistencia` no le llega horario: hay que cargárselo allá y volver a exportar,
o que el jefe se lo asigne en Gestión de horarios. Diagnóstico de solo lectura:
`Descargas/diagnostico_sin_horario_hoy.sql`, fuera del repo (activos sin horario hoy, por gestor y centro).
La malla **no trae tolerancia**: los 5 minutos que cargó el SQL eran el valor por defecto del módulo (§52).

---

## 50. Sesión 2026-10-29 — Solicitudes de cambio de turno (084)

**Qué pidió el negocio:** los coordinadores le envían al jefe solicitudes de cambio de turno de cualquier
empleado. El jefe las aprueba o las rechaza, y a cada parte le llega el aviso.

**Reglas acordadas con el usuario:**
- **Dos tipos.** *Cambio de horario*: un empleado pasa a otro turno en uno o varios días, máximo 31 por
  solicitud. El turno nuevo puede ser una plantilla del jefe, horas a mano o descanso. *Intercambio*: dos
  empleados cambian su turno en una fecha. Los dos deben tener turno ese día, turnos distintos y el mismo
  jefe.
- **Quién pide:** el coordinador, es decir, quien es `jefe_inmediato_id` de algún contrato activo. También
  puede pedir quien gestiona un equipo. Puede pedir por **cualquier** empleado activo, no solo por los suyos.
  No hay rol nuevo: lo resuelve `canSolicitarCambioTurno` (`middleware/auth.js`) en cada petición.
- **Quién aprueba:** el gestor de asistencia del empleado, `COALESCE(gestor_asistencia_id, jefe_area_id)`
  (§44). Queda fijado en la solicitud como `aprobador_users_company_id`. Si el empleado no tiene gestor, no
  se puede pedir.
- **El motivo es obligatorio al pedir** y el **motivo de rechazo es obligatorio al rechazar**. Al aprobar
  se puede dejar un comentario opcional.
- **Al aprobar, el horario se aplica solo.** Se escribe en `horario_asignado` en lote, con la nota
  `Cambio de turno #id`. Cada día guarda una foto del turno anterior (`anterior_*`) para mostrar el antes y
  el después. No se aprueba si algún día ya pasó.
- No se pueden pedir fechas pasadas. No se puede pedir sobre un empleado y una fecha que ya tienen una
  solicitud pendiente (409).
- **Avisos** (tabla `notificacion_asistencia`): al pedir, al jefe y a financiera; al resolver, al
  coordinador y a financiera, más un aviso a cada empleado afectado si se aprueba. Van en vivo por
  `asistencia:notificacion` a la sala de la ficha, y a `asistencia:monitores` si hay un `users.id` de
  financiera. Si el cambio aprobado toca el día de hoy, también se llama a `notificarCambioJornada`.

**Migración 084** (`084_solicitud_cambio_turno.sql`), idempotente y sin dependencias:
- `solicitud_cambio_turno`: cabecera, estado y quién pidió, aprueba y resolvió, con la ficha y con la
  cuenta (`autorDe`).
- `solicitud_cambio_turno_dia`: un registro por empleado y día, con el turno nuevo y la foto del anterior.
- `notificacion_asistencia`: el destinatario es una ficha (`users_company_id`) o un `users.id` (financiera,
  que no tiene ficha).

**Backend** (cuatro capas):
- `domain/asistencia/cambioTurno.js`: puro, con 14 pruebas.
- `solicitudCambioTurnoRepository` y `notificacionAsistenciaRepository`.
- `equipoRepository`: `esJefeInmediato`, `gestoresDe`, `empleadosActivosConGestor`.
- `cambioTurnoService` y `notificacionAsistenciaService`.
- `cambioTurnoController` y tres métodos nuevos en `alertaController` para las notificaciones.

**Rutas** (`/api/asistencia`):

| Ruta | Quién |
|---|---|
| `GET /mis-notificaciones`, `POST /mis-notificaciones/leidas`, `POST /mis-notificaciones/:id/leida` | cualquiera del portal |
| `GET /cambios-turno/permisos` | cualquiera del portal → `{ puede_solicitar, puede_aprobar }` |
| `GET /cambios-turno/empleados\|plantillas\|horarios\|mias`, `POST /cambios-turno` | `canSolicitarCambioTurno` |
| `GET /cambios-turno/bandeja`, `PUT /cambios-turno/:id/aprobar\|rechazar` | `canDirigirEquipo`; la ajena da 404 |
| `GET /financiera/cambios-turno` | `isFinanciera`, solo lectura |

**Frontend** (`sebas-branch`):
- `src/components/asistencia/CambiosTurno.jsx`. Para el coordinador: modal con buscador por nombre o
  cédula, que muestra a qué jefe le llega la solicitud, y vista previa del turno actual → nuevo; pestaña
  "Mis solicitudes". Para el jefe: "Por aprobar", con aprobar (comentario opcional) o rechazar (motivo
  obligatorio). Para financiera (`financiera` prop): todas las solicitudes, solo lectura.
- Rutas `asistencia/cambios-turno`, `operaciones/cambios-turno` y `recursos-humanos/cambios-turno`.
- Menú: el portal la muestra si `getPermisos` lo permite, y al jefe con el contador de pendientes.
  Financiera la tiene en `NAV_FINANCIERA`.
- `CampanaAlertas` junta las alertas de traspasos con estas notificaciones, tiene "Marcar todas" y se
  recarga por socket. Clicar un aviso de cambio de turno lleva a la pantalla. **La campana de
  `RecursosHumanosLayout`, que era un botón muerto, ahora es `CampanaAlertas`.**

**Verificación (local):**
- `npm test`: 240/240.
- E2E de API: 38 checks, incluido el socket, con limpieza al final (script de la sesión, fuera del repo).
- Prueba en el navegador: un coordinador pidió un intercambio, al jefe le llegó por la campana con el
  contador del menú, lo rechazó con motivo y la tarjeta muestra el motivo. Los datos de prueba se borraron.

**Para producción:**
1. Aplicar la 084. No tiene dependencias y va **antes** del backend: sin las tablas, las rutas nuevas y la
   campana fallan.
2. Desplegar backend y frontend juntos. El frontend llama a `/mis-notificaciones` en todas las pantallas
   del portal y de financiera.
3. Para que los coordinadores vean la opción hace falta que sean `jefe_inmediato_id` de alguien en RRHH.
   Lo mismo que en §49: si la ficha no lo dice, el sistema no lo sabe.

**Pendiente:** el aviso al coordinador cuando su solicitud vence porque llegó la fecha sin respuesta. Hoy
queda pendiente y ya no se puede aprobar.

---

## 51. Sesión 2026-10-29 — Horas extra y cambios de turno: solicita el jefe, aprueba su director (085)

**Qué cambió el negocio** (corrige el flujo de §32 para horas extra y el de §50 para cambios de turno):
- Los **horarios** los siguen creando y asignando el jefe de operaciones. No cambia.
- **Horas extra:** ya no las pide el empleado. Las **solicita el jefe de operaciones** por su personal y
  las **aprueba el director**, que es el jefe del jefe de operaciones.
- **Cambio de turno:** lo **solicita el jefe de operaciones**, ya no el coordinador, y lo **aprueba el
  director**.

**Decisiones del usuario:**
- El coordinador deja de solicitar.
- Las horas extra pendientes que ya pidieron los empleados las sigue resolviendo el jefe.
- El director ve su bandeja y **la asistencia de todo su árbol**: la gente de sus jefes, no solo sus
  subordinados directos.

**La regla, sin roles nuevos:** solicita quien gestiona al empleado y aprueba quien gestiona a quien
solicita. "Quién gestiona" es `GESTOR = COALESCE(gestor_asistencia_id, jefe_area_id)`, como en §44. En
los datos reales ya funciona así:
- Kevin y Mayra (Jefe de Operaciones) tienen como gestor a Nelson Acero y a Andrés Nuncira (Director de
  Operaciones).
- Los directores tienen como gestora a Geraldin.

Si quien solicita no tiene gestor, o se gestiona a sí mismo (Geraldin), la solicitud se rechaza con 422
(`assertAprobador`, `domain/asistencia/aprobacionJerarquica.js`) para que no quede colgada.

**Migración 085** (`085_hora_extra_solicita_jefe.sql`), que requiere la 084:
- `hora_extra.solicitante_users_company_id`: el jefe que la pidió.
- `hora_extra.aprobador_users_company_id`: el director. Se fija al pedirla.
- `NULL` en las dos = flujo anterior: la resuelve quien gestiona al empleado, por eso las pendientes
  viejas siguen con su jefe.
- `notificacion_asistencia.hora_extra_id`: la campana también avisa de horas extra.
- No es idempotente: si se corre dos veces da error 1060 y no cambia nada.

**Backend:**
- `equipoRepository`: el árbol (CTE recursiva sobre `GESTOR`; con `UNION` termina aunque haya ciclos):
  - `idsDelArbol`;
  - `listaEmpleadosDelArbol`, con `directo` y el `jefe` de cada uno;
  - `esDelArbol`;
  - `ancestrosDe`.
- `equipoRepository`, además:
  - `tieneJefesACargo`: es el director, da `puede_aprobar`;
  - `gestorConNombreDe`.
- Se quitaron `esJefeInmediato`, `gestoresDe` y `empleadosActivosConGestor`.
- **Lectura por árbol, escritura solo a los directos.** Usan el árbol:
  - `GET /equipo` ("Equipo hoy"; cada fila trae `directo` y `jefe_area` = su jefe si no es directo);
  - `GET /equipo/resumen-mensual` y `GET /equipo/estadisticas`;
  - jornadas y trazabilidad de un empleado (`assertEmpleadoEnArbol`).
- Siguen siendo solo del equipo directo (`assertEmpleadoACargo`/`subordinadosDe`): horarios,
  correcciones de eventos, y solicitar horas extra o cambios de turno.
- Socket: `notificarCambioJornada` avisa a todos los ancestros (`ancestrosDe`), no solo al jefe, para que
  el "Equipo hoy" del director también se actualice en vivo.

**Horas extra** (`horaExtraService`):
- `POST /horas-extra/solicitar` y `/previsualizar` pasan a `canDirigirEquipo` y reciben `empleados: [...]`.
  Se crea una solicitud por persona porque la clasificación depende del turno de cada una. El motivo es
  obligatorio.
- Rutas:
  - `GET /horas-extra/mias`: las que pidió el jefe;
  - `GET /horas-extra`: la bandeja, las que le toca aprobar más las pendientes viejas de su gente directa.
- Aprobar o rechazar una ajena (o la que uno mismo pidió) responde **404**.
- **Se eliminó `POST /horas-extra/asignar`**, que creaba horas extra ya aprobadas sin pasar por el
  director. El frontend no la usaba.
- Avisos:
  - al director, al pedir;
  - al jefe, al resolver (con el motivo si se rechaza);
  - al empleado, cuando se aprueban ("Tienes horas extra aprobadas el 30/10 de 20:00 a 22:00").

**Cambios de turno** (`cambioTurnoService`):
- `puede_solicitar` = gestiona a alguien; `puede_aprobar` = `tieneJefesACargo`.
- La lista de empleados es su equipo directo; `gestor` es su director, a quien le llega.
- Las plantillas son las del jefe que pide.
- Al aprobar, se verifica que los empleados sigan en el equipo de quien pidió.

**Frontend:**
- `HorasExtra.jsx` reescrita:
  - el empleado solo consulta las suyas;
  - el jefe tiene "Solicitar horas extra", con selección múltiple de su equipo, quién aprueba y la
    clasificación de cada persona, y la pestaña "Mis solicitudes";
  - el director tiene "Por aprobar", con aprobar, ajustar o rechazar. Un jefe ve esa pestaña solo si le
    quedan pendientes del flujo anterior.
- `MiJornada.jsx`: se quitó "Solicitar hora extra".
- `GestionHorarios.jsx`: lista solo a la gente directa (`directo !== false`).
- `EquipoAsistencia.jsx`: muestra "Jefe: X" para la gente de sus jefes.
- `CambiosTurno.jsx`: textos del flujo nuevo, "Mis plantillas" y el segundo empleado del intercambio es
  cualquiera de su equipo.
- `CampanaAlertas`: los avisos de horas extra llevan a la pantalla de horas extra (`rutaHorasExtra`).

**Verificación (local):**
- `npm test`: 246/246 (6 nuevas de `aprobacionJerarquica`).
- `npm run test:e2e`: 133/133. La sección 4 ahora prueba el flujo nuevo; durante esa parte empleado4
  hace de director del seed.
- Prueba con los datos reales (script de la sesión, fuera del repo): 28/28. Kevin solicita, Nelson
  aprueba, Kevin no se aprueba a sí mismo, Nelson ve las 157 personas de su árbol (24 directas) pero no
  le asigna horario a la gente de Kevin, y el coordinador ya no solicita.
- En el navegador: Kevin pidió 2 h extra para un agente, a Nelson le llegó por la campana con "Pedida por
  Kevin…" y la aprobó. Su "Equipo hoy" muestra las 157 personas con su jefe. Los datos de prueba se
  borraron.

**Para producción:**
1. La 084 y luego la 085, antes del backend.
2. Backend y frontend juntos.
3. Que cada jefe de operaciones tenga en RRHH a su director como gestor (jefe de área o gestor de
   asistencia). Si no, no puede solicitar. Hoy Kevin → Nelson y Mayra → Andrés ya están así.

## 52. Sesión 2026-10-29 — Sin tolerancia de entrada (086)

**Qué pasaba.** Heidy, con turno de 10:00, entró a las 10:08 y "Equipo hoy" la mostraba con 4 minutos
tarde. Los minutos tarde se cuentan desde el fin de la tolerancia (`calcularJornada.js`, la entrada
programada más `tolerancia_entrada_min`) y la tolerancia era de 5 minutos. Esos 5 no venían de la operación:
eran el valor por defecto del módulo (045) y el SQL de la malla los copió en cada horario.
`Mallas1.xlsx` no trae ninguna columna de tolerancia. El redondeo de segundos explica que 10:08 diera 4
y no 3.

**Decisión del usuario:** no hay tolerancia. Quien entra a las 10:08 con turno de 10:00 llegó 8 minutos
tarde.

**Cambios:**
- **Migración 086:** pone en 0 el parámetro general `tolerancia_entrada_min`, el DEFAULT de
  `horario_plantilla`, `horario_asignado` y `solicitud_cambio_turno_dia`, y todas las filas que ya existen
  en esas tablas. Es idempotente.
- **Código:** los `?? 5` de los repositorios de horario, plantilla y solicitudes, de `cambioTurno.js` y
  el parámetro por defecto de `calcularJornada.js` pasan a 0. En el frontend, una plantilla nueva arranca
  en 0 en `GestionHorarios.jsx`. Sigue siendo posible darle tolerancia a una plantilla, que es un campo
  editable, pero ya nada la pone sola.
- No cambia la fórmula. Con tolerancia en 0, "tarde" se cuenta desde la hora del turno.
- **Día de descanso trabajado:** `calcularJornada` ya no cuenta minutos tarde cuando el horario es de
  descanso. La entrada llega como 00:00 y alguien que entraba a las 9:00 salía con 9 h tarde.
- **"Sin horario" en Equipo hoy:** sin turno, o en su día de descanso, la columna Llegada decía
  "Puntual". Ahora muestra un cuadro gris (gris y azul si sigue en turno) con "Sin horario · en turno",
  porque no hay contra qué medir la llegada. Es `claseHoy` en `EquipoAsistencia.jsx` y las claves
  `sin_horario`/`curso_sin_horario` en `utils/llegadaAsistencia.js`.

**Producción:**
1. **La 086 se corrió el 2026-10-29.** En MySQL Workbench dio el error 1175 (modo de actualización segura,
   el `WHERE` no usa una llave): se le agregó `SET SQL_SAFE_UPDATES = 0` al inicio y `= 1` al final, y se
   corrió de nuevo después de un `ROLLBACK`.
2. `node scripts/recalcularJornadas.js --desde=2026-10-01` **después del pull del backend**, para que el
   recálculo tome también la corrección del día de descanso.
3. Backend `2acd291` y frontend `f9ae2ec` en `sebas-branch`, pendientes de merge y despliegue. Sin ellos,
   una plantilla nueva arrancaría con 5 y un horario sin tolerancia explícita quedaría en 5.

En local se aplicó la 086 (1.630 horarios, 1 plantilla) y se recalcularon 683 jornadas desde el
2026-10-01. Tests: 248. La e2e crea sus plantillas con tolerancia 5 explícita y sigue esperando 55.

## 53. Sesión 2026-10-29 — "Equipo" unificado (Hoy | Histórico) y columna Llegada

**Pedido del usuario:** juntar "Equipo hoy" y "Equipo · mes" en una sola entrada de menú, "Equipo", y
que el histórico distinga por cargo y por centro de costo. Además, que el día de hoy diga si la persona
llegó puntual o tarde y si sigue en turno.

**Frontend:**
- Un solo ítem de menú, "Equipo" (`AsistenciaLayout.jsx`). Abre la vista de hoy y un selector
  segmentado **Hoy | Histórico** (`SelectorVistaEquipo.jsx`, estilo `.ai-seg` en `components.css`) pasa
  al mensual. Las rutas no cambian.
- **Histórico** (`EquipoMensual.jsx`): agrupa por centro de costo, por cargo o sin agrupar; filtra por
  centro, por cargo y por nombre; los KPIs se calculan en el cliente sobre lo filtrado (`totalesDe`); la
  columna de hoy va resaltada y el CSV trae el centro de costo.
- **Cuadrito de llegada**, igual en hoy y en el histórico (`src/utils/llegadaAsistencia.js`, con `CELDA`
  y `claseDia`, y `CuadroLlegada.jsx`; las constantes van en utils por el lint `react-refresh`):
  - verde = puntual; amarillo = tarde; rojo = ausente;
  - mitad verde y mitad azul = llegó puntual y sigue en turno; mitad amarillo y mitad azul = llegó tarde y
    sigue en turno;
  - gris (gris y azul si sigue en turno) = sin horario o en su día de descanso (§52).
- **Equipo hoy** (`EquipoAsistencia.jsx`):
  - Columna **Llegada** después de Ingreso: el cuadrito y "Puntual · en turno", "Tarde · 20 min · en
    turno", "… · terminó", "Aún no llega", "Ausente" o "Sin horario · en turno".
  - **Estado** muestra solo el estado y, al lado, cada alerta por su nombre ("Baño excedido", "Almuerzo
    excedido", "Hora extra sin aprobar"…). Antes decía "En turno · +N alerta": solo salía con llegada
    tarde pero contaba todas las alertas del día. La llegada tarde ya no se repite ahí porque tiene su
    columna.
  - El icono de Acciones pasó a un botón **"Detalle de hoy"** (la misma trazabilidad del día).
  - El CSV trae la columna Llegada y las alertas por nombre.
  - Financiera ve esta misma tabla en "Asistencia en vivo".

**Backend:** `resumenMensualEquipo` devuelve `centro_costo` y `estadoEnVivo` devuelve `minutos_tarde`. Sin
migración.

**Cómo se calcula "tarde":** desde la hora del turno más la tolerancia del horario, que desde la 086 es 0
(§52). La pantalla muestra el login sin segundos y el cálculo los redondea: entrar a las 10:08:40 con turno
de 10:00 da 9 minutos.

**Commits:** backend `9d2d713` y `470391e`, frontend `2572fba` y `35eae7b`, **desplegados en producción
el 2026-10-29**. La corrección "Sin horario" va en frontend `f9ae2ec` (§52).

## 54. Sesión 2026-11-03 — Staff por molinete (ZKBioSecurity, migración 091)

**Pedido:** la asistencia de los administrativos y el staff sale del molinete de la sede, no de AsisLock.
El Gestor se conecta directo a la base del molinete. Al poner la huella, el monitor del empleado debe
arrancar al instante.

**La fuente** (revisada con el usuario `consulta_biometrico`, solo lectura):
- ZKBioSecurity sobre **PostgreSQL 9.2.9**, `10.255.255.18:5442`, base `biosecurity-boot`, zona `America/Bogota`.
- Tabla `acc_transaction`, unas 650 mil filas desde agosto de 2025.
- `event_no = 0` es un paso válido. El `27` es una huella no registrada, sin persona; el resto son eventos
  de los equipos.
- `event_time` está en hora de Bogotá sin zona.
- El sentido sale de `reader_name`: `…-1-In` es entrada y `…-2-Out` es salida.
- `unique_key` es único.
- `create_time`, que tiene índice, es cuándo el servidor del molinete recibió la marcación. Llega unos
  5-9 s después de la huella, o mucho más tarde si el equipo estuvo desconectado.
- **La cédula está en `last_name`** (dato del usuario, verificado). El `pin` es un código interno de 2 a 5
  dígitos.
- Hay 34 cédulas con más de un `pin`, por reenrolamientos: la identidad se toma por cédula.
- Cruce contra RRHH (activos en 30 días): STAFF 57/60, ADMINISTRATIVO 27/29 y TECNOLOGIA 12/14.
- `dept_name` trae el área del molinete.

**Reglas acordadas con el usuario:**
- Marcan por molinete las áreas **STAFF, ADMINISTRATIVO y TECNOLOGIA** del molinete. Es el parámetro
  `molinete_departamentos`. Los agentes siguen con AsisLock: sus marcaciones del molinete no se leen.
- **Primera marcación del día, por cualquier lector = entrada.** Se compara con la hora de entrada del
  horario para la llegada tarde, sin tolerancia (§52).
- **Las marcaciones intermedias son cruces y NO cuentan como tiempo no laborado.** Se guardan y se cuentan
  (`cruces_intermedios`), pero no generan eventos de jornada.
- **Salida en vivo:** un paso por un lector de salida desde la ventana de salida del horario, es decir, la
  hora de salida menos `minutos_habilitar_salida`.
- **Si no pasa por esa ventana** (salió antes, entró detrás de otra persona o no tiene horario), el cierre
  del día pone la salida en su **última marcación del molinete**, con origen `molinete` y sin la alerta
  `sin_marcar_salida`. Si salió temprano, queda como salida anticipada.
- Después de la salida se ignora, salvo en la franja de una hora extra aprobada, igual que con AsisLock: un
  paso la abre (`inicio_extra`) y la siguiente salida la cierra (`fin_extra`).
- **Sin horario no hay llegada tarde ni salida en vivo.** Al 2026-11-03, ninguno de los 68 del staff que
  marcaron tenía horario en la BD local. Sus jefes tienen que asignárselos en Gestión de horarios.

**Tiempo real:** no se le puede pedir al molinete que avise. La base es de un tercero, el usuario es de solo
consulta y no se le pueden poner triggers ni `LISTEN/NOTIFY`. El backend la **lee cada 2 s**
(`molinete_intervalo_seg`; el primer valor fue 5 y el usuario lo bajó el mismo día):
- toma lo registrado desde la última marcación copiada (`create_time`), con 120 s de solape
  (`molinete_solape_seg`);
- las repetidas se descartan por `unique_key`;
- cada marcación nueva entra a la jornada en su propia transacción y llama a `notificarCambioJornada`.

Medido en local con lectura cada 5 s: de **8 a 9 s** de la huella al Gestor. Unos 5 s son del propio
molinete (`create_time − event_time`) y no se pueden recortar desde el Gestor; el resto es la espera a la
siguiente lectura. La primera vez arranca en el inicio del día de hoy: no importa el histórico.

**Trigger con `LISTEN/NOTIFY`, descartado por ahora.** Un trigger `AFTER INSERT` en `acc_transaction` con
`pg_notify`, creado por un administrador del molinete, quitaría solo la espera a la lectura (unos 2,5 s en
promedio). A cambio, toca la base del fabricante: una actualización de ZKBio puede borrarlo y, si la función
falla, falla la inserción de la marcación. Se prefirió bajar el intervalo a 2 s. Si se retoma, el lado del
Gestor es una conexión `pg` fija con `LISTEN` que llama a `sincronizar()`, con la lectura periódica como
respaldo.

**Código** (cuatro capas):
- `config/molinete.js`: pool `pg` de solo lectura, apagado si falta `MOLINETE_PG_HOST`; las fechas se piden
  como texto.
- `repositories/asistencia/molineteOrigenRepository.js`: el único SQL contra Postgres.
- `repositories/asistencia/molineteMarcacionRepository.js`: la copia en MySQL.
- `domain/asistencia/molinete.js`: `decidirMarcacion`, `salidaDeCierre` y `resumenDelDia`.
- `services/asistencia/molineteService.js`: `sincronizar`, `iniciar` (setTimeout encadenado; se espacia
  hasta 60 s si la base del molinete se cae) y `verificar`.
- `services/asistencia/molineteVista.js`: el bloque `molinete` de las trazabilidades del empleado, del jefe
  y de financiera.
- `cierreService`: la salida en la última marcación.
- `utils/fechaBogota`: `textoBogotaAInstante` e `instanteATextoBogota`.
- `index.js` arranca la lectura al levantar el servidor. `MOLINETE_SINCRONIZAR=0` la apaga en un proceso; la
  e2e lo hace.
- `scripts/sincronizarMolinete.js` hace una pasada a mano; `npm run verificar-molinete` prueba la conexión.
- Frontend: `MarcacionesMolinete.jsx` en `TrazabilidadView` (pasos, lector y cruces) y el origen "Molinete".

**Migración 091** (`091_molinete_asistencia.sql`), idempotente:
- `jornada_evento.origen` + `'molinete'`;
- la tabla `molinete_marcacion`;
- los parámetros `molinete_departamentos`, `molinete_intervalo_seg` y `molinete_solape_seg`.

**Verificación (local, contra el molinete real):**
- `npm test`: 290/290, 12 nuevas en `tests/asistencia/molinete.test.js`.
- `npm run test:e2e`: 133/133. Se corrigió el check viejo de `minutos_tarde ≈ 55`, que desde la 086 es 60.
- Primera pasada: 385 marcaciones del día, con 68 entradas, 308 cruces y 9 rechazadas por
  `empleado_no_encontrado` (3 cédulas sin ficha). La segunda pasada no duplicó nada.
- Con el backend arriba, las marcaciones nuevas entraron solas a los 8-9 s.

**Para producción:**
1. **Red:** `10.255.255.18` es una IP privada. Probar desde srv845606 con `nc -zv 10.255.255.18 5442`. Si no
   llega, hay que darle al servidor un camino a esa red (VPN o túnel) o correr la lectura en un equipo de la
   oficina. No abrir ese Postgres 9.2 a internet: no tiene parches de seguridad desde 2017.
2. Variables en el `.env`: `MOLINETE_PG_HOST`, `MOLINETE_PG_PORT=5442`, `MOLINETE_PG_DATABASE=biosecurity-boot`,
   `MOLINETE_PG_USER` y `MOLINETE_PG_PASSWORD`. La clave quedó en el chat del 2026-11-03: cambiarla cuando
   funcione y limitar el usuario a la IP del Gestor.
3. La 091 antes del backend (copia en `Descargas\091_molinete_asistencia.sql`), luego `npm install`
   (dependencia nueva `pg`), `pm2 restart` y `npm run verificar-molinete`. Frontend: pull y build.
   Salvaguardas de la revisión:
   - sin `MOLINETE_PG_HOST`, `index.js` ni siquiera carga el servicio del molinete, así que un pull sin
     `npm install` no tumba el backend;
   - si el código llega antes que la 091, `molineteMarcacionRepository.findDelDia` responde vacío ante
     `ER_NO_SUCH_TABLE`, y la trazabilidad y el cierre siguen funcionando.

   **Limitación conocida:** la primera salida por un lector `-Out` dentro de la ventana (10 min antes de la
   hora de salida) cierra la jornada. Si alguien sale un momento a las 16:52 con turno hasta las 17:00 y
   vuelve, queda con salida 16:52 y la vuelta se ignora.
4. Que los jefes del staff les asignen horario.
5. Con `pm2` en modo cluster la lectura correría una vez por proceso. No duplica nada, gracias a la llave
   única, pero hace el trabajo de más.

### 54.1 Producción no alcanza el molinete: intermediario pendiente (2026-11-03)

**Estado:**
- El código de §54 está desplegado en producción: pull, `npm install` (`pg`) y `pm2 restart`, con una sola
  instancia `fork`.
- Desde srv845606, `nc -zv -w 5 10.255.255.18 5442` da `timed out`, y `ip route get` muestra que el tráfico
  sale por `eth0` hacia internet. `10.255.255.18` es una IP privada de la red de la oficina: el servidor no
  tiene camino hacia ella.
- Por eso **no se agregaron las `MOLINETE_PG_*` al `.env` de producción** y la lectura queda apagada. Sin
  ellas, `index.js` no carga el servicio. Si la 091 aún no corrió, la trazabilidad y el cierre responden vacío
  para el molinete (`ER_NO_SUCH_TABLE`).

**Opciones evaluadas:**
1. **Intermediario que empuja (elegido, pendiente de validar con el administrador del servidor del
   molinete).** Un programa en Node corre **en el mismo servidor del molinete** (Windows), lee el Postgres local
   cada 2 s y envía lo nuevo al Gestor por HTTPS con API key, como AsisLock. Funciona porque la conexión sale
   de la oficina hacia internet (permitido) y no entra desde internet (bloqueado).
2. **Una API en el servidor del molinete que el Gestor consulta.** Se descartó: el Gestor tampoco llega a esa
   IP, así que necesitaría abrir un puerto en la oficina o una VPN.
3. **VPN, o abrir el 5442 en la IP pública de la oficina.** La VPN depende de redes. Abrir el puerto expone un
   Postgres 9.2 sin parches: no se recomienda.

**Diseño del intermediario, para cuando se apruebe:**
- **Gestor:**
  - `POST /api/integraciones/molinete/v1/marcaciones` con `x-api-key` (`MOLINETE_API_KEY` en el `.env`).
    Recibe un lote con las columnas de `molineteOrigenRepository.findDesde` y llama a la misma
    `procesar(fila)` de `molineteService`, así que es idempotente por `unique_key`.
  - `GET …/ultima` devuelve `MAX(registrado_en_origen)`, para que el intermediario sepa dónde seguir sin
    guardar estado.
  - Marca del último reporte, con aviso a financiera si pasan unos minutos sin noticias.
  - Script para recalcular un día con marcaciones que llegaron después del cierre de las 23:30.
- **Intermediario** (carpeta en el repo):
  - unas 150 líneas, con la misma consulta de hoy, reintentos y un `.env` propio (`MOLINETE_PG_*`, URL del
    Gestor, API key);
  - instalado como servicio de Windows (pm2 o NSSM).
- **Requisitos del servidor del molinete:** permiso para instalar Node 20+ y el servicio, y salida HTTPS al
  Gestor. Se comprueba con `curl https://<gestor>/api/integraciones/asislock/v1/salud`.

## 55. Malla de horarios en Excel (2026-11-03)

Los jefes (por ejemplo, Kevin Buitrago) suben la malla del mes **tal como la exportan**, desde la tabla
`tab_mallas_turnos_mes` (ejemplo: `Mallas1.xlsx`). El archivo trae una fila por persona y día. El sistema le
asigna el horario a cada persona de su equipo directo. No hay migración: el horario se escribe en
`horario_asignado` con `insertarVarios`, igual que en "Asignar horario".

- **Pantalla:** Horarios del equipo → **Cargar malla (Excel)** (`CargarMallaModal.jsx`). Primero muestra una
  vista previa sin escribir nada:
  - Tu equipo: nuevos, reemplaza (con el turno anterior) y sin cambio, día por día;
  - Omitidos: personas que no están a cargo del jefe o que no tienen ficha en RRHH;
  - Con errores: número de fila de Excel y el motivo.

  Después, **Aplicar** escribe todo en una sola transacción.
- **API:** `POST /api/asistencia/horarios/malla/previsualizar` y `/malla/aplicar`. Usa `canDirigirEquipo` y
  recibe un multipart con el campo `archivo` (.xlsx o .xls, hasta 15 MB, en memoria; reutiliza
  `middleware/uploadEmpleados`). Las dos rutas reciben el mismo archivo y el servidor lo vuelve a leer al
  aplicar: no guarda estado entre la vista previa y la aplicación.
- **Capas:**
  - `domain/asistencia/mallaHorarios.js`: lectura pura (`leerMalla`, `planificar`) y 10 pruebas;
  - `horarioService.previsualizarMalla/aplicarMalla`;
  - `empleadoRepository.findNumerosExistentes`.
- **Reglas** (decididas con el usuario):
  - **solo de hoy en adelante**, según la fecha laboral de Bogotá; los días pasados se cuentan y se omiten;
  - **solo al equipo directo** (`listaEmpleadosACargo`, GESTOR); el resto se lista como omitido. Financiera no
    sube mallas;
  - las columnas se buscan por nombre, sin importar mayúsculas, tildes ni el orden. Obligatorias: `Cedula`,
    `Fecha`, `Entrada`/`Entrada_Final` y `Salida`/`Salida_Final`. Si existen, se prefieren las `*_Final`;
  - `Almuerzo_Final` / `Tiempo_Almuerzo` es la **duración** del almuerzo y va a `minutos_almuerzo`;
    `hora_almuerzo_inicio` queda NULL;
  - entrada 00:00 o la novedad `Libre` = descanso. `INC`, `VACACIONES`, `RETIRO`, `SUSPENSION`, `LNR` y `LR` =
    descanso con la novedad en `notas` ("Malla: INC"). La novedad puede venir en la columna `Novedad` (Mallas1) o
    escrita en la celda de **Entrada** (la plantilla oficial no tiene columna Novedad). Una Entrada vacía es error;
  - una salida igual o anterior a la entrada (turno que cruza la medianoche) **se rechaza** para que el jefe la
    corrija: el sistema no maneja esos turnos;
  - una persona con dos filas el mismo día se rechaza;
  - tolerancia 0 (§52). Si el jefe tiene una plantilla con la misma entrada, salida y almuerzo, se enlaza:
    primero la de su centro de costo y, si no hay, una general. **Si no tiene ninguna, al aplicar se crea una
    plantilla suya, general**, llamada "Malla 08:00-18:00 · 20 min almuerzo", en la misma transacción. La vista
    previa avisa cuáles va a crear. En la siguiente carga, ese turno ya se enlaza a la plantilla creada y no se
    duplica (decidido con el usuario el 2026-11-03);
  - reemplaza el turno que ya tuviera la persona ese día. Si se carga dos veces el mismo archivo, la segunda
    vez todo queda como "sin cambio";
  - si cambió el turno de hoy, se avisa por socket (`notificarCambioJornada`).
- **Prueba local:** Mallas1 corrida 34 días hacia adelante, con Kevin (`users_company.id` 25):
  - 1.969 horarios a aplicar para 74 personas, 458 de ellos descansos;
  - 177 personas omitidas por no estar a cargo de Kevin y 1 sin ficha;
  - 4 filas con turno que cruza la medianoche;
  - la vista previa tarda menos de 1 s;
  - la segunda carga queda en 1.969 "sin cambio".

  Los horarios de la prueba se borraron después.
- **Plantilla oficial `01_Mallas_Operacion.xlsx`** (la que entregan a los jefes): hoja `Hoja1` con las columnas
  `Fecha, Nombre, Cédulaplataforma, Login, Cargo, Campaña, Coordinador, Modelo Trabajo, Ciudad, Entrada, Salida,
  Tiempo de Almuerzo`. Se leen `Fecha`, `Cédulaplataforma` (como cédula), `Entrada`, `Salida` y
  `Tiempo de Almuerzo`; las demás son informativas. `Coordinador` es la misma columna que en Mallas1 se llamaba
  `pero`: el jefe inmediato (176 de 251 coinciden con `contrato.jefe_inmediato_id`).
  - Ejemplo con 2 agentes de T&T de Kevin: `Descargas/Malla_Operacion_ejemplo_TyT.xlsx`. Da 54 horarios y crea
    5 plantillas. Los 42 días de trabajo quedan enlazados y los 12 descansos incluyen 2 días de INC escritos en
    Entrada. Se probó y se limpió.
- **Despliegue:** solo código, backend y frontend juntos. No hay migración. **Desplegado en producción el 2026-11-03** (backend `2377d7b`, frontend `9756a7a`).
- **Tecnología, quién sube la malla (decidido con el usuario el 2026-11-03):** David López (jefe de área de
  Tecnología) gestiona a todo el área **excepto a los desarrolladores y al diseñador**, que gestiona Anderson
  Zárate (coordinador de desarrollo). Es la única excepción: los demás siguen con su jefe de área. Se resuelve
  con datos, sin código: `contrato.gestor_asistencia_id` (y `jefe_inmediato_id`) = Anderson. David los sigue
  viendo en Equipo porque Anderson cuelga de él (árbol, §51); si los incluye en su malla salen "no a cargo".
  - Local: aplicado (Jean Paul, Juan Sebastián, Manuel, Yhoiner → Anderson; David queda con 7 directos).
  - Producción: **pendiente**, `Descargas/092_tecnologia_desarrollo_a_cargo_de_anderson.sql` (solo datos,
    idempotente, busca a Anderson por nombre). Antes de correrla, revisar con el `SELECT` del archivo que los
    cargos de desarrollador/diseñador solo existan en Tecnología.
- **Prueba en navegador (2026-11-03):** malla de Tecnología aplicada a David (20 horarios del 3 al 6 de noviembre,
  8 plantillas creadas); con el molinete activo en local, Johan (turno 13:00-21:30) entró por molinete a la
  1:07 p. m., Equipo lo muestra "Tarde · 7 min" y su monitor cuenta contra la salida de 9:30 p. m.

## 56. Historial de novedades del equipo para los jefes (2026-11-08)

**Pedido:** que los coordinadores (jefe inmediato), jefes de área y directores vean el historial de las
novedades de RRHH de su gente (las de ago → 4 nov se cargaron en producción el 2026-11-06, `claude/modulo
recursoshumanos.md` §50). Solo lectura. Sin migración.

**Decisiones del usuario:**
- **Sin diagnóstico ni documentos**: el jefe ve tipo, fechas, días, retorno, origen (común, tránsito,
  trabajo), observaciones y el estado de los soportes (completos / incompletos / pendientes / no requiere,
  contando el documento del expediente como en RRHH). `resumen_diagnostico` y los PDF quedan para
  RRHH/financiera. El texto interno "Cargue masivo desde el Excel…" de observaciones se oculta.
- **Todo lo que cuelga de él**, por las tres líneas del contrato activo: `jefe_inmediato_id`
  (coordinador), `jefe_area_id` y `gestor_asistencia_id`. CTE recursiva con `UNION` (ciclos), distinta del
  árbol de §51, que solo sigue a GESTOR: aquí entra el coordinador, que hoy no tiene acceso de equipo
  (31 de 43 coordinadores en local).
- **Incluye retirados**: se cruza por el contrato de la novedad, no por el contrato activo. Una novedad sale
  si su contrato tenía como jefe inmediato, de área o gestor a alguien del árbol. Las del propio jefe no salen.

**Backend** (cuatro capas): `domain/asistencia/novedadesEquipo.js` (estado en curso/próxima/finalizada con
la fecha de Bogotá, soportes, limpieza de observaciones; 5 pruebas en `tests/asistencia/novedadesEquipo.test.js`),
`repositories/asistencia/novedadEquipoRepository.js`, `services/asistencia/novedadEquipoService.js`,
`controllers/asistencia/novedadEquipoController.js`.
- Permisos: `GET /api/asistencia/equipo/permisos` → `{ puede_ver, puede_gestionar }` (§57; reemplazó a
  `/novedades-equipo/permisos`, que no llegó a desplegarse).
- `GET /api/asistencia/novedades-equipo?desde&hasta&empleado_id&tipo_novedad_id` (schema
  `novedadesEquipoQuerySchema`). El rango se cruza con la novedad: sale si se solapa con el periodo.
- Sin middleware de rol (solo `verifyToken`): quién tiene gente a cargo sale de RRHH y lo valida el servicio
  (403 `NO_AUTORIZADO` si no). Sirve a cuentas de `users` y de `cuenta_empleado`.

**Frontend:** `src/components/asistencia/NovedadesEquipo.jsx` (filtros de fechas, nombre/cédula, tipo,
estado e "Incluir retirados"; resumen y exportar CSV); `asistenciaService.getNovedadesEquipo/getPermisosNovedadesEquipo`.
- Jefe de equipo (`/operaciones`): tercera vista de "Equipo" (Hoy | Histórico | **Novedades**,
  `SelectorVistaEquipo`), ruta `operaciones/equipo/novedades`. No va como pestaña propia: el menú del jefe ya
  no cabía a 1568 px y quedaba cortada ("Nove").
- Coordinador (`/asistencia`): desde §57 también es la tercera vista de su "Equipo", ruta
  `asistencia/equipo/novedades`.
- `AsistenciaLayout` trae a la vista la pestaña activa del menú superior, que se desplaza en horizontal con la
  barra oculta.

**Prueba local** (backend en otro puerto con el código nuevo): Kevin (ficha 25) 161 novedades del 1 ago al
4 nov, 34 de retirados, 4 en curso; Jesús Romero (coordinador sin acceso de equipo) 34; el jefe de prueba
`9000000001` `puede_ver: true` y lista vacía; `empleado1` 403; ninguna respuesta trae diagnóstico.
Consulta en ~15 ms. **En el navegador** (servidores locales nuevos, 2026-11-08): David López 6 novedades y
filtros de nombre y fechas; Kevin 162 (81 personas, 34 de retirados, 4 en curso hoy); Jesús Romero, como
coordinador, la pestaña propia con 35 (22 sin retirados). A Kevin y a Jesús se les cambió la clave **en local**
por la del seed para poder entrar (tenían el cambio obligatorio pendiente). **Despliegue:** solo código, backend y frontend juntos; sin migración.
**Desplegado en producción el 2026-11-08** junto con §57: backend `9a36624`, frontend `6163b86` (`sebas-branch`).

## 57. El coordinador (jefe inmediato) también ve su equipo (2026-11-08)

**Pedido:** el coordinador o jefe inmediato debe tener la vista de Equipo con la información de su gente: hora
de llegada, estado de conexión, pausas, tiempo trabajado, histórico y trazabilidad. Hasta ahora "Equipo" era
solo de quien gestiona la asistencia (GESTOR = `COALESCE(gestor_asistencia_id, jefe_area_id)`, §23/§44), y
31 de los 43 coordinadores no tenían ninguna vista de equipo.

**Regla:** se separa **consultar** de **gestionar**.
- **Consultar** (equipo hoy, histórico, trazabilidad, jornadas, estadísticas y novedades): toda la gente que
  cuelga de la ficha por cualquiera de las tres líneas de mando del contrato activo, `jefe_inmediato_id`,
  `jefe_area_id` y `gestor_asistencia_id`. Es el árbol de §51 ampliado: `equipoRepository.idsDelArbol` /
  `listaEmpleadosDelArbol` / `esDelArbol` ahora recorren las tres líneas (CTE `LINEAS_CTE`). Middleware
  nuevo `canVerEquipo` (`tienePersonalACargo`).
- **Gestionar** (horarios, malla, horas extra, cambios de turno, corrección manual de jornada) no cambia:
  `canDirigirEquipo` y `assertEmpleadoACargo`, solo GESTOR. El coordinador que no gestiona recibe 403.

**Efecto en los jefes que ya usaban Equipo** (local): nadie pierde a nadie; ganan los coordinadores que les
reportan como jefe inmediato aunque su jefe de área sea otro (el caso de §49: Kevin +7, Nelson +9, Mayra +15,
David +1). German Arias pasa de 0 a 383 porque es jefe de área de casi todos, aunque Geraldin gestiona (§44).
Los coordinadores ven a los suyos (Jesús Romero 15, Yanira Vásquez 13, Giovanny Ospina 33…).

**Avisos en vivo:** `ancestrosDe` sube por las mismas tres líneas, así que el "Equipo hoy" del coordinador
también recibe el aviso por socket de cada cambio de jornada (§43), no solo la resincronización de 15 s.

**Trazabilidad:** `GET /equipo/:id/jornada/:fecha/trazabilidad` ahora trae el `horario` del día. La pantalla
pedía además `GET /horarios?empleadoId`, que valida `assertEmpleadoACargo`: al coordinador, y al director
cuando abría a alguien de uno de sus jefes, la trazabilidad completa le fallaba con 403. Ya no se pide.

**API:** `GET /equipo/permisos` → `{ puede_ver, puede_gestionar }` (sin middleware, lo usa el menú);
`GET /equipo`, `/equipo/:id/jornadas`, `/equipo/:id/jornada/:fecha/trazabilidad`, `/equipo/estadisticas`,
`/equipo/resumen-mensual` y `/novedades-equipo` con `canVerEquipo`. Cada fila de equipo trae además
`jefe_inmediato` (su coordinador, salvo que sea quien consulta).

**Frontend:** el coordinador (layout `/asistencia`) tiene "Equipo" en el menú cuando `puede_ver`, con las mismas
pantallas del jefe —`EquipoAsistencia`, `EquipoMensual`, `NovedadesEquipo`, `TrazabilidadEmpleado`— en
`asistencia/equipo`, `/equipo/mes`, `/equipo/novedades` y `/equipo/:id/trazabilidad` (`EmpleadoRoute`). Sin
Horarios, Horas extra del equipo ni Cambios de turno. `utils/rutaEquipo.js` (`useBaseEquipo`) arma los enlaces
con `/operaciones` o `/asistencia` según la ruta. "Equipo hoy" muestra "Coord.: X" junto al jefe.

**Prueba local** (2026-11-08, navegador): Jesús Romero entra con su cédula y ve "Equipo" con sus 15 agentes
(llegada, estado, centro de costo, turno y jefe de área), el histórico de octubre, la trazabilidad de un día con
su turno programado y la vista de novedades; `POST /horarios` le responde 403. Kevin sigue con 118 y
`puede_gestionar: true`; `empleado1`, 403. En local no hay jornadas registradas del equipo de Jesús, así que la
llegada en vivo se vio con datos solo en el equipo de Kevin. **Despliegue:** solo código, backend y frontend
juntos, sin migración. **Desplegado en producción el 2026-11-08**: backend `9a36624`, frontend `6163b86`
(`sebas-branch`; el frontend lleva también `36466c5`, el documento del expediente como soporte de §50 de RRHH).
Pendiente: confirmar en producción que un coordinador entra con su cédula y ve "Equipo", y decidir si German
Arias (jefe de área de casi todos, sin usar el sistema) debe seguir viendo a los 383.

## 58. AsisLock consulta por cédula el horario (con modalidad) y los estados (2026-11-11, migración 100)

**Pedido:** AsisLock debe saber qué horario tiene asignado cada empleado (por cédula), con un campo
explícito que diga si ese día trabaja **presencial o virtual**. Además debe recibir de vuelta los
estados (Conectado, Break, Baño, Almuerzo, Capacitación, Desconectado…): AsisLock nos los reporta,
Gestor los guarda (§34) y se los devuelve.

**Decisiones del usuario:**
- **AsisLock consulta; Gestor no empuja.** Dos `GET` de solo lectura en la API máquina a máquina
  (`/api/integraciones/asislock/v1`), con la misma `x-api-key` de `/registros`. Sin outbox nuevo.
- **La modalidad va por día en el horario** (`horario_asignado.modalidad`, `presencial`/`virtual`).
  Si el día no la dice, se usa la del contrato (`contrato.modalidad_idmodalidad`: Presencial →
  presencial, Remoto → virtual). Contrato **Híbrido** sin dato del día = `null`: no se adivina.
- **Estados = estado actual + línea del día**, leídos de `jornada_evento` (no de la bitácora
  `asislock_registro`): así también incluyen lo marcado en el portal, por molinete o corregido por el jefe.

**API** (contrato completo para el equipo de AsisLock en `docs/asislock/API_AsisLock.md` §9):

| Ruta | Devuelve |
|---|---|
| `GET /empleados/:cedula/horario?desde&hasta` | Un registro por día del rango (por defecto hoy, máximo 31): turno, descanso o sin horario, y `modalidad` + `modalidad_origen` (`horario`/`contrato`) |
| `GET /empleados/:cedula/estado?fecha` | `estado_actual` y `estados[]` (`conectado`, `break`, `bano`, `almuerzo`, `capacitacion`, `desconectado`, `finalizado`, `hora_extra`; `sin_entrada`/`ausente` solo como actual), con `hora` de Bogotá, `desde` UTC y `origen` |

Errores: 404 `EMPLEADO_NO_ENCONTRADO` (sin ficha), 404 `NO_ENCONTRADO` (sin contrato activo),
409 `CEDULA_AMBIGUA`, 400 `VALIDACION`.

**Migración 100** (`100_horario_modalidad_asislock.sql`): `horario_asignado.modalidad ENUM('presencial','virtual') NULL`.
Idempotente, sin dependencias. El 099 lo ocupa el SQL de datos `Descargas/099_gestor_asistencia_...`.

**De dónde sale la modalidad del día:**
- **Malla en Excel (§55):** columna `Modelo Trabajo` / `Modelo_Trabajo` (opcional). En las mallas reales viene
  `Presencial` o `Teletrabajo`. Presencial → presencial; Teletrabajo, Remoto, Virtual, Trabajo en casa → virtual;
  vacío, Híbrido o desconocido = sin dato. Un día con el mismo turno y otra modalidad sale como "reemplaza".
- **Gestión de horarios:** selector "Modalidad" al asignar (vacío = no la cambia) y en la celda de un día
  (vacío = la del contrato). La grilla y la vista previa de la malla muestran "· Virtual".
- **Upsert con `COALESCE`:** reasignar un turno, aprobar un cambio de turno o una malla sin la columna **conservan**
  la modalidad del día. Para volver a "la del contrato" se usa `PUT /horarios/:id` con `modalidad: null`.

**Código** (cuatro capas): `domain/asistencia/consultaAsislock.js` (puro: `normalizarModalidad`,
`modalidadDeContrato`, `modalidadDelDia`, `horarioParaAsislock`, `estadosDelDia`; 7 pruebas),
`services/asistencia/asislockConsultaService.js`, `asislockController.horarioEmpleado/estadoEmpleado`,
`validators/asislockSchemas.js` (`horarioEmpleadoSchema`, `estadoEmpleadoSchema`).
`empleadoRepository.findActivo` trae `modalidad`; `horarioAsignadoRepository` escribe la columna.
`mallaHorarios.js` lee la columna (1 prueba nueva). Frontend: `GestionHorarios.jsx` y `CargarMallaModal.jsx`.

**Verificación (local):** `npm test` 340/340. La 100 se corrió dos veces sin error. Prueba de punta a punta con un
backend en otro puerto (script de la sesión, fuera del repo; limpia lo que crea): 15/15. Con el seed `9000000003`
(contrato Híbrido) da hoy virtual por horario, mañana `null`, y AsisLock Conectado → Break → Conectado → Baño
devuelve esa línea con `estado_actual` = `bano`. También responde con la cédula escrita con puntos y da 404/400/401 donde
corresponde. Frontend: lint y build sin errores. **No se probó en el navegador.**

**Para producción:**
1. La 100 antes del backend: sin la columna, asignar horarios falla (el `INSERT` la nombra).
2. Backend y frontend juntos.
3. Entregar al equipo de AsisLock la §9 de `docs/asislock/API_AsisLock.md`.

## 59. Retiros de Claro del equipo y su retiro en la Red Maestra (2026-11-12, migración 102)

Cuando RRHH registra el retiro de alguien de Claro, sus jefes deben sacarlo de la Red Maestra (RM) de
Claro y dejar constancia de la fecha. El admin del Gestor la ve en su módulo Red Maestra
(`claude/modulo recursoshumanos.md` §53).

**Quién lo ve.** Los jefes del contrato retirado por las tres líneas de mando (jefe inmediato, jefe de
área y gestor de asistencia), con todo su árbol de consulta (`equipoRepository.idsDelArbol`, §57). Solo
retiros de **Claro** (cliente por nombre) y solo cuando el retiro es del contrato más reciente.

**Alerta.** Dos piezas:
- Aviso en la campana (`notificacion_asistencia`, `tipo = 'retiro_empleado'`, sin columnas nuevas) al
  jefe inmediato, al de área y al gestor, en vivo por socket. Lo dispara `userCompanyController.registrarRetiro`
  con `retiroEquipoService.avisarRetiro`, *best-effort* (si falla, el retiro no se cae).
- El conteo de **pendientes** (retiros sin `fecha_retiro_rm`) se calcula, no depende del aviso: cubre los
  retiros cargados por otros caminos (cargues SQL, Excel). Con pendientes > 0 el portal muestra un banner
  arriba y el ítem "Retiros" con contador en el menú.

**Endpoints** (`routes/asistencia.js`, `canVerEquipo`, también el coordinador; **desde §61 `canDirigirEquipo`, sin el coordinador**):

| Método | Ruta | Qué hace |
|---|---|---|
| GET | `/retiros-equipo?pendientes=true` | retirados de Claro del árbol |
| GET | `/retiros-equipo/pendientes` | `{ pendientes }` para el banner |
| PUT | `/retiros-equipo/:empleadoId/retiro-rm` | `{ fecha_retiro_rm }` (null la borra); 404 si no es de su árbol |

Regla (`domain/asistencia/retirosEquipo.errorFechaRetiroRm`, compartida con el admin): la fecha no puede
ser futura (hoy de Bogotá) ni anterior al ingreso → 422. Se guarda en `red_maestra` por la **ficha** del
jefe (`retiro_rm_por_users_company_id`); el admin queda en `retiro_rm_por_user_id`. Registrar la fecha
**no cambia** el "Estado RM" (eso lo sigue manejando el admin).

**Frontend.** `RetirosEquipo.jsx` (vista "Retiros" del selector de Equipo, rutas `asistencia/equipo/retiros`
y `operaciones/equipo/retiros`), banner en `AsistenciaLayout.jsx`, y en `CampanaAlertas.jsx` el aviso
`retiro_empleado` lleva a esa vista.

**Pruebas.** `tests/asistencia/retirosEquipo.test.js` (4). Punta a punta en local (22 checks, deshechos):
jefe 126 ve sus 10 retiros, 422/400/404/403, el admin ve y corrige la fecha del jefe, y un retiro registrado
por financiera crea los avisos al coordinador y al jefe de área.

**Despliegue.** Migración 102 (requiere la 101) **antes** del código; backend y frontend juntos.

## 60. Monitor del equipo del coordinador, estilo planta telefónica (2026-11-13)

**Pedido:** que la vista "Equipo → Hoy" del coordinador se vea como el monitor de la planta (Aware,
`Descargas/referencia.png`): mosaicos grandes con totales y una tabla **Hora Login · Nombre · Estado · Tiempo**
con la fila del color del estado. Sin migración.

**Backend:** `calcularJornada` devuelve `entradaEn`, `estadoDesde` (inicio del estado actual: la salida, la
pausa abierta, la desconexión abierta o el último evento que lo devolvió a conectado —entrada, `fin_*`,
`fin_desconexion`, `inicio_extra`—) y `segundosEnEstado` (contra el `ahora` del servidor). `equipoService.estadoEnVivo`
los expone como `entrada_en`, `estado_desde` y `segundos_en_estado` (también los recibe financiera en
"Asistencia en vivo", que no los usa). No se corta en `fin`: el evento recién insertado con `NOW(3)` puede quedar
milisegundos después del `ahora` de Node (se vio en la prueba: daba 500 al marcar entrada). 5 pruebas nuevas.

**Frontend:** `MonitorEquipo.jsx`, solo en `/asistencia/equipo` (coordinador); el jefe en `/operaciones/equipo`
y financiera siguen con `EquipoAsistencia`. Mosaicos En turno / Conectados / En pausa / Desconectados / Ausentes
(un clic filtra), buscador, columnas ordenables (Nombre ascendente por defecto) y clic en la fila → trazabilidad.
Hora Login = primer login de AsisLock o, si no hay, la entrada de la jornada (portal/molinete), en 24 h Bogotá.
Tiempo = `segundos_en_estado` + lo transcurrido desde la carga, hh:mm:ss; "—" en finalizado, sin iniciar y ausente.
Colores de fila: conectado verde, baño/break/almuerzo amarillo, capacitación azul, desconectado naranja,
ausente rojo, sin iniciar/finalizado gris. Estilos `.ai-monitor-*` en `components.css`, con tema oscuro.

**Verificación (local):** `npm test` 363/363; lint y build del frontend sin errores; en el navegador con el jefe
de prueba `9000000001` en `/asistencia/equipo`: 4 en turno, 2 conectados, 2 en pausa (almuerzo y baño), tiempo
corriendo. Las jornadas de prueba se borraron. **Despliegue:** solo código, backend y frontend juntos.

## 61. Retiros de la Red Maestra solo para los jefes y mosaicos por estado de AsisLock (2026-11-13)

**Pedido del usuario (tras desplegar §60):**
1. La fecha de retiro en la Red Maestra la registran **solo los jefes que gestionan** (como Kevin Buitrago), no los
   coordinadores. La vista Retiros se le quita al coordinador.
2. Los mosaicos del monitor del coordinador muestran **cada estado de AsisLock**, no solo "En pausa".

**Retiros (cambia §59):**
- Backend: `GET /retiros-equipo`, `GET /retiros-equipo/pendientes` y `PUT /retiros-equipo/:id/retiro-rm` pasan de
  `canVerEquipo` a `canDirigirEquipo` (quien gestiona; el coordinador recibe 403). El árbol de consulta sigue
  por las tres líneas: el jefe ve también los retirados de sus coordinadores.
- El aviso de la campana (`destinatariosAvisoRetiro`) va al **jefe de área y al gestor**, ya no al jefe inmediato.
  Si el coordinador es además el gestor, lo recibe como gestor.
- Frontend: sin "Retiros" en el menú, el selector de Equipo ni el banner del coordinador (`/asistencia`); la ruta
  `asistencia/equipo/retiros` redirige a `asistencia/equipo`. La campana oculta los avisos `retiro_empleado` que
  ya le habían llegado al coordinador. El jefe (`/operaciones`) no cambia.

**Mosaicos del monitor (`MonitorEquipo.jsx`):** En turno · Conectados · Break · Baño · Almuerzo · Capacitación ·
Desconectados · Sin iniciar · Finalizados · Ausentes (un clic filtra). Cada pausa con su color de fila: break
amarillo, baño morado, almuerzo ocre, capacitación azul. Desde el portal solo se marcan baño y almuerzo: break y
capacitación llegan de AsisLock.

**Verificación (local):** `npm test` 363/363. Por API: Jesús Romero (coordinador, `puede_gestionar: false`) 403 en los
tres endpoints de Retiros; Kevin 200 (27 pendientes). En el navegador: el coordinador ve los 10 mosaicos y no ve
Retiros; el jefe de prueba ve baño y almuerzo con sus colores y conserva Retiros en `/operaciones`. Lint de los
archivos tocados y build sin errores (`AsistenciaLayout.jsx` ya traía 2 errores de lint de `Icon`, sin cambio).
**Despliegue:** solo código, backend y frontend juntos; sin migración.

## 62. "No ha llegado" en vivo en el monitor del coordinador (2026-11-13)

**Qué pasaba:** el estado `ausente` solo lo pone el cierre nocturno (23:30, `cierreService.normalizarJornada`). Durante
el día, quien no había marcado entrada salía como "Sin iniciar" aunque su turno hubiera empezado hace horas, y el
mosaico "Ausentes" del monitor (§60-§61) siempre marcaba 0.

**Regla (decidida con el usuario):** sin entrada hoy, con turno de trabajo y la hora de entrada ya pasada = **No ha
llegado**. Sin horario o en su día de descanso no se sabe si debía venir: sigue en "Sin iniciar", igual que quien
aún no empieza su turno. Sin tolerancia (§52).

**Código:** `domain/asistencia/reglasJornada.noHaLlegado(estadoCalculado, horario, ahora)` (2 pruebas) y
`equipoService.estadoEnVivo` lo expone como `no_ha_llegado`. En `MonitorEquipo.jsx` el estado "No ha llegado" va en
rojo y el mosaico rojo pasa a ser **"No han llegado"** (incluye también `ausente`). Sin migración.

**Verificación (local):** `npm test` 365/365. Con dos horarios de prueba hoy (borrados después): turno 08:00 a las
15:33 → `no_ha_llegado: true`; turno 22:00 → `false`; sin horario → `false`. Build del frontend sin errores.
**Despliegue:** solo código, backend y frontend juntos.

## 63. Menú del jefe sin "Retiros" y el equipo solo con personal vigente (2026-11-13)

**Menú del jefe (`/operaciones`):** se cortaba por el número de opciones. "Retiros" sale del menú superior
(`AsistenciaLayout.jsx`); se entra por Equipo → Retiros, el banner amarillo de pendientes o la campana. Solo frontend.

**Cómo llega la fecha de retiro en la RM al admin (respuesta al usuario):** el jefe la guarda en Equipo → Retiros y
se escribe directo en `red_maestra.fecha_retiro_rm` (con quién y cuándo), la misma fila que lee el módulo Red Maestra
del admin. No hay envío: el admin la ve al abrir o recargar su pestaña Retiros y el retiro deja de estar pendiente. No
recibe notificación (se puede agregar si se pide).

**Retirados en "Equipo" (jefes y coordinadores):** la lista ya exigía contrato activo, pero tomaba el contrato
activo **más reciente**; el retiro (`Retiro.registrar`) solo pasa a "retirado" el contrato **más reciente** de la
persona. Si le quedaba un contrato anterior en `activo` (traspaso, cargue) o un retiro cargado sin cambiar el estado,
seguía saliendo. Ahora `equipoRepository.listaEmpleadosDelArbol` y `listaEmpleadosACargo` usan `CONTRATO_VIGENTE`:
el contrato debe ser el más reciente de la persona, estar activo y no tener retiro. Afecta Equipo hoy, histórico,
estadísticas, horarios, horas extra y cambios de turno. En local no hay casos (equipos sin cambios: Kevin 118, Jesús
18); se simuló un retiro sobre un contrato activo en una transacción revertida y la persona deja de salir. "Asistencia
en vivo" de financiera usa su propia lista (`financieraService`) y no cambió. Sin migración.

## 64. El admin no veía la fecha de retiro en la RM que puso el jefe (2026-11-13)

**Reporte:** Kevin guardó la fecha de retiro en la Red Maestra desde Equipo → Retiros, pero el admin no veía al
empleado con la fecha en Red Maestra → Retiros.

**Causa:** el dato sí se guarda en la misma fila que lee el admin (`red_maestra.fecha_retiro_rm`, §59/§63), pero:
1. la pestaña Retiros del admin (`RetirosRedMaestra.jsx`) abría con "Solo pendientes de retiro en RM" **marcado**:
   al tener fecha, el retiro deja de ser pendiente y quedaba oculto;
2. `RedMaestra.retiros` exigía además el contrato en estado `retirado`, cosa que no pide la lista del jefe
   (`retiroEquipoRepository`) ni el guardado del admin (`getRetiroClaro`): un retiro visible para el jefe podía no
   salir para el admin.

**Cambio:** la pestaña abre con todos (pendientes primero, luego los registrados con "por <jefe>"; la casilla sigue
para filtrar), y `RedMaestra.retiros` usa la misma regla que el jefe: retiro de Claro en el contrato más reciente.

**Verificación (local):** Kevin registró por la API la fecha de un retiro suyo (ficha 285) y `RedMaestra.retiros`
la devolvió con `retiro_rm_registrado_por` = Kevin y `pendiente: false`; la fila de prueba se borró (no existía
antes). `npm test` 365/365, build sin errores. Sin migración.

## 65. Pestaña "Fechas de jefes" en Red Maestra del admin (2026-11-13)

**Pedido:** al lado de Retiros, una pestaña que muestre a qué empleado retirado un jefe (p. ej. Kevin Buitrago) le
puso la fecha de retiro en la Red Maestra, qué fecha y quién.

**Backend:** `RedMaestra.retiros` devuelve además `registrado_por_jefe` (hay fecha y la escribió una ficha,
`retiro_rm_por_users_company_id`, es decir, un jefe desde su portal; si la puso el admin queda en
`retiro_rm_por_user_id` y no cuenta) y `retiro_rm_jefe_id`. Mismo endpoint `GET /api/red-maestra/retiros`.

**Frontend:** `src/components/redMaestra/FechasJefesRedMaestra.jsx`, pestaña "Fechas de jefes" (con contador) en
`RedMaestra.jsx`: documento, empleado, campaña, retiro RRHH, **fecha retiro Red Maestra**, **registrada por** (el
jefe) y **registrada el** (fecha y hora de Bogotá), lo más reciente primero; buscador, filtro por jefe y exportar
CSV. Solo consulta: para corregir una fecha se usa la pestaña Retiros. Clic en la fila abre la ficha RM.

**Verificación (local):** Kevin registró por la API la fecha de la ficha 285; como admin (sesión de prueba firmada en
local, borrada después) la pestaña mostró GIL PRADA JUAN DIEGO · 12 nov 2026 · KEVIN YOBANY BUITRAGO LADINO · 13 nov
2026 11:14 a. m. La fila de prueba se borró. `npm test` 365/365; lint y build sin errores. Sin migración.

## 66. El jefe ve a quién ya le puso fecha de retiro en la RM (2026-11-13)

**Qué pasaba:** Equipo → Retiros del jefe (`RetirosEquipo.jsx`) abría con "Solo pendientes" marcado: al guardar la
fecha, el empleado salía de la lista y el jefe no veía a quiénes ya se la había puesto (lo mismo que §64 en el admin).

**Cambio (solo frontend):** la casilla pasa a un selector **Todos · Pendientes · Registrados**, cada uno con su
contador, que abre en Todos (pendientes primero, como ordena el servidor). Los registrados muestran la fecha, quién
la puso y cuándo ("Registró Kevin … · 13 nov 11:18 a. m."), con `retiro_rm_registrado_en` que ya enviaba el backend.
El encabezado dice "N retirados · N pendientes · N registrados".

**Verificación (local, navegador como Kevin):** 27 retiros, 27 pendientes; al guardar la fecha de Juan Diego Gil Prada
pasó a 26 pendientes · 1 registrado y en Registrados salió con la fecha y "Registró Kevin Yobany Buitrago Ladino ·
13 nov 11:18 a. m.". La fila de prueba se borró. Lint y build sin errores. Sin migración ni backend.

## 67. Mallas del 14 al 20 de noviembre cargadas por SQL (2026-11-14)

Sin cambios de código. Operación de datos en producción con las mallas que mandaron los jefes, cargadas
con un SQL directo a `horario_asignado` en vez de la pantalla "Cargar malla (Excel)" (§55). Los `.sql` llevan
cédulas: quedaron en Descargas y **no se versionan**.

**Por qué SQL y no la pantalla:** la pantalla solo aplica a quien gestiona al empleado (GESTOR =
`COALESCE(gestor_asistencia_id, jefe_area_id)`, `listaEmpleadosACargo`). La malla de T&T mezclaba gente de Kevin
(96 en local), los 9 coordinadores y una analista de calidad que gestiona Nelson David Acero, más casos sueltos
de Santiago Nuncira y Mayra Barbosa. Habría que subirla desde varias cuentas. El SQL carga a todos los del Excel
por cédula, sin importar el jefe.

**Revisión de los Excel recibidos** (con `leerMalla` real, las mismas reglas que la pantalla):

| Archivo | Resultado |
|---|---|
| `Reporte Mallas (1).xlsx` | Igual byte a byte a `Reporte Mallas.xlsx` del 11-nov: semana 7-13, no la de esta semana |
| `01_Mallas_Nuncira_Santiago`, `01_Mallas_Giovanny_Ospina`, `01_Mallas_David_Acero` (primeras versiones) | Plantillas vacías: Entrada/Salida/Almuerzo sin valor en todas las filas (no eran fórmulas ni columnas ocultas) |
| `01_Mallas_David_Lopez_14_20_Noviembre` | Completa: 5 personas de Tecnología. **No cargada todavía** |
| `01_Mallas_David_Acero (9) (1) (1)` | 120 personas, 9 coordinadores de T&T. Lina Páez (1022424860) con la semana repetida: la pantalla rechaza los dos bloques ("más de una fila para ese día"). Se quitó el segundo bloque → `01_Mallas_David_Acero_14_20_Noviembre.xlsx` |
| `01_Mallas_Nuncira_Santiago (11) (1)OP` | 183 personas, 13 coordinadores, 0 errores. 17 en Teletrabajo |
| Giovanny Ospina | Sigue vacía, pendiente que la llene |

Rarezas que el lector ya resuelve: fechas mezcladas (serie de Excel y texto `14/11/2026`, ambas DD/MM bien leídas),
"Libre" escrito en Entrada (= descanso), primera columna sin encabezado, nombres con espacio inicial.

**SQL generados** (`Descargas/horarios_malla_TyT_14_20_nov.sql` y `horarios_malla_Nuncira_14_20_nov.sql`):
mismo esquema que `horarios_malla_24_30_oct.sql`. Tabla temporal por cédula, `SELECT` de cédulas sin ficha activa,
`INSERT … SELECT … ON DUPLICATE KEY UPDATE` sobre (users_company_id, fecha), solo contratos `activo`/`periodo_prueba`,
tolerancia 0 (086), sin plantilla (la vista muestra "Turno" en vez de "Malla HH:MM-HH:MM"), notas `Malla` /
`Malla: Libre`, en una transacción e idempotente.
- **T&T:** sin modalidad (todo Presencial, queda la del contrato). En local: 749 filas (107 personas × 7).
- **Nuncira:** con modalidad, Presencial → `presencial`, Teletrabajo → `virtual`; los descansos no la tocan
  (`COALESCE(VALUES(modalidad), horario_asignado.modalidad)`). **Ojo:** la tabla temporal no puede tener una columna
  `modalidad`: en el `ON DUPLICATE KEY UPDATE` de un `INSERT … SELECT` MySQL la marca ambigua (error "Column
  'modalidad' in field list is ambiguous"). Se llamó `modalidad_dia`. En local: 1.183 filas (169 × 7: 837
  presenciales, 97 virtuales, 249 descansos).
- **Cédulas que no cruzan:** Adriannys Guédez viene como 1402568 (ficha 6001402568) y Edgar Gamez como 6776237 (ficha
  6006776237). Se mandan las dos cédulas y solo cruza la que existe. Parecen PPT con el prefijo 600 cortado.
- **Lina Páez** está en las dos mallas con horas distintas de martes a viernes: T&T/Kevin 08:00-17:00 y
  Nuncira/Hellen 08:30-17:30. Quedó con la de T&T y se excluyó del SQL de Nuncira hasta que confirmen cuál vale.

**En producción (2026-11-14):** ambos SQL corridos y `node scripts/recalcularJornadas.js --desde=2026-11-14
--hasta=2026-11-14` después de cada uno (88 y luego 149 jornadas). Verificado con
`asislockConsultaService.horarioPorCedula`, que es lo mismo que consulta AsisLock (§58):
- 1000212934 tiene 14-nov 08:00-12:00 y 15-nov descanso ("Malla: Libre", horas en `null` a propósito para que
  AsisLock no lea 00:00 como turno).
- 1000379456 tiene 17-nov 10:30-20:00 con `modalidad: virtual`, `modalidad_origen: horario`.

Con esto se confirma además que la migración 100 y el código de §58 están en producción. AsisLock no necesita
aviso: consulta el horario en vivo.

**Subir después el mismo Excel desde la cuenta de Kevin** no rompe nada. Las horas son las mismas, los descansos salen
"Igual" y los turnos salen "Reemplaza" (la malla trae modalidad `presencial` y el SQL de T&T la dejó NULL). Al
aplicar solo agrega la plantilla "Malla …", la modalidad y el autor. A los que no son de su equipo los omite.

**Pendientes:**
- 13 cédulas de cada malla que no existían en local (ingresos recientes). Si en producción no tienen ficha, se
  cargan volviendo a correr el mismo SQL cuando RRHH las cree.
- 15 personas del equipo de Kevin sin fila en la malla de T&T, más Hellen Martínez y Kevin Buitrago.
- Decidir el horario de Lina Páez.
- Cargar la malla de David López.
- La de Giovanny Ospina, que llegó vacía.
- La vista "Horarios del equipo" va de lunes a domingo y la malla de sábado a viernes. En la semana del 9 al 15, el
  miércoles a viernes muestran la malla anterior (días pasados) y el sábado y domingo la nueva. No es un error.

## 68. El Director de Tecnología consulta la asistencia de todas las campañas (2026-11-17)

**Pedido:** el empleado con cargo Director de Tecnología ve la asistencia de todas las campañas y su histórico.
Al entrar a Equipo ve **su equipo**, y con un filtro cambia entre campañas. Sin migración.

**Quién:** se decide por el **cargo del contrato activo** (`equipoRepository.cargoDe`), en cada petición, como el
resto de permisos del equipo. La lista vive en `domain/asistencia/vistaTodasCampanias.js`
(`CARGOS_VISTA_TODAS_CAMPANIAS = ['DIRECTOR DE TECNOLOGIA']`) y se compara sin tildes ni mayúsculas. No es un rol
ni una bandera por usuario: si RRHH cambia el cargo, el permiso lo sigue. En local lo tiene David Eduardo López
Cuartas (ficha 49, entra con su cédula).

**Solo consulta.** En vivo, histórico mensual y trazabilidad de cualquier empleado con contrato activo. Lo que
escribe (horarios, horas extra, correcciones, cambios de turno, retiros RM) sigue siendo solo para su equipo:
`canDirigirEquipo` + `assertEmpleadoACargo` no cambiaron. Novedades y Retiros también siguen siendo de su equipo.

**Backend (`equipoService`):**
- `veTodasLasCampaniasDe(id)` y `assertVeTodasLasCampanias`. `puedeVerEquipo` (y por tanto `canVerEquipo`)
  también deja pasar a quien ve todas, aunque no tenga personal a cargo.
- `GET /equipo/permisos` agrega `ver_todas_campanias`.
- `GET /equipo/campanias`: campañas con personal activo y su conteo (`empleadoRepository.findCampaniasConEmpleados`). 403 a los demás.
- `GET /equipo`: sin filtros = su árbol, como antes. `?alcance=todas` o `?campania_id=N` = gente activa de
  todas o de esa campaña (`findActivosPorCampania`) por el mismo `estadoEnVivo`. Validador `equipoQuerySchema`.
- `GET /equipo/resumen-mensual?periodo&campania_id`: el mes de una campaña con la misma forma que el del equipo
  (`personasDelMes`). **Todas a la vez no:** el histórico se arma persona por persona con el cierre de días
  pasados, y con ~400 personas sería pesado. El comparativo de toda la empresa es el de financiera.
- `assertEmpleadoEnArbol` (jornadas y trazabilidad del equipo) acepta además a cualquier empleado activo para
  quien ve todas las campañas.

**Frontend:** `hooks/useAlcanceEquipo.js` (permisos + campañas; alcance en la URL `?campania=todas|<id>`) y
`FiltroCampaniaEquipo.jsx` ("Mi equipo" primero, "Todas las campañas" solo en Hoy). Los usan `EquipoAsistencia`
(Hoy) y `EquipoMensual` (Histórico). `SelectorVistaEquipo` conserva la campaña entre Hoy e Histórico, y la
trazabilidad vuelve al alcance de donde vino. El subtítulo dice "· solo consulta" fuera de su equipo.

**Avisos en vivo:** fuera de su equipo no recibe los avisos por socket (no está en la sala de monitores, que es de
financiera). Esa vista se refresca con el sondeo de 30 s.

**Verificación (local):** 370 pruebas unitarias. Por HTTP, con la sesión de cédula de David: su equipo 11,
todas 390, 18 campañas, BACK 19 en vivo y 19 en el histórico, `alcance=otra` da 400. Un jefe sin el cargo (ficha 7)
recibe 403 en `alcance=todas`, `/equipo/campanias` y en la trazabilidad de alguien ajeno, y sigue viendo sus 5.
Lint y build del frontend sin errores. En el navegador como David: entra con "11 personas a tu cargo" y "Mi equipo"; "Todas las campañas" muestra 390 · solo consulta; BACK pasa a Histórico con 19 personas; el detalle de un agente de BACK abre su trazabilidad y "Volver al equipo" regresa a BACK. Sin errores en consola.

**Estado (2026-11-17):** en `main`, backend `156f6a2` (PR #68) y frontend `53fbb37`. El merge del backend chocó solo en
la línea del conteo de pruebas de `CLAUDE.md` (la §68 contra el cruce con Aware del PR #64) y se resolvió en `3381ed0`.
El backend está desplegado: `9d3e272` en el servidor, pm2 reiniciado. El despliegue del frontend (pull + `npm run build`)
queda por confirmar. Despliegue conjunto: el frontend llama `GET /equipo/campanias`, que no existe sin el backend.

## 69. AsisLock y los PPT: Gestor acepta el número sin el prefijo 600 (2026-11-17)

**Problema:** Edgar David Gamez Mendoza tiene en Gestor la ficha **6006776237** (tipo PPT) y en AsisLock aparece como
**6776237**. AsisLock no le traía el horario: `GET /api/integraciones/asislock/v1/empleados/6776237/horario` respondía
404 `EMPLEADO_NO_ENCONTRADO`. Sus logins y logouts también se rechazaban como `empleado_no_encontrado`, así que
no se le registraban las jornadas. En local, las 4 fichas tipo PPT siguen el mismo formato (`600` + 7 dígitos), y
Adriannys Guédez (6001402568 / 1402568) está en el mismo caso. En la malla de la §67 ya venían así.

**Arreglo (sin migración, sin tocar datos):** cuando la cédula exacta no existe y es un número de 7 dígitos, Gestor
la busca como `600` + número **solo entre fichas tipo PPT**. La cédula exacta siempre gana.
- `domain/asistencia/asislock.js`: `cedulaPptConPrefijo` (con pruebas).
- `empleadoRepository.findPptPorNumero` (join a `tipo_identificacion.codigo = 'PPT'`).
- `services/asistencia/fichaPorCedulaService.js`: `fichasPorCedula`, que usan la consulta por cédula de AsisLock
  (`asislockConsultaService.resolverEmpleado`, §58) y la recepción de logins (`asislockService`, §18).
- La respuesta devuelve la cédula tal como la mandó AsisLock.
- No se cambió el molinete ni el cargue de mallas por Excel.

**Logins ya rechazados:** quedan en `asislock_registro` con `resultado = 'rechazado'` y `motivo =
'empleado_no_encontrado'`. Si AsisLock los reenvía, Gestor los procesa de nuevo, porque solo los no rechazados
cuentan como duplicado. Pero aplica el límite `asislock_max_horas_atraso` (72 h): lo más viejo se vuelve a
rechazar. Para ver cuántos hay en producción:

```sql
SELECT usuario, DATE(ocurrido_en) dia, COUNT(*) n
  FROM asislock_registro
 WHERE motivo = 'empleado_no_encontrado' AND usuario IN ('6776237', '1402568')
 GROUP BY usuario, dia ORDER BY dia;
```

**Verificación (local):** 375 pruebas unitarias. `fichasPorCedula('6776237')` → ficha 180 (Edgar);
`'1402568'` → 162 (Adriannys); `'9999999'` → ninguna; una CC de 10 dígitos sigue exacta.
`horarioPorCedula('6776237')` devuelve a Edgar con sus días del 14 al 17 de noviembre.

### 69.1 Recuperar los logins rechazados: `scripts/recuperarRechazadosAsislock.js`

Mientras Gestor no lo encontraba, los logins y logouts de Edgar se rechazaron. Esos días le aparecen como
ausente o sin jornada aunque trabajó, y eso pasa al reporte mensual y a nómina. Los avisos quedaron completos en
`asislock_registro` (hora, estado de conexión, IP, llave), así que el script los vuelve a procesar:

```bash
node scripts/recuperarRechazadosAsislock.js --cedulas=6776237                     # simulación: qué haría
node scripts/recuperarRechazadosAsislock.js --cedulas=6776237,1402568 --aplicar   # Edgar y Adriannys
# opcional: --desde=2026-11-01 --hasta=2026-11-17 (fecha Bogotá, ambas incluidas)
```

- La cédula va como la manda AsisLock (sin el 600). Solo toma los `rechazado` con motivo `empleado_no_encontrado`
  que hoy sí encuentran ficha (`fichasPorCedula`).
- Usa el mismo flujo que un aviso nuevo (`asislockService.reprocesarRechazados` → `procesarEvento`): misma decisión de
  entrada, pausas, desconexión y salida, y la misma bitácora. Va en orden cronológico, con la hora original y la llave
  original, así que sobrescribe la fila rechazada. **No** aplica el límite de 72 h (`asislock_max_horas_atraso`), que es
  para los reenvíos de AsisLock.
- Después cierra los días ya pasados que cambió (`cierreService.normalizarSiEsPasada`), como el cierre nocturno.
- Es idempotente: un aviso recuperado deja de estar rechazado y no se vuelve a tomar.
- Si el día ya tenía una jornada `ausente` del cierre (tenía horario y no marcó), el login la retoma y se recalcula.

**Verificación (local):** se sembraron dos avisos rechazados de 6776237 del 14-nov (login 08:00 y logout 17:00).
La simulación los listó con la ficha 180. Con `--aplicar` quedaron `registrado` (entrada / desconexión) y la jornada
finalizada con 540 min. Una segunda corrida encontró 0. Los datos de prueba se borraron.

**Producción:** correr primero la simulación, después de desplegar el arreglo del §69 (sin él, `fichasPorCedula` no
encuentra la ficha y todo sale `sigue_sin_ficha`).

**Corrección (`44768de`):** la primera corrida con `--aplicar` en producción guardó todo, pero terminó con
`TypeError: Cannot read properties of undefined (reading 'once')` en `mysql2/lib/base/pool.js`. Cada evento registrado
lanza `notificarCambioJornada` sin `await`, y sus consultas (`ancestrosDe`, `directorUserIdDe`) llegaban después de
`db.end()`. Ahora el script sale con `process.exit`, como `recalcularJornadas.js` y `cerrarJornadasDelDia.js`. Fuera del
servidor ese aviso no tiene destinatario, así que no se pierde nada. Además, "Días pasados normalizados" ya no lista
el día de hoy, que antes salía como "sin cambios".

### 69.2 Estado en producción (2026-11-17)

- **Desplegado:** `66aedee` (arreglo), `ada971f` (script) y `44768de` (corrección), en el servidor como `9d3e272`, con pm2
  reiniciado. Desde ahí, AsisLock encuentra a los PPT con el número corto, les trae el horario y sus logins entran.
- **Fichas en producción:** Edgar = **169**, Adriannys = **151** (en local son 180 y 162).
- **Simulación completa (23-oct → 17-nov):** 63 avisos rechazados entre los dos, todos con ficha, pero muchos días solo
  tienen login, sin logout. Esos días el cierre pone la salida a la hora de salida del horario y, **si no hay horario, a
  las 23:59**, con lo que la jornada quedaría inflada (p. ej. 23-oct, login 8:27 → ~15 h).
- **Decisión:** **no** recuperar el histórico del 23-oct al 16-nov, solo hoy. Esos días quedan como estaban: `ausente` si
  tenían horario, sin jornada si no. Los avisos siguen en `asislock_registro`; si RRHH o financiera piden corregirlos,
  revisar primero `horario_asignado` de esos días y correr el script con `--desde/--hasta` solo en los que tengan horario.
- **Recuperado hoy (Edgar, `--desde=2026-11-17 --hasta=2026-11-17 --aplicar`):** #8923 login 7:57 → `registrado
  (entrada)`; #8926 login 7:57 → `ignorado [ya_conectado]`; #9049 logout 8:37 → `registrado (desconexion)`;
  #9053 login 8:39 → `registrado (reconexion)`.
- **Adriannys hoy:** la simulación dio 0 rechazados, no hubo nada que recuperar.
- **Otras 13 cédulas con rechazos hoy** (`empleado_no_encontrado`, 1–4 avisos cada una, entre las 9:07 y las 10:34):
  1001047557, 1003033501, 1006424143, 1007629736, 1007934532, 1010034519, 1011093528, 1012317550, 1012319327,
  1019605166, 1030594604, 1032480465 y 1141314707. Son CC de 10 dígitos **sin ficha en Gestor**; no es el caso PPT.
  Parecen ingresos que empezaron a usar AsisLock antes de que RRHH los registrara. **Pendiente de RRHH:** crear sus
  fichas. Después se recuperan con
  `node scripts/recuperarRechazadosAsislock.js --cedulas=<las 13> --desde=2026-11-17 [--aplicar]` (sin `--hasta`, para
  incluir los días que pasen mientras tanto).


## 70. Rediseño de Equipo (Hoy e Histórico): tiempo total, acumulado y veces por estado, gráficas (2026-11-18)

Pedido del usuario a partir de dos referencias en Descargas (`ejemplo.jpg` y `Dashboard.png`). Solo frontend, salvo
tres campos nuevos de `GET /asistencia/equipo`. **Sin migración.** Backend y frontend se despliegan juntos: sin el
backend nuevo, las columnas por estado y el tiempo total salen en "—".

### 70.1 Vista Hoy (`MonitorEquipo.jsx`)

- Diseño de `Dashboard.png`: encabezado con ícono, mosaicos por estado con su color y barra inferior (siguen filtrando),
  leyenda junto al buscador, tabla con encabezado azul marino e íconos, filas blancas alternas y el estado en pastilla.
  Colores por estado en las clases `.ai-st--<clave>` de `components.css` (las comparten mosaicos, leyenda y pastillas).
- Columnas: Hora Login (con pastilla roja **"Tarde +Xh YYm"** si `minutos_tarde > 0`) · Nombre · **Horario** del día
  (`turno`; "Descanso" / "Sin horario") · Estado · **Tiempo total** · **Tiempo disponible** · Break · Baño · Almuerzo ·
  Capacitación · Desconectado.
- **Tiempo total** = desde la entrada (primer login), sin detenerse en pausas ni desconexiones; se detiene en la salida o
  en el tope de una desconexión (§42). Sale de `segundos_en_jornada` + `jornada_corre`.
- **Tiempo disponible** = acumulado del día conectado (laborado sin capacitación). Solo suma estando Conectado.
- **Columnas de pausa**: estando en ese estado, la pastilla cuenta desde que entró **esta vez** (`segundos_en_estado`)
  y debajo va "Acum. HH:MM:SS · N veces"; fuera de él, el acumulado del día y las veces. Volver a entrar reinicia la
  pastilla y suma una vez.
- El contador "tiempo en el estado actual" ya no tiene columna propia: vive en la pastilla de la columna del estado.

### 70.2 Backend

- `domain/asistencia/calcularJornada.js` devuelve además `segundosPorEstado` (conectado, break, bano, almuerzo,
  capacitacion, desconectado; sin redondear, a `ahora`) y `vecesPorEstado` (cada `inicio_<pausa>` y cada
  `inicio_desconexion` que abre una desconexión). `null` sin entrada.
- `services/asistencia/equipoService.js` (`estadoEnVivo`) los expone como `segundos_por_estado`, `veces_por_estado`,
  `segundos_en_jornada` y `jornada_corre`. Campos nuevos; nada cambió de forma.
- Tests: 3 nuevos en `tests/asistencia/calcularJornada.test.js` (378 en total).

### 70.3 Vista Histórico (`EquipoMensual.jsx` + `GraficasEquipoMes.jsx`)

- Mismo diseño que Hoy: los KPIs pasan a mosaicos (se suma Horas trabajadas), barra de filtros, calendario en panel con
  encabezado azul marino y tabla de detalle con íconos, avatar, pastillas en ausencias / días tarde / puntualidad y fila
  de total. Es la misma pantalla para coordinadores (`/asistencia`) y jefes (`/operaciones`).
- Selector **Tabla | Gráfica** sobre el detalle por empleado (abre en Tabla). Dos gráficas de barras apiladas en HTML
  (no chart.js, para tomar los tokens de tema): **Asistencia del mes** en días (puntual · tarde · ausente, con la
  puntualidad al final, de menor a mayor) y **Distribución del tiempo** en horas (disponible · capacitación · break ·
  baño · almuerzo · extra, de más a menos horas en pausas). "Disponible" = trabajadas − capacitación − extra, para no
  contar dos veces. Detalle al pasar el mouse, clic a la trazabilidad, mismos filtros, primeras 20 + "Ver las N".
- Colores `--gm-*` validados con el validador de paletas del skill `dataviz` en claro y oscuro (el ámbar tiene su tono
  en oscuro). El orden de las series es el validado: no reordenarlas.

### 70.4 Pendientes

- Novedades y Retiros siguen con el diseño anterior.
- Barra horizontal de ~15 px en las páginas con scroll vertical: el contenedor general mide `100vw`. No es de este cambio. **Corregida el 2026-11-25** (Fase 0 de `claude/plan rediseno vistas.md`: `#root` a `width: 100%`). Las piezas de este diseño ya son reutilizables en `src/components/ui/`.

## 71. Novedades de RRHH en Equipo: sin "No ha llegado" ni ausencia cuando hay novedad (2026-11-18)

Pedido: si RRHH cargó una novedad (incapacidad, vacaciones, licencia, suspensión…) que cubre el día, los jefes,
directores y coordinadores no deben ver "No ha llegado" (Hoy) ni "Ausente" (Histórico), y debe haber un distintivo.
**Sin migración**: se cruza `novedad_rrhh` (por su contrato) al consultar.

- **Regla** (`domain/asistencia/novedadesAsistencia.js`, puro): una novedad cubre de `fecha_inicial` a
  `fecha_final` (sin final = un día). Todos los tipos cubren el día completo **menos "Horas de votacion"**
  (`TIPOS_PARCIALES`): esa se muestra, pero el día se mide como cualquier otro. Si dos se cruzan, gana la que cubre.
- **No se toca la jornada guardada**: el cierre puede haber dejado el día `ausente`; el cruce es al consultar, así
  que una novedad cargada días después corrige también los días ya cerrados.
- **Hoy** (`equipoService.estadoEnVivo`, lo usan coordinador, jefes/directores y "Asistencia en vivo" de
  financiera): cada persona trae `novedad = { id, tipo, desde, hasta, cubre_dia }` y `no_ha_llegado` es falso si
  la novedad cubre el día. Una consulta para todo el equipo (`novedadEquipoRepository.vigentesDe`, solo tipo y
  fechas, nada de diagnóstico).
- **Histórico** (`resumenDeJornadas(jornadas, novedadesPorFecha)`): un día cubierto en que no trabajó no suma en
  `ausencias` sino en `dias_novedad`, y en la grilla va como `estado: 'novedad'` (también los días sin jornada, p.
  ej. vacaciones sin horario). Si trabajó igual, el día sigue trabajado y lleva la novedad. Solo **hasta hoy**:
  unas vacaciones que siguen no cuentan días futuros. `totalesEquipo` suma `dias_novedad`.
- **Frontend**: estado/pastilla "Incapacidad", "Vacaciones"… (`utils/novedadesAsistencia.js`), mosaico/pestaña
  "Con novedad", distintivo `NovedadChip` junto al nombre (tipo completo y fechas en el title), celda "Novedad RRHH"
  en el calendario, columna "Con novedad" y serie en la gráfica de asistencia. Color ciruela `#a8338f`, validado
  con puntual/tarde/ausente en claro y oscuro.
- Tests: `tests/asistencia/novedadesAsistencia.test.js` (7; 385 en total).
- **Por confirmar con el negocio**: si "Horas de votacion" debe cubrir el día y si "Suspensiones" debe verse como
  novedad (hoy sí) o como ausencia.

### 71.1 Financiera también ve las novedades (2026-11-18)

- **Hoy** ("Asistencia en vivo") ya las tenía: usa `estadoEnVivo`.
- **Histórico mensual** (`financieraService.resumenMensual`) sumaba las ausencias en SQL sin cruzar novedades.
  Ahora `conNovedades` trae las novedades de los activos del rango (`resumenMensualRepository.novedadesDeActivos`,
  hasta hoy) y el estado de sus jornadas (`estadosDia`), y corrige cada agregado con
  `ajustarAgregado` (dominio, misma regla que `resumenDeJornadas`): resta las ausencias cubiertas y suma
  `dias_novedad`. Quien solo tuvo novedad, sin jornadas, entra con ceros para contar en su campaña. Se aplica
  también al mes anterior (tendencia).
- El detalle de una campaña arma la grilla con `resumenDeJornadas(..., novedades).dias`: el calendario marca
  qué días tuvo novedad cada persona (tipo en el title), con KPI "Días con novedad", columna "Con novedad",
  distintivo junto al nombre y columnas en los dos CSV.
- Test de `ajustarAgregado` (386 en total).

## 72. Retraso exacto de la llegada, sin redondear (2026-11-18)

Pedido: una entrada a las 08:45:41 con turno de las 08:00 mostraba "+46 min tarde"; debe decir **45:41**, en todos
los lugares y para todos los roles.

- El dominio ya calculaba el retraso exacto; `calcularJornada` lo redondeaba (`Math.round`) al devolver
  `minutosTarde`. Ahora devuelve además **`segundosTarde`** (sin redondear). `minutosTarde` no cambia: es el que
  decide si el día fue puntual o tarde y el que suma la puntualidad.
- **Migración 103**: `jornada.segundos_tarde` (INT, 0 por defecto), que `actualizarTotales` escribe junto a
  `minutos_tarde`. Rellena el histórico con la misma regla del cálculo (entrada real − (hora de entrada del horario
  del día + 5 h + tolerancia)), solo días tarde que no son de descanso; lo que no cuadre con `minutos_tarde` queda
  en minutos × 60. En local las 12 jornadas tarde coincidieron con el cálculo del dominio. **Va antes del código.**
- Los segundos llegan a Hoy (`segundos_tarde` en `estadoEnVivo` y en `mi-jornada`), a la trazabilidad
  (`segundosTarde`), al histórico del equipo y de financiera (suma `segundos_tarde` y por día) y a Mis estadísticas
  (`segundos_tarde_acumulados`).
- Frontend: `tardeExacto(segundos, minutos)` (`utils/llegadaAsistencia.js`) → "45:41 min" o "1:05:41 h"; en
  Mi jornada, trazabilidad, Equipo Hoy (coordinador y jefes/directores/financiera), histórico del equipo y de
  financiera (calendario, tabla y CSV, columna "Tiempo tarde") y Mis estadísticas.
- Test en `calcularJornada.test.js` (387 en total).
- **Por decidir con el negocio**: como `minutos_tarde` sigue redondeado, quien llega menos de 30 s tarde cuenta como
  puntual. Sin tolerancia (§52) podría pedirse que cualquier segundo cuente como tarde; es cambiar el redondeo por
  `segundosTarde > 0` y recalcular.

## 73. Días de descanso marcados en Hoy y en el Histórico (2026-11-18)

Antes el descanso nunca contaba como ausencia ni como "No ha llegado", pero en Hoy se veía como "Sin iniciar"/"Aún no
llega" y en el Histórico como una celda vacía, igual que un día sin horario. Sin migración.

- **Regla**: el día de descanso es el `horario_asignado.es_descanso` de la malla. Si la persona trabaja ese día, sale
  con su estado real. Una novedad de RRHH que cubre el día manda sobre el descanso (§71).
- **Hoy** (solo frontend; `estadoEnVivo` ya mandaba `turno.es_descanso`): estado "Descanso" en vez de "Sin iniciar",
  con mosaico propio en la vista del coordinador y pestaña + KPI en la de jefes/directores/financiera.
- **Histórico**: `resumenDeJornadas(jornadas, novedades, descansos)` marca `estado: 'descanso'` en la grilla (con o
  sin jornada) y cuenta `dias_descanso`; nunca suma ausencia. El del equipo lee los horarios del mes en una consulta
  (`findRangoPorEmpleados`); el de financiera usa los turnos que ya traía. Se marcan los descansos del **mes completo**,
  también los que vienen: son la malla, no hechos.
- **Color**: rayas diagonales cian (`#06b6d4`), validado con los colores del calendario; la textura lo distingue del
  Baño (cian sólido) en los mosaicos. Celda "Descanso" en el calendario y su leyenda, y KPI "Días de descanso".
- Test en `novedadesAsistencia.test.js` (388 en total).

## 74. El Director de Tecnología consulta los horarios de todas las campañas (2026-11-18)

Extiende §68 a la pantalla de Horarios (`/operaciones/horarios`). Sin migración.

- Entra viendo su equipo, como siempre, con todo lo de gestión. Con el filtro "Mi equipo / Todas las campañas /
  <campaña>" (el mismo de Equipo, `?campania=` en la URL) ve la semana de horarios de esa gente en **solo consulta**:
  sin "Nueva plantilla", "Cargar malla" ni "Asignar horario", las celdas no se abren y el panel de la izquierda pasa a
  "Turnos de la semana" (las plantillas que usan esos horarios, sin editar ni borrar).
- Backend: `GET /horarios` acepta `alcance=todas` o `campania_id` (`consultarHorariosQuerySchema`). Con alcance,
  `horarioService.consultarHorarios` exige `veTodasLasCampaniasDe` (si no, 403) y trae los horarios de los activos de
  la campaña en una consulta (`findRangoPorEmpleados`). Asignar, editar y borrar siguen con `assertEmpleadoACargo`.
- Probado en local con su ficha (49), semana 26-oct a 1-nov: su equipo 15 horarios, una campaña 355, todas 1.145; un
  jefe normal con `alcance=todas` recibe 403.

## 75. Plantilla de cargue de la malla con el equipo del jefe (2026-11-23)

Pedido: cuando los jefes cargan la malla de horarios en Excel (§55), que puedan descargar una plantilla con los campos
del cargue y los datos de su equipo (documento, nombre, cargo y centro de costo), para que solo pongan los horarios,
con una casilla explícita de Presencial o Trabajo en casa.

- **Dónde:** Horarios → Cargar malla (`CargarMallaModal.jsx`). Paso 1 "Descarga la plantilla de tu equipo", con Desde y
  Hasta (por defecto hoy y los 6 días siguientes). Paso 2: subir la malla como siempre.
- **API:** `GET /api/asistencia/horarios/malla/plantilla?desde=&hasta=` con `canDirigirEquipo`. Devuelve el .xlsx
  (`plantilla_malla_<desde>_a_<hasta>.xlsx`) y `X-Total-Personas`. El rango empieza hoy o después, en orden, hasta 62
  días (`ReglaAsistenciaError`); sin personal a cargo responde 422.
- **Quién sale:** el equipo directo (`equipoRepository.listaEmpleadosACargo`, el mismo al que se aplica la malla), con la
  modalidad del contrato (la consulta ahora trae `modalidad_contrato`).
- **Hoja Malla** (primera, la que lee la carga): Cedula, Nombre, Cargo, Centro de costo, Fecha, Entrada, Salida,
  Almuerzo, Novedad y Modelo Trabajo. Una fila por persona y día, ordenada por nombre. La fecha es fecha real (§60).
  - Si la persona ya tiene horario ese día se precarga (horas, almuerzo como duración y la modalidad del día). Un
    descanso trae su novedad en Novedad (`novedadDeDescanso`, LIBRE si las notas no dicen otra).
  - Modelo Trabajo viene con la modalidad del día o la del contrato: "Presencial" o "Trabajo en casa"; híbrido queda
    vacío para que lo diga el jefe.
  - **Listas desplegables** en Novedad (LIBRE, INC, VACACIONES, RETIRO, SUSPENSION, LNR, LR) y en Modelo Trabajo
    (Presencial, Trabajo en casa). SheetJS CE no escribe validaciones: `utils/excelListas.js` las agrega al XML de la
    hoja dentro del zip (`XLSX.CFB`), en el orden del esquema (antes de `ignoredErrors`).
- **Hoja Instrucciones:** cómo llenar horas, almuerzo, descansos y modalidad.
- **Cambio en la lectura de la malla:** una fila sin Entrada, sin Salida y sin Novedad ya no es error. Es un día que el
  jefe no llenó: se omite y se cuenta en `sinDiligenciar` (en la vista previa, `resumen.sin_diligenciar`). Una fila con
  solo una de las horas sigue siendo error.
- Lógica pura en `domain/asistencia/plantillaMalla.js`. Pruebas en `tests/asistencia/plantillaMalla.test.js`, incluida
  la vuelta completa: generar la plantilla, llenarla y leerla con `leerMalla` (445 tests).
- Probado en local con un jefe de 152 personas (1.064 filas, 125 KB): la plantilla vacía da 0 cambios y 1.064 sin
  diligenciar. La abrí en Excel (sin reparación, listas activas), llené un turno de 8:00 a 17:00 con 30 min y "Trabajo
  en casa" y un LIBRE, la guardé desde Excel y la vista previa dio 2 nuevos: el turno virtual y el descanso.
- Sin migración.

### 75.1 Novedad DESCANSO (2026-11-23)

Pedido: "para el descanso agregar un distintivo o novedad que diga descanso".

- `NOVEDADES_DESCANSO` empieza ahora por **DESCANSO** y la lista desplegable de Novedad de la plantilla la ofrece primero.
  LIBRE se sigue aceptando, para las mallas que ya lo traen.
- Nota del horario: DESCANSO → "Descanso", LIBRE → "Libre". Entrada 00:00 sin novedad ahora queda "Descanso" (antes
  "Libre").
- La plantilla precarga DESCANSO en los descansos que ya existían, incluidos los guardados como "Libre"
  (`novedadDeDescanso`). INC, VACACIONES y las demás se conservan.
- Vista previa de la malla: un descanso con nota "Descanso" o "Libre" se muestra solo como "Descanso".
- **Desplegar antes de subir una malla con DESCANSO:** el código anterior no conoce esa novedad y marcaría la fila con
  error ("Hora de entrada vacía").

### 75.2 Solo activos de su equipo, retirados con su motivo y nada antes del ingreso (2026-11-23)

Pedido: "solo se le cargan horarios a las personas activas; siempre que se genere la plantilla de cada jefe debe
consultar si está activo el empleado y si corresponde a su equipo".

- **Qué pasó con la plantilla de Kevin Buitrago:** se descargó a las 11:02 y RRHH registró a las 11:03-11:05 el retiro
  (al 20-nov) de Sharon Otálvaro, Ana María Rodríguez y Jaider Apolinar. Al generarla estaban activos, por eso salieron.
  La plantilla es una foto del momento en que se descarga.
- **Al generar la plantilla** (ya era así desde §75): `listaEmpleadosACargo` trae solo el equipo directo (gestor = el
  jefe), con contrato `activo`/`periodo_prueba`, el último contrato y sin retiro registrado. Desde aquí, además, no
  incluye los días anteriores a la fecha de ingreso.
- **Al subir la malla** se vuelve a consultar todo en ese momento (vista previa y aplicar). Lo nuevo:
  - Un retirado (último contrato no activo o con retiro) sale como **"Retirado en RRHH"** (`retirado`), no como "No está
    a tu cargo" (`empleadoRepository.findNumerosRetirados`).
  - Un día anterior a la fecha de ingreso sale como **"Días antes de su ingreso"** (`antes_ingreso`) y no se carga.
  - Ninguno de los dos se aplica; los dos aparecen en la pestaña Omitidos.
- Pruebas: `planificar` con retirado y antes de ingreso, y la plantilla sin días antes del ingreso (447 tests).

### 75.3 Plantilla ordenada del ingreso más reciente al más antiguo (2026-11-23)

Pedido: "en el descargue de la plantilla de los horarios quiero que se listen del más reciente al más antiguo".

- Las personas de la plantilla van por fecha de ingreso, de la más reciente a la más antigua (los recién ingresados
  arriba), como en el pasivo vacacional (§58.x). Empate por nombre; sin fecha de ingreso, al final. Los días de cada
  persona siguen en orden cronológico.
- Solo cambia `filasPlantilla` (`domain/asistencia/plantillaMalla.js`). Probado con el equipo de Kevin en local:
  del 19-nov-2026 al 08-ago-2023 (448 tests).

## 76. Carga retroactiva de la malla para recalcular llegadas y ausencias (2026-11-23)

Pedido: subir los horarios desde el sábado 21 para recalcular el logueo y ver quién llegó tarde o no llegó. La pantalla
de los jefes no acepta días pasados (§55) y se deja así; esto es una corrección puntual **solo por script**, con
simulación previa.

- `node scripts/cargarMallaRetroactiva.js --archivo=<malla.xlsx> --jefe=<cédula del jefe> --desde=AAAA-MM-DD --hasta=AAAA-MM-DD [--aplicar] [--reporte=<csv>]`
- Rango: solo días que ya pasaron (antes de hoy), en orden, hasta 31 (`domain/asistencia/mallaRetroactiva.js`).
- Usa la misma lectura y el mismo plan de la malla (`horarioService.planDeMalla` con rango): equipo directo del jefe,
  activos, sin retiro y desde su ingreso; omitidos con su motivo (§75.2). Los horarios quedan con la nota
  "Malla retroactiva".
- Después de guardar cada horario recalcula el día (`horarioService.cargarMallaRetroactiva`):
  - **con jornada** (se logueó): si está cerrada, recalcula sus totales con el horario (puntual/tarde, `minutos_tarde`
    y `segundos_tarde`); si quedó abierta, la cierra como el cierre nocturno (`cierreService.normalizarJornada`). En
    ambos casos la enlaza al horario (`jornadaRepository.vincularHorario`).
  - **sin jornada y con turno:** crea la jornada `ausente` (mismo `normalizarJornada`).
  - **descanso:** no genera ausencia; si trabajó ese día, se informa como "trabajo en descanso".
- Todo va en **una transacción**: sin `--aplicar` se deshace al final, así que la simulación da exactamente el mismo
  resultado que el aplicado. Repetirlo no duplica nada: los días ya cargados salen como "ya iguales".
- Las salidas que el cierre nocturno ya puso esos días no se tocan (`jornada_evento` es append-only).
- Arreglos de la lectura de la malla que salieron con el archivo de David Acero (sirven también para la pantalla):
  - `"0"` escrito como texto en Entrada/Salida/Almuerzo = 00:00 (antes era error "Hora de entrada vacía").
  - PPT: la malla trae los 7 dígitos y RRHH guarda 600 + 7 (§69). `mallaHorarios.homologarPpt` busca la ficha con el
    prefijo cuando la de 7 dígitos no está en el equipo (antes salían "Cédula sin ficha en RRHH").
- Probado en local con el equipo de Kevin Buitrago y `01_Mallas_David_Acero (10)` del 21 al 22-nov: 242 horarios de 121
  personas, 0 errores; 4 puntuales, 3 tarde, 129 ausentes (la BD local tiene pocos logueos de esos días) y 106
  descansos. Después de simular, la BD quedó igual; después de aplicar, repetir dio 0 cambios (452 tests).

## 77. Mallas del 21 al 27 de noviembre por SQL y recálculo de llegadas y ausencias (2026-11-23)

Operación de datos como §67: `01_Mallas_David_Acero (10)` (T&T, 125 personas) y `01_Mallas_Nuncira_Santiago 20_11`
(201 personas) en un solo SQL, `Descargas/horarios_mallas_TyT_Nuncira_21_27_nov.sql` (lleva cédulas, **no se versiona**).
Leídas con `leerMalla` vigente: 0 errores; 2.275 días (1.934 turnos —102 en casa— y 341 descansos).

- Mismo esquema que §67 (tabla temporal, upsert por persona y día, tolerancia 0, modalidad `modalidad_dia`), con tres
  mejoras: solo fichas **vigentes** (último contrato activo/periodo de prueba **y sin retiro**, como `CONTRATO_VIGENTE`),
  nunca antes de la fecha de ingreso, y PPT de 7 dígitos cruzado con la ficha `600` + 7 (§69).
- Al final enlaza las jornadas ya creadas del 21 al 23 con su horario (`jornada.horario_asignado_id`).
- Lina Páez vuelve a estar en las dos mallas con horas distintas de lunes a viernes: queda con la de T&T, como en §67.

**Recálculo después del SQL** (21 y 22 ya pasaron; el 23 está en curso):

```
node scripts/cerrarJornadasDelDia.js --fecha=2026-11-21   # ausente a quien tenía turno y no se logueó
node scripts/cerrarJornadasDelDia.js --fecha=2026-11-22
node scripts/recalcularJornadas.js --desde=2026-11-21 --hasta=2026-11-23   # puntual / tarde con el horario
```

- `cerrarJornadasDelDia.js` acepta `--fecha=` (solo días anteriores a hoy); sin ella cierra hoy, como el cron.
- **Corrección:** `recalcularJornadas.js` recalculaba también las jornadas `ausente`, que no tienen eventos, y las dejaba
  en `pendiente`: se perdían las ausencias del rango. Ahora las salta. Lo mismo en `cargarMallaRetroactiva` (§76).
- Las salidas que el cierre nocturno ya puso a las 23:59:59 (días sin horario) se quedan (`jornada_evento` es
  append-only): inflan el tiempo trabajado de ese día, no la llegada ni el tiempo extra (solo cuenta el aprobado).
- Probado en local: 316 personas por día (9 cédulas sin ficha vigente en local); 21-nov 40 logueados (12 tarde) y 225
  ausentes; 22-nov 4 logueados (2 tarde) y 65 ausentes; 23-nov 67 en curso (7 tarde).

**Producción (2026-11-23):** SQL corrido y recálculo hecho. Cierre del 21-nov: 87 jornadas cerradas y 71 ausentes; del
22-nov: 24 cerradas y 12 ausentes; `recalcularJornadas` recalculó 461. Conteo por día (ausentes / tarde / puntual / sin
horario): 21 → 71 / 107 / 73 / 1; 22 → 12 / 24 / 35 / 0; 23 → 0 / 107 / 113 / 1.

- **Producción no tenía crontab** (`no crontab for root`): el cierre nocturno nunca había corrido solo. Se indicó
  instalar `30 4 * * *` (23:30 Bogotá) `cerrarJornadasDelDia.js` y `* * * * *` `despacharEnviosHydra.js`, con logs en
  `/root/logs/`. Instalación sin confirmar; si el 23-nov no quedó cerrado: `cerrarJornadasDelDia.js --fecha=2026-11-23`.
- `despacharEnviosAsislock.js` responde "Canal hacia AsisLock sin configurar": faltan `ASISLOCK_CALLBACK_URL` y
  `ASISLOCK_CALLBACK_API_KEY`, que entrega AsisLock (son su endpoint y su clave, distinta de la `x-api-key` con la que
  ellos nos envían los logins). Se les pidieron el 2026-11-23. Al recibirlas: `.env`, `pm2 restart gestor-backend` y
  cron cada minuto de ese despachador. Los avisos esperan en `asislock_envio_saliente`, no se pierden.
- Pendientes: decidir el horario de Lina Páez del 23 al 27 (T&T 09:00-17:00 o Nuncira 08:30-17:30) y borrar el `.sql`
  con cédulas de Descargas.

## 78. Asistencia en vivo: tarjetas que suman el total, y menú de financiera en dos filas (2026-11-23)

Solo frontend, sin migración. Desplegado el 2026-11-23 (frontend `b8e43a0`, `1c375cd`, `d580ba9`).

**Menú de financiera** (`RecursosHumanosLayout.jsx`): con más de 7 opciones el menú superior no alcanzaba y se perdían
"Cambios de turno" y "Mi asistencia". Ahora, si hay más de 7, los enlaces pasan a una segunda fila (`.ai-subnav`)
debajo de la barra, que se acomoda en varias líneas. Cada enlace lleva `title` con su nombre.

**Asistencia en vivo** (`EquipoAsistencia.jsx`, la usan financiera y los jefes en Equipo → Hoy). Antes las tarjetas
no sumaban el total: faltaba "Terminaron", "En pausa" dejaba fuera a los desconectados de AsisLock (su jornada está
`en_pausa`), la modalidad contaba a todos los del día y "Llegaron tarde" parecía un estado más.

- `ESTADOS_DIA`: siete estados excluyentes, cada persona en uno solo. Son En turno, En pausa (baño, break, almuerzo,
  capacitación y desconectados), Sin iniciar, Terminaron, Ausentes, Con novedad y Descanso. Sus tarjetas suman el total
  y también las pestañas.
- Franja de arriba: "N personas hoy · cada una está en un solo estado". Debajo, "De los X que llegaron hoy (en turno, en
  pausa y terminaron): A a tiempo · T tarde · S sin horario". **La llegada tarde es un desglose de quienes llegaron,
  no un estado:** quien llegó tarde ya está contado en su estado actual. "Tarde" filtra la tabla (pestaña aparte
  "Llegaron tarde"). Al lado va una barra apilada con los siete colores.
- Pie de cada tarjeta con su detalle. En turno muestra presencial/teletrabajo **solo de quienes están en turno**; En
  pausa muestra el desglose por tipo. Las tarjetas son clicables y filtran.
- El badge `finalizada` dice "Terminó".

## 79. AsisLock reporta "Teletrabajo" a todos, también a los presenciales (2026-11-24)

En vivo salía "0 presencial · 54 teletrabajo". La etiqueta no la calcula Gestor: es `conectado_biometrico` del último
login que manda AsisLock (`asislock.modalidadIngreso`, §29). `Presencial` significa huella en el biométrico + molinete y
`Teletrabajo` significa solo el login de AsisLock. No se usan ni la malla ni el contrato.

Verificado en producción el 2026-11-24: los 57 logins del día (56 personas) llegaron con `Teletrabajo`, y 54 de ellas
tienen `presencial` en su malla de hoy (`horario_asignado.modalidad`).

- **No lo causó la carga de horarios por SQL (§77):** ese dato lo envía AsisLock en el login, y el SQL solo escribió
  `horario_asignado`. La malla quedó bien, y la consulta de AsisLock a Gestor (`GET /empleados/:cedula/horario`, §58)
  les devuelve `presencial` con `modalidad_origen: 'horario'`.
- Falla del lado de AsisLock: su login no detecta, o no envía, el paso por el biométrico. Hay que reportárselo.
- Para ver desde cuándo pasa:
  `SELECT fecha_reportada, SUM(conectado_biometrico='Presencial'), SUM(conectado_biometrico='Teletrabajo') FROM asislock_registro WHERE evento='login' AND fecha_reportada >= '2026-11-01' GROUP BY fecha_reportada;`
- Pendiente de decisión del usuario:
  - el mensaje a AsisLock;
  - mostrar en la pantalla la modalidad de la malla cuando AsisLock no confirma el biométrico ("Presencial (según
    malla) · AsisLock: teletrabajo"). Sin hacer, porque ocultaría el dato real del ingreso.

## 80. Molinete por intermediario: el servidor del molinete empuja las marcaciones al Gestor (2026-11-24)

Resuelve §54.1 con la opción 1 (intermediario que empuja). Sin migración: usa la 091 (`molinete_marcacion`).

**Servidor del molinete, verificado con el usuario el 2026-11-24:**
- `HADES`, IP `10.255.255.18`, Windows Server 2016 (`10.0.14393`), ZKBio CVSecurity 6.9.0. Postgres en
  `127.0.0.1:5442`; `psql.exe` en `C:\Program Files\ZKBioCVSecurity\service\zkpostgre\bin`.
- **El Postgres ya solo escucha en localhost.** Desde el PC de desarrollo da `ECONNREFUSED`, y la última marcación
  copiada en local es del 23-nov a las 12:37. La lectura directa de §54 ya no sirve ni desde la oficina: el
  intermediario tiene que correr en HADES.
- HADES llega al Gestor: `/asislock/v1/salud` respondió 401, así que hay salida y solo falta la clave. No tiene `curl`
  ni Node.
- El módulo "API" de la licencia de ZKBio no está activado (es la API REST del fabricante y se licencia aparte). No
  se necesita, porque se lee la base.

**Gestor** (`/api/integraciones/molinete/v1`, montado antes de `express.json()`, como AsisLock):
- `x-api-key` = `MOLINETE_API_KEY` (opcionales `MOLINETE_API_KEY_ANTERIOR` y `MOLINETE_IPS_PERMITIDAS`). Sin ella,
  responde 503. Archivos: `config/integracionMolinete.js` y `middleware/autenticarMolinete.js`.
- `GET /salud`.
- `GET /estado` → `{ desde, departamentos, intervalo_seg, lote }`. `desde` es la última marcación copiada menos el
  solape, o el inicio de hoy; es el mismo cálculo de la lectura directa (`molineteService.inicioDeLectura`). El
  intermediario no guarda estado.
- `POST /marcaciones` `{ marcaciones: [...] }`, hasta 500. Cada fila tiene las columnas de
  `molineteOrigenRepository.findDesde` (`unique_key`, `pin`, `cedula`, `departamento`, `lector`, `event_time`,
  `create_time` como texto en hora de Bogotá).
  - Validación estructural: `validators/molineteSchemas.js`.
  - `molineteService.recibirLote` ordena por hora de marcación y aplica cada fila con el mismo `procesar()` de §54.
    Por eso las reglas son idénticas, y un reenvío da `duplicado`.
  - Un área que no marca por molinete da `fuera_de_area` y no se guarda.
  - Responde los conteos y `errores` por `unique_key`. Esas filas no quedan copiadas y se reenvían.
- `config/molinete.js` ya solo carga `pg` si está `MOLINETE_PG_HOST`.

**Intermediario: repo aparte `gestor-molinete`** (local en `Desktop\MolineteGestor\gestor-molinete`).
- Node 22 portable, `pg` y `dotenv`.
- Cada `intervalo_seg` hace `GET /estado`, lee el Postgres local con la misma consulta y envía solo lo nuevo. Tiene
  una memoria corta de llaves ya confirmadas para no reenviar el solape.
- Si el lote viene lleno, sigue sin esperar. Si falla, espera más entre intentos, hasta 60 s.
- Logs diarios en `logs/`.
- Comandos: `--verificar` y `--una-vez`.
- Se instala como tarea programada "Gestor Molinete" (`instalar-tarea.cmd`, al encender, como SYSTEM; `iniciar.cmd`
  lo relanza si se cae). Pasos en su README.

**Probado en local** (backend en el puerto 5099 contra la BD local, empleado de prueba del seed):
- entrada → `registrado:entrada`;
- segundo paso → `registrado:cruce`;
- área AGENTES → `fuera_de_area`;
- reenvío → `duplicado` ×2;
- `/estado` avanzó a la última marcación menos 2 min;
- sin clave → 401;
- lote vacío → 400.
- La lectura real no se pudo probar desde aquí por lo del localhost: se prueba en HADES con `--verificar`.
- Tests: backend 455, intermediario 2.

**Para producción:**
1. Backend: pull, `MOLINETE_API_KEY` en el `.env` (una cadena aleatoria de 32+ caracteres) y `pm2 restart`. No poner
   `MOLINETE_PG_*` en producción.
2. HADES: seguir el README de `gestor-molinete`, con `GESTOR_URL=http://31.97.138.23:5001/api/integraciones/molinete/v1`
   y la misma clave. Después `--verificar` e `instalar-tarea.cmd`.
3. Lo que quedó pendiente de §54.1:
   - aviso a financiera si el molinete deja de reportar;
   - recalcular un día con marcaciones que llegaron después del cierre;
   - que los jefes del staff asignen horario: sin horario no hay llegada tarde ni salida en vivo (§54).

### 80.1 Revisión de seguridad y arquitectura del intermediario (2026-11-24)

Revisión del intermediario y de su endpoint antes de desplegarlo. Sin migración.

**Gestor:**
- `app.set('trust proxy', 'loopback')` en `index.js`: detrás de nginx, `req.ip` y `req.secure` salen de
  `X-Forwarded-For` y `X-Forwarded-Proto`. Solo se confía en el proxy local, así que una conexión directa al
  puerto no puede falsearlas. Sin esto, detrás de nginx toda petición tenía IP `127.0.0.1` y
  `MOLINETE_IPS_PERMITIDAS` no servía. Con la conexión directa de hoy al 5001 nada cambia.
- `MOLINETE_SOLO_HTTPS=1` (opcional): rechaza con 401 lo que no llegue por HTTPS. Se activa cuando el
  intermediario ya use la URL https.
- `errores[]` de `POST /marcaciones` devuelve `error_interno`. El detalle, que puede traer SQL, solo va al log.
- `GET /estado` pide lotes de 200 (`lotePorEnvio`, antes 500): un envío lleno se procesa en segundos.
- Vigilancia (`services/asistencia/molineteVigilancia.js`): si el intermediario ya reportó y pasan
  `MOLINETE_ALERTA_MIN` minutos (10 por defecto) sin `GET /estado`, el log registra una vez
  `[molinete] ALERTA: el intermediario no reporta…` y otra línea cuando vuelve. **Sigue pendiente el aviso a
  financiera en el portal.**
- Tests: `tests/asistencia/molineteSeguridad.test.js` (backend 460).

**Intermediario (`gestor-molinete`):**
- **Cursor paginado.** Antes, con más de un lote de marcaciones dentro del solape de 2 min (un equipo que se
  reconecta y entrega horas de golpe), cada pasada releía la misma página, la descartaba por la memoria y,
  como venía llena, seguía con espera 0: quedaba en un ciclo cerrado sin avanzar. Ahora recorre en páginas por
  `(create_time, unique_key)`, hasta 25 por pasada. Si quedan más, espera 1 s, nunca 0.
- **Cola de reintentos** en `datos/reintentos.json`. El "desde" es el máximo copiado menos el solape: una
  marcación que el Gestor devolvió con error podía quedar atrás para siempre, porque las demás del lote sí se
  copiaban. Ahora se reenvía aparte, con espera creciente (10 s → 10 min). A las 24 h se descarta con un error
  en el log.
- **HTTPS obligatorio.** Con `http://` no arranca, salvo con `GESTOR_PERMITIR_HTTP=1`, que se usa para pruebas
  o de forma temporal y deja un aviso al arrancar. El tiempo de espera de cada llamada sube de 15 a 60 s.
- **Tarea como SERVICIO LOCAL** y no como SYSTEM con privilegios máximos:
  - `instalar-tarea.ps1` cierra la carpeta con `icacls`, por SID para que sirva en Windows en español. La
    carpeta queda para Administradores y SYSTEM, con lectura para el servicio y escritura solo en `logs\` y
    `datos\`.
  - Sin límite de 72 h: el `schtasks` anterior dejaba el límite por defecto y Windows detenía la tarea a los
    3 días.
  - `iniciar.cmd` solo usa `node\node.exe`, sin buscar `node` en el PATH.
  - La pausa entre reinicios usa `ping`, porque `timeout` falla sin consola.
  - `errores-proceso.log` se rota al pasar de 10 MB y ya no recibe una copia de cada error.
- `--leer [--desde=FECHA]`: lee la base y muestra un resumen por área, sin enviar nada ni necesitar la clave.
  Es la prueba de acceso a la base en HADES.
- `npm ci --omit=dev` en la instalación.
- Prueba local de punta a punta con un molinete simulado en Postgres: `prueba-local/LEEME.md`.
- Tests: 14.

**HTTPS en el Gestor (preparado, falta hacerlo en el servidor):**
1. Un dominio (o subdominio) con registro A a `31.97.138.23`.
2. En nginx, un `server` para ese dominio:
   ```nginx
   location /api/integraciones/molinete/ {
       proxy_pass http://127.0.0.1:5001;
       proxy_set_header Host $host;
       proxy_set_header X-Forwarded-For $remote_addr;
       proxy_set_header X-Forwarded-Proto $scheme;
       client_max_body_size 1m;
   }
   ```
   Se usa `$remote_addr` y no `$proxy_add_x_forwarded_for` para que el cliente no pueda anteponer una IP falsa.
3. `certbot --nginx -d <dominio>`. Agrega el `listen 443 ssl` y la redirección de 80.
4. En el `.env` del Gestor: `MOLINETE_SOLO_HTTPS=1` y `MOLINETE_IPS_PERMITIDAS=<IP pública de la oficina>`.
   Luego `pm2 restart gestor-backend`.
5. En HADES: `GESTOR_URL=https://<dominio>/api/integraciones/molinete/v1`, quitar `GESTOR_PERMITIR_HTTP` y
   reiniciar la tarea.
6. Cerrar el puerto 5001 a internet (`ufw`) queda para cuando AsisLock y el frontend también usen el dominio:
   hoy AsisLock entra por `http://31.97.138.23:5001` (`docs/asislock/API_AsisLock.md`).

Mientras no haya dominio, se despliega con `GESTOR_PERMITIR_HTTP=1` y la URL http, igual que AsisLock hoy, más
`MOLINETE_IPS_PERMITIDAS` con la IP de la oficina para que la clave sola no baste.
- **Usuario nuevo de solo lectura del molinete (2026-11-24):** `asiste_consulta` en la misma base
  (`biosecurity-boot`, PostgreSQL, puerto 5442, `10.255.255.18`). Reemplaza a `consulta_biometrico` en el `.env`
  del intermediario en HADES; la clave va solo en ese `.env`. Desde el PC de desarrollo el puerto 5442 sigue
  sin responder: se usa desde HADES (`127.0.0.1`).
- **IP pública de la oficina (2026-11-24):** `200.91.204.53`, la salida a internet de HADES según el usuario
  (no responde como servidor en 5001/80/443). Va en `MOLINETE_IPS_PERMITIDAS` del `.env` de producción;
  se confirma en `pm2 logs` con la línea `petición rechazada … desde 200.91.204.53` de la prueba de AsisLock hecha desde HADES.
- **Primera lectura real en HADES (2026-11-24 12:22):** `--leer` con `asiste_consulta` funcionó. El motor es
  **PostgreSQL 9.6.24** (no 9.2.9 como en §54), con zona `America/Bogota`; la última marcación tenía 11 s. Del día:
  STAFF 510 marcaciones / 45 personas, ADMINISTRATIVO 298 / 23, TECNOLOGIA 625 / 11. Otras áreas no se envían:
  AGENTES CLARO, FORMACION, SERVGENERALES, AGENTE OBAMA, CAFETERIA, ASISTE, CLIENTESCLARO, PUSHER y VISITANTES.
  Instalado en `C:\gestor-molinete` con Node v22.23.5 y `npm ci` (0 vulnerabilidades). Falta desplegar el backend
  para `--verificar` e `instalar-tarea.cmd`.

### 80.2 Prueba de punta a punta con HADES real (2026-11-24)

HADES (intermediario en consola, `GESTOR_URL` apuntando temporalmente a un Gestor local en
`10.206.241.39:5099`, regla de firewall solo para `10.255.255.18`) envió las marcaciones del día: 478 en tres
lotes de 200, 378 registradas (54 personas) y 102 `empleado_no_encontrado` (3 cédulas sin ficha en la base
local). Huellas nuevas aparecieron en 2-3 s. Dos correcciones salieron de la prueba:

- **Lectores en español.** HADES nombra los lectores `10.255.255.249-1-Entrada` / `…-2-Salida`, no `-In` /
  `-Out` como suponía §54: todo quedaba `sentido = 'desconocido'` y la salida por lector de salida nunca se
  habría detectado. `sentidoDeLector` (`domain/asistencia/molinete.js`) acepta ambos. Las marcaciones ya
  guardadas con `desconocido` no se corrigen (en producción no había ninguna: la lectura estaba apagada).
- **Cruces en vivo.** Un cruce intermedio se guardaba en `molinete_marcacion` sin avisar por socket, así que el
  "Detalle de hoy" (trazabilidad) solo lo mostraba al recargar. Ahora `molineteService` avisa
  `notificarCambioJornada(..., 'cruce_molinete')` también en los cruces. El frontend no cambia.

### 80.3 En producción (2026-11-24) y HTTPS pendiente

**Despliegue.** `main` con `733a883` + `5ca4d8a` (merge #89), sin migración (la 091 ya estaba). En el `.env` del
Gestor: `MOLINETE_API_KEY` (clave nueva, generada en el servidor) y `MOLINETE_IPS_PERMITIDAS=201.217.215.162`.
**Ojo:** la IP pública con la que sale la oficina es `201.217.215.162` (la misma de AsisLock), no `200.91.204.53`; se
supo por la línea `[molinete] petición rechazada (...) desde <ip>` del log. Se usó `MOLINETE_API_KEY_ANTERIOR` para
cambiar de clave sin cortar y después se borró. Sin `MOLINETE_PG_*`: la lectura directa de §54 sigue apagada.

En HADES: `GESTOR_URL=http://31.97.138.23:5001/api/integraciones/molinete/v1` con `GESTOR_PERMITIR_HTTP=1`,
`--verificar` OK e `instalar-tarea.cmd` (tarea "Gestor Molinete" como SERVICIO LOCAL, un solo `node.exe`). El primer
envío trajo el día completo: 1.818 marcaciones, 1.351 registradas (78 personas), 463 `empleado_no_encontrado` y 8
`jornada_finalizada`. De los rechazos, 450 son `Targeta1`/`Targeta2` (tarjetas, área TECNOLOGIA, no personas), 3 de un
usuario de ADMINISTRATIVO sin cédula en el molinete y 11 de dos cédulas de STAFF sin ficha en RRHH. Ninguna era PPT.

**Pendientes.**
- **HTTPS** (aplazado; no hay dominio todavía). Opciones: (1) subdominio tipo `gestor.asisteing.com` → `31.97.138.23`
  y certbot (lo definitivo); (2) mientras, certificado de Let's Encrypt para la IP (válido en navegadores, dura ~6 días,
  exige cliente ACME reciente y renovación automática; confirmar versión en el servidor); (3) certificado autofirmado
  solo para las integraciones (en HADES con `NODE_EXTRA_CA_CERTS` en `iniciar.cmd`; los navegadores lo rechazan).
  Migración gradual: HTTPS junto al HTTP actual, primero el molinete (`MOLINETE_SOLO_HTTPS=1`, quitar
  `GESTOR_PERMITIR_HTTP`), luego frontend, AsisLock e Hydra, y al final cerrar el HTTP.
- Rotar la clave del molinete (quedó en el chat de la sesión) con `MOLINETE_API_KEY_ANTERIOR`.
- RRHH: fichas de las dos cédulas de STAFF. Administrador del molinete: sacar las tarjetas del área TECNOLOGIA y poner
  la cédula al usuario de ADMINISTRATIVO.

## 81. Sesión de 10 horas, aviso 10 minutos antes y salida inmediata al login (2026-11-25)

**Problema (RRHH, Angie Franco):** registró novedades una por una y no quedaron guardadas. En la consola salía
`401 /api/auth/me` y "Token inválido". La sesión duraba 5 h. Al vencer, el siguiente "Guardar" respondía 401 y el
interceptor de `api.js` la mandaba al login sin avisar. La novedad no se guardaba y lo escrito se perdía. Los demás
errores (validación, 500, soportes) sí salen en el formulario.

**Cambio:**
- **Backend** (`controllers/authController.js`, `duracionSesion` + `sesionPara`):
  - **10 h** para las cuentas de `users` (RRHH, financiera, SST, admin…), que cubren la jornada completa;
  - **10 h** también para quien tiene personal a cargo aunque entre con su cédula (`puedeVerEquipo`, §57: jefes de
    área y gestores que cargan las mallas, coordinadores con el monitor del equipo y los cargos que ven todas las
    campañas, §68). Se calcula al iniciar sesión, así que sigue a RRHH si cambia la jerarquía;
  - **5 h** solo para las demás cuentas de empleado (agentes, `tipo_cuenta: 'empleado'`, §24), que suelen usar
    equipos compartidos.

  Sin migración. Aplica a las sesiones que se abran después del `pm2 restart`; las abiertas conservan sus 5 h.
- **Frontend:**
  - `src/utils/sesion.js` guarda el vencimiento en hora local del navegador: `Date.now() + (exp − iat)`, en
    `localStorage.token_vence`. Así no importa si el reloj del PC está corrido respecto al servidor.
  - `src/components/AvisoSesion.jsx` va montado en `AuthContext` y revisa cada segundo, y también al volver a la
    pestaña o al despertar el PC:
    - **faltando 10 min** muestra un aviso abajo a la derecha con la cuenta regresiva y la hora en que vence. Se puede
      cerrar;
    - **al vencer** borra la sesión y manda en el acto a `/login?sesion=vencida`, que muestra "Tu sesión venció".
      No espera a la siguiente petición ni a que recarguen;
    - si otra pestaña cierra sesión, esta también va al login.
  - Una sesión ya vencida al abrir la app (pestaña abierta desde ayer) se descarta al cargar.
  - El 401 de `api.js` también usa `irAlLoginPorVencimiento()`.
- **Riesgo aceptado:** el token no se revisa contra la BD en cada petición. Un usuario desactivado o con el rol
  cambiado sigue entrando con lo anterior hasta que vence, ahora hasta 10 h.
- **No incluido:** renovar la sesión sin volver a entrar (necesitaría un endpoint de refresco) ni guardar el
  borrador del formulario.

**Verificado:** 460 tests del backend. El `login` real, con la BD simulada, da 10 h a RRHH, 10 h a un jefe por cédula
y 5 h a un agente por cédula. El
vencimiento local da 10 h aunque el servidor esté 7 min adelantado. Una sesión vencida redirige a
`/login?sesion=vencida` y borra el token. Lint de los archivos nuevos y `npm run build` del frontend sin errores.
**Falta:** la prueba en el navegador.

**Nota:** en Windows, `npm test` corre 0 tests, porque el script usa comillas simples que cmd no quita. Con
`node --test "tests/**/*.test.js"` corren todos.

**Despliegue:** backend (pull + `pm2 restart gestor-backend`) y frontend (pull + `npm install && npm run build`).
Pueden ir en cualquier orden.

## 82. Rediseño de las vistas de asistencia con el diseño de Equipo (2026-11-25)

Todas las pantallas de asistencia toman el diseño de Equipo Hoy/Histórico (§70): las del jefe, las de financiera y las del portal del empleado. Es solo frontend, sin backend ni migración.

| Commit (`sebas-branch`, sin push) | Qué |
|---|---|
| `3e31d40` | Fase 0: piezas comunes |
| `f4f9d59` | Ola 1: asistencia |
| `4a6f232` | Ola 2: financiera, con el Pasivo vacacional del equipo |
| `b7bbdde` | Ola 4: portal del empleado |

- **Equipo del jefe y Asistencia en vivo de financiera** (`EquipoAsistencia`): el mismo monitor del coordinador.
  - Conserva las siete tarjetas que suman el total (§78). Cada una filtra.
  - Agrega "Llegaron tarde" como filtro aparte y la barra del reparto del día.
  - La tabla de tiempos por estado comparte lógica con `MonitorEquipo` (`utils/monitorAsistencia.js`, `hooks/useTiemposEnVivo.js`).
  - No cambió el backend: las dos vistas ya leían `equipoService.estadoEnVivo`.
- **Trazabilidad** (`TrazabilidadView`): los KPI pasan a mosaicos, la línea del día va en un panel navy y los eventos en una tabla navy. La usan el jefe, financiera y el empleado.
- **Horarios:** mosaicos de la semana (personas, plantillas, turnos, descansos, días sin horario), barra de filtros, plantillas y semana en paneles navy.

Detalle de piezas, colores y verificación en `claude/plan rediseno vistas.md` ("Olas 1-4 — hecho").
**Despliegue:** frontend (merge + pull + `npm install && npm run build`).

## 83. Staff sin columnas de AsisLock en el monitor del equipo (2026-11-26)

**Pedido.** En "Equipo" (jefes, coordinador) y en "Asistencia en vivo" de financiera, el staff —técnicos,
desarrolladores, analistas, formadores, jefes, directores, administrativos— salía con las columnas Tiempo
disponible, Break, Baño, Almuerzo, Capacitación y Desconectado vacías y con estado "Conectado", aunque no
entra a AsisLock (marca por molinete o portal).

**Regla** (`domain/asistencia/fuenteMarcaje.js`, `usaAsislock`, con tests):
1. Si hoy tiene registros de AsisLock → usa AsisLock (nunca se esconde un dato real).
2. Centro de costo de staff (ADMINISTRATIVO, DIRECCION …, y los nombres anteriores a la 093: Administración,
   Tecnología, Recursos Humanos, WORKFORCE, STAFF) → no.
3. Cargo de agente, asesor, coordinador o backoffice → sí; con JEFE, DIRECTOR o GERENTE → no.
4. Otro cargo → no (analistas de calidad, formadores, legalizadores dentro de una campaña).

En local: 389 activos, 70 quedan como staff. "COORDINADOR DE DESARROLLO" en ADMINISTRATIVO es staff por el
centro de costo, no por el cargo.

**Backend.** `equipoService.estadoEnVivo` agrega `usa_asislock` a cada fila (lo usan el Equipo del jefe, el del
coordinador y financiera). Sin migración.

**Frontend** (`utils/monitorAsistencia.js`: `usaAsislock`, `columnasMonitor`; `CeldasMonitor.jsx`,
`EquipoAsistencia.jsx`, `MonitorEquipo.jsx`):
- Tabla solo de staff (p. ej. el equipo de Tecnología): sin las seis columnas de AsisLock, "Hora entrada" en vez
  de "Hora Login" y leyenda sin pausas.
- Tabla mixta: la fila de staff une esas seis columnas en una celda "No usa AsisLock · marca por molinete o portal".
- Estado "Presente" en vez de "Conectado" para el staff.
- Un backend anterior no manda `usa_asislock` y el frontend lo toma como `true` (se ve como antes), así que el
  orden de despliegue no importa. El histórico mensual no cambia.

## 84. El retraso se escribe con sus unidades: "5 min 13 s" (2026-11-26)

**Pedido.** En la trazabilidad, un login a las 07:05:13 con turno de 07:00 decía "+5:13 min tarde", y se leía como
5 horas 13 minutos.

**Cambio** (solo frontend, `tardeExacto` en `src/utils/llegadaAsistencia.js`, que usan todas las pantallas de §72):
cada unidad va escrita y se omiten las que valen 0. Ejemplos: "5 min 13 s", "45 min", "1 h 5 min 41 s", "40 s".
Antes eran "5:13 min", "45:00 min" y "1:05:41 h". Aplica a la trazabilidad, al monitor del equipo, a Mi jornada, a
Mis estadísticas, al histórico mensual del jefe y de financiera y a la columna "Tiempo tarde" de sus Excel. El
backend no cambia: sigue mandando `segundos_tarde`. Sin migración. **Despliegue:** frontend (pull + `npm install && npm run build`).

## 85. Filtro por cargo, además de centro de costo, en las vistas de Equipo (2026-11-26)

**Pedido.** Que jefes, financiera y coordinadores puedan filtrar su equipo por cargo además de por centro de costo.

**Cambio** (solo frontend, sin backend ni migración: `cargo` y `centro_costo` ya venían en cada fila):
- Pieza compartida: `src/hooks/useFiltroCentroCargo.js` (estado) y `src/components/asistencia/FiltroCentroCargo.jsx`
  (los dos selectores). Los filtros se combinan: el conteo de cada centro respeta el cargo elegido y el de cada cargo
  respeta el centro. Cada selector aparece si en el equipo hay más de un valor, aunque el otro filtro deje uno solo.
  "Sin cargo" / "Sin centro de costo" agrupan a quien no lo tiene.
- **Equipo Hoy del jefe** y **Asistencia en vivo de financiera** (`EquipoAsistencia`): el selector de centro existente
  pasa a la pieza compartida y se suma el de cargo. Filtran todo el tablero (mosaicos, franja de llegada y tabla). Cambiar
  de campaña o de alcance limpia los dos.
- **Equipo del coordinador** (`MonitorEquipo`): no tenía filtros; ahora tiene centro y cargo, y filtran mosaicos y tabla.
- **Histórico de financiera** (`AsistenciaMensual`, ventana de detalle de la campaña): se suma cargo al centro.
- El **Histórico del jefe y del coordinador** (`EquipoMensual`) ya tenía los dos filtros (§70); no cambia.

**Verificado en local** con el jefe de prueba del seed (dos contratos con otro cargo y centro de forma temporal,
revertidos después): opciones con conteo cruzado, mosaicos y tabla filtrados en `/asistencia/equipo` y
`/operaciones/equipo`, sin errores en consola. La ventana del histórico de financiera no se probó en el navegador (no
hay usuario financiera de prueba); usa la misma pieza. Lint y `npm run build` sin errores.
**Despliegue:** frontend (pull + `npm install && npm run build`).

## 86. Novedades de asistencia: cambio de turno y libre, que piden los coordinadores (2026-11-26)

**Pedido.** Los coordinadores registran novedades de asistencia de su equipo. Hay dos: **cambio de turno** y **libre**.
El coordinador elige a alguien de su equipo y crea la novedad. La novedad le llega al jefe de operaciones, que la aprueba
o la rechaza. Queda la traza completa y el histórico: a qué hora se envió y a qué hora se aceptó, como con la hora extra.

**Decisiones** (del usuario):
- Se reutiliza el módulo de cambios de turno (§50-§51). Al aprobar, el horario se aplica a la malla.
- El libre es de uno o varios días completos. No cuenta como ausencia ni como llegada tarde, y se muestra como "Libre".
- Aprueba quien gestiona al empleado: `GESTOR = COALESCE(gestor_asistencia_id, jefe_area_id)`.
- El coordinador pide solo por su gente directa (`jefe_inmediato_id`).

**Migración 109** (`109_novedad_asistencia_libre.sql`, idempotente, requiere la 084; **desplegada en producción el 2026-11-26** junto con el código —backend `a7dd528`, frontend `88d8a4a`—; va
ANTES del código, porque los upserts de horarios nombran `es_libre`):
- `solicitud_cambio_turno.tipo` suma el valor `'libre'`;
- `horario_asignado.es_libre` (0/1). Un libre aprobado es un día `es_descanso = 1` con `es_libre = 1`.

**Backend:**
- **Quién puede pedir.** Solo el coordinador: quien tiene **cargo de coordinador** (`UPPER(cargo) LIKE '%COORDINADOR%'`) en
  su contrato vigente y es el jefe inmediato de la persona, siempre que no sea también quien la gestiona. El cargo se exige
  porque en RRHH hay agentes, formadores y un desarrollador que figuran como jefe inmediato de alguien: ellos no piden y
  no ven la opción. Ejemplo en los datos: Laura Alejandra Acero Tovar (COORDINADOR CALL) pide por sus 15 personas y le
  llegan a su jefe de operaciones; una agente suya no ve "Turnos y libres"; el jefe solo aprueba. La regla vive en `equipoRepository` (`SOLICITABLES_WHERE`, usado por `solicitablesDe/solicitablesEntre/tieneSolicitables`), sin pedir por sí mismo y solo por
  fichas vigentes. **El jefe de operaciones no pide, solo aprueba** (ajuste del usuario el mismo día); antes de este
  ajuste el jefe también podía pedir y le aprobaba el director, como en §51. El agente no pide aunque figure como jefe
  inmediato de alguien: no ve la opción y la API responde 403.
- **Buscador de empleados** del formulario y de la lista: sin importar tildes ni mayúsculas (`normalizarNombre`), "julian"
  encuentra a "Julián".
- **Listado del equipo en el formulario:** al abrir "Nueva novedad", el campo Empleado muestra de una vez a toda la gente
  directa del coordinador ("Tu equipo · N personas", con cédula, cargo, campaña y centro de costo); escribir solo filtra
  la lista ("1 de 4 personas de tu equipo").
- **Quién aprueba.** El jefe de operaciones que gestiona al empleado. `aprobadorDeNovedad` (en `domain/asistencia/aprobacionJerarquica.js`):
  - si quien pide es el coordinador, aprueba el gestor del empleado (el jefe de operaciones);
  - si quien pide es el propio gestor, aprueba el gestor de ese jefe (el director), como en §51.
  - Un intercambio entre dos personas con aprobadores distintos da 422.
- **Validación del libre.** `diasLibre` (en `domain/asistencia/cambioTurno.js`) salta los días que ya son de descanso.
  Si no queda ningún día, responde 422.
- **Al aprobar.** Se escribe `es_descanso + es_libre` y el empleado recibe en la campana "Tienes libre el/del …".
- **Plantillas.** El formulario ofrece las del solicitante y las del gestor del empleado.
- **Permisos.** `GET /cambios-turno/permisos` suma `puede_aprobar_novedades`, que es verdadero para quien gestiona un equipo
  o tiene jefes a cargo.
- **Trazabilidad del día.** Tanto la propia como la del equipo y la de financiera traen `novedades_asistencia`
  (`services/asistencia/novedadAsistenciaVista.js`), con:
  - solicitante, aprobador y quién resolvió;
  - `creado_en` y `resuelta_en`;
  - el turno anterior y el nuevo.
- **Resumen mensual** (jefes y financiera). Los días libres van como `descanso` con `libre: true`, y se suma `dias_libre`.
  El turno de hoy del monitor lleva `es_libre`.
- **Tests.** `tests/asistencia/novedadAsistencia.test.js`. Suite completa: 480 tests.

**Frontend:**
- **Pantalla "Turnos y libres"** (antes "Cambios de turno"; la ruta no cambia: `/…/cambios-turno`). Su título es
  "Novedades de asistencia".
  - Tipos: Cambio de turno, Libre e Intercambio.
  - El libre solo pide desde, hasta y motivo, y muestra una vista previa "Sin horario → Libre". Los días que ya son de
    descanso salen marcados como "no se pide".
  - Antes de enviar, se ve a quién le llega la solicitud.
  - Hay un filtro por tipo.
  - Cada tarjeta lleva la traza (`TrazaSolicitud.jsx`): enviada por X con fecha y hora con segundos, a quién le llegó y
    el motivo; "pendiente de Y hace …"; aprobada o rechazada por Z con su hora y "respondida N después de enviada".
  - El jefe de operaciones ve la bandeja "Por aprobar" y el contador del menú.
- **Equipo Hoy, monitor del coordinador y trazabilidad.** El turno dice "Libre".
- **Histórico de jefes, coordinadores y financiera.** Celda con rayas violeta "Libre" y su entrada en la leyenda.
- **Trazabilidad del día.** Panel "Novedades de asistencia del día" con la traza.
- **Utilidades.** `src/utils/novedadAsistencia.js` (etiquetas, `instante`, `tiempoEntre`).

**Limitación.** Un día libre no tiene jornada, así que su trazabilidad del día responde 404. La traza del libre se consulta
en "Turnos y libres", y el día se ve en el Histórico.

**Verificado en local.** Prueba de punta a punta por API con 19 checks:
- permisos y 403;
- solo su gente;
- el choque con una pendiente da 409;
- bandeja y campana;
- aprobar y rechazar;
- traza con horas;
- malla con `es_libre`;
- aviso al empleado.

En el navegador, con un coordinador temporal (`empleado1` como jefe inmediato de las fichas 9 y 10, revertido después):
el coordinador pidió un libre de 2 días, la jefa lo vio en "Por aprobar" con el contador y lo aprobó, la traza mostró las
dos horas, y el Histórico mostró el día en violeta. Los datos de prueba se borraron. Lint de los archivos tocados y
`npm run build` sin errores nuevos.

**Despliegue:**
1. Migración 109.
2. Backend (pull + `pm2 restart gestor-backend`).
3. Frontend (pull + `npm install && npm run build`).

## 87. Backoffice: los gestiona la Jefe de Backoffice (2026-11-26)

**Problema.** Los backoffice les aparecían a los jefes de operaciones (su jefe de área) para cargarles horario, aunque quien los maneja es la Jefe de Backoffice (cargo `JEFE DE BACKOFFICE`, hoy Hellen Martínez Gamarra).

**Regla (por cargo, sin migración).** Todo contrato con un cargo que contiene `BACKOFFICE` y no es de jefe (BACKOFFICE, BACKOFFICE OBAMACARE, BACKOFFICE PE, COORDINADOR BACKOFFICE PE…) lo gestiona la Jefe de Backoffice:
- `GESTOR` pasa a ser `gestorDe(alias)` en `equipoRepository`: `COALESCE(gestor_asistencia_id, Jefe de Backoffice si es backoffice, jefe_area_id)`. Un `gestor_asistencia_id` puesto a mano sigue mandando; si no hay Jefe de Backoffice vigente, vuelve al jefe de área. Con varias Jefes de Backoffice vigentes toma la de ficha más baja (hoy hay una).
- Ella les carga la malla (pantalla y Excel), les pide horas extra (las aprueba su director, Nelson Acero) y los ve en Equipo, Histórico, novedades del equipo y retiros.
- Las líneas de jefe inmediato y jefe de área de un backoffice solo cuentan si ese jefe también tiene cargo de backoffice (`lineaVisible`): la Coordinadora de Backoffice PE sigue viendo a los suyos y pidiéndoles novedades de asistencia; Nuncira, Nelson como jefe de área directo, Kevin o Laura Acero ya no los ven ni los pueden pedir.
- El director de la Jefe de Backoffice (Nelson) los sigue viendo en consulta por su árbol, como al resto de la gente de sus jefes.
- Mismo criterio en `novedadEquipoRepository`, `retiroEquipoRepository` (`DEL_ARBOL_SQL`) y el filtro por jefe de `reporteHorasExtraRepository`.

Un backoffice nuevo queda con ella solo, sin tocar datos. Verificado en local: Hellen gestiona 20 backoffice; Nuncira, Kevin, Laura Acero y Carlos Salomón quedan con 0. 480 tests pasan.

**Despliegue:** solo backend (pull + `pm2 restart gestor-backend`), sin migración ni frontend.

## 88. Sin alerta "Hora extra sin aprobar"; aprobar recalcula la jornada (2026-11-26)

**Problema.** En producción salía "Hora extra sin aprobar" a mucha gente: bastaba un segundo después de la salida del turno. No es una solicitud, por eso no aparecía en Horas extra del jefe ni del director.

**Decisión del usuario.** Quedarse después de la salida no es alerta. El tiempo queda en la traza del día (desborde, `resumenHoraExtra`) y el jefe decide si pide la hora extra; no es obligatorio.
- `calcularJornada` ya no pone `extra_sin_aprobar`. Sin aprobación, el excedente sigue sin contar como hora extra (`minutos_extra = 0`) pero sí como tiempo trabajado.
- Flujo para pagarla: el jefe la solicita (Horas extra → "Solicitar horas extra", persona y día), su director la aprueba en "Por aprobar".
- **Al aprobar** (`horaExtraService.aprobar`), en la misma transacción se recalculan los totales guardados de la jornada de ese día (`recalcularJornadaDe`), aunque ya esté cerrada: `minutos_extra` queda con lo aprobado en estadísticas, histórico y financiera. Antes solo cambiaba la vista en vivo hasta un `recalcularJornadas`. Una ausencia no se recalcula (§77). Después del commit avisa por socket (`notificarCambioJornada`).
- El frontend no cambia (la etiqueta de la alerta queda sin uso).

**Despliegue:** solo backend, sin migración.

## 89. Columna Ingreso: "Biométrico" para quien entra solo por el molinete (2026-11-26)

**Problema.** En Equipo → Hoy, la columna Ingreso solo leía la modalidad de AsisLock (Presencial/Teletrabajo). Quien entra solo con el biométrico del molinete (por ejemplo coordinadores que no usan AsisLock) tenía Hora Login pero Ingreso vacío.

**Cambio.**
- Backend: `jornadaCalculo.calcularEstadosDelDia` devuelve `origenEntrada` (el `origen` del evento de entrada) y `equipoService.estadoEnVivo` lo manda como `origen_entrada`.
- Frontend: `MODALIDAD_INGRESO` suma "Biométrico" (molinete), "Portal" (Mi jornada) y "Manual" (la registró el jefe), y `modalidadIngreso(emp)` en `utils/asislock.js` da la modalidad de AsisLock o, sin ella, la del origen de la entrada. Cubre al staff —Tecnología, RRHH, ADMINISTRATIVO—, que nunca entra por AsisLock (en local, hoy las 29 jornadas de ADMINISTRATIVO abrieron por molinete), y a cualquier agente o coordinador que solo pase el biométrico. Lo usan la columna, el Excel exportado y el conteo "N presencial" de En turno (el biométrico cuenta como presencial).

**Despliegue:** backend y frontend, sin migración. Backend primero (el frontend sin `origen_entrada` muestra "—" como antes).

## 90. Malla en Excel: 42 horas y un descanso por semana (2026-11-26)

**Regla.** Al cargar la malla en Excel, cada persona del equipo debe sumar **exactamente** 42 h por semana y tener **al menos un día de descanso**. Si una sola semana de una sola persona no cuadra, **no se carga nada** y la vista previa dice qué filas del Excel, qué persona y qué semana corregir.

Decidido con el usuario:
- Semana de lunes a domingo. Horas del día = salida − entrada − almuerzo; el descanso suma 0. Un libre aprobado (§86) cuenta como descanso.
- Los días de la semana que no trae el Excel se toman del horario ya cargado. Si aun así falta algún día (bordes del mes, ingreso a mitad de semana), esa semana no se valida y sale en "Semanas sin validar", sin bloquear.
- Una semana con novedad (INC, VACACIONES, LNR, LR, SUSPENSION, RETIRO en la malla o en lo ya cargado, o una novedad de RRHH) no se valida y se avisa.
- Las 42 h son el parámetro `horas_semanales_malla` (migración 110), no un número del código.

**Código.** `domain/asistencia/semanaMalla.js` (puro, con tests) → `horarioService.validarSemanasDelPlan`, que `planDeMalla` corre salvo en la carga retroactiva (§76). `previsualizarMalla` devuelve `puede_aplicar`, `desajustes_semana` y `semanas_sin_validar`; `aplicarMalla` responde 422 si hay desajustes. Frontend: `CargarMallaModal` abre la pestaña "No cuadran 42 h / descanso", muestra el aviso y deshabilita "Aplicar". La hoja de instrucciones de la plantilla trae la regla (punto 8). La asignación masiva desde la pantalla no la exige.

Verificado en local con un Excel de 3 personas: la de 42 h pasa, la de 43 h 30 min y la de 49 h sin descanso salen con sus filas, "Aplicar" responde que no se cargó nada y no se escribe ningún horario.

**Despliegue:** migración 110 ANTES del código (sin el parámetro el cargue responde que falta y no carga nada), luego backend y frontend.

### 90.1 La plantilla de la malla solo ofrece DESCANSO en Novedad (2026-11-26)

El desplegable de la columna Novedad de la plantilla traía INC, VACACIONES, RETIRO, SUSPENSION, LNR y LR además de DESCANSO. Ahora solo trae **DESCANSO**: las ausencias las registra RRHH como novedad, no el jefe en la malla. La instrucción 3 de la hoja Instrucciones lo dice. El cargue sigue aceptando las otras si vienen escritas o precargadas de un día que ya las tenía (no se pierde lo cargado). Solo backend (`horarioService.plantillaMallaExcel`), sin migración.

## 91. Solicitud de horas extra en Excel (2026-11-26)

Los jefes piden horas extra para todo su equipo directo en un solo archivo, además de la pantalla una por una (§51).

- **Plantilla**: Horas extra → "Solicitar en Excel" → rango desde/hasta (hasta 62 días; por defecto la última semana hasta hoy). `GET /api/asistencia/horas-extra/excel/plantilla?desde=&hasta=` (`canDirigirEquipo`). Una fila por persona del equipo directo y día del rango, desde su ingreso. Columnas: Cedula, Nombre, Cargo, Centro de costo, Fecha (fecha real), Turno, Ya solicitada (informativas) y **Hora inicio, Hora fin, Motivo** (las que se llenan). Hoja "Instrucciones".
- **Reglas** (`domain/asistencia/horaExtraExcel.js`, con tests): las filas sin hora inicio, hora fin ni motivo se ignoran. Las fechas pueden ser pasadas o futuras. La hora va en formato de 24 h, y si fin < inicio la franja cruza la medianoche. Se permite **una hora extra por persona y día**: no se aceptan dos filas el mismo día ni una pendiente o aprobada que ya exista, porque el cálculo de la jornada toma una por día. Solo se acepta el equipo directo y no antes de la fecha de ingreso. Los PPT de 7 dígitos se homologan (§69). La franja se clasifica con `calcularTramos`, igual que en la pantalla, y si no suma tiempo es error.
- **Vista previa** (`POST /horas-extra/excel/previsualizar`, campo `archivo`): no guarda nada. Muestra lo que se enviaría con su clasificación, las filas con error y qué corregir, y los avisos de domingos.
- **Envío** (`POST /horas-extra/excel/enviar`, con el mismo archivo): es todo o nada. Si hay errores no envía ninguna. Si no los hay, crea una solicitud por persona y día en una sola transacción, con aprobador = el director del jefe (`jefeAreaDe` + `assertAprobador`), y manda **un solo aviso** al director con el total (`mensajesHoraExtra.solicitadasExcel`). Después el director aprueba cada una en su bandeja como siempre.
- Código: `services/asistencia/horaExtraExcelService.js`, `horaExtraRepository.findActivasPorEmpleadosEntre`, frontend `HorasExtraExcelModal.jsx` y `asistenciaService.descargarPlantillaHorasExtra/previsualizarHorasExtraExcel/enviarHorasExtraExcel`.

### 91.1 Límites legales de horas extra (migración 111)

Los valida el Excel; la solicitud de la pantalla queda igual. Lógica en `domain/asistencia/limitesHoraExtra.js`, con tests:

- **Máximo 2 h extra por día y 12 h por semana** (lunes a domingo), según el CST art. 22 (Ley 50 de 1990). Con las 42 h ordinarias de la malla (§90) la semana queda en 54 h. Se cuentan las clases de hora extra (diurnas, nocturnas y dominicales/festivas). **No cuentan los recargos** (recargo nocturno y dominical dentro del turno), porque son trabajo ordinario con recargo. La semana suma lo del Excel más lo ya pendiente o aprobado. Si se pasa, es error de todas las filas de esa persona en esa semana. Los topes salen de `asistencia_parametro` (`max_horas_extra_diarias` = 2, `max_horas_extra_semanales` = 12), así que se cambian sin tocar código.
- **Domingos: aviso, no bloqueo.** La ley no prohíbe trabajar 3 domingos. Trabajar 3 o más en el mes calendario es **trabajo dominical habitual** (CST art. 180) y da derecho a un descanso compensatorio remunerado. La vista previa muestra la pestaña "Domingos" con las personas que piden un domingo y llegan a 3 o más en el mes, contando turnos no descanso y horas extra.
- **Despliegue:** migración 111 ANTES del código. Sin los parámetros, la vista previa responde que faltan y no envía nada. La migración es idempotente.

### 91.2 Novedades en la plantilla de horas extra (2026-11-26)

La plantilla trae a todo el equipo directo, así que el jefe necesita ver quién no puede tener hora extra ese día. Nueva columna informativa **Novedad** (entre "Ya solicitada" y "Hora inicio"), que muestra:
- las novedades de RRHH registradas que cubren el día, pasadas o programadas (`novedadEquipoRepository.vigentesDe`), con su rango, por ejemplo "Vacaciones (20/11/2026 al 28/11/2026)";
- los cambios de turno, intercambios o libres **pendientes** de ese día (`solicitudCambioTurnoRepository.findPendientesEntre`).

Al subir el archivo, una fila en un día con novedad es error ("Tiene novedad ese día: …"). La única excepción es **Horas de votación**, porque es parcial. Los cambios de turno pendientes también bloquean porque cambiarían el turno con el que se clasifica la franja: primero hay que resolverlos. La regla está en `horaExtraExcel.novedadesPorDia` + `planificar`, con test. No lleva migración.

### 90.2 Horas con formato Texto en las plantillas (2026-11-27)

En la plantilla de la malla, al escribir `00:30` en Almuerzo, Excel lo convertía en hora del día: la celda mostraba `0:30` y la barra de fórmulas `12:30:00 a. m.`. Lo mismo pasaba con Entrada y Salida (`14:00` → `2:00:00 p. m.`) y confundía a los jefes. Ahora la plantilla trae las columnas **Entrada, Salida y Almuerzo** de la malla y **Hora inicio y Hora fin** de horas extra (§91) con formato **Texto** en todas las filas, también en las vacías. Lo que se escribe queda tal cual en la celda y en la barra. El cargue lee igual el texto y las horas de Excel (`minutosDeCelda`), así que las plantillas viejas siguen sirviendo. La regla está en `utils/excelFechas.horasComoTexto`, con test. No lleva migración.

### 90.3 Semanas con festivo en la malla (2026-11-27)

Una semana (lunes a domingo) que tiene un festivo de `festivo_colombia` no exige llegar a las 42 h: con el festivo
no se completan. Sigue siendo error pasarse de 42 h. El festivo que no se trabaja (descanso o sin horas) cuenta como el
día de descanso de la semana; si se trabaja, hace falta otro descanso. `semanaMalla.validarSemanas` recibe `festivos`
(Set de fechas) y `horarioService.validarSemanasDelPlan` los consulta con `festivoRepository.sonFestivos` para el rango
de las semanas. La hoja Instrucciones de la plantilla lo dice en el punto 8. Sin migración: `festivo_colombia` existe
desde la 074 (festivos 2025-2030). Test en `tests/asistencia/semanaMalla.test.js`.


## 92. El admin restablece contraseñas desde Usuarios (2026-11-27)

**Pedido.** Cuando alguien olvida la contraseña (por ejemplo un director que entra con su cédula), el admin del sistema
se la restablece desde `/users`: vuelve a la cédula o a una temporal, y al ingresar se le pide cambiarla.

- **Sin migración:** usa `debe_cambiar_password`, que ya tienen `users` y `cuenta_empleado`. Con la marca en 1, el login
  devuelve `debeCambiarPassword`, el frontend lleva a `/cambiar-password` y `verifyToken` bloquea el resto de la API (§19).
- **API** (`routes/users.js`, `isAdmin`, antes de `/:id`):
  - `GET /api/users/cuentas-empleado?q=`: busca cuentas por cédula (`cuenta_empleado`) por cédula o nombre, mínimo 3
    caracteres, máximo 50, con cargo, estado del último contrato y último ingreso;
  - `POST /api/users/cuentas-empleado/:id/restablecer-password` y `POST /api/users/:id/restablecer-password`, cuerpo
    `{ modo: 'cedula' | 'temporal', password? }`. La regla es `utils/restablecerPassword.claveRestablecida`, con test: la
    cédula (de la cuenta por cédula, o de la ficha vinculada al usuario del sistema; sin ficha solo vale la temporal) o una
    temporal de al menos 6 caracteres. Deja `debe_cambiar_password = 1` y escribe en el log de pm2 quién la restableció.
  - El admin no restablece su propia cuenta (400): esa se cambia con la actual.
- `GET /api/users` trae además `debe_cambiar_password` y la `cedula` de la ficha vinculada.
- **Frontend** (`UserManagement.jsx`): pestañas "Usuarios del sistema" y "Cuentas por cédula"
  (`components/usuarios/CuentasPorCedula.jsx`). Botón "Contraseña" por usuario y "Restablecer contraseña" por cuenta, que
  abren `RestablecerPasswordModal.jsx` (cédula por defecto o temporal) y al terminar muestran usuario y contraseña para
  entregarlos. Pastilla "Debe cambiar contraseña" y, en las cuentas por cédula, aviso si el contrato no está vigente (esa
  cuenta no puede entrar aunque se restablezca).
- La sesión que la persona tuviera abierta sigue viva hasta que venza (10 h o 5 h, §81).

Verificado en local contra la BD con 14 comprobaciones (buscar, restablecer a cédula y temporal, login que exige el cambio,
cambio que quita la marca, 400/404, propia cuenta), con las cuentas de prueba restauradas. 508 tests. `npm run build` sin
errores.

**Despliegue:** backend y frontend, sin migración.

## 93. Horas extra: "Aprobar todas" para el director (2026-11-27)

**Pedido.** El director que aprueba horas extra no tiene que aprobarlas una por una.

- **API:** `PUT /api/asistencia/horas-extra/aprobar-varias` (`canDirigirEquipo`), cuerpo `{ ids, comentario? }`
  (`aprobarVariasHoraExtraSchema`). Va antes de `/:id/aprobar`.
- **Se mandan los ids que el director tiene en pantalla**, no "todo lo pendiente": una solicitud que llega después de
  abrir la bandeja no se aprueba sin verla. Máximo 300 por llamada.
- `horaExtraService.aprobarVarias`: cada id pasa por `solicitudParaResolver` (la de otro director o ya resuelta se
  **omite** y se informa en `omitidas`, sin tumbar las demás). Cada una se aprueba con la clasificación que calculó el
  servidor (sin ajuste de tramos; una que no suma tiempo se omite para revisarla una por una). Todas en **una sola
  transacción**, con el recálculo de la jornada de cada día (§88) y los avisos al jefe que la pidió y al empleado; los
  avisos en vivo y `notificarCambioJornada` van después del commit. La aprobación individual y la masiva comparten
  `aprobarEnConexion`. Responde `{ success, aprobadas, omitidas }`.
- **Frontend** (`HorasExtra.jsx`): en "Por aprobar" con el filtro Pendientes y más de una solicitud aparece
  "Aprobar todas (N)". Pide confirmación en la misma pantalla con el total de horas ("¿Aprobar las 5 solicitudes
  (7 h 30 min) con la clasificación calculada?"). La confirmación se cierra al cambiar de pestaña o filtro. Las que
  necesiten ajuste o rechazo se resuelven antes, una por una, con los botones de siempre.

Verificado en local en el navegador con un escenario temporal (empleado1 como jefe de las fichas 9-12 y Marta,
`9000000001`, como directora): 5 pendientes → "Aprobar todas" → 5 aprobadas de 90 min, 10 avisos (jefe y empleado);
escenario revertido y solicitudes borradas. 508 tests.

**Despliegue:** backend y frontend, sin migración. Backend primero.

## 94. Las horas extra que pide un director nacen aprobadas (2026-11-27)

**Caso.** GIOVANNY ALFREDO OSPINA CORREA (cargo DIRECTOR DE FORMACION) gestiona a 9 personas y le sale "Solicitar
horas extra". Lo que pedía le llegaba a su gestora de asistencia (Geraldin Cruz) para aprobar. **Decisión del
usuario:** cuando un director solicita horas extra, no se envían a aprobar: se crean y se aprueban.

- **Quién es director: por cargo**, como el coordinador de §86: cargo con la palabra DIRECTOR/DIRECTORA
  (`domain/asistencia/aprobacionJerarquica.esCargoDirector`, con test). En local: Director de Formación, de Gestión
  Humana, de Operaciones (Nuncira, Nelson Acero), de Tecnología y Financiero (Geraldin).
- `aprobadorHoraExtra` decide: director → `{ aprobadorId: él mismo, autoaprobada: true }` (no necesita gestor); si no,
  su gestor con `assertAprobador` como siempre (§51).
- **Al crear** (`horaExtraService.solicitar` y el Excel, `horaExtraExcelService.enviar`, §91), en la misma transacción
  cada solicitud se aprueba con `aprobarAlSolicitar` → `aprobarEnConexion` (el mismo camino de la aprobación, §88/§93):
  `estado = aprobada`, minutos = los de la clasificación calculada, `aprobador_users_company_id` = el director,
  `comentario_director` = "Aprobada al solicitarla: la pidió un director", y se recalcula la jornada del día. El
  director no se avisa a sí mismo: cada empleado recibe "Tienes horas extra aprobadas…" y sus pantallas se
  actualizan (`notificarCambioJornada`). La respuesta trae `autoaprobada: true`.
- `GET /cambios-turno/permisos` suma `horas_extra_autoaprobadas`; la vista previa del Excel trae `autoaprobada` y deja
  enviar sin gestor. Frontend (`HorasExtra.jsx`, `HorasExtraExcelModal.jsx`): subtítulo "quedan aprobadas al
  enviarlas", formulario y Excel dicen "Como director, quedan aprobadas al enviarlas", el aviso dice "registradas y
  aprobadas" y la lista abre en Aprobadas.
- **Error que había desde §86 (en producción desde el 2026-11-26):** el formulario "Solicitar horas extra" cargaba
  el equipo de `/cambios-turno/empleados`, que desde §86 es solo del coordinador (`canSolicitarCambioTurno`) y
  devuelve su gente por jefe inmediato. A todo jefe o director el formulario le decía **"No se pudo cargar tu
  equipo"**; solo servía el Excel. Ahora tiene su endpoint `GET /api/asistencia/horas-extra/equipo`
  (`canDirigirEquipo`, `horaExtraService.equipoParaSolicitar`): la gente que gestiona el jefe
  (`listaEmpleadosACargo`, la misma que valida `assertEquipoDirecto` y trae la plantilla Excel) con quién aprueba.

Verificado en local: servicio con Giovanny real (solicitud aprobada al crearla, aprobador = él, aviso al empleado) y
un jefe sin cargo de director sigue necesitando gestor; en el navegador con la ficha de prueba 7 con cargo de director
temporal: el formulario carga el equipo, "Solicitar para 2" → "Horas extra registradas y aprobadas", 2 aprobadas.
Datos de prueba borrados, cargo restaurado y 26-nov recalculado. 511 tests. `npm run build` sin errores.

**Despliegue:** backend y frontend, sin migración. Backend primero (el frontend nuevo llama a `/horas-extra/equipo`).

## 95. Gestor de asistencia retirado: la gente queda sin quién le asigne horario (2026-11-27)

**Caso.** En el usuario de Geraldin Cruz, ALVARO OSPINA (coordinador técnico, mantenimiento; jefe inmediato Geraldin, jefe
de área German Arias) salía en **Equipo** pero no en **Horarios** para asignarle horario.

**Causa.** Su `contrato.gestor_asistencia_id` (082, §44) seguía en **Edwin Bello**, el jefe de mantenimiento, que ya
está retirado. Equipo es consulta y sigue las tres líneas de mando (§57), así que Geraldin lo ve por ser su jefe
inmediato. Horarios, horas extra y la malla son escritura y usan el gestor (`COALESCE(gestor_asistencia_id,
jefe_area_id)`), que era Edwin. En local eran 4: Alvaro Ospina, Cristian Perdomo, Amaury Villalba y Abel Lara, todos
con jefe inmediato Geraldin.

**Migración 112** (`112_gestor_asistencia_retirado_a_jefe_inmediato.sql`, solo datos, sin cédulas, idempotente, **pendiente
en producción**, no depende del código). Aplica la regla de §44 ("al resto, su jefe inmediato"): un contrato vigente
cuyo gestor de asistencia está retirado/inactivo (o sin contrato) pasa a su jefe inmediato, si este está vigente y no es
el mismo empleado. Trae una vista previa al inicio y, al final, los que quedan pendientes porque tampoco tienen jefe
inmediato vigente. Usa una tabla temporal para evitar el error 1093 y `SQL_SAFE_UPDATES = 0` para Workbench. En local
cambió los 4 y Geraldin pasó a gestionar 19; la segunda corrida no cambia nada.

**Queda abierto:** si se retira otro gestor de asistencia vuelve a pasar. Se puede volver a correr la 112, o hacer que
el retiro en RRHH pase solo a su gente al jefe inmediato (decisión pendiente del usuario).

**Centros de costo "antiguos" en Equipo:** Equipo, Horarios y la ficha de RRHH muestran el mismo dato, el centro de
costo del contrato (`cc.nombre`). Si salen centros que ya no existen (no vigentes desde la 093), es porque esos
contratos siguen apuntando a ellos en producción. En local, del árbol de Geraldin solo 1 contrato tiene centro no
vigente (Operación Claro). Se corrige reasignando el centro en la ficha o con un SQL como la 093b.

## 96. El Director de Formación asigna horario a todo Formación (2026-11-30)

**Caso.** Giovanny Ospina (DIRECTOR DE FORMACION) no podía asignar horario a Julissa Díaz (TEAM LEADER OPERACIONES).
Él es su jefe inmediato, pero el jefe de área de ella es Nuncira y no tenía gestor de asistencia. Por eso Horarios,
horas extra y la malla, que son escritura y usan `COALESCE(gestor_asistencia_id, jefe_area_id)`, se la daban a Nuncira.

**Migración 113** (`113_formacion_gestionada_por_director_de_formacion.sql`; solo datos, sin cédulas, idempotente,
**pendiente en producción**, no depende del código). Busca al Director de Formación vigente por cargo. Los contratos
vigentes con cargo FORMADOR o con ese director como jefe inmediato quedan con él como `gestor_asistencia_id`. Trae una
vista previa. Equipo (consulta, §57) no cambia: Nuncira sigue viendo a Julissa por ser su jefe de área. En local solo
cambió Julissa: los formadores ya lo tenían como gestor. Giovanny pasó a gestionar 10, y la segunda corrida no cambia
nada.

**Regla por cargo (§96.1, código).** `gestorDe` (`equipoRepository`) pone primero: si el cargo contiene FORMADOR, lo
gestiona el Director de Formación vigente (cargo que contiene DIRECTOR y FORMACI). Así los formadores actuales y los
que entren le llegan solos a Horarios, horas extra y malla, aunque tengan otro `gestor_asistencia_id` o jefe de área.
Si no hay Director de Formación vigente, sigue la regla general (gestor, backoffice, jefe de área). Equipo (consulta)
no cambia. Quien no es formador pero lo tiene como jefe inmediato (Julissa) sigue necesitando la 113. Se probó en
local poniéndole a un formador otro gestor y otro jefe de área: siguió con Giovanny. 511 tests.

**Despliegue:** backend (sin frontend) y la 113, en cualquier orden.

## 97. Corregir la entrada cuando el molinete cambió la hora después de leerla (2026-12-01)

**Caso:** David López (TECNOLOGIA, jornada 7034 de producción). El molinete registró su primera marcación del
1-dic a las **8:20:36** (lector `10.255.255.253-2-Salida`; cuenta como entrada por ser la primera, §54). Después la
corrigieron en ZKBio a las **7:25:20** con aprobación del jefe de Tecnología: cambiaron `event_time`, `create_time`
y `unique_key` de la misma fila (los milisegundos de `create_time`, .938, coinciden). El Gestor ya la había leído y
no la vuelve a leer —su cursor va por `create_time` y la fila corregida quedó antes del cursor—, así que la jornada
sigue arrancando a las 8:20.

**Arreglo:** `node scripts/corregirEntradaJornada.js --jornada=ID --hora=HH:MM:SS --nota="..." [--aplicar]`. Sin
`--aplicar` simula y muestra antes/después. No edita la entrada vieja (`jornada_evento` es append-only): agrega
una `entrada` con origen `director`, la hora corregida (Bogotá, mismo día laboral) y la nota, y recalcula los
totales de esa jornada en la misma transacción. El cálculo toma la entrada más temprana, así que la llegada tarde y
el tiempo trabajado quedan con la hora corregida; la trazabilidad muestra las dos y la sección del molinete sigue
mostrando lo que se leyó (8:20). Solo adelanta la entrada: si la hora nueva no es anterior, se niega; correrlo dos veces no duplica (si ya
hay entrada a esa hora, no hace nada). Probado en local: simulación, aplicación, segunda corrida sin efecto y
limpieza de la prueba. Se eligió sobre reescribir la marcación y el evento por SQL porque deja la corrección a
la vista con su nota.

## 98. El coordinador consulta el resto del personal de su campaña (2026-12-01)

**Pedido:** que los coordinadores, además de su equipo, vean al resto del personal de su campaña. Si un día falta un
coordinador, su equipo queda sin supervisor, y otro coordinador de la campaña puede ver a esa gente.

- **Quién:** el cargo contiene COORDINADOR (sin tildes ni mayúsculas, `vistaTodasCampanias.esCoordinador`, con test)
  **y** tiene personal a cargo. Un agente o un coordinador sin equipo no cambia.
- **Qué campaña:** **solo la de su propio contrato activo** (`empleadoRepository.findCampaniasDeCoordinador`). No
  suma las campañas de su gente: en local un coordinador de BACK (Claro) tiene 2 personas en OBAMACARE y no debe ver
  todo OBAMACARE, que es otro cliente (a esas dos las ve en "Mi equipo"). No existe "Todas las campañas" para él.
  Dentro de la campaña, los filtros de centro de costo y cargo de la pantalla dejan ver solo el equipo del
  coordinador que faltó.
- **Cómo:** se reutiliza el alcance de §68/§74 (Director de Tecnología). `equipoService.consultaExtraDe` devuelve
  `{ todas }` (cargos de todas las campañas), `{ campanias }` (coordinador) o `null`; `assertConsultaCampania`
  protege `GET /equipo?campania_id=`, el histórico mensual y la consulta de horarios; `assertEmpleadoEnArbol` deja
  ver la trazabilidad y las jornadas de alguien activo de esas campañas. `GET /equipo/permisos` suma
  `ver_campania`.
- **Solo consulta:** asignar horarios, horas extra, correcciones, cambios de turno y libres siguen exigiendo
  `assertEmpleadoACargo` (su equipo). Verificado: una corrección a alguien de su campaña que no es suyo da 403.
- **Pantalla:** en "Equipo" (Hoy, `MonitorEquipo.jsx`, y Histórico) y en "Horarios", el filtro "Mi equipo / <su
  campaña>". Entra viendo su equipo; con la campaña, el subtítulo dice "N personas de <campaña> · solo consulta" y
  el detalle de cada persona abre su trazabilidad. Los avisos en vivo (socket) siguen siendo de su equipo; el
  resto de la campaña se refresca con la consulta periódica.
- Sin migración. Verificado en local: 529 tests; e2e 135 OK (el caso "ajeno" ahora es de otra campaña y hay uno
  nuevo: consulta a un compañero de campaña pero no le asigna horario); en el navegador, el jefe de prueba
  (Coordinador, WORKFORCE) ve "Mi equipo" (5) y "Workforce" (16), la trazabilidad de alguien que no es suyo y el
  histórico de la campaña, sin errores de consola; campaña ajena y "todas" → 403.
- Commits: back `530956b`, front `ec28e1f` en `sebas-branch`, pendiente merge.

## 99. Ajustar la primera marcación del molinete a la hora corregida en ZKBio (2026-12-03)

**Problema:** corrigen en ZKBio la primera marcación de un día después de que el Gestor ya la copió (caso de David
López, §97). El Gestor no la vuelve a leer y la entrada se queda con la hora vieja.

**Endpoint (primera versión, para probar en local con Postman):**
`POST /api/asistencia/molinete/primera-marcacion`, solo `financiera` (`isFinanciera`), cuerpo
`{ "cedula": "80767085", "fecha": "2026-12-03" }` y cabecera `x-auth-token`.

1. Busca la ficha por cédula y, en una transacción, bloquea la jornada del día y las marcaciones `registrado` de
   `molinete_marcacion` de ese día.
2. Lee en ZKBio la primera marcación de esa cédula ese día (`molineteOrigenRepository.findPrimeraDelDia`, mismas
   áreas de `molinete_departamentos`; la cédula se toma de la marcación copiada, por si es un PPT de 7 dígitos).
3. Decide (`domain/asistencia/ajustePrimeraMarcacion.decidirAjuste`, con tests):
   - igual hora y llave → `ajustado: false`, "ya coincide" (200);
   - sin marcación en ZKBio o en el Gestor → 404;
   - la hora corregida cae en otro día, o queda en/después de la segunda marcación del Gestor (cambia el orden) → 422;
   - la llave corregida ya está copiada en otra fila → 409. Estos casos se corrigen a mano (`claude/plan refresco molinete.md` §7).
4. Si procede: la fila de `molinete_marcacion` toma `unique_key`, `ocurrido_en` y `registrado_en_origen` de ZKBio (así
   un reenvío no la duplica); la entrada de `jornada_evento` con `origen = 'molinete'` se mueve a la hora nueva
   (`jornadaEventoRepository.moverEntradaMolinete`, **única excepción** a "jornada_evento no se edita"); se recalculan
   los totales y se avisa por socket.
   **No queda rastro del ajuste** (pedido expreso del usuario): no se agrega otra entrada, no se guarda la hora de
   antes ni quién lo pidió, y en el Gestor se ve como si la marcación se hubiera leído así desde el principio. Por eso
   no hay migración (se descartó la tabla de auditoría `molinete_ajuste` y la 116).
5. La respuesta trae `antes`, `molinete`, `despues`, `eventos_actualizados`, la jornada recalculada y `otras_entradas`:
   entradas que no son del molinete (p. ej. la que deja `scripts/corregirEntradaJornada.js`), que siguen mandando si
   son más tempranas y hay que quitar.

**Lee ZKBio directo** (`MOLINETE_PG_*`): funciona en local. En producción el Gestor no alcanza el molinete (§80) y
responde 503 `MOLINETE_NO_CONFIGURADO`; falta que el intermediario lea la marcación y la envíe, y el botón en la
trazabilidad.

**Probado en local (2026-12-03):** Nelson Acero (ficha 21): se dejó a propósito la primera marcación del Gestor 40 min
antes y con otra llave; el ajuste la devolvió a 08:13:17 con la llave de ZKBio, movió 1 evento y recalculó (13 min
tarde, 797 s) y la jornada quedó con una sola entrada, la del molinete. La segunda llamada respondió "ya coincide". Errores 404 de fecha sin marcaciones y de cédula sin ficha.

## 100. Retiros de Claro del equipo: última conexión (2026-12-03)

Pedido: en Equipo → Retiros, donde el jefe registra la fecha de retiro en la Red Maestra (§59), ver la **última
conexión** de cada retirado para saber cuál fue su último día laborado. Reemplaza la pestaña "Personal" que se había
hecho el 2026-12-02 y nunca se subió: se descartó completa (backend y frontend).

- **Dato:** `ultima_conexion` = el último día (`jornada.fecha`) con una jornada que tuvo un evento `entrada`
  (AsisLock, molinete o portal). Una jornada sin entrada, como la ausencia que deja el cierre, no cuenta.
  Subconsulta `ULTIMA_CONEXION` en `retiroEquipoRepository.listarDelArbol`; `presentarRetiro` la devuelve como
  'YYYY-MM-DD' (con test). Usa el índice único `(users_company_id, fecha)` de `jornada`.
- **Pantalla** (`RetirosEquipo.jsx`): columna "Última conexión" entre "Retiro RRHH" y "Retiro Red Maestra", con la
  fecha y "último día laborado", o "Sin conexiones".
- Sin migración. 540 tests. En local la mayoría de retirados de Claro no tienen conexiones porque la base local casi
  no tiene datos de AsisLock de los agentes; la consulta se verificó con un retirado que sí (retiro y última conexión
  el 17-nov).

## 101. El coordinador consulta y pide novedades por su centro de costo, no por toda la campaña (2026-12-03)

**Pedido:** el coordinador no ve toda la campaña (§98) sino **su centro de costo**, que puede tener varios
coordinadores, y las novedades de asistencia (cambio de turno, libre, intercambio, §86) las puede pedir para
cualquier persona de su centro de costo, no solo para su gente directa.

- **Consulta (reemplaza el alcance de §98):** `empleadoRepository.findCentroDeCoordinador` devuelve el centro de
  costo de su contrato activo con la forma del filtro de Equipo: `idcampania` = la campaña de su contrato (la clave
  que ya usa la pantalla, `?campania=<id>`) y `nombre` = el centro de costo, así que el filtro dice "Mi equipo /
  CBAT INBOUND (28)" sin cambiar el frontend. `consultaExtraDe` trae además `centroCostoId`. `assertConsultaCampania`
  pasó a `equipoService.rosterDeConsulta`, que valida y devuelve la gente: la de la campaña para quien ve todas
  (§68) o `findActivosPorCentroCosto` para el coordinador (de cualquier campaña de ese centro). Lo usan Equipo hoy,
  el histórico mensual y la consulta de horarios. `assertEmpleadoEnArbol` compara el centro de costo de la persona.
  Sin centro de costo en su contrato, el coordinador vuelve a ver solo su equipo.
- **Novedades de asistencia:** `SOLICITABLES_WHERE` (`equipoRepository`) suma, a la gente de la que es jefe
  inmediato, a cualquiera con contrato vigente en el centro de costo del contrato vigente del coordinador
  (`CENTRO_DEL_SOLICITANTE`). Siguen las reglas de §86: cargo de coordinador, nadie que él mismo gestione, no él
  mismo; un backoffice de su centro solo si el coordinador también es de backoffice (§87). Aprueba el gestor de cada
  persona como siempre. `solicitablesEntre` (crear y aprobar) usa la misma condición.
- **Sigue siendo solo consulta** fuera de su equipo: horarios, horas extra y correcciones exigen `assertEmpleadoACargo`.
- **Frontend:** solo textos (`CambiosTurno.jsx`: "Tu equipo y tu centro de costo"; comentarios del filtro).
- Sin migración. 540 tests; e2e 135 OK (el "ajeno" ahora es de otro centro de costo y el compañero, del mismo centro).
  Con coordinadores reales de la BD local: Juan David Cortés (T&T / CBAT INBOUND) ve "CBAT INBOUND (28)" y puede pedir
  novedades para 25 (24 del centro + 1 directo de otro centro); el Equipo de un coordinador de CBAT OUTBOUND trae 85
  personas, todas de ese centro. `npm run build` sin errores.

**Despliegue:** backend y frontend, sin migración (el frontend solo cambia textos; el backend solo ya aplica el cambio).
Commits: back `3a3683a`, front `289f798` en `sebas-branch`, pendiente merge.

### 101.1 Sin desplegable: el coordinador entra viendo su equipo y todo su centro de costo (2026-12-03)

**Prueba del usuario en producción:** el coordinador de T&T seguía viendo toda la campaña en el desplegable y, al
pedir un intercambio de turno, no encontraba a una persona de su mismo centro de costo que es de otro coordinador.
Las dos cosas son el comportamiento **anterior** a §101: el merge de `3a3683a` no sirve hasta desplegarlo en el
servidor (pull + `pm2 restart gestor-backend`). Con §101 el desplegable ya decía el centro de costo, no la campaña, y
la lista de novedades trae a todo el centro (verificado en local: Juan David Cortés, CBAT INBOUND, puede pedir para
25 personas, entre ellas las de Kevin Buitrago y Deinise Quintero).

**Ajuste pedido:** quitar el desplegable "Mi equipo / …" al coordinador y que entre viendo directo todo su centro.
- `equipoService.restoDeSuCentro`: para el coordinador (`consultaExtraDe` sin `todas`) agrega a Equipo hoy
  (`equipo`) y al Histórico (`personasDelMes`) la gente activa de su centro de costo que no está en su árbol, con su
  `jefe_inmediato` (su coordinador) para filtrar por él. A los demás jefes no les agrega a nadie.
  `findActivosDonde` trae ahora `jefe_inmediato_id`/`jefe_inmediato`.
- Frontend: `useAlcanceEquipo` ya no prende el filtro para el coordinador e ignora `?campania=`; devuelve
  `centroCoordinador` para el subtítulo ("28 personas · tu equipo y Cbat inbound") en Hoy (`MonitorEquipo`,
  `EquipoAsistencia`) e Histórico (`EquipoMensual`). Horarios no cambia: muestra a quien gestiona.
- Sigue siendo solo consulta fuera de su equipo. Su propia gente directa de otro centro (si la tiene) sigue saliendo,
  porque es suya (en local, 1 de CBAT OUTBOUND en el Equipo de Juan David Cortés).
- Intercambio: las dos personas deben tener el mismo jefe de operaciones (§86), también si son de coordinadores distintos.
- Sin migración. 540 tests, e2e 135 OK, `npm run build` sin errores.

**Despliegue:** backend (pull + `pm2 restart gestor-backend`) y frontend (pull + `npm install && npm run build`).

### 101.2 Novedades del equipo: fecha y hora en que RRHH registró la novedad (2026-12-03)

**Pedido:** que en Equipo → Novedades (las de RRHH de su gente, §56) el jefe vea cuándo se subió cada novedad, como la
columna "Registrada" de las novedades de financiera.

- `novedadEquipoRepository.historial` trae `nr.created_at` (ya ordenaba por él) y `presentarNovedad` lo devuelve como
  `registrada_en` (instante ISO en UTC, con test).
- `NovedadesEquipo.jsx`: primera columna **"Registrada"** con fecha y hora de Bogotá (mismo formato que
  `NovedadesRRHH.jsx`) y la misma columna en el CSV de "Exportar".
- Sin migración. 540 tests. Verificado en local: 164 novedades del árbol de un jefe; las del cargue masivo salen
  "25/11/2026, 3:04 p. m." (20:04 UTC). `npm run build` sin errores.

**Despliegue:** backend y frontend, sin migración. Backend primero (sin él la columna sale "—").

## 102. El jefe de área sube novedades de asistencia y quedan aprobadas (2026-12-03)

**Pedido:** que los jefes de área (p. ej. Kevin Buitrago, jefe de operaciones) también puedan subir novedades de
asistencia —cambio de turno, libre, intercambio— y que las que suba un jefe queden aprobadas, sin que nadie las apruebe.

- **Quién:** quien gestiona la asistencia de la persona (`GESTOR` de `equipoRepository`: gestor de asistencia, regla de
  formación/backoffice o jefe de área), sin importar su cargo. `SOLICITABLES_WHERE` suma `GESTOR = solicitante` a lo del
  coordinador (§86, §101). Con eso `puede_solicitar` y `canSolicitarCambioTurno` ya lo dejan pasar.
- **Aprobada al subirla:** en `cambioTurnoService.solicitar`, si todas las personas las gestiona quien pide, la solicitud
  se crea con él como aprobador y, en la misma transacción, se aplica con `aplicarAprobacion` (el mismo paso de
  `aprobar`: reemplaza los horarios —libre, descanso o turno nuevo—, queda `aprobada`, `comentario` = "Aprobada al
  registrarla: la subió el jefe de área", `resuelta_en`). Avisos al empleado ("turno_cambiado") y a financiera, no a él.
  La respuesta trae `autoaprobada: true`. Un intercambio va completo a un aprobador: las dos personas suyas o ninguna.
- `empleadosSolicitables` marca cada persona con `autoaprobada`. Las del coordinador siguen llegándole al jefe de
  operaciones como antes.
- **Frontend** (`CambiosTurno.jsx`): con una persona que gestiona, "La gestionas tú: queda aprobada al enviarla", botón
  "Registrar y aprobar", aviso "Novedad registrada y aprobada: el horario ya quedó cambiado."; el segundo del
  intercambio se ofrece del mismo grupo.
- Sin migración. 540 tests, e2e 135 OK, `npm run build` sin errores. Probado en local con Kevin Buitrago: puede subir
  para las 127 personas que gestiona; un libre del 20-dic quedó aprobado por él al instante, el horario con
  `es_libre = 1` ("Libre #14"), un aviso al empleado y tres a financiera; datos de prueba borrados. Juan David Cortés
  (coordinador) sigue enviando a Kevin (24) y a Nelson Acero (1).

**Despliegue:** backend y frontend, sin migración. Backend primero.

## 103. Novedades de asistencia aprobadas: se ven en el turno y rehacen los días pasados (2026-12-03)

**Pedido:** que las novedades de asistencia que aprueba o sube el jefe se reflejen en el turno, como las novedades de
RRHH, para que un cambio de turno aprobado no deje "No ha llegado" ni ausencia; que los jefes aprueben novedades de días
pasados y los directores horas extra de días pasados.

**Lo que ya pasaba:** al aprobarse, la novedad reemplaza el horario de esos días (`horario_asignado`) y el estado en vivo
lo lee en cada consulta: un libre es descanso (sin "No ha llegado" ni ausencia del cierre) y un cambio de turno mide la
llegada contra el turno nuevo. El hueco eran los **días ya pasados**: no se podían pedir ni aprobar ("recházala y que
pidan una nueva") y la persona quedaba ausente o tarde contra el turno viejo.

- **Aprobar tarde:** `aprobar` ya no rechaza días pasados. `cambioTurnoService.recalcularDias` (también al subirla el
  jefe) rehace cada día de hoy o anterior, como la malla retroactiva (§76): la ausencia sin eventos que dejó el cierre se
  quita (`jornadaRepository.eliminarAusenciaSinEventos`) y el día se vuelve a cerrar (`normalizarJornada`): un libre
  queda sin ausencia y un turno nuevo sin entrada vuelve a quedar ausente; una jornada con marcaciones recalcula sus
  totales (llegada tarde, trabajado); una abierta de un día pasado se cierra. Hoy sin jornada no se toca.
- **Pedir días pasados:** el jefe que gestiona a la persona (la novedad nace aprobada, §102) puede subirla hasta
  `DIAS_ATRAS_JEFE` = 7 días atrás (`assertFechasSolicitables(fechas, hoy, minimo)`); el coordinador sigue de hoy en
  adelante (lo suyo atrasado lo aprueba tarde el jefe). En el formulario, el mínimo de las fechas cambia según la persona.
- **En el turno:** `novedadDelHorario(notas)` (dominio, con test) reconoce el horario que dejó una aprobación ("Cambio
  de turno #7", "Libre #12") y Equipo hoy lo devuelve en `turno.novedad_asistencia`. La pantalla dice "Libre aprobado
  #12" o "08:00 – 15:30 · Cambio aprobado #7" (`MonitorEquipo`, `EquipoAsistencia`).
- **Horas extra de días pasados:** ya se podían pedir y aprobar (sin límite de fecha en el backend ni en la pantalla; la
  plantilla Excel arranca en la semana anterior, §91). Sin cambios.
- Sin migración. 542 tests, e2e 135 OK, `npm run build` sin errores. Probado en local y restaurado: Kevin sube un libre
  del 30-nov a alguien ausente ese día → queda aprobado, la ausencia desaparece y el horario dice "Libre #15"; a 9 días →
  "Solo se pueden registrar novedades de los últimos 7 días"; el coordinador para ayer → rechazo; un cambio pedido por
  Juan David Cortés y movido al 27-nov (llegó 8 min tarde a las 7:00) aprobado tarde por Kevin con turno 11:00-19:00 →
  la jornada queda finalizada sin tardanza.

**Despliegue:** backend y frontend, sin migración. Backend primero.

### 103.1 Nadie sube novedades de días pasados; solo se aprueban tarde (2026-12-03)

**Pedido:** "nadie puede subir novedades de días pasados … pero sí se pueden aprobar novedades pasadas". Se quita el
margen de 7 días del jefe (`DIAS_ATRAS_JEFE` y el `minimo` de `assertFechasSolicitables`): coordinador y jefe piden de
hoy en adelante ("No se puede cambiar el turno de un día que ya pasó"), y el formulario vuelve a `min = hoy` para todos.
Se mantiene lo demás de §103: el jefe aprueba una pendiente aunque sus días ya pasaron y el día se recalcula
(`recalcularDias`), y el turno de Equipo hoy muestra la novedad aprobada. 541 tests, `npm run build` sin errores.

### 103.2 La novedad aprobada se ve en el histórico y en Horarios, también la que viene (2026-12-03)

**Pedido:** que en el histórico de los jefes se distinga el día con cambio de turno (p. ej. Karen Tatiana Mateus, #2-#4) y
que una novedad ya aprobada para mañana se vea en su cuadrito y en el horario.

- `resumenMensual.aprobadasPorFecha(horarios)` (dominio, con test) lee de las notas del horario del mes completo las
  novedades aprobadas (`novedadDelHorario`) → Map fecha → `{ tipo, id, hora_entrada, hora_salida }`. `resumenDeJornadas`
  la recibe como 5.º parámetro: cada día lleva `novedad_asistencia`, y un cambio de turno de un día sin jornada todavía
  (mañana, o hoy antes de llegar) entra a la grilla como estado `programado`. Lo usan el histórico de los jefes
  (`equipoService.resumenMensualEquipo`) y el de financiera (`financieraService`), sin consultas nuevas.
- Histórico (jefes y financiera): cuadrito con rayas azules "Cambio de turno aprobado" para el día que viene; el día ya
  trabajado con cambio conserva su color de llegada (medida contra el turno nuevo) y lleva un punto azul en la esquina;
  el título dice "Cambio de turno #4 aprobado · 10:00–17:30" o "Libre #9 aprobado". El libre sigue con rayas violeta.
- Horarios del jefe (`GestionHorarios`): el turno que salió de un cambio lleva borde azul y "Cambio aprobado #id"; el
  libre aprobado dice "Libre · Aprobado #id" en violeta.
- Sin migración. 542 tests, `npm run build` sin errores. Probado en local y borrado: Kevin sube un cambio para el 4-dic a
  Adriannys Guédez → en su histórico el 4-dic sale `programado` con `{ cambio_turno, id 17, 13:30–21:00 }`.

## 104. Filtro "Estado" en Equipo hoy para jefes, directores y coordinadores (2026-12-03)

**Pedido:** filtrar por estado (Conectado, No ha llegado, Sin iniciar…) en el Equipo de jefes, directores y coordinadores.

Solo frontend. Un selector "Estado" (`FiltroEstadoMonitor.jsx`; opciones y regla en `utils/monitorAsistencia.js`:
`ESTADOS_FILTRO`, `pasaFiltroEstado`) con el estado fino de cada persona en este momento (`estadoMonitor`): Conectado,
Break, Baño, Almuerzo, Capacitación, Desconectado, No ha llegado, Sin iniciar, Ausente, Finalizado, Novedad RRHH y
Descanso o libre, cada uno con cuántas personas tiene. Está en `EquipoAsistencia` (jefes, directores y también
financiera) y en `MonitorEquipo` (coordinador); se combina con los mosaicos, la búsqueda y centro de costo/cargo, y
"Ver todos" quita los dos filtros. Si nadie de la tabla usa AsisLock (staff), sin pausas y "Conectado" dice "Presente".
Sin migración ni cambios de backend.

## 105. Histórico por semanas, estadística por persona y por centro de costo (2026-12-03)

**Pedido:** en la grilla de colores del histórico distinguir las semanas de calendario (lunes a domingo, p. ej. lunes 30
al domingo 6); con un clic en el nombre, una ventana con gráfica de torta y la estadística de la persona semana a semana
hasta hoy; quitar las gráficas y la tabla de abajo y poner estadísticas por centro de costo; la grilla a todo el ancho.
La semana que cruza de mes se cuenta completa. En todos los históricos: jefes, directores y coordinadores
(`EquipoMensual`) y financiera y Workforce (`AsistenciaMensual`, detalle de una campaña).

- **Backend (sin migración):** `fechaBogota.semanaCompleta(desde, hasta)` → lunes de la semana del 1 y domingo de la del
  último. `resumenMensualEquipo` y el detalle de campaña de `financieraService.resumenMensual` leen jornadas, horarios y
  novedades de ese rango y arman la fila con `resumenMensual.resumenConSemanas`: totales y `dias` siguen siendo solo del
  mes (comparado con el código anterior en nov y dic: idénticos) y `dias_fuera_mes` trae los días de antes del 1 y después
  del último con la misma regla. La respuesta suma `semanas_desde`/`semanas_hasta`. En financiera, `turno`/`turnos`
  siguen siendo del mes. Tests de los dos (544).
- **Frontend:** `utils/historicoSemanas.js` (semanas del mes, categoría de cada día, estadística hasta hoy, suma);
  la grilla tiene una fila "Sem N · 30 nov – 6 dic" y una línea antes de cada lunes, y los cuadros se reparten el ancho.
  Clic en el nombre → `EstadisticaEmpleadoModal` (torta del mes con la puntualidad al centro, conteos por categoría,
  tiempo tarde, horas trabajadas y extra, y una tabla por semana con sus 7 días —clic en un día abre su trazabilidad—,
  cambios de turno ya trabajados y programados). En lugar de las gráficas (`GraficasEquipoMes`, borrado) y la tabla por
  empleado va `EstadisticasCentroCosto`: por centro, del mes o de una semana, con personas, puntualidad, días trabajados,
  puntual/tarde/ausente/novedad/descanso/libre/sin cerrar, tiempo tarde y horas; clic en un centro filtra la grilla. La
  exportación a CSV sigue con el detalle por empleado. En financiera la ventana de la campaña pasa a casi todo el ancho.
- Comprobado con datos locales: la estadística de la pantalla da lo mismo que los totales del servidor (persona y equipo
  de nov-2026) y la semana 6 de noviembre (30 nov – 6 dic) suma los días de diciembre. No se revisó en el navegador
  (backend local detenido por falta de memoria).

### 105.1 Grilla con líneas, semanas y centros de costo desplegables (2026-12-03)

**Pedido:** que en la tabla se noten filas y columnas; la semana actual abierta y las de atrás o adelante desplegables
y ocultables; el personal listado por centro de costo, también desplegable.

Solo frontend. La grilla pasa a un componente común, `GrillaHistorico.jsx`, que usan `EquipoMensual` (jefes, directores
y coordinadores) y `AsistenciaMensual` (financiera y Workforce, que ahora también agrupa por centro de costo y usa los
colores de `llegadaAsistencia`):
- bordes en cada celda y una línea más gruesa antes de cada lunes; el día de hoy resaltado;
- en el mes en curso solo la semana de hoy queda abierta y las demás cerradas en una columna con una barra de cómo
  fueron sus días (semana completa, aunque cruce de mes; las que no han llegado solo muestran sus novedades aprobadas);
  un clic en la semana la abre o la cierra, "Ver todas" / "Solo la actual". En un mes pasado se abren todas;
- cada grupo (centro de costo, o cargo si se agrupa así) se despliega o se contrae, con "Desplegar todos" / "Contraer todos".
Revisado en el navegador con la coordinadora de prueba (noviembre y diciembre).

### 106 Rediseño del histórico con el kit de Claude Design (2026-12-03)

**Pedido:** implementar el "Kit Historico asistencia" (Descargas: instrucciones + imágenes claro/oscuro de la grilla y la
ventana de la persona). Solo frontend; sin cambios de reglas, endpoints, permisos ni cálculos. Vale para jefes,
directores, coordinadores (`EquipoMensual`) y financiera/Workforce (`AsistenciaMensual`, ventana de la campaña).

- **Tokens** `--hist-*` en `src/styles/asiste-ui/historico.css`, un valor por tema con el `data-theme` que ya existía
  (sin selector nuevo); los componentes no llevan colores fijos.
- **Días**: cuadro lleno con texto, completo si cabe (~64 px, 72 para Incapacidad/Vacaciones), abreviado si no, y mínimo
  en columnas de 38 px ("▲ Tur.", sin "⇄"; letra de 9,5 px); nunca se corta. Ya no hay puntos: trabajado con cambio =
  su color + borde del acento y "⇄"; en turno = fondo de hoy + barra verde/ámbar. Tooltip y aria-label con persona,
  fecha, estado, retraso exacto, novedad y cambio aprobado. Lógica pura en `src/utils/historicoVisual.js`.
- **Grilla**: líneas de 1 px y 3 px por semana; encabezado de semana y de día (letra + número), fin de semana y hoy
  marcados; columnas finales Punt. % y Aus.; semana cerrada = un cuadro con lo más grave ("2 aus." / "1 tarde",
  "7 incap.", "5 punt."; futuras "—" o programados); la semana actual se centra con el scroll; encabezados, fila de
  grupo y nombres fijos (sticky); ancho de día calculado para llenar el panel, con mínimo de 38 px y scroll horizontal.
  Leyenda frecuente en el encabezado y botón "Leyenda" con el resto. No se virtualizó: 100 personas × 31 días fluye.
- **KPIs** en una franja con divisores (`KpisHistorico.jsx`), sobre las personas filtradas (`totalesDeEmpleados`);
  puntualidad "—" sin días trabajados. **Selector de mes** en español con anterior/siguiente (antes "November 2026").
- **Ventana de la persona**: min(1380px, 96vw), foco atrapado y devuelto al nombre, dona y línea semanal en SVG
  (hueco en semanas sin días trabajados; eje Y desde la decena inferior − 10), rejilla 4 × 2, tabla semana por semana
  con días de 44 px y los de otro mes punteados; sin scroll horizontal desde 1366 px (verificado a 1311 px de ventana).
- **Centros de costo**: mismas líneas; un clic filtra, otro clic o "Todos" quita el filtro; filas con teclado.
- Exportar CSV sin cambios. Pruebas: `npm test` en el frontend (`node --test`, sin librerías nuevas), 11 pruebas de
  etiquetas, semana cerrada, eje, meses y totales.

#### 106.1 Gráficas por centro de costo (kit v2, 2026-12-03)

El kit actualizado (`Kit Historico asistencia (1).zip`) agrega gráficas a las estadísticas por centro de costo. Se
implementan solo la 1 y la 4, como pide: **Composición de los días** (barras apiladas al 100 %: Puntual, Tarde,
Ausente, Novedad RRHH, Descanso y libre, Sin cerrar; ancho por el valor real, % entero que suma 100 por mayor residuo,
etiqueta solo si cabe y nota con los que no) y **Ausentismo por semana** (tabla centros × todas las semanas del mes,
días ausentes / días con estado de la semana completa hasta hoy, cinco niveles de rojo entre 0 y el máximo visible con
su leyenda; 0 % sin color, semana en curso "parcial", futura "—"). Orden: composición, mapa, tabla; un solo selector de
periodo, que en el mapa resalta la columna elegida. Las tres salen de la misma agregación (`agregarPorCentro` en
`src/utils/historicoVisual.js`), así las cifras coinciden. Clic en barra, nombre o fila filtra la grilla (otro clic o
"Todos" lo quita); clic en una celda del mapa filtra el centro, abre esa semana en la grilla (prop `pedido` de
`GrillaHistorico`) y lleva la vista hasta ella. El nivel 4 claro del kit (#c9534a, 4,36:1 con blanco) se cambió a
#c24a41 (4,83:1) para cumplir AA. 14 pruebas en `npm test` del frontend.

## 107. Domingos de la malla al 90 % y al 115 % (2026-12-04)

**Pedido:** al cargar la malla en Excel, (1) si se programa el domingo y la semana cumple las 42 h, ese domingo va como
dominical al 90 %; (2) si se programa el domingo, la semana pasa de 42 h y no descansa, el domingo va como extra
dominical al 115 %. Y en el reporte de horas extra se ve cuando la persona cumple el turno, no al cargar la malla.

Decidido con el usuario:
- **Reporte automático:** no hay solicitud ni aprobación. El domingo entra al reporte de horas extra (jefe, financiera y
  Workforce, Excel incluido) en las columnas "Dominicales / festivas (90%)" y "Extras dominicales / festivas (115%)".
- **Solo el exceso va al 115 %:** lo que la semana pasa de 42 h, hasta las horas del domingo; el resto del domingo, al
  90 %. Ej.: lunes a sábado 6 h (36 h) + domingo 8 h = 44 h → 2 h al 115 % y 6 h al 90 %.
- **Qué se bloquea al cargar:** menos de 42 h (salvo semana con festivo, §90.3) y pasarse de 42 h salvo que trabaje el
  domingo, no descanse ningún día y el exceso quepa en el domingo. **Ya no se exige un día de descanso por semana:**
  42 h en siete días se carga, con el domingo al 90 %.
- **Cuándo entra al reporte:** cuando la jornada del domingo está `finalizada` (no en curso, no ausente) y con minutos
  trabajados. Cuenta lo trabajado hasta lo programado; si trabajó menos, la semana se recalcula con lo trabajado ese
  domingo (programado 48 h con domingo de 6 h y trabajó 4 h → 46 h → 4 h al 115 %).

**Código.** `domain/asistencia/semanaMalla.js` (puro, con tests): `validarSemanas` aplica las reglas nuevas y devuelve
`domingos` (minutos al 90 % y 115 % de las semanas que cuadran); `clasificarDomingo` y `domingosDelReporte`, que
clasifica cada domingo con el horario de toda su semana. `reporteHorasExtraRepository.domingosTrabajados` trae los
domingos con turno y jornada finalizada con los mismos filtros (equipo del jefe o campaña);
`reporteHorasExtraService.crudasDelMes` los suma a las horas extra aprobadas, y agrega la fila si la persona no tenía
horas extra. La vista previa de la malla (`previsualizarMalla`) trae `domingos` y el modal muestra la pestaña
"Domingos"; la hoja Instrucciones de la plantilla suma el punto 9. Se calcula en vivo desde `horario_asignado`, así
que también cuenta los domingos asignados a mano o por Workforce. Sin migración (usa `horas_semanales_malla`, 110).

**Ojo:**
- Solo domingos; los festivos entre semana no entran por la malla (siguen por solicitud de hora extra).
- Una hora extra aprobada **dentro** del turno del domingo ya se clasifica como dominical al 90 % (§32) y se sumaría
  dos veces con este cálculo. Es raro (la hora extra va fuera del turno), pero si pasa hay que rechazar esa solicitud.

Verificado en local: noviembre de 2026 suma 48 h al 90 % y 4 h al 115 % de 5 domingos trabajados. 548 tests.

## 108. Horarios del jefe: intercambios, pendientes y horas extra en la grilla (2026-12-04)

**Pedido:** que en Horarios de los jefes se distinga un cambio de turno, un intercambio entre dos personas (detallado,
que se entienda) y las horas extra asignadas.

**Antes:** el cambio de turno aprobado salía con borde azul y "Cambio aprobado #N" y el libre en morado (§103.2), leídos
de las notas del horario. El intercambio se veía igual que un cambio, sin decir con quién; las horas extra y las
solicitudes pendientes no se veían.

**Ahora** cada celda muestra, además del turno:
- **Intercambio** aprobado: borde verde azulado y "⇄ con Nombre Apellido" en las dos personas.
- **Cambio de turno** aprobado: borde azul y "Cambio aprobado #N" (igual que antes). **Libre** aprobado: morado.
- **Pendiente de aprobar** (cambio, intercambio o libre): debajo del turno, en ámbar punteado: "Pendiente: 08:00–15:30",
  "Pendiente: libre" o "Pendiente: ⇄ con …".
- **Horas extra**: "+2 h extra (pend.)" punteada si está pendiente y rellena si está aprobada.
- Al pasar el mouse, el detalle: tipo, número, estado, turno nuevo y el de antes (en el intercambio, el turno que toma
  de la otra persona), motivo; en la hora extra, franja, minutos, clase (diurna, nocturna, dominical/festiva) y motivo.
- La leyenda de la grilla suma estos cinco colores.

**Código.** `GET /api/asistencia/horarios/marcas?desde=&hasta=` (`canDirigirEquipo`, mismos parámetros y alcance que
`GET /horarios`, incluido el de solo lectura de §68/§101) → `horarioService.marcasDeHorarios` →
`solicitudCambioTurnoRepository.findDiasEntre` (días de solicitudes pendientes o aprobadas, con el turno anterior que
ya guardaba `solicitud_cambio_turno_dia`), `findDias` para nombrar a la otra persona del intercambio aunque no esté en la
grilla, `horaExtraRepository.findActivasPorEmpleadosEntre` (ahora con motivo y minutos; la fecha va como texto) y sus
tramos. Lo arma el dominio puro `domain/asistencia/marcasHorario.js` (con tests). Frontend: `GestionHorarios.jsx`
(componente `MarcasDia`, leyenda) y los textos en `utils/novedadesAsistencia.js`; si la consulta de marcas falla, la
grilla se ve igual sin ellas. Sin migración.

Verificado en el navegador como Kevin Buitrago, claro y oscuro, con datos de prueba en local (semana 7-13 dic:
intercambio #18, cambio #19, cambio #20 y libre #21 pendientes, horas extra #135 pendiente y #136 aprobada).

## 109. Histórico: kit final de diseño (2026-12-04)

**Pedido:** aplicar el "Kit Historico asistencia final" (instrucciones + 6 imágenes), que reemplaza los kits de §106 y
§106.1, a la vista Histórico, la ventana de la persona y las estadísticas por centro de costo. Rediseño visual: no cambia
reglas, permisos ni cálculos.

**Ahora:**
- **Sin cuadrícula**: ninguna tabla lleva bordes verticales; las filas se separan con una línea de 1 px. En el mes
  cerrado, bandas de fondo en S2, S4 y S6; la columna de hoy con fondo en toda su altura.
- **Pastillas** sin borde, radio 9, 40 px en semana ancha y 30 en el mes cerrado. Desde 110 px, dos líneas:
  "Puntual / Entró 07:56", "Tarde · +5 min 13 s / Entró 08:05:13", "Ausente / Sin ingreso", "Vacaciones / Novedad RRHH",
  "Libre / Aprobado", "Cambio / 10:00–19:00" (día que viene) y "En turno / Entró 07:54"; entre 64 y 110 px el estado
  completo y debajo abreviado. Un día trabajado con cambio aprobado lleva borde azul de 2 px y "Cambio aprobado #id";
  en turno, barra izquierda verde o ámbar y "▲ En turno" si llegó tarde.
- **Encabezado**: caja con Hoy, Histórico, Novedades, Vacaciones, Retiros, el mes en español y Exportar.
- **8 mosaicos** (Puntualidad, Días trabajados, Horas trabajadas, Ausencias, Días con novedad, Días de descanso, Días
  tarde, Horas extra) con los colores del kit; el detalle (p. ej. "x de y días") en el tooltip.
- **Grilla**: encabezado "Mar 01/12" en semana ancha y letra sobre número en el mes cerrado; círculo de iniciales;
  etiqueta de grupo redondeada; semana cerrada de 60 px con bloque redondeado (sin datos: bloque suave con "·").
  La columna de nombres mide 240 px y 200 en el mes cerrado, para que los 30 días quepan desde 1536 px.
- **Estadísticas**: composición y ausentismo lado a lado (apilados bajo 1280 px) y la tabla debajo, sin líneas
  verticales y con la fila Total destacada. El mapa de calor pasó de 5 niveles a fondo continuo
  `rgba(214, 60, 50, 0,08 + valor × 0,57)`, siempre con el número; el selector de periodo está en la tabla y gobierna
  composición y tabla.
- **Ventana de la persona**: tarjetas del color de cada estado, paneles con encabezado azul, línea con área suave y
  solo guías horizontales; días de 66 px a 1366 sin scroll horizontal.

**Dato nuevo (sin migración):** cada día del resumen mensual trae `hora_entrada` ('HH:MM:SS' en Bogotá, de
`jornada.hora_entrada_real` vía `instanteATextoBogota`) — `domain/asistencia/resumenMensual.js`; para financiera,
`resumenMensualRepository.jornadasDiaPorCampania` suma la columna. Sin la hora, la segunda línea queda vacía (no se
inventa).

**Dato que falta:** quién aprobó el cambio de turno no viaja en el resumen del día; el tooltip no lo muestra.

**Código.** Frontend: `styles/asiste-ui/historico.css` (tokens del kit), `GrillaHistorico.jsx`, `KpisHistorico.jsx`,
`EstadisticasCentroCosto.jsx`, `EstadisticaEmpleadoModal.jsx`, `EquipoMensual.jsx`, `financiera/AsistenciaMensual.jsx`
y `utils/historicoVisual.js` (`lineasDia`, `iniciales`, `fondoCalor`; la semana cerrada sin datos es `suave` "·"),
con tests. Verificado en el navegador como Kevin Buitrago: mes en curso y cerrado, claro y oscuro, ventana de la
persona; sin etiquetas cortadas a 1366, 1440 y 1536 px.

## §110. Alerta de personas sin horario después de cargar la malla (2026-12-04)

Pedido: cuando el jefe carga una malla y sale bien, el programa revisa si **toda** su gente a cargo quedó con horario y,
si no, le muestra quiénes faltan para que los cargue.

- **Cuándo**: después del commit de `POST /api/asistencia/horarios/malla/aplicar` (`horarioService.aplicarMalla`), también
  cuando la malla no traía cambios. La respuesta suma `cobertura: { desde, hasta, total_personas, personas }`; cada persona
  trae `users_company_id, nombre, cedula, cargo, centro_costo, fechas` (días sin horario).
- **Qué días**: de la primera a la última fecha de la malla desde hoy (no se revisa el pasado).
- **A quién**: el equipo directo del jefe (`equipoRepo.listaEmpleadosACargo`, el mismo de la plantilla y del cargue).
- **Qué no es faltante**: un día con horario (turno, descanso o libre), un día con novedad de RRHH (`novedadEquipoRepo.vigentesDe`)
  y los días anteriores a la fecha de ingreso. Regla pura en `domain/asistencia/coberturaMalla.js` (con tests).
- Si la consulta falla, el cargue ya está guardado: se registra el error y `cobertura` va en `null` (la pantalla no muestra la alerta).
- La malla de Workforce no la usa (no tiene "equipo"; Workforce tiene su propia vista "Sin horario", §70).
- **Frontend**: `AlertaSinHorario.jsx` en Horarios del jefe: recuadro ámbar con "N de M personas a tu cargo quedaron sin
  horario del … al …" y la tabla persona · cédula · cargo y centro de costo · días sin horario (los primeros 8 y "Ver las N
  personas"); si todos quedaron cubiertos, un aviso verde. Se queda hasta que el jefe lo cierra. Textos en `utils/coberturaMalla.js` (con test).
- Sin migración.

## §111. Plantilla de la malla del jefe por centro de costo (2026-12-04)

En "Cargar malla (Excel)", además de Desde y Hasta, el jefe puede elegir **Centro de costo** (los de su equipo; arranca en el
que tenga filtrado en la grilla). Con centro, la plantilla trae solo las personas de ese centro; sin elegir ("Todo mi
equipo") trae a todos, como antes. `GET /api/asistencia/horarios/malla/plantilla?desde&hasta&centro_costo_id` (opcional,
entero; `plantillaMallaQuerySchema`); un centro sin personal del jefe responde 422 "No tienes personal a cargo en ese centro
de costo". El archivo se llama `plantilla_malla_cc<id>_…`. El cargue no cambia: valida contra todo el equipo. Sin migración.

### §109.1. Arreglo: histórico en blanco en el detalle de campaña de financiera y Workforce (2026-12-04)

En "Reporte Asistencia" → Ver detalle, el calendario diario y las estadísticas por centro de costo no se veían: los
`.hist-panel` (con `overflow: hidden`) dentro del `.ai-modal-body` en columna se encogían a alto 0. Se agregó
`.ai-modal-body > .hist-panel { flex-shrink: 0; }` en `historico.css` (mismo arreglo que el modal del empleado). Solo frontend.

## §112. Personas en un área de ZKBio que no se lee: servicios generales y Mayra Barbosa (2026-12-04)

**Caso:** Maritza Reyes (auxiliar de servicios generales, centro ADMINISTRATIVO) y Mayra Barbosa (jefe de operaciones,
DIRECCION OPERATIVA) salían "No ha llegado" aunque pasaron por el molinete. En ZKBio están en las áreas `SERVGENERALES` y
`AGENTES CLARO`, y el Gestor solo pide las de `molinete_departamentos` (`STAFF,ADMINISTRATIVO,TECNOLOGIA`, §54, §80.1):
el intermediario no las lee y el Gestor las descartaría como `fuera_de_area`.

- **Servicios generales:** agregar el área al parámetro y reiniciar (el parámetro se guarda en memoria):
  `UPDATE asistencia_parametro SET valor = 'STAFF,ADMINISTRATIVO,TECNOLOGIA,SERVGENERALES' WHERE clave = 'molinete_departamentos';`
  y `pm2 restart gestor-backend`.
- **Áreas por persona (mismo día, back siguiente a 89b5c5a):** el Gestor ya no depende de que ZKBio tenga a la persona en el
  área correcta. Además de las áreas de staff (`molinete_departamentos`, se procesan como siempre) lee las de
  `molinete_departamentos_por_persona` (por defecto en código: SERVGENERALES, AGENTES CLARO, FORMACION, AGENTE OBAMA,
  CAFETERIA, ASISTE, CLIENTESCLARO, PUSHER; `'-'` = ninguna; VISITANTES no, no tienen ficha). En esas, cada marcación se
  relaciona por cédula y se aplica solo si la ficha activa dice que la persona **no** marca por AsisLock
  (`fuenteMarcaje.usaAsislock`: centro de staff, o cargo que no es agente/asesor/coordinador/backoffice; un jefe entra
  aunque esté en un centro de campaña). Las de agentes cuentan `no_staff` y se guardan en `molinete_marcacion` como
  `ignorado`, sin ficha (`guardarIgnoradas`, un INSERT IGNORE por lote): sin eso la marca de agua no avanzaba y el
  intermediario las reenviaba en cada pasada hasta que llegara una del staff (visto en local: las mismas 20 cada 2 s).
  No salen en ninguna pantalla (las consultas van por ficha). Las de otras áreas, `fuera_de_area`. Así los agentes siguen solo con AsisLock y Mayra o servicios generales entran solos.
  Dominio: `molinete.areasDeLectura`, `tratamientoPorArea`, `aceptarPorFicha` (con tests); servicio:
  `molineteService.filtrarPorArea`, que usan `recibirLote` y la lectura directa; `estadoLectura` devuelve la unión, así
  que el **intermediario no cambia** (lee lo que el Gestor le dice). Sin migración: basta desplegar y reiniciar. El
  `UPDATE` de SERVGENERALES en `molinete_departamentos` ya no hace falta (si se corrió, no estorba). Lo que se marcó
  antes del despliegue no se vuelve a leer: se recupera con el script de abajo. Probado en local: Mayra (AGENTES CLARO) y
  Maritza (SERVGENERALES) → entrada; un agente en AGENTES CLARO → `no_staff`; VISITANTES → `fuera_de_area`. 561 tests.
- **Recuperar lo no leído:** `node scripts/recuperarMarcacionesMolinete.js --archivo=marcaciones.csv [--aplicar]`, con la
  exportación de la consulta que trae el encabezado del script. `molineteService.recuperarMarcaciones` pasa cada fila por
  el mismo `procesar()` del intermediario, sin el filtro de área; sin `--aplicar` dice a qué ficha iría cada una. Es
  idempotente (`unique_key`). Se corre el mismo día, antes del cierre: con la jornada cerrada la marcación se ignora.
  Probado en local (entrada, cruce y segunda corrida `duplicado`) y limpiado. Sin migración. 557 tests.

## §113. Horas extra: el reporte cuenta lo cumplido, no lo aprobado (2026-12-04)

**Pedido:** que las horas extra aprobadas no entren al reporte hasta que termine su franja, para saber si la persona
cumplió; si se fue antes, que pase lo cumplido y se vea la hora de su último registro; en la hora extra después del
turno, el último registro del día dice si se quedó.

**Antes:** `reporteDelMes` sumaba los tramos de toda hora extra `aprobada` del mes: lo aprobado, aunque la franja no
hubiera llegado (una del 20-dic salía el 4-dic) o la persona se hubiera ido a la hora normal. Lo trabajado solo llegaba
a `jornada.minutos_extra` (histórico), no al reporte.

**Ahora** (reporte del jefe, de financiera y de Workforce, el Excel y el costo de nómina del Home de financiera, que usa
el mismo reporte):
- **Programada** mientras la franja no termina o la jornada del día sigue abierta: sin horas ni dinero.
- **Cumplió**: se quedó toda la franja → los tramos aprobados (con el ajuste del director, si lo hubo).
- **Parcial**: lo cumplido = la parte de la franja entre su entrada y su **último registro del día** (último evento de
  la jornada o última marcación válida del molinete, lo más tarde). Esa parte se vuelve a clasificar con el mismo
  clasificador (si se fue antes, quizá no alcanzó lo nocturno); sin ventana nocturna para la fecha, se reparten los
  tramos aprobados en proporción. Nunca más de lo aprobado.
- **No cumplió**: nada dentro de la franja, sin jornada o ausente → 0, con su último registro a la vista.
- **Sin franja**: horas extra viejas sin `hora_inicio`/`hora_fin` (antes de la 074) → lo aprobado, como antes.
- Vale también para la hora extra **antes** de la entrada: cuenta desde que llegó.
- Los domingos de la malla (§107) no cambian.

Cada fila lleva `cumplimiento: { aprobadas_horas, cumplidas_horas, programadas_horas, conteo, horas_extra: [{ idhora_extra,
fecha, hora_inicio, hora_fin, estado, minutos_aprobados, minutos_cumplidos, ultimo_registro, motivo }] }`. Una persona
con horas extra solo programadas o no cumplidas aparece con 0 h, para que se vea.

**Código.** Dominio puro `domain/asistencia/cumplimientoHoraExtra.js` (`evaluarCumplimiento`, `tramosDelReporte`,
`ajustarTramos`, `resumenDe`, con tests). `reporteHorasExtraRepository.horasExtraAprobadasDelMes` (una fila por hora extra
con la jornada del día; reemplaza a `reporteDelMes`); `reporteHorasExtraService.crudasDelMes` evalúa y suma, y reclasifica
la parte de las parciales con `horaExtraService.calcularTramos`. Excel: columnas "Horas extra aprobadas (h)", "Horas extra
cumplidas (h)", "Por cumplir (h)" y "Cumplimiento", y hoja nueva **"Cumplimiento"** con una fila por hora extra (franja,
aprobadas, cumplidas, estado, último registro, motivo). Frontend: columna "Cumplimiento" (`CumplimientoHorasExtra.jsx`)
en `ReporteHorasExtra` (jefe, con el CSV) y `financiera/ReportesHorasExtra` (financiera y Workforce); textos en
`utils/reporteHorasExtra.js` (con tests). Sin migración. 573 tests backend, 22 frontend, `vite build` sin errores.

Probado en local con horas extra temporales sobre la jornada 3052 (último registro 22:02:08): 20:02–21:32 cumplió 90/90,
21:02–23:02 parcial 60/120 (reclasificada como extra nocturna), 22:12–23:12 no cumplió; borradas después.

**Despliegue:** backend y frontend, sin migración. Backend primero: el frontend viejo ignora el campo nuevo.

**Ojo:** el cumplimiento mide presencia entre entrada y último registro; no descuenta pausas dentro de la franja. Es un
cálculo en vivo: si se corrige una marcación del día, el reporte cambia solo.

### 113.1 Cada pantalla con lo suyo: "Horas extra" vigila, el reporte paga (2026-12-04)

Pedido del usuario: el jefe tiene dos vistas y se pisaban; el reporte mostraba filas en 0 h de horas programadas o no
cumplidas, y "Horas extra" mezclaba en "Aprobadas" las que ya pasaron con las que vienen.

- **"Horas extra"** (jefe, director y empleado): los mosaicos filtran por **categoría**, que calcula el servidor
  (`cumplimientoHoraExtra.categoriaDe`) y viaja en cada fila de `/horas-extra/mias`, `/solicitadas` y `/bandeja`
  (`horaExtraService.adjuntarTramos` → `categoria` y `cumplimiento {estado, minutos_cumplidos, ultimo_registro}`, con
  la jornada de `horaExtraRepository.jornadasDe`): **Pendientes** (por aprobar), **Por cumplir** (aprobada, la franja
  no termina), **Cumplidas** (cumplió, parcial o vieja sin franja), **No cumplidas** (con su último registro) y
  **Rechazadas** (con el motivo del director). Cada mosaico muestra cuántas y sus horas.
- **Reporte de horas extra** (jefe y financiera): solo lo que se paga (`cumplimiento.esPagable`: cumplió, parcial, sin
  franja). Quien solo tiene programadas o no cumplidas no aparece; se quitó "por cumplir" del reporte y la columna
  "Por cumplir (h)" del Excel.
- **Excel de financiera, hoja "Cumplimiento"**: auditoría con **todas** las horas extra del mes en cualquier estado
  (`reporteHorasExtraService.auditoriaDelMes`, `reporteHorasExtraRepository.horasExtraDelMes({estados})`): estado,
  detalle, solicitadas/aprobadas/cumplidas, último registro, motivo y comentario del director. La hoja "Resumen" suma
  cuántas y cuántas horas hay en cada estado.

Sin migración. Backend y frontend juntos: el frontend nuevo filtra por `categoria` (si no viene, cae a `estado`).

**Ajuste del mismo día (decisión del usuario, sin fecha de corte):**
- **Financiera ve todas las aprobadas** en su reporte (pantalla y hoja "Horas extra" del Excel): también las por cumplir
  y las no cumplidas, en 0 h, con su estado y último registro, y decide a quién paga. Los totales siguen sumando solo
  lo cumplido (`crudasDelMes({ soloPagables: false })`). El jefe sigue viendo solo lo cumplido. Vuelve la columna
  "Por cumplir (h)" del Excel.
- **No hay fecha de corte:** las horas extra ya aprobadas en producción se miden igual, en vivo, apenas se despliega;
  los meses anteriores también muestran lo cumplido.
- **Jornada que nunca se cerró:** una jornada `en_curso`/`en_pausa` solo deja la hora extra "programada" durante 12 h
  después del fin de la franja; pasado eso se mide con el último registro que haya. Antes del crontab de producción
  (§77) hubo jornadas sin cerrar que habrían dejado su hora extra "por cumplir" para siempre.
- **Revisión de solo lectura:** `node scripts/revisarCumplimientoHorasExtra.js --periodo=AAAA-MM [--campania=id]`
  cuenta las horas extra del mes por estado y lista las no cumplidas, las parciales y las por cumplir. No escribe nada.
- **"Mi equipo" (antes "Mis solicitudes"):** el jefe ve las horas extra que pidió y las de la gente que gestiona aunque
  las haya pedido otro (su director, otro jefe): `horaExtraRepository.findPorSolicitante({ equipo })`. Caso de Kevin
  Buitrago en producción: financiera veía ~60 horas extra programadas de su equipo y él ninguna en "Horas extra".
  La pantalla abre en "Por aprobar" solo si hay pendientes por aprobar; si no, en "Mi equipo".

### 113.2 Excepción por persona: horas extra que nacen aprobadas (2026-12-04)

Pedido del usuario: Carlos Julian Salomon Romero (Jefe de operaciones, OBAMACARE) no solicita horas extra, las **crea**
para su equipo y quedan aprobadas, como un director (§94). Mismo día, su equipo pasó a ser el centro de costo EUAL VITIEL
más Brandon Alfonso (Backoffice Obamacare, excepción a §87) poniéndolo de `gestor_asistencia_id` con SQL de datos
(`Descargas/equipo_julian_salomon_2026-12-04.sql`, con diagnóstico; los de otros centros que lo tienen de jefe en la ficha
quedan para que RRHH los corrija).

- Parámetro `horas_extra_autoaprobadas_cedulas` (migración 116, texto, cédulas separadas por coma; vacío = nadie). La
  cédula de Julian va en `Descargas/116b_horas_extra_autoaprobadas_julian.sql`; luego `pm2 restart gestor-backend`.
- `aprobacionJerarquica.autoapruebaHorasExtra({ cargo, cedula, cedulasAutoaprobadas })` = director o cédula en la lista;
  `horaExtraService.creaHorasExtraAprobadas(ficha)` lo usa en el formulario, en el Excel (previsualizar y enviar) y en
  `/cambios-turno/permisos` (`horas_extra_autoaprobadas`, que la pantalla ya usaba para no decir "La aprueba…").
- Quedan aprobadas por él mismo (`aprobador_users_company_id` = su ficha) con el comentario "Aprobada al crearla: la creó
  un director o un jefe autorizado", y el empleado recibe el aviso de hora extra aprobada.
- Sin la 116 el código funciona igual que antes (solo directores). Backend y frontend (texto) se despliegan juntos.

## §114. Hellen Martinez (Jefe de Backoffice) gestiona a 5 personas que no son backoffice por cargo (2026-12-09)

**Pedido:** que Hellen vea y les cargue horario (pantalla y malla) a Yoliceth Sarmiento (Agente), Hilder Ramírez
(Coordinador), Lina Páez (BackOffice PE), Ana Carolina Martinez y Yessica Tibaduiza (Legalizadoras), aunque haya
excepciones.

**Causa:** por regla (§87) a la Jefe de Backoffice solo le llegan los cargos con BACKOFFICE; el resto la gestiona
`gestorDe` = `gestor_asistencia_id` o, si no hay, el jefe de área. Las legalizadoras la tienen de jefe inmediato, pero
eso no basta para gestionar (solo para consulta).

**Arreglo (solo datos, sin código ni migración):** `Downloads/equipo_hellen_martinez_2026-12-09.sql` (con cédulas, no se
versiona): diagnóstico, `gestor_asistencia_id` = Hellen en el contrato vigente más reciente de las 5 y verificación.
Idempotente; no hace falta reiniciar el backend. Probado en local: su equipo pasa de 19 a 23 (Hilder no existe en la
BD local). Un contrato nuevo (traspaso) no copia el gestor: habría que volver a correrlo. **Corrido en producción el 2026-12-09.**

## §115. Equipo → Personal: información laboral del equipo y su Excel (2026-12-09)

**Pedido:** que jefes y directores tengan en Equipo una pestaña "Personal" con la información laboral de su equipo,
sin documentos ni información personal, y un botón "Personal" que descargue en Excel toda esa información laboral.

- **Quién:** solo jefes de área y directores: `canDirigirEquipo` (gestiona un equipo) **y** cargo que no sea de
  coordinador (`veraPersonalEquipo` en `domain/asistencia/vistaTodasCampanias.js`, con `esCoordinador` de §86/§98). Un
  coordinador que figure como gestor de alguien recibe 403 en la API y no ve la pestaña: `/equipo/permisos` trae
  `ver_personal` y `SelectorVistaEquipo` la oculta sin él. En `/asistencia/equipo/personal` se redirige a Equipo.
  (Caso que lo destapó: la jefa del seed, Marta Lucía Rondón, tiene cargo Coordinador y veía la pestaña.)
- **Alcance:** toda la gente vigente de su árbol (`equipoRepository.idsDelArbol`, tres líneas de mando y gestor), con
  `directo` = la gestiona él (le asigna horario). Los retirados quedan en la pestaña Retiros.
- **Datos:** `personalEquipoRepository.laboralesDe` solo lee columnas laborales —no consulta datos personales, salario,
  seguridad social, cuentas ni documentos—. `utils/personalEquipo.js` usa la lista blanca de Workforce
  (`CAMPOS_LABORALES`, recursoshumanos §65) sin las columnas de retiro: cédula, nombre, estado, cliente, campaña, área,
  cargo, centro de costo y su código, ciudad, piso, modalidad, oleada, empresa, tipo de contrato, ingreso, fin de periodo de
  prueba y de contrato, director, jefe de área, jefe inmediato, gestor de asistencia y analista. Tests en
  `tests/asistencia/personalEquipo.test.js`.
- **API:** `GET /api/asistencia/personal-equipo` y `GET /api/asistencia/personal-equipo/excel` (hojas "Personal" y
  "Resumen", `personal_equipo_<AAAA-MM-DD>.xlsx`). `personalEquipoService` / `personalEquipoController`.
- **Frontend:** pestaña "Personal" en `SelectorVistaEquipo` (`soloGestion`), pantalla `PersonalEquipo.jsx` en
  `/operaciones/equipo/personal`: mosaicos (personas, gestión directa, sin gestión directa, campañas, centros; los de gestión
  filtran al hacer clic), búsqueda, filtros de campaña, centro de costo y gestión (toda / directa / sin gestión directa: está
  en su equipo por RRHH pero la gestiona otra persona, p. ej. Lina Páez con Kevin tras §114), tabla y botón "Personal" (el Excel trae todo el equipo, sin los filtros de pantalla).
  Cada fila tiene un ojo que abre la ficha laboral completa (los mismos campos del Excel en Contrato, Puesto y Jefaturas),
  con los datos que ya trajo la lista: no hay otra petición.
  La lista (y el Excel) va del registro más reciente al más antiguo (`users_company.created_at`), con la columna
  "Registro" (día de Bogotá) al inicio, y se pagina de a 20 (20/50/100) con el `Pagination` de RRHH.
- Probado en local: la coordinadora del seed recibe 403 y no ve la pestaña; Hellen (Jefe de Backoffice) ve 25 (23 directas). Sin migración; backend y frontend juntos.

## §116. Kevin Buitrago ve 4 agentes de HOGAR en su Equipo (2026-12-09, pendiente de RRHH)

**Caso.** En producción, Kevin Yobany Buitrago Ladino (Jefe de Operaciones, T&T) ve en Equipo → Personal la campaña
HOGAR: 2 campañas, 4 centros de costo y 127 personas, 121 de gestión directa. Las 4 personas de HOGAR son agentes de
**HOGAR · CBAH OUTBOUND** con jefe inmediato **Diana Marcela Sastre Quintero** y jefe de área **Carlos Julian Salomon
Romero**: Laura Valentina Ladino Quintero, Raul Andres Cala Carmona, Bairon Israel Benavides y David Ismael Hernandez
Mendoza.

**Diagnóstico** (`Descargas/diagnostico_kevin_hogar_2026-12-09.sql`, solo lectura, con cédula, no se versiona):
- El árbol de Kevin (tres líneas de mando, en cascada, §57) trae **4 filas de HOGAR**.
- **Ninguna** tiene a Kevin como jefe inmediato, jefe de área ni gestor (consulta 2: 0 filas).
- Llegan en cascada: **Diana Marcela Sastre está en el árbol de Kevin** (en su ficha figura Kevin, o alguien de su
  equipo, como su jefe), y el árbol arrastra a quienes ella tiene de jefe inmediato. No son de gestión directa de Kevin:
  sus horarios los gestiona Julian (`COALESCE(gestor, jefe_area)`).

**No es un error del código**: pasa en todas las pestañas de Equipo (Hoy, Histórico, Novedades, Personal…), no solo en
Personal. Es un dato de la ficha. Falta definir con RRHH cuál de los dos casos es:
1. Diana es de HOGAR, con Julian, y en su ficha quedó Kevin (o una coordinadora suya) como jefe → se corrige el jefe
   en la ficha de Diana y los 4 dejan de salirle a Kevin.
2. Diana sí es del equipo de Kevin (T&T) y los 4 agentes de HOGAR le quedaron asignados por error → se les cambia el
   jefe inmediato a la coordinadora de HOGAR que corresponda.

Para confirmarlo: en Personal de Kevin, buscar "Sastre" con todas las campañas y abrir el ojo (campaña y Jefaturas).
Cuando RRHH defina, la corrección va por la ficha o por un SQL de datos en Descargas (diagnóstico, cambio, verificación),
como el de §114.

**Arreglo de pantalla del mismo día** (frontend, sin migración): en Personal, el filtro de centro de costo depende de la
campaña elegida y cada opción muestra cuántas personas tiene; antes se podía elegir HOGAR con CBAH OUTBOUND, no
coincidía nadie y salía "Nadie coincide con los filtros". Además, el mosaico y el filtro "Sin gestión directa".

## §117. El ajuste de la primera marcación funciona en producción, por el intermediario (2026-12-09)

**Problema:** `POST /api/asistencia/molinete/primera-marcacion` (§99) respondía en producción 503
`MOLINETE_NO_CONFIGURADO`: el servidor del Gestor no alcanza la base de ZKBio (§80) y el endpoint la leía directo.
Ese día se corrigió a mano con la receta SQL (`Descargas/ajuste_primera_marcacion_1071168306_2026-12-09.sql`:
entrada de 09:04:39 a 08:54:39, marcación 17791, evento 24827, jornada 9340 de producción).

**Cómo funciona ahora** (sin migración):
1. Postman/financiera o admin hace el mismo POST `{ cedula, fecha }`.
2. Si el Gestor tiene conexión directa (`MOLINETE_PG_*`, local) lee ZKBio como antes. Si no, pero tiene
   `MOLINETE_API_KEY` (producción), deja la lectura en una **cola en memoria**
   (`services/asistencia/molineteLecturasPendientes.js`) y espera hasta **30 s**.
3. El intermediario, en su siguiente `GET /estado` (cada ~2 s), recibe `ajustes_pendientes: [{ id, tipo:
   'primera_del_dia', cedula, desde, hasta, departamentos }]`, lee en ZKBio la primera marcación (misma consulta que
   `findPrimeraDelDia`) y responde `POST /api/integraciones/molinete/v1/ajustes/:id` con `{ marcacion }` (o
   `null` si no hay, o `{ error }`), con su misma API key.
4. El Gestor aplica el ajuste de §99 (misma decisión, mismas respuestas 200/404/409/422) y **recalcula la jornada
   solo**: no hace falta `recalcularJornadas`.
- La lectura de ZKBio se hace **antes** de abrir la transacción, para no tener la jornada bloqueada mientras se
  espera; dentro se vuelve a leer lo del Gestor con `FOR UPDATE` y se decide con eso.
- Respuestas nuevas: **504** `MOLINETE_SIN_RESPUESTA` (el intermediario no contestó en 30 s; no cambia nada),
  **502** `MOLINETE_ERROR_LECTURA` (el intermediario no pudo leer ZKBio), **429** `MOLINETE_OCUPADO` (más de 20 en
  espera). Si se reinicia el backend con una lectura pendiente, se pierde y basta con repetir la petición.
- Un intermediario viejo ignora `ajustes_pendientes`: sin actualizarlo, la petición responde 504.

**Probado en local (2026-12-09)** con un Gestor en el puerto 5099 sin `MOLINETE_PG_*` (como producción) y el
intermediario real leyendo ZKBio: sin intermediario, 504 a los 30 s sin cambios; con él, 200 en 0,5 s, la cédula
1071168306 pasó de 09:04:39 a 08:54:39 (1 evento movido, jornada recalculada) y la segunda llamada dijo "ya coincide".
588 tests en el Gestor (6 nuevos) y 16 en el intermediario (2 nuevos).

**Despliegue:**
1. Gestor: pull + `pm2 restart gestor-backend`. Sin migración; `MOLINETE_API_KEY` ya está en el `.env` de producción.
2. Intermediario en HADES (`gestor-molinete`): pull y reiniciar la tarea programada (README, "Actualizar").
3. Postman: `POST http://31.97.138.23:5001/api/asistencia/molinete/primera-marcacion` con `x-auth-token` de
   financiera o admin y `{ "cedula": "...", "fecha": "AAAA-MM-DD" }`.

## 118. El Director de Tecnología ajusta su propia marcación del molinete (2026-12-09)

Pedido: el Director de Tecnología debe poder traer a la visual del Gestor su primera marcación corregida en el biométrico, desde **Mi jornada → Estadísticas**, sin pasar por financiera. **Solo la suya**: la cédula va fija y la pone el servidor desde su ficha.

- `GET /api/asistencia/mi-jornada/molinete/ajuste` → `{ permitido, cedula }`. La pantalla solo muestra el panel con `permitido: true`.
- `POST /api/asistencia/mi-jornada/molinete/primera-marcacion` con `{ fecha }` → el mismo resultado de §99. Si el cuerpo trae una cédula, se ignora.
- Quién puede: por cargo, `CARGOS_AJUSTE_PROPIO_MOLINETE = ['DIRECTOR DE TECNOLOGIA']` en `domain/asistencia/vistaTodasCampanias.js` (`ajustaSuPrimeraMarcacion`). Otro cargo recibe 403. Para sumar un cargo, se agrega ahí.
- Usa la misma lectura de §117: en producción va por el intermediario de HADES (hasta 30 s; 504 si no responde).
- Frontend: panel "Ajustar mi marcación del molinete" en `MisEstadisticas.jsx` (cédula fija, fecha hasta hoy); si ajusta, recarga las estadísticas y el calendario.
- Sin migración. Igual que §99, no deja rastro en la base (ver la respuesta sobre evidencias: solo el log de HADES).

## 119. Cerrar a mano jornadas de días pasados que quedaron abiertas (2026-12-09)

Síntoma: en producción, empleados de días que ya pasaron siguen "en turno" (`jornada.estado` en `en_curso`/`en_pausa`). Causa: el cierre nocturno no corre porque producción no tiene el crontab (§77). El 2026-12-09 había **1.066 jornadas abiertas en 42 días** (del 2026-09-30 al 2026-12-08); se cerraron todas, sin errores.

**No usar `scripts/cerrarJornadasDelDia.js --fecha=` para esto**: además de cerrar, crea una jornada `ausente` a cada activo con horario y sin entrada ese día (hacia atrás llena de ausencias semanas en que no se usaba el sistema) y solo recorre activos (los retirados quedan abiertos). Lo que se usa es `cierreService.normalizarJornada` solo sobre las jornadas abiertas: no crea ausencias.

En el servidor, desde `/root/gestor-tecnico-backend`:

1. Ver qué días tienen jornadas abiertas (antes de hoy, hora de Bogotá):
   ```bash
   node -e "const db=require('./config/db');const {fechaLaboral}=require('./utils/fechaBogota');db.query(\"SELECT DATE_FORMAT(fecha,'%Y-%m-%d') AS fecha, COUNT(*) AS abiertas FROM jornada WHERE estado IN ('en_curso','en_pausa') AND fecha < ? GROUP BY fecha ORDER BY fecha\",[fechaLaboral(new Date())]).then(([r])=>{console.table(r);process.exit(0)})"
   ```
2. Probar con un día (la fecha va al final) y revisar en el Gestor a alguien de ese día:
   ```bash
   node -e "const db=require('./config/db');const c=require('./services/asistencia/cierreService');const {fechaLaboral}=require('./utils/fechaBogota');(async()=>{const ahora=new Date();const solo=process.argv[1]||null;const [r]=await db.query(\"SELECT users_company_id AS id, DATE_FORMAT(fecha,'%Y-%m-%d') AS fecha FROM jornada WHERE estado IN ('en_curso','en_pausa') AND fecha < ? AND (? IS NULL OR fecha = ?) ORDER BY fecha\",[fechaLaboral(ahora),solo,solo]);let n=0,e=0;for(const j of r){try{await c.normalizarJornada(j.id,j.fecha,ahora);n++}catch(err){e++;console.error(j.fecha,j.id,err.message)}}console.log('Cerradas:',n,'Errores:',e);process.exit(0)})()" 2026-12-08
   ```
3. Cerrar todos: el mismo comando **sin la fecha** al final. Debe terminar en `Cerradas: N Errores: 0`.
4. Volver a correr el paso 1: la tabla debe salir vacía.

Hora de la salida que pone (reglas del cierre nocturno, §10, §42, §54): logout de AsisLock sin reconexión → la salida programada (o el logout si fue después); staff del molinete → su última marcación; con horario → la salida programada; **sin horario ni nada de lo anterior → 23:59:59 de ese día** (cuenta casi 16 h: si aparecen horas infladas, es esto). La jornada queda marcada como cerrada automáticamente.

Para que no se repita: el cierre nocturno en el crontab de producción (`crontab -l` / `crontab -e`):
```
30 4 * * * cd /root/gestor-tecnico-backend && /usr/bin/node scripts/cerrarJornadasDelDia.js >> /root/logs/cierre-asistencia.log 2>&1
```
(la ruta de `which node`; `mkdir -p /root/logs` antes). Ese corre sobre el día actual y ahí sí crear ausencias es lo correcto.

### 119.1 Segunda limpieza y crontab instalado en producción (2026-12-11)

- Se habían vuelto a acumular **145 jornadas abiertas**: 41 del 2026-12-09 y 104 del 2026-12-10. Se cerraron con los pasos de arriba (primero el 9 como prueba, luego el resto), con `Cerradas: 41 Errores: 0` y `Cerradas: 104 Errores: 0`. La verificación final dio `Cerradas: 0`.
- **El crontab de `root` quedó instalado el 2026-12-11** (antes no existía: `no crontab for root`). `which node` → `/usr/bin/node`, y se creó `/root/logs`. `crontab -l`:
  ```
  30 4 * * * cd /root/gestor-tecnico-backend && /usr/bin/node scripts/cerrarJornadasDelDia.js >> /root/logs/cierre-asistencia.log 2>&1
  ```
  Corre a las 04:30 UTC = 11:30 p. m. de Bogotá. La primera corrida fue la noche del 2026-12-11. Para revisar: `tail -n 50 /root/logs/cierre-asistencia.log`.
- El crontab tiene **solo el cierre nocturno**. Los despachadores de Hydra (`scripts/despacharEnviosHydra.js`, cada minuto, `conexionhydra.md`) y de AsisLock (§31, espera la URL y la clave de AsisLock) siguen sin instalar.
- Si un día vuelven a aparecer jornadas abiertas de días pasados, revisa primero el log: el cierre falló o no corrió. Después ciérralas con los pasos de §119.

### 118.1 El Director de Tecnología ajusta cualquier cédula (2026-12-10)

Pedido: que pueda escribir cualquier cédula para ajustar la hora de llegada, no solo la suya. `POST /api/asistencia/mi-jornada/molinete/primera-marcacion` acepta `{ cedula?, fecha }`: sin cédula usa la suya. El permiso sigue por cargo en el servidor (`CARGOS_AJUSTE_PROPIO_MOLINETE`); otro cargo recibe 403 aunque mande cédula. La pantalla trae su cédula por defecto, editable, con un botón "Mi cédula" para volver a la suya; el panel se llama "Ajustar marcación del molinete". Mismo resultado y mismos errores de §99 (404 si la cédula no tiene ficha o no tiene marcaciones). Sin migración.

## 120. Calendario de Mi jornada → Estadísticas con horario y novedades (2026-12-10)

El calendario del mes en Mi jornada → Estadísticas muestra en cada día, además de puntual/tarde/ausente:

- **El horario asignado**: `08:00–17:00` (con "· Virtual" si es virtual), o la etiqueta **Descanso**/**Libre** con rayas cian. Los días futuros también lo muestran, porque el horario es la malla y no un hecho. Un día pasado sin horario, sin jornada y sin novedad dice "Sin horario".
- **La novedad de RRHH** que cubre el día (incapacidad, vacaciones, licencia…), en azul, solo con su tipo y sus fechas, sin diagnóstico. Si cubre el día completo y no trabajó, el día se pinta como novedad y no como ausente.
- **Las novedades de asistencia** (cambio de turno, intercambio, libre) pendientes o aprobadas, la pendiente con borde punteado y "· pend.".
- Al pasar el mouse, el detalle: plantilla, fechas de la novedad y horas del cambio de turno.

Backend: `GET /api/asistencia/mi-calendario?desde=&hasta=` (`canRegistrarAsistencia`, máximo 62 días) → `{ desde, hasta, dias: [{ fecha, horario, novedad_rrhh, novedades_asistencia }] }`. Arma los días `domain/asistencia/miCalendario.js` (puro, con test) a partir de `horarioAsignadoRepository.findRango`, `novedadEquipoRepository.vigentesDe` y `solicitudCambioTurnoRepository.findDiasEntre`. Frontend: `asistenciaService.getMiCalendario`, `MisEstadisticas.jsx` y las clases `.ai-cal--detalle` de `components.css`. Si el calendario falla, las jornadas se siguen viendo. Sin migración.

## 121. Mi jornada sin pausas para quien solo marca en el molinete (2026-12-10)

El staff que solo entra por el molinete no usa baño, break, almuerzo ni capacitación. A esas personas, Mi jornada ya no les muestra los botones de Baño y Almuerzo ni los datos "Baño hoy", "Break hoy", "Capacitación" y "Almuerzo". Siguen viendo el reloj, la entrada, la salida programada, el tiempo laborado y el botón de salida.

- **A quién se le ocultan** (corregido el 2026-12-10, `consultaService.soloMolinete`): a quien **no marca por AsisLock** según la regla de §83 (`domain/asistencia/fuenteMarcaje.js` → `usaAsislock`), por cargo y centro de costo de su ficha. Se ocultan a los centros de staff (ADMINISTRATIVO, STAFF, TECNOLOGIA, RECURSOS HUMANOS, WORKFORCE, DIRECCION…) y a los cargos de jefe, director o gerente. Las ven los agentes, asesores, coordinadores y backoffice, y cualquiera que hoy tenga registros de AsisLock. La primera versión decidía por los orígenes de los últimos 30 días y al Director de Tecnología le seguían saliendo las pausas en producción; ahora no depende de su historial. El campo de la respuesta se sigue llamando `solo_molinete` para no tocar el frontend.
- `GET /api/asistencia/mi-jornada/hoy` trae `solo_molinete` (`consultaService.soloMolinete`, con `jornadaEventoRepository.origenesDesde`).
- El servidor también lo aplica: `POST /mi-jornada/pausa` responde 422 a quien es solo molinete.
- Frontend: `BotonesPausa.jsx` y `ContadorJornada.jsx`. Sin migración.

## 122. Fecha de retiro en la Red Maestra solo para la campaña T&T (2026-12-10)

Pedido del usuario: registrar la fecha de retiro en la RM (§59) es solo de la campaña T&T (la de Kevin Buitrago);
ninguna otra campaña de Claro (HOGAR, MOVIL, PYMES…) tiene esa opción. En producción la alerta del admin marcaba
55 pendientes y varios eran de HOGAR.

- Regla en `domain/asistencia/retirosEquipo.js`: `CAMPANIAS_FECHA_RETIRO_RM` (`T&T`, `TYT`, `T Y T`, por nombre de
  campaña) y `aplicaFechaRetiroRm(campania)`, con test.
- Jefes (`retiroEquipoRepository`): `ES_RETIRO_VIGENTE_CLARO` exige además la campaña T&T, así que el listado de
  Equipo → Retiros, el contador, el aviso a la campana cuando RRHH registra un retiro y el permiso para registrar
  la fecha son solo de T&T. `GET /retiros-equipo/pendientes` devuelve también `aplica` (tiene retiros de T&T en su
  árbol) y `permisosEquipo` suma `ver_retiros`: sin retiros de T&T no aparece la pestaña Retiros ni el enlace de la
  campana (`SelectorVistaEquipo`, `AsistenciaLayout`).
- Admin (`RedMaestra.retiros`): sigue viendo todos los retiros de Claro y puede poner la fecha a cualquiera, pero solo
  los de T&T quedan `pendiente` (`aplica_fecha_rm`); los demás dicen "No aplica (solo T&T)". La alerta de la Red
  Maestra cuenta solo agentes de T&T. En local: de 79 pendientes a 39, todos de T&T.
- Por el árbol de tres líneas (§57), además de Kevin ven los retiros de T&T quienes están encima o tenían a esa gente
  a cargo (en local, el jefe de operaciones de T&T y el Director de Formación por formadores de T&T). Sin migración.

### 122.1 Solo Kevin Buitrago registra la fecha (migración 118, 2026-12-10)

El usuario pidió que la fecha de retiro en la RM la registre **solo Kevin Buitrago**, nadie más (con §122 también la
veían, por el árbol de mando, el jefe de operaciones de T&T y el Director de Formación).

- Migración 118: parámetro `asistencia_parametro.retiro_rm_cedulas` (texto, cédulas separadas por comas), creado
  vacío = nadie. La cédula de Kevin va en `Descargas/118b_retiro_rm_cedula_kevin.sql` (con cédula, no se versiona);
  después `pm2 restart gestor-backend` (los parámetros quedan en memoria). **Va ANTES del código**, idempotente.
- `retiroEquipoService`: quien está en el parámetro (`registraFechaRetiroRm`, dominio, con test) ve **todos** los
  retiros de T&T de Claro, sin árbol de mando (`retiroEquipoRepository.listar/contarPendientes/retiroDe`), y es el
  único que registra la fecha; a los demás `listar` devuelve vacío, `pendientes` da `aplica: false` (sin pestaña ni
  enlace en la campana) y el PUT responde 403. El aviso de la campana de un retiro de T&T va solo a las fichas de esas
  cédulas (`fichasPorCedulas`), ya no a los jefes del contrato. `permisosEquipo.ver_retiros` = `aplica`.
- Sin la 118 o con el parámetro vacío nadie ve Retiros en el portal; el admin sigue registrando desde la Red Maestra.
- En local: Kevin ve 41 retiros de T&T pendientes; el jefe de operaciones y el Director de Formación, ninguno.

### 122.2 La pestaña Retiros del admin, solo T&T (2026-12-10)

En producción la pestaña Retiros de la Red Maestra seguía listando MOVIL, HOGAR, BACK y FORMACION (con "No aplica
(solo T&T)" o con la fecha que había puesto el jefe de operaciones). Pedido del usuario: solo T&T. `RedMaestra.retiros`
filtra por campaña T&T (`CAMPANIAS_FECHA_RETIRO_RM`), así que la pestaña Retiros, su contador, la alerta y "Fechas
de jefes" del admin muestran solo T&T. Las fechas ya registradas de otras campañas siguen guardadas en `red_maestra`.
En local: 41 retiros, todos T&T, 39 agentes pendientes. Sin migración.

### 122.3 Corrección: Retiros del admin con todas las campañas, por fecha de registro (2026-12-10)

El usuario corrigió §122.2: en la pestaña Retiros del admin **sí** van todas las campañas de Claro (solo las de T&T
quedan pendientes, §122), ordenadas por **cuándo RRHH registró el retiro** (`retiro.created_at`, el más reciente
primero; antes: pendientes primero y por fecha de retiro). `RedMaestra.retiros` quita el filtro de campaña, trae
`retiro_registrado_en` y ordena por él; `RetirosRedMaestra.jsx` muestra "Registrado dd/mm/aaaa" bajo la fecha de
retiro. "Fechas de jefes" vuelve a ver todas las campañas. Sin migración.

## 123. El Director de Tecnología ve quién no tiene horario en todas las campañas (2026-12-11)

Pedido: que el Director de Tecnología, que ya consulta los horarios de todas las campañas (§74), tenga las mismas
alertas y filtros que Workforce (`claude/modulo recursoshumanos.md` §70) para ver a quién le falta horario.

- **API:** `GET /api/asistencia/horarios/sin-horario?desde&hasta[&campania_id][&centro_costo_id]` (`canDirigirEquipo`,
  máximo 31 días). `horarioService.sinHorarioTodasCampanias` exige `veTodasLasCampaniasDe` (cargo en
  `CARGOS_VISTA_TODAS_CAMPANIAS`) y reusa `sinHorarioWorkforce`: misma respuesta que la de Workforce. Cualquier otro
  jefe recibe 403. Solo lectura.
- **Pantalla** (`GestionHorarios.jsx`, `/operaciones/horarios`):
  - Botón **"Sin horario"** junto al filtro de campañas, solo para quien ve todas las campañas. Abre el modal
    "¿Quién no tiene horario?", que ahora es un componente compartido con Workforce (`ModalSinHorario.jsx`): rango,
    campaña, centro de costo, totales, tabla por campaña o centro y lista de personas. "Ver" cambia el filtro a esa
    campaña, en la semana del "desde", con su centro y la cédula de la persona en la búsqueda.
  - Casilla **"Solo personas sin horario"** en la barra de filtros (para todos los jefes, es solo un filtro de la
    grilla). La búsqueda encuentra también por cédula.
- Verificado en local con su ficha (49), semana 7-13 dic: 389 vigentes, 388 con días sin horario en 17 campañas; otro
  jefe → 403; más de 31 días → 400. 599 tests. Sin migración.

## 124. Reporte de horas extra de financiera y Workforce: filtro por estado y Excel según el filtro (2026-12-11)

Pedido: en la vista de Workforce (y de financiera) no se distinguía en qué estado iba cada hora extra: pendiente de
aprobación y, ya aprobada, programada, cumplida o no cumplida. Se mostraba todo junto y el Excel no se podía filtrar.

- **API:** `GET /api/asistencia/financiera/reporte-horas-extra` y `/excel` aceptan `estado` = `pendiente` |
  `por_cumplir` | `cumplida` | `no_cumplida` | `rechazada` | `cancelada` (otro valor → 400).
  - La respuesta trae siempre `por_estado`: cuántas horas extra del mes hay en cada estado y sus horas
    (`cumplimientoHoraExtra.resumenPorCategoria`, con test). Las horas cuentan así (`minutosDeCategoria`, la misma
    regla de la hoja "Resumen" del Excel): cumplidas lo cumplido; pendientes y rechazadas lo solicitado; programadas y
    no cumplidas lo aprobado.
  - Con `estado`, en vez del reporte por empleado trae `horas_extra`: una fila por hora extra de ese estado (las filas
    de la auditoría de §113.1, sin salario), con fecha, franja, solicitadas/aprobadas/cumplidas, detalle del
    cumplimiento, último registro, motivo y comentario del director.
  - El Excel con `estado` trae una hoja con esas horas extra (las columnas de la hoja "Cumplimiento") y "Resumen" con
    el conteo por estado; se llama `horas_extra_<periodo>_<estado>.xlsx`. Sin `estado`, el Excel de siempre.
  - El Home de financiera y el Excel completo no piden `por_estado` (`conPorEstado: false`), para no hacer la consulta
    de más.
- **Pantalla** (`financiera/ReportesHorasExtra.jsx`, la misma para financiera y Workforce): fila de mosaicos que
  filtran, con cantidad y horas: "Reporte del mes" (el reporte por empleado de siempre), **Pendientes de aprobación**,
  **Programadas**, **Cumplidas**, **No cumplidas** y **Rechazadas**. El filtro vive en la URL (`?estado=`). Con un
  estado se ve la lista de esas horas extra con búsqueda por nombre o cédula, y "Descargar Excel (<estado>)" baja solo
  esas. Workforce sigue sin dinero: la lista por estado no trae pesos ni salario.
- Los domingos de la malla (§107) no son horas extra solicitadas: salen solo en "Reporte del mes".
- Verificado contra la BD local, dic-2026: 3 pendientes (6 h), 3 programadas (6 h), 5 cumplidas (5,63 h), 3 no
  cumplidas (5,5 h), 1 rechazada (1,5 h); Excel de cumplidas generado; estado inválido rechazado. 601 tests, `vite
  build` sin errores. Sin migración. Backend y frontend juntos (el frontend nuevo con el backend viejo no muestra los
  mosaicos de estado, porque no llega `por_estado`).

## 125. Domingos de la malla con su detalle: llegada, último registro y si cumplió (2026-12-11)

Pedido: en el reporte de horas extra, una persona con "Solo domingos de la malla" (p. ej. 6 h al 90 %) no decía qué
domingo fue, a qué hora llegó ni hasta cuándo estuvo, ni si cumplió. Antes el reporte solo traía los domingos con
jornada finalizada y los sumaba sin detalle.

- **Repositorio:** `reporteHorasExtraRepository.domingosConTurno` (reemplaza a `domingosTrabajados`) trae todos los
  domingos del mes con turno (no descanso), hayan venido o no, con el turno programado y la jornada del día: estado,
  entrada real, último registro (último evento o última marcación válida del molinete, como en §113) y minutos
  trabajados.
- **Dominio:** `cumplimientoHoraExtra.evaluarDomingo` (con tests): **programada** (el turno no ha terminado o la jornada
  sigue abierta dentro de las 12 h de espera; no sale en el reporte), **sin cerrar** (`abierta`: la jornada nunca se
  cerró; no se paga hasta cerrarla), **no cumplió** (sin jornada, ausente o 0 minutos), **cumplió** (trabajó lo
  programado o más) y **parcial** (trabajó menos). `semanaMalla.domingosDetallados` (con test) da por domingo lo
  programado, lo pagado (lo trabajado hasta lo programado), lo que va al 90 % y al 115 % y las horas de la semana;
  `domingosDelReporte` ahora suma desde ahí (mismo resultado que antes).
- **Lo que se paga no cambia:** solo cumplió y parcial, lo trabajado hasta lo programado, clasificado con la semana.
  Noviembre en local: 48 h al 90 % y 4 h al 115 %, igual que en §107.
- **Quién ve qué:** el jefe solo los domingos que se pagan; financiera y Workforce también los no cumplidos y los sin
  cerrar, en 0 h (como las horas extra, §113.1). Cada fila lleva `cumplimiento.domingos`.
- **Pantalla:** la columna Cumplimiento (`CumplimientoHorasExtra.jsx`) muestra "N domingos de la malla · X pagados" y
  por domingo: etiqueta (Cumplió / Parcial / No cumplió / Sin cerrar), "Dom dd/mm" con el turno, llegada, último
  registro, "trabajó X de Y" y cuánto va al 90 % y al 115 %. Reemplaza el texto "Solo domingos de la malla".
- **Excel de financiera/Workforce:** hoja nueva **"Domingos"**, un domingo por fila: turno, llegada, último registro,
  programadas, trabajadas, estado, pagadas, 90 %, 115 % y horas de la semana.
- **Ojo:** un domingo con novedad de RRHH (incapacidad, vacaciones…) sin jornada sale como "No cumplió"; y como en §113,
  si el agente no hizo logout el cierre nocturno pone la salida programada, así que el último registro puede ser la
  hora de cierre y no la real.
- 604 tests. Sin migración. Backend y frontend juntos (el frontend viejo no muestra el detalle de los domingos).

## 126. Filtros de domingos cumplidos y no cumplidos en el reporte de horas extra (2026-12-11)

Seguimiento de §125: como el reporte de financiera y Workforce ahora trae también los domingos de la malla no
cumplidos, se agregan dos cuadros a los de §124: **Domingos cumplidos** (cumplió o parcial; horas = lo pagado) y
**Domingos no cumplidos** (no vino o la jornada quedó sin cerrar; horas = lo programado).

- `GET /api/asistencia/financiera/reporte-horas-extra?estado=domingo_cumplido|domingo_no_cumplido` trae `domingos`: uno
  por fila con la persona, turno, llegada, último registro, programadas, trabajadas, pagadas, 90 %, 115 % y estado.
  `por_estado` suma `domingo_cumplido` y `domingo_no_cumplido` (`cumplimientoHoraExtra.resumenDomingos`, con test).
- El Excel con esos filtros trae solo esos domingos (hoja "Domingos cumplidos"/"Domingos no cumplidos" + Resumen),
  `horas_extra_<periodo>_<filtro>.xlsx`.
- `reporteHorasExtraService.domingosDelMes` calcula los domingos una vez y los usa el reporte por empleado y los
  cuadros. Lo que se paga no cambia (noviembre en local: 5 domingos cumplidos = 52 h = 48 h al 90 % + 4 h al 115 %).
- El reporte del jefe no cambia. 605 tests. Sin migración.

## 127. Hora extra o domingo "no cumplido" con novedad de RRHH ese día (2026-12-11)

Caso: una persona con hora extra aprobada de 1 p. m. a 3 p. m. el 5-dic salía "No cumplió" y ese día tenía
incapacidad; en el reporte no se veía por qué.

- **Decisión del usuario:** sigue siendo **"No cumplió"** (cuenta en No cumplidas / Domingos no cumplidos y no se
  paga), pero lleva **"con novedad: <tipo>"** para que se sepa el motivo. No hay estado ni cuadro aparte (se probó un
  "Con novedad RRHH" separado y se descartó).
- **Dominio (con test):** `cumplimientoHoraExtra.novedadDelDia` busca la novedad de RRHH que cubre la fecha
  (`fecha_inicial` ≤ día ≤ `fecha_final`; sin fecha final = un día; cualquier tipo) y `conNovedad` le agrega
  `novedad` al resultado solo si es `no_cumplio`. Si trabajó pese a la novedad, vale lo trabajado sin marca.
- Aplica a las horas extra (auditoría y reporte por empleado) y a los domingos de la malla (§125). Las novedades salen
  de `novedadEquipoRepository.vigentesDe` (solo tipo y fechas, sin diagnóstico), una consulta por reporte.
- **Pantalla:** "No cumplió · con novedad: Incapacidad" en la columna Cumplimiento, en la tabla de No cumplidas y en
  la de Domingos no cumplidos. **Excel:** el estado dice "No cumplida (con novedad: Incapacidad)".
- Es en vivo: si RRHH registra la novedad después, el reporte la muestra en la siguiente consulta; si no la registra,
  sale "No cumplió" sin motivo.
- En local: Yurani Orjuela, domingo 22-nov, "No cumplió · con novedad: Licencia de Maternidad".
- 606 tests. Sin migración.

## 128. El jefe de área ve la asistencia de todo su centro de costo, aunque otro le asigne el horario (2026-12-11)

Caso: Kevin Alejandro Vargas Moreno es GTR de la campaña WORKFORCE, pero su centro de costo es 2411112 - CBAH WHATSAPP,
de Hogar. Su horario lo asigna otra persona, y Mayra Barbosa (jefe de operaciones de Hogar) no lo veía. Pedido: que el
jefe de área del centro vea su asistencia y su histórico, sin asignarle horario.

- **Regla:** el jefe de área de un centro de costo es quien figura como `jefe_area_id` de más contratos activos de ese
  centro (en empate, todos los empatados). Ve en **consulta** a todo el personal activo del centro: Equipo hoy,
  histórico, trazabilidad, novedades del equipo y avisos en vivo. No gana escritura: horarios, horas extra y
  correcciones siguen siendo de quien gestiona a la persona (`GESTOR`, `esSubordinado`), y en la pantalla esa gente sale
  con `directo: false`.
- **Implementación:** `equipoRepository` suma una cuarta línea al árbol de consulta (`JEFE_CENTRO_CTE` + `UNION` en
  `LINEAS_CTE`), que usan `idsDelArbol` (y con él `esDelArbol`, `listaEmpleadosDelArbol`, `assertEmpleadoEnArbol`) y
  `ancestrosDe`. Sube por el árbol: el director del jefe de área también ve a esa gente. Un backoffice del centro solo
  lo ve un jefe de backoffice (§87).
- **En local**, nadie pierde a nadie. Ganan: Mayra +5 (CBAH WHATSAPP, CBAH OUTBOUND, CBAM WEB CALL BACK), Kevin
  Buitrago +16, Nelson Acero +14, German Arias +10, Nuncira +4, Carlos Julián Salomón +2, Marta Rondón +4 (datos de
  prueba). En producción, Kevin Vargas (CBAH WHATSAPP) le aparecerá a Mayra si ella es la jefe de área con más gente en
  ese centro, como en local.
- **Ojo:** el jefe de un centro sale de los datos de RRHH (`jefe_area_id`). Si en un centro RRHH tiene a otro jefe de
  área con más personas, ese es quien lo ve.
- 606 tests. Sin migración.

## 129. Las horas del festivo trabajado no cuentan para las 42 h de la malla (2026-12-11)

Caso: la malla `plantilla_malla_2026-12-12_a_2026-12-31` no cargaba. Bryan Galeano, semana del 21 al 27-dic: lunes a
jueves 7,5 h, **festivo del 25 trabajado 8 h**, sábado descanso y domingo 8 h = 46 h. La regla de §107 solo deja pasar
de 42 h trabajando el domingo y sin ningún descanso, y el festivo contaba como horas normales.

- **Regla nueva (decidida con el usuario):** lo trabajado en un festivo de lunes a sábado no cuenta para las 42 h,
  porque se paga aparte con recargo festivo, como el domingo. Las 42 h se miden con las horas ordinarias (la semana sin
  lo trabajado en festivos). Un festivo en domingo sigue la regla del domingo. Se mantiene §90.3: en semana con festivo
  no se exige llegar a 42 h, solo no pasarse.
- `semanaMalla.validarSemanas` (`minutosEnFestivo`): el mensaje de desajuste dice "Suma X sin contar las Y del
  festivo". El 90 %/115 % del domingo también se mide con las horas ordinarias, en la malla y en el reporte de horas
  extra (`domingosDetallados` recibe `festivos`, y `reporteHorasExtraService.domingosDelMes` los consulta con
  `festivoRepository.sonFestivos`).
- Con el Excel real (previsualización de Workforce en local): carga. La semana de Bryan queda en 38 h ordinarias y su
  domingo 27 todo al 90 %. Queda 1 fila sin diligenciar (fila 110, Hanny Poloche, domingo 20-dic, vacía) y 7 semanas
  sin validar por los bordes del rango.
- El reporte de horas extra muestra y paga el festivo trabajado desde §130 (antes solo los domingos,
  §107/§125).
- 607 tests. Sin migración.

## 130. El reporte de horas extra muestra y paga el festivo trabajado (2026-12-11)

Decidido con el usuario tras §129: el festivo trabajado de lunes a sábado se ve y se paga en el reporte de horas extra,
como el domingo de la malla (§107, §125).

- `reporteHorasExtraRepository.domingosConTurno` trae además los festivos con turno (`festivo_colombia`), con
  `es_domingo`. Cada registro de `cumplimiento.domingos` lleva `tipo: 'domingo' | 'festivo'`.
- **Pago:** `semanaMalla.festivoTrabajado` (con test): lo trabajado hasta lo programado, **todo al 90 %** (clase
  `dominicales_festivas`); nunca al 115 %, porque no cuenta para las 42 h (§129). Mismo cumplimiento que el domingo:
  cumplió, parcial, no cumplió, sin cerrar, con la novedad de RRHH si la hay (§127). Un festivo en domingo es domingo.
- **Pantalla:** "Festivo 25/12" en vez de "Dom"; los cuadros pasan a "Domingos y festivos cumplidos / no cumplidos";
  la tabla dice "Día". **Excel:** hoja "Domingos y festivos" con columna "Día" y "Dominical o festivo 90% (h)".
- En local: Deinise Quintero, festivo 8-dic, llegó 07:57, último registro 20:02, 7 h pagadas al 90 %.
- 608 tests. Sin migración.

### 130.1 Despliegue de §125-§130 y carga de la malla de diciembre (2026-12-14)

- **Desplegado en producción** el 2026-12-14 por el usuario, backend y frontend juntos. Sin migraciones.
  - Backend en `sebas-branch`: `8067561` (§125), `cbfc771` (§126), `fe6d83a` (§127), `59fae52` (§128) y `cb3d5cd` (§129-§130).
  - Frontend: `863a65b`, `98cf634`, `7b95acf` y `c6428cc`.
- **Malla `plantilla_malla_2026-12-12_a_2026-12-31` cargada en producción** con el backend nuevo: la semana de Bryan
  Galeano (21-27 dic, festivo del 25 trabajado) ya no es desajuste. Los avisos esperados eran la fila 110 vacía y las
  semanas de borde sin validar.
- **Qué se verá en el reporte de horas extra de diciembre:**
  - Quienes tienen turno el 8-dic o el 25-dic aparecen con "Festivo dd/mm". Se pagan al 90 % solo cuando cumplen o
    cumplen en parte, sobre lo trabajado hasta lo programado (valor hora = salario / 240 × 0,90).
  - Mientras el turno no termina salen como programados; si la jornada queda abierta, como "Sin cerrar"; si no
    vienen, como "No cumplió", con la novedad de RRHH si la hay.
- **Para revisar después del 25-dic:**
  - Que los festivos cumplidos salgan en "Domingos y festivos cumplidos" con su valor.
  - Que el cierre nocturno (§119.1) haya cerrado esas jornadas: sin cierre quedan "Sin cerrar" y no se pagan.

## 131. El cierre nocturno también cierra la jornada abierta de quien ya no está activo (2026-12-14)

Síntoma: el 2026-12-14 quedaban 2 jornadas abiertas de días pasados con el crontab ya instalado (§119.1): Diego Rojas
(11-dic) y David Barrera (12-dic), las dos `en_pausa` y de personas **retiradas**. `cerrarJornadasDelDia.js` solo
recorría los contratos `activo`/`periodo_prueba`, así que quien se retiraba después de marcar entrada quedaba "en turno"
para siempre. Se cerraron a mano con §119.

Cambio: el script recorre los activos **y además** a quien tenga la jornada de ese día en `en_curso`/`en_pausa` sin
estar activo (`jornadaRepository.findAbiertasDelDia`). A esos solo se les cierra la jornada con las reglas de siempre:
`normalizarJornada` crea una ausencia únicamente cuando no hay jornada, así que a un retirado nunca se le crea una.
El log dice cuántos activos y cuántos no activos con la jornada abierta recorrió. Vale también con `--fecha=`.
Sin migración; 608 tests.

**Producción:** pull del backend. No hace falta `pm2 restart`, porque el cron corre el script como proceso aparte.

## 132. Excel de "¿Quién no tiene horario?" (2026-12-14)

Pedido del usuario: quien ve los horarios de todas las campañas necesita descargar a las personas sin horario para
reportarlas. Eso incluye a Workforce (recursoshumanos §70) y al Director de Tecnología por cargo (§123).

- **Backend:** `sinHorarioWorkforce` ahora trae, por persona, `fechas_sin_horario`, es decir, los días del rango sin
  turno, descanso ni libre.
  - Las fechas salen de `horarioAsignadoRepository.fechasPorEmpleados` (días distintos con horario).
  - El cálculo lo hace `domain/asistencia/horarioWorkforce.conFechasSinHorario`, con test.
  - Los conteos no cambian.
  - Sirve a las dos rutas: `/workforce/horarios/sin-horario` y `/horarios/sin-horario`.
- **Frontend:** botón **"Descargar Excel"** en `ModalSinHorario.jsx`, compartido por las dos pantallas. Lo genera el
  navegador con `xlsx`, cargado solo al descargar, a partir de lo que ya está en pantalla y con los mismos filtros:
  campaña, centro de costo, búsqueda y "Solo sin ningún horario". Hojas:
  - **Personas sin horario:** cédula, nombre, cargo, campaña, centro, días del rango, con horario, sin horario y las
    fechas.
  - **Días sin horario:** una fila por persona y día, con el día de la semana.
  - **Por campaña y centro.**
  - **Filtros.**
- Nombre del archivo: `sin_horario[_campaña][_centro]_<desde>_a_<hasta>.xlsx`.
- Probado en local con Workforce, semana del 14 al 20 de diciembre: 388 personas, 2.716 días y 52 filas por campaña y
  centro.
- Sin migración. 617 tests.

### 132.1 Quién debe cargarle el horario (2026-12-14)

Pedido del usuario: el Excel de "¿Quién no tiene horario?" dice quién debe cargarle el horario a cada persona.

- **Quién carga el horario:** el gestor de su asistencia. Es la misma regla de Equipo y Horarios (`gestorDe`):
  - los formadores, el Director de Formación;
  - si no, el gestor puesto a mano (`gestor_asistencia_id`);
  - los backoffice, la Jefe de Backoffice;
  - si no, el jefe de área.
- **Backend:**
  - `listaEmpleadosVigentes` trae `gestor_id/nombre/cedula/cargo` y `gestor_vigente`.
  - `coberturaHorarios` los pasa a cada persona.
  - `quienCargaHorario` arma el texto, con test. Si no hay gestor dice "Sin jefe asignado"; si el gestor ya no está
    vigente dice "— retirado, revisar jefe".
- **Excel:**
  - columnas **"Debe cargar el horario"** y **"Cédula de quien carga"** en Personas sin horario;
  - "Debe cargar el horario" también en Días sin horario;
  - hoja nueva **"Por responsable"**, con cuántas personas, cuántas sin ningún horario y cuántos días le faltan a cada
    uno, para saber a quién reportarle.
- En local, semana del 14 al 20 de diciembre: 16 responsables. Mayra Barbosa tiene 151 personas, Kevin Buitrago 126 y
  Hellen Martínez (backoffice) 23; 4 personas no tienen jefe asignado.
- 618 tests. Sin migración.

## 133. Personal del equipo: retirados a cargo y Excel con Activos y Retiros (2026-12-14)

Pedido del usuario: en la pestaña Personal de Equipo (§115), que es solo para jefes de área y directores, se puede
filtrar por retirados para ver a los empleados retirados que tenían a cargo. El Excel trae una hoja de activos y otra
de retiros.

- **Retirados a cargo** (`personalEquipoRepository.retiradosDe`): fichas cuyo contrato más reciente tiene retiro y
  que, en ese contrato, dependían de quien consulta o de alguien de su equipo vigente.
  - Cuentan como jefes: jefe inmediato, jefe de área y gestor de asistencia (`DEL_ARBOL_SQL`, que aplica la regla de
    backoffice), y además el director de área.
  - Se listan del retiro más reciente al más antiguo.
  - Trae los mismos campos laborales que los activos, más la fecha, el tipo y el día de registro del retiro.
  - **No trae el motivo ni la justificación**, que son texto libre y pueden tener detalles personales.
- **API:** `GET /api/asistencia/personal-equipo` ahora devuelve también `retirados`.
- **Excel** (`/personal-equipo/excel`): hojas **Activos**, **Retiros** y Resumen, que cuenta activos y retirados.
  La hoja que antes se llamaba "Personal" ahora se llama "Activos".
- **Pantalla** (`PersonalEquipo.jsx`):
  - mosaicos "Activos" y "Retirados a cargo" que cambian la lista;
  - selector Activos/Retirados, y campaña, centro, gestión y búsqueda funcionan sobre la lista elegida;
  - con retirados, la primera columna es la fecha y el tipo de retiro, el estado sale en rojo y la ficha (el ojo)
    suma la sección Retiro.
- En local: Kevin Buitrago tiene 143 activos y 41 retirados, Mayra Barbosa 161 y 43, y el jefe de prueba 9 y 0.
- Sin migración. 619 tests.

## 134. Pymes marca solo por biométrico: su asistencia sale del molinete (2026-12-14)

Pymes (centros de costo `CBAP …`) no usa AsisLock: marca solo en el molinete. Sus agentes están en ZKBio en el área
AGENTES CLARO, que se lee "por persona" (§112). Como su ficha dice agente, `usaAsislock` los mandaba a AsisLock y el
molinete los descartaba (`ignorado / no_staff`). Resultado: casi todos salían Ausente desde el 30-nov. Solo el
coordinador (área STAFF en ZKBio) y Yerson Vidales (que sí tuvo AsisLock hasta el 9-dic) tenían datos.

- `domain/asistencia/fuenteMarcaje.js`: `esCentroBiometrico` con el prefijo `CBAP`. Ese centro de costo no usa
  AsisLock (paso 2b), así que el molinete lo acepta como al staff, Mi jornada no le muestra pausas y el monitor
  tampoco. Si un día AsisLock sí manda algo, se muestra (regla 1). Test en `fuenteMarcaje.test.js`.
- Recuperación de los días pasados: `scripts/recuperarMarcacionesMolinete.js --retroactivo`. Cada marcación se
  evalúa a su propia hora (sin el límite de 72 h). La copia guardada como agente (`ignorado/no_staff`) se borra y
  se vuelve a procesar. Las ausencias del cierre toman la entrada, y al final cada día pasado se cierra como en el
  cierre nocturno (salida en la última marcación). Es idempotente: la segunda pasada da `duplicado`.
- El archivo sale de ZKBio (la consulta del encabezado del script con las cédulas de Pymes desde el 30-nov). El
  Gestor solo tiene copia de AGENTES CLARO desde el 4-dic (§112).
- En local: 301 marcaciones (74 entradas, 227 cruces), días cerrados en `finalizada`.
- Los lectores de Pymes parecen invertidos: llegan por `…250-2-Salida` y se van por `…249-1-Entrada`. Con la regla
  actual no afecta, porque la entrada es la primera marcación y la salida es la última del día en el cierre. Pero
  una salida dentro de la ventana del horario por el lector "Entrada" no se registra en vivo, solo en el cierre.

### 134.1 Evento 101 de ZKBio: huella de coacción (2026-12-14)

Yefersson Cala (staff, área STAFF) salía Ausente desde el 24-nov. Desde ese día todas sus marcaciones llegaban con
`event_no = 101`, nivel de alarma, y el Gestor y el intermediario solo leen `event_no = 0`. Su huella había quedado
como "huella de coacción" al volver a enrolarla. Era el único caso con 101 desde noviembre.

- Se corrige en ZKBio: borrar la huella, enrolarla de nuevo sin coacción y sincronizar los lectores. No se cambió
  el código.
- Sus días (24-nov → 11-dic) se recuperaron con `recuperarMarcacionesMolinete.js --retroactivo`, exportando
  `event_no IN (0, 101)`: 86 marcaciones, 12 días cerrados.
- Para detectar otro caso: `SELECT last_name, COUNT(*) FROM acc_transaction WHERE event_no = 101 GROUP BY 1`.

## 135. Coordinadores del jefe y cambio de coordinador (migración 121, 2026-12-15)

Pedido del usuario: los jefes con coordinadores a cargo (Kevin Buitrago, Mayra Barbosa) ven a sus coordinadores y la
gente de cada uno, y pasan a una persona o a varias de un coordinador a otro, hoy o desde una fecha ("la próxima semana
estará con el coordinador Y"). Al aplicarse, cambia el jefe inmediato de la ficha de RRHH.

**Decisiones** (las cuatro recomendadas, aceptadas por el usuario):
1. Cambios **hoy o programados** a futuro (hasta `cambio_coordinador_max_dias` = 60 días).
2. Solo cambia `contrato.jefe_inmediato_id`. **No** cambian centro de costo ni campaña (eso es un traspaso de RRHH), y el
   destino tiene que ser un coordinador de la **misma campaña** que la persona.
3. Se aplica **directo**, sin aprobación de RRHH, y queda **historial** que RRHH ve en la ficha.
4. Solo **quien gestiona** (`canDirigirEquipo` + `GESTOR` = el jefe): mueve a la gente que gestiona y solo a
   coordinadores que también gestiona. Un director no mueve gente de los equipos de sus jefes.
   Además, **solo las cédulas de `cambio_coordinador_cedulas`** (hoy Kevin y Mayra); los demás jefes no ven la pestaña.

**Migración 121** (`121_cambio_coordinador.sql`, va ANTES del código, idempotente):
- tabla `cambio_coordinador`: una fila por persona movida, agrupadas por `lote`; jefe anterior y nuevo, `fecha_efectiva`,
  `estado` (`programado`/`aplicado`/`cancelado`/`descartado`), `nota_estado`, el jefe que lo hizo (por ficha) y su autor
  (`creado_por_user_id`/`creado_por_cuenta_id`, `autorDe`);
- parámetros `cambio_coordinador_cedulas` (vacío = nadie) y `cambio_coordinador_max_dias` (60).
- Las cédulas van en `Descargas/121b_cambio_coordinador_cedulas.sql` (no se versiona); después `pm2 restart gestor-backend`.

**Reglas** (`domain/asistencia/cambioCoordinador.js`, con tests):
- Coordinador = cargo con COORDINADOR que no sea de backoffice (`esCargoCoordinador`), vigente y gestionado por el jefe.
- La vista agrupa: cada coordinador con su gente (también los que aún no tienen a nadie, como Omar Casallas en HOGAR);
  **Sin coordinador** (sin jefe inmediato, con el propio jefe o con un coordinador retirado — p. ej. los de Gerson
  Camargo en MOVIL); y **otros jefes inmediatos** que no son coordinadores (formadores, el director). Los coordinadores
  no se mueven: son los destinos.
- Por persona se rechaza: fuera del equipo, es coordinador, ya está con ese coordinador, otra campaña, o ya tiene un
  cambio programado (hay que cancelarlo primero). Errores de toda la operación: destino, fecha pasada o más allá del
  máximo, lista vacía.
- **Todo o nada:** el cambio se vuelve a evaluar dentro de la transacción con los contratos bloqueados (`FOR UPDATE`);
  si alguien ya no se puede mover, no se aplica a nadie.
- Programados: `scripts/aplicarCambiosCoordinador.js` (cron **`5 5 * * *` UTC = 00:05 Bogotá**) los aplica cuando llega
  la fecha. Antes revisa (`revisarAlAplicar`): si la persona ya no está vigente, ya no la gestiona ese jefe, el
  coordinador nuevo se retiró o RRHH le cambió el jefe inmediato después de programarlo, queda **descartado** con la
  nota y se le avisa al jefe. Idempotente.
- Avisos en la campana (`notificacion_asistencia.tipo = 'cambio_coordinador'`) al registrar el cambio (hoy o
  programado): uno al coordinador nuevo ("te asignó N personas desde…") y uno a cada coordinador anterior vigente
  ("pasó a X desde…"). Un aviso por coordinador, no por persona.

**API** (`routes/asistencia.js`, todas con `canDirigirEquipo`; el servicio exige además la cédula del parámetro, 403):
- `GET /coordinadores-equipo` → `{ coordinadores, sin_coordinador, otros, programados, hoy, fecha_maxima }`;
- `POST /coordinadores-equipo/previsualizar` y `POST /coordinadores-equipo/cambiar` con
  `{ empleados: [ids], destino_id, fecha }` (`aceptados`/`rechazados` con motivo; `inmediato` si la fecha es hoy);
- `POST /coordinadores-equipo/programados/cancelar` con `{ ids }` (solo los programados que hizo ese jefe);
- `GET /equipo/permisos` suma `ver_coordinadores`;
- RRHH: `GET /api/users-company/:id/cambios-coordinador` (`verificarRecursosHumanos`), historial de jefe inmediato.

**Frontend:** pestaña **Coordinadores** de Equipo (`/operaciones/equipo/coordinadores`, `CoordinadoresEquipo.jsx`,
permiso `ver_coordinadores`):
- grupos desplegables por coordinador, Sin coordinador y otros jefes inmediatos; búsqueda y campaña;
- **uno a la vez:** botón "Cambiar" en la fila; **varios:** casillas por persona o "todas las del grupo" (aunque sean de
  grupos distintos) y "Mover a otro coordinador";
- el modal pide coordinador y fecha (hoy por defecto), "Revisar" muestra quiénes pasan y quiénes no con el motivo, y
  confirmar manda solo los que pasan;
- mosaico "Programados" con los cambios por lote y "Cancelar" / "Cancelar todos";
- quien tiene un cambio programado sale con la pastilla "Pasa a X el …" y no se puede elegir.
- La ficha de RRHH (`EmpleadoDrawer.jsx`) muestra la sección "Cambios de coordinador".

**Efecto:** al cambiar `jefe_inmediato_id` cambia lo que ve el coordinador en Equipo (§57), por quién pide novedades de
asistencia (§86) y la columna jefe inmediato en todos lados. No cambian quién carga horarios ni quién aprueba. Los
reportes de días pasados muestran el coordinador de hoy; la tabla `cambio_coordinador` permitiría consultarlo "a la
fecha" si se necesita.

**Probado** en local con Kevin y Mayra: Kevin ve 7 coordinadores de T&T, 6 sin coordinador y 2 formadores con gente;
Mayra 8 coordinadores (HOGAR, MOVIL, PYMES; Omar con 0) y 21 sin coordinador. Cambio hoy, todo o nada, programado,
no programar dos veces, aplicación del script (y segunda corrida sin efecto), cancelación (Mayra no cancela lo de
Kevin), descartado cuando RRHH cambia el jefe, otro jefe 403, autor por cuenta de cédula, historial de RRHH y los
avisos. Por HTTP contra una instancia local en otro puerto. **No probado en el navegador.** 632 tests.

**Producción:**
1. migración 121; 2. `Descargas/121b_cambio_coordinador_cedulas.sql`; 3. pull del backend y `pm2 restart gestor-backend`;
4. crontab de `root`: `5 5 * * * cd /root/gestor-tecnico-backend && node scripts/aplicarCambiosCoordinador.js >> /root/logs/cambios-coordinador.log 2>&1`;
5. frontend: pull + `npm install && npm run build`.

## 136. Workforce: Excel de entradas y salidas del personal biométrico (2026-12-15)

**Pedido:** Workforce descarga, por campaña o de todo el personal, la hora de entrada y de salida de quienes se miden
únicamente por el biométrico (molinete), en un rango de fechas.

- **Quiénes:** la misma regla del molinete, `fuenteMarcaje.usaAsislock` con la ficha (sin mirar el día): centro de
  costo de staff (ADMINISTRATIVO, DIRECCION …, TECNOLOGIA…) o de una campaña biométrica (CBAP = Pymes, §134), o un
  cargo que no es de la operación (jefes, analistas, formadores…). Los agentes, coordinadores y backoffice de las
  campañas con AsisLock quedan fuera. Contrato activo hoy.
- `GET /api/asistencia/workforce/biometrico/excel?desde=&hasta=&campania_id=` (`isWorkforce`), máximo 62 días.
  Dominio puro en `domain/asistencia/entradasBiometrico.js` (rango, quién, filas; tests en
  `tests/asistencia/entradasBiometrico.test.js`), consulta `resumenMensualRepository.entradasSalidasDelRango`,
  servicio `financieraService.excelEntradasBiometrico`.
- **Hoja "Entradas y salidas":** una fila por persona y día con jornada: fecha, día, documento, nombre, campaña,
  centro de costo, cargo, turno, estado, hora de entrada y de salida (hora de Colombia), horas entre las dos, origen
  de la entrada y de la salida (Biométrico, Cierre automático, Ajuste del jefe, Portal) y la última marcación del
  molinete con cuántas hubo. La jornada de hoy aún no tiene salida: la última marcación la suple. "Cierre automático"
  en la salida = no hubo marcación después de la entrada y el cierre puso la hora del horario.
- Hoja "Filtros" con el rango, la campaña, personas y jornadas.
- Frontend: botón "Entradas biométrico" en Workforce → Asistencia (`AsistenciaMensual.jsx`, solo para Workforce),
  ventana `workforce/ModalEntradasBiometrico.jsx` con campaña (o todas) y desde/hasta; `workforceHorarioService.descargarEntradasBiometrico`.
- Local (1-15 dic): 664 jornadas de 76 personas. En local los días pasados siguen "En turno" sin salida porque no
  corre el cierre nocturno; en producción los cierra el cron de las 23:30.
- Sin migración.

## 137. El paso por el molinete del agente, junto a su entrada de AsisLock (migración 122, 2026-12-15)

**Pedido:** al agente la asistencia se la sigue dando el primer login de AsisLock. Pero hay quien llega a la sede, no
se conecta y lo hace a media jornada: el Gestor le cuenta esa hora como entrada y le marca 3 o 4 horas tarde. Para
financiera, Workforce y quien ve la asistencia de todos, mostrar también su registro en el molinete.

**No cambia el cálculo:** la entrada, la llegada tarde y el cierre del agente siguen saliendo de AsisLock. El molinete
es solo informativo.

- Las marcaciones de los agentes (AGENTES CLARO, AGENTE OBAMA… en ZKBio) ya se guardaban desde el 4-dic como
  `ignorado / no_staff`, pero sin ficha. Ahora `molineteService.filtrarPorArea` guarda la ficha (cédula exacta o PPT
  con el 600, `fichasPorCedula`) y la **migración 122** enlaza las que ya estaban (local: 7.281; 3.070 quedan sin ficha
  por cédulas que no están en RRHH). Siguen sin `jornada_id`.
- `cierreService.ultimaMarcacionMolinete` descarta las `no_staff`: el cierre del agente no toma su salida del molinete.
- `molineteMarcacionRepository.primerasDelDia` + `molineteVista.primerasDelDia`: primera marcación válida del día.
- **Dónde se ve:**
  - Asistencia en vivo (financiera) y Equipo hoy con todas las campañas (Director de Tecnología): bajo la hora de
    login, "Molinete hh:mm:ss", en azul si fue antes del login. Solo en quien usa AsisLock. El CSV suma "Primer registro molinete".
  - Histórico mensual de financiera y Workforce: en la grilla, el texto de cada día suma "molinete hh:mm:ss" si no es
    la misma hora de entrada; el Excel (hoja Días) suma la columna "Primer registro molinete".
  - Trazabilidad del día: el panel "Marcaciones del molinete" aparece también para el agente, con sus pasos marcados
    "Informativo · no abre la jornada".
- Los jefes en su Equipo hoy no ven la línea del molinete (sí en la trazabilidad).

**Producción:** `Descargas/122_molinete_agentes_con_ficha.sql` (solo datos, idempotente, antes o después del código),
pull del backend y `pm2 restart gestor-backend`, pull y build del frontend.

## 138. Workforce: Excel de conexiones de los agentes (2026-12-15)

**Pedido:** solo para Workforce, un descargable de los agentes con sus conexiones de AsisLock y del molinete, la
primera y la última.

- **Quiénes:** agentes activos = quienes marcan por AsisLock según su ficha (`usaAsislock`, el complemento de §136):
  agentes, asesores, coordinadores y backoffice de las campañas con AsisLock.
- `GET /api/asistencia/workforce/agentes/conexiones/excel?desde=&hasta=&campania_id=` (`isWorkforce`), máximo 62 días.
  Dominio `domain/asistencia/conexionesAgentes.js` (tests en `tests/asistencia/conexionesAgentes.test.js`); resúmenes por
  día de Bogotá en `asislockRegistroRepository.resumenPorDia` y `molineteMarcacionRepository.resumenPorDia` (el día resta
  las 5 h de Colombia a la hora del evento), jornadas de `entradasSalidasDelRango`; servicio
  `financieraService.excelConexionesAgentes`.
- **Hoja "Conexiones":** una fila por agente y día que tenga jornada, AsisLock o molinete: fecha, día, documento, nombre,
  campaña, centro de costo, cargo, turno, estado ("Sin jornada" si no hay), retraso; primer login de AsisLock y su
  modalidad, último registro de AsisLock y si fue conexión o desconexión, cuántos logins; primera y última marcación
  del molinete y cuántas; y "Molinete → AsisLock (min)", los minutos entre la llegada al molinete y el primer login.
- El molinete del agente sale de las marcaciones informativas de §137 (enlazadas a la ficha con la 122).
- Frontend: botón "Conexiones agentes" en Workforce → Asistencia, junto a "Entradas biométrico"; la misma ventana
  (`ModalEntradasBiometrico.jsx` con `tipo="agentes"`); `workforceHorarioService.descargarConexionesAgentes`.
- Local (1-15 dic): 1.672 filas de 254 agentes; sin AsisLock en la base local, esas columnas salen vacías.
- Sin migración (usa la 122 ya corrida en producción).

## 139. El backoffice se mide solo por el biométrico (2026-12-15)

**Problema:** `fuenteMarcaje.esCargoOperativo` contaba BACKOFFICE como cargo de AsisLock. Los backoffice que en ZKBio
están en el área STAFF se registraban (el área STAFF se procesa siempre), pero los que están en AGENTES CLARO o AGENTE
OBAMA quedaban `ignorado / no_staff` y salían Ausentes. El usuario: el backoffice es solo biométrico, no AsisLock.

- `fuenteMarcaje.esCargoBackoffice` (`/BACK\s*OFFICE/`: BACKOFFICE, BACK OFFICE, BACKOFFICE OBAMACARE, BACKOFFICE PE y
  COORDINADOR BACKOFFICE PE) y `usaAsislock` lo revisa **primero**, antes de la regla 1: aunque se conecte a AsisLock,
  no usa AsisLock. JEFE DE BACKOFFICE ya era staff. Así el molinete acepta sus marcaciones en las áreas por persona
  (§112), Mi jornada y el monitor no le muestran pausas, y los Excel de §136/§138 lo cuentan como biométrico.
- `asislockService`: un login/logout de AsisLock de un backoffice se guarda como `ignorado / solo_biometrico` y no
  toca la jornada (no abre, no cierra, no pausa). Staff y Pymes siguen como estaban (§134: si AsisLock manda, se muestra).
- Días pasados: `scripts/recuperarMarcacionesMolinete.js --backoffice-guardadas [--aplicar]` toma las marcaciones
  guardadas como de agente (`molineteMarcacionRepository.findIgnoradasDeBackoffice`, desde el 4-dic) y las rehace en
  retroactivo (§134): las ausencias toman la entrada y cada día pasado se cierra. Antes del 4-dic hay que exportar de
  ZKBio (pasos en `Descargas/139_backoffice_solo_biometrico_pasos.txt`).
- Local: 274 marcaciones de 5 personas rehechas, 47 días cerrados como finalizada; las 10 ausencias que quedan son del
  1 y 2-dic, sin copia en el Gestor.
- Los días pasados que ya tenían eventos de AsisLock los conservan (jornada_evento es append-only).
- Sin migración. Tests en `fuenteMarcaje.test.js`.

### 139.1 Backoffice: diciembre completo desde ZKBio y la entrada anterior a un día cerrado (2026-12-15)

En producción, tras `--backoffice-guardadas`, el histórico seguía con "Ausente" del 1 al 5-dic y cuadritos en blanco
("—") con turno: el Gestor tiene copia de AGENTES CLARO solo desde el 4-dic a la 1:37 p. m., y los días en blanco son
horarios cargados después del día, sin jornada. Se recupera con la exportación de ZKBio de todo diciembre y
`recuperarMarcacionesMolinete.js --archivo=… --retroactivo` (pasos en `Descargas/139b_backoffice_recuperar_diciembre_zkbio.txt`);
lo ya registrado sale `duplicado`.

- **El 4-dic** quedó con la entrada a media jornada y cerrado. `molinete.decidirMarcacion` ahora acepta una marcación
  anterior a la entrada registrada como `entrada` aunque la jornada esté cerrada (el cálculo toma la más temprana; los
  totales salen iguales con cualquier `ahora`). Test en `molinete.test.js`. Va desplegado ANTES de la recuperación.

## 140. Histórico: resaltar los días de un estado al pulsar su KPI (2026-12-16)

En el histórico de asistencia (jefes, directores y coordinadores en `EquipoMensual`; financiera y Workforce en
`AsistenciaMensual`), los KPI de días son botones: Puntualidad → días puntuales, Días trabajados, Ausencias, Días con
novedad, Días de descanso (y libres), Días tarde y Horas extra (días con extra). Al pulsar uno, la grilla resalta esos
días y atenúa el resto, sobre lo que ya esté filtrado (búsqueda, centro, cargo o una sola persona); las semanas cerradas
se resaltan si tienen días de ese estado y muestran cuántos. La barra dice "Resaltando: … · N días" con "Quitar"; otro
clic en el mismo KPI también lo quita. Hoy en turno cuenta como puntual o tarde según cómo llegó; los días que vienen
no cuentan. Solo frontend (`coincideResaltado` en `utils/historicoVisual.js`), sin cambios en el backend.

## 141. Excel del histórico día a día por empleado, con la forma de la plantilla de Workforce (2026-12-16)

El "Exportar" del histórico de jefes, directores y coordinadores (`GET /equipo/resumen-mensual/excel`, `canVerEquipo`,
mismas personas que ve en el histórico: `personasDelMes`) y el "Descargar Excel" de financiera y Workforce
(`/financiera/resumen-mensual/excel`) traen ahora el día a día por empleado con la forma de la plantilla de Workforce
("Potter", `tab_reporte_asistencia`), solo con los campos que el Gestor tiene. Antes el de jefes era un CSV de totales
armado en el navegador y el de financiera tenía una hoja "Días"; esa hoja se reemplaza (Campañas y Empleados siguen).

- **Hoja Agentes** (marcan por AsisLock, `usaAsislock`): Cédula, Nombre, Cargo, Campaña, Centro de costo, Jefe directo,
  Ciudad, Modelo de trabajo, Marcaje, Fecha, Día, Entrada/Salida turno, Novedad, Biométrico llegada y salida (primera y
  última marcación del día, sin los cruces), AsisLock primer login y último registro, Hora llegada, Hora salida, Fuente,
  Diferencia, Estado tiempo (Cumplió/Retardo), Resultado final (Cumplió, el retardo hh:mm:ss, Injustificada, la
  novedad de RRHH, Libre, Descanso, Sin cerrar, Sin registro, Sin horario), Validador, almuerzo del turno y real y horas
  trabajadas.
- **Hoja Biométrico** (staff, backoffice, Pymes): lo mismo sin las columnas de AsisLock ni el Validador.
- **Validador** (propio del Gestor): "Validar" si el agente pasó por el molinete antes de su hora y se conectó tarde, o
  pasó por el molinete y no se conectó.
- Fuera de la plantilla, porque el Gestor no los tiene: Login, Código, Aware, CMS, SMCC, Intranet, Entrada_Final/Salida_Final
  (el turno ya es el final tras un cambio aprobado: va en Novedad) y ventas.
- Un día por persona desde el 1 del mes hasta hoy, solo si ese día tiene turno, jornada, novedad o marcaciones.
- Código: `domain/asistencia/reporteDiario.js` (puro, tests en `reporteDiario.test.js`), `repositories/asistencia/reporteDiarioRepository.js`,
  `services/asistencia/reporteDiarioService.agregarHojas`. Sin migración.

## 142. Filtro por coordinador en Equipo Hoy e Histórico del coordinador (2026-12-16)

El coordinador ve su equipo más el resto de su centro de costo (§101.1), solo de su centro de costo. Ahora, en Hoy
(`MonitorEquipo`/`EquipoAsistencia`) y en el Histórico (`EquipoMensual`), un desplegable "Coordinador" deja ver solo
el equipo de uno de los coordinadores que comparten su centro: "Mi equipo", los demás coordinadores por nombre y "Sin
coordinador", con cuántas personas tiene cada uno. Filtra mosaicos/KPIs, tabla y calendario, y se combina con los
demás filtros. Solo aparece al coordinador (`centroCoordinador`) y si hay más de un coordinador en la vista.

- Backend: `GET /equipo` y `/equipo/resumen-mensual` traen en cada persona `coordinador_id` y `coordinador` (su jefe
  inmediato, sin ocultar a quien consulta; `coordinadorDe` en `equipoService`). Sin migración.
- Frontend: `utils/coordinadoresEquipo.js` y `FiltroCoordinador.jsx`.
- El "Exportar" del histórico (§141) sigue bajando a todas las personas que ve, sin aplicar el filtro.

### 141.1 También el "Exportar" dentro del detalle de una campaña (2026-12-16)

En financiera y Workforce, el botón del detalle de una campaña ("Exportar empleados", un CSV de totales armado en el
navegador) pasa a "Exportar Excel" y baja el mismo libro de §141 solo de esa campaña
(`/financiera/resumen-mensual/excel?campania_id=`). Una hoja sin filas no se agrega: Tecnología, sin agentes, trae
solo Biométrico. Con esto todos los botones de exportar del histórico, para todos los roles, bajan la plantilla.

## 143. Hora de llegada en los cuadritos del histórico, también en la columna angosta (2026-12-16)

La pastilla del día mostraba la hora de llegada ("Entró 07:58") solo con columnas de 110 px o más: el coordinador con
una semana abierta la veía y financiera/Workforce (grilla dentro del detalle de la campaña) o cualquiera con varias
semanas abiertas no. Ahora, más angosta, va el estado y debajo la hora HH:MM (`estadoVisual().hora`, `lineasDia`),
para todos los que ven el histórico (`GrillaHistorico`). Solo en días trabajados (puntual, tarde, en turno); la pastilla
compacta pasa de 30 a 36 px de alto. Solo frontend.

## 144. Novedades de asistencia para varias personas a la vez y "Aprobar todas" (2026-12-16)

**Pedido:** que un coordinador pueda hacer, por ejemplo, el mismo cambio de turno a 20 personas sin crearlo uno por uno.

- **Formulario (`CambiosTurno.jsx`, `SelectorVarios`):** en Cambio de turno y Libre el empleado se elige con casillas; el
  buscador filtra por nombre, cédula, cargo o centro de costo, y "Seleccionar todos los N" / "Seleccionar los N" marca de
  una vez lo que muestra la búsqueda. Dice a quién le llega cada una, cuáles quedan aprobadas (las que gestiona quien pide,
  §102) y quiénes no tienen jefe que apruebe. La vista previa muestra el turno actual de cada persona y día. El
  intercambio sigue siendo entre dos.
- **API:** `POST /cambios-turno` acepta `empleado_ids` (además de `empleado_id`), hasta 100 (`MAX_EMPLEADOS_NOVEDAD`).
  `cambioTurnoService.solicitar` valida todo antes de escribir (todas solicitables, fechas, plantilla, sin pendientes que
  choquen) y crea **una solicitud por persona** en una sola transacción: todo o nada. Cada una va a su aprobador; las
  propias del jefe de área nacen aprobadas. **Un solo aviso por aprobador** (y a financiera): "… solicita cambio de turno
  para 28 personas del 21/12 al 22/12" (`resumenVarias`), enlazado a la primera.
- **Aprobar todas:** `PUT /cambios-turno/aprobar-varias` (`canDirigirEquipo`, `{ ids }`, hasta 300): aprueba como
  `aprobar`, una por una y cada una en su transacción; las que ya no se pueden aprobar se devuelven en `omitidas` con su
  motivo sin frenar a las demás. En "Por aprobar" sale "Aprobar todas (N)" con confirmación cuando hay 2 o más pendientes
  en pantalla (respeta los filtros).
- Sin migración. 647 tests. Prueba local: la coordinadora de MOVIL eligió las 28 personas de CBAM WHATSAPP con un clic,
  cambio a 10:00–17:00 el 21 y 22-dic → 28 solicitudes y un aviso a su jefe; "Aprobar todas" las aprobó (56 días con el
  turno nuevo). Datos de prueba borrados después.

## 145. Novedades de varias personas, cada una con lo suyo (2026-12-16)

Sobre §144: al marcar a varias personas, el turno y las fechas de arriba son **los generales** y cada fila de "Así
quedaría" tiene **Personalizar**, que le da a esa persona sus propias fechas y su propio turno (plantilla, horas o
descanso). En **libre**, lo mismo con los días: uno general para todos o uno distinto por persona. En **intercambio**,
"Agregar otra pareja" arma una lista de parejas, cada una con su fecha. Todo sale en un solo envío.

- API: `POST /api/asistencia/cambios-turno` acepta `items: [{ empleado_id, desde, hasta, plantilla_id | hora_entrada +
  hora_salida + minutos_almuerzo | es_descanso }]` y, para intercambio, `items: [{ empleado_id, empleado2_id, fecha }]`.
  Sin `items` sigue funcionando como antes (`empleado_id`, `empleado_ids` de §144 o la pareja). El servicio valida el
  formato de cada caso (el validador de la ruta solo mira el primer nivel), que nadie esté dos veces el mismo día en el
  envío y todo lo de siempre, caso por caso, antes de escribir nada.
- Errores con nombre: en un envío de varios, el mensaje dice de quién es ("Alexander Bossa y Andrea Cipriano: Los dos
  empleados deben tener turno asignado ese día…"), para saber qué fila corregir.
- Una solicitud por caso, un solo aviso por aprobador ("… solicita intercambio de turnos para 4 personas …").
- Sin migración. Backend y frontend van juntos (el formulario manda `items`).
- Probado en local: 3 personas con 08:00–15:00, 10:00–17:00 y descanso; 2 libres en días distintos; choque con una
  pendiente y pareja sin turno rechazados con el nombre. Datos de prueba borrados.

### 145.1 Motivo por persona

El motivo de abajo es el general. En **Personalizar** cada persona puede llevar el suyo, y en intercambio, cada pareja
de la lista. Quien no lo tiene usa el general, que solo es obligatorio si queda alguien sin motivo propio. La API acepta
`items[].motivo` (hasta 500 caracteres, el tamaño de la columna) y `motivo` deja de ser requerido en el validador: el
servicio exige que cada caso termine con uno. Probado en local: tres libres con "cita médica", el general y "calamidad",
cada solicitud con el suyo; sin general y con una persona sin motivo, lo rechaza. Datos de prueba borrados.

## 146. El coordinador ve los horarios de su equipo, solo consulta (2026-12-16)

En Equipo, el coordinador tiene una pestaña nueva, **Horarios**, junto a Hoy, Histórico, Novedades y Vacaciones. Muestra
la grilla semanal de las mismas personas que ve en Hoy: su equipo y el resto de su centro de costo (§101.1). Trae los
turnos, los descansos, las marcas de novedades (cambio de turno, intercambio, libre, pendiente) y las horas extra, los
filtros por centro de costo, búsqueda y "solo personas sin horario", y se navega semana a semana. **No modifica nada**:
no ve plantillas, no tiene Asignar horario ni Cargar malla, y las celdas no se abren.

- API: `GET /api/asistencia/equipo/horarios?desde=&hasta=` y `/equipo/horarios/marcas` con `canVerEquipo`. Hasta 62 días
  por consulta. Las personas salen de `equipoService.personasVistaEquipo`, la misma lista de Equipo hoy (se sacó de
  `equipo()` para que las dos no se separen). No hay ruta de escritura con este alcance; las de escritura siguen con
  `canDirigirEquipo` + `assertEmpleadoACargo`.
- Frontend: `GestionHorarios` con `vistaEquipo` (ruta `/asistencia/equipo/horarios`), pestaña en `SelectorVistaEquipo`
  solo bajo `/asistencia` (el jefe ya tiene Horarios en el menú).
- Sin migración. Probado en local con la coordinadora de MOVIL: 35 personas, 196 turnos y 40 descansos en la semana del
  30-nov; un rango de más de 62 días se rechaza.

## 147. El coordinador ve las horas extra y las novedades de su centro de costo, solo consulta (2026-12-16)

Las horas extra las piden los jefes y las aprueba su director; el coordinador no las pide, pero necesita saber cuáles
tiene su gente para organizar la operación. Igual con las novedades de asistencia de los otros coordinadores que comparten
su centro de costo.

- **Equipo → Horas extra** (pestaña nueva, solo coordinador): las horas extra de las mismas personas de Hoy (su equipo y
  el resto de su centro de costo, §101.1), con los mosaicos de siempre —pendientes, por cumplir, cumplidas, no cumplidas,
  rechazadas, con sus horas— y, en cada una, el empleado, el día, la franja, quién la **pidió** y quién la **aprueba**, el
  cumplimiento y el motivo del rechazo. Búsqueda por empleado y filtro "Pedida por" (el jefe). Sin aprobar, rechazar ni
  solicitar. API `GET /api/asistencia/equipo/horas-extra` (`canVerEquipo`), hasta 1000, pendientes primero.
- **Turnos y libres → Mi centro de costo** (pestaña nueva junto a "Mis solicitudes"): las novedades que pidió él o un
  coordinador que comparte su centro de costo, o que tocan a alguien de su equipo o su centro. Filtro **por coordinador**
  (quien la pidió), además de estado, tipo y búsqueda. Solo consulta: aprobar sigue siendo del jefe. API
  `GET /api/asistencia/cambios-turno/centro` (`canVerEquipo`); la pestaña aparece si `equipo/permisos` trae `ver_campania`.
- Las personas salen de `equipoService.personasVistaEquipo` (§146), así Hoy, Horarios, Horas extra y Turnos y libres
  muestran a la misma gente.
- Sin migración. Probado en local: CBAT OUTBOUND, 8 horas extra (1 pendiente, 1 por cumplir, 3 cumplidas, 2 no
  cumplidas, 1 rechazada) pedidas por su jefe; CBAT INBOUND, 4 novedades de 2 coordinadores del centro.

## 148. El director pide horas extra para todo su árbol, en el formulario y en el Excel (2026-12-16)

**Caso:** Santiago Nuncira (DIRECTOR DE OPERACIONES) quería subir horas extra aprobadas con el cargue masivo. La
plantilla no traía todo su centro de costo. El formulario y el Excel (§91, §94) usaban `listaEmpleadosACargo`, que solo
trae a la gente que él gestiona directamente (`GESTOR`): en local eran 12 personas. El resto de sus centros lo
gestionan sus jefes (Mayra Barbosa y otros).

- Ahora, quien crea horas extra que **nacen aprobadas** las puede pedir para **todo su árbol**. Eso incluye a los
  directores por cargo (§94) y a las cédulas de `horas_extra_autoaprobadas_cedulas` (§113.2). El árbol
  (`listaEmpleadosDelArbol`, §51/§57/§128) es la misma gente que ve en Equipo y cuyas horas extra ya aprueba: en
  local, 182 personas de 17 centros de costo.
- Los demás jefes siguen igual: solo su equipo directo, y las aprueba su director.
- Código: `horaExtraService.equipoHorasExtraDe` sirve al formulario (`equipoParaSolicitar`) y a la plantilla y el
  cargue del Excel (`horaExtraExcelService`). `assertEquipoDirecto` valida contra `idsDelArbol` para quien
  autoaprueba. `listaEmpleadosDelArbol` trae además `fecha_ingreso` (el Excel no acepta días antes del ingreso).
- El error del Excel para una cédula ajena pasó de "No es de tu equipo directo" a "No es de tu equipo".
- Sin migración. Probado en local con Nuncira: el formulario y la plantilla traen 182 personas (antes 12). Una hora
  extra de una persona de CBAH WEB CALL BACK que no gestiona directamente pasa la vista previa como autoaprobada. El
  jefe de prueba sigue con sus 5.

## 149. El molinete también lee VISITANTES, por persona (2026-12-17)

**Caso:** Ana María Trejos (Pymes, CBAP, marca por biométrico desde §134) está en ZKBio en el área VISITANTES. Esa área
no se leía (§112: "VISITANTES no, no tienen ficha"), así que cada día su jefe Sergio Cipagauta la veía "No ha llegado"
aunque pasó el molinete (16-dic, 08:54 con turno de 09:00). Mientras ZKBio no la mueva, el problema se repite a diario.

- VISITANTES pasa a la lista de áreas **por persona** (`molinete_departamentos_por_persona`): se acepta solo a quien
  tiene ficha activa y no marca por AsisLock (staff, Pymes, backoffice; `aceptarPorFicha`). Un visitante sin ficha o
  un agente de AsisLock se guarda como `ignorado`/`no_staff` y no crea jornada.
- Sin código: es el parámetro. `Descargas/123_molinete_areas_visitantes.sql` lo crea con las áreas por defecto del código
  más VISITANTES (en local la fila no existía: se usaba el defecto). Luego `pm2 restart gestor-backend`. El
  intermediario toma las áreas del Gestor (`estadoLectura`), así que no se toca HADES.
- Lo marcado antes del cambio no se vuelve a leer: se recupera con `Descargas/ana_trejos_consulta_zkbio.sql` en
  ZKBio (30-nov → hoy), exportado a TSV y
  `node scripts/recuperarMarcacionesMolinete.js --archivo=... --retroactivo [--aplicar]`. Los días pasados se
  cierran; el de hoy lo cierra el cierre de la noche. Las filas ya recuperadas dan `duplicado`.
- Igual conviene que ZKBio la pase a AGENTES CLARO, como el resto de Pymes.

### 149.1 Auditoría: quién más está en un área que no se lee

`scripts/auditarAreasMolinete.js` (solo lee, `molineteAuditoriaService.auditarAreas`). Recibe la exportación de una
consulta agregada de ZKBio (cédula, área, marcaciones, días y última de los últimos 30 días; está en el encabezado del
script) y lista a quien tiene ficha activa, marca por biométrico (`aceptarPorFicha`: staff, Pymes, backoffice, jefes) y
tiene marcaciones en un área que el Gestor no lee (`tratamientoPorArea` = descartar). Los agentes de AsisLock y las
cédulas sin ficha activa (visitantes) solo se cuentan. Probado en local: una ficha de ADMINISTRATIVO en VISITANTES sale;
un agente en VISITANTES y una cédula sin ficha no; la misma persona en STAFF no cuenta. Sin migración.

## 150. Asistencia por la cédula en cualquier área del biométrico, y alerta de departamento errado para Workforce (2026-12-17)

**Pedido:** que la asistencia se lea aunque ZKBio tenga a la persona en VISITANTES u otra área, cruzando la cédula con
su ficha si está contratada, y que Workforce vea una alerta para reportar al área encargada del biométrico.

- **Lectura:** VISITANTES e INFRAESTRUCTURA pasan a las áreas por persona por defecto
  (`DEPARTAMENTOS_POR_PERSONA_DEFECTO`). Con eso se leen todas las áreas que ZKBio tuvo en los últimos 30 días (auditoría
  del 2026-12-17: AGENTES CLARO, FORMACION, STAFF, ADMINISTRATIVO, ASISTE, CLIENTESCLARO, TECNOLOGIA, AGENTE OBAMA,
  SERVGENERALES, PUSHER, VISITANTES, CAFETERIA, INFRAESTRUCTURA). La regla sigue siendo `aceptarPorFicha`: entra quien
  tiene ficha activa y se mide por biométrico; un agente de AsisLock queda como copia informativa (§137) y un visitante
  sin ficha no crea nada. El intermediario lee una lista de áreas (`= ANY`), no "todas": un área nueva en ZKBio hay que
  sumarla (la encuentra `auditarAreasMolinete.js`, §149.1). Si en producción ya se corrió
  `Descargas/123_molinete_areas_visitantes.sql`, el parámetro manda sobre el defecto y ya trae las dos.
- **Alerta:** `GET /api/asistencia/workforce/biometrico/areas` (`isFinancieraOWorkforce`,
  `molineteAuditoriaService.alertasDeArea`). Lee `molinete_marcacion` (las copias ya guardan la ficha, también las de
  agentes) y lista a los contratados cuya **última** marcación de los últimos 7 días (`molinete_dias_alerta_area`) viene de
  un área de alerta (`molinete_departamentos_alerta`, por defecto VISITANTES; `'-'` = ninguna). Cuando ZKBio la corrige,
  la siguiente marcación llega de otra área y la alerta se va sola. Trae cédula, nombre, cargo, campaña, centro, jefe
  inmediato, marcaciones, días, última y si se mide por biométrico (afecta su asistencia) o por AsisLock (informativo).
- **Pantalla:** en Asistencia de Workforce (`AsistenciaMensual.jsx`), un aviso amarillo arriba de los indicadores con el
  número de personas, "Ver quiénes" (tabla) y Excel para mandarlo al área encargada (`AlertaAreaBiometrico.jsx`). Sin
  personas no se muestra.
- Sin migración. Dominio `departamentosAlertaDe`, `alertasDeArea` con tests (652). Probado en local con un lote del
  intermediario: la jefe de prueba en VISITANTES quedó con su entrada; el agente, informativo; una cédula sin ficha, nada.
  El aviso mostró a los dos contratados; datos de prueba borrados.
- **123 (2026-12-17):** en producción el `INSERT` dio el error 1406: `asistencia_parametro.valor` era `VARCHAR(60)` y la
  lista mide 115 caracteres. `Descargas/123_molinete_areas_visitantes.sql` ahora amplía la columna a `VARCHAR(500)`
  antes del `INSERT` (también da espacio a las listas de cédulas). Aplicada en local; idempotente. Una lista de más de
  60 caracteres en cualquier parámetro necesita esta migración.

## 151. Pestaña "Estado biométrico" de Workforce (2026-12-17)

Workforce no tenía dónde ver el departamento de ZKBio de cada empleado (solo el aviso de §150, para los de VISITANTES).
Nueva pestaña **Estado biométrico** en su menú (`/workforce/biometrico`, `EstadoBiometrico.jsx`):

- Cada empleado activo (todas las campañas o una) con el **departamento de su última marcación** del periodo (último día,
  7, 15 o 31 días), los otros departamentos en que marcó, cuántas marcaciones en cuántos días, la última y si se mide
  por biométrico o por AsisLock.
- Mosaicos que filtran: empleados activos, marcan en su departamento, **departamento errado** (VISITANTES,
  `molinete_departamentos_alerta`) y sin marcaciones. Filtros por departamento, por "se mide por" y búsqueda por nombre,
  cédula o centro de costo. Excel con lo filtrado. Los de departamento errado van primero.
- `GET /api/asistencia/workforce/biometrico/estado?campania_id=&dias=` (`isFinancieraOWorkforce`,
  `molineteAuditoriaService.estadoBiometrico`, dominio `molinete.estadoBiometrico` con test). Lee `molinete_marcacion`
  (todas las copias guardan la ficha desde §137, también las de los agentes).
- "Sin marcaciones" en un agente es normal si nunca pasa por la sede (teletrabajo) o si su área no se lee. Sin migración.
  653 tests. Probado en local con Workforce: 389 activos, 326 marcan, 63 sin marcaciones.

## 152. El coordinador descarga la malla de su equipo y su centro de costo, sin cargarla (2026-12-17)

En Equipo → Horarios (§146), el coordinador tiene **Descargar malla**: la misma plantilla de los jefes (§75, con los
turnos que ya tienen y las listas de Novedad y Modelo Trabajo), con la gente que ve en esa pestaña —su equipo y el resto
de su centro de costo—. Si tres coordinadores comparten centro, los tres bajan la misma gente (en local, CBAT OUTBOUND:
84, 85 y 84; el de 85 tiene además gente en otro centro). El selector **Personas** filtra por la gente directa de un
coordinador (su jefe inmediato): "Mi gente directa" o "Equipo de …" (en local 11, 15 y 7 en ese centro).

- Fechas pasadas hasta 62 días atrás y futuras, hasta 62 días por plantilla (como Workforce, §78).
- **Solo descarga**: no hay ruta para que el coordinador previsualice ni aplique una malla; las mallas las sigue cargando
  quien gestiona al equipo (`canDirigirEquipo`).
- API: `GET /api/asistencia/equipo/horarios/malla/plantilla?desde=&hasta=&coordinador_id=` (`canVerEquipo`,
  `horarioService.plantillaMallaVistaEquipo`: personas de `equipoService.personasVistaEquipo`, columnas de
  `equipoRepo.listaEmpleadosPorIds`). Frontend: `DescargarMallaEquipoModal.jsx` desde `GestionHorarios` con `vistaEquipo`.
- Sin migración. 653 tests. Probado en local con la coordinadora de prueba (CBAM WHATSAPP): 35 personas, 24 directas y
  las de otros tres jefes inmediatos; antes de 62 días, más de 62 días o un coordinador ajeno se rechazan.

## 153. Estado biométrico: usuarios duplicados de ZKBio (2026-12-17)

La consulta en ZKBio mostró 16 cédulas con dos usuarios (pin), entre ellas Ana Trejos (21786 en VISITANTES y 21878 en
FORMACION) y 12 con un segundo usuario en el departamento ASISTE (pines largos 11487xxxx, por confirmar con el área del
biométrico si es un acceso a propósito). Para la asistencia no importa (el Gestor cruza por cédula y lee todas esas
áreas), pero Workforce debe verlo para reportarlo.

- La pestaña Estado biométrico (§151) trae por persona sus **usuarios**: pin, departamento de su última marcación con ese
  pin, marcaciones y última, del más reciente al más antiguo. Dos o más = **Usuario duplicado**: mosaico rojo que filtra,
  etiqueta en la fila, y en el Excel "Usuarios en el biométrico", "Usuario duplicado" y el detalle.
- Sale de `molinete_marcacion.pin` (ya se guardaba), dominio `molinete.estadoBiometrico` con test. Solo cuenta lo que el
  Gestor leyó: desde §150 todas las áreas que tiene ZKBio. Sin migración. 654 tests. En local, 31 días: 3 duplicados, los
  mismos que la consulta de ZKBio (p. ej. 2 en TECNOLOGIA y 1719 en ASISTE).

## 154. La recuperación del molinete ya no le abre la jornada a un agente (2026-12-17)

**Caso:** Angie Patricia Díaz (AGENTE CALL CENTER, CBAH OUTBOUND), 2-dic. Para ver su paso por el molinete (el Gestor
guarda el de los agentes desde el 4-dic, §137) se corrió `recuperarMarcacionesMolinete.js --retroactivo` con su CSV de
ZKBio. El script pasaba cada fila directo por `procesar()`, sin el filtro de área ni la ficha que aplica la lectura en
vivo (`filtrarPorArea` → `aceptarPorFicha`): la marcación de las 8:45 a. m. quedó como **entrada** de su jornada y la
llegada tarde bajó de 8 h 6 min a 3 h 45 min. Para un agente la entrada es la de AsisLock; el molinete es informativo.

- `molineteService.recuperarMarcaciones`: quien según su ficha marca por AsisLock (`!aceptarPorFicha`) se guarda como
  `ignorado / no_staff` con su ficha y sin jornada, igual que en vivo; nunca pasa por `procesar()`. La simulación lo
  muestra como "informativa en la ficha N (usa AsisLock: no toca su jornada)". Probado en local con un agente.
- Reparación del 2-dic en producción: `Descargas/154_revertir_molinete_angie_2dic.sql` (con cédula, no se versiona):
  borra de esa jornada solo los eventos de `origen = 'molinete'` y deja sus 8 marcaciones `ignorado / no_staff`; después
  `node scripts/recalcularJornadas.js --desde=2026-12-02 --hasta=2026-12-02`.
- Ojo: el turno que Workforce le cargó ese día es 05:00–13:00 y entró a AsisLock a la 1:06 p. m.; queda 8 h tarde
  hasta que se revise la malla.

## 155. Workforce: al guardar días pasados se trae su biométrico de ZKBio (2026-12-17)

**Pedido:** cuando Workforce carga mallas (o asigna o edita horarios) de días pasados, además de recalcular las
jornadas, traer los registros del biométrico de esas personas y días: para el staff y quien se mide por biométrico
cuentan para la asistencia; para los agentes son informativos (§137, §154).

**Por qué hacía falta:** el recálculo de §78 (RRHH) solo usa lo que el Gestor ya tiene, y el Gestor guarda el molinete
de los agentes desde el 4-dic y el de VISITANTES/INFRAESTRUCTURA desde el 17-dic. El servidor no alcanza ZKBio (§80).

**Cómo funciona** (misma cola en memoria que el ajuste de §117):
1. `horarioService.asignarWorkforce`, `actualizarWorkforce` (día pasado) y `aplicarMallaWorkforce`, después del commit,
   llaman `biometricoDiasPasadosService.iniciar(pasados)` y devuelven `biometrico: <id>` junto a la verificación.
2. El trabajo corre en segundo plano: agrupa a las personas de a 20 (`molinete.lecturasDeDias`, con el PPT también en
   7 dígitos, `cedulasEnZkbio`) y por cada grupo pide al intermediario, con `cola.pedirMarcaciones` (tipo
   `marcaciones_rango`, en `ajustes_pendientes` del `GET /estado`), páginas de hasta 1.000 marcaciones de esas cédulas en
   el rango del grupo y en las áreas de lectura. El intermediario responde en `POST /api/integraciones/molinete/v1/lecturas/:id`
   `{ marcaciones, siguiente }` (validador `validarRespuestaLectura`).
3. De cada página quedan solo los días pedidos de cada persona (`molinete.marcacionesDeLosDias`) y pasan por
   `molineteService.recuperarMarcaciones` en retroactivo: staff → registrada y el día pasado se cierra; agente →
   informativa (§154); lo ya guardado → duplicado.
4. `GET /api/asistencia/workforce/horarios/biometrico/:id` (solo `workforce`) da el avance y el resultado: marcaciones de
   esos días, cuántas cuentan, cuántas informativas, cuántas ya estaban, días cerrados y el detalle (hasta 2.000 filas).
   Vive en memoria 2 h; si se reinicia el backend, basta con volver a guardar.

**Frontend:** el modal "Asistencia recalculada" de Workforce muestra arriba "Registros del biométrico" con el avance
(cada 2 s), el resumen, la tabla y el Excel (`BiometricoDiasPasados.jsx`). La verificación de abajo es la de antes del
biométrico: si el staff cambió, se ve actualizado en la trazabilidad o el histórico.

**Intermediario (`gestor-molinete`):** `molinete.marcacionesDe` (página por `event_time, unique_key`) y
`sincronizador.atenderLectura`; responde en `POST /lecturas/:id`. Un intermediario sin esta versión ignora el pedido y el
trabajo termina a los 30 s con "El intermediario del molinete no respondió" (los horarios quedan guardados).

**Probado en local** con un intermediario simulado: staff (DESARROLLADOR FULLSTACK) toma entrada 07:58 y el día se
cierra; el agente queda `ignorado / no_staff` con su ficha; el día que no se pidió se filtra. 655 tests (dominio
`molinete` con test de las lecturas). Sin migración.

**Despliegue:** backend (pull + `pm2 restart gestor-backend`) y frontend (pull + build) primero; luego en HADES copiar
`src/molinete.js`, `src/gestor.js` y `src/sincronizador.js` del intermediario a `C:\gestor-molinete\src` y reiniciar la
tarea. El orden inverso también funciona: el Gestor viejo nunca pide esta lectura.

**A vigilar en producción:** la consulta a ZKBio por cédulas y rango de fechas tiene `statement_timeout` de 20 s en el
intermediario; si un grupo de 20 personas con 62 días tarda más, bajar `POR_LECTURA`.

## 156. Los coordinadores se miden por el biométrico, no por AsisLock (2026-12-18)

**Caso:** Jerson Felipe Limas (COORDINADOR CALL, CBAM WEB CALL BACK, ingreso 19-nov) salía Ausente todos los días
aunque pasa el molinete a diario (AGENTES CLARO, mañana o tarde según el turno). `fuenteMarcaje.esCargoOperativo`
contaba a los coordinadores como cargo de AsisLock (§83), así que el molinete los guardaba `ignorado / no_staff` y sin
AsisLock el cierre los dejaba ausentes. El usuario: los coordinadores se miden por biométrico, no por AsisLock.

- Igual que el backoffice (§139): `fuenteMarcaje.esCargoCoordinador` (`/COORDINADOR/`) y `esCargoSoloBiometrico`
  (backoffice o coordinador), que `usaAsislock` revisa **primero**, antes de "si hoy tiene AsisLock". Así el molinete
  acepta sus marcaciones en cualquier área (§150), Mi jornada y el monitor no les muestran pausas, y los Excel de
  §136/§138 y el reporte diario los cuentan como biométrico.
- `asislockService`: un login/logout de AsisLock de un coordinador se guarda `ignorado / solo_biometrico` y no toca la
  jornada. **Se sigue mostrando** (el usuario: "si se conecta por AsisLock muestra los registros también, pero
  principalmente se mide por biométrico"): la franja AsisLock de Mi jornada (ingreso, primer login, conectado), la
  tabla "Registros de AsisLock" de la trazabilidad y el Excel de conexiones solo excluyen los `rechazado`. La
  llegada, la ausencia y las horas salen del molinete. Frontend: `IngresoAsislock.jsx` rotula el motivo como
  "Informativo: se mide por biométrico", en gris y no en naranja de alerta.
- No cambia nada de lo que un coordinador **gestiona o ve** de su equipo (monitor, novedades, horarios, §86, §142-§147):
  esta regla es solo de cómo se marca su propia asistencia.
- Días pasados: `scripts/recuperarMarcacionesMolinete.js --coordinadores-guardadas [--aplicar]` (alias de
  `--backoffice-guardadas`; las dos traen backoffice y coordinadores, `molineteMarcacionRepository.findIgnoradasDeSoloBiometrico`)
  rehace en retroactivo las marcaciones guardadas como de agente desde el 4-dic; lo del backoffice ya registrado sale
  `duplicado`. Antes del 4-dic (Jerson ingresó el 19-nov), exportación de ZKBio y `--archivo=… --retroactivo` (§139.1).
- Los días pasados que ya tenían eventos de AsisLock los conservan (append-only); una marcación del molinete anterior
  a esa entrada pasa a ser la entrada (§139.1).
- Sin migración. 660 tests (`fuenteMarcaje`, `molinete`, `conexionesAgentes`, `entradasBiometrico`).

**Despliegue:** backend (pull + `pm2 restart gestor-backend`), mejor fuera de turno: un coordinador con la jornada de
hoy abierta por AsisLock deja de cerrarla por AsisLock y la cierra el molinete o el cierre nocturno. Después, en
producción, `node scripts/recuperarMarcacionesMolinete.js --coordinadores-guardadas` (simulación) y con `--aplicar`.

## 157. Horarios: quién subió los horarios de cada persona, a la vista (2026-12-18)

**Pedido:** en la vista de horarios de Workforce y de todo rol que ve los horarios asignados del personal, mostrar
persona por persona el nombre de quien subió su horario.

- La traza ya existía (migración 115, §67 de RRHH: `creado_por_user_id`/`creado_por_cuenta_id`, `asignado_en`), pero
  Workforce solo la mostraba al pasar el mouse o al abrir la celda, y los jefes, coordinadores y el Director de
  Tecnología no la recibían.
- Backend: `horarioService.consultarHorarios` (equipo, una persona, todas las campañas §68/§74, centro de costo del
  coordinador §101) y `horariosVistaEquipo` (§146) usan `horarioAsignadoRepo.findConTrazaPorEmpleados` en vez de
  `findRango`/`findRangoPorEmpleados`: cada horario trae `asignado_por` y `modificado_por`. El equipo completo pasa de
  una consulta por persona a una sola. Los demás usos de `findRango` (cálculo de jornada, etc.) no cambian.
- Frontend: bajo el nombre de cada persona, "Subió: Nombre" con los horarios de la semana que se ve; con dos autores
  "Subió: A y B", con más "Subió: A (+2)", primero quien subió más días; el title da los días de cada uno. Los
  horarios anteriores a la 115 salen "Sin registro". `src/utils/subidoPor.js` (test `tests/subidoPor.test.js`), en
  `GestionHorarios.jsx` (jefes, coordinador, Director de Tecnología) y `HorariosWorkforce.jsx`. El Excel de Workforce
  ya traía "Asignado por" por día.
- Sin migración. 660 tests en el backend.

## 158. Horarios de Workforce: a quién le toca subir el horario que falta (2026-12-18)

**Pedido:** tras §157, en la grilla de Workforce, saber quién debe subirle el horario a quien no lo tiene.

- Bajo el nombre, si a la persona le faltan días de la semana que se ve (sin contar los anteriores a su ingreso):
  "Sin horario · le toca a NOMBRE (CARGO)" o "Faltan N días · le toca a …", en ámbar. En rojo si no tiene jefe
  ("sin jefe asignado, revisar en RRHH") o si quien le toca está retirado ("… que está retirado: revisar jefe").
- Quién le toca es quien gestiona su asistencia, la regla `gestorDe` del backend (jefe de área, salvo
  `gestor_asistencia_id`, Jefe de Backoffice o Director de Formación), la misma del Excel de "¿Quién no tiene
  horario?" (§132). `listaEmpleadosVigentes` ya traía `gestor_nombre`, `gestor_cargo` y `gestor_vigente`.
- Solo frontend: `textoDebeSubir` en `src/utils/subidoPor.js` (con test) y `HorariosWorkforce.jsx`. Sin migración ni
  cambio de backend.

## 159. Excel de novedades de asistencia: cédula del empleado (2026-12-18)

El Excel de novedades de asistencia (cambio de turno, libre, intercambio; `GET /api/asistencia/financiera/cambios-turno/excel`,
financiera y Workforce) trae la columna **Cédula** antes de **Empleado**, en cada fila (una por empleado y día).
`solicitudCambioTurnoRepository.findDias` suma `uc.numero_identificacion AS cedula` y `reportesExcel.filasCambiosTurno`
la escribe como texto (no se vuelve número ni pierde ceros). Sin migración ni cambio de frontend. 660 tests; en local,
12 de 12 filas con cédula.

## 160. Malla: máximo 42 h y los tres casos del domingo (2026-12-18)

**Pedido:** cambiar las reglas del cargue de la malla de los jefes (y de Workforce, que usa las mismas). Reemplaza el
"exactamente 42 h" de §90 y el reparto 90 %/115 % del domingo de §107.

| Caso | Semana | Horas que cuentan para las 42 | Domingo |
|---|---|---|---|
| 1 | Lunes a domingo sin ningún descanso | Lunes a sábado | Todo extra dominical al **115 %** |
| 2 | Descansa el domingo | Lunes a sábado | — |
| 3 | Descansa algún día entre semana y trabaja el domingo | Lunes a domingo | Todo dominical al **90 %** |

- **Máximo 42 h, no exactamente 42:** menos también carga (ya no hay "le faltan"). Pasarse en cualquier caso no carga
  nada (todo o nada, §90).
- **Caso 1, decidido con el usuario:** aunque de lunes a sábado sumen menos de 42 h (p. ej. 38 h), el domingo entero va
  al 115 %. El domingo ya no "completa" las 42 h al 90 %.
- **Festivos:** ver §160.1, que reemplaza la exclusión de §129.
- **Descanso** = cualquier día con 0 horas: DESCANSO, libre aprobado (§86), festivo sin horas. En el reporte de horas
  extra, un día de la semana sin horario cargado también cuenta como descanso, así que ese domingo va al 90 %.
- **Código:** `semanaMalla.horasDeSemana` (ordinarias, `sinDescanso`) y `clasificarDomingo({ minutosDomingo, sinDescanso })`,
  usadas por `validarSemanas` (malla) y `domingosDetallados` (reporte de horas extra, que ya no necesita el parámetro
  de 42 h). Los domingos traen `sin_descanso` y `minutos_semana` = las horas que cuentan (lunes a sábado en el caso 1).
- **Plantilla:** la hoja Instrucciones trae las reglas 8-12 (máximo, los tres casos y festivos).
- **Frontend:** `CargarMallaModal` muestra el recuadro "Reglas de la malla" (abierto antes de subir, plegado en la
  vista previa). La pestaña pasa a "Se pasan de 42 h". La pestaña Domingos tiene la columna Caso.
- El reporte de horas extra recalcula los domingos ya pasados con la regla nueva (se calcula en vivo, no se guarda). Un
  domingo de diciembre sin descanso en su semana que antes salía parte al 90 % ahora sale todo al 115 %.
- Sin migración. 660 tests.

### 160.1 Los festivos cuentan dentro de las 42 h, sin ser obligatorios (2026-12-18)

Decidido con el usuario: las horas de un festivo trabajado **cuentan dentro de las 42 h**, pero no es obligatorio
trabajarlo. Reemplaza §129, que las sacaba de la cuenta.

- Si se trabaja, se paga con el recargo festivo de siempre: 90 %, hasta lo programado (§130).
- Si no se trabaja (descanso o sin horas), cuenta como el descanso de la semana. Con eso la semana queda en caso 2 o 3,
  y el domingo trabajado va al 90 %.
- El mensaje del desajuste dice "Suma 46 h, con las 8 h del festivo: se pasa 4 h".
- `semanaMalla.horasDeSemana` ya no resta `minutosEnFestivo` y solo lo informa.
- La instrucción 12 de la plantilla y el recuadro de reglas del modal lo dicen.
- **Consecuencia:** la semana de Bryan Galeano de §129 (21-27 dic: 46 h con el festivo del 25, sábado descanso y
  domingo 8 h) hoy no cargaría. La malla de diciembre ya está cargada en producción y no se vuelve a validar.
- Sin migración. 660 tests.

## 161. Workforce: los días con novedad de RRHH no salen "sin horario" (2026-12-21)

**Caso:** un empleado de Tecnología tenía horario hasta el martes de la semana y vacaciones desde el miércoles, ya
registradas en RRHH. Igual salía en "¿Quién no tiene horario?" de Workforce con esos días como faltantes.

- **Regla:** un día dentro de una novedad de RRHH (vacaciones, incapacidad, licencia…) cuenta como cubierto, igual
  que en la cobertura de la malla (§110). Pura en `horarioWorkforce.diasCubiertos`, con test.
- `sinHorarioWorkforce`, y por él `sinHorarioTodasCampanias` (Director de Tecnología) y su Excel (§132), cuentan con
  `novedadEquipoRepo.vigentesDe`. Si la persona tiene horario hasta el martes y novedad desde el miércoles, ya no
  aparece.
- `horariosWorkforce` devuelve además `novedades`: tipo y fechas, sin diagnóstico. La grilla (`HorariosWorkforce.jsx`)
  muestra el tipo en la celda (p. ej. "Vacaciones"). Esos días no cuentan en "Días sin horario", ni en "Faltan N días ·
  le toca a…" (§158), ni en el filtro "Solo personas sin horario".
- **Todos los que ven horarios de otros:** las marcas de la grilla de Horarios (`marcasDe`, usado por
  `/horarios/marcas` de jefes, directores y Director de Tecnología, y por `/equipo/horarios/marcas` del coordinador)
  traen `novedades`. `GestionHorarios.jsx` las usa igual que la grilla de Workforce: tipo en la celda, sin contar en
  "Días sin horario" ni en el filtro. El modal "¿Quién no tiene horario?" del Director de Tecnología ya usa
  `sinHorarioWorkforce`, y la cobertura que ve el jefe después de cargar la malla ya las consideraba (§110).
- En local: Jean Paul Gutiérrez (Tecnología, vacaciones desde el 23-dic) queda solo con el 21 y el 22, que no tienen
  horario en la base local.
- Sin migración. 661 tests.

## 162. Extranjeros registrados como PA con el prefijo 600 y la identificación secundaria

**Caso.** Jessika Belen Lugo Colina (MOVIL, centro 2411113 CBAM WEB CALL BACK), en RRHH con **PA 6006407231** y la
secundaria 92521331. Sale ausente todo diciembre aunque trabaja. RRHH la guardó con el prefijo 600, como a los PPT, pero
con tipo **Pasaporte**. Cuando AsisLock (o el molinete) la manda con los 7 dígitos (`6407231`) o con la cédula
venezolana (`92521331`), no se encuentra la ficha. El cruce del 600 de §69 solo buscaba entre fichas tipo PPT, así que
cada login queda rechazado como `empleado_no_encontrado` y el día cierra como ausencia.

**Cambio** (`services/asistencia/fichaPorCedulaService.js`, `repositories/asistencia/empleadoRepository.js`). La ficha de
una cédula se busca así:
1. la identificación exacta;
2. con 7 dígitos, la forma con el 600 entre fichas **PPT, PA o PEP** (antes solo PPT);
3. la **identificación secundaria**, como ya hacía el cargue de la Red Maestra (§73.5).

El molinete (lectura en vivo y recuperación de `recuperarMarcacionesMolinete.js`) usa ahora la misma búsqueda; antes solo
buscaba la cédula exacta. En local, `6407231`, `92521331` y `6006407231` dan la misma ficha. Hoy no hay identificaciones
secundarias repetidas entre fichas.

**Lo que ya rechazó AsisLock** se recupera en producción con el script de §69, que usa esta búsqueda. Va con la cédula
tal como la manda AsisLock; si no se sabe, se pasan las dos:
```
node scripts/recuperarRechazadosAsislock.js --cedulas=6407231,92521331 --desde=2026-12-01            # muestra qué haría
node scripts/recuperarRechazadosAsislock.js --cedulas=6407231,92521331 --desde=2026-12-01 --aplicar
```

**Híbrido** (presencial sábado y domingo, en casa entre semana) no necesita nada nuevo. La modalidad va por día en la
malla, en la columna "Modelo Trabajo" (Presencial / Trabajo en casa, §58), y AsisLock la consulta por día. Como es
agente, su jornada siempre la lleva AsisLock, también los días presenciales. El paso por el molinete de esos días se ve
junto a la entrada, como el de cualquier agente presencial (§137). La modalidad "Remoto" de la ficha solo es el valor
por defecto de los días que la malla no dice.

Sin migración. 661 tests.

## 163. Días en casa del staff: logeo de la intranet como entrada y salida

**Caso.** Los de Tecnología (desarrolladores, Jefe de Desarrollo, Director de Tecnología) y otro staff que se mide por el
molinete trabajan los sábados desde la casa. No pasan por el molinete, así que el Gestor no recibe nada y el cierre deja
el día como ausencia injustificada. Esos días se loguean en la intranet, que exporta el logeo
(`logeo_diciembre_2026.xlsx`: `id_log`, `id_user` = cédula, `nombre_user`, `fecha`, `hora_start`, `hora_finish`,
`ip_privada`…).

**Cargue** (`scripts/cargarLogeoIntranet.js`, lógica pura en `domain/asistencia/logeoIntranet.js`, migración 125):
- Por persona y día, la **entrada** es el primer inicio de sesión y la **salida** el último fin, con
  `jornada_evento.origen = 'intranet'` y la nota con el log y la IP.
- Si la última sesión quedó abierta (`hora_finish` 00:00:00), la salida va a la **hora de salida programada** con
  origen `sistema`, como el cierre del día. Queda la alerta "no marcó salida" y `cerrada_automaticamente`. Sin horario
  ese día no se puede cerrar y se reporta.
- Si el día no tiene jornada, o tiene una ausencia sin marcaciones, se llena y se recalcula (puntual o tarde según el
  horario). Si ya tiene marcaciones (molinete, AsisLock, portal…) **no se toca** y se reporta. Hoy y los días futuros
  no se cargan.
- Es idempotente: un día que ya tiene marcación de la intranet no se vuelve a cargar.
- La persona se busca como en AsisLock (§162): cédula exacta, 600 de los extranjeros o identificación secundaria.
- La fuente sale **"Intranet"** en el detalle del día, en el Excel de entradas y salidas del biométrico (§136), en el
  reporte diario y en la modalidad de ingreso de Equipo.

**Producción:** primero la migración `125_origen_intranet.sql` y después, con el archivo copiado a `/root` (lleva
cédulas, no va al repo):
```
node scripts/cargarLogeoIntranet.js --excel "/root/logeo_diciembre_2026.xlsx"            # simula
node scripts/cargarLogeoIntranet.js --excel "/root/logeo_diciembre_2026.xlsx" --aplicar
```

**En local** (datos de la base local, distintos de producción), con el archivo de diciembre: 20 sesiones de 6 personas.
- 16 días cargados.
- 4 omitidos: 2 ya tenían molinete (David López el 5-dic y Yhoiner Morales el 16-dic) y Hanny Poloche quedó con la
  sesión abierta y sin horario el 12 y el 19.
- Una ausencia con sesión abierta pasó a finalizada, con 10 min de tarde y la salida a la hora programada.
- La segunda corrida no duplica nada.

**Siguiente paso:** el marcaje desde el portal de §164 reemplaza este archivo de los sábados en adelante.

Sin cambio de endpoints. 668 tests.

## 164. Marcaje desde el portal en los días en casa del staff

Sigue a §163: en vez de exportar el logeo de la intranet, el staff que trabaja desde la casa marca su entrada y su
salida en el portal.

**Quién y cuándo** (`domain/asistencia/marcajeCasa.js`):
- Puede marcar quien está en el parámetro `marcaje_portal_cedulas` (migración 126). Las cédulas van en
  `Descargas/126b_marcaje_portal_cedulas.sql`: las 6 del logeo de diciembre (David López, Manuel Quevedo, Juan Sebastián
  Acosta, Anderson Zarate, Yhoiner Morales y Hanny Poloche). Los parámetros quedan en memoria: después de cambiarlos,
  `pm2 restart gestor-backend`.
- El día tiene que tener **turno de trabajo** (no descanso) y ser **sábado**, o estar en la malla como **Trabajo en
  casa** (`horario_asignado.modalidad = 'virtual'`). Los sábados se habilitan aunque la malla diga "presencial", porque
  la plantilla precarga la modalidad del contrato.
- La **entrada** se marca desde una hora antes de la entrada programada hasta la salida programada.
- La **salida** solo se marca si la jornada abierta del día se abrió en el portal, y desde que se habilita la salida
  (`minutos_habilitar_salida`, la misma regla de siempre).
- Los demás días siguen marcando en el molinete. A quien no está en el parámetro no le aparece nada.

**Endpoints:** `GET /api/asistencia/mi-jornada/casa` (qué puede hacer hoy y por qué no), `POST .../casa/entrada` y
`POST .../casa/salida` (`marcajeCasaService`). Validan la regla y usan el marcaje de siempre (`marcajeService`): origen
`empleado` ("Portal"), con la IP y el navegador. Frontend: panel "Trabajo en casa hoy" en Mis estadísticas, que también
ven los jefes en `/operaciones/estadisticas`.

**Cierre automático:** `scripts/cerrarJornadasCasa.js` (cron cada 15 min,
`*/15 * * * * cd /root/gestor-tecnico-backend && node scripts/cerrarJornadasCasa.js >> /root/logs/cierre-casa.log 2>&1`).
Toma las jornadas abiertas de hoy y ayer con entrada del portal. `marcaje_portal_cierre_min` (30) minutos después de la
salida programada, las cierra con `cierreService.normalizarJornada`: salida a la **hora programada** con origen
`sistema`, alerta "no marcó salida" y cerrada automáticamente. `--simular` solo dice qué cerraría.

**En local:**
- Anderson con su turno de hoy en Trabajo en casa: la entrada quedó como Portal con la IP, y una segunda entrada se
  rechaza.
- El cierre automático la cerró a la salida programada como finalizada, con el retraso y las horas.
- Un sábado a las 5:00 dice desde qué hora puede marcar; a las 23:00, que el turno terminó. Quien no está en la lista no
  ve el panel.

**Entrada por el portal:** la antigua `POST /mi-jornada/entrada` se cerró en §165.

Migración 126 (va ANTES del código). 673 tests.

## 165. Sin entrada por el portal

`POST /api/asistencia/mi-jornada/entrada` dejaba abrir la jornada a cualquier cuenta de empleado, a cualquier hora y
sin regla. Ninguna pantalla lo usaba desde que la abren AsisLock y el molinete. Se **quitó** la ruta, que ahora
responde 404, junto con `marcajeController.marcarEntrada` y `asistenciaService.marcarEntrada` del frontend. La jornada
la abren:
- AsisLock (agentes);
- el molinete (staff);
- en los días en casa, el panel del portal (`/mi-jornada/casa/entrada`, §164, con su regla).

**Sigue igual**, porque la usa la pantalla "Mi jornada": la salida (`/mi-jornada/salida`) y las pausas de baño y
almuerzo (`/mi-jornada/pausa`). Estas solo actúan sobre una jornada ya abierta.

La prueba e2e abre las jornadas con `marcajeService.marcarEntrada` (el mismo servicio de §164) y verifica que la ruta
vieja da 404. Sin migración. 673 tests.

## 166. Las novedades de RRHH que vienen se ven en el histórico

Antes, el calendario del histórico (financiera, Workforce y Equipo de los jefes) marcaba las novedades de RRHH solo
hasta hoy. Unas vacaciones que seguían la próxima semana se veían como "—". Ahora los días que vienen cubiertos por una
novedad salen con su abreviatura ("Vac.", "Incap."…), más suaves y con borde punteado. El título de la celda dice
"programada".

- **Backend** (`resumenDeJornadas`/`resumenConSemanas`, parámetro `proximas`): los días después de hoy llegan como
  `estado: 'novedad'` con `proxima: true`. Reemplazan el descanso o el cambio programado de ese día, nunca un día con
  jornada, y no suman en `dias_novedad` ni en ningún total. `financieraService.resumenMensual` lee las novedades hasta
  el domingo de la última semana; `equipoService.resumenMensualEquipo` ya las leía.
- **Frontend:** las estadísticas ya ignoran los días futuros (`estadisticaDias`). Una semana que viene, cerrada,
  muestra "5 vac." (`novedades_proximas`).
- Los Excel no cambian, porque salen de los totales.

Sin migración. 674 tests.

## 167. Ingresos nuevos: "No vinculado" antes de la fecha de ingreso

Quien ingresó a mitad de mes (p. ej. el 19-dic) se veía del 1 al 18 como "—", igual que alguien sin horario. Ahora los
días de la grilla anteriores a la **fecha de ingreso de su último contrato** salen como **"No vinculado"** ("No
vinc.", con rayado gris y en cursiva). Si toda la semana es anterior al ingreso, la semana cerrada también dice "No
vinc.".

- **Backend:** `empleadoRepo.fechasIngreso(ids)` devuelve la fecha de ingreso del último contrato y
  `resumenConSemanas({ ..., ingreso })` marca esos días como `estado: 'antes_ingreso'`. Eso incluye los días del mes
  anterior en la semana que cruza el mes. Nunca toca un día con jornada. Esos días no cuentan en ningún total, y el
  descanso de la malla anterior al ingreso tampoco cuenta. Va en el histórico de financiera y Workforce
  (`financieraService.resumenMensual`) y en el de los jefes (`equipoService.resumenMensualEquipo`).
- **Frontend:** el estilo `ingreso` (`historicoVisual.js`), con su entrada en la leyenda "Más". Las estadísticas ya
  ignoran estados que no conocen.

En local nadie ingresó en diciembre: lo cubre la prueba del dominio. Sin migración. 675 tests.

## 168. Malla: mínimo 42 h, salvo en una semana con festivo (2026-12-22)

**Pedido:** se puede cargar menos de 42 h solo si la semana tiene al menos un día festivo. Una semana sin festivos
debe sumar 42 h como mínimo. Con el máximo de §160, en una semana sin festivo eso es **exactamente 42 h**. Reemplaza el
"menos también carga" de §160.

- **Festivo en la semana:** cualquier día de lunes a domingo que esté en `festivo_colombia`, se trabaje o no. Con
  festivo, la semana puede tener menos de 42 h, pero no más.
- **Las horas que cuentan** son las mismas de §160: en el caso 1 (sin descanso) son las de lunes a sábado, y el domingo
  al 115 % **no completa** las 42 h. Lunes a sábado con 36 h más 8 h el domingo, sin festivo, no carga.
- **Todo o nada** (§90): con una sola semana corta no se carga nada. El desajuste dice "Suma 41 h 30 min: le faltan 30 min
  para las 42 h. Solo una semana con festivo puede tener menos" y trae `tipo: 'faltan' | 'sobran'` y `con_festivo`.
- **No cambia lo que no se valida:** semanas con novedad (de la malla o de RRHH), semanas incompletas, la carga
  retroactiva (§76) y las semanas ya terminadas de Workforce (§78).
- **Plantilla:** cambian las instrucciones 8 y 12. **Frontend:** `CargarMallaModal` ("Reglas de la malla", la pestaña
  pasa a "No cumplen 42 h" y el aviso de bloqueo) y el subtítulo de la malla de `HorariosWorkforce`.
- `semanaMalla.validarSemanas`. Sin migración. 676 tests.

## 169. Valor de las horas extra y recargos como la liquidación de nómina (2026-12-22)

**Pedido:** que el dinero de las horas extra sea el mismo de la hoja LIQUIDACION de `Formulas.xlsx` (nómina) y siga
la normativa colombiana. El Excel descargable de horas extra **no cambia** (mismas columnas); cambian solo los valores.

**Antes:** valor hora = salario / 240 y el dominical/festivo pagaba solo el recargo (90 %).

**Ahora (Formulas, fila de ejemplo de Angélica Castellanos, 1.750.905):**

| Clase | Fórmula | Factor | 1 h |
|---|---|---|---|
| Valor hora (W) | salario / 210 | | 8.337,64 |
| Recargo nocturno (AJ) | W × 35 % | 0,35 | 2.918,17 |
| Extra diurna (Y) | W + 25 % | 1,25 | 10.422,05 |
| Extra nocturna (AA) | W + 75 % | 1,75 | 14.590,88 |
| Dominical / festiva (AC): festivo de lunes a sábado | W + 90 % | **1,90** | 15.841,52 |
| Dominical: domingo de malla con descanso en la semana | solo el 90 % | **0,90** | 7.503,88 |
| Extra dominical / festiva (AE) | W + 115 % | 2,15 | 17.925,93 |

Total horas extras (AF) 58.780,38: cuadra al centavo (test).

**Domingo vs festivo (decidido con el usuario):** con sueldo mensual, el domingo de la malla con descanso entre semana
(caso 3 de §160) es parte de su semana ordinaria: esas horas ya están en el sueldo y se paga **solo el recargo (90 %)**.
El festivo de lunes a sábado trabajado es un día de descanso remunerado: el sueldo paga el descanso, no el trabajo, y se
paga **la hora + el recargo (190 %)**, como la columna AB de Formulas. Un festivo en domingo es domingo (§130). La regla va
por la fecha de cada hora, así que también aplica a la hora extra solicitada en domingo o festivo dentro del turno. El
domingo sin descanso (caso 1) sigue como extra dominical (215 %). Las horas de la columna D-F no cambian; solo su valor.
Columnas de la tabla: `festivo_paga_hora` = 1 y `domingo_paga_hora` = 0.

Lo que cambia el costo frente a antes: el divisor bajó de 240 a 210 y el festivo entre semana paga la hora + el recargo.

- **Vigencias (migración 128, `recargo_tarifa`):** cada hora se paga con la tarifa vigente **en su fecha**:
  divisor por la Ley 2101/2021 (240 → 235 el 15-jul-2023 → 230 → 220 el 15-jul-2025 → **210 el 15-jul-2026**) y recargo
  dominical por la Ley 2466/2025 (75 % → 80 % el 1-jul-2025 → **90 % el 1-jul-2026** → 100 % el 1-jul-2027). La extra
  dominical es 100 % + extra diurna + dominical (215 % hoy, 225 % en jul-2027). Julio de 2026 se paga con dos tarifas
  (antes y después del 15). Un cambio de ley es un INSERT, sin código.
- **Dónde:** `domain/asistencia/reporteHorasExtra.js` (`factoresDe`, `tarifaVigente`, `minutosPorTarifa`, `filaReporte`
  con `porTarifa`), `repositories/asistencia/recargoTarifaRepository.js`, `reporteHorasExtraService.crudasDelMes` (junta
  los minutos con su fecha). Sin la tabla, el reporte usa la tarifa por defecto (210 h, 90 %) en vez de caerse.
- **Redondeo:** cada clase se redondea al centavo antes de sumar; el total puede diferir 1 centavo del Excel.
- **Pendiente (fases siguientes):** recargo nocturno de los turnos ordinarios desde la malla, dominical nocturno y extra
  nocturna dominical, topes en pantalla y compensatorio por 3+ domingos.
- Migración 128 **pendiente en producción, va ANTES del código**, idempotente. 687 tests.

## §170 Vista única de horas extra para todos los roles (2026-12-22)

Rediseño de "Horas extra" con el kit de Claude Design ("Kit Vista Horas extra", en Descargas). Una sola vista
(`src/components/horasExtra/VistaHorasExtra.jsx`) reemplaza el reporte de financiera/Workforce y el reporte del jefe, y
se monta en las seis rutas que existían: `recursos-humanos/reportes-horas-extra`, `workforce/horas-extra`,
`asistencia/horas-extra`, `asistencia/equipo/horas-extra`, `operaciones/horas-extra` (abre en "Por aprobar y mi equipo")
y `operaciones/reporte-horas-extra`. **No cambian** las reglas de tramos, el cumplimiento, los % de pago, los permisos ni
el Excel: el Excel de la vista es el mismo libro de §32 (mismas hojas y columnas) con las filas que dejan los filtros.

- **Alcance, lo decide el servidor** (`vistaHorasExtraService.alcanceDe`): financiera y admin, todos con dinero; Workforce,
  todos en horas; quien gestiona a alguien, su árbol (solicita y cancela); el coordinador, su equipo y su centro de costo
  (§147, solo consulta); el empleado, solo él. El dinero (salario, valor hora, `*_dinero`, costo) ni siquiera llega a
  los demás roles.
- **Endpoints** (`routes/asistencia.js`, antes de `/horas-extra/:id`): `GET /horas-extra/vista/resumen` (mosaicos, conteo
  por estado, horas por clase y por día, % vigentes con su fecha, opciones de los filtros, variación contra el mes
  anterior solo con dinero), `/vista/grupos` (agrupar por campaña —con sus centros—, centro, cargo, jefe = coordinador,
  empleado o día; paginado, con el total de todo el filtro), `/vista/empleados` (personas de un grupo, de 5 en 5),
  `/vista/empleado/:empleadoId` (panel: traza de cada solicitud —quién pidió, quién aprobó/rechazó y cuándo, comentario—
  y domingos de la malla) y `/vista/excel`. Filtros: `periodo`, `desde`/`hasta` dentro del mes, `campanias`, `centros`,
  `cargos`, `jefe` (cualquiera de las tres líneas de mando), `estados`, `clases`, `tipo` (solicitadas/malla/todas), `q`
  (nombre o cédula) y, solo con dinero, `costo_min`/`costo_max`/`sin_salario`.
- **Estados de la vista** (`domain/asistencia/vistaHorasExtra.js`): pendiente, por cumplir, cumplida, **parcial** (aparte
  de cumplida), no cumplida, rechazada, cancelada, domingo cumplido y domingo no cumplido.
- **Rendimiento:** el mes se arma una vez y se guarda 60 s en memoria; solicitar, aprobar, aprobar varias, rechazar y
  cancelar lo olvidan (`invalidar()`). Migración **129** = índices `hora_extra (estado, fecha)`, `horario_asignado
  (fecha, es_descanso)` e `historial_salarial (contrato_idcontrato, fecha_vigencia_fin)`; idempotente, **pendiente en
  producción**, no depende del código (va antes o después).
- **Cancelar** (`PUT /horas-extra/:id/cancelar`, `canDirigirEquipo`): el jefe cancela la que pidió mientras siga pendiente;
  la de otro responde 404 y la ya resuelta 409 (las aprobadas las cancela el director).
- **Rechazar exige motivo** (servicio y `rechazarHoraExtraSchema`).
- Frontend: filtros en el enlace, franja de estados (Ctrl+clic para varios), gráficos SVG plegables (clic en un día filtra),
  tabla agrupada con "Cargar más", panel lateral del empleado, tarjetas en tablet (< 1000 px) y tokens `--hx-*` claro y
  oscuro (`src/styles/asiste-ui/horas-extra.css`). "Por aprobar y mi equipo" reutiliza `HorasExtra.jsx` incrustado.
- Las solicitudes pendientes todavía no tienen tramos guardados (se clasifican al aprobar): la vista lo dice en vez de
  mostrarlos. 698 tests.

## §171 Hora extra a medias: mínimo de 35 minutos por hora (2026-12-22)

Pedido del usuario: una hora extra aprobada que se cumplió en parte se paga **por horas enteras**. Cada hora completa
se paga; de la hora que quedó a medias, si la persona estuvo **35 minutos o más** se paga la hora entera, y con 34 o
menos esa hora no se paga. Nunca se paga más de lo aprobado.

| Aprobado | Estuvo | Se paga | Estado |
|---|---|---|---|
| 1 h | 35 min | 1 h | Cumplida |
| 1 h | 34 min | 0 | No cumplida |
| 2 h | 1 h 40 min | 2 h | Cumplida |
| 2 h | 1 h 20 min | 1 h | Parcial |

- Dominio: `cumplimientoHoraExtra.minutosPagables` y `evaluarCumplimiento(..., { minimoMinutos })`, que devuelve además
  `minutos_pagados`, `pagado_hasta` (la parte pagada se clasifica en tramos desde que llegó hasta ahí) y
  `ultimo_origen`. `minutos_cumplidos` sigue siendo lo que estuvo de verdad.
- Parámetro `minutos_minimos_hora_extra` = 35 (migración **130**, idempotente; sin ella el código usa 35, así que no
  importa el orden con el código).
- **El detalle se ve aunque no se pague:** la vista, el panel y la pantalla de aprobación muestran lo que estuvo, lo que
  se paga y el último registro con su origen (molinete, AsisLock, portal, intranet o ajuste del jefe). El origen sale
  de la última marcación del molinete si es la más tarde, o del `origen` del último evento de la jornada.
- No aplica a los domingos y festivos de la malla (se pagan por lo trabajado del turno, §125).
- El Excel no cambia de hojas ni columnas; sus valores siguen la regla. En la BD local, diciembre pasó de 47,51 h a
  47,5 h. 703 tests.

### §170.1 Columna "Recargo" en Horas por clase (2026-12-22)

La tabla "Horas por clase" de la vista suma la columna **Recargo**: el % que se suma a la hora ordinaria por clase y,
debajo, con cuánto se paga, tal cual la tarifa vigente (`infoTarifa().recargo`, migración 128). Hoy: RN 35 %, HED 25 %
(se paga al 125 %), HEN 75 % (175 %), D-F 90 % (festivo 190 % · domingo de la malla 90 %), HED-F 115 % (215 %). La
columna "%" pasa a llamarse "% horas" (parte de las horas del filtro). La ven todos los roles: son porcentajes de ley,
no dinero. Sin migración; 704 tests.

## §172 Domingo de la malla al 190 %, como Formulas.xlsx (2026-12-22)

Prueba contra la hoja `LIQUIDACION ` de `Formulas.xlsx` con personas reales de diciembre (BD local): valor hora
(sueldo / 210), HED × 1,25, festivo × 1,90 y HED-F × 2,15 cuadraban peso a peso; solo el domingo de la malla con
descanso difería, porque el sistema pagaba solo el recargo (90 %) y el Excel liquida todo D-F con la hora + el recargo
(190 %). El usuario pidió dejarlo como el Excel.

- Migración **131**: `recargo_tarifa.domingo_paga_hora = 1` en todas las vigencias (julio 2027: 200 %). Va después de
  la 128, idempotente, no depende del código. `TARIFA_POR_DEFECTO.domingo_paga_hora` pasa a 1.
- Con esto Johan Mendoza (8 h domingo 6-dic) da $139.333,33 y Magerly Herrera (7 h) $110.890,65, igual que el Excel.
- Normativa: el recargo dominical/festivo es el mínimo legal (CST art. 179, Ley 2466/2025: 80 % jul-2025, 90 % jul-2026,
  100 % jul-2027) "sin perjuicio del salario ordinario". Pagar también la hora del domingo que ya cubre el sueldo es
  más favorable al trabajador, permitido pero no obligatorio. Confirmar con el asesor laboral o el contador.
- La columna Recargo de "Horas por clase" muestra D-F 90 % "se paga al 190 %" cuando festivo y domingo coinciden.

## 173. Recargo nocturno del turno y noche en domingos y festivos (2026-12-23, migración 132)

Plan en `claude/plan recargo nocturno.md`. Decisiones del usuario (2026-12-23):
- D1: el recargo nocturno (35 %) del turno ordinario se paga por lo trabajado (entrada → último registro, AsisLock o
  molinete) dentro del turno, sin pasar de lo programado en la malla. Quien sale a las 21:00 de un turno hasta las 22:00
  cobra hasta las 21:00. Solo cuenta si el día se cumplió o fue parcial (como el domingo, §125).
- D2: recargos sumados. La noche de un domingo (caso 3) o festivo dentro del turno se paga 190 % + 35 % = 225 %: el
  dominical sigue igual y el RN sale como día de turno nocturno aparte.
- D3: clase nueva **HEN-F**, extra nocturna dominical o festiva = 100 + 75 + 90 = 265 % (`factoresDe`, julio 2027: 275 %).
  Es la noche de una hora extra de domingo o festivo fuera del turno y la noche del domingo sin descanso (caso 1 de
  §160, que antes iba todo al 215 %).
- D5: desde el 1-dic-2026, parámetro `recargo_nocturno_desde`. Antes de esa fecha todo sale como antes. Diciembre se
  recalcula al consultarlo porque el RN del turno no se guarda: se calcula al vuelo, como los domingos.

Implementación:
- Dominio `recargoNocturnoTurno.js`: `minutosNocturnosDelTurno` (turno ∩ presencia ∩ ventana nocturna vigente en la
  fecha; el turno que cruza la medianoche cuenta completo; el almuerzo sale primero de la parte diurna; la noche de una
  hora extra aprobada dentro del turno en día ordinario no se cuenta dos veces) y `partirExtraDominical`.
- `clasificarHoraExtra({ nocheFestiva })`: en domingo o festivo, el minuto de noche fuera del turno es HEN-F.
  `horaExtraService.calcularTramos` la activa desde el parámetro.
- `reporteHorasExtraRepository.turnosNocturnos` (turnos que cruzan la medianoche, terminan después del inicio de la
  noche o empiezan antes de su fin) y `reporteHorasExtraService.turnosNocturnosDelMes`. `domingosDelMes` parte el domingo
  sin descanso en HED-F y HEN-F. Los ítems de la vista llevan `tipo: 'turno'` y estado `turno_nocturno`.
- `CLASES` suma `extras_nocturnas_dominicales_festivas` al final.
- Vista (§170):
  - fila y columna HEN-F;
  - filtro Tipo "Turno nocturno" y chip de estado "Recargo nocturno";
  - en el panel, los días de turno nocturno agrupados por semana.
- Excel (regla de §169, nada se mueve):
  - "Horas extra": al final, "Extra nocturna dom/fest (h)", "Extra nocturna dom/fest ($)" (con dinero) y "RN de turno
    (h)". "Total horas" y "Total $" ya incluyen la HEN-F.
  - Hoja nueva "Recargo nocturno": un día por fila, con turno, franja nocturna, llegada, último registro y su origen,
    nocturnas programadas y pagadas.
  - "Domingos y festivos": "Extra nocturna dom/fest (h)" al final.
  - "Resumen": dos filas al final.
- Para la liquidación de `Formulas.xlsx`: "HORAS RECARGO NOCTURNO ROTATIVO" ← "Recargo nocturno (h)", que ya trae el
  del turno. La HEN-F no tiene columna en el Excel de nómina: hay que agregarla con `=((W*(0,75+0,9))+W)*X` o sumarla a
  mano.
- `scripts/reclasificarNocheFestiva.js [--aplicar]`: las horas extra ya guardadas desde el parámetro con noche de
  domingo o festivo pasan esa noche de HED-F a HEN-F. Solo mueve minutos, así que se conservan el total y los ajustes
  del aprobador. Se puede correr varias veces.

Cuadre en local (diciembre), Angélica Sandoval, VH $10.585,71:
- RN 1-4 dic, 14-22 h: 12 h × 0,35 = $44.460.
- Domingo 6-dic, sin descanso: 10,5 h HED-F ($238.972,50) + 1 h HEN-F (×2,65 = $28.052,14). Antes eran 11,5 h HED-F
  ($261.731,79).

Despliegue: **132 antes del código** (el código guarda tramos con la clase nueva), luego backend y frontend juntos y
después `node scripts/reclasificarNocheFestiva.js` (revisar) y `--aplicar`. En local quedó aplicada la 132 y
reclasificada la #170 (domingo 20-dic, 18-20 h: 1 h HED-F + 1 h HEN-F).

Pendiente:
- Cuadrar con nómina 2-3 filas reales de "recargo nocturno rotativo" (D4).
- No se parte la noche de un turno que cruza a un día festivo (las horas después de la medianoche siguen como RN del
  día del turno).
- La hoja "Recargo nocturno" no trae el valor en pesos: está en "Horas extra".

### 173.1 Pendientes de la vista que pidió el usuario (2026-12-23, sin hacer)

- **Total junto a los tramos.** En la línea de una hora extra con más de un tramo (p. ej. dom 13-dic 16:30–19:30:
  "HED-F 2 h 30 min · HEN-F 30 min"), mostrar también el total ("= 3 h"). Va en la tabla (`TablaHx`) y en el panel
  (`PanelEmpleadoHx`). El usuario leyó solo el primer tramo y pensó que se pagaban 2 h 30 min.
- **Texto "Aprobó y dejó los tramos".** Se ofreció cambiarlo por "Aprobó" o "Aprobó y clasificó las horas"; el usuario
  no ha decidido. El sistema no guarda si el aprobador cambió los tramos o los dejó como los calculó.
- **Corrección de la #133 en producción** (Laura Alejandra Acero, dom 13-dic): se aprobó como 16:30–14:00 (21,5 h, la
  franja invertida) y se corrigió por SQL el 2026-12-23 a 16:30–19:30 (180 min, HED-F 150 + HEN-F 30). La traza sigue
  diciendo que Nelson Acero aprobó y dejó esos tramos: no registra la corrección.

## 174. Excepción: coordinadores con más de un centro de costo (2026-12-23)

**Pedido:** Valentina Barreto (2411114 CBAM WHATSAPP) y Jerson Limas (2411113 CBAM WEB CALL BACK) son coordinadores de
MOVIL con Mayra Barbosa de jefe y comparten la operación de los dos centros, pero cada ficha tiene uno solo. Con §101
Jerson no veía a Oscar Torres (agente de Valentina, CBAM WHATSAPP). Excepción única para los dos: ven la totalidad
del personal de los dos centros y piden novedades de asistencia por cualquiera de ellos.

- **Migración 133:** tabla `coordinador_centro_costo_extra (users_company_id, centro_costo_id)`. Las filas llevan cédulas:
  `Descargas/133b_coordinadores_cbam_whatsapp_web_call_back.sql` (los dos coordinadores × los dos centros, por código).
  Sin filas, todo sigue como en §101. **Va ANTES del código** (la consulta del alcance nombra la tabla), idempotente.
- **Alcance** (`equipoService.consultaExtraDe` → `alcanceCoordinador`): `centroCostoIds` = su centro + los extra. Lo usan
  `restoDeSuCentro` y `rosterDeConsulta` (`empleadoRepo.findActivosPorCentroCosto` acepta varios), así que cambian a la
  vez Equipo hoy, el Histórico, Horarios de consulta y Descargar malla (§146, §152), Horas extra (§147), Turnos y
  libres → Mi centro de costo (§147) y la consulta de una persona (`assertEmpleadoEnArbol`). El filtro dice
  "CBAM WHATSAPP + CBAM WEB CALL BACK".
- **Novedades de asistencia:** `CENTRO_DEL_SOLICITANTE` (`equipoRepository`) une su centro con los extra; siguen las reglas
  de §86/§87 (no él mismo, no a quien gestiona, backoffice solo si es de backoffice). Aprueba el jefe de cada persona.
- **Novedades de RRHH y pasivo vacacional del equipo** (§56, §58.6), que salen de su árbol: solo para quien tiene centros
  extra, suman al personal activo de todos sus centros (`equipoService.idsDeSusCentrosExtra`). A los demás
  coordinadores no les cambia nada.
- **Sigue siendo consulta** fuera de su equipo: horarios, mallas, horas extra y correcciones exigen `assertEmpleadoACargo`.
- Probado en local con Valentina y los dos centros: Equipo 35 → 45 personas (WEB CALL BACK 6 → 16), solicitables 34 → 42,
  novedades de RRHH 11 → 27, pasivo 24 → 45; una persona de WEB CALL BACK de otro coordinador pasa `assertEmpleadoEnArbol`.
  724 tests.

**Despliegue:** 133 y 133b en producción, después el backend (pull + `pm2 restart gestor-backend`). Sin cambios de
frontend. Para sumar otro caso: una fila por coordinador y centro en `coordinador_centro_costo_extra`.

### 174.1 Misma excepción para HOGAR: CBAH WHATSAPP y CBAH TIENDA (2026-12-23)

Angélica Sandoval (2411112 CBAH WHATSAPP) y José Armando Ramírez (2411131 CBAH TIENDA), coordinadores de HOGAR con
Mayra Barbosa, ven la totalidad del personal de los tres centros que comparten —2411112 CBAH WHATSAPP, 2411131 CBAH
TIENDA y 2411111 CBAH WEB CALL BACK— y piden novedades por cualquiera de ellos. Solo datos (con cédulas, no se versionan;
requieren la 133): `Descargas/133c_coordinadores_cbah_whatsapp_tienda.sql` (WHATSAPP y TIENDA, 4 filas, corrida en
producción el 2026-12-23) y `Descargas/133d_coordinadores_cbah_web_call_back.sql` (WEB CALL BACK, deja 6 filas en total).
Sin código: el alcance se lee en cada petición. Probado en local.
