const reporteService = require('./reporteHorasExtraService');
const equipoService = require('./equipoService');
const vistaRepo = require('../../repositories/asistencia/vistaHorasExtraRepository');
const equipoRepo = require('../../repositories/asistencia/equipoRepository');
const festivoRepo = require('../../repositories/asistencia/festivoRepository');
const vista = require('../../domain/asistencia/vistaHorasExtra');
const reglas = require('../../domain/asistencia/reporteHorasExtra');
const cumplimiento = require('../../domain/asistencia/cumplimientoHoraExtra');
const { rangoDelMes, sumarMeses, fechaLaboral, sumarDias } = require('../../utils/fechaBogota');
const { ValidacionError, NoAutorizadoError, NoEncontradoError } = require('../../errors/AppError');

// Vista de horas extra (asistencia.md §170): una sola vista para todos los roles que ven horas extra. El mes se arma una
// vez (todas las horas extra en cualquier estado y los domingos y festivos de la malla, con su cumplimiento y lo que se
// paga) y se guarda un minuto en memoria; cada petición aplica el alcance del rol y los filtros, y devuelve ya sumado y
// paginado. El dinero solo sale para financiera (y el admin, como en el reporte de §32); a los demás ni siquiera llega.

const CACHE_MS = 60 * 1000;
const cache = new Map(); // periodo → { vence, promesa }

/** Olvida los meses guardados: después de solicitar, aprobar, rechazar o cancelar, para que la vista lo vea ya. */
function invalidar() {
    cache.clear();
}

async function datosDelMes(periodo) {
    const ahora = Date.now();
    const guardado = cache.get(periodo);
    if (guardado && guardado.vence > ahora) return guardado.promesa;
    const promesa = (async () => {
        const { desde, hasta } = rangoDelMes(periodo);
        const [items, tarifas] = await Promise.all([
            reporteService.itemsDelMes({ desde, hasta }),
            reporteService.tarifasDeRecargo()
        ]);
        const ids = [...new Set(items.map((i) => Number(i.users_company_id)))];
        const fichas = new Map((await vistaRepo.fichas(ids)).map((f) => [Number(f.users_company_id), f]));
        const dias = [];
        for (let f = desde; f <= hasta; f = sumarDias(f, 1)) dias.push(f);
        const festivos = await festivoRepo.sonFestivos(dias);
        return { periodo, desde, hasta, items, fichas, tarifas, festivos, calculado_en: new Date().toISOString() };
    })();
    for (const [clave, valor] of cache) if (valor.vence <= ahora) cache.delete(clave);
    cache.set(periodo, { vence: ahora + CACHE_MS, promesa });
    promesa.catch(() => cache.delete(periodo));
    return promesa;
}

/**
 * Qué personas ve este usuario y qué puede hacer (§170, mismos permisos de siempre):
 * financiera y admin, todos con dinero; Workforce, todos en horas; quien gestiona a alguien (jefe o director), su árbol
 * y solicita; el coordinador, su equipo y su centro de costo (§147); el empleado, solo él.
 */
async function alcanceDe(user) {
    if (!user) throw new NoAutorizadoError('No autenticado');
    if (['financiera', 'admin'].includes(user.role)) {
        return { tipo: 'todos', etiqueta: 'Todo el personal', ids: null, conDinero: true, soloConsulta: true, puedeSolicitar: false };
    }
    if (user.role === 'workforce') {
        return { tipo: 'todos', etiqueta: 'Todo el personal', ids: null, conDinero: false, soloConsulta: true, puedeSolicitar: false };
    }
    const uc = Number(user.users_company_id);
    if (!uc) throw new NoAutorizadoError('Tu cuenta no está vinculada a una ficha de empleado');
    if (await equipoRepo.tieneEmpleadosACargo(uc)) {
        const [arbol, directos] = await Promise.all([equipoRepo.idsDelArbol(uc), equipoRepo.listaEmpleadosACargo(uc)]);
        const ids = new Set(arbol.map(Number));
        const esArbol = ids.size > directos.length;
        return {
            tipo: esArbol ? 'arbol' : 'equipo_directo',
            etiqueta: esArbol ? `Tu árbol: ${ids.size} personas` : 'Tu equipo directo',
            ids, conDinero: false, soloConsulta: false, puedeSolicitar: true
        };
    }
    if (await equipoRepo.tienePersonalACargo(uc)) {
        const personas = await equipoService.personasVistaEquipo(uc);
        return {
            tipo: 'equipo_centro', etiqueta: 'Tu equipo y tu centro de costo',
            ids: new Set(personas.map((p) => Number(p.users_company_id))), conDinero: false, soloConsulta: true, puedeSolicitar: false
        };
    }
    return { tipo: 'propio', etiqueta: 'Solo tú', ids: new Set([uc]), conDinero: false, soloConsulta: true, puedeSolicitar: false };
}

