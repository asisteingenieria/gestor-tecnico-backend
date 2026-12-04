/**
 * Marcas de la grilla de Horarios de los jefes (asistencia.md §108): lo que le pasó a cada persona y día además de su
 * turno. Puro: sin E/S.
 *
 *   - Novedades de asistencia (§50, §86) pendientes o aprobadas: cambio de horario, intercambio entre dos personas
 *     (con quién y qué turno tomó) o libre, con el turno de antes y el nuevo.
 *   - Horas extra pendientes o aprobadas, con su franja, clase y motivo.
 */

const hhmm = (t) => (t ? String(t).slice(0, 5) : null);
const fechaIso = (f) => (f instanceof Date ? f.toISOString().slice(0, 10) : String(f).slice(0, 10));

const turno = ({ hora_entrada, hora_salida, es_descanso, plantilla }) => ({
    descanso: Boolean(es_descanso),
    entrada: es_descanso ? null : hhmm(hora_entrada),
    salida: es_descanso ? null : hhmm(hora_salida),
    plantilla: plantilla ?? null
});

/**
 * @param {Object} p
 * @param {Array}  p.diasSolicitud  días de solicitudes pendientes o aprobadas de las personas de la grilla:
 *                                  solicitud_cambio_turno_dia + { tipo, estado, motivo, empleado, plantilla }
 * @param {Array}  p.diasContraparte  todos los días de las solicitudes de intercambio (las dos personas), para nombrar
 *                                    al otro aunque no esté en la grilla
 * @param {Array}  p.horasExtra     hora_extra pendientes o aprobadas: { idhora_extra, users_company_id, fecha, hora_inicio,
 *                                  hora_fin, estado, motivo, minutos_estimados, minutos_aprobados }
 * @param {Array}  p.tramos         hora_extra_tramo: { idhora_extra, clase, minutos }
 * @returns {{ cambios: Array, horas_extra: Array }}
 */
function marcasHorario({ diasSolicitud = [], diasContraparte = [], horasExtra = [], tramos = [] }) {
    const cambios = diasSolicitud.map((d) => {
        const fecha = fechaIso(d.fecha);
        let con = null;
        if (d.tipo === 'intercambio') {
            const otro = diasContraparte.find((x) => x.solicitud_id === d.solicitud_id && fechaIso(x.fecha) === fecha
                && x.users_company_id !== d.users_company_id);
            if (otro) con = { users_company_id: otro.users_company_id, nombre: otro.empleado };
        }
        const tenia = d.anterior_hora_entrada != null || d.anterior_es_descanso != null;
        return {
            id: d.solicitud_id,
            tipo: d.tipo,
            estado: d.estado,
            users_company_id: d.users_company_id,
            fecha,
            nuevo: turno(d),
            anterior: tenia
                ? turno({ hora_entrada: d.anterior_hora_entrada, hora_salida: d.anterior_hora_salida, es_descanso: d.anterior_es_descanso, plantilla: d.anterior_plantilla })
                : null,
            con,
            motivo: d.motivo ?? null
        };
    });

    const porHora = new Map();
    for (const t of tramos) {
        if (!porHora.has(t.idhora_extra)) porHora.set(t.idhora_extra, []);
        porHora.get(t.idhora_extra).push({ clase: t.clase, minutos: Number(t.minutos) || 0 });
    }
    const horas_extra = horasExtra.map((h) => {
        const clases = porHora.get(h.idhora_extra) ?? [];
        const minutosTramos = clases.reduce((acc, c) => acc + c.minutos, 0);
        return {
            id: h.idhora_extra,
            users_company_id: h.users_company_id,
            fecha: fechaIso(h.fecha),
            estado: h.estado,
            hora_inicio: hhmm(h.hora_inicio),
            hora_fin: hhmm(h.hora_fin),
            minutos: Number(h.estado === 'aprobada' ? (h.minutos_aprobados ?? h.minutos_estimados) : h.minutos_estimados) || minutosTramos,
            clases,
            motivo: h.motivo ?? null
        };
    });
    return { cambios, horas_extra };
}

module.exports = { marcasHorario };
