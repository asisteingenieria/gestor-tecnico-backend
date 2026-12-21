// Reglas de los horarios que asigna y edita Workforce (claude/modulo recursoshumanos.md §67). Puro: sin E/S; `hoy`
// llega como parámetro ('AAAA-MM-DD' en hora de Bogotá).
//
// - Workforce asigna a cualquier empleado vigente, por campaña y centro de costo, a mano o con la malla en Excel.
// - Desde §78 también días pasados, hasta MAX_DIAS_ATRAS: Workforce pone al día la asistencia. Un día pasado que cambia
//   de horario se recalcula en la misma transacción (llegada, retraso, ausencia, descanso), y la respuesta trae la
//   verificación de cada día (`verificacionDia`). Los jefes siguen sin poder tocar días pasados (§55).
// - Turnos del mismo día (sin cruzar la medianoche), como la malla (§55).

const MAX_DIAS_CONSULTA = 31;
const MAX_DIAS_ASIGNACION = 62;
const MAX_EMPLEADOS_ASIGNACION = 1000;
/** Días hacia atrás que Workforce puede asignar, editar o cargar con la malla (§78). */
const MAX_DIAS_ATRAS = 62;
/**
 * Días pasados que se recalculan en un solo cargue (§78). Cada día toma unos 5 ms y va en una transacción: 8.000 son
 * unos 40 s, dentro del tiempo de espera de nginx. Una malla más grande se divide por centro de costo o por fechas.
 */
const MAX_DIAS_PASADOS_POR_CARGUE = 8000;

/** Error si hay demasiados días pasados para un cargue, o null. */
function errorDiasPasados(cantidad) {
    if (cantidad <= MAX_DIAS_PASADOS_POR_CARGUE) return null;
    const miles = (n) => n.toLocaleString('es-CO');
    return `Hay ${miles(cantidad)} días pasados por recalcular y el máximo por cargue es ${miles(MAX_DIAS_PASADOS_POR_CARGUE)}. `
        + 'Divide el cargue por campaña, centro de costo o menos días.';
}

const FECHA = /^\d{4}-\d{2}-\d{2}$/;
const HORA = /^([01]\d|2[0-3]):([0-5]\d)(:[0-5]\d)?$/;

const diasEntre = (desde, hasta) => Math.round((Date.parse(`${hasta}T00:00:00Z`) - Date.parse(`${desde}T00:00:00Z`)) / 86400000) + 1;
const minutos = (h) => { const [hh, mm] = String(h).split(':').map(Number); return hh * 60 + mm; };
/** 'HH:MM' o 'HH:MM:SS' → 'HH:MM:SS'. */
const horaCompleta = (h) => (String(h).length === 5 ? `${h}:00` : String(h));

/** Error del rango de la vista (máximo un mes), o null. */
function errorRangoConsulta(desde, hasta) {
    if (!FECHA.test(desde || '') || !FECHA.test(hasta || '')) return 'Indica desde y hasta (AAAA-MM-DD)';
    if (hasta < desde) return 'La fecha final no puede ser anterior a la inicial';
    if (diasEntre(desde, hasta) > MAX_DIAS_CONSULTA) return `Consulta como máximo ${MAX_DIAS_CONSULTA} días`;
    return null;
}

/** Error del turno (entrada, salida y almuerzo), o null. Un descanso no lleva horas. */
function errorTurno({ esDescanso, horaEntrada, horaSalida, minutosAlmuerzo }) {
    if (esDescanso) return null;
    if (!HORA.test(horaEntrada || '') || !HORA.test(horaSalida || '')) return 'Indica la hora de entrada y de salida (HH:MM)';
    const duracion = minutos(horaSalida) - minutos(horaEntrada);
    if (duracion <= 0) return 'La salida debe ser después de la entrada: los turnos que cruzan la medianoche no se pueden asignar';
    const almuerzo = Number(minutosAlmuerzo ?? 0);
    if (!Number.isInteger(almuerzo) || almuerzo < 0 || almuerzo > 180) return 'El almuerzo va en minutos, entre 0 y 180';
    if (almuerzo >= duracion) return 'El almuerzo no puede durar lo mismo o más que el turno';
    return null;
}

const fechaTexto = (iso) => iso.split('-').reverse().join('/');

/**
 * Error de una asignación (rango, personas y turno), o null. `desdeMinimo`: el primer día que se puede tocar (hoy menos
 * MAX_DIAS_ATRAS, §78); sin él, de hoy en adelante.
 */
