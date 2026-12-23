const reporteRepo = require('../../repositories/asistencia/reporteHorasExtraRepository');
const horaExtraRepo = require('../../repositories/asistencia/horaExtraRepository');
const horaExtraService = require('./horaExtraService');
const cumplimiento = require('../../domain/asistencia/cumplimientoHoraExtra');
const horarioAsignadoRepo = require('../../repositories/asistencia/horarioAsignadoRepository');
const novedadEquipoRepo = require('../../repositories/asistencia/novedadEquipoRepository');
const festivoRepo = require('../../repositories/asistencia/festivoRepository');
const recargoTarifaRepo = require('../../repositories/asistencia/recargoTarifaRepository');
const parametroRepo = require('../../repositories/asistencia/parametroRepository');
const ventanaNocturnaRepo = require('../../repositories/asistencia/ventanaNocturnaRepository');
const semanaMalla = require('../../domain/asistencia/semanaMalla');
const recargoNocturno = require('../../domain/asistencia/recargoNocturnoTurno');
const reglas = require('../../domain/asistencia').reporteHorasExtra;
const vistaReglas = require('../../domain/asistencia/vistaHorasExtra');
const { rangoDelMes, instanteATextoBogota, minutosDesdeMedianoche } = require('../../utils/fechaBogota');
const { ValidacionError } = require('../../errors/AppError');
const reportesExcel = require('../../domain/asistencia/reportesExcel');
const XLSX = require('xlsx');

// Reporte mensual de horas extras (asistencia.md §32). Se calcula en vivo con las horas aprobadas
// del mes: no hay envío ni aprobación. El jefe ve su equipo; financiera ve a todos (o por campaña)
// y, además, el costo en dinero por campaña y totales.

function assertPeriodo(periodo) {
    if (!reglas.esPeriodo(periodo)) throw new ValidacionError('El periodo debe tener el formato AAAA-MM');
}

/** Reporte del equipo de un jefe de área, en horas (sin dinero). */
async function miReporte({ jefeUsersCompanyId, periodo }) {
    assertPeriodo(periodo);
    const { desde, hasta } = rangoDelMes(periodo);
    const crudas = await crudasDelMes({ jefeId: jefeUsersCompanyId, desde, hasta });
    const filas = crudas.map((c) => ({ ...reglas.filaReporte(datosEmpleado(c), c.minutos, { porTarifa: c.porTarifa }), cumplimiento: c.cumplimiento }));
    return { periodo, filas, totales: reglas.totalesDe(filas) };
}

/**
 * Reporte para financiera: el mismo que ve el jefe pero de todos los empleados (o de una campaña),
 * con el valor en dinero de cada hora extra, agrupado por campaña y con totales.
 */
// `conDinero: false` (Workforce, recursoshumanos §65): solo horas, sin valor hora, pesos ni salario.
// Siempre trae `por_estado`: cuántas horas extra del mes hay en cada estado (pendiente, por cumplir, cumplida, no
// cumplida, rechazada, cancelada) y sus horas (§124). Con `estado`, en vez del reporte por empleado trae
// `horas_extra`: una fila por hora extra de ese estado.
// `conPorEstado: false` (Home de financiera, Excel completo) se salta la consulta de la auditoría si no hay `estado`.
async function reporteFinanciera({ periodo, campaniaId = null, conDinero = true, estado = null, conPorEstado = true }) {
    assertPeriodo(periodo);
    assertEstado(estado);
    const { desde, hasta } = rangoDelMes(periodo);
    // Financiera ve todas las aprobadas (también por cumplir y no cumplidas) y decide a quién paga (§113.1); los
    // totales solo suman lo cumplido.
    const esDomingo = estado in cumplimiento.ESTADOS_DOMINGO;
    const conResumen = Boolean(estado) || conPorEstado;
    // Los domingos se calculan una vez: sirven al reporte por empleado y a los cuadros de domingos (§126).
    const domingos = await domingosDelMes({ campaniaId, desde, hasta, soloPagables: false });
    const [crudas, auditoria] = await Promise.all([
        estado ? [] : crudasDelMes({ campaniaId, desde, hasta, soloPagables: false, domingos }),
        conResumen ? auditoriaDelMes({ campaniaId, desde, hasta }) : null
    ]);
    const base = {
        periodo, con_dinero: conDinero, estado,
        ...(conResumen ? { por_estado: { ...cumplimiento.resumenPorCategoria(auditoria), ...cumplimiento.resumenDomingos(domingos) } } : {})
    };
    if (esDomingo) {
        return { ...base, domingos: domingos.filter((d) => cumplimiento.filtroDomingoDe(d.estado) === estado).map(({ salario, aclaraciones, ...d }) => d) }; // eslint-disable-line no-unused-vars
    }
    if (estado) return { ...base, horas_extra: horasExtraDeEstado(auditoria, estado) };
    const filas = crudas.map((c) => {
        const fila = { ...reglas.filaReporte(datosEmpleado(c), c.minutos, { conDinero, porTarifa: c.porTarifa }), cumplimiento: c.cumplimiento };
        if (!conDinero) delete fila.salario;
        return fila;
    });
    return {
        ...base,
        filas,
        por_campania: agruparPorCampania(filas),
        totales: reglas.totalesDe(filas)
    };
}

