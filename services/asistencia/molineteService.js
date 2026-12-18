const db = require('../../config/db');
const lecturasPendientes = require('./molineteLecturasPendientes');
const { configurado } = require('../../config/molinete');
const origenRepo = require('../../repositories/asistencia/molineteOrigenRepository');
const marcacionRepo = require('../../repositories/asistencia/molineteMarcacionRepository');
const jornadaRepo = require('../../repositories/asistencia/jornadaRepository');
const eventoRepo = require('../../repositories/asistencia/jornadaEventoRepository');
const horarioRepo = require('../../repositories/asistencia/horarioAsignadoRepository');
const horaExtraRepo = require('../../repositories/asistencia/horaExtraRepository');
const parametroRepo = require('../../repositories/asistencia/parametroRepository');
const empleadoRepo = require('../../repositories/asistencia/empleadoRepository');
const { asislock, molinete } = require('../../domain/asistencia');
const { calcularEstadoConDatos, construirTotales } = require('./jornadaCalculo');
const notificacionService = require('./notificacionService');
const cierreService = require('./cierreService');
const { fechaLaboral, combinarFechaHora, textoBogotaAInstante, instanteATextoBogota } = require('../../utils/fechaBogota');
const integracion = require('../../config/integracionMolinete');
const { crearVigilancia } = require('./molineteVigilancia');
const { fichasPorCedula } = require('./fichaPorCedulaService');

const vigilancia = crearVigilancia({ alertaMin: integracion.alertaSinContactoMin });

// Molinete (ZKBioSecurity) → asistencia del staff (asistencia.md §54). El backend lee la base del
// molinete cada pocos segundos (no hay forma de que el molinete avise: la base es de un tercero y
// el usuario es de solo consulta) y cada marcación nueva entra a la jornada en su propia
// transacción, igual que un aviso de AsisLock. Con el aviso por socket, el monitor del empleado
// arranca segundos después de poner la huella.

const LOTE = 500;
const MAX_INTENTOS_POR_CARRERA = 2;
const PARAMETROS_DEFECTO = { molinete_intervalo_seg: 2, molinete_solape_seg: 120 };

async function parametros(conn = db) {
    return {
        ...asislock.PARAMETROS_DEFECTO,
        ...PARAMETROS_DEFECTO,
        ...(await parametroRepo.obtener(conn))
    };
}

