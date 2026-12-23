const RedMaestra = require('../models/RedMaestra');
const redMaestra = require('../utils/redMaestra');
const redMaestraBajas = require('../utils/redMaestraBajas');
const { fechaLaboral, combinarFechaHora, sumarDias } = require('../utils/fechaBogota');
// Regla compartida con el retiro que registran los jefes (asistencia.md §59): función pura del dominio.
const { errorFechaRetiroRm } = require('../domain/asistencia/retirosEquipo');


/**
 * Red Maestra (RM) de Claro — solo el admin del Gestor (claude/modulo recursoshumanos.md §52).
 * DOCUMENTO, CÉDULA, NOMBRE, CAMPAÑA y USUARIO SSFF se leen de la ficha de RRHH y aquí no se editan.
 * Desde §73 se guarda además la plantilla tal cual (cédula, nombre, sede, campaña y estado agente de la RM);
 * sede, campaña y estado agente de la RM se pueden corregir desde la ficha.
 */

// "Estado agente" no se edita: sale del estado del contrato en RRHH (utils/redMaestra.estadoAgente).
const CAMPOS_FICHA = ['cargo_rm', 'estado_rm'];
const CAMPOS_REQ = ['estado_requerimiento'];
const MAX_OBSERVACION = 500; // OBSERVACIÓN del requerimiento: texto libre (§73.2)
const MAX_NOVEDADES = 2000;
// Textos de la RM que se editan en la ficha, con su largo máximo (migración 117).
const TEXTOS_RM = { sede_rm: 120, campania_rm: 120, estado_agente_rm: 40 };

const idOpcional = (v) => {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(v);
    return Number.isInteger(n) && n > 0 ? n : NaN;
};

const textoOpcional = (v) => {
    if (v === null || v === undefined) return null;
    const s = String(v).trim();
    return s === '' ? null : s;
};

const fechaValida = (v) => {
    if (v === null || v === undefined || v === '') return null;
    // Desde la API solo AAAA-MM-DD (fechaISO también acepta seriales de Excel, que aquí no aplican).
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(v))) return NaN;
    return redMaestra.fechaISO(String(v)) || NaN;
};

const error = (res, status, message) => res.status(status).json({ success: false, message });

// Quien tiene una observación de NUNCA / FRAUDE no se gestiona en la RM (§74.6): se ve, pero no se le registra nada.
const MENSAJE_NO_GESTIONABLE = 'Este agente no se gestiona en la Red Maestra (tiene una observación de NUNCA o FRAUDE). Se puede consultar, pero no registrar nada.';
const noGestionable = (empleado) => empleado?.gestion_rm === redMaestraBajas.ACCIONES.NO_GESTIONABLE;

/** Lee y valida los ids de lista del body: devuelve { valores } o { mensaje }. */
async function leerOpciones(body, campos) {
    const valores = {};
    for (const campo of campos) {
        const id = idOpcional(body[`${campo}_id`]);
        if (Number.isNaN(id)) return { mensaje: `${redMaestra.CAMPOS_OPCION[campo].etiqueta} no es válido` };
        valores[campo] = id;
    }
    const invalido = await RedMaestra.validarOpciones(valores);
    if (invalido) return { mensaje: `${redMaestra.CAMPOS_OPCION[invalido].etiqueta} no es una opción de esa lista` };
    return { valores };
}

/** Valida el body de un requerimiento: devuelve { data } o { mensaje }. */
async function leerRequerimiento(body) {
    const numero = textoOpcional(body.numero)?.toUpperCase();
    if (!numero) return { mensaje: 'El número de requerimiento es obligatorio' };
    if (numero.length > 40) return { mensaje: 'El número de requerimiento admite máximo 40 caracteres' };
    const fecha = fechaValida(body.fecha_envio);
    if (Number.isNaN(fecha)) return { mensaje: 'La fecha de envío no es válida' };
    const observacion = textoOpcional(body.observacion);
    if (observacion && observacion.length > MAX_OBSERVACION) return { mensaje: `La observación admite máximo ${MAX_OBSERVACION} caracteres` };
    const { valores, mensaje } = await leerOpciones(body, CAMPOS_REQ);
    if (mensaje) return { mensaje };
    return {
        data: {
            numero,
            fecha_envio: fecha,
            observacion,
            estado_requerimiento_id: valores.estado_requerimiento
        }
    };
}