function assertEstado(estado) {
    if (estado && !cumplimiento.CATEGORIAS.includes(estado) && !(estado in cumplimiento.ESTADOS_DOMINGO)) throw new ValidacionError('Estado de hora extra no válido');
}

// Las horas extra de la auditoría en un estado, sin salario (Workforce no lo ve y la lista no lo necesita).
function horasExtraDeEstado(auditoria, estado) {
    return auditoria
        .filter((h) => h.categoria === estado)
        .map(({ salario, aclaraciones, ...h }) => h); // eslint-disable-line no-unused-vars
}

/**
 * Excel de un solo estado (§124): una hoja con las horas extra de ese estado (las columnas de la hoja
 * "Cumplimiento") y el resumen del mes por estado.
 */
async function excelDeEstado({ periodo, campaniaId, estado }) {
    if (estado in cumplimiento.ESTADOS_DOMINGO) return excelDeDomingos({ periodo, campaniaId, estado });
    const reporte = await reporteFinanciera({ periodo, campaniaId, conDinero: false, estado });
    const etiqueta = reportesExcel.ETIQUETA_CATEGORIA[estado];
    const libro = XLSX.utils.book_new();
    const ws = XLSX.utils.json_to_sheet(reportesExcel.filasCumplimiento(reporte.horas_extra), { header: reportesExcel.ENCABEZADOS_CUMPLIMIENTO });
    ws['!cols'] = reportesExcel.ENCABEZADOS_CUMPLIMIENTO.map((h) => ({ wch: h === 'Nombre' || h === 'Motivo' ? 36 : Math.max(10, h.length + 2) }));
    ws['!autofilter'] = { ref: ws['!ref'] };
    XLSX.utils.book_append_sheet(libro, ws, etiqueta.slice(0, 31));
    const { cantidad, horas } = reporte.por_estado[estado];
    const resumen = XLSX.utils.aoa_to_sheet([
        ['Periodo', periodo],
        ['Campaña', campaniaId ? (reporte.horas_extra[0]?.campania || String(campaniaId)) : 'Todas'],
        ['Estado', etiqueta],
        ['Horas extra', cantidad],
        ['Horas', horas],
        [],
        ['Horas extra del mes por estado', 'Cantidad', 'Horas'],
        ...cumplimiento.CATEGORIAS.map((c) => [reportesExcel.ETIQUETA_CATEGORIA[c], reporte.por_estado[c].cantidad, reporte.por_estado[c].horas])
    ]);
    resumen['!cols'] = [{ wch: 32 }, { wch: 14 }, { wch: 12 }];
    XLSX.utils.book_append_sheet(libro, resumen, 'Resumen');
    return {
        nombre: `horas_extra_${periodo}_${estado}.xlsx`,
        buffer: XLSX.write(libro, { type: 'buffer', bookType: 'xlsx', compression: true })
    };
}

/** Excel de los domingos cumplidos o no cumplidos (§126): la hoja "Domingos" de ese filtro y su resumen. */
async function excelDeDomingos({ periodo, campaniaId, estado }) {
    const reporte = await reporteFinanciera({ periodo, campaniaId, conDinero: false, estado });
    const etiqueta = reportesExcel.ETIQUETA_CATEGORIA[estado];
    const libro = XLSX.utils.book_new();
    const ws = XLSX.utils.json_to_sheet(reportesExcel.filasDomingos(reporte.domingos), { header: reportesExcel.ENCABEZADOS_DOMINGOS });
    ws['!cols'] = reportesExcel.ENCABEZADOS_DOMINGOS.map((h) => ({ wch: h === 'Nombre' ? 36 : Math.max(10, h.length + 2) }));
    ws['!autofilter'] = { ref: ws['!ref'] };
    XLSX.utils.book_append_sheet(libro, ws, etiqueta.slice(0, 31));
    const resumen = XLSX.utils.aoa_to_sheet([
        ['Periodo', periodo],
        ['Campaña', campaniaId ? (reporte.domingos[0]?.campania || String(campaniaId)) : 'Todas'],
        ['Filtro', etiqueta],
        ['Domingos', reporte.por_estado[estado].cantidad],
        [estado === 'domingo_cumplido' ? 'Horas pagadas' : 'Horas programadas', reporte.por_estado[estado].horas]
    ]);
    resumen['!cols'] = [{ wch: 24 }, { wch: 14 }];
    XLSX.utils.book_append_sheet(libro, resumen, 'Resumen');
    return {
        nombre: `horas_extra_${periodo}_${estado}.xlsx`,
        buffer: XLSX.write(libro, { type: 'buffer', bookType: 'xlsx', compression: true })
    };
}

/** El mismo reporte en Excel (hoja "Horas extra" y hoja "Resumen"). Con `estado`, solo las de ese estado (§124). */
async function excelFinanciera({ periodo, campaniaId = null, conDinero = true, estado = null }) {
    assertPeriodo(periodo);
    assertEstado(estado);
    if (estado) return excelDeEstado({ periodo, campaniaId, estado });
    const reporte = await reporteFinanciera({ periodo, campaniaId, conDinero, conPorEstado: false });
    const { desde, hasta } = rangoDelMes(periodo);
    const auditoria = await auditoriaDelMes({ campaniaId, desde, hasta });
    return libroHorasExtra({
        periodo,
        campania: campaniaId ? (reporte.por_campania[0]?.campania || String(campaniaId)) : 'Todas',
        reporte, auditoria, conDinero
    });
}

