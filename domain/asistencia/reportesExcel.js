// Filas de los Excel de consulta de financiera y Workforce (claude/modulo recursoshumanos.md §65-§66): reporte de
// horas extras del mes, novedades de asistencia (cambios de turno, intercambios y libres, §86) e histórico de asistencia. Puro: recibe
// lo que ya calcularon los servicios y devuelve objetos { encabezado: valor }; el libro lo escribe el servicio.
const { instanteATextoBogota } = require('../../utils/fechaBogota');
const { CLASES } = require('./reporteHorasExtra');
const { minutosDeCategoria } = require('./cumplimientoHoraExtra');

const ETIQUETA_CLASE = {
    recargo_nocturno: 'Recargo nocturno',
    extras_diurnas: 'Extras diurnas',
    extras_nocturnas: 'Extras nocturnas',
    dominicales_festivas: 'Dominicales / festivas (90%)',
    extras_dominicales_festivas: 'Extras dominicales / festivas (115%)',
    extras_nocturnas_dominicales_festivas: 'Extra nocturna dom/fest'
};

// Las columnas de horas que el Excel tenía desde el principio, en su lugar. La HEN-F (§173) va al final de la hoja, para no
// mover ninguna columna (regla de §169).
const CLASES_EXCEL = CLASES.filter((c) => c !== 'extras_nocturnas_dominicales_festivas');

const texto = (v) => (v === null || v === undefined ? '' : String(v).trim());
const num = (v) => (v === null || v === undefined || v === '' ? '' : Number(v));

// Estado del cumplimiento de una hora extra (§113), como se lee en las pantallas.
const ETIQUETA_CUMPLIMIENTO = {
    cumplio: 'Cumplió',
    parcial: 'Parcial',
    no_cumplio: 'No cumplió',
    programada: 'Programada',
    sin_franja: 'Sin franja (cuenta lo aprobado)',
    abierta: 'Jornada sin cerrar'
};

const ENCABEZADOS_DOMINGOS = [
    'N°', 'Documento', 'Nombre', 'Campaña', 'Centro de costo', 'Día', 'Fecha', 'Turno', 'Llegada', 'Último registro',
    'Programadas (h)', 'Trabajadas (h)', 'Estado', 'Pagadas (h)', 'Dominical o festivo 90% (h)', 'Extra dominical 115% (h)', 'Horas de la semana',
    'Extra nocturna dom/fest (h)'
];

/**
 * Hoja "Domingos" (§125): un domingo de la malla por fila, con su llegada, su último registro y si cumplió.
 * Recibe la lista plana (cada domingo con documento, nombre, campaña y centro de costo de la persona).
 */
function filasDomingos(domingos) {
    return domingos.map((d, i) => ({
        'N°': i + 1,
        Documento: texto(d.documento),
        Nombre: texto(d.nombre),
        'Campaña': texto(d.campania),
        'Centro de costo': texto(d.centro_costo),
        'Día': d.tipo === 'festivo' ? 'Festivo' : 'Domingo',
        Fecha: texto(d.fecha),
        Turno: d.hora_entrada && d.hora_salida ? `${d.hora_entrada} – ${d.hora_salida}` : '',
        Llegada: texto(d.entrada),
        'Último registro': texto(d.ultimo_registro),
        'Programadas (h)': horasDe(d.minutos_programados),
        'Trabajadas (h)': horasDe(d.minutos_trabajados),
        Estado: (ETIQUETA_CUMPLIMIENTO[d.estado] || d.estado) + (d.novedad ? ` (con novedad: ${d.novedad})` : ''),
        'Pagadas (h)': horasDe(d.minutos_pagados),
        'Dominical o festivo 90% (h)': horasDe(d.minutos_dominical),
        'Extra dominical 115% (h)': horasDe(d.minutos_extra_dominical),
        'Horas de la semana': d.minutos_semana == null ? '' : horasDe(d.minutos_semana),
        'Extra nocturna dom/fest (h)': horasDe(d.minutos_extra_nocturna_dominical)
    }));
}

