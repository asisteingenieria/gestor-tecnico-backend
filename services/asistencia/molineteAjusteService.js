const db = require('../../config/db');
const { configurado } = require('../../config/molinete');
const integracionMolinete = require('../../config/integracionMolinete');
const { cola } = require('./molineteLecturasPendientes');
const origenRepo = require('../../repositories/asistencia/molineteOrigenRepository');
const marcacionRepo = require('../../repositories/asistencia/molineteMarcacionRepository');
const jornadaRepo = require('../../repositories/asistencia/jornadaRepository');
const eventoRepo = require('../../repositories/asistencia/jornadaEventoRepository');
const parametroRepo = require('../../repositories/asistencia/parametroRepository');
const empleadoRepo = require('../../repositories/asistencia/empleadoRepository');
const { asislock, molinete } = require('../../domain/asistencia');
const { decidirAjuste, MOTIVOS } = require('../../domain/asistencia/ajustePrimeraMarcacion');
const { ajustaSuPrimeraMarcacion } = require('../../domain/asistencia/vistaTodasCampanias');
const { calcularEstadoConDatos, construirTotales } = require('./jornadaCalculo');
const notificacionService = require('./notificacionService');
const { AppError, NoAutorizadoError, NoEncontradoError, ConflictoJornadaError, ReglaAsistenciaError } = require('../../errors/AppError');
const { fechaLaboral, combinarFechaHora, sumarDias, textoBogotaAInstante, instanteATextoBogota } = require('../../utils/fechaBogota');

// Ajuste de la primera marcación del molinete (asistencia.md §99). Corrigieron en ZKBio la primera marcación de
// un día después de que el Gestor la copió (caso de David López, §97): se vuelve a leer la primera marcación de esa
// persona ese día y la del Gestor toma la hora corregida, junto con la entrada de la jornada. Así la trazabilidad y
// los totales muestran la hora correcta sin SQL a mano. No deja rastro de que se ajustó: la misma entrada pasa a la
// hora de ZKBio (no se agrega otra) y no se guarda la hora de antes, como si el Gestor la hubiera leído así.
//
// Lee ZKBio directo si este servidor tiene conexión (MOLINETE_PG_* en el .env, como en local). Si no, como en
// producción, se lo pide al intermediario del molinete (§80) y espera su respuesta (§117). La lectura se hace ANTES
// de abrir la transacción, para no tener la jornada bloqueada mientras se espera al intermediario.

const hora = (instante) => (instante ? instanteATextoBogota(instante).slice(0, 19) : null);

function errorDe(motivo) {
    const mensaje = MOTIVOS[motivo];
    if (motivo === 'sin_marcacion_molinete' || motivo === 'sin_marcacion_gestor') return new NoEncontradoError(mensaje);
    if (motivo === 'ya_copiada') return new ConflictoJornadaError(mensaje);
    return new ReglaAsistenciaError(mensaje);
}

async function empleadoPorCedula(cedula) {
    const ids = await empleadoRepo.findPorNumeroIdentificacion(cedula);
    if (ids.length === 0) throw new NoEncontradoError(`No hay ficha con la cédula ${cedula}`);
    if (ids.length > 1) throw new ConflictoJornadaError(`Hay más de una ficha con la cédula ${cedula}`);
    return ids[0];
}

/**
 * @param {{ cedula: string, fecha: 'YYYY-MM-DD' }}
 * @returns {{ ajustado, motivo, empleado, fecha, antes, despues, eventos_actualizados, otras_entradas, jornada }}
 */
/** Primera marcación válida de la cédula en [desde, hasta) (texto de Bogotá), directo o por el intermediario. */
async function leerPrimeraDelDia({ cedula, desde, hasta, departamentos }, { directo = configurado, intermediario = integracionMolinete.configurada } = {}) {
    if (directo) return origenRepo.findPrimeraDelDia(cedula, desde, hasta, departamentos);
    if (intermediario) return cola.pedirPrimeraDelDia({ cedula, desde, hasta, departamentos });
    throw new AppError('Este servidor no tiene conexión al molinete: ni directa (MOLINETE_PG_*) ni por el intermediario (MOLINETE_API_KEY)', 503, 'MOLINETE_NO_CONFIGURADO');
}