function errorAsignacion({ empleados, desde, hasta, hoy, desdeMinimo = hoy, fechas, ...turno }) {
    if (!FECHA.test(desde || '') || !FECHA.test(hasta || '')) return 'Indica desde y hasta (AAAA-MM-DD)';
    if (hasta < desde) return 'La fecha final no puede ser anterior a la inicial';
    if (desde < desdeMinimo) {
        return desdeMinimo === hoy ? 'Solo se asignan horarios de hoy en adelante'
            : `Solo se asignan horarios desde el ${fechaTexto(desdeMinimo)} (${MAX_DIAS_ATRAS} días atrás)`;
    }
    if (diasEntre(desde, hasta) > MAX_DIAS_ASIGNACION) return `Asigna como máximo ${MAX_DIAS_ASIGNACION} días por vez`;
    if (!empleados?.length) return 'Elige al menos un empleado';
    if (empleados.length > MAX_EMPLEADOS_ASIGNACION) return `Asigna como máximo ${MAX_EMPLEADOS_ASIGNACION} empleados por vez`;
    if (fechas && fechas.length === 0) return 'Ningún día del rango cae en los días de la semana elegidos';
    return errorTurno(turno);
}

/** Un horario ya asignado se edita si es de `desdeMinimo` en adelante (hoy, o hoy menos MAX_DIAS_ATRAS para Workforce). */
const editable = (fecha, desdeMinimo) => String(fecha instanceof Date ? fecha.toISOString() : fecha).slice(0, 10) >= desdeMinimo;

// --- Verificación de los días pasados recalculados (§78) ---------------------------------------------------------

/** Lo que importa de una jornada para comparar antes y después. */
function fotoJornada(j) {
    if (!j) return null;
    return {
        estado: j.estado,
        con_horario: j.horario_asignado_id != null,
        minutos_tarde: Number(j.minutos_tarde) || 0,
        segundos_tarde: j.segundos_tarde == null ? null : Number(j.segundos_tarde),
        hora_entrada_real: j.hora_entrada_real ?? null,
        hora_salida_real: j.hora_salida_real ?? null,
        minutos_trabajados: Number(j.minutos_trabajados) || 0
    };
}

const ABIERTAS = ['en_curso', 'en_pausa'];

/**
 * Resultado de un día después de recalcularlo:
 *   descanso | trabajo_en_descanso | novedad (ausente con novedad de RRHH ese día) | ausente | tarde | puntual |
 *   abierta (hoy, todavía en turno) | sin_jornada (hoy, aún no llega) | sin_horario
 */
function resultadoDia({ horario, despues, novedad = null }) {
    if (!horario) return 'sin_horario';
    if (horario.es_descanso) return despues && despues.estado !== 'ausente' ? 'trabajo_en_descanso' : 'descanso';
    if (!despues) return novedad ? 'novedad' : 'sin_jornada';
    if (despues.estado === 'ausente') return novedad ? 'novedad' : 'ausente';
    if (ABIERTAS.includes(despues.estado)) return 'abierta';
    return Number(despues.minutos_tarde) > 0 ? 'tarde' : 'puntual';
}

/** Si el recálculo cambió algo que se ve: el estado, el retraso o si quedó enlazada al horario. */
function cambioJornada(antes, despues) {
    const a = fotoJornada(antes);
    const d = fotoJornada(despues);
    if (!a || !d) return Boolean(a) !== Boolean(d);
    return a.estado !== d.estado || a.minutos_tarde !== d.minutos_tarde || a.segundos_tarde !== d.segundos_tarde
        || a.con_horario !== d.con_horario || a.minutos_trabajados !== d.minutos_trabajados;
}

/** Fila de la verificación de un día recalculado. `novedad`: nombre del tipo de novedad de RRHH de ese día o null. */
function verificacionDia({ empleado, fecha, horario, antes, despues, novedad = null }) {
    return {
        users_company_id: empleado.users_company_id,
        nombre: empleado.nombre_propio ?? null,
        cedula: empleado.numero_identificacion ?? null,
        campania: empleado.campania ?? null,
        centro_costo: empleado.centro_costo ?? null,
        fecha,
        horario: horario
            ? { es_descanso: Boolean(horario.es_descanso), hora_entrada: horario.hora_entrada, hora_salida: horario.hora_salida }
            : null,
        novedad,
        antes: fotoJornada(antes),
        despues: fotoJornada(despues),
        resultado: resultadoDia({ horario, despues, novedad }),
        cambio: cambioJornada(antes, despues)
    };
}

const RESULTADOS = ['puntual', 'tarde', 'ausente', 'novedad', 'descanso', 'trabajo_en_descanso', 'abierta', 'sin_jornada', 'sin_horario'];