const ENCABEZADOS_RECARGO_NOCTURNO = [
    'N°', 'Documento', 'Nombre', 'Campaña', 'Centro de costo', 'Día', 'Fecha', 'Turno', 'Franja nocturna', 'Llegada',
    'Último registro', 'Origen del último registro', 'Nocturnas programadas (h)', 'Recargo nocturno pagado (h)'
];
const DIA_TURNO = { ordinario: 'Ordinario', domingo: 'Domingo', festivo: 'Festivo' };
const ORIGEN = { molinete: 'Molinete', asislock: 'AsisLock', empleado: 'Portal', intranet: 'Intranet', director: 'Ajuste del jefe', sistema: 'Sistema' };

/** Hoja "Recargo nocturno" (§173): un día con noche trabajada dentro del turno por fila, para cruzarla con nómina. */
function filasRecargoNocturno(turnos) {
    return turnos.map((t, i) => ({
        'N°': i + 1,
        Documento: texto(t.documento),
        Nombre: texto(t.nombre),
        'Campaña': texto(t.campania),
        'Centro de costo': texto(t.centro_costo),
        'Día': DIA_TURNO[t.tipo_dia] || '',
        Fecha: texto(t.fecha),
        Turno: t.hora_entrada && t.hora_salida ? `${t.hora_entrada} – ${t.hora_salida}` : '',
        'Franja nocturna': t.noche_desde ? `${t.noche_desde} – ${t.noche_hasta}` : '',
        Llegada: texto(t.entrada),
        'Último registro': texto(t.ultimo_registro),
        'Origen del último registro': ORIGEN[t.ultimo_origen] || texto(t.ultimo_origen),
        'Nocturnas programadas (h)': horasDe(t.minutos_noche_programados),
        'Recargo nocturno pagado (h)': horasDe(t.minutos_rn)
    }));
}

const horasDe = (minutos) => Math.round(((Number(minutos) || 0) / 60) * 100) / 100;

/** { cumplio: 2, parcial: 1, … } → '2 cumplió · 1 parcial'. */
function textoConteo(conteo) {
    if (!conteo) return '';
    return Object.entries(conteo).filter(([, n]) => n > 0).map(([e, n]) => `${n} ${(ETIQUETA_CUMPLIMIENTO[e] || e).toLowerCase()}`).join(' · ');
}

// Categorías de la auditoría (§113.1), en el orden del flujo.
const ETIQUETA_CATEGORIA = {
    pendiente: 'Pendiente por aprobar',
    por_cumplir: 'Aprobada por cumplir',
    cumplida: 'Cumplida',
    no_cumplida: 'No cumplida',
    rechazada: 'Rechazada',
    cancelada: 'Cancelada',
    domingo_cumplido: 'Domingos y festivos cumplidos',
    domingo_no_cumplido: 'Domingos y festivos no cumplidos'
};

const ENCABEZADOS_CUMPLIMIENTO = [
    'N°', 'Documento', 'Nombre', 'Campaña', 'Centro de costo', 'Fecha', 'Franja', 'Estado', 'Detalle',
    'Solicitadas (h)', 'Aprobadas (h)', 'Cumplidas (h)', 'Último registro del día', 'Motivo', 'Comentario del director'
];

/** Una fila por hora extra del mes en cualquier estado (hoja "Cumplimiento", auditoría de financiera). */
function filasCumplimiento(auditoria) {
    return auditoria.map((h, i) => ({
        'N°': i + 1,
        Documento: texto(h.documento),
        Nombre: texto(h.nombre),
        'Campaña': texto(h.campania),
        'Centro de costo': texto(h.centro_costo),
        Fecha: texto(h.fecha),
        Franja: h.hora_inicio && h.hora_fin ? `${h.hora_inicio} – ${h.hora_fin}` : '',
        Estado: (ETIQUETA_CATEGORIA[h.categoria] || h.categoria) + (h.novedad ? ` (con novedad: ${h.novedad})` : ''),
        Detalle: h.estado_cumplimiento ? (ETIQUETA_CUMPLIMIENTO[h.estado_cumplimiento] || h.estado_cumplimiento) : '',
        'Solicitadas (h)': horasDe(h.minutos_solicitados),
        'Aprobadas (h)': horasDe(h.minutos_aprobados),
        'Cumplidas (h)': horasDe(h.minutos_cumplidos),
        'Último registro del día': texto(h.ultimo_registro),
        Motivo: texto(h.motivo),
        'Comentario del director': texto(h.comentario_director)
    }));
}

