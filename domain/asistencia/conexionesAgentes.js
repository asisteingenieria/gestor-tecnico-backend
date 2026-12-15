// Excel de Workforce con las conexiones de los agentes (asistencia.md §138): por persona y día, la primera conexión y
// el último registro de AsisLock y la primera y la última marcación del molinete. Así se ve, p. ej., al agente que
// pasó el molinete a las 7 y se conectó a AsisLock a las 11. Puro: une lo que trae el servicio y arma las filas.
const { usaAsislock } = require('./fuenteMarcaje');
const { instanteATextoBogota } = require('../../utils/fechaBogota');

const MAX_DIAS = 62;

/** Agente = quien marca por AsisLock según su ficha (la regla de fuenteMarcaje, sin mirar el día). */
const esAgente = ({ cargo, centro_costo: centroCosto }) => usaAsislock({ cargo, centroCosto });

const ESTADO = { pendiente: 'Pendiente', en_curso: 'En turno', en_pausa: 'En pausa', finalizada: 'Finalizada', ausente: 'Ausente' };
const MODALIDAD = { presencial: 'Presencial', teletrabajo: 'Teletrabajo' };
const EVENTO = { login: 'Conexión', logout: 'Desconexión' };
const DIA_SEMANA = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];

const texto = (v) => (v === null || v === undefined ? '' : String(v).trim());
const hhmm = (h) => (h ? String(h).slice(0, 5) : '');
const fechaTexto = (f) => (f instanceof Date ? f.toISOString().slice(0, 10) : String(f ?? '').slice(0, 10));

function aFecha(instante) {
    if (!instante) return null;
    const d = instante instanceof Date ? instante : new Date(String(instante).replace(' ', 'T') + (String(instante).endsWith('Z') ? '' : 'Z'));
    return Number.isNaN(d.getTime()) ? null : d;
}

/** Instante UTC → 'HH:MM:SS' en Bogotá, o ''. */
function horaBogota(instante) {
    const d = aFecha(instante);
    return d ? instanteATextoBogota(d).slice(11, 19) : '';
}

/** Minutos de la primera marcación del molinete al primer login de AsisLock ('' sin los dos). */
function minutosMolineteALogin(molinete, login) {
    const a = aFecha(molinete);
    const b = aFecha(login);
    if (!a || !b) return '';
    return Math.round((b.getTime() - a.getTime()) / 60000);
}

const ENCABEZADOS = [
    'Fecha', 'Día', 'Documento', 'Nombre', 'Campaña', 'Centro de costo', 'Cargo', 'Turno', 'Estado', 'Retraso (min)',
    'Primer login AsisLock', 'Modalidad', 'Último registro AsisLock', 'Último evento AsisLock', 'Logins AsisLock',
    'Primera marcación molinete', 'Última marcación molinete', 'Marcaciones molinete', 'Molinete → AsisLock (min)'
];

/**
 * Une por persona y día las jornadas, el resumen de AsisLock y el del molinete. Sale una fila por cada día que tenga
 * cualquiera de los tres, solo de los agentes del roster.
 * @param {Array} agentes    { users_company_id, cedula, nombre, campania, centro_costo, cargo }
 * @param {Array} jornadas   { users_company_id, fecha, estado, hora_entrada, hora_salida, es_descanso, segundos_tarde }
 * @param {Array} asislock   { users_company_id, fecha, primer_login, ultimo_registro, ultimo_evento, logins, modalidad }
 * @param {Array} molinete   { users_company_id, fecha, primera, ultima, marcaciones }
 */
function filas({ agentes, jornadas, asislock, molinete }) {
    const porDia = new Map();
    const dia = (id, fecha) => {
        const clave = `${id}|${fechaTexto(fecha)}`;
        if (!porDia.has(clave)) porDia.set(clave, { id, fecha: fechaTexto(fecha) });
        return porDia.get(clave);
    };
    for (const j of jornadas) dia(j.users_company_id, j.fecha).jornada = j;
    for (const a of asislock) dia(a.users_company_id, a.fecha).asislock = a;
    for (const m of molinete) dia(m.users_company_id, m.fecha).molinete = m;

    const agentePorId = new Map(agentes.map((a) => [a.users_company_id, a]));
    return [...porDia.values()]
        .filter((d) => agentePorId.has(d.id))
        .map((d) => ({ ...d, agente: agentePorId.get(d.id) }))
        .sort((x, y) => String(x.agente.campania || '').localeCompare(String(y.agente.campania || ''))
            || String(x.agente.nombre || '').localeCompare(String(y.agente.nombre || ''))
            || x.fecha.localeCompare(y.fecha))
        .map(({ fecha, agente, jornada: j, asislock: a, molinete: m }) => ({
            Fecha: `${fecha.slice(8, 10)}/${fecha.slice(5, 7)}/${fecha.slice(0, 4)}`,
            'Día': DIA_SEMANA[new Date(`${fecha}T12:00:00Z`).getUTCDay()],
            Documento: texto(agente.cedula),
            Nombre: texto(agente.nombre),
            'Campaña': texto(agente.campania) || 'Sin campaña',
            'Centro de costo': texto(agente.centro_costo),
            Cargo: texto(agente.cargo),
            Turno: !j ? '' : Number(j.es_descanso) ? 'Descanso' : (j.hora_entrada ? `${hhmm(j.hora_entrada)} - ${hhmm(j.hora_salida)}` : 'Sin horario'),
            Estado: j ? (ESTADO[j.estado] || texto(j.estado)) : 'Sin jornada',
            'Retraso (min)': j && Number(j.segundos_tarde) > 0 ? Math.round((Number(j.segundos_tarde) / 60) * 100) / 100 : '',
            'Primer login AsisLock': horaBogota(a?.primer_login),
            Modalidad: MODALIDAD[a?.modalidad] || '',
            'Último registro AsisLock': horaBogota(a?.ultimo_registro),
            'Último evento AsisLock': a?.ultimo_evento ? (EVENTO[a.ultimo_evento] || texto(a.ultimo_evento)) : '',
            'Logins AsisLock': a ? Number(a.logins) || 0 : 0,
            'Primera marcación molinete': horaBogota(m?.primera),
            'Última marcación molinete': horaBogota(m?.ultima),
            'Marcaciones molinete': m ? Number(m.marcaciones) || 0 : 0,
            'Molinete → AsisLock (min)': minutosMolineteALogin(m?.primera, a?.primer_login)
        }));
}

module.exports = { MAX_DIAS, esAgente, ENCABEZADOS, filas, horaBogota, minutosMolineteALogin };