/**
 * El libro del Excel de horas extra (hojas Horas extra, Cumplimiento, Domingos y festivos y Resumen). Lo usan el reporte
 * de financiera y la vista de horas extra con sus filtros (§170): mismas hojas y columnas, solo cambian las filas.
 * `reporte` = { filas, por_campania, totales } con las filas en el formato de reporteFinanciera.
 */
function libroHorasExtra({ periodo, campania, reporte, auditoria, conDinero }) {
    const libro = XLSX.utils.book_new();
    const header = reportesExcel.encabezadosHorasExtra({ conDinero });
    const ws = XLSX.utils.json_to_sheet(reportesExcel.filasHorasExtra(reporte.filas, { conDinero }), { header });
    ws['!cols'] = header.map((h) => ({ wch: h === 'Nombre' ? 36 : Math.max(10, Math.min(h.length + 2, 30)) }));
    ws['!autofilter'] = { ref: ws['!ref'] };
    XLSX.utils.book_append_sheet(libro, ws, 'Horas extra');
    const wsCumplimiento = XLSX.utils.json_to_sheet(reportesExcel.filasCumplimiento(auditoria), { header: reportesExcel.ENCABEZADOS_CUMPLIMIENTO });
    wsCumplimiento['!cols'] = reportesExcel.ENCABEZADOS_CUMPLIMIENTO.map((h) => ({ wch: h === 'Nombre' || h === 'Motivo' ? 36 : Math.max(10, h.length + 2) }));
    wsCumplimiento['!autofilter'] = { ref: wsCumplimiento['!ref'] };
    XLSX.utils.book_append_sheet(libro, wsCumplimiento, 'Cumplimiento');
    // Domingos de la malla (§125): llegada, último registro y si cumplió, uno por fila.
    const filasDomingos = reportesExcel.filasDomingos(reporte.filas.flatMap((f) => (f.cumplimiento?.domingos ?? []).map((d) => ({ ...f, ...d }))));
    if (filasDomingos.length > 0) {
        const wsDomingos = XLSX.utils.json_to_sheet(filasDomingos, { header: reportesExcel.ENCABEZADOS_DOMINGOS });
        wsDomingos['!cols'] = reportesExcel.ENCABEZADOS_DOMINGOS.map((h) => ({ wch: h === 'Nombre' ? 36 : Math.max(10, h.length + 2) }));
        wsDomingos['!autofilter'] = { ref: wsDomingos['!ref'] };
        XLSX.utils.book_append_sheet(libro, wsDomingos, 'Domingos y festivos');
    }
    // Recargo nocturno del turno (§173): un día por fila, para cruzarlo con "HORAS RECARGO NOCTURNO ROTATIVO" de nómina.
    const turnos = reporte.filas.flatMap((f) => (f.cumplimiento?.turnos ?? []).map((t) => ({ ...f, ...t })));
    if (turnos.length > 0) {
        const wsNoche = XLSX.utils.json_to_sheet(reportesExcel.filasRecargoNocturno(turnos), { header: reportesExcel.ENCABEZADOS_RECARGO_NOCTURNO });
        wsNoche['!cols'] = reportesExcel.ENCABEZADOS_RECARGO_NOCTURNO.map((h) => ({ wch: h === 'Nombre' ? 36 : Math.max(10, h.length + 2) }));
        wsNoche['!autofilter'] = { ref: wsNoche['!ref'] };
        XLSX.utils.book_append_sheet(libro, wsNoche, 'Recargo nocturno');
    }
    const rnTurno = reglas.horasDeMinutos(turnos.reduce((acc, t) => acc + (Number(t.minutos_rn) || 0), 0));
    const t = reporte.totales;
    const resumen = XLSX.utils.aoa_to_sheet([
        ['Periodo', periodo],
        ['Campaña', campania],
        ['Empleados', t.empleados],
        ['Total horas', t.total_horas],
        ...(conDinero ? [['Total $', t.total_dinero ?? 0]] : []),
        ...reportesExcel.resumenAuditoria(auditoria),
        [],
        ['Campaña', 'Empleados', 'Horas', ...(conDinero ? ['Costo $'] : [])],
        ...reporte.por_campania.map((g) => [g.campania, g.totales.empleados, g.totales.total_horas, ...(conDinero ? [g.totales.total_dinero ?? 0] : [])]),
        // §173, al final para no mover las filas de arriba.
        [],
        ['Recargo nocturno de turno (h)', rnTurno],
        ['Extra nocturna dom/fest (h)', t.extras_nocturnas_dominicales_festivas ?? 0]
    ]);
    resumen['!cols'] = [{ wch: 30 }, { wch: 14 }, { wch: 12 }, { wch: 16 }];
    XLSX.utils.book_append_sheet(libro, resumen, 'Resumen');
    return {
        nombre: `horas_extra_${periodo}.xlsx`,
        buffer: XLSX.write(libro, { type: 'buffer', bookType: 'xlsx', compression: true })
    };
}

/**
 * Auditoría del mes para financiera (§113.1): todas las horas extra del mes en cualquier estado —pendientes,
 * por cumplir, cumplidas, no cumplidas, rechazadas y canceladas—, una fila por hora extra, para conciliar lo
 * solicitado y aprobado con lo cumplido.
 */
