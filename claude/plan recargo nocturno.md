# Plan: recargo nocturno del turno y de domingos y festivos (2026-12-22; implementado el 2026-12-23, ver asistencia.md §173)

Continúa §169-§172 de `asistencia.md`. Hoy el sistema calcula bien lo que cubre (horas extra solicitadas, domingos y
festivos de la malla) y cuadra con `Formulas.xlsx`, pero **no saca de la malla ni de las marcaciones**:

1. El **recargo nocturno (RN 35 %) del turno ordinario**: horas trabajadas dentro del turno desde las 7 p. m.
   (`ventana_nocturna`, Ley 2466 desde el 25-dic-2025). Hoy solo sale RN si una hora extra solicitada cae dentro
   del turno y de noche. En el Excel de nómina va a mano en "HORAS RECARGO NOCTURNO ROTATIVO".
2. La **noche en domingos y festivos**: `clasificarHoraExtra` y el domingo de la malla pagan todo como diurno.
3. La clase **extra nocturna dominical/festiva (HEN-F)**, que no existe ni en el sistema ni en el Excel.

Caso de referencia (BD local): Angélica Sandoval, semana 30-nov → 6-dic, turno 14:00-22:00. Le faltan 15 h de RN
(≈ $55.575) y la hora 19:00-20:00 del domingo va como HED-F (215 %) en vez de HEN-F (265 %).

## 0. Decisiones que hay que confirmar con nómina o el contador ANTES de programar

| # | Pregunta | Propuesta |
|---|---|---|
| D1 | ¿El RN del turno se paga desde la **malla** (lo programado) o desde las **marcaciones** (lo trabajado)? | Lo trabajado, topado a lo programado: igual que el domingo (§125). Quien sale a las 21:00 no cobra 21-22. |
| D2 | Hora dominical o festiva nocturna **dentro del turno** | Recargos sumados: 90 % + 35 % → D-F se paga igual y se suma una línea RN. Festivo: 190 % + 35 % = 225 %; domingo de la malla: 190 % + 35 % (§172). |
| D3 | Hora extra nocturna en domingo o festivo | Clase nueva **HEN-F** = 100 + 75 + 90 = **265 %** (julio 2027: 275 %). |
| D4 | ¿Cómo liquida hoy el Excel el "recargo nocturno rotativo"? | Pedir 2-3 filas reales del mes para cuadrar el cálculo, como se hizo con §172. |
| D5 | ¿Desde qué mes rige? | Desde el 1 del mes en que se despliegue. No recalcular meses ya pagados. |

## 1. Reglas (dominio puro)

**`domain/asistencia/recargoNocturnoTurno.js` (nuevo)**: `minutosNocturnosDelTurno({ fecha, turno, entrada,
ultimoRegistro, ventanaNocturna, esDomingoOFestivo })`.
- Se cuenta por minutos, igual que `clasificarHoraExtra`. Se toma la intersección de tres cosas: el turno programado
  (sin el almuerzo), la presencia real (entrada → último registro, molinete o AsisLock) y la ventana nocturna
  vigente en la fecha.
- Cruce de medianoche: el turno de 22:00 a 06:00 cuenta completo. Si el día siguiente es festivo, ese tramo va con
  la regla del festivo.
- No cuenta los días de descanso, ni los que tienen novedad de RRHH (incapacidad, vacaciones…) ni las ausencias.
- El almuerzo programado se descuenta del final de la franja diurna. Si el almuerzo cae de noche, se descuenta de la
  noche. Hay que decidirlo con el ejemplo de D4.

**`clasificarHoraExtra`**: en domingo o festivo, si el minuto es de noche y está fuera del turno →
`extras_nocturnas_dominicales_festivas` (HEN-F). Dentro del turno → D-F más el RN aparte (D2).

**Domingo de la malla (`semanaMalla.domingosDetallados`)**: parte los minutos pagados en diurnos y nocturnos según la
ventana. El caso 1 (sin descanso) se paga HED-F de día y HEN-F de noche. El caso 3 se paga D-F más el RN de las horas
nocturnas.

**`reporteHorasExtra.CLASES`**: se agrega `extras_nocturnas_dominicales_festivas` al final, sin cambiar el orden de
las cinco que ya existen.

## 2. Datos (migración 132)

- `recargo_tarifa`: no necesita columnas nuevas. HEN-F = 1 + `pct_extra_nocturna` + `pct_dominical`, y RN =
  `pct_recargo_nocturno`.
- `hora_extra_tramo.clase`: si es un ENUM, se reescribe completo con la clase nueva (como los roles). Si es VARCHAR,
  no hay que tocar nada.
- **No se guarda el RN del turno**: se calcula al vuelo por mes, igual que los domingos (§125), dentro de la caché de
  60 s de la vista. Si pesa, se agrega un índice `jornada (fecha, users_company_id)`; ya existe uno parecido, hay que
  revisarlo.
- Idempotente y va ANTES del código (por el ENUM).

## 3. Servicio y repositorio

- `reporteHorasExtraRepository.turnosNocturnosDelMes({ desde, hasta })`: horario_asignado no de descanso cuyo turno
  toque la ventana nocturna, unido con la jornada del día (entrada y último registro, como `jornadasDe`).
