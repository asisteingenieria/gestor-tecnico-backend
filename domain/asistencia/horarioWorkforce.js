// Reglas de los horarios que asigna y edita Workforce (claude/modulo recursoshumanos.md §67). Puro: sin E/S; `hoy`
// llega como parámetro ('AAAA-MM-DD' en hora de Bogotá).
//
// - Workforce asigna a cualquier empleado vigente, por campaña y centro de costo, a mano o con la malla en Excel.
// - Solo de hoy en adelante: un día que ya pasó tiene su jornada calculada contra el horario de ese día, y
//   cambiarlo dejaría la llegada tarde y las ausencias desalineadas (las correcciones de días pasados van por el
//   script de carga retroactiva, asistencia.md §76).
// - Turnos del mismo día (sin cruzar la medianoche), como la malla (§55).

const MAX_DIAS_CONSULTA = 31;
const MAX_DIAS_ASIGNACION = 62;
const MAX_EMPLEADOS_ASIGNACION = 1000;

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

/** Error de una asignación (rango, personas y turno), o null. */
function errorAsignacion({ empleados, desde, hasta, hoy, fechas, ...turno }) {
    if (!FECHA.test(desde || '') || !FECHA.test(hasta || '')) return 'Indica desde y hasta (AAAA-MM-DD)';
    if (hasta < desde) return 'La fecha final no puede ser anterior a la inicial';
    if (desde < hoy) return 'Solo se asignan horarios de hoy en adelante';
    if (diasEntre(desde, hasta) > MAX_DIAS_ASIGNACION) return `Asigna como máximo ${MAX_DIAS_ASIGNACION} días por vez`;
    if (!empleados?.length) return 'Elige al menos un empleado';
    if (empleados.length > MAX_EMPLEADOS_ASIGNACION) return `Asigna como máximo ${MAX_EMPLEADOS_ASIGNACION} empleados por vez`;
    if (fechas && fechas.length === 0) return 'Ningún día del rango cae en los días de la semana elegidos';
    return errorTurno(turno);
}

/** Un horario ya asignado se edita solo si es de hoy en adelante. */
const editable = (fecha, hoy) => String(fecha instanceof Date ? fecha.toISOString() : fecha).slice(0, 10) >= hoy;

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
    MAX_DIAS_CONSULTA, MAX_DIAS_ASIGNACION, MAX_EMPLEADOS_ASIGNACION,
    errorRangoConsulta, errorTurno, errorAsignacion, editable, valoresTurno
};