/** Totales por resultado, días, personas y días que cambiaron. */
function resumenVerificacion(filas) {
    const resumen = Object.fromEntries(RESULTADOS.map((r) => [r, 0]));
    for (const f of filas) resumen[f.resultado] = (resumen[f.resultado] || 0) + 1;
    resumen.dias = filas.length;
    resumen.personas = new Set(filas.map((f) => f.users_company_id)).size;
    resumen.cambiaron = filas.filter((f) => f.cambio).length;
    if (filas.length) {
        const fechas = filas.map((f) => f.fecha).sort();
        resumen.desde = fechas[0];
        resumen.hasta = fechas[fechas.length - 1];
    }
    return resumen;
}

// Lo que más hay que revisar va primero: ausentes, tarde, trabajo en descanso; dentro, los que cambiaron.
const PRIORIDAD = { ausente: 0, tarde: 1, trabajo_en_descanso: 2, sin_horario: 3, sin_jornada: 4, abierta: 5, novedad: 6, puntual: 7, descanso: 8 };
function ordenarVerificacion(filas) {
    return [...filas].sort((a, b) => (PRIORIDAD[a.resultado] ?? 9) - (PRIORIDAD[b.resultado] ?? 9)
        || Number(b.cambio) - Number(a.cambio)
        || String(a.nombre || '').localeCompare(String(b.nombre || '')) || a.fecha.localeCompare(b.fecha));
}

/** Tipo de novedad de RRHH vigente de una persona en una fecha, de las filas de novedadEquipoRepository.vigentesDe. */
function novedadDelDia(novedades, usersCompanyId, fecha) {
    const iso = (v) => String(v instanceof Date ? v.toISOString() : v).slice(0, 10);
    const n = novedades.find((x) => Number(x.users_company_id) === Number(usersCompanyId) && iso(x.fecha_inicial) <= fecha && iso(x.fecha_final) >= fecha);
    return n ? n.tipo : null;
}

/** Valores del turno para guardar: el descanso va con 00:00 y sin almuerzo, como la malla y los libres. */
function valoresTurno({ esDescanso, horaEntrada, horaSalida, minutosAlmuerzo }) {
    if (esDescanso) return { esDescanso: true, horaEntrada: '00:00:00', horaSalida: '00:00:00', minutosAlmuerzo: 0 };
    return { esDescanso: false, horaEntrada: horaCompleta(horaEntrada), horaSalida: horaCompleta(horaSalida), minutosAlmuerzo: Number(minutosAlmuerzo ?? 0) };
}

/**
 * Quién no tiene horario en el rango (recursoshumanos §70): por campaña, por centro de costo dentro de cada campaña,
 * y las personas con al menos un día sin horario. `conteos` = [{ users_company_id, dias }] con los días que sí
 * tienen horario (turno, descanso o libre); `totalDias` = días del rango.
 */
function coberturaHorarios(empleados, conteos, totalDias) {
    const conHorario = new Map(conteos.map((c) => [Number(c.users_company_id), Number(c.dias)]));
    const campanias = new Map();
    const personas = [];
    const sumar = (g, faltan) => {
        g.empleados += 1;
        if (faltan > 0) { g.sin_horario += 1; g.dias_sin_horario += faltan; }
        if (faltan === totalDias) g.sin_ningun_horario += 1;
    };
    const nuevo = (extra) => ({ ...extra, empleados: 0, sin_horario: 0, sin_ningun_horario: 0, dias_sin_horario: 0 });
    const totales = nuevo({ dias: totalDias });
    for (const e of empleados) {
        const dias = Math.min(conHorario.get(Number(e.users_company_id)) || 0, totalDias);
        const faltan = totalDias - dias;
        const kc = e.idcampania ?? 'sin';
        if (!campanias.has(kc)) campanias.set(kc, nuevo({ idcampania: e.idcampania ?? null, campania: e.campania || 'Sin campaña', centros: new Map() }));
        const c = campanias.get(kc);
        const kcc = e.centro_costo_id ?? 'sin';
        if (!c.centros.has(kcc)) c.centros.set(kcc, nuevo({ centro_costo_id: e.centro_costo_id ?? null, centro_costo: e.centro_costo || 'Sin centro de costo' }));
        sumar(totales, faltan);
        sumar(c, faltan);
        sumar(c.centros.get(kcc), faltan);
        if (faltan > 0) {
            personas.push({
                users_company_id: e.users_company_id, nombre_propio: e.nombre_propio, numero_identificacion: e.numero_identificacion,
                cargo: e.cargo, idcampania: e.idcampania ?? null, campania: e.campania || 'Sin campaña',
                centro_costo_id: e.centro_costo_id ?? null, centro_costo: e.centro_costo || 'Sin centro de costo',
                dias_con_horario: dias, dias_sin_horario: faltan,
                gestor_nombre: e.gestor_nombre ?? null, gestor_cedula: e.gestor_cedula ?? null,
                gestor_cargo: e.gestor_cargo ?? null, gestor_vigente: e.gestor_id == null ? null : Boolean(Number(e.gestor_vigente))
            });
        }
    }
    const porNombre = (a, b) => String(a).localeCompare(String(b));
    return {
        totales,
        campanias: [...campanias.values()]
            .map((c) => ({ ...c, centros: [...c.centros.values()].sort((a, b) => porNombre(a.centro_costo, b.centro_costo)) }))
            .sort((a, b) => porNombre(a.campania, b.campania)),
        personas: personas.sort((a, b) => b.dias_sin_horario - a.dias_sin_horario || porNombre(a.campania, b.campania)
            || porNombre(a.centro_costo, b.centro_costo) || porNombre(a.nombre_propio || '', b.nombre_propio || ''))
    };
}

