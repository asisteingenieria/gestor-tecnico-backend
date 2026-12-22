/**
 * Empleado inhabilitado (migración 127, claude/modulo recursoshumanos.md §80): RRHH lo marca cuando está próximo a
 * retirarse. Sigue vigente para la asistencia hasta que se registre su retiro, que lo pasa a 'retirado'.
 * Puro: sin E/S.
 */

const ESTADO_INHABILITADO = 'inhabilitado';
const ESTADOS_RETIRADO = ['retirado', 'inactivo'];

const MENSAJE_BLOQUEO = 'El empleado está inhabilitado (pendiente por paz y salvo): solo se puede registrar su retiro';
const MENSAJE_RETIRADO = 'El empleado está retirado: su información solo se puede consultar';

/**
 * Por qué no se puede escribir en la información de un empleado con el contrato en `estado`, o null si se puede
 * (recursoshumanos §80-§81). Retirado o inactivo: nada, solo consulta (lo reactiva financiera). Inhabilitado: nada
 * salvo sus documentos y el expediente (`documentos: true`), que son el paz y salvo y los soportes del retiro.
 */
function errorDeEdicion(estado, { documentos = false } = {}) {
    if (ESTADOS_RETIRADO.includes(estado)) return MENSAJE_RETIRADO;
    if (estado === ESTADO_INHABILITADO && !documentos) return MENSAJE_BLOQUEO;
    return null;
}

/** Por qué no se puede inhabilitar un contrato en `estado`, o null si se puede. */
function errorAlInhabilitar(estado) {
    if (!estado) return 'El empleado no tiene contrato registrado';
    if (estado === ESTADO_INHABILITADO) return 'El empleado ya está inhabilitado';
    if (ESTADOS_RETIRADO.includes(estado)) return 'El empleado ya está retirado';
    return null;
}

/** Por qué no se puede quitar el inhabilitado (§82) a un contrato en `estado`, o null si se puede. */
function errorAlQuitar(estado) {
    if (!estado) return 'El empleado no tiene contrato registrado';
    if (estado !== ESTADO_INHABILITADO) return 'El empleado no está inhabilitado';
    return null;
}

/** Estado al que vuelve al quitarle el inhabilitado: el que tenía antes, o 'activo' si no se guardó o no aplica. */
function estadoAlQuitar(estadoAnterior) {
    return estadoAnterior && estadoAnterior !== ESTADO_INHABILITADO && !ESTADOS_RETIRADO.includes(estadoAnterior) ? estadoAnterior : 'activo';
}

/**
 * Fichas que reciben el aviso: coordinador (jefe inmediato), jefe de área y director de área del contrato, sin
 * repetir y sin el propio empleado.
 */
function destinatariosAviso({ empleadoId, jefe_inmediato_id, jefe_area_id, director_area_id }) {
    return [...new Set([jefe_inmediato_id, jefe_area_id, director_area_id].filter(Boolean).map(Number))]
        .filter((id) => id !== Number(empleadoId));
}

/** Aviso a los mismos jefes cuando financiera quita el inhabilitado (§82). */
function mensajeCancelado({ nombre, cedula }) {
    const texto = `Se canceló el paz y salvo de ${nombre || 'un empleado'}${cedula ? ` · documento ${cedula}` : ''}: sigue activo`;
    return texto.length > 255 ? `${texto.slice(0, 252)}...` : texto;
}

function mensajeAviso({ nombre, cedula }) {
    const texto = `Tienes un empleado pendiente por paz y salvo: ${nombre || 'sin nombre'}${cedula ? ` · documento ${cedula}` : ''}`;
    return texto.length > 255 ? `${texto.slice(0, 252)}...` : texto;
}

module.exports = { ESTADO_INHABILITADO, MENSAJE_BLOQUEO, MENSAJE_RETIRADO, errorDeEdicion, errorAlInhabilitar, errorAlQuitar, estadoAlQuitar, destinatariosAviso, mensajeAviso, mensajeCancelado };