const lista = (v) => (Array.isArray(v) ? v : String(v ?? '').split(',')).map((x) => String(x).trim()).filter(Boolean);
const ids = (v) => [...new Set(lista(v).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
const esFecha = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
const numero = (v) => (v === undefined || v === null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));

/** Filtros de la consulta, ya validados. El rango desde–hasta va dentro del mes del periodo. */
function filtrosDe(query, alcance) {
    const periodo = query.periodo || fechaLaboral(new Date()).slice(0, 7);
    if (!reglas.esPeriodo(periodo)) throw new ValidacionError('El periodo debe tener el formato AAAA-MM');
    const mes = rangoDelMes(periodo);
    const desde = esFecha(query.desde) ? query.desde : null;
    const hasta = esFecha(query.hasta) ? query.hasta : null;
    if ((desde && (desde < mes.desde || desde > mes.hasta)) || (hasta && (hasta < mes.desde || hasta > mes.hasta))) {
        throw new ValidacionError('El rango desde–hasta debe estar dentro del mes del periodo');
    }
    if (desde && hasta && desde > hasta) throw new ValidacionError('La fecha desde no puede ser posterior a la fecha hasta');
    const tipo = vista.TIPOS.includes(query.tipo) ? query.tipo : 'todas';
    const f = {
        periodo, desde, hasta, tipo,
        estados: lista(query.estados).filter((e) => vista.ESTADOS.includes(e)),
        clases: lista(query.clases).filter((c) => reglas.CLASES.includes(c)),
        campanias: ids(query.campanias),
        centros: ids(query.centros),
        cargos: ids(query.cargos),
        jefe: ids(query.jefe)[0] ?? null,
        q: String(query.q ?? '').trim().slice(0, 80) || null
    };
    // Los filtros de dinero solo existen para quien ve dinero.
    if (alcance.conDinero) {
        f.costoMin = numero(query.costo_min);
        f.costoMax = numero(query.costo_max);
        f.sinSalario = query.sin_salario === '1' || query.sin_salario === 'true';
    }
    return f;
}

const hayFiltroDeCosto = (f) => f.costoMin != null || f.costoMax != null || f.sinSalario;

/** El conjunto de la consulta: filas del alcance que pasan los filtros, con y sin el filtro de estado. */
async function conjunto(user, query) {
    const alcance = await alcanceDe(user);
    const f = filtrosDe(query, alcance);
    const datos = await datosDelMes(f.periodo);
    const enAlcance = alcance.ids ? datos.items.filter((i) => alcance.ids.has(Number(i.users_company_id))) : datos.items;
    let sinEstado = enAlcance.filter((i) => vista.pasaFiltros(i, datos.fichas.get(Number(i.users_company_id)), f, { sinEstado: true }));
    let base = f.estados.length ? sinEstado.filter((i) => f.estados.includes(i.estado)) : sinEstado;
    const opciones = { conDinero: alcance.conDinero, tarifas: datos.tarifas, clases: f.clases.length ? f.clases : null };
    if (hayFiltroDeCosto(f)) {
        const permitidos = new Set(vista.filasPorPersona(base, datos.fichas, opciones)
            .filter((fila) => vista.pasaFiltrosDeCosto(fila, f)).map((fila) => fila.users_company_id));
        base = base.filter((i) => permitidos.has(Number(i.users_company_id)));
        sinEstado = sinEstado.filter((i) => permitidos.has(Number(i.users_company_id)));
    }
    return { alcance, f, datos, enAlcance, sinEstado, base, opciones };
}

function totalesConDinero(filas, conDinero) {
    const t = vista.totalesDe(filas);
    return conDinero ? { ...t, ...vista.dineroPorClase(filas) } : t;
}

function alcanceVisible(alcance, enAlcance, extra = {}) {
    return {
        tipo: alcance.tipo,
        etiqueta: alcance.etiqueta,
        personas: alcance.ids ? alcance.ids.size : new Set(enAlcance.map((i) => Number(i.users_company_id))).size,
        solo_consulta: alcance.soloConsulta,
        con_dinero: alcance.conDinero,
        puede_solicitar: alcance.puedeSolicitar,
        ...extra
    };
}

/** Mosaicos, conteo por estado, horas por clase y por día, tarifas vigentes y opciones de los filtros. */
async function resumen(user, query) {
    const { alcance, f, datos, enAlcance, sinEstado, base, opciones } = await conjunto(user, query);
    const filas = vista.filasPorPersona(base, datos.fichas, opciones);
    const totales = totalesConDinero(filas, alcance.conDinero);
    const hoy = fechaLaboral(new Date());
    const desde = f.desde || datos.desde;
    const hasta = f.hasta || datos.hasta;

    let costoAnterior = null;
    if (alcance.conDinero) {
        // El mismo filtro el mes anterior, completo (sin desde–hasta).
        const anterior = await conjunto(user, { ...query, periodo: sumarMeses(f.periodo, -1), desde: undefined, hasta: undefined });
        costoAnterior = vista.totalesDe(vista.filasPorPersona(anterior.base, anterior.datos.fichas, anterior.opciones)).total_dinero ?? 0;
    }
    const enAlcanceIds = new Set(enAlcance.map((i) => Number(i.users_company_id)));
    return {
        success: true,
        periodo: f.periodo, desde, hasta, hoy,
        calculado_en: datos.calculado_en,
        alcance: alcanceVisible(alcance, enAlcance),
        kpis: {
            horas: totales.total_horas,
            empleados: totales.empleados,
            cumplimiento_pct: totales.cumplimiento_pct,
            aprobadas_horas: totales.aprobadas_horas,
            cumplidas_horas: totales.cumplidas_horas,
            por_cumplir: totales.por_cumplir,
            por_cumplir_horas: totales.por_cumplir_horas,
            por_aprobar: totales.pendientes,
            ...(alcance.conDinero ? {
                costo_total: totales.total_dinero ?? 0,
                costo_mes_anterior: costoAnterior,
                variacion_pct: costoAnterior > 0 ? Math.round(((totales.total_dinero - costoAnterior) / costoAnterior) * 1000) / 10 : null
            } : {})
        },
        totales,
        por_estado: vista.porEstado(sinEstado),
        por_clase: vista.porClase(totales, { conDinero: alcance.conDinero }),
        por_dia: vista.porDia(base, { desde, hasta, hoy, festivos: datos.festivos, clases: opciones.clases }),
        tarifa: vista.infoTarifa(datos.tarifas, hoy < datos.hasta ? hoy : datos.hasta),
        opciones: vista.opcionesDeFiltro([...enAlcanceIds].map((id) => datos.fichas.get(id)).filter(Boolean))
    };
}

const porPaginaDe = (v, porDefecto = 50) => Math.min(Math.max(1, Number(v) || porDefecto), 200);

function assertAgrupar(agrupar) {
    if (!vista.AGRUPACIONES.includes(agrupar)) throw new ValidacionError('Agrupación no válida');
}

/**
 * La tabla: grupos de "Agrupar por" con sus totales, paginados, y el total de todo el filtro. Con agrupar=empleado,
 * la lista de personas paginada.
 */
async function grupos(user, query) {
    const agrupar = query.agrupar || 'campania';
    assertAgrupar(agrupar);
    const { alcance, datos, enAlcance, base, opciones } = await conjunto(user, query);
    const filas = vista.filasPorPersona(base, datos.fichas, opciones);
    const comun = {
        success: true, agrupar,
        alcance: alcanceVisible(alcance, enAlcance),
        total_empleados: filas.length,
        totales: totalesConDinero(filas, alcance.conDinero)
    };
    if (agrupar === 'empleado') {
        const pagina = vista.paginar(filas, query.page, porPaginaDe(query.por_pagina));
        return { ...comun, empleados: pagina.items, paginacion: { ...pagina, items: undefined } };
    }
    const pagina = vista.paginar(vista.grupos(base, datos.fichas, agrupar, opciones), query.page, porPaginaDe(query.por_pagina));
    return { ...comun, grupos: pagina.items, paginacion: { ...pagina, items: undefined } };
}

/** Las personas de un grupo (y del centro de costo, en campañas), paginadas: "Cargar más empleados de …". */
async function empleadosDelGrupo(user, query) {
    const agrupar = query.agrupar || 'campania';
    assertAgrupar(agrupar);
    if (query.grupo === undefined || query.grupo === '') throw new ValidacionError('Falta el grupo');
    const { datos, base, opciones } = await conjunto(user, query);
    const items = vista.itemsDelGrupo(base, datos.fichas, agrupar, query.grupo, query.subgrupo || null);
    const pagina = vista.paginar(vista.filasPorPersona(items, datos.fichas, opciones), query.page, porPaginaDe(query.por_pagina, 5));
    return { success: true, empleados: pagina.items, paginacion: { ...pagina, items: undefined } };
}

const sinSalario = ({ salario, ...resto }) => resto; // eslint-disable-line no-unused-vars

/**
 * Panel lateral y detalle de la fila: las horas extra y los domingos de una persona en el periodo (con el rango
 * desde–hasta, sin los demás filtros), con la traza de cada solicitud, su resumen por clase y su línea de mando.
 */
async function empleado(user, empleadoId, query) {
    const id = Number(empleadoId);
    const alcance = await alcanceDe(user);
    if (alcance.ids && !alcance.ids.has(id)) throw new NoEncontradoError('Empleado no encontrado');
    const f = filtrosDe({ periodo: query.periodo, desde: query.desde, hasta: query.hasta }, alcance);
    const datos = await datosDelMes(f.periodo);
    const items = datos.items
        .filter((i) => Number(i.users_company_id) === id && vista.pasaFiltros(i, null, f))
        .sort((a, b) => a.fecha.localeCompare(b.fecha) || String(a.hora_inicio ?? '').localeCompare(String(b.hora_inicio ?? '')));
    const ficha = datos.fichas.get(id) || (await vistaRepo.fichas([id]))[0];
    if (!ficha && items.length === 0) throw new NoEncontradoError('Empleado no encontrado');

    const traza = new Map((await vistaRepo.trazaDe(items.filter((i) => i.idhora_extra).map((i) => i.idhora_extra)))
        .map((t) => [t.idhora_extra, t]));
    const opciones = { conDinero: alcance.conDinero, tarifas: datos.tarifas };
    const fila = vista.filasPorPersona(items, datos.fichas, opciones)[0] ?? null;
    const totales = fila ? totalesConDinero([fila], alcance.conDinero) : null;
    const lineas = items.map((i) => {
        const t = traza.get(i.idhora_extra);
        const linea = {
            clave: i.clave, tipo: i.tipo, tipo_dia: i.tipo_dia ?? null, idhora_extra: i.idhora_extra ?? null,
            fecha: i.fecha, hora_inicio: i.hora_inicio, hora_fin: i.hora_fin, estado: i.estado,
            tramos: i.tramos, pagados: i.pagados,
            minutos_solicitados: i.minutos_solicitados ?? null, minutos_aprobados: i.minutos_aprobados ?? null,
            minutos_cumplidos: i.minutos_cumplidos ?? null,
            minutos_programados: i.minutos_programados ?? null, minutos_trabajados: i.minutos_trabajados ?? null,
            minutos_pagados: i.minutos_pagados ?? null, sin_descanso: i.sin_descanso ?? null,
            minutos_presente: i.minutos_presente ?? null, minutos_pagados: i.minutos_pagados ?? null,
            entrada: i.entrada ?? null, ultimo_registro: i.ultimo_registro ?? null, ultimo_origen: i.ultimo_origen ?? null, novedad: i.novedad ?? null,
            // §173: el día de turno con noche: la franja nocturna y lo que se paga de recargo.
            noche_desde: i.noche_desde ?? null, noche_hasta: i.noche_hasta ?? null, minutos_rn: i.minutos_rn ?? null,
            motivo: i.motivo ?? null, comentario_director: t?.comentario_director ?? i.comentario_director ?? null
        };
        if (t) {
            Object.assign(linea, {
                solicitante: t.solicitante, solicitado_en: t.creado_en,
                aprobador: t.aprobador, decidido_en: t.fecha_decision
            });
        }
        return linea;
    });
    const fichaVisible = ficha ? { ...ficha } : {};
    const salario = items[0]?.salario ?? null;
    return {
        success: true,
        periodo: f.periodo,
        con_dinero: alcance.conDinero,
        empleado: {
            ...fichaVisible,
            ...(alcance.conDinero ? { salario, valor_hora: fila?.valor_hora ?? (salario ? reglas.valorHora(salario) : 0) } : {})
        },
        resumen: fila ? (alcance.conDinero ? fila : sinSalario(fila)) : null,
        por_clase: totales ? vista.porClase(totales, { conDinero: alcance.conDinero }) : [],
        lineas
    };
}

/**
 * Excel de la vista: el mismo libro del reporte de horas extra (§32, mismas hojas y columnas) con las filas que dejan
 * el alcance y los filtros. La hoja de horas extra lleva las aprobadas y los domingos, como el reporte; la de
 * cumplimiento, todas las solicitudes del filtro.
 */
async function excel(user, query) {
    const { alcance, f, datos, base, opciones } = await conjunto(user, query);
    const delReporte = base.filter((i) => i.tipo === 'malla' || !['pendiente', 'rechazada', 'cancelada'].includes(i.estado));
    const filas = vista.filasPorPersona(delReporte, datos.fichas, opciones).map((fila) => {
        const suyos = delReporte.filter((i) => Number(i.users_company_id) === fila.users_company_id);
        const detalle = suyos.filter((i) => i.tipo === 'solicitada')
            .map((i) => ({ estado: i.estado_cumplimiento, minutos_aprobados: i.minutos_aprobados, minutos_cumplidos: i.minutos_cumplidos }));
        const motivos = [...new Set(suyos.map((i) => (i.motivo || '').trim()).filter(Boolean))];
        return {
            ...fila,
            aclaraciones: motivos.length ? motivos.join(' | ') : null,
            cumplimiento: {
                ...cumplimiento.resumenDe(detalle),
                domingos: suyos.filter((i) => i.tipo === 'malla').map((i) => ({ ...i, estado: i.estado_domingo, tipo: i.tipo_dia })),
                // §173: el recargo nocturno del turno, para la hoja "Recargo nocturno" y la columna "RN de turno (h)".
                turnos: suyos.filter((i) => i.tipo === 'turno').map((i) => ({ ...i, estado: i.estado_turno })),
                rn_turno_minutos: suyos.filter((i) => i.tipo === 'turno').reduce((acc, i) => acc + (Number(i.minutos_rn) || 0), 0)
            }
        };
    }).sort((a, b) => (a.campania ?? '').localeCompare(b.campania ?? '') || (a.nombre ?? '').localeCompare(b.nombre ?? ''));
    const porCampania = new Map();
    for (const fila of filas) {
        const clave = fila.idcampania ?? 'sin';
        if (!porCampania.has(clave)) porCampania.set(clave, { campania: fila.campania || 'Sin campaña', filas: [] });
        porCampania.get(clave).filas.push(fila);
    }
    const reporte = {
        filas,
        por_campania: [...porCampania.values()].map((g) => ({ campania: g.campania, totales: reglas.totalesDe(g.filas) })),
        totales: reglas.totalesDe(filas)
    };
    const nombresCampania = f.campanias.map((id) => datos.fichas.size && [...datos.fichas.values()].find((x) => Number(x.idcampania) === id)?.campania).filter(Boolean);
    return reporteService.libroHorasExtra({
        periodo: f.periodo,
        campania: nombresCampania.length ? nombresCampania.join(', ') : 'Todas',
        reporte,
        auditoria: base.filter((i) => i.tipo === 'solicitada'),
        conDinero: alcance.conDinero
    });
}

module.exports = { resumen, grupos, empleadosDelGrupo, empleado, excel, invalidar, alcanceDe, filtrosDe };
