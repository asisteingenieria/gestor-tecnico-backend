# Plan: refrescar un día desde el molinete

**Estado:** anotado el 2026-12-01, **sin implementar**. Contexto: `asistencia.md` §54 (molinete), §80 (intermediario)
y §97 (el caso que lo motivó).

## 1. El problema

Cuando corrigen una marcación en la base del molinete (ZKBioSecurity) **después** de que el Gestor ya la leyó, el
Gestor se queda con la versión vieja y no la vuelve a leer.

**Caso real (2026-12-01):** David López (TECNOLOGIA, jornada 7034). El molinete registró su primera marcación a las
8:20:36. Después la corrigieron en ZKBio a las 7:25:20, con aprobación del jefe de Tecnología. En la misma fila se
movieron `event_time`, `create_time` y `unique_key`. El Gestor siguió mostrando la entrada a las 8:20 y hubo que
corregirlo por SQL en dos tablas y recalcular (sección 7).

Hoy no se puede detectar sola una corrección así, por dos razones:

1. **El Gestor no ve la base del molinete.** En producción no alcanza la IP privada: el **intermediario** en el
   servidor del molinete (HADES, repo `gestor-backend-molinete`) lee ZKBio y empuja las marcaciones a
   `POST /api/integraciones/molinete/v1/marcaciones` (§80). El Gestor no puede ir a buscar a ZKBio.
2. **La corrección no deja rastro de "cambió hace poco".** En el caso de David corrieron hacia atrás todas las horas
   de la fila, incluidas `create_time` y `update_time`. El cursor del intermediario va por `create_time`, y la fila
   corregida quedó antes del cursor, así que nunca se reenvía.

Por eso el refresco debe ser **a pedido**: alguien lo pide para una persona y un día. No es automático.

## 2. La idea

En la trazabilidad del empleado, un botón **"Refrescar desde el molinete"**. Se corrige solo en ZKBio y el Gestor
rehace ese día de esa persona con lo que haya allá.

## 3. Flujo

1. **Pedir.** Un usuario autorizado pulsa el botón en la trazabilidad (persona + día). El Gestor guarda una solicitud
   `pendiente` en `molinete_refresco` y la pantalla muestra "Esperando al molinete…".
2. **Recoger.** El intermediario ya se conecta al Gestor cada pocos segundos. Ahora además consulta
   `GET /api/integraciones/molinete/v1/refrescos/pendientes`, con la misma API key y HTTPS que hoy. Se usa este
   modelo, y no que el Gestor llame al intermediario, porque el Gestor no alcanza HADES y HADES sí sale a internet.
3. **Leer y enviar.** Por cada solicitud, el intermediario lee de ZKBio **todas** las marcaciones de esa cédula ese
   día laboral (00:00–24:00 de Bogotá; mismos departamentos y lectores que hoy) y las envía completas a
   `POST /api/integraciones/molinete/v1/refrescos/:id`. Una lista vacía también vale: significa que se borraron en ZKBio.
4. **Rehacer el día en el Gestor,** en **una transacción**, con `SELECT … FOR UPDATE` sobre la jornada:
   1. Guardar la foto de **antes**: marcaciones y eventos del día.
   2. Reemplazar las filas de `molinete_marcacion` de esa persona ese día por las recibidas.
   3. Borrar de `jornada_evento` **solo** los eventos con `origen = 'molinete'` de esa jornada. Si la salida la puso el
      cierre nocturno a partir del molinete (`origen = 'sistema'`), también se rehace. No se tocan las correcciones
      manuales (`director`), AsisLock ni las horas extra aprobadas.
   4. Volver a pasar las marcaciones, en orden, por `domain/asistencia/molinete.decidirMarcacion`, las mismas reglas
      de siempre: primera marcación = entrada, cruces, salida en la ventana y hora extra aprobada.
   5. Si el día ya está cerrado, rehacer la salida del cierre (`cierreService`) con la última marcación.
   6. Recalcular totales (`calcularEstadoConDatos` + `construirTotales`) y guardar la foto de **después**.
   7. Marcar la solicitud `aplicada` y avisar por socket (`notificarCambioJornada`) para que las pantallas se refresquen.
