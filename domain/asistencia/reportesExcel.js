// Filas de los Excel de consulta de financiera y Workforce (claude/modulo recursoshumanos.md §65): reporte de
// horas extras del mes y novedades de asistencia (cambios de turno, intercambios y libres, §86). Puro: recibe
// lo que ya calcularon los servicios y devuelve objetos { encabezado: valor }; el libro lo escribe el servicio.
const { instanteATextoBogota } = require('../../utils/fechaBogota');
const { CLASES } = require('./reporteHorasExtra');

const ETIQUETA_CLASE = {
    recargo_nocturno: 'Recargo nocturno',
    extras_diurnas: 'Extras diurnas',
    extras_nocturnas: 'Extras nocturnas',
    dominicales_festivas: 'Dominicales / festivas (90%)',
    extras_dominicales_festivas: 'Extras dominicales / festivas (115%)'
};

const texto = (v) => (v === null || v === undefined ? '' : String(v).trim());
const num = (v) => (v === null || v === undefined || v === '' ? '' : Number(v));

/** Encabezados del reporte de horas extras; `conDinero` suma valor hora y pesos (solo financiera). */
function encabezadosHorasExtra({ conDinero }) {
    return [
        'N°', 'Documento', 'Nombre', 'Campaña', 'Centro de costo', 'Cargo',
        ...CLASES.map((c) => `${ETIQUETA_CLASE[c]} (h)`), 'Total horas',
        ...(conDinero ? ['Valor hora', ...CLASES.map((c) => `${ETIQUETA_CLASE[c]} ($)`), 'Total $'] : []),
        'Aclaraciones'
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
        for (const c of CLASES) fila[`${ETIQUETA_CLASE[c]} (h)`] = num(f[c]);
        fila['Total horas'] = num(f.total_horas);
        if (conDinero) {
            fila['Valor hora'] = num(f.valor_hora);
            for (const c of CLASES) fila[`${ETIQUETA_CLASE[c]} ($)`] = num(f[`${c}_dinero`]);
            fila['Total $'] = num(f.total_dinero);
        }
        fila.Aclaraciones = texto(f.aclaraciones);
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
    'Solicitud', 'Tipo', 'Estado', 'Fecha solicitud', 'Solicitante', 'Aprobador', 'Empleado', 'Fecha',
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

module.exports = { ETIQUETA_CLASE, encabezadosHorasExtra, filasHorasExtra, ENCABEZADOS_CAMBIOS_TURNO, filasCambiosTurno, fechaHora };