/** Filas de la hoja "Resumen": cuántas horas extra hay en cada estado y sus horas. */
function resumenAuditoria(auditoria) {
    const filas = [[], ['Horas extra del mes por estado', 'Cantidad', 'Horas']];
    for (const [categoria, etiqueta] of Object.entries(ETIQUETA_CATEGORIA)) {
        const de = auditoria.filter((h) => h.categoria === categoria);
        if (de.length === 0) continue;
        const minutos = de.reduce((acc, h) => acc + minutosDeCategoria(h), 0);
        filas.push([etiqueta, de.length, horasDe(minutos)]);
    }
    return filas;
}

/** Encabezados del reporte de horas extras; `conDinero` suma valor hora y pesos (solo financiera). */
function encabezadosHorasExtra({ conDinero }) {
    return [
        'N°', 'Documento', 'Nombre', 'Campaña', 'Centro de costo', 'Cargo',
        ...CLASES_EXCEL.map((c) => `${ETIQUETA_CLASE[c]} (h)`), 'Total horas',
        'Horas extra aprobadas (h)', 'Horas extra cumplidas (h)', 'Por cumplir (h)', 'Cumplimiento',
        ...(conDinero ? ['Valor hora', ...CLASES_EXCEL.map((c) => `${ETIQUETA_CLASE[c]} ($)`), 'Total $'] : []),
        'Aclaraciones',
        // §173, al final: la extra nocturna dominical o festiva y, de lo que trae "Recargo nocturno", lo que es del turno.
        'Extra nocturna dom/fest (h)', ...(conDinero ? ['Extra nocturna dom/fest ($)'] : []), 'RN de turno (h)'
    ];
}

/** Filas del reporte (reporteHorasExtraService.reporteFinanciera) → filas del Excel. */
function filasHorasExtra(filas, { conDinero }) {
    return filas.map((f, i) => {
        const fila = {
            'N°': i + 1,
            Documento: texto(f.documento),
            Nombre: texto(f.nombre),
            'Campaña': texto(f.campania),
            'Centro de costo': texto(f.centro_costo),
            Cargo: texto(f.cargo)
        };
        for (const c of CLASES_EXCEL) fila[`${ETIQUETA_CLASE[c]} (h)`] = num(f[c]);
        fila['Total horas'] = num(f.total_horas);
        const cu = f.cumplimiento;
        fila['Horas extra aprobadas (h)'] = num(cu?.aprobadas_horas ?? 0);
        fila['Horas extra cumplidas (h)'] = num(cu?.cumplidas_horas ?? 0);
        fila['Por cumplir (h)'] = num(cu?.programadas_horas ?? 0);
        fila.Cumplimiento = textoConteo(cu?.conteo);
        if (conDinero) {
            fila['Valor hora'] = num(f.valor_hora);
            for (const c of CLASES_EXCEL) fila[`${ETIQUETA_CLASE[c]} ($)`] = num(f[`${c}_dinero`]);
            fila['Total $'] = num(f.total_dinero);
        }
        fila.Aclaraciones = texto(f.aclaraciones);
        fila['Extra nocturna dom/fest (h)'] = num(f.extras_nocturnas_dominicales_festivas ?? 0);
        if (conDinero) fila['Extra nocturna dom/fest ($)'] = num(f.extras_nocturnas_dominicales_festivas_dinero ?? 0);
        fila['RN de turno (h)'] = horasDe(cu?.rn_turno_minutos ?? 0);
        return fila;
    });
}

const TIPO_CAMBIO_TURNO = { cambio_horario: 'Cambio de turno', intercambio: 'Intercambio', libre: 'Libre' };
const ESTADO_CAMBIO_TURNO = { pendiente: 'Pendiente', aprobada: 'Aprobada', rechazada: 'Rechazada' };

