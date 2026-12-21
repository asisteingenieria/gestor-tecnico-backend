// Excel de Workforce con la hora de entrada y de salida del personal que se mide solo por biométrico (molinete):
// staff y campañas sin AsisLock como Pymes (asistencia.md §136). Puro: decide quién entra, valida el rango y arma
// las filas; la consulta y el libro los hace el servicio.
const { usaAsislock } = require('./fuenteMarcaje');
const { instanteATextoBogota } = require('../../utils/fechaBogota');

const MAX_DIAS = 62;
const FECHA = /^\d{4}-\d{2}-\d{2}$/;

const diasEntre = (desde, hasta) => Math.round((Date.parse(`${hasta}T00:00:00Z`) - Date.parse(`${desde}T00:00:00Z`)) / 86400000) + 1;

/** Error del rango (máximo dos meses), o null. */
function errorRango(desde, hasta) {
    if (!FECHA.test(desde || '') || !FECHA.test(hasta || '')) return 'Indica desde y hasta (AAAA-MM-DD)';
    if (hasta < desde) return 'La fecha final no puede ser anterior a la inicial';
    if (diasEntre(desde, hasta) > MAX_DIAS) return `Descarga como máximo ${MAX_DIAS} días`;
    return null;
}

/**
 * Se mide solo por biométrico quien no marca por AsisLock según su ficha (regla de `fuenteMarcaje`, sin mirar el
 * día): centro de costo de staff o de una campaña biométrica (CBAP), o un cargo que no es de la operación.
 */
const esSoloBiometrico = ({ cargo, centro_costo: centroCosto }) => !usaAsislock({ cargo, centroCosto });

const ORIGEN = {
    molinete: 'Biométrico',
    sistema: 'Cierre automático',
    intranet: 'Intranet',
    director: 'Ajuste del jefe',
    empleado: 'Portal',
    asislock: 'AsisLock'
};
const ESTADO = { pendiente: 'Pendiente', en_curso: 'En turno', en_pausa: 'En pausa', finalizada: 'Finalizada', ausente: 'Ausente' };
const DIA_SEMANA = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];

const texto = (v) => (v === null || v === undefined ? '' : String(v).trim());
const hhmm = (h) => (h ? String(h).slice(0, 5) : '');

/** Instante UTC → 'HH:MM' en Bogotá, o ''. */
function horaBogota(instante) {
    if (!instante) return '';
    const d = instante instanceof Date ? instante : new Date(String(instante).replace(' ', 'T') + 'Z');
    if (Number.isNaN(d.getTime())) return '';
    return instanteATextoBogota(d).slice(11, 16);
}

function turno(j) {
    if (Number(j.es_descanso)) return 'Descanso';
    return j.hora_entrada ? `${hhmm(j.hora_entrada)} - ${hhmm(j.hora_salida)}` : 'Sin horario';
}

/** Minutos entre la entrada y la salida, en horas con dos decimales ('' sin las dos). */
function horasEntre(entrada, salida) {
    if (!entrada || !salida) return '';
    const ms = new Date(salida).getTime() - new Date(entrada).getTime();
    return ms > 0 ? Math.round((ms / 3600000) * 100) / 100 : '';
}

const ENCABEZADOS = [
    'Fecha', 'Día', 'Documento', 'Nombre', 'Campaña', 'Centro de costo', 'Cargo', 'Turno', 'Estado',
    'Hora entrada', 'Hora salida', 'Horas entre entrada y salida', 'Origen entrada', 'Origen salida',
    'Última marcación del biométrico', 'Marcaciones en el biométrico'
];

/** Jornadas (resumenMensualRepository.entradasSalidasDelRango) → una fila por persona y día. */
function filas(jornadas) {
    return jornadas.map((j) => {
        const fecha = String(j.fecha).slice(0, 10);
        return {
            Fecha: `${fecha.slice(8, 10)}/${fecha.slice(5, 7)}/${fecha.slice(0, 4)}`,
            'Día': DIA_SEMANA[new Date(`${fecha}T12:00:00Z`).getUTCDay()],
            Documento: texto(j.documento),
            Nombre: texto(j.nombre),
            'Campaña': texto(j.campania) || 'Sin campaña',
            'Centro de costo': texto(j.centro_costo),
            Cargo: texto(j.cargo),
            Turno: turno(j),
            Estado: ESTADO[j.estado] || texto(j.estado),
            'Hora entrada': horaBogota(j.hora_entrada_real),
            'Hora salida': horaBogota(j.hora_salida_real),
            'Horas entre entrada y salida': horasEntre(j.hora_entrada_real, j.hora_salida_real),
            'Origen entrada': j.hora_entrada_real ? (ORIGEN[j.origen_entrada] || texto(j.origen_entrada)) : '',
            'Origen salida': j.hora_salida_real ? (ORIGEN[j.origen_salida] || texto(j.origen_salida)) : '',
            'Última marcación del biométrico': horaBogota(j.ultima_marcacion),
            'Marcaciones en el biométrico': Number(j.marcaciones) || 0
        };
    });
}

module.exports = { MAX_DIAS, errorRango, esSoloBiometrico, ENCABEZADOS, filas, horaBogota };
