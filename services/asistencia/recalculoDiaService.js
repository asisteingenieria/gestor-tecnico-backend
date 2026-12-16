// Rehace la jornada de un día después de que cambió su horario: una novedad de asistencia aprobada tarde (§103) o un
// horario de un día pasado que asigna Workforce (claude/modulo recursoshumanos.md §78). Como la malla retroactiva (§76):
//   - la ausencia que dejó el cierre se quita (solo si no tiene eventos) y el día se vuelve a cerrar: un descanso o
//     un libre queda sin ausencia y un turno sin entrada vuelve a quedar ausente;
//   - una jornada con marcaciones recalcula llegada tarde y tiempo trabajado contra el horario nuevo;
//   - una jornada de un día pasado que quedó abierta se cierra como en el cierre nocturno.
// Hoy sin jornada no se toca: el estado en vivo ya lee el turno nuevo y el cierre de la noche decide. Los días
// futuros no tienen jornada. Corre dentro de la transacción de quien llama.
const jornadaRepo = require('../../repositories/asistencia/jornadaRepository');
const horarioAsignadoRepo = require('../../repositories/asistencia/horarioAsignadoRepository');
const cierreService = require('./cierreService');
const { calcularEstadoConDatos, construirTotales } = require('./jornadaCalculo');

const ABIERTAS = ['en_curso', 'en_pausa'];

/** Devuelve la jornada antes y después, y el horario del día. */
async function rehacerDia({ empleadoId, fecha, hoy, ahora }, conn) {
    const antes = await jornadaRepo.findPorFecha(empleadoId, fecha, conn);
    let jornada = antes;
    if (jornada?.estado === 'ausente' && await jornadaRepo.eliminarAusenciaSinEventos(jornada.idjornada, conn)) jornada = null;
    if (!jornada || ABIERTAS.includes(jornada.estado)) {
        if (fecha < hoy) await cierreService.normalizarJornada(empleadoId, fecha, ahora, conn);
    } else if (jornada.estado !== 'ausente') {
        const { estadoCalculado, eventos } = await calcularEstadoConDatos(empleadoId, fecha, jornada.idjornada, ahora, conn);
        await jornadaRepo.actualizarTotales(jornada.idjornada, construirTotales(estadoCalculado, eventos), conn);
    }
    const [despues, horario] = await Promise.all([
        jornadaRepo.findPorFecha(empleadoId, fecha, conn),
        horarioAsignadoRepo.findByEmpleadoYFecha(empleadoId, fecha, conn)
    ]);
    if (despues && horario && despues.horario_asignado_id !== horario.idhorario_asignado) {
        await jornadaRepo.vincularHorario(despues.idjornada, horario.idhorario_asignado, conn);
        despues.horario_asignado_id = horario.idhorario_asignado;
    }
    return { antes, despues, horario };
}

/**
 * Rehace varios días ({ empleadoId, fecha }), sin repetir persona y día. Devuelve una fila por día con la jornada
 * antes y después.
 */
async function rehacerDias(dias, { hoy, ahora = new Date() }, conn) {
    const pares = new Map();
    for (const d of dias) pares.set(`${d.empleadoId}|${d.fecha}`, d);
    const resultado = [];
    for (const { empleadoId, fecha } of pares.values()) {
        resultado.push({ empleadoId, fecha, ...(await rehacerDia({ empleadoId, fecha, hoy, ahora }, conn)) });
    }
    return resultado;
}

module.exports = { rehacerDia, rehacerDias };