const hora = (h) => (h ? String(h).slice(0, 5) : '');
/** 'dd/mm/aaaa hh:mm' en hora de Bogotá, o ''. */
function fechaHora(instante) {
    if (!instante) return '';
    const d = instante instanceof Date ? instante : new Date(String(instante).replace(' ', 'T') + 'Z');
    if (Number.isNaN(d.getTime())) return '';
    const t = instanteATextoBogota(d); // 'AAAA-MM-DD HH:MM:SS.mmm'
    return `${t.slice(8, 10)}/${t.slice(5, 7)}/${t.slice(0, 4)} ${t.slice(11, 16)}`;
}
const fechaDia = (f) => (f ? `${String(f).slice(8, 10)}/${String(f).slice(5, 7)}/${String(f).slice(0, 4)}` : '');

function turno({ es_descanso: descanso, hora_entrada: entrada, hora_salida: salida }) {
    if (Number(descanso)) return 'Descanso';
    return entrada ? `${hora(entrada)} - ${hora(salida)}` : '';
}

const ENCABEZADOS_CAMBIOS_TURNO = [
    'Solicitud', 'Tipo', 'Estado', 'Fecha solicitud', 'Solicitante', 'Aprobador', 'Cédula', 'Empleado', 'Fecha',
    'Turno anterior', 'Turno nuevo', 'Plantilla', 'Motivo', 'Resuelta por', 'Fecha resolución', 'Comentario', 'Motivo de rechazo'
];

/** Solicitudes con sus días (cambioTurnoService.todas) → una fila por empleado y día. */
function filasCambiosTurno(solicitudes) {
    const filas = [];
    for (const s of solicitudes) {
        const base = {
            Solicitud: s.idsolicitud_cambio_turno,
            Tipo: TIPO_CAMBIO_TURNO[s.tipo] || texto(s.tipo),
            Estado: ESTADO_CAMBIO_TURNO[s.estado] || texto(s.estado),
            'Fecha solicitud': fechaHora(s.creado_en),
            Solicitante: texto(s.solicitante),
            Aprobador: texto(s.aprobador)
        };
        const cierre = {
            Motivo: texto(s.motivo),
            'Resuelta por': texto(s.resuelto_por),
            'Fecha resolución': fechaHora(s.resuelta_en),
            Comentario: texto(s.comentario),
            'Motivo de rechazo': texto(s.motivo_rechazo)
        };
        const dias = s.dias?.length ? s.dias : [null];
        for (const d of dias) {
            filas.push({
                ...base,
                // Cédula del empleado de la novedad (§159), texto para que Excel no la vuelva número.
                'Cédula': d ? texto(d.cedula) : '',
                Empleado: d ? texto(d.empleado) : '',
                Fecha: d ? fechaDia(d.fecha) : '',
                'Turno anterior': d ? turno({ es_descanso: d.anterior_es_descanso, hora_entrada: d.anterior_hora_entrada, hora_salida: d.anterior_hora_salida }) : '',
                'Turno nuevo': d ? turno(d) : '',
                Plantilla: d ? texto(d.plantilla) : '',
                ...cierre
            });
        }
    }
    return filas;
}

// ---- Histórico de asistencia del mes (financiera y Workforce, recursoshumanos §66) ----

/** Minutos → horas con dos decimales (número, para sumar en Excel). */
const horas = (min) => Math.round((Number(min) || 0) / 60 * 100) / 100;
/** Segundos → minutos con dos decimales. */
const minutosDeSegundos = (seg) => Math.round((Number(seg) || 0) / 60 * 100) / 100;
const pct = (v) => (v === null || v === undefined ? '' : Number(v));

const ESTADO_JORNADA = { pendiente: 'Pendiente', en_curso: 'En curso', en_pausa: 'En pausa', finalizada: 'Finalizada', ausente: 'Ausente' };

const ENCABEZADOS_ASISTENCIA_CAMPANIAS = [
    'Campaña', 'Empleados', 'Días trabajados', 'Ausencias', 'Días con novedad', 'Días tarde', 'Puntualidad %',
    'Horas trabajadas', 'Horas extra'
];