/**
 * Vista de horas extra (§170): todas las horas extra del mes en cualquier estado y los domingos y festivos de la malla,
 * una fila por cada una, con su estado de la vista, sus tramos clasificados, lo que se paga y lo que necesitan la
 * auditoría y la hoja de domingos del Excel. Sin filtros de personas: la vista los aplica después (alcance y filtros).
 */
async function itemsDelMes({ desde, hasta }, ahora = new Date()) {
    const [horasExtra, domingos] = await Promise.all([
        reporteRepo.horasExtraDelMes({ desde, hasta, estados: ['pendiente', 'aprobada', 'rechazada', 'cancelada'] }),
        domingosDelMes({ desde, hasta, soloPagables: false }, ahora)
    ]);
    const tramosPorId = new Map();
    for (const t of await horaExtraRepo.findTramosPorHorasExtra(horasExtra.map((h) => h.idhora_extra))) {
        if (!tramosPorId.has(t.idhora_extra)) tramosPorId.set(t.idhora_extra, []);
        tramosPorId.get(t.idhora_extra).push({ clase: t.clase, minutos: Number(t.minutos) || 0 });
    }
    const novedades = await novedadesDe(horasExtra, desde, hasta);
    const opc = await opcionesCumplimiento();
    const items = [];
    for (const he of horasExtra) {
        const tramos = tramosPorId.get(he.idhora_extra) || [];
        const r = he.estado === 'aprobada'
            ? cumplimiento.conNovedad(cumplimiento.evaluarCumplimiento(he, he.jornada, ahora, opc), cumplimiento.novedadDelDia(novedades, he.users_company_id, he.fecha))
            : null;
        const pagable = Boolean(r) && cumplimiento.esPagable(r.estado);
        const parte = r?.estado === 'parcial' ? await tramosDeLaParte(he, r, tramos) : [];
        items.push({
            ...datosEmpleado(he),
            clave: `he-${he.idhora_extra}`,
            tipo: 'solicitada',
            idhora_extra: he.idhora_extra,
            fecha: he.fecha,
            hora_inicio: hhmm(he.hora_inicio),
            hora_fin: hhmm(he.hora_fin),
            estado: vistaReglas.estadoDeHoraExtra(he.estado, r?.estado),
            categoria: cumplimiento.categoriaDe(he.estado, r?.estado),
            estado_cumplimiento: r?.estado ?? null,
            tramos,
            pagados: pagable ? cumplimiento.tramosDelReporte(r, tramos, parte) : [],
            minutos_solicitados: Number(he.minutos_estimados) || 0,
            minutos_aprobados: r ? r.minutos_aprobados : 0,
            minutos_cumplidos: pagable ? r.minutos_cumplidos : 0,
            // §171: lo que estuvo de verdad, lo que se paga con la regla de los 35 min y de dónde salió el último registro.
            minutos_presente: r ? r.minutos_cumplidos : 0,
            minutos_pagados: pagable ? (r.minutos_pagados ?? r.minutos_cumplidos) : 0,
            entrada: cumplimiento.horaTexto(he.jornada?.entrada ?? null),
            ultimo_registro: r?.ultimo_registro ?? null,
            ultimo_origen: r?.ultimo_origen ?? null,
            novedad: r?.novedad ?? null,
            motivo: he.motivo || null,
            comentario_director: he.comentario_director || null
        });
    }
    for (const d of domingos) {
        const pagables = cumplimiento.esPagable(d.estado);
        const pagados = pagables ? [
            { clase: 'dominicales_festivas', minutos: d.minutos_dominical },
            { clase: 'extras_dominicales_festivas', minutos: d.minutos_extra_dominical },
            { clase: 'extras_nocturnas_dominicales_festivas', minutos: d.minutos_extra_nocturna_dominical || 0 }
        ].filter((t) => t.minutos > 0) : [];
        items.push({
            ...d,
            clave: `dom-${d.users_company_id}-${d.fecha}`,
            tipo: 'malla',
            tipo_dia: d.tipo,
            hora_inicio: d.hora_entrada,
            hora_fin: d.hora_salida,
            estado: vistaReglas.estadoDeDomingo(d.estado),
            estado_domingo: d.estado,
            tramos: pagados,
            pagados
        });
    }
    // Recargo nocturno del turno ordinario (§173): una fila por persona y día con noche trabajada.
    for (const t of await turnosNocturnosDelMes({ desde, hasta, horasExtra, domingos }, ahora)) {
        const pagados = [{ clase: 'recargo_nocturno', minutos: t.minutos_rn }];
        items.push({
            ...t,
            clave: `rn-${t.users_company_id}-${t.fecha}`,
            tipo: 'turno',
            hora_inicio: t.hora_entrada,
            hora_fin: t.hora_salida,
            estado: vistaReglas.ESTADO_TURNO,
            estado_turno: t.estado,
            tramos: pagados,
            pagados,
            minutos_programados: t.minutos_noche_programados,
            minutos_pagados: t.minutos_rn
        });
    }
    return items;
}

