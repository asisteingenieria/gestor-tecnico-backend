const { novedadesPorFecha } = require('./novedadesAsistencia');

// Calendario de Mi jornada → Estadísticas (asistencia.md §120): por cada día del rango, el horario asignado,
// la novedad de RRHH que lo cubre (incapacidad, vacaciones, licencia…; solo tipo y fechas, sin diagnóstico) y
// las novedades de asistencia (cambio de turno, intercambio, libre) pendientes o aprobadas. Puro.
const aFecha = (v) => (v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10));
const hhmm = (t) => (t ? String(t).slice(0, 5) : null);

function armarCalendario({ desde, hasta, horarios = [], novedades = [], solicitudes = [] }) {
    const horarioDe = new Map(horarios.map((h) => [aFecha(h.fecha), h]));
    const novedadDe = novedadesPorFecha(novedades, desde, hasta);
    const solicitudesDe = new Map();
    for (const s of solicitudes) {
        const fecha = aFecha(s.fecha);
        if (!solicitudesDe.has(fecha)) solicitudesDe.set(fecha, []);
        solicitudesDe.get(fecha).push({
            tipo: s.tipo,
            estado: s.estado,
            es_descanso: Boolean(s.es_descanso),
            hora_entrada: s.es_descanso ? null : hhmm(s.hora_entrada),
            hora_salida: s.es_descanso ? null : hhmm(s.hora_salida)
        });
    }

    const dias = [];
    const d = new Date(`${desde}T00:00:00Z`);
    const fin = new Date(`${hasta}T00:00:00Z`);
    for (; d <= fin; d.setUTCDate(d.getUTCDate() + 1)) {
        const fecha = d.toISOString().slice(0, 10);
        const h = horarioDe.get(fecha);
        dias.push({
            fecha,
            horario: h ? {
                es_descanso: Boolean(h.es_descanso),
                es_libre: Boolean(h.es_libre),
                hora_entrada: h.es_descanso ? null : hhmm(h.hora_entrada),
                hora_salida: h.es_descanso ? null : hhmm(h.hora_salida),
                modalidad: h.modalidad ?? null,
                plantilla: h.plantilla ?? null
            } : null,
            novedad_rrhh: novedadDe.get(fecha) ?? null,
            novedades_asistencia: solicitudesDe.get(fecha) ?? []
        });
    }
    return dias;
}

module.exports = { armarCalendario };