5. **Ver el resultado.** La trazabilidad se recarga. En la solicitud queda quién la pidió, cuándo, y el antes y el
   después.

## 4. Cambios por repo

### Gestor (este repo), en las cuatro capas de asistencia

- **Migración** `molinete_refresco`: `idmolinete_refresco`, `users_company_id`, `fecha`, `estado`
  (`pendiente`/`aplicada`/`error`/`vencida`), `pedido_por_user_id`/`pedido_por_cuenta_id`, `pedido_en`, `aplicado_en`,
  `antes` JSON, `despues` JSON, `error`. Idempotente, con el patrón information_schema.
- **Dominio puro** (`domain/asistencia/molineteRefresco.js`): dadas las marcaciones del día, el horario, las horas
  extra y los parámetros, devuelve la lista de eventos que deben existir. Se reutiliza `decidirMarcacion` en un bucle.
  **Con tests:** corrección de hora, marcación agregada, marcación borrada, cambio de orden (un cruce pasa a ser el
  primero), día cerrado y día sin marcaciones.
- **Repositorios:** solicitudes, reemplazo de marcaciones del día y borrado de eventos `molinete` de una jornada.
- **Servicio:** `pedirRefresco` (permisos y límite de días), `pendientes` y `aplicarRefresco` (la transacción del punto 4).
- **Rutas:**
  - usuario: `POST /api/asistencia/molinete/refrescar` (persona + fecha) y `GET` del estado de la solicitud;
  - intermediario: `GET /refrescos/pendientes` y `POST /refrescos/:id` en `routes/integracionMolinete.js`.