async function auditoriaDelMes({ campaniaId = null, desde, hasta }, ahora = new Date()) {
    const horasExtra = await reporteRepo.horasExtraDelMes({
        campaniaId, desde, hasta, estados: ['pendiente', 'aprobada', 'rechazada', 'cancelada']
    });
    const novedades = await novedadesDe(horasExtra, desde, hasta);
    const opc = await opcionesCumplimiento();
    return horasExtra.map((he) => {
        const r = he.estado === 'aprobada'
            ? cumplimiento.conNovedad(cumplimiento.evaluarCumplimiento(he, he.jornada, ahora, opc), cumplimiento.novedadDelDia(novedades, he.users_company_id, he.fecha))
            : null;
        return {
            ...datosEmpleado(he),
            fecha: he.fecha,
            hora_inicio: hhmm(he.hora_inicio),
            hora_fin: hhmm(he.hora_fin),
            categoria: cumplimiento.categoriaDe(he.estado, r?.estado),
            estado_cumplimiento: r?.estado ?? null,
            minutos_solicitados: he.minutos_estimados,
            minutos_aprobados: r ? r.minutos_aprobados : 0,
            minutos_cumplidos: r && cumplimiento.esPagable(r.estado) ? r.minutos_cumplidos : 0,
            ultimo_registro: r?.ultimo_registro ?? null,
            novedad: r?.novedad ?? null,
            motivo: he.motivo || null,
            comentario_director: he.comentario_director || null
        };
    });
}

const sinMinutos = () => Object.fromEntries(reglas.CLASES.map((c) => [c, 0]));
const horaMinuto = (instante) => instanteATextoBogota(instante).slice(11, 16);
const fechaTexto = (f) => (f instanceof Date ? f.toISOString().slice(0, 10) : String(f).slice(0, 10));
const hhmm = (hora) => (hora ? String(hora).slice(0, 5) : null);

/**
 * Tramos de la parte cumplida de una hora extra parcial: esa sub-franja se clasifica con el mismo
 * clasificador de la solicitud (si se fue antes, quizá no alcanzó la parte nocturna). Si no se puede
 * clasificar (sin ventana nocturna para la fecha), se reparten los tramos aprobados en proporción.
 */
// Mínimo de minutos de la hora a medias para pagarla completa (§171), del parámetro.
async function opcionesCumplimiento() {
    const p = await parametroRepo.obtener();
    const minimo = Number(p.minutos_minimos_hora_extra);
    return { minimoMinutos: Number.isFinite(minimo) && minimo > 0 ? minimo : cumplimiento.MINIMO_HORA_POR_DEFECTO };
}

// Desde qué fecha se paga la noche del turno y de los domingos y festivos (§173): parámetro recargo_nocturno_desde
// (migración 132). Sin el parámetro no se calcula y todo sale como antes; los meses anteriores a esa fecha tampoco cambian.
async function inicioRecargoNocturno() {
    const v = String((await parametroRepo.obtener()).recargo_nocturno_desde ?? '').trim();
    return /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null;
}

async function contextoNoche() {
    const inicio = await inicioRecargoNocturno();
    return inicio ? { inicio, ventanas: await ventanaNocturnaRepo.todas() } : null;
}

// La ventana nocturna vigente en `fecha` (la de vigencia más reciente que ya empezó).
function ventanaEn(ventanas, fecha) {
    let elegida = null;
    for (const v of ventanas) if (v.desde <= fecha) elegida = v;
    return elegida;
}

// Minutos nocturnos (programados y trabajados) del turno de una fila de la malla con su jornada.
function nocheDelTurno(d, ventana, excluir = []) {
    const j = d.jornada;
    return recargoNocturno.minutosNocturnosDelTurno({
        entrada: d.hora_entrada,
        salida: d.hora_salida,
        minutosAlmuerzo: d.minutos_almuerzo,
        presenciaDesde: j?.entrada ? minutosDesdeMedianoche(j.entrada, d.fecha) : null,
        presenciaHasta: j?.ultimo_registro ? minutosDesdeMedianoche(j.ultimo_registro, d.fecha) : null,
        ventanaNocturna: ventana,
        excluir
    });
}

/**
 * Recargo nocturno del turno ordinario (§173): un registro por persona y día con noche trabajada dentro del turno de la
 * malla, desde el parámetro recargo_nocturno_desde. Se paga lo trabajado (entrada → último registro) sin pasar de lo
 * programado, y solo si el día se cumplió o fue parcial (como el domingo, §125). El domingo sin descanso en la semana no
 * entra: su noche va como extra nocturna dominical (HEN-F) en `domingosDelMes`. `horasExtra`: las del mes, para no contar
 * dos veces la noche de una hora extra aprobada dentro del turno (ya es recargo nocturno); `domingos`: los de
 * `domingosDelMes`.
 */
