// Cambio de coordinador por el jefe (asistencia.md §135, migración 121). Puro: sin E/S; "hoy" y la fecha máxima
// llegan como parámetro (fechas 'YYYY-MM-DD' de Bogotá, que se comparan como texto).
//
// El jefe que gestiona un equipo con coordinadores (solo quien está en `cambio_coordinador_cedulas`: Kevin Buitrago y
// Mayra Barbosa) ve a sus coordinadores con su gente y pasa personas de uno a otro, hoy o desde una fecha. Al aplicarse
// cambia `contrato.jefe_inmediato_id`: el coordinador nuevo pasa a ver a la persona (§57) y a pedir sus novedades de
// asistencia (§86). No cambian el centro de costo ni la campaña (eso es un traspaso de RRHH), ni quién gestiona.

const { cedulasDe } = require('./retirosEquipo');

function puedeCambiarCoordinador({ cedula, cedulasAutorizadas }) {
    return Boolean(cedula) && cedulasDe(cedulasAutorizadas).includes(String(cedula).trim());
}

// Coordinador de destino: cargo de coordinador que no sea de backoffice (a los backoffice los gestiona la Jefe de
// Backoffice, §87, así que no son gente del jefe).
function esCargoCoordinador(cargo) {
    const texto = String(cargo || '').toUpperCase();
    return texto.includes('COORDINADOR') && !texto.includes('BACKOFFICE');
}

const porNombre = (a, b) => String(a.nombre || '').localeCompare(String(b.nombre || ''), 'es');
const textoFecha = (valor) => {
    if (!valor) return null;
    return valor instanceof Date ? valor.toISOString().slice(0, 10) : String(valor).slice(0, 10);
};
const fechaCorta = (fecha) => {
    const [a, m, d] = textoFecha(fecha).split('-');
    return `${d}/${m}/${a}`;
};

function presentarProgramado(p) {
    return {
        id: p.id,
        lote: p.lote,
        empleado_id: p.users_company_id,
        empleado: p.empleado || null,
        jefe_anterior_id: p.jefe_anterior_id ?? null,
        jefe_anterior: p.jefe_anterior || null,
        jefe_nuevo_id: p.jefe_nuevo_id,
        jefe_nuevo: p.jefe_nuevo || null,
        fecha_efectiva: textoFecha(p.fecha_efectiva),
        creado_en: p.creado_en || null
    };
}

/**
 * Lo que ve el jefe: cada coordinador con su gente, quienes no tienen coordinador (sin jefe inmediato, con el propio
 * jefe o con un coordinador retirado) y quienes tienen otro jefe inmediato que no es coordinador (un formador, §96).
 * Los coordinadores no se mueven: son los destinos. Cada persona trae su cambio programado, si tiene.
 */
function agruparPorCoordinador({ jefeId, jefeIds = [jefeId], coordinadores, personas, programados = [] }) {
    const idsCoordinadores = new Set(coordinadores.map((c) => Number(c.id)));
    // Para el director, quien tiene de jefe inmediato a uno de sus jefes también está sin coordinador (§178).
    const jefes = new Set(jefeIds.map(Number));
    const programadoDe = new Map(programados.map((p) => [Number(p.users_company_id), presentarProgramado(p)]));
    const grupos = new Map(coordinadores.map((c) => [Number(c.id), { ...c, personas: [] }]));
    const sinCoordinador = [];
    const otros = new Map();

    for (const p of personas) {
        const id = Number(p.id);
        if (idsCoordinadores.has(id) || id === Number(jefeId)) continue;
        const persona = { ...p, programado: programadoDe.get(id) || null };
        const jefeInmediato = p.jefe_inmediato_id == null ? null : Number(p.jefe_inmediato_id);
        if (jefeInmediato != null && grupos.has(jefeInmediato)) {
            grupos.get(jefeInmediato).personas.push(persona);
        } else if (jefeInmediato == null || jefes.has(jefeInmediato) || !Number(p.jefe_inmediato_vigente)) {
            sinCoordinador.push(persona);
        } else {
            if (!otros.has(jefeInmediato)) {
                otros.set(jefeInmediato, { id: jefeInmediato, nombre: p.jefe_inmediato, cargo: p.jefe_inmediato_cargo || null, personas: [] });
            }
            otros.get(jefeInmediato).personas.push(persona);
        }
    }

    const ordenar = (lista) => lista.sort(porNombre);
    return {
        coordinadores: [...grupos.values()]
            .map((g) => ({ ...g, personas: ordenar(g.personas) }))
            .sort((a, b) => String(a.campania || '').localeCompare(String(b.campania || ''), 'es') || porNombre(a, b)),
        sin_coordinador: ordenar(sinCoordinador),
        otros: [...otros.values()].map((g) => ({ ...g, personas: ordenar(g.personas) })).sort(porNombre),
        programados: programados.map(presentarProgramado)
    };
}

