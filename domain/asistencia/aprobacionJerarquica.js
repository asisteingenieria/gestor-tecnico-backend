const { ReglaAsistenciaError } = require('../../errors/AppError');

// Horas extra y cambios de turno (asistencia.md §51): los solicita el jefe de operaciones —quien
// gestiona la asistencia del empleado— y los aprueba SU jefe, el director: quien gestiona la asistencia
// del jefe. Sin E/S: el servicio ya resolvió las fichas.
const LARGO_MENSAJE = 255;

const hhmm = (hora) => (hora ? String(hora).slice(0, 5) : '');
const ddmm = (fecha) => `${fecha.slice(8, 10)}/${fecha.slice(5, 7)}`;

function formatearNombre(nombre) {
    return String(nombre || '').toLowerCase().replace(/(^|\s)(\p{L})/gu, (_, espacio, letra) => espacio + letra.toUpperCase()).trim();
}

function recortar(texto) {
    return texto.length <= LARGO_MENSAJE ? texto : `${texto.slice(0, LARGO_MENSAJE - 1)}…`;
}

// El aprobador es el gestor de quien solicita. Si no tiene, o es él mismo (la ficha se gestiona a sí
// misma), nadie podría aprobar y la solicitud quedaría colgada: se rechaza de entrada.
// Horas extra que pide un director (§94): cargo con la palabra DIRECTOR (Director de Operaciones, de
// Formación, de Tecnología, Financiero…). No se envían a aprobar: nacen aprobadas por él mismo.
function esCargoDirector(cargo) {
    return /\bDIRECTORA?\b/i.test(String(cargo || ''));
}

// Cédulas del parámetro `horas_extra_autoaprobadas_cedulas` (migración 116): lista separada por comas, espacios o
// punto y coma; vacía o ausente = nadie.
const cedulasDe = (texto) => String(texto || '').split(/[\s,;]+/).map((c) => c.trim()).filter(Boolean);

/**
 * ¿Las horas extra que crea esta persona nacen aprobadas? Las de un director (§94) y, como excepción por persona, las
 * de quien esté en `horas_extra_autoaprobadas_cedulas` (§113.2: Carlos Julian Salomon, jefe de operaciones de
 * OBAMACARE, las crea para su equipo sin que nadie se las apruebe).
 */
function autoapruebaHorasExtra({ cargo, cedula, cedulasAutoaprobadas }) {
    return esCargoDirector(cargo) || (Boolean(cedula) && cedulasDe(cedulasAutoaprobadas).includes(String(cedula).trim()));
}

// Quién aprueba las horas extra que pide `solicitanteId`: el mismo director (aprobadas al crearlas) o
// el gestor de quien pide, que no puede faltar ni ser él mismo.
// `autoaprueba` (§113.2) lo decide autoapruebaHorasExtra; sin él, solo el cargo de director.
function aprobadorHoraExtra({ solicitanteId, cargoSolicitante, gestorDelSolicitanteId, autoaprueba = esCargoDirector(cargoSolicitante) }) {
    if (autoaprueba) return { aprobadorId: solicitanteId, autoaprobada: true };
    assertAprobador(solicitanteId, gestorDelSolicitanteId);
    return { aprobadorId: gestorDelSolicitanteId, autoaprobada: false };
}

function assertAprobador(solicitanteId, aprobadorId) {
    if (!aprobadorId || aprobadorId === solicitanteId) {
        throw new ReglaAsistenciaError('No tienes en RRHH un jefe que apruebe tus solicitudes: pide que lo asignen en tu ficha');
    }
}

// Novedades de asistencia (cambio de turno y libre, §86). Aprueba quien gestiona al empleado (el jefe de
// operaciones): así el coordinador, que es su jefe inmediato, le pide a ese jefe. Si quien pide ya es el gestor
// del empleado (el jefe pidiendo por su equipo), aprueba el gestor de quien pide, el director, como en §51.
// Devuelve el id del aprobador, o null si no hay a quién.
function aprobadorDeNovedad({ solicitanteId, gestorDelEmpleadoId, gestorDelSolicitanteId }) {
    if (gestorDelEmpleadoId && gestorDelEmpleadoId !== solicitanteId) return gestorDelEmpleadoId;
    return gestorDelSolicitanteId ?? null;
}

// ¿Puede esta ficha aprobar o rechazar una novedad? Su aprobador, y el director cuando ese aprobador es de su árbol
// (§177). `idsArbol` = las fichas del árbol del director; vacío o ausente para quien no es director.
function puedeResolverNovedad({ resuelveId, aprobadorId, idsArbol }) {
    return aprobadorId === resuelveId || Boolean(idsArbol?.has(aprobadorId));
}

// "Ana Pérez" o "3 personas".
function paraQuien(nombres) {
    return nombres.length === 1 ? formatearNombre(nombres[0]) : `${nombres.length} personas`;
}

function franja(fecha, inicio, fin) {
    return `el ${ddmm(fecha)} de ${hhmm(inicio)} a ${hhmm(fin)}`;
}

const mensajesHoraExtra = {
    solicitada: (jefe, nombres, fecha, inicio, fin) => recortar(`${formatearNombre(jefe)} solicita horas extra para ${paraQuien(nombres)} ${franja(fecha, inicio, fin)}`),
    // Las del Excel (§91): un solo aviso con el total, en vez de uno por fila.
    solicitadasExcel: (jefe, solicitudes, personas, horas) => recortar(`${formatearNombre(jefe)} solicita ${solicitudes} ${solicitudes === 1 ? 'hora extra' : 'horas extra'} para ${personas} ${personas === 1 ? 'persona' : 'personas'} (${horas} en total) desde Excel`),
    aprobada: (empleado, fecha, director) => recortar(`Las horas extra de ${formatearNombre(empleado)} del ${ddmm(fecha)} fueron aprobadas por ${formatearNombre(director)}`),
    rechazada: (empleado, fecha, director, motivo) => recortar(`Las horas extra de ${formatearNombre(empleado)} del ${ddmm(fecha)} fueron rechazadas por ${formatearNombre(director)}${motivo ? `. Motivo: ${motivo}` : ''}`),
    // Al empleado, cuando ya están aprobadas: desde ahí AsisLock le cuenta el tiempo extra en esa franja.
    paraEmpleado: (fecha, inicio, fin) => recortar(`Tienes horas extra aprobadas ${franja(fecha, inicio, fin)}`)
};

module.exports = { assertAprobador, aprobadorDeNovedad, puedeResolverNovedad, esCargoDirector, autoapruebaHorasExtra, cedulasDe, aprobadorHoraExtra, mensajesHoraExtra, formatearNombre };
