const { randomUUID } = require('crypto');
const db = require('../../config/db');
const repo = require('../../repositories/asistencia/cambioCoordinadorRepository');
const alcanceGestion = require('./alcanceGestionService');
const parametroRepo = require('../../repositories/asistencia/parametroRepository');
const notificacionRepo = require('../../repositories/asistencia/notificacionAsistenciaRepository');
const notificacionService = require('./notificacionAsistenciaService');
const {
    esCargoCoordinador, agruparPorCoordinador, evaluarCambio, revisarAlAplicar,
    avisosDeLote, mensajeCambio, mensajeDescartados, presentarHistorial
} = require('../../domain/asistencia/cambioCoordinador');
const { fechaLaboral, sumarDias } = require('../../utils/fechaBogota');
const { NoAutorizadoError, NoEncontradoError, ReglaAsistenciaError } = require('../../errors/AppError');

// Cambio de coordinador por el jefe (asistencia.md §135, migración 121): pestaña "Coordinadores" de Equipo, solo para
// quien está en `cambio_coordinador_cedulas` (Kevin Buitrago y Mayra Barbosa). La ruta exige además canDirigirEquipo:
// mueve solo a la gente que gestiona y solo a coordinadores que también gestiona, de la misma campaña.

const DIAS_MAXIMOS_POR_DEFECTO = 60;

async function autorizado(usersCompanyId) {
    if (!usersCompanyId) return false;
    // Quien está en la lista y su director (§178).
    return alcanceGestion.autorizadoPorCedula(usersCompanyId, (await parametroRepo.obtener()).cambio_coordinador_cedulas);
}

async function exigirAutorizado(usersCompanyId) {
    if (!(await autorizado(usersCompanyId))) throw new NoAutorizadoError('No tienes permiso para cambiar coordinadores');
}

async function limitesDeFecha() {
    const params = await parametroRepo.obtener();
    const hoy = fechaLaboral(new Date());
    const dias = Number(params.cambio_coordinador_max_dias) || DIAS_MAXIMOS_POR_DEFECTO;
    return { hoy, fechaMaxima: sumarDias(hoy, dias) };
}

// Personas del jefe, sus coordinadores (por cargo) y los cambios programados de esa gente.
async function datosDe(jefeId, conn = db) {
    // El director ve juntos a los coordinadores y la gente de sus jefes; los jefes mismos no se mueven (§178).
    const jefeIds = await alcanceGestion.jefesDe(jefeId, conn);
    const personas = (await repo.personasDe(jefeIds, conn))
        .filter((p) => !jefeIds.includes(Number(p.id)) || esCargoCoordinador(p.cargo));
    const coordinadores = personas.filter((p) => esCargoCoordinador(p.cargo));
    const programados = await repo.programadosDe(personas.map((p) => p.id), conn);
    return { jefeIds, personas, coordinadores, programados };
}

async function vista({ usersCompanyId }) {
    await exigirAutorizado(usersCompanyId);
    const [datos, { hoy, fechaMaxima }] = await Promise.all([datosDe(usersCompanyId), limitesDeFecha()]);
    return { ...agruparPorCoordinador({ jefeId: usersCompanyId, ...datos }), hoy, fecha_maxima: fechaMaxima };
}

async function previsualizar({ usersCompanyId, empleadoIds, destinoId, fecha }) {
    await exigirAutorizado(usersCompanyId);
    const [datos, limites] = await Promise.all([datosDe(usersCompanyId), limitesDeFecha()]);
    const resultado = evaluarCambio({ empleadoIds, destinoId, fecha, ...limites, ...datos });
    if (resultado.error) throw new ReglaAsistenciaError(resultado.error);
    return resultado;
}

// Todo o nada: se vuelve a evaluar dentro de la transacción con los contratos bloqueados; si alguien ya no se puede
// mover (RRHH lo cambió, se retiró…), no se aplica a nadie y el jefe vuelve a previsualizar.
async function cambiar({ usersCompanyId, empleadoIds, destinoId, fecha, autor }) {
    await exigirAutorizado(usersCompanyId);
    const limites = await limitesDeFecha();
    const ids = [...new Set((empleadoIds || []).map(Number).filter(Boolean))];
    const lote = randomUUID();
    let resultado;
    let personas;

    const conn = await db.getConnection();
    try {
        await conn.beginTransaction();
        await repo.bloquearContratos(ids, conn);
        const datos = await datosDe(usersCompanyId, conn);
        personas = datos.personas;
        resultado = evaluarCambio({ empleadoIds: ids, destinoId, fecha, ...limites, ...datos });
        if (resultado.error) throw new ReglaAsistenciaError(resultado.error);
        if (resultado.rechazados.length > 0) {
            const detalle = resultado.rechazados.map((r) => `${r.nombre || r.empleado_id}: ${r.motivo}`).join('; ');
            throw new ReglaAsistenciaError(`No se hizo ningún cambio. Revisa: ${detalle}`);
        }

        const contratoDe = new Map(personas.map((p) => [Number(p.id), p.contrato_id]));
        const estado = resultado.inmediato ? 'aplicado' : 'programado';
        if (resultado.inmediato) {
            await repo.cambiarJefeInmediato(resultado.aceptados.map((a) => contratoDe.get(a.empleado_id)), resultado.destino.id, conn);
        }
        await repo.insertarVarios(resultado.aceptados.map((a) => ({
            lote, empleadoId: a.empleado_id, contratoId: contratoDe.get(a.empleado_id), jefeAnteriorId: a.jefe_anterior_id,
            jefeNuevoId: resultado.destino.id, fecha, estado, jefeId: usersCompanyId,
            userId: autor?.userId ?? null, cuentaId: autor?.cuentaId ?? null
        })), conn);
        await conn.commit();
    } catch (error) {
        await conn.rollback();
        throw error;
    } finally {
        conn.release();
    }

    const anterioresVigentes = personas.filter((p) => Number(p.jefe_inmediato_vigente)).map((p) => p.jefe_inmediato_id);
    await avisar(avisosDeLote({
        jefeId: usersCompanyId, jefe: await repo.nombreDe(usersCompanyId), destino: resultado.destino,
        aceptados: resultado.aceptados, fecha, inmediato: resultado.inmediato, anterioresVigentes
    }));

    const cantidad = resultado.aceptados.length;
    return {
        success: true,
        message: mensajeCambio({ cantidad, destino: resultado.destino.nombre, fecha, inmediato: resultado.inmediato }),
        lote,
        inmediato: resultado.inmediato,
        cambiados: cantidad
    };
}