async function turnosNocturnosDelMes({ jefeId = null, campaniaId = null, desde, hasta, horasExtra = [], domingos = [] }, ahora = new Date()) {
    const noche = await contextoNoche();
    if (!noche || hasta < noche.inicio) return [];
    const desdeNoche = desde < noche.inicio ? noche.inicio : desde;
    const vigentes = [ventanaEn(noche.ventanas, desdeNoche), ...noche.ventanas.filter((v) => v.desde > desdeNoche && v.desde <= hasta)].filter(Boolean);
    if (vigentes.length === 0) return [];
    // El filtro de SQL toma la noche más amplia del rango; el dominio cuenta con la de cada día.
    const nocheInicio = vigentes.map((v) => v.inicio).sort()[0];
    const nocheFin = vigentes.map((v) => v.fin).sort().reverse()[0];
    const filas = await reporteRepo.turnosNocturnos({ jefeId, campaniaId, desde: desdeNoche, hasta, nocheInicio: `${nocheInicio}:00`, nocheFin: `${nocheFin}:00` });
    if (filas.length === 0) return [];
    const novedades = await novedadesDe(filas, desdeNoche, hasta);
    const sinDescanso = new Set(domingos.filter((x) => x.tipo === 'domingo' && x.sin_descanso).map((x) => `${x.users_company_id}|${x.fecha}`));
    const franjasHe = new Map();
    for (const he of horasExtra) {
        const f = he.estado === 'aprobada' ? recargoNocturno.franjaEnMinutos(hhmm(he.hora_inicio), hhmm(he.hora_fin)) : null;
        if (!f) continue;
        const k = `${he.users_company_id}|${he.fecha}`;
        franjasHe.set(k, [...(franjasHe.get(k) || []), f]);
    }
    const lista = [];
    for (const d of filas) {
        const clave = `${d.users_company_id}|${d.fecha}`;
        const ventana = ventanaEn(noche.ventanas, d.fecha);
        if (sinDescanso.has(clave) || !ventana) continue;
        const programados = semanaMalla.minutosDelDia({ esDescanso: false, horaEntrada: d.hora_entrada, horaSalida: d.hora_salida, minutosAlmuerzo: d.minutos_almuerzo });
        const r = cumplimiento.conNovedad(cumplimiento.evaluarDomingo({ ...d, minutos_programados: programados }, ahora),
            cumplimiento.novedadDelDia(novedades, d.users_company_id, d.fecha));
        if (!cumplimiento.esPagable(r.estado)) continue;
        // En domingo o festivo la hora extra dentro del turno es dominical: su noche sí lleva el recargo (D2, 225 %).
        const n = nocheDelTurno(d, ventana, d.es_domingo || d.es_festivo ? [] : (franjasHe.get(clave) || []));
        if (n.trabajados <= 0) continue;
        lista.push({
            ...datosEmpleado(d),
            fecha: d.fecha,
            tipo_dia: d.es_domingo ? 'domingo' : (d.es_festivo ? 'festivo' : 'ordinario'),
            hora_entrada: hhmm(d.hora_entrada),
            hora_salida: hhmm(d.hora_salida),
            noche_desde: ventana.inicio,
            noche_hasta: ventana.fin,
            estado: r.estado,
            entrada: r.entrada,
            ultimo_registro: r.ultimo_registro,
            ultimo_origen: r.ultimo_origen ?? null,
            minutos_noche_programados: n.programados,
            minutos_rn: n.trabajados
        });
    }
    return lista;
}

// La parte que se paga, clasificada: desde que llegó hasta lo cumplido más el redondeo de los 35 minutos (§171).
async function tramosDeLaParte(he, resultado, aprobados) {
    try {
        return await horaExtraService.calcularTramos(he.users_company_id, he.fecha,
            horaMinuto(resultado.cumplido_desde), horaMinuto(resultado.pagado_hasta ?? resultado.cumplido_hasta));
    } catch (error) {
        console.error(`[reporte horas extra] No se pudo clasificar la parte cumplida de #${he.idhora_extra}:`, error.message);
        return aprobados;
    }
}

/**
 * Horas extra del mes que la persona cumplió, más los domingos trabajados con turno (§107).
 *
 * Una hora extra aprobada entra al reporte cuando su franja terminó y la jornada de ese día ya no está abierta, y
 * cuenta lo cumplido entre la entrada y el último registro del día (§113): completa si cumplió, la parte que estuvo
 * si se fue antes (reclasificada). Las programadas y las no cumplidas no entran (§113.1): se ven en "Horas extra" y en
 * la hoja de auditoría del Excel. Cada persona lleva además `cumplimiento` con el detalle de cada hora extra pagada
 * (aprobado, cumplido, estado y último registro).
 *
 * El domingo de una semana de 42 h va como dominical al 90 % y lo que la semana pasa de 42 h, hasta las horas del
 * domingo, como extra dominical al 115 %. No necesitan solicitud ni aprobación: salen del horario cargado y entran
 * cuando la jornada del domingo termina (finalizada); cuenta lo trabajado hasta lo programado.
 */
// `domingos`: los de `domingosDelMes` si ya se calcularon (financiera los usa también para los filtros, §126).
// Tarifas de recargos con vigencia (migración 128, §169). Sin la tabla (migración pendiente) se paga con la tarifa
// por defecto del dominio, para no tumbar el reporte.
async function tarifasDeRecargo() {
    try {
        return await recargoTarifaRepo.todas();
    } catch (error) {
        if (error.code === 'ER_NO_SUCH_TABLE') return [];
        throw error;
    }
}