async function ajustarPrimeraMarcacion({ cedula, fecha, ahora = new Date() }) {
    const cedulaNormalizada = asislock.normalizarCedula(cedula);
    const usersCompanyId = await empleadoPorCedula(cedulaNormalizada);
    const params = await parametroRepo.obtener();
    const departamentos = molinete.departamentosDe(params.molinete_departamentos);
    const desde = combinarFechaHora(fecha, '00:00:00');
    const hasta = combinarFechaHora(sumarDias(fecha, 1), '00:00:00');

    // En ZKBio se busca con la cédula tal como llegó del molinete (puede ser un PPT sin el prefijo 600). Se lee antes
    // de la transacción; dentro se vuelve a leer lo del Gestor con bloqueo y se decide con eso.
    const copiadas = await marcacionRepo.findRegistradasDelDia(usersCompanyId, desde, hasta);
    const fila = await leerPrimeraDelDia({
        cedula: copiadas[0]?.cedula ?? cedulaNormalizada,
        desde: `${fecha} 00:00:00`,
        hasta: `${sumarDias(fecha, 1)} 00:00:00`,
        departamentos
    });

    const conn = await db.getConnection();
    try {
        await conn.beginTransaction();
        const jornada = await jornadaRepo.findHoyParaActualizar(usersCompanyId, fecha, conn);
        const filas = await marcacionRepo.findRegistradasDelDiaParaActualizar(usersCompanyId, desde, hasta, conn);
        const [primera, segunda] = filas;

        const corregida = fila ? { ...fila, uniqueKey: String(fila.unique_key), instante: textoBogotaAInstante(fila.event_time) } : null;
        const ocupadaPorOtra = corregida
            ? ![null, primera?.idmolinete_marcacion].includes(await marcacionRepo.findIdPorUniqueKey(corregida.uniqueKey, conn))
            : false;

        const decision = decidirAjuste({
            actual: primera ? { uniqueKey: primera.unique_key, instante: primera.ocurrido_en } : null,
            siguiente: segunda ? { instante: segunda.ocurrido_en } : null,
            corregida,
            fecha,
            fechaCorregida: corregida?.instante ? fechaLaboral(corregida.instante) : null,
            ocupadaPorOtra
        });
        const base = {
            empleado: { users_company_id: usersCompanyId, cedula: cedulaNormalizada },
            fecha,
            antes: primera ? { hora: hora(primera.ocurrido_en), unique_key: primera.unique_key, lector: primera.lector, accion: primera.accion } : null,
            molinete: corregida ? { hora: corregida.event_time, unique_key: corregida.uniqueKey, lector: corregida.lector, registrado: corregida.create_time } : null
        };
        if (!decision.ajustar) {
            await conn.rollback();
            if (decision.motivo === 'sin_cambios') return { ajustado: false, motivo: MOTIVOS.sin_cambios, ...base };
            throw errorDe(decision.motivo);
        }

        const registradoEnOrigen = textoBogotaAInstante(corregida.create_time);
        await marcacionRepo.actualizarDesdeOrigen(primera.idmolinete_marcacion, {
            uniqueKey: corregida.uniqueKey,
            ocurridoEn: corregida.instante,
            registradoEnOrigen,
            lector: corregida.lector ? String(corregida.lector).slice(0, 60) : null
        }, conn);

        let eventosActualizados = 0;
        let otrasEntradas = [];
        let totales = null;
        if (jornada) {
            eventosActualizados = await eventoRepo.moverEntradaMolinete(jornada.idjornada, primera.ocurrido_en, corregida.instante, conn);
            const { estadoCalculado, eventos } = await calcularEstadoConDatos(usersCompanyId, fecha, jornada.idjornada, ahora, conn);
            await jornadaRepo.actualizarTotales(jornada.idjornada, construirTotales(estadoCalculado, eventos), conn);
            // Una entrada de corrección puesta a mano (p. ej. scripts/corregirEntradaJornada.js) sigue mandando si es
            // más temprana: se avisa para que la quiten.
            otrasEntradas = eventos
                .filter((e) => e.tipo === 'entrada' && e.origen !== 'molinete')
                .map((e) => ({ hora: hora(e.ocurrido_en), origen: e.origen, nota: e.nota }));
            const despues = await jornadaRepo.findByIdParaActualizar(jornada.idjornada, conn);
            totales = {
                idjornada: despues.idjornada,
                estado: despues.estado,
                minutos_tarde: despues.minutos_tarde,
                segundos_tarde: despues.segundos_tarde,
                minutos_trabajados: despues.minutos_trabajados
            };
        }

        await conn.commit();

        notificacionService.notificarCambioJornada(usersCompanyId, 'entrada', { origen: 'molinete' });
        return {
            ajustado: true,
            motivo: null,
            ...base,
            despues: { hora: hora(corregida.instante), unique_key: corregida.uniqueKey },
            eventos_actualizados: eventosActualizados,
            otras_entradas: otrasEntradas,
            jornada: totales
        };
    } catch (error) {
        await conn.rollback();
        throw error;
    } finally {
        conn.release();
    }
}

/**
 * Mi jornada → Estadísticas (§118): si quien entra puede ajustar la primera marcación (por cargo) y su propia cédula,
 * que la pantalla trae por defecto.
 */
async function miAjuste(usersCompanyId) {
    if (!usersCompanyId) return { permitido: false, cedula: null };
    const ficha = await empleadoRepo.findActivo(usersCompanyId);
    const permitido = Boolean(ficha?.cedula) && ajustaSuPrimeraMarcacion(ficha.cargo);
    return { permitido, cedula: permitido ? ficha.cedula : null };
}

/**
 * El mismo ajuste de §99 para los cargos permitidos. Desde §118.1 sobre cualquier cédula; sin cédula, la suya.
 * El permiso se revisa siempre en el servidor, por el cargo de su ficha.
 */
async function ajustarMiPrimeraMarcacion({ usersCompanyId, fecha, cedula = null, ahora = new Date() }) {
    const { permitido, cedula: propia } = await miAjuste(usersCompanyId);
    if (!permitido) throw new NoAutorizadoError('Tu cargo no puede ajustar la marcación del molinete');
    const elegida = String(cedula ?? '').trim() || propia;
    return ajustarPrimeraMarcacion({ cedula: elegida, fecha, ahora });
}

/** Respuesta del intermediario a una lectura pedida (POST /api/integraciones/molinete/v1/ajustes/:id). */
function recibirLectura(id, { marcacion = null, error = null } = {}) {
    return { aceptada: cola.responder(id, { fila: marcacion, error }) };
}

module.exports = { ajustarPrimeraMarcacion, ajustarMiPrimeraMarcacion, miAjuste, leerPrimeraDelDia, recibirLectura };