async function procesarEnTransaccion(fila, ahora) {
    const conn = await db.getConnection();
    try {
        await conn.beginTransaction();
        if (await marcacionRepo.existeParaActualizar(fila.unique_key, conn)) {
            await conn.commit();
            return { resultado: 'duplicado' };
        }

        const instante = textoBogotaAInstante(fila.event_time);
        const sentido = molinete.sentidoDeLector(fila.lector);
        const copia = {
            uniqueKey: fila.unique_key,
            pin: fila.pin ? String(fila.pin).slice(0, 30) : null,
            cedula: asislock.normalizarCedula(fila.cedula)?.slice(0, 30) ?? null,
            departamento: fila.departamento ? String(fila.departamento).trim().slice(0, 60) : null,
            lector: fila.lector ? String(fila.lector).slice(0, 60) : null,
            sentido,
            ocurridoEn: instante,
            registradoEnOrigen: textoBogotaAInstante(fila.create_time),
            usersCompanyId: null,
            jornadaId: null,
            accion: null,
            motivo: null
        };
        const finalizar = async (resultado, extra = {}) => {
            await marcacionRepo.guardar({ ...copia, ...extra, resultado }, conn);
            await conn.commit();
            return { resultado, accion: extra.accion ?? null, motivo: extra.motivo ?? null };
        };

        if (!instante) return finalizar('rechazado', { motivo: 'hora_invalida' });
        const params = await parametros(conn);
        const motivoHora = asislock.motivoRechazoHora(instante, ahora, params);
        if (motivoHora) return finalizar('rechazado', { motivo: motivoHora });

        const empleados = copia.cedula ? await empleadoRepo.findPorNumeroIdentificacion(copia.cedula, conn) : [];
        if (empleados.length === 0) return finalizar('rechazado', { motivo: 'empleado_no_encontrado' });
        if (empleados.length > 1) return finalizar('rechazado', { motivo: 'cedula_ambigua' });
        const usersCompanyId = empleados[0];

        const fecha = fechaLaboral(instante);
        let jornada = await jornadaRepo.findHoyParaActualizar(usersCompanyId, fecha, conn);
        const eventos = jornada ? await eventoRepo.findByJornada(jornada.idjornada, conn) : [];
        const horario = await horarioRepo.findByEmpleadoYFecha(usersCompanyId, fecha, conn);
        const horasExtraAprobadas = await horaExtraRepo.findAprobadasPorEmpleadoYFecha(usersCompanyId, fecha, conn);

        const decision = molinete.decidirMarcacion({ eventos, horario, instante, sentido, fecha, horasExtraAprobadas, parametros: params });
        if (!decision.accion) {
            return finalizar('ignorado', { usersCompanyId, jornadaId: jornada?.idjornada ?? null, motivo: decision.motivo });
        }
        if (decision.eventos.length === 0) {
            // Cruce intermedio: queda en la copia (cuenta para la trazabilidad), sin tocar la jornada.
            // Igual se avisa: el detalle del día lista los cruces y debe mostrarlo sin recargar.
            const respuesta = await finalizar('registrado', { usersCompanyId, jornadaId: jornada?.idjornada ?? null, accion: decision.accion, motivo: decision.motivo });
            notificacionService.notificarCambioJornada(usersCompanyId, 'cruce_molinete', { origen: 'molinete' });
            return respuesta;
        }

        if (!jornada) {
            // Si otra pasada crea la misma jornada a la vez, choca con uq_jornada_empleado_fecha y
            // se reintenta (procesar).
            const idjornada = await jornadaRepo.crear(
                { usersCompanyId, fecha, horarioAsignadoId: horario?.idhorario_asignado ?? null },
                conn
            );
            jornada = { idjornada };
        }

        for (const tipo of decision.eventos) {
            await eventoRepo.insertar({
                jornadaId: jornada.idjornada,
                tipo,
                origen: 'molinete',
                nota: `Molinete ${copia.lector ?? ''}`.trim().slice(0, 255),
                ip: null,
                userAgent: 'Molinete',
                ocurridoEn: instante
            }, conn);
        }

        const { estadoCalculado, eventos: actualizados } = await calcularEstadoConDatos(usersCompanyId, fecha, jornada.idjornada, ahora, conn);
        await jornadaRepo.actualizarTotales(jornada.idjornada, construirTotales(estadoCalculado, actualizados), conn);

        const respuesta = await finalizar('registrado', { usersCompanyId, jornadaId: jornada.idjornada, accion: decision.accion });
        notificacionService.notificarCambioJornada(usersCompanyId, decision.eventos[decision.eventos.length - 1], { origen: 'molinete' });
        return respuesta;
    } catch (error) {
        await conn.rollback();
        throw error;
    } finally {
        conn.release();
    }
}

async function procesar(fila, ahora) {
    for (let intento = 1; ; intento++) {
        try {
            return await procesarEnTransaccion(fila, ahora);
        } catch (error) {
            // Otra pasada creó la misma jornada o la misma marcación a la vez: al reintentar, la
            // fila ya existe y la idempotencia resuelve.
            const carrera = error.code === 'ER_DUP_ENTRY' || error.code === 'ER_LOCK_DEADLOCK';
            if (carrera && intento < MAX_INTENTOS_POR_CARRERA) continue;
            throw error;
        }
    }
}

/**
 * Una pasada: trae del molinete lo registrado desde la última marcación copiada (menos el solape)
 * y lo procesa en orden cronológico. La primera vez, sin nada copiado, arranca en el inicio del día
 * de hoy: el histórico del molinete no se importa.
 * @returns {{ leidas: number, resultados: Object }}
 */