async function crudasDelMes({ jefeId = null, campaniaId = null, desde, hasta, soloPagables = true, domingos: yaCalculados = null }, ahora = new Date()) {
    const [horasExtra, domingos, tarifas] = await Promise.all([
        reporteRepo.horasExtraDelMes({ jefeId, campaniaId, desde, hasta }),
        yaCalculados ?? domingosDelMes({ jefeId, campaniaId, desde, hasta, soloPagables }, ahora),
        tarifasDeRecargo()
    ]);

    const tramosPorId = new Map();
    for (const t of await horaExtraRepo.findTramosPorHorasExtra(horasExtra.map((h) => h.idhora_extra))) {
        if (!tramosPorId.has(t.idhora_extra)) tramosPorId.set(t.idhora_extra, []);
        tramosPorId.get(t.idhora_extra).push({ clase: t.clase, minutos: Number(t.minutos) || 0 });
    }

    const filas = new Map();
    const filaDe = (d) => {
        if (!filas.has(d.users_company_id)) {
            filas.set(d.users_company_id, { ...datosEmpleado(d), aclaraciones: null, minutos: sinMinutos(), tramos: [], detalle: [], motivos: [], domingos: [], turnos: [] });
        }
        return filas.get(d.users_company_id);
    };

    const novedades = await novedadesDe(horasExtra, desde, hasta);
    const opc = await opcionesCumplimiento();
    for (const he of horasExtra) {
        const resultado = cumplimiento.conNovedad(cumplimiento.evaluarCumplimiento(he, he.jornada, ahora, opc), cumplimiento.novedadDelDia(novedades, he.users_company_id, he.fecha));
        // El jefe ve solo lo que se paga (§113.1): programadas y no cumplidas las ve en "Horas extra". Financiera las
        // ve todas (`soloPagables: false`), en 0 h, con su estado y su último registro.
        if (soloPagables && !cumplimiento.esPagable(resultado.estado)) continue;
        const aprobados = tramosPorId.get(he.idhora_extra) || [];
        const parte = resultado.estado === 'parcial' ? await tramosDeLaParte(he, resultado, aprobados) : [];
        const fila = filaDe(he);
        for (const t of cumplimiento.tramosDelReporte(resultado, aprobados, parte)) {
            if (t.clase in fila.minutos) {
                fila.minutos[t.clase] += t.minutos;
                fila.tramos.push({ fecha: he.fecha, clase: t.clase, minutos: t.minutos });
            }
        }
        fila.detalle.push({
            idhora_extra: he.idhora_extra,
            fecha: he.fecha,
            hora_inicio: hhmm(he.hora_inicio),
            hora_fin: hhmm(he.hora_fin),
            estado: resultado.estado,
            minutos_aprobados: resultado.minutos_aprobados,
            minutos_cumplidos: resultado.minutos_cumplidos,
            ultimo_registro: resultado.ultimo_registro,
            novedad: resultado.novedad ?? null,
            motivo: he.motivo || null
        });
        const motivo = (he.motivo || '').trim();
        if (motivo && !fila.motivos.includes(motivo)) fila.motivos.push(motivo);
    }

    for (const d of domingos) {
        const fila = filaDe(d);
        fila.minutos.dominicales_festivas += d.minutos_dominical;
        fila.minutos.extras_dominicales_festivas += d.minutos_extra_dominical;
        fila.tramos.push({ fecha: d.fecha, clase: 'dominicales_festivas', minutos: d.minutos_dominical });
        fila.tramos.push({ fecha: d.fecha, clase: 'extras_dominicales_festivas', minutos: d.minutos_extra_dominical });
        const henf = d.minutos_extra_nocturna_dominical || 0;
        fila.minutos.extras_nocturnas_dominicales_festivas += henf;
        fila.tramos.push({ fecha: d.fecha, clase: 'extras_nocturnas_dominicales_festivas', minutos: henf });
        fila.domingos.push(detalleDomingo(d));
    }

    // Recargo nocturno del turno ordinario (§173).
    for (const t of await turnosNocturnosDelMes({ jefeId, campaniaId, desde, hasta, horasExtra, domingos }, ahora)) {
        const fila = filaDe(t);
        fila.minutos.recargo_nocturno += t.minutos_rn;
        fila.tramos.push({ fecha: t.fecha, clase: 'recargo_nocturno', minutos: t.minutos_rn });
        fila.turnos.push(detalleDomingo(t));
    }

    return [...filas.values()]
        .map(({ detalle, motivos, domingos: detalleDomingos, turnos, tramos, ...fila }) => ({
            ...fila,
            porTarifa: reglas.minutosPorTarifa(tramos, tarifas),
            aclaraciones: motivos.length > 0 ? motivos.join(' | ') : null,
            cumplimiento: {
                ...cumplimiento.resumenDe(detalle), horas_extra: detalle, domingos: detalleDomingos,
                turnos, rn_turno_minutos: turnos.reduce((acc, t) => acc + t.minutos_rn, 0)
            }
        }))
        .sort((a, b) => (a.campania ?? '').localeCompare(b.campania ?? '') || (a.nombre ?? '').localeCompare(b.nombre ?? ''));
}

/**
 * Domingos de la malla del mes (§107, §125), uno por registro con los datos de la persona: cada domingo con turno ya
 * pasado, con su llegada, su último registro y si cumplió. Se paga lo trabajado hasta lo programado, solo si cumplió o
 * fue parcial, al 90 % o 115 % según la semana. Los que aún no terminan no salen; con `soloPagables` (el jefe) solo los
 * que se pagan, sin él (financiera y Workforce) también los no cumplidos y los sin cerrar, en 0 h.
 */