- `reporteHorasExtraService.itemsDelMes` agrega items `tipo: 'turno'` (estado `rn_cumplido` / `rn_no_trabajado`), con
  `pagados: [{ clase: 'recargo_nocturno', minutos }]`.
- La vista (§170) los recibe igual que los domingos de la malla. El filtro "Tipo" pasa a: Solicitadas / Malla
  (domingos) / **Turno nocturno** / Todas.

## 4. Cómo se vería en la pantalla (vista Horas extra)

- **Mosaicos**: sin cambios. "Horas totales" y "Costo total" ya incluyen el RN del turno. Un mosaico pequeño nuevo,
  **"Recargo nocturno"**, con horas y, solo para financiera, el costo.
- **Horas por clase**: se agrega la fila **HEN-F · Extra nocturna dominical/festiva** con un color propio. La columna
  Recargo dice "RN 35 %" y "HEN-F 165 % · se paga al 265 %". Al pasar el mouse sobre la fila RN se ve el reparto:
  "De turno: 15 h · De horas extra: 2 h".
- **Horas por día**: las barras ya apilan por clase, así que el RN del turno aparece solo. Se marca la franja
  nocturna en el tooltip ("desde las 7 p. m.").
- **Tabla agrupada**: se agrega la columna **HEN-F**. RN deja de estar casi siempre vacía. En el detalle de la persona
  hay un tipo nuevo de línea:

  | Fecha | Franja | Tramos | Estado | Cumplimiento | Marcación |
  |---|---|---|---|---|---|
  | lun 30-nov | Turno 14:00-22:00 · noche 19:00-22:00 | RN 3 h | Recargo nocturno | 3 h de 3 h | Llegó 13:56 · último registro 22:16 (AsisLock) |
  | dom 6-dic | Turno 08:00-20:00 | HED-F 10,5 h · HEN-F 1 h | Domingo cumplido | 11,5 h de 11,5 h | … |

- **Panel lateral**: en la línea de tiempo, los días de turno nocturno van agrupados por semana ("Semana 30-nov:
  RN 15 h"), para que no se llene con una línea por día. Se despliegan al hacer clic.
- **Roles**: los mismos permisos de hoy. Workforce y los jefes ven las horas y no el dinero.

## 5. Cómo se vería en el Excel

Regla de §169: **las hojas y columnas que ya existen no se mueven ni se renombran.** Solo se agrega al final:

- Hoja **"Horas extra"** (una fila por persona): dos columnas al final, **"Extra nocturna dom/fest (h)"** y, con
  dinero, **"Extra nocturna dom/fest $"**. Las columnas RN ya existen y ahora traen también el RN del turno. Se agrega
  además **"RN de turno (h)"** como desglose informativo, para que nómina lo cruce con su columna "HORAS RECARGO
  NOCTURNO ROTATIVO".
- Hoja nueva **"Recargo nocturno"** (auditoría, una fila por persona y día): Cédula, Nombre, Campaña, Centro de costo,
  Fecha, Turno, Franja nocturna, Entrada, Último registro (con su origen), Minutos nocturnos programados, Minutos
  nocturnos trabajados, Horas RN pagadas y, solo con dinero, Valor.
- Hoja **"Domingos y festivos"**: dos columnas al final, "Extra nocturna dom/fest (h)" y "Recargo nocturno (h)".
  Además, los encabezados actuales "Dominical o festivo 90 % (h)" y "Extra dominical 115 % (h)" dicen el recargo y no
  lo que se paga (190 % / 215 %). Se dejan como están, por la regla de no tocar el Excel, salvo que nómina pida
  cambiarlos.
- **Resumen**: una fila más con las horas y el costo de RN de turno.

Con esto, la liquidación de `Formulas.xlsx` se alimenta así: NHED ← HED, NHEN ← HEN, D-F ← D-F, NHEDF ← HED-F, "HORAS
RECARGO NOCTURNO ROTATIVO" ← RN. HEN-F no tiene columna en el Excel de nómina: hay que pedirle a nómina que la agregue
con `=((W*(0,75+0,9))+W)*X` (265 %), o mientras tanto sumarla a mano.

## 6. Pruebas

- Dominio: turno 14-22 con salida a las 22:16 → 180 min RN; salida a las 21:00 → 120; turno 22-06 cruzando un
  festivo; domingo 08-20 en el caso 1 (10,5 h HED-F + 1 h HEN-F) y en el caso 3 (11,5 h D-F + 1 h RN); ventana antes
  del 25-dic-2025 (21:00); día con incapacidad → 0.
- Cuadre con `Formulas.xlsx` usando las filas de D4, persona por persona, como en §172.
- Rendimiento: diciembre completo de la BD local en menos de 1 s con la caché fría.

## 7. Orden y tamaño

1. Confirmar D1-D5 con nómina (sin código).
2. Dominio y tests (RN del turno, HEN-F, domingo partido).
3. Migración 132, repositorio y servicio, items de la vista.
4. Frontend: columna HEN-F, filtro Turno nocturno, líneas de turno, mosaico RN.
5. Excel: columnas al final y hoja "Recargo nocturno".
6. Cuadre con nómina y despliegue: primero la 132, luego el backend y el frontend juntos.

Aproximadamente dos sesiones de trabajo. El riesgo está en D1/D2 (definición de nómina) y en el volumen: son unas
400 personas × 30 días de turnos, que es el mismo orden que la vista actual.