// Desde dónde leer: la última marcación copiada menos el solape o, sin nada copiado, el inicio de hoy.
async function inicioDeLectura(params, ahora) {
    const ultimo = await marcacionRepo.ultimoRegistradoEnOrigen();
    return ultimo
        ? new Date(new Date(ultimo).getTime() - params.molinete_solape_seg * 1000)
        : combinarFechaHora(fechaLaboral(ahora), '00:00:00');
}

// Un mismo lote puede traer marcaciones de un equipo que entregó tarde: se aplican por la hora de la
// marcación, no por la de llegada.
const porHoraDeMarcacion = (a, b) => a.event_time.localeCompare(b.event_time) || a.create_time.localeCompare(b.create_time);

async function sincronizar(ahora = new Date()) {
    if (!configurado) return { leidas: 0, resultados: {}, apagado: true };
    const params = await parametros();
    const desde = await inicioDeLectura(params, ahora);

    const leidas = await origenRepo.findDesde(instanteATextoBogota(desde), molinete.areasDeLectura(params), LOTE);
    leidas.sort(porHoraDeMarcacion);

    const resultados = {};
    const filas = await filtrarPorArea(leidas, params, (clave) => { resultados[clave] = (resultados[clave] || 0) + 1; });
    for (const fila of filas) {
        try {
            const { resultado, accion } = await procesar(fila, ahora);
            const clave = accion ? `${resultado}:${accion}` : resultado;
            resultados[clave] = (resultados[clave] || 0) + 1;
        } catch (error) {
            // Una marcación con problemas no frena a las demás. No quedó copiada, así que se relee
            // mientras siga dentro del solape; si las siguientes empujan el "desde" más allá, se
            // pierde (la lectura directa está apagada desde §80; el intermediario sí reintenta).
            console.error(`[molinete] Error procesando ${fila.unique_key}:`, error.message);
            resultados.error = (resultados.error || 0) + 1;
        }
    }
    return { leidas: leidas.length, resultados };
}

/**
 * Para el intermediario del servidor del molinete (asistencia.md §80): desde dónde leer
 * (create_time en hora de Bogotá, sin zona), qué áreas, cada cuánto y cuántas por envío. Así el
 * intermediario no guarda estado: si se reinicia, pregunta y sigue donde iba.
 */
async function estadoLectura(ahora = new Date()) {
    vigilancia.contacto();
    const params = await parametros();
    return {
        desde: instanteATextoBogota(await inicioDeLectura(params, ahora)),
        departamentos: molinete.areasDeLectura(params),
        intervalo_seg: params.molinete_intervalo_seg,
        lote: integracion.lotePorEnvio,
        // Lecturas de ZKBio que espera el Gestor (ajuste de la primera marcación, §117). Un intermediario viejo las ignora.
        ajustes_pendientes: lecturasPendientes.cola.listar()
    };
}

/** Revisa cada minuto que el intermediario siga reportando (solo log; ver molineteVigilancia). */
function iniciarVigilancia() {
    setInterval(() => vigilancia.revisar(), 60000).unref();
}

const texto = (v) => (v === undefined || v === null ? null : String(v));

// Las columnas de molineteOrigenRepository.findDesde, como texto.
const filaDeMarcacion = (m) => ({
    unique_key: texto(m.unique_key),
    pin: texto(m.pin),
    cedula: texto(m.cedula),
    departamento: texto(m.departamento),
    lector: texto(m.lector),
    event_time: m.event_time,
    create_time: m.create_time
});

/**
 * Deja las marcaciones que entran a la asistencia (asistencia.md §112):
 * las de un área de staff, todas; las de un área "por persona" (AGENTES CLARO, SERVGENERALES…),
 * solo las de quien según su ficha no marca por AsisLock —un jefe o un auxiliar de servicios
 * generales mal ubicado en ZKBio—; las de los agentes se guardan como ignoradas, sin ficha, para que la
 * marca de agua avance; las de cualquier otra área no entran. Una consulta de ficha por cédula por lote.
 */