/**
 * Días cubiertos (asistencia.md §161): los que tienen horario más los que caen en una novedad de RRHH (vacaciones,
 * incapacidad, licencia…), que no necesitan horario. Una fila por persona y fecha del rango, sin repetir.
 * `conHorario`: { users_company_id, fecha }; `novedadesRrhh`: { users_company_id, fecha_inicial, fecha_final }.
 */
function diasCubiertos(conHorario, novedadesRrhh, fechas) {
    const clave = (f) => (f instanceof Date ? f.toISOString().slice(0, 10) : String(f).slice(0, 10));
    const vistos = new Set();
    const salida = [];
    const agregar = (id, fecha) => {
        const k = `${Number(id)}|${fecha}`;
        if (vistos.has(k)) return;
        vistos.add(k);
        salida.push({ users_company_id: Number(id), fecha });
    };
    for (const h of conHorario) agregar(h.users_company_id, clave(h.fecha));
    for (const n of novedadesRrhh) {
        const desde = clave(n.fecha_inicial);
        const hasta = clave(n.fecha_final ?? n.fecha_inicial);
        for (const f of fechas) if (f >= desde && f <= hasta) agregar(n.users_company_id, f);
    }
    return salida;
}

/**
 * Fechas del rango sin horario de cada persona (asistencia.md §132), para el Excel de "¿Quién no tiene horario?".
 * `conHorario`: filas { users_company_id, fecha 'AAAA-MM-DD' } de los días que sí tienen horario.
 * Devuelve las personas con `fechas_sin_horario` (en orden).
 */
function conFechasSinHorario(personas, fechas, conHorario) {
    const dias = new Map();
    for (const f of conHorario) {
        const id = Number(f.users_company_id);
        if (!dias.has(id)) dias.set(id, new Set());
        dias.get(id).add(String(f.fecha).slice(0, 10));
    }
    return personas.map((p) => {
        const tiene = dias.get(Number(p.users_company_id)) || new Set();
        return { ...p, fechas_sin_horario: fechas.filter((f) => !tiene.has(f)) };
    });
}

/**
 * Texto de "quién debe cargarle el horario" para el Excel (§132): el gestor de su asistencia —jefe de área, salvo
 * gestor_asistencia_id, Jefe de Backoffice o Director de Formación—, avisando si no tiene o ya no está vigente.
 */
function quienCargaHorario(p) {
    if (!p.gestor_nombre) return 'Sin jefe asignado';
    const cargo = p.gestor_cargo ? ` (${p.gestor_cargo})` : '';
    return p.gestor_vigente === false ? `${p.gestor_nombre} — retirado, revisar jefe` : `${p.gestor_nombre}${cargo}`;
}

module.exports = {
    coberturaHorarios,
    quienCargaHorario,
    conFechasSinHorario,
    diasCubiertos,
    MAX_DIAS_CONSULTA, MAX_DIAS_ASIGNACION, MAX_EMPLEADOS_ASIGNACION, MAX_DIAS_ATRAS, MAX_DIAS_PASADOS_POR_CARGUE, RESULTADOS, errorDiasPasados,
    errorRangoConsulta, errorTurno, errorAsignacion, editable, valoresTurno,
    fotoJornada, resultadoDia, cambioJornada, verificacionDia, resumenVerificacion, ordenarVerificacion, novedadDelDia
};