/**
 * ¿Se puede pasar a estas personas al coordinador `destinoId` desde `fecha`? Sirve para la previsualización y, con los
 * datos releídos dentro de la transacción, para el cambio. `error` es un problema de toda la operación (destino o
 * fecha); `rechazados`, de una persona en particular, con el motivo.
 */
function evaluarCambio({ empleadoIds, destinoId, fecha, hoy, fechaMaxima, coordinadores, personas, programados = [] }) {
    const destino = coordinadores.find((c) => Number(c.id) === Number(destinoId));
    if (!destino) return { error: 'El coordinador elegido no es de tu equipo o ya no está vigente' };
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(fecha || ''))) return { error: 'La fecha no es válida' };
    if (fecha < hoy) return { error: 'La fecha no puede ser anterior a hoy' };
    if (fechaMaxima && fecha > fechaMaxima) return { error: `La fecha no puede pasar del ${fechaCorta(fechaMaxima)}` };

    const ids = [...new Set((empleadoIds || []).map(Number).filter(Boolean))];
    if (ids.length === 0) return { error: 'Elige al menos una persona' };

    const personaDe = new Map(personas.map((p) => [Number(p.id), p]));
    const idsCoordinadores = new Set(coordinadores.map((c) => Number(c.id)));
    const programadoDe = new Map(programados.map((p) => [Number(p.users_company_id), p]));
    const aceptados = [];
    const rechazados = [];

    for (const id of ids) {
        const p = personaDe.get(id);
        const rechazar = (motivo) => rechazados.push({ empleado_id: id, nombre: p?.nombre || null, motivo });
        if (!p) { rechazar('No está en tu equipo o ya no está vigente'); continue; }
        if (idsCoordinadores.has(id)) { rechazar('Es coordinador'); continue; }
        if (Number(p.jefe_inmediato_id) === Number(destino.id)) { rechazar(`Ya está con ${destino.nombre}`); continue; }
        if (Number(p.campania_id) !== Number(destino.campania_id)) {
            rechazar(`Es de ${p.campania || 'otra campaña'} y ${destino.nombre} es de ${destino.campania || 'otra campaña'}`);
            continue;
        }
        const programado = programadoDe.get(id);
        if (programado) {
            rechazar(`Ya tiene un cambio programado para el ${fechaCorta(programado.fecha_efectiva)}; cancélalo primero`);
            continue;
        }
        aceptados.push({ empleado_id: id, nombre: p.nombre, jefe_anterior_id: p.jefe_inmediato_id ?? null, jefe_anterior: p.jefe_inmediato || null });
    }

    return {
        destino: { id: destino.id, nombre: destino.nombre, campania: destino.campania || null },
        fecha,
        inmediato: fecha === hoy,
        aceptados: aceptados.sort(porNombre),
        rechazados: rechazados.sort(porNombre)
    };
}

/**
 * Al llegar la fecha de un cambio programado se revisa de nuevo con lo que hay hoy en RRHH (`actual`, o null si la
 * persona ya no tiene contrato vigente). Si algo cambió por otro lado, no se pisa: se descarta con la nota.
 */