async function filtrarPorArea(filas, params, contar) {
    // cédula → { aceptada, usersCompanyId }: la ficha se guarda también en la copia del agente (§137), para
    // mostrar su paso por el molinete junto a la entrada de AsisLock. Cédula exacta o PPT con el 600 (§69).
    const porCedula = new Map();
    const fichaDe = async (cedulaCruda) => {
        const cedula = asislock.normalizarCedula(cedulaCruda);
        if (!cedula) return { aceptada: false, usersCompanyId: null };
        if (!porCedula.has(cedula)) {
            const ids = await fichasPorCedula(cedula);
            const ficha = ids.length === 1 ? await empleadoRepo.findActivo(ids[0]) : null;
            porCedula.set(cedula, { aceptada: molinete.aceptarPorFicha(ficha), usersCompanyId: ficha ? ids[0] : null });
        }
        return porCedula.get(cedula);
    };
    const aceptada = async (cedulaCruda) => (await fichaDe(cedulaCruda)).aceptada;
    const quedan = [];
    const noStaff = [];
    for (const fila of filas) {
        const tratamiento = molinete.tratamientoPorArea(fila.departamento, params);
        if (tratamiento === 'procesar' || (tratamiento === 'por_persona' && await aceptada(fila.cedula))) {
            quedan.push(fila);
        } else if (tratamiento === 'descartar') {
            contar('fuera_de_area');
        } else {
            noStaff.push(fila);
        }
    }
    // Las de agentes se guardan como ignoradas, con su ficha pero sin jornada: si no, la marca de agua no pasa de ellas y el
    // intermediario las volvería a mandar en cada pasada hasta que llegue una del staff.
    const copias = [];
    for (const fila of noStaff) {
        const copia = copiaIgnorada(fila);
        if (copia) copias.push({ ...copia, usersCompanyId: (await fichaDe(fila.cedula)).usersCompanyId });
    }
    const nuevas = await marcacionRepo.guardarIgnoradas(copias);
    for (let i = 0; i < noStaff.length; i++) contar(i < nuevas ? 'no_staff' : 'duplicado');
    return quedan;
}

function copiaIgnorada(fila) {
    const registradoEnOrigen = textoBogotaAInstante(fila.create_time);
    if (!fila.unique_key || !registradoEnOrigen) return null;
    return {
        uniqueKey: fila.unique_key,
        pin: fila.pin ? String(fila.pin).slice(0, 30) : null,
        cedula: asislock.normalizarCedula(fila.cedula)?.slice(0, 30) ?? null,
        departamento: fila.departamento ? String(fila.departamento).trim().slice(0, 60) : null,
        lector: fila.lector ? String(fila.lector).slice(0, 60) : null,
        sentido: molinete.sentidoDeLector(fila.lector),
        ocurridoEn: textoBogotaAInstante(fila.event_time),
        registradoEnOrigen,
        motivo: 'no_staff'
    };
}

/**
 * Marcaciones que empuja el intermediario (asistencia.md §80): las mismas filas de
 * molineteOrigenRepository.findDesde y el mismo procesar() que la lectura directa, así que un
 * reenvío no duplica nada (llave unique_key). Lo de agentes queda guardado como ignorado, sin
 * ficha (filtrarPorArea).
 * @returns {{ recibidas: number, resultados: Object, errores: Array }}
 */
async function recibirLote(marcaciones, ahora = new Date()) {
    const params = await parametros();
    const recibidas = marcaciones.map(filaDeMarcacion).sort(porHoraDeMarcacion);

    const resultados = {};
    const errores = [];
    const contar = (clave) => { resultados[clave] = (resultados[clave] || 0) + 1; };
    const filas = await filtrarPorArea(recibidas, params, contar);
    for (const fila of filas) {
        try {
            const { resultado, accion } = await procesar(fila, ahora);
            contar(accion ? `${resultado}:${accion}` : resultado);
        } catch (error) {
            // No quedó copiada, pero el "desde" puede avanzar por las demás del lote: el intermediario
            // la guarda en su cola de reintentos y la reenvía aparte. Al cliente solo va un código; el
            // detalle (que puede traer SQL) queda en el log.
            console.error(`[molinete] Error procesando ${fila.unique_key}:`, error.message);
            contar('error');
            errores.push({ unique_key: fila.unique_key, error: 'error_interno' });
        }
    }
    const { duplicado = 0 } = resultados;
    if (filas.length > duplicado) console.log('[molinete] intermediario', JSON.stringify(resultados));
    return { recibidas: recibidas.length, resultados, errores };
}