/** `por_campania` de financieraService.resumenMensual → hoja "Campañas". */
function filasAsistenciaCampanias(porCampania) {
    return porCampania.map((c) => ({
        'Campaña': texto(c.campania) || 'Sin campaña',
        Empleados: num(c.totales.empleados),
        'Días trabajados': num(c.totales.dias_trabajados),
        Ausencias: num(c.totales.ausencias),
        'Días con novedad': num(c.totales.dias_novedad || 0),
        'Días tarde': num(c.totales.dias_tarde),
        'Puntualidad %': pct(c.totales.porcentaje_puntualidad),
        'Horas trabajadas': horas(c.totales.minutos_trabajados),
        'Horas extra': horas(c.totales.minutos_extra)
    }));
}

const ENCABEZADOS_ASISTENCIA_EMPLEADOS = [
    'Documento', 'Nombre', 'Campaña', 'Centro de costo', 'Cargo', 'Días trabajados', 'Días puntuales', 'Días tarde', 'Retraso total (min)',
    'Ausencias', 'Días con novedad', 'Puntualidad %', 'Horas trabajadas', 'Horas extra', 'Baño (h)', 'Break (h)',
    'Almuerzo (h)', 'Capacitación (h)', 'Salida anticipada (h)'
];

/** Agregados del mes por empleado (ya corregidos con las novedades) → hoja "Empleados". */
function filasAsistenciaEmpleados(agregados) {
    return agregados.map((e) => {
        const trabajados = Number(e.dias_trabajados) || 0;
        return {
            Documento: texto(e.documento),
            Nombre: texto(e.nombre),
            'Campaña': texto(e.campania) || 'Sin campaña',
            'Centro de costo': texto(e.centro_costo),
            Cargo: texto(e.cargo),
            'Días trabajados': trabajados,
            'Días puntuales': num(e.dias_puntuales),
            'Días tarde': num(e.dias_tarde),
            'Retraso total (min)': minutosDeSegundos(e.segundos_tarde),
            Ausencias: num(e.ausencias),
            'Días con novedad': num(e.dias_novedad || 0),
            'Puntualidad %': trabajados > 0 ? Math.round(((Number(e.dias_puntuales) || 0) / trabajados) * 100) : '',
            'Horas trabajadas': horas(e.minutos_trabajados),
            'Horas extra': horas(e.minutos_extra),
            'Baño (h)': horas(e.minutos_bano),
            'Break (h)': horas(e.minutos_break),
            'Almuerzo (h)': horas(e.minutos_almuerzo),
            'Capacitación (h)': horas(e.minutos_capacitacion),
            'Salida anticipada (h)': horas(e.minutos_salida_anticipada)
        };
    });
}

const ENCABEZADOS_ASISTENCIA_DIAS = [
    'Fecha', 'Documento', 'Nombre', 'Campaña', 'Centro de costo', 'Cargo', 'Turno', 'Estado', 'Entrada real', 'Salida real',
    'Primer registro molinete', 'Retraso (min)', 'Horas trabajadas', 'Horas extra', 'Baño (min)', 'Break (min)', 'Almuerzo (min)', 'Capacitación (min)',
    'Salida anticipada (min)', 'Cierre automático'
];

/** Jornadas del rango (resumenMensualRepository.jornadasDelRango) → hoja "Días", una fila por empleado y día. */
function filasAsistenciaDias(jornadas) {
    return jornadas.map((j) => ({
        Fecha: fechaDia(j.fecha),
        Documento: texto(j.documento),
        Nombre: texto(j.nombre),
        'Campaña': texto(j.campania) || 'Sin campaña',
        'Centro de costo': texto(j.centro_costo),
        Cargo: texto(j.cargo),
        Turno: j.hora_entrada || Number(j.es_descanso) ? turno(j) : 'Sin horario',
        Estado: ESTADO_JORNADA[j.estado] || texto(j.estado),
        'Entrada real': fechaHora(j.hora_entrada_real),
        'Salida real': fechaHora(j.hora_salida_real),
        // Paso por el molinete (§137): al agente la entrada se la da AsisLock; esto muestra si llegó antes a la sede.
        'Primer registro molinete': fechaHora(j.primer_molinete),
        'Retraso (min)': minutosDeSegundos(j.segundos_tarde),
        'Horas trabajadas': horas(j.minutos_trabajados),
        'Horas extra': horas(j.minutos_extra),
        'Baño (min)': num(j.minutos_pausa_bano) || 0,
        'Break (min)': num(j.minutos_break) || 0,
        'Almuerzo (min)': num(j.minutos_pausa_almuerzo) || 0,
        'Capacitación (min)': num(j.minutos_capacitacion) || 0,
        'Salida anticipada (min)': num(j.minutos_salida_anticipada) || 0,
        'Cierre automático': Number(j.cerrada_automaticamente) ? 'SI' : 'NO'
    }));
}