async function domingosDelMes({ jefeId = null, campaniaId = null, desde, hasta, soloPagables = true }, ahora = new Date()) {
    const conTurno = await reporteRepo.domingosConTurno({ jefeId, campaniaId, desde, hasta });
    const novedades = await novedadesDe(conTurno, desde, hasta);
    const evaluados = conTurno
        .map((d) => {
            const programados = semanaMalla.minutosDelDia({ esDescanso: false, horaEntrada: d.hora_entrada, horaSalida: d.hora_salida, minutosAlmuerzo: d.minutos_almuerzo });
            const r = cumplimiento.evaluarDomingo({ ...d, minutos_programados: programados }, ahora);
            return { d, r: cumplimiento.conNovedad(r, cumplimiento.novedadDelDia(novedades, d.users_company_id, d.fecha)) };
        })
        .filter(({ r }) => r.estado !== 'programada' && (!soloPagables || cumplimiento.esPagable(r.estado)));
    if (evaluados.length === 0) return [];
    const ids = [...new Set(evaluados.map(({ d }) => d.users_company_id))];
    const primerLunes = semanaMalla.lunesDe(evaluados.map(({ d }) => d.fecha).sort()[0]);
    const horarios = await horarioAsignadoRepo.findRangoPorEmpleados(ids, primerLunes, hasta);
    // Festivos de la semana: un festivo sin horas es descanso y el trabajado se informa aparte (§160.1).
    const festivos = await festivoRepo.sonFestivos([...new Set(horarios.map((h) => fechaTexto(h.fecha)))]);
    const pagables = ({ r }) => (cumplimiento.esPagable(r.estado) ? r.minutos_trabajados : 0);
    // Domingos: 90 % con descanso en la semana, 115 % sin ninguno (§160). Festivos de lunes a sábado: todo al 90 % (§130).
    const soloDomingos = evaluados.filter(({ d }) => d.es_domingo !== false);
    const porDomingo = new Map(semanaMalla.domingosDetallados({
        festivos,
        domingos: soloDomingos.map((e) => ({ users_company_id: e.d.users_company_id, fecha: e.d.fecha, minutos_trabajados: pagables(e) })),
        horarios
    }).map((x, i) => [soloDomingos[i], x]));
    const noche = await contextoNoche();
    return evaluados.map((e) => {
        const { d, r } = e;
        const x = porDomingo.get(e) ?? semanaMalla.festivoTrabajado({
            minutosProgramados: semanaMalla.minutosDelDia({ esDescanso: false, horaEntrada: d.hora_entrada, horaSalida: d.hora_salida, minutosAlmuerzo: d.minutos_almuerzo }),
            minutosTrabajados: pagables(e)
        });
        // §173: el domingo sin descanso (115 %) parte su noche como extra nocturna dominical (HEN-F, 265 %).
        const ventana = noche && d.fecha >= noche.inicio ? ventanaEn(noche.ventanas, d.fecha) : null;
        const extra = ventana && x.minutos_extra_dominical > 0
            ? recargoNocturno.partirExtraDominical(x.minutos_extra_dominical, nocheDelTurno(d, ventana).trabajados)
            : { minutos_extra_dominical: x.minutos_extra_dominical, minutos_extra_nocturna_dominical: 0 };
        return {
            ...datosEmpleado(d),
            fecha: d.fecha,
            tipo: d.es_domingo === false ? 'festivo' : 'domingo',
            hora_entrada: hhmm(d.hora_entrada),
            hora_salida: hhmm(d.hora_salida),
            estado: r.estado,
            entrada: r.entrada,
            ultimo_registro: r.ultimo_registro,
            ultimo_origen: r.ultimo_origen ?? null,
            novedad: r.novedad ?? null,
            minutos_programados: x.minutos_programados,
            minutos_trabajados: r.minutos_trabajados,
            minutos_pagados: x.minutos_pagados,
            minutos_dominical: x.minutos_dominical,
            minutos_extra_dominical: extra.minutos_extra_dominical,
            minutos_extra_nocturna_dominical: extra.minutos_extra_nocturna_dominical,
            minutos_semana: x.minutos_semana,
            sin_descanso: x.sin_descanso ?? false
        };
    });
}

// Lo de un domingo que va en `cumplimiento.domingos` de la fila de la persona (sin repetir sus datos).
const detalleDomingo = ({ users_company_id, documento, nombre, idcampania, campania, centro_costo, cargo, salario, aclaraciones, ...d }) => d; // eslint-disable-line no-unused-vars

// Novedades de RRHH (tipo y fechas, sin diagnóstico) de las personas de `filas` en el mes (§127).
const novedadesDe = (filas, desde, hasta) =>
    novedadEquipoRepo.vigentesDe([...new Set(filas.map((f) => f.users_company_id))], desde, hasta);

const datosEmpleado = (c) => ({
    users_company_id: c.users_company_id,
    documento: c.documento,
    nombre: c.nombre,
    idcampania: c.idcampania,
    campania: c.campania,
    centro_costo: c.centro_costo,
    cargo: c.cargo,
    salario: c.salario,
    aclaraciones: c.aclaraciones
});

// Agrupa las filas (ya con dinero) por campaña, con los totales de cada una.
function agruparPorCampania(filas) {
    const mapa = new Map();
    for (const f of filas) {
        const clave = f.idcampania ?? 'sin_campania';
        if (!mapa.has(clave)) mapa.set(clave, { idcampania: f.idcampania ?? null, campania: f.campania || 'Sin campaña', filas: [] });
        mapa.get(clave).filas.push(f);
    }
    return [...mapa.values()].map((g) => ({
        idcampania: g.idcampania,
        campania: g.campania,
        totales: reglas.totalesDe(g.filas)
    }));
}

module.exports = {
    auditoriaDelMes, miReporte, reporteFinanciera, excelFinanciera, itemsDelMes, libroHorasExtra, tarifasDeRecargo };