function revisarAlAplicar(cambio, actual, jefeIds = [cambio.jefe_users_company_id]) {
    if (!actual) return { aplicar: false, nota: 'Ya no tiene contrato vigente' };
    if (!Number(actual.destino_vigente)) return { aplicar: false, nota: 'El coordinador nuevo ya no está vigente' };
    if (!jefeIds.map(Number).includes(Number(actual.gestor_id))) {
        return { aplicar: false, nota: 'Ya no está en el equipo de quien programó el cambio' };
    }
    const jefeHoy = actual.jefe_inmediato_id == null ? null : Number(actual.jefe_inmediato_id);
    const jefeAntes = cambio.jefe_anterior_id == null ? null : Number(cambio.jefe_anterior_id);
    if (jefeHoy !== jefeAntes && jefeHoy !== Number(cambio.jefe_nuevo_id)) {
        return { aplicar: false, nota: 'Su jefe inmediato cambió después de programarlo' };
    }
    return { aplicar: true };
}

const MAX_NOMBRES = 5;
function listaNombres(nombres) {
    const vistos = nombres.slice(0, MAX_NOMBRES).join(', ');
    return nombres.length > MAX_NOMBRES ? `${vistos} y ${nombres.length - MAX_NOMBRES} más` : vistos;
}

/**
 * Avisos a la campana de un lote: al coordinador nuevo (quiénes le llegan) y a cada coordinador anterior que sigue
 * vigente (quiénes se le van). Un aviso por coordinador, no uno por persona. No se avisa al propio jefe.
 */
function avisosDeLote({ jefeId, jefe, destino, aceptados, fecha, inmediato, anterioresVigentes = [] }) {
    const desde = inmediato ? 'desde hoy' : `desde el ${fechaCorta(fecha)}`;
    const avisos = [];
    if (Number(destino.id) !== Number(jefeId)) {
        const n = aceptados.length;
        avisos.push({
            usersCompanyId: Number(destino.id),
            mensaje: `${jefe} te asignó ${n === 1 ? '1 persona' : `${n} personas`} ${desde}: ${listaNombres(aceptados.map((a) => a.nombre))}`
        });
    }
    const vigentes = new Set(anterioresVigentes.map(Number));
    const porAnterior = new Map();
    for (const a of aceptados) {
        const anterior = a.jefe_anterior_id == null ? null : Number(a.jefe_anterior_id);
        if (anterior == null || anterior === Number(jefeId) || !vigentes.has(anterior)) continue;
        if (!porAnterior.has(anterior)) porAnterior.set(anterior, []);
        porAnterior.get(anterior).push(a.nombre);
    }
    for (const [anterior, nombres] of porAnterior) {
        avisos.push({
            usersCompanyId: anterior,
            mensaje: `${jefe} pasó a ${destino.nombre} ${desde}: ${listaNombres(nombres)}`
        });
    }
    return avisos;
}

// Respuesta al jefe después de guardar el cambio.
function mensajeCambio({ cantidad, destino, fecha, inmediato }) {
    if (inmediato) return `${cantidad === 1 ? '1 persona pasó' : `${cantidad} personas pasaron`} a ${destino}`;
    return `${cantidad === 1 ? 'Quedó programado 1 cambio' : `Quedaron programados ${cantidad} cambios`} a ${destino} para el ${fechaCorta(fecha)}`;
}

function mensajeDescartados(descartados) {
    const n = descartados.length;
    return `${n === 1 ? 'Un cambio de coordinador programado no se aplicó' : `${n} cambios de coordinador programados no se aplicaron`}: `
        + descartados.slice(0, MAX_NOMBRES).map((d) => `${d.empleado} (${d.nota})`).join(', ')
        + (n > MAX_NOMBRES ? ` y ${n - MAX_NOMBRES} más` : '');
}

/** Historial de jefe inmediato de una persona, para la ficha de RRHH. */
function presentarHistorial(fila) {
    return {
        id: fila.id,
        estado: fila.estado,
        fecha_efectiva: textoFecha(fila.fecha_efectiva),
        jefe_anterior: fila.jefe_anterior || null,
        jefe_nuevo: fila.jefe_nuevo || null,
        realizado_por: fila.jefe || null,
        nota: fila.nota_estado || null,
        creado_en: fila.creado_en || null,
        aplicado_en: fila.aplicado_en || null
    };
}

module.exports = {
    puedeCambiarCoordinador, esCargoCoordinador, agruparPorCoordinador, evaluarCambio, revisarAlAplicar,
    avisosDeLote, mensajeCambio, mensajeDescartados, presentarHistorial, presentarProgramado
};