- **Frontend:** botón en la sección "Marcaciones del molinete" de la trazabilidad, con confirmación ("Se rehará el
  día con lo que hay hoy en el molinete") y el estado de la solicitud. Solo para quien tenga permiso.

### Intermediario (`gestor-backend-molinete`, en HADES)

- En su ciclo, pedir las solicitudes pendientes.
- Consulta a ZKBio por cédula y día. Mismo filtro de departamentos y lectores; `last_name` = cédula; `event_time`
  en hora local convertido igual que hoy.
- Enviar el día completo y registrar el resultado en su log.
- Desplegarlo en HADES: se hace allá, no desde este repo.

## 5. Decisiones pendientes

| Decisión | Propuesta |
|---|---|
| Quién puede refrescar | `financiera` seguro; por decidir si también `workforce` y el jefe de la persona |
| Hasta cuántos días atrás | Solo el mes en curso, para no mover asistencia ya liquidada |
| Excepción a "`jornada_evento` es append-only" | Se permite rehacer **solo** los eventos que vinieron del molinete, desde el molinete, siempre con la foto de antes y después en `molinete_refresco` |
| Si el intermediario no responde | La solicitud pasa a `vencida` a los 10 minutos y la pantalla lo dice |
| Refrescos repetidos | Una solicitud pendiente por persona y día; pedir otra mientras tanto no duplica |

## 6. Esfuerzo y pruebas

- Gestor: 1 a 2 días, con los tests del dominio y la prueba de punta a punta.
- Intermediario: medio día, más el despliegue en HADES.
- Probar primero en local con los dos programas corriendo, como se hizo en §80.2. Repetir el caso de David: corregir
  la fila en un ZKBio de prueba, refrescar y ver una sola entrada a las 7:25:20 con su origen en el molinete.

## 7. Mientras tanto: la receta SQL

Sirve para el caso simple: el molinete cambió la hora de una marcación, sigue en el mismo día y no cambia el orden.

**Paso 1: encontrar la marcación que cambió.**

En el molinete (PostgreSQL):

```sql
SELECT event_time, create_time, unique_key, reader_name
FROM acc_transaction
WHERE last_name = 'CEDULA' AND event_time::date = 'AAAA-MM-DD'
ORDER BY event_time;
```

En el Gestor (MySQL, en UTC; Colombia = UTC −5):

```sql
SELECT idmolinete_marcacion, unique_key, DATE_SUB(ocurrido_en, INTERVAL 5 HOUR) AS hora_colombia,
       lector, accion, jornada_id
FROM molinete_marcacion
WHERE cedula = 'CEDULA'
  AND ocurrido_en >= DATE_ADD('AAAA-MM-DD', INTERVAL 5 HOUR)
  AND ocurrido_en <  DATE_ADD(DATE_ADD('AAAA-MM-DD', INTERVAL 1 DAY), INTERVAL 5 HOUR)
ORDER BY ocurrido_en;
```

La marcación corregida es la que tiene una `unique_key` distinta en cada lado. Del Gestor se toma `hora_colombia`
(la mala) y del molinete `event_time`, `create_time` y `unique_key` (las buenas).

**Paso 2: corregir en el Gestor (Workbench).** Se llena solo el bloque de datos.

```sql
SET @cedula      := 'CEDULA';
SET @hora_mala   := 'AAAA-MM-DD HH:MM:SS';      -- hora_colombia del Gestor
SET @event_time  := 'AAAA-MM-DD HH:MM:SS';      -- event_time del molinete
SET @create_time := 'AAAA-MM-DD HH:MM:SS.mmm';  -- create_time del molinete
SET @unique_key  := '...';                      -- unique_key del molinete

SET SQL_SAFE_UPDATES = 0;
SET @viejo_utc    := DATE_ADD(@hora_mala,   INTERVAL 5 HOUR);
SET @nuevo_utc    := DATE_ADD(@event_time,  INTERVAL 5 HOUR);
SET @registro_utc := DATE_ADD(@create_time, INTERVAL 5 HOUR);
SET @id := NULL; SET @jornada := NULL; SET @accion := NULL;

START TRANSACTION;
SELECT idmolinete_marcacion, jornada_id, accion INTO @id, @jornada, @accion
FROM molinete_marcacion WHERE cedula = @cedula AND ocurrido_en = @viejo_utc LIMIT 1;
SELECT @id AS marcacion, @jornada AS jornada, @accion AS accion;   -- NULL → ROLLBACK

UPDATE molinete_marcacion
SET unique_key = @unique_key, ocurrido_en = @nuevo_utc, registrado_en_origen = @registro_utc
WHERE idmolinete_marcacion = @id;                                  -- debe ser 1 fila

UPDATE jornada_evento SET ocurrido_en = @nuevo_utc
WHERE jornada_id = @jornada AND origen = 'molinete' AND ocurrido_en = @viejo_utc;
-- 1 fila si accion es entrada/salida/entrada_extra/fin_extra; 0 si es cruce (está bien)

SELECT idjornada_evento, tipo, DATE_SUB(ocurrido_en, INTERVAL 5 HOUR) AS hora_colombia, origen, nota
FROM jornada_evento WHERE jornada_id = @jornada ORDER BY ocurrido_en;
COMMIT;   -- o ROLLBACK
```

**Paso 3: recalcular el día en el servidor.**

```bash
cd /root/gestor-tecnico-backend
node scripts/recalcularJornadas.js --desde=AAAA-MM-DD --hasta=AAAA-MM-DD
```

**Cuándo no sirve la receta:**

- La corrección cambia el orden: por ejemplo, un cruce queda antes de la primera marcación, o la salida antes de
  otro paso.
- La hora corregida cae en otro día.
- Antes se usó `scripts/corregirEntradaJornada.js` en esa jornada: primero hay que borrar la entrada con
  `origen = 'director'` que dejó el script.

Estos casos son justamente los que resuelve el refresco.