const redMaestraController = {
    async listar(req, res) {
        try {
            await RedMaestra.sincronizarIngresos(); // los agentes nuevos de Claro entran solos (§73.4)
            const registros = await RedMaestra.listar();
            res.json({ success: true, data: registros });
        } catch (e) {
            console.error('Error al listar la Red Maestra:', e);
            error(res, 500, 'Error interno del servidor');
        }
    },

    async getEmpleado(req, res) {
        try {
            const empleado = await RedMaestra.getEmpleado(req.params.id);
            if (!empleado) return error(res, 404, 'Empleado no encontrado');
            res.json({ success: true, data: empleado });
        } catch (e) {
            console.error('Error al obtener la ficha RM:', e);
            error(res, 500, 'Error interno del servidor');
        }
    },

    async guardarFicha(req, res) {
        try {
            const { id } = req.params;
            const actual = await RedMaestra.getEmpleado(id);
            if (!actual) return error(res, 404, 'Empleado no encontrado');
            const novedades = textoOpcional(req.body.novedades);
            if (novedades && novedades.length > MAX_NOVEDADES) {
                return error(res, 400, `Novedades admite máximo ${MAX_NOVEDADES} caracteres`);
            }
            const textosRm = {};
            for (const [campo, max] of Object.entries(TEXTOS_RM)) {
                textosRm[campo] = textoOpcional(req.body[campo])?.toUpperCase() ?? null;
                if (textosRm[campo] && textosRm[campo].length > max) return error(res, 400, `${campo} admite máximo ${max} caracteres`);
            }
            const { valores, mensaje } = await leerOpciones(req.body, CAMPOS_FICHA);
            if (mensaje) return error(res, 400, mensaje);
            // A quien no se gestiona solo se le pueden corregir las novedades (por si la observación fue un error).
            if (noGestionable(actual)) {
                const cambiaOtro = Object.keys(TEXTOS_RM).some((c) => (textosRm[c] ?? null) !== (actual[c] ?? null))
                    || (valores.cargo_rm ?? null) !== (actual.cargo_rm_id ?? null)
                    || (valores.estado_rm ?? null) !== (actual.estado_rm_id ?? null);
                if (cambiaOtro) return error(res, 409, `${MENSAJE_NO_GESTIONABLE} Solo se pueden corregir las novedades.`);
            }
            await RedMaestra.guardarFicha(id, {
                ...textosRm,
                novedades,
                cargo_rm_id: valores.cargo_rm,
                estado_rm_id: valores.estado_rm
            }, req.user.id);
            res.json({ success: true, data: await RedMaestra.getEmpleado(id) });
        } catch (e) {
            console.error('Error al guardar la ficha RM:', e);
            error(res, 500, 'Error interno del servidor');
        }
    },

    async crearRequerimiento(req, res) {
        try {
            const { id } = req.params;
            const empleado = await RedMaestra.getEmpleado(id);
            if (!empleado) return error(res, 404, 'Empleado no encontrado');
            if (noGestionable(empleado)) return error(res, 409, MENSAJE_NO_GESTIONABLE);
            const { data, mensaje } = await leerRequerimiento(req.body);
            if (mensaje) return error(res, 400, mensaje);
            if (await RedMaestra.buscarRequerimiento(id, data.numero)) {
                return error(res, 409, `El requerimiento ${data.numero} ya está registrado para este empleado`);
            }
            await RedMaestra.crearRequerimiento(id, data, req.user.id);
            res.status(201).json({ success: true, data: await RedMaestra.getEmpleado(id) });
        } catch (e) {
            console.error('Error al crear el requerimiento RM:', e);
            error(res, 500, 'Error interno del servidor');
        }
    },

    async actualizarRequerimiento(req, res) {
        try {
            const actual = await RedMaestra.getRequerimiento(req.params.reqId);
            if (!actual) return error(res, 404, 'Requerimiento no encontrado');
            if (noGestionable(await RedMaestra.getEmpleado(actual.users_company_id))) return error(res, 409, MENSAJE_NO_GESTIONABLE);
            const { data, mensaje } = await leerRequerimiento(req.body);
            if (mensaje) return error(res, 400, mensaje);
            if (await RedMaestra.buscarRequerimiento(actual.users_company_id, data.numero, actual.id)) {
                return error(res, 409, `El requerimiento ${data.numero} ya está registrado para este empleado`);
            }
            await RedMaestra.actualizarRequerimiento(actual.id, data);
            res.json({ success: true, data: await RedMaestra.getEmpleado(actual.users_company_id) });
        } catch (e) {
            console.error('Error al actualizar el requerimiento RM:', e);
            error(res, 500, 'Error interno del servidor');
        }
    },

    async eliminarRequerimiento(req, res) {
        try {
            const actual = await RedMaestra.getRequerimiento(req.params.reqId);
            if (!actual) return error(res, 404, 'Requerimiento no encontrado');
            if (noGestionable(await RedMaestra.getEmpleado(actual.users_company_id))) return error(res, 409, MENSAJE_NO_GESTIONABLE);
            await RedMaestra.eliminarRequerimiento(actual.id);
            res.json({ success: true, data: await RedMaestra.getEmpleado(actual.users_company_id) });
        } catch (e) {
            console.error('Error al eliminar el requerimiento RM:', e);
            error(res, 500, 'Error interno del servidor');
        }
    },

    // ── Nuevos ingresos y retiros (§53) ──────────────────────────────────────────────────────

    /**
     * Agentes vigentes de Claro sin el ingreso hecho en la RM (§74.2), sin importar la fecha; desde/hasta (fechas de
     * Bogotá, opcionales) acotan por cuándo RRHH registró la ficha.
     */
    async ingresos(req, res) {
        try {
            const hasta = req.query.hasta ? redMaestra.fechaISO(String(req.query.hasta)) : null;
            const desde = req.query.desde ? redMaestra.fechaISO(String(req.query.desde)) : null;
            if ((req.query.desde && !desde) || (req.query.hasta && !hasta)) return error(res, 400, 'Las fechas no son válidas');
            if (desde && hasta && desde > hasta) return error(res, 400, 'La fecha inicial no puede ser posterior a la final');
            const filas = await RedMaestra.ingresos({
                desdeUtc: desde ? combinarFechaHora(desde, '00:00') : null,
                hastaUtc: hasta ? combinarFechaHora(sumarDias(hasta, 1), '00:00') : null
            });
            res.json({ success: true, desde, hasta, data: filas });
        } catch (e) {
            console.error('Error al listar los nuevos ingresos RM:', e);
            error(res, 500, 'Error interno del servidor');
        }
    },

    async retiros(req, res) {
        try {
            // pendientes=1 (pestaña Retiros, §74.8): los retiros de agentes que todavía no tienen el requerimiento de
            // retiro FINALIZADA, de cualquier mes; al finalizarse pasan a Bajas.
            if (req.query.pendientes === '1') {
                const filas = await RedMaestra.retiros({});
                return res.json({ success: true, data: filas.filter(RedMaestra.sigueEnRetiros) });
            }
            // mes=actual: solo los retiros del mes en curso (§74), se deja por compatibilidad.
            const mesActual = req.query.mes === 'actual';
            const desde = mesActual
                ? redMaestraBajas.inicioDeMes(fechaLaboral(new Date()))
                : (req.query.desde ? redMaestra.fechaISO(String(req.query.desde)) : null);
            const hasta = req.query.hasta ? redMaestra.fechaISO(String(req.query.hasta)) : null;
            if ((req.query.desde && !desde) || (req.query.hasta && !hasta)) return error(res, 400, 'Las fechas no son válidas');
            const filas = await RedMaestra.retiros({ desde, hasta });
            // La pestaña Retiros (mes=actual) muestra solo lo que todavía necesita algo en la RM; lo hecho pasa a
            // Bajas (§74.2).
            res.json({ success: true, data: mesActual ? filas.filter((r) => r.accion_rm !== 'hecha') : filas, desde });
        } catch (e) {
            console.error('Error al listar los retiros RM:', e);
            error(res, 500, 'Error interno del servidor');
        }
    },

    /** El admin registra o corrige la fecha del retiro en la RM (la misma que registran los jefes). */
    async guardarRetiroRm(req, res) {
        try {
            const retiro = await RedMaestra.getRetiroClaro(req.params.id);
            if (!retiro) return error(res, 404, 'El empleado no tiene un retiro de Claro registrado por RRHH');
            if (noGestionable(await RedMaestra.getEmpleado(retiro.id))) return error(res, 409, MENSAJE_NO_GESTIONABLE);
            const fecha = fechaValida(req.body.fecha_retiro_rm);
            if (Number.isNaN(fecha)) return error(res, 400, 'La fecha de retiro en la Red Maestra no es válida');
            const mensaje = errorFechaRetiroRm(fecha, { hoy: fechaLaboral(new Date()), fechaIngreso: retiro.fecha_ingreso });
            if (mensaje) return error(res, 400, mensaje);
            await RedMaestra.guardarFechaRetiroRm(retiro.id, fecha, req.user.id);
            res.json({ success: true, data: await RedMaestra.getEmpleado(retiro.id) });
        } catch (e) {
            console.error('Error al guardar el retiro RM:', e);
            error(res, 500, 'Error interno del servidor');
        }
    },

    // ── Listas ────────────────────────────────────────────────────────────────────────────────

    async getOpciones(req, res) {
        try {
            res.json({
                success: true,
                data: await RedMaestra.getOpciones(),
                campos: Object.entries(redMaestra.CAMPOS_OPCION).map(([campo, c]) => ({ campo, etiqueta: c.etiqueta }))
            });
        } catch (e) {
            console.error('Error al obtener las listas RM:', e);
            error(res, 500, 'Error interno del servidor');
        }
    },

    async crearOpcion(req, res) {
        try {
            const { campo } = req.body;
            const valor = redMaestra.valorOpcion(req.body.valor);
            if (!redMaestra.CAMPOS_OPCION[campo]) return error(res, 400, 'Lista no válida');
            if (!valor) return error(res, 400, 'El valor es obligatorio');
            if (valor.length > 120) return error(res, 400, 'El valor admite máximo 120 caracteres');
            if (await RedMaestra.buscarOpcionPorValor(campo, valor)) return error(res, 409, `"${valor}" ya está en la lista`);
            const id = await RedMaestra.crearOpcion({ campo, valor });
            res.status(201).json({ success: true, data: await RedMaestra.getOpcion(id) });
        } catch (e) {
            console.error('Error al crear la opción RM:', e);
            error(res, 500, 'Error interno del servidor');
        }
    },

    async actualizarOpcion(req, res) {
        try {
            const actual = await RedMaestra.getOpcion(req.params.opcionId);
            if (!actual) return error(res, 404, 'Opción no encontrada');
            const cambios = {};
            if (req.body.valor !== undefined) {
                const valor = redMaestra.valorOpcion(req.body.valor);
                if (!valor) return error(res, 400, 'El valor es obligatorio');
                if (valor.length > 120) return error(res, 400, 'El valor admite máximo 120 caracteres');
                if (await RedMaestra.buscarOpcionPorValor(actual.campo, valor, actual.id)) {
                    return error(res, 409, `"${valor}" ya está en la lista`);
                }
                cambios.valor = valor;
            }
            if (req.body.activo !== undefined) cambios.activo = Boolean(req.body.activo);
            await RedMaestra.actualizarOpcion(actual.id, cambios);
            res.json({ success: true, data: await RedMaestra.getOpcion(actual.id) });
        } catch (e) {
            console.error('Error al actualizar la opción RM:', e);
            error(res, 500, 'Error interno del servidor');
        }
    },

    // ── Excel ─────────────────────────────────────────────────────────────────────────────────

    async exportar(req, res) {
        try {
            const estado = String(req.query.estado_agente || '').toUpperCase();
            if (estado && !['ACTIVO', 'RETIRADO'].includes(estado)) return error(res, 400, 'Estado agente no válido');
            await RedMaestra.sincronizarIngresos();
            const [registros, requerimientos] = await Promise.all([RedMaestra.listar(), RedMaestra.getTodosRequerimientos()]);
            // La descarga es la Red Maestra de agentes: solo quien está en ella (§73.1) y con cargo de agente en
            // RRHH (§73.3); coordinadores, backoffice y otros cargos no salen, tampoco en la hoja de requerimientos.
            // Con estado_agente (ACTIVO / RETIRADO, el filtro de la pantalla) baja solo ese estado (§73.4).
            const agentes = registros.filter((r) => r.en_rm && r.tipo_personal === 'agente'
                && (!estado || r.estado_agente === estado));
            const ids = new Set(agentes.map((r) => r.id));
            // Mismo orden que la pantalla: nuevos por registro en RRHH, retirados por registro/modificación del retiro (§73.6).
            const buffer = redMaestra.generarLibro(redMaestra.ordenarRecientes(agentes), requerimientos.filter((q) => ids.has(q.users_company_id)));
            res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
            res.setHeader('Content-Disposition', `attachment; filename="red_maestra_${fechaLaboral(new Date())}.xlsx"`);
            res.send(buffer);
        } catch (e) {
            console.error('Error al exportar la Red Maestra:', e);
            error(res, 500, 'Error interno del servidor');
        }
    },

    // ── Bajas: Excel de bajas de la RM (§74) ─────────────────────────────────────────────────

    async bajas(req, res) {
        try {
            res.json({ success: true, data: await RedMaestra.bajas() });
        } catch (e) {
            console.error('Error al listar las bajas RM:', e);
            error(res, 500, 'Error interno del servidor');
        }
    },

    /** Lee el Excel de bajas y enlaza cada cédula con su ficha (si la tiene). Lo comparten vista previa y confirmación. */
    async _resolverArchivoBajas(req) {
        if (!req.file) return { status: 400, mensaje: 'Adjunta el archivo Excel' };
        let leido;
        try {
            leido = redMaestraBajas.parsearArchivoBajas(req.file.buffer);
        } catch (e) {
            return { status: 400, mensaje: 'No se pudo leer el archivo. ¿Es un Excel válido y sin contraseña?' };
        }
        if (leido.faltantes.length) return { status: 400, mensaje: `Al archivo le falta la columna ${leido.faltantes.join(', ')}` };
        if (!leido.filas.length) return { status: 400, mensaje: 'El archivo no tiene filas con cédula' };
        const indice = redMaestra.indiceEmpleados(await RedMaestra.getEmpleadosParaCargue());
        const filas = leido.filas.map((f) => {
            const r = redMaestra.buscarEmpleado(indice, f.cedula);
            // Sin ficha en RRHH: solo histórico, sin acción en la RM (§74.5).
            // Con ficha: Pymes = escalado a especialista y NUNCA / FRAUDE = no se gestiona (§74.6).
            return { ...f, users_company_id: r.empleado ? r.empleado.id : null,
                accion_rm: r.empleado
                    ? (redMaestraBajas.gestionRM({ campanias: [f.campania], textos: [f.novedades, f.observacion] })
                        || redMaestraBajas.accionRM({ tipo: 'retiro', ...f }))
                    : 'historico' };
        });
        // FECHA DE ENVIO del Excel = fecha de retiro en la RM (§74.1) de los retirados sin esa fecha.
        const fechasRetiroRm = redMaestraBajas.fechasRetiroRmDelExcel(filas, await RedMaestra.retiros({ conAccion: false }), fechaLaboral(new Date()));
        return { leido, filas, fechasRetiroRm };
    },

    async previewCargueBajas(req, res) {
        try {
            const r = await redMaestraController._resolverArchivoBajas(req);
            if (r.mensaje) return error(res, r.status, r.mensaje);
            const cuenta = (a) => r.filas.filter((f) => f.accion_rm === a).length;
            res.json({
                success: true,
                data: {
                    hoja: r.leido.hoja,
                    total_filas: r.filas.length,
                    cedulas: new Set(r.filas.map((f) => f.cedula)).size,
                    con_ficha: r.filas.filter((f) => f.users_company_id).length,
                    sin_cedula: r.leido.sin_cedula,
                    hechas: cuenta('hecha'),
                    en_tramite: cuenta('en_tramite'),
                    falta: cuenta('falta'),
                    historico: cuenta('historico'),
                    especialista: cuenta('especialista'),
                    no_gestionable: cuenta('no_gestionable'),
                    fechas_retiro_rm: r.fechasRetiroRm.length,
                    columnas_no_encontradas: Object.keys(redMaestraBajas.COLUMNAS_BAJAS).filter((c) => r.leido.columnas[c] === undefined),
                    actual: await RedMaestra.ultimoCargueBajas()
                }
            });
        } catch (e) {
            console.error('Error en la vista previa del cargue de bajas RM:', e);
            error(res, 500, 'Error interno del servidor');
        }
    },

    async confirmarCargueBajas(req, res) {
        try {
            const r = await redMaestraController._resolverArchivoBajas(req);
            if (r.mensaje) return error(res, r.status, r.mensaje);
            const resultado = await RedMaestra.aplicarCargueBajas(r.filas, { archivo: req.file.originalname, userId: req.user.id, fechasRetiroRm: r.fechasRetiroRm });
            res.json({ success: true, data: { ...resultado, sin_cedula: r.leido.sin_cedula.length } });
        } catch (e) {
            console.error('Error al confirmar el cargue de bajas RM:', e);
            error(res, 500, 'Error interno del servidor');
        }
    },

    /** Lee el archivo y lo resuelve contra el Gestor. Lo comparten la vista previa y la confirmación. */
    async _resolverArchivo(req) {
        if (!req.file) return { status: 400, mensaje: 'Adjunta el archivo Excel' };
        let leido;
        try {
            leido = redMaestra.parsearArchivo(req.file.buffer);
        } catch (e) {
            return { status: 400, mensaje: 'No se pudo leer el archivo. ¿Es un Excel válido?' };
        }
        if (redMaestra.esExcelDeBajas(leido.encabezados)) {
            return { status: 400, mensaje: 'Este es el Excel de bajas (trae RQ ESCALADO y ESTADO RQ). Cárgalo en la pestaña Bajas con "Cargar Excel de bajas".' };
        }
        if (leido.faltantes.length) {
            return { status: 400, mensaje: `Al archivo le falta la columna ${leido.faltantes.join(', ')}` };
        }
        if (!leido.filas.length) return { status: 400, mensaje: 'El archivo no tiene filas con datos' };
        const [empleados, opciones, registros, requerimientos] = await Promise.all([
            RedMaestra.getEmpleadosParaCargue(), RedMaestra.getOpciones(), RedMaestra.listar(), RedMaestra.getTodosRequerimientos()
        ]);
        const resuelto = redMaestra.resolverFilas(leido.filas, empleados, opciones);
        // Actualización masiva (§74.7): qué cambia frente a lo guardado. Las filas sin cambios no se escriben y quien
        // no viene en el archivo queda igual.
        const reqs = new Map();
        for (const q of requerimientos) {
            if (!reqs.has(q.users_company_id)) reqs.set(q.users_company_id, []);
            reqs.get(q.users_company_id).push(q);
        }
        const filas = redMaestra.marcarActualizacion(resuelto.filas, new Map(registros.map((r) => [r.id, r])), reqs);
        const validas = filas.filter((f) => !f.errores.length && f.estado_actualizacion !== 'sin_cambios');
        // Solo se crean las opciones nuevas que usan filas que sí se van a cargar.
        const usadas = new Set(validas.flatMap((f) => Object.entries(f.ids).filter(([, v]) => v && v.nuevo).map(([c, v]) => `${c}|${v.nuevo}`)));
        const opcionesNuevas = resuelto.opciones_nuevas.filter((o) => usadas.has(`${o.campo}|${o.valor}`));
        return { leido, filas, validas, opcionesNuevas };
    },

    async previewCargue(req, res) {
        try {
            const r = await redMaestraController._resolverArchivo(req);
            if (r.mensaje) return error(res, r.status, r.mensaje);
            res.json({
                success: true,
                data: {
                    hoja: r.leido.hoja,
                    total_filas: r.filas.length,
                    a_cargar: r.validas.length,
                    con_errores: r.filas.filter((f) => f.errores.length).length,
                    nuevos: r.filas.filter((f) => !f.errores.length && f.estado_actualizacion === 'nuevo').length,
                    con_cambios: r.filas.filter((f) => !f.errores.length && f.estado_actualizacion === 'actualiza').length,
                    sin_cambios: r.filas.filter((f) => !f.errores.length && f.estado_actualizacion === 'sin_cambios').length,
                    con_requerimiento: r.validas.filter((f) => f.requerimiento).length,
                    opciones_nuevas: r.opcionesNuevas.map((o) => ({ ...o, etiqueta: redMaestra.CAMPOS_OPCION[o.campo].etiqueta })),
                    filas: r.filas.map((f) => ({
                        fila: f.fila,
                        cedula: f.cedula,
                        nombre: f.nombre_gestor || f.nombre,
                        estado_rm: f.estado_rm,
                        requerimiento: f.requerimiento,
                        estado_actualizacion: f.estado_actualizacion,
                        cambios: f.cambios,
                        errores: f.errores,
                        advertencias: f.advertencias
                    }))
                }
            });
        } catch (e) {
            console.error('Error en la vista previa del cargue RM:', e);
            error(res, 500, 'Error interno del servidor');
        }
    },

    async confirmarCargue(req, res) {
        try {
            const r = await redMaestraController._resolverArchivo(req);
            if (r.mensaje) return error(res, r.status, r.mensaje);
            if (!r.validas.length) return error(res, 400, 'No hay nada que actualizar: todo lo del archivo ya está guardado o tiene errores');
            const resultado = await RedMaestra.aplicarCargue(r.validas, r.opcionesNuevas, req.user.id);
            res.json({ success: true, data: { ...resultado,
                omitidas: r.filas.filter((f) => f.errores.length).length,
                sin_cambios: r.filas.filter((f) => !f.errores.length && f.estado_actualizacion === 'sin_cambios').length } });
        } catch (e) {
            console.error('Error al confirmar el cargue RM:', e);
            error(res, 500, 'Error interno del servidor');
        }
    }
};

module.exports = redMaestraController;
