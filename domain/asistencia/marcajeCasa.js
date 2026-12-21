/**
 * Marcaje desde el portal en los días en casa (asistencia.md §164). Tecnología y otro staff que se mide por el
 * molinete trabajan algunos días desde la casa (los sábados): ese día no pasan por el molinete y marcan entrada y
 * salida en el portal. Si no marcan la salida, scripts/cerrarJornadasCasa.js les cierra la jornada a la hora de
 * salida programada, media hora después de que termina el turno.
 *
 * Puede marcar quien esté en el parámetro `marcaje_portal_cedulas`, el día que:
 *   - tiene horario de trabajo (no descanso), y
 *   - es sábado o su malla dice "Trabajo en casa" (horario_asignado.modalidad = 'virtual').
 * La entrada se marca desde una hora antes de la entrada programada hasta la salida programada; la salida, mientras
 * la jornada abierta del día sea la que abrió en el portal. Puro: sin base de datos.
 */
const { cedulasDe } = require('./aprobacionJerarquica');
const { combinarFechaHora } = require('../../utils/fechaBogota');

const MINUTOS_ANTES_DE_ENTRADA = 60;
const SABADO = 6;
const ABIERTA = ['en_curso', 'en_pausa'];

const esSabado = (fecha) => new Date(`${fecha}T00:00:00Z`).getUTCDay() === SABADO;
const horaCorta = (h) => String(h ?? '').slice(0, 5);

/** ¿Está la cédula en el parámetro `marcaje_portal_cedulas`? */
function habilitada(cedula, cedulasParametro) {
    return Boolean(cedula) && cedulasDe(cedulasParametro).includes(String(cedula).trim());
}

/** ¿Es un día en casa para el portal? Horario de trabajo y sábado o modalidad virtual. */
function esDiaEnCasa(horario, fecha) {
    if (!horario || horario.es_descanso) return false;
    return esSabado(fecha) || horario.modalidad === 'virtual';
}

/**
 * Qué puede hacer hoy en el portal.
 * @param {{ habilitado: boolean, horario: object|null, fecha: string, ahora: Date,
 *           jornada: {estado}|null, eventos: Array<{tipo, origen}> }} datos
 * @returns {{ disponible: boolean, puede_entrada: boolean, puede_salida: boolean, motivo: string|null,
 *             entrada_programada: string|null, salida_programada: string|null, desde: Date|null }}
 */
function estadoDelDia({ habilitado, horario, fecha, ahora, jornada, eventos = [] }) {
    const base = {
        disponible: false, puede_entrada: false, puede_salida: false, motivo: null,
        entrada_programada: horario && !horario.es_descanso ? horaCorta(horario.hora_entrada) : null,
        salida_programada: horario && !horario.es_descanso ? horaCorta(horario.hora_salida) : null,
        desde: null
    };
    if (!habilitado) return base;
    if (!esDiaEnCasa(horario, fecha)) {
        return { ...base, motivo: horario && !horario.es_descanso
            ? 'Hoy es un día presencial: marca en el molinete'
            : 'Hoy no tienes un turno de trabajo en casa' };
    }

    const entrada = combinarFechaHora(fecha, horario.hora_entrada);
    let salida = combinarFechaHora(fecha, horario.hora_salida);
    if (salida <= entrada) salida = new Date(salida.getTime() + 86400000); // turno que pasa la medianoche
    const desde = new Date(entrada.getTime() - MINUTOS_ANTES_DE_ENTRADA * 60000);
    const disponible = { ...base, disponible: true, desde };

    if (jornada) {
        const abiertaEnPortal = ABIERTA.includes(jornada.estado)
            && eventos.some((e) => e.tipo === 'entrada' && e.origen === 'empleado');
        if (abiertaEnPortal) return { ...disponible, puede_salida: true };
        if (ABIERTA.includes(jornada.estado)) return { ...disponible, motivo: 'Tu jornada de hoy ya está abierta' };
        if (jornada.estado !== 'ausente' || eventos.length > 0) return { ...disponible, motivo: 'Ya terminaste tu jornada de hoy' };
    }
    if (ahora < desde) {
        return { ...disponible, motivo: `Podrás marcar la entrada desde las ${desde.toLocaleTimeString('es-CO', { timeZone: 'America/Bogota', hour: '2-digit', minute: '2-digit', hour12: false })}` };
    }
    if (ahora > salida) return { ...disponible, motivo: 'Tu turno de hoy ya terminó' };
    return { ...disponible, puede_entrada: true };
}

/**
 * ¿Hay que cerrar ya esta jornada abierta en el portal? Media hora (o `minutosCierre`) después de la salida
 * programada. La salida queda a la hora programada (cierreService.normalizarJornada).
 */
function debeCerrarse({ horario, fecha, ahora, minutosCierre = 30 }) {
    if (!horario || horario.es_descanso) return false;
    const entrada = combinarFechaHora(fecha, horario.hora_entrada);
    let salida = combinarFechaHora(fecha, horario.hora_salida);
    if (salida <= entrada) salida = new Date(salida.getTime() + 86400000);
    return ahora.getTime() >= salida.getTime() + minutosCierre * 60000;
}

module.exports = { habilitada, esDiaEnCasa, estadoDelDia, debeCerrarse, MINUTOS_ANTES_DE_ENTRADA };