/**
 * Recuperación a mano de marcaciones que el Gestor no leyó porque la persona está en ZKBio en un
 * área que no se lee (SERVGENERALES, AGENTES CLARO…; asistencia.md §112). Mismo procesar() que el
 * intermediario, pero sin el filtro de área: quien corre el script ya eligió las filas. Idempotente
 * por unique_key. Una marcación anterior a la entrada ya registrada pasa a ser la entrada; con la
 * jornada ya cerrada (salida o cierre del día) se ignora, así que se corre el mismo día.
 *
 * Sin `aplicar` no escribe: dice por cada fila si ya está copiada y a qué ficha iría.
 * @returns {Array<{ fila, ya_copiada?, fichas?, resultado?, accion?, motivo? }>}
 */
// retroactivo (§134): días pasados de quien pasó a marcar por molinete (Pymes). La copia guardada como agente
// (ignorada, no_staff) se vuelve a procesar; cada marcación se evalúa a su propia hora —sin el límite de atraso—
// y al final los días pasados se cierran como en el cierre nocturno (salida en la última marcación). Las
// ausencias que dejó el cierre toman la entrada y se recalculan.
async function recuperarMarcaciones({ marcaciones, aplicar = false, retroactivo = false, ahora = new Date() }) {
    const filas = marcaciones.map(filaDeMarcacion).sort(porHoraDeMarcacion);
    const salida = [];
    const diasTocados = new Map();
    const yaCopiada = async (uniqueKey) => {
        const copia = await marcacionRepo.findCopiaPorUniqueKey(uniqueKey);
        if (!copia) return false;
        return !(retroactivo && copia.resultado === 'ignorado' && copia.motivo === 'no_staff');
    };
    // Quien marca por AsisLock (agente, asesor, coordinador) no toma su asistencia del molinete: su marcación solo se
    // guarda informativa, con su ficha, como en la lectura en vivo (§137). Sin esto, recuperar el día de un agente le
    // abría la jornada con el molinete (caso Angie Díaz, §154).
    const usaAsislockPorFicha = new Map();
    const esAgente = async (usersCompanyId) => {
        if (!usaAsislockPorFicha.has(usersCompanyId)) {
            const ficha = await empleadoRepo.findActivo(usersCompanyId);
            usaAsislockPorFicha.set(usersCompanyId, Boolean(ficha) && !molinete.aceptarPorFicha(ficha));
        }
        return usaAsislockPorFicha.get(usersCompanyId);
    };
    for (const fila of filas) {
        const cedula = asislock.normalizarCedula(fila.cedula);
        const fichas = cedula ? await empleadoRepo.findPorNumeroIdentificacion(cedula) : [];
        const agente = fichas.length === 1 && await esAgente(fichas[0]);
        if (!aplicar) {
            salida.push({ fila, ya_copiada: agente ? Boolean(await marcacionRepo.findCopiaPorUniqueKey(fila.unique_key)) : await yaCopiada(fila.unique_key), fichas, agente });
            continue;
        }
        if (agente) {
            const copia = copiaIgnorada(fila);
            const nuevas = copia ? await marcacionRepo.guardarIgnoradas([{ ...copia, usersCompanyId: fichas[0] }]) : 0;
            salida.push({ fila, resultado: nuevas ? 'ignorado' : 'duplicado', motivo: 'no_staff · usa AsisLock, informativa' });
            continue;
        }
        try {
            let ahoraFila = ahora;
            if (retroactivo) {
                await marcacionRepo.borrarIgnoradaNoStaff(fila.unique_key);
                const instante = textoBogotaAInstante(fila.event_time);
                if (instante) ahoraFila = new Date(Math.min(instante.getTime() + 60000, ahora.getTime()));
            }
            const r = await procesar(fila, ahoraFila);
            salida.push({ fila, ...r });
            if (retroactivo && r.resultado === 'registrado' && fichas.length === 1) {
                if (!diasTocados.has(fichas[0])) diasTocados.set(fichas[0], new Set());
                diasTocados.get(fichas[0]).add(fechaLaboral(textoBogotaAInstante(fila.event_time)));
            }
        } catch (error) {
            salida.push({ fila, resultado: 'error', motivo: error.message });
        }
    }
    // Días pasados: se cierran como lo haría el cierre nocturno. El de hoy lo cierra el cierre de esta noche.
    const diasCerrados = [];
    const hoy = fechaLaboral(ahora);
    for (const [usersCompanyId, fechas] of diasTocados) {
        for (const fecha of [...fechas].filter((f) => f < hoy).sort()) {
            const cierre = await cierreService.normalizarSiEsPasada(usersCompanyId, fecha, ahora);
            diasCerrados.push({ users_company_id: usersCompanyId, fecha, estado: cierre?.estado ?? 'sin cambios' });
        }
    }
    salida.diasCerrados = diasCerrados;
    return salida;
}