async function cancelar({ usersCompanyId, ids }) {
    await exigirAutorizado(usersCompanyId);
    const cancelados = await repo.cancelar([...new Set((ids || []).map(Number).filter(Boolean))], await alcanceGestion.jefesDe(usersCompanyId));
    if (cancelados === 0) throw new NoEncontradoError('No hay cambios programados tuyos para cancelar');
    return { success: true, message: cancelados === 1 ? 'Se canceló 1 cambio' : `Se cancelaron ${cancelados} cambios`, cancelados };
}

// Lo llama scripts/aplicarCambiosCoordinador.js (cron 00:05 de Bogotá). Aplica los programados cuya fecha ya llegó;
// los que ya no se pueden aplicar quedan descartados con la nota y se le avisa al jefe. Idempotente.
async function aplicarProgramados({ hoy = fechaLaboral(new Date()) } = {}) {
    const aplicados = [];
    const descartados = [];
    const conn = await db.getConnection();
    try {
        await conn.beginTransaction();
        const vencidos = await repo.programadosVencidos(hoy, conn);
        if (vencidos.length > 0) {
            const actuales = new Map((await repo.estadoActualDe(vencidos.map((v) => v.users_company_id), conn))
                .map((a) => [Number(a.empleado_id), a]));
            const destinosVigentes = new Set(await repo.vigentesEntre([...new Set(vencidos.map((v) => v.jefe_nuevo_id))], conn));
            // Quien lo programó puede ser el director: vale si la persona sigue con él o con uno de sus jefes (§178).
            const jefesPorAutor = new Map();
            for (const id of new Set(vencidos.map((v) => Number(v.jefe_users_company_id)))) {
                jefesPorAutor.set(id, await alcanceGestion.jefesDe(id, conn));
            }
            for (const cambio of vencidos) {
                const actual = actuales.get(Number(cambio.users_company_id));
                const revision = revisarAlAplicar(cambio, actual && { ...actual, destino_vigente: destinosVigentes.has(Number(cambio.jefe_nuevo_id)) },
                    jefesPorAutor.get(Number(cambio.jefe_users_company_id)));
                if (revision.aplicar) aplicados.push({ id: cambio.id, contratoId: actual.contrato_id, jefeNuevoId: cambio.jefe_nuevo_id });
                else descartados.push({ id: cambio.id, nota: revision.nota, empleado: cambio.empleado, jefeId: cambio.jefe_users_company_id });
            }
            const porDestino = new Map();
            for (const a of aplicados) {
                if (!porDestino.has(a.jefeNuevoId)) porDestino.set(a.jefeNuevoId, []);
                porDestino.get(a.jefeNuevoId).push(a.contratoId);
            }
            for (const [jefeNuevoId, contratos] of porDestino) await repo.cambiarJefeInmediato(contratos, jefeNuevoId, conn);
            await repo.marcarAplicados(aplicados, conn);
            await repo.marcarDescartados(descartados, conn);
        }
        await conn.commit();
    } catch (error) {
        await conn.rollback();
        throw error;
    } finally {
        conn.release();
    }

    const porJefe = new Map();
    for (const d of descartados) {
        if (!porJefe.has(d.jefeId)) porJefe.set(d.jefeId, []);
        porJefe.get(d.jefeId).push(d);
    }
    await avisar([...porJefe].map(([jefeId, lista]) => ({ usersCompanyId: jefeId, mensaje: mensajeDescartados(lista) })));
    return { hoy, aplicados: aplicados.length, descartados: descartados.length };
}

// Después del commit, best-effort: un aviso fallido no deshace el cambio.
async function avisar(avisos) {
    if (avisos.length === 0) return;
    try {
        const notificaciones = avisos.map((a) => ({ usersCompanyId: a.usersCompanyId, tipo: 'cambio_coordinador', mensaje: a.mensaje }));
        await notificacionRepo.insertarVarias(notificaciones);
        notificacionService.avisarEnVivo(notificaciones);
        for (const a of avisos) global.emitirAsistencia?.(a.usersCompanyId, 'asistencia:equipo', { tipo: 'cambio_coordinador' });
    } catch (error) {
        console.error('[asistencia] Error avisando el cambio de coordinador:', error.message);
    }
}

// Historial de jefe inmediato de una persona, para la ficha de RRHH (lo llama el controller de RRHH).
async function historial(empleadoId) {
    return (await repo.historialDe(empleadoId)).map(presentarHistorial);
}

module.exports = { autorizado, vista, previsualizar, cambiar, cancelar, aplicarProgramados, historial };