// ---- Horarios asignados (Workforce, recursoshumanos §68) ----

const DIA_SEMANA = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];
const MODALIDAD = { presencial: 'Presencial', virtual: 'Virtual' };

const ENCABEZADOS_HORARIOS = [
    'Fecha', 'Día', 'Documento', 'Nombre', 'Campaña', 'Centro de costo', 'Cargo', 'Turno', 'Entrada', 'Salida',
    'Almuerzo (min)', 'Modalidad', 'Plantilla', 'Nota', 'Asignado por', 'Asignado el', 'Editado por', 'Editado el'
];

/**
 * Una fila por empleado y día del rango, también los días sin horario ("Sin horario"), con quién asignó y editó cada
 * día y cuándo (hora de Bogotá). `horarios` vienen de horarioAsignadoRepository.findConTrazaPorEmpleados.
 */
function filasHorarios(empleados, fechas, horarios) {
    const porDia = new Map(horarios.map((h) => [`${h.users_company_id}|${String(h.fecha instanceof Date ? h.fecha.toISOString() : h.fecha).slice(0, 10)}`, h]));
    const filas = [];
    for (const e of empleados) {
        for (const fecha of fechas) {
            const h = porDia.get(`${e.users_company_id}|${fecha}`);
            const trabaja = h && !Number(h.es_descanso);
            filas.push({
                Fecha: fechaDia(fecha),
                'Día': DIA_SEMANA[new Date(`${fecha}T12:00:00Z`).getUTCDay()],
                Documento: texto(e.numero_identificacion),
                Nombre: texto(e.nombre_propio),
                'Campaña': texto(e.campania) || 'Sin campaña',
                'Centro de costo': texto(e.centro_costo),
                Cargo: texto(e.cargo),
                Turno: !h ? 'Sin horario' : Number(h.es_libre) ? 'Libre' : Number(h.es_descanso) ? 'Descanso' : `${hora(h.hora_entrada)} - ${hora(h.hora_salida)}`,
                Entrada: trabaja ? hora(h.hora_entrada) : '',
                Salida: trabaja ? hora(h.hora_salida) : '',
                'Almuerzo (min)': trabaja ? num(h.minutos_almuerzo) : '',
                Modalidad: h ? (MODALIDAD[h.modalidad] || 'La del contrato') : '',
                Plantilla: h ? texto(h.plantilla) : '',
                Nota: h ? texto(h.notas) : '',
                'Asignado por': h ? (texto(h.asignado_por) || 'Sin registro') : '',
                'Asignado el': h ? fechaHora(h.asignado_en) : '',
                'Editado por': h ? texto(h.modificado_por) : '',
                'Editado el': h ? fechaHora(h.modificado_en) : ''
            });
        }
    }
    return filas;
}

module.exports = {
    ENCABEZADOS_HORARIOS, filasHorarios,
    ENCABEZADOS_RECARGO_NOCTURNO, filasRecargoNocturno,
    ETIQUETA_CLASE, encabezadosHorasExtra, filasHorasExtra, ETIQUETA_CUMPLIMIENTO, ETIQUETA_CATEGORIA, ENCABEZADOS_CUMPLIMIENTO, filasCumplimiento, resumenAuditoria, ENCABEZADOS_DOMINGOS, filasDomingos, ENCABEZADOS_CAMBIOS_TURNO, filasCambiosTurno, fechaHora,
    ENCABEZADOS_ASISTENCIA_CAMPANIAS, filasAsistenciaCampanias,
    ENCABEZADOS_ASISTENCIA_EMPLEADOS, filasAsistenciaEmpleados,
    ENCABEZADOS_ASISTENCIA_DIAS, filasAsistenciaDias
};