let temporizador = null;

/**
 * Lectura continua dentro del proceso del backend. Cada pasada espera a que termine la anterior
 * (setTimeout, no setInterval). Un error de conexión se registra y se reintenta más espaciado.
 */
function iniciar() {
    if (!configurado || temporizador) return false;
    let fallasSeguidas = 0;
    const pasada = async () => {
        let intervalo = PARAMETROS_DEFECTO.molinete_intervalo_seg;
        try {
            intervalo = (await parametros()).molinete_intervalo_seg;
            const { leidas, resultados } = await sincronizar();
            if (fallasSeguidas > 0) console.log('[molinete] Conexión recuperada');
            fallasSeguidas = 0;
            // El solape relee las últimas en cada pasada: solo se registra cuando hubo algo nuevo.
            const { duplicado = 0, ...nuevas } = resultados;
            if (leidas > duplicado) console.log('[molinete]', JSON.stringify(nuevas));
        } catch (error) {
            fallasSeguidas++;
            if (fallasSeguidas === 1 || fallasSeguidas % 60 === 0) {
                console.error(`[molinete] Error en la lectura (${fallasSeguidas} seguidas):`, error.message);
            }
        }
        // Tras fallas seguidas se espacia hasta 1 minuto para no insistir contra un servidor caído.
        const espera = fallasSeguidas > 0 ? Math.min(60, intervalo * 2 ** Math.min(fallasSeguidas, 4)) : intervalo;
        temporizador = setTimeout(pasada, espera * 1000);
    };
    temporizador = setTimeout(pasada, 0);
    return true;
}

function detener() {
    if (temporizador) clearTimeout(temporizador);
    temporizador = null;
}

/** Verificación de la conexión (scripts/sincronizarMolinete.js --verificar). */
async function verificar() {
    if (!configurado) return { configurado: false };
    return { configurado: true, ...(await origenRepo.probar()) };
}

/**
 * Las marcaciones del backoffice que se guardaron como de agente (§139), con la forma de las filas del molinete
 * (horas en texto de Bogotá), para pasarlas por recuperarMarcaciones con `retroactivo`.
 */
async function marcacionesGuardadasSoloBiometrico() {
    const filas = await marcacionRepo.findIgnoradasDeSoloBiometrico();
    return filas.map((m) => ({
        unique_key: texto(m.unique_key),
        pin: texto(m.pin),
        cedula: texto(m.cedula),
        departamento: texto(m.departamento),
        lector: texto(m.lector),
        event_time: instanteATextoBogota(new Date(m.ocurrido_en)).slice(0, 19),
        create_time: instanteATextoBogota(new Date(m.registrado_en_origen)).slice(0, 23)
    }));
}

module.exports = { sincronizar, iniciar, detener, verificar, estadoLectura, recibirLote, recuperarMarcaciones, marcacionesGuardadasSoloBiometrico, iniciarVigilancia, configurado };
