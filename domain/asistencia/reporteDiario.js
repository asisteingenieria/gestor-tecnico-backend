/**
 * Reporte de asistencia día a día por empleado, con la forma de la plantilla de Workforce ("Potter",
 * tab_reporte_asistencia), solo con los campos que el Gestor tiene (asistencia.md §141). Puro, sin E/S.
 *
 * Dos hojas, porque no todos se miden igual:
 *  - Agentes (marcan por AsisLock): la llegada es el primer login de AsisLock; del biométrico solo la primera y la
 *    última marcación del día (no los cruces), informativas, y el Validador cuando llegó a la sede a tiempo pero se
 *    conectó tarde o pasó por el molinete y no se conectó.
 *  - Biométrico (staff, backoffice, Pymes…): la llegada y la salida son las del molinete; sin columnas de AsisLock.
 * Quedan fuera los campos de la plantilla que el Gestor no tiene: Login, Código, Aware, CMS, SMCC, Intranet y ventas.
 */
const { usaAsislock } = require('./fuenteMarcaje');
const { novedadDelHorario } = require('./cambioTurno');
const { instanteATextoBogota } = require('../../utils/fechaBogota');

const DIAS = ['Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado', 'Domingo'];
const TRABAJADO = new Set(['en_curso', 'en_pausa', 'finalizada']);
const FUENTE = { asislock: 'AsisLock', molinete: 'Biométrico', empleado: 'Portal', director: 'Ajuste del jefe', sistema: 'Cierre automático', intranet: 'Intranet' };

const INICIO = ['Cédula', 'Nombre', 'Cargo', 'Campaña', 'Centro de costo', 'Jefe directo', 'Ciudad', 'Modelo de trabajo',
    'Marcaje', 'Fecha', 'Día', 'Entrada turno', 'Salida turno', 'Novedad'];
const FIN = ['Hora llegada', 'Hora salida', 'Fuente', 'Diferencia', 'Estado tiempo', 'Resultado final'];
const TIEMPOS = ['Almuerzo turno (min)', 'Almuerzo real (min)', 'Horas trabajadas'];
const ENCABEZADOS_AGENTES = [...INICIO, 'Biométrico llegada', 'Biométrico salida', 'AsisLock primer login',
    'AsisLock último registro', ...FIN, 'Validador', ...TIEMPOS];
const ENCABEZADOS_BIOMETRICO = [...INICIO, 'Biométrico llegada', 'Biométrico salida', ...FIN, ...TIEMPOS];

/** 'YYYY-MM-DD' de una fecha de MySQL (Date a medianoche UTC o texto). */
function fechaTexto(valor) {
    if (!valor) return null;
    if (valor instanceof Date) return valor.toISOString().slice(0, 10);
    return String(valor).slice(0, 10);
}

/** Instante (Date o texto UTC de MySQL) → 'HH:MM:SS' en hora de Colombia. */
function horaBogota(instante) {
    if (!instante) return '';
    const d = instante instanceof Date ? instante : new Date(String(instante).replace(' ', 'T') + 'Z');
    if (Number.isNaN(d.getTime())) return '';
    return instanteATextoBogota(d).slice(11, 19);
}

const instante = (v) => (v ? (v instanceof Date ? v : new Date(String(v).replace(' ', 'T') + 'Z')) : null);
const hhmmss = (segundos) => {
    const s = Math.max(0, Math.round(Number(segundos) || 0));
    return [Math.floor(s / 3600), Math.floor((s % 3600) / 60), s % 60].map((n) => String(n).padStart(2, '0')).join(':');
};
const horaTurno = (t) => (t ? String(t).slice(0, 8) : '');
const fechaDMY = (f) => `${f.slice(8, 10)}/${f.slice(5, 7)}/${f.slice(0, 4)}`;
const diaSemana = (f) => DIAS[(new Date(`${f}T00:00:00Z`).getUTCDay() + 6) % 7];
const sumarDia = (f) => { const d = new Date(`${f}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + 1); return d.toISOString().slice(0, 10); };

/** 'Presencial' / 'Teletrabajo': la del horario del día si la tiene (§58), si no la del contrato. */
function modeloTrabajo(horario, ficha) {
    if (horario?.modalidad === 'virtual') return 'Teletrabajo';
    if (horario?.modalidad === 'presencial') return 'Presencial';
    if (/remoto|tele/i.test(ficha.modalidad || '')) return 'Teletrabajo';
    return ficha.modalidad || '';
}

/** Lo que dice la columna Novedad: la de RRHH, la de asistencia aprobada, o el descanso de la malla. */
function textoNovedad(novedadRrhh, horario) {
    if (novedadRrhh) return novedadRrhh;
    const n = horario ? novedadDelHorario(horario.notas) : null;
    if (n) return n.tipo === 'libre' ? 'Libre' : 'Cambio de turno';
    if (horario?.es_libre) return 'Libre';
    if (horario?.es_descanso) return 'Descanso';
    return '';
}

/** Resultado del día, como la plantilla: Cumplió, el retardo exacto, Injustificada, la novedad, Libre… */
function resultadoFinal({ jornada, horario, novedadRrhh, fecha, hoy }) {
    const trabajo = jornada && TRABAJADO.has(jornada.estado);
    if (trabajo) return Number(jornada.segundos_tarde) > 0 ? hhmmss(jornada.segundos_tarde) : 'Cumplió';
    if (novedadRrhh) return novedadRrhh;
    if (horario?.es_libre) return 'Libre';
    if (horario?.es_descanso) return 'Descanso';
    if (jornada?.estado === 'ausente') return 'Injustificada';
    if (jornada?.estado === 'pendiente') return 'Sin cerrar';
    if (horario) return fecha < hoy ? 'Sin registro' : 'Sin ingreso aún';
    return 'Sin horario';
}

/**
 * Validador de los agentes: 'Validar' si llegó a la sede (molinete) a tiempo y se conectó tarde, o si pasó por el
 * molinete y no se conectó (ausente o sin registro); si no, 'OK'.
 */
function validador({ jornada, horario, molinete, fecha, combinar }) {
    const primera = instante(molinete?.primera);
    if (!primera) return 'OK';
    const trabajo = jornada && TRABAJADO.has(jornada.estado);
    if (trabajo && Number(jornada.segundos_tarde) > 0 && horario && !horario.es_descanso) {
        return primera <= combinar(fecha, horario.hora_entrada) ? 'Validar' : 'OK';
    }
    if (!trabajo && horario && !horario.es_descanso) return 'Validar';
    return 'OK';
}

const porClave = (lista, campoFecha = 'fecha') => new Map(lista.map((x) => [`${x.users_company_id}|${fechaTexto(x[campoFecha])}`, x]));

/**
 * Filas de las dos hojas. `fichas` = las personas (ficha laboral), `horarios`, `jornadas`, `novedades` (RRHH, con
 * fecha_inicial/fecha_final), `molinete` y `asislock` (resumen por persona y día). Un día por persona entre `desde` y
 * el menor de `hasta` y `hoy`, solo si ese día tiene algo (turno, jornada, novedad o marcaciones).
 * `combinar(fecha, 'HH:MM:SS')` → instante UTC (utils/fechaBogota.combinarFechaHora).
 */
function filas({ fichas, horarios = [], jornadas = [], novedades = [], molinete = [], asislock = [], desde, hasta, hoy, combinar }) {
    const fin = hasta < hoy ? hasta : hoy;
    const horarioDe = porClave(horarios);
    const jornadaDe = porClave(jornadas);
    const molineteDe = porClave(molinete);
    const asislockDe = porClave(asislock);
    const novedadDe = new Map();
    for (const n of novedades) {
        let f = fechaTexto(n.fecha_inicial) < desde ? desde : fechaTexto(n.fecha_inicial);
        const nFin = fechaTexto(n.fecha_final) || f;
        while (f <= nFin && f <= fin) { novedadDe.set(`${n.users_company_id}|${f}`, n.tipo); f = sumarDia(f); }
    }
    const conAsislock = new Set(asislock.map((a) => a.users_company_id));

    const agentes = [];
    const biometrico = [];
    const ordenadas = [...fichas].sort((a, b) => String(a.campania || '').localeCompare(String(b.campania || ''))
        || String(a.nombre).localeCompare(String(b.nombre)));
    for (const ficha of ordenadas) {
        const esAgente = usaAsislock({ cargo: ficha.cargo, centroCosto: ficha.centro_costo, tieneAsislockHoy: conAsislock.has(ficha.users_company_id) });
        for (let fecha = desde; fecha <= fin; fecha = sumarDia(fecha)) {
            const clave = `${ficha.users_company_id}|${fecha}`;
            const horario = horarioDe.get(clave) || null;
            const jornada = jornadaDe.get(clave) || null;
            const novedadRrhh = novedadDe.get(clave) || null;
            const mol = molineteDe.get(clave) || null;
            const asl = asislockDe.get(clave) || null;
            if (!horario && !jornada && !novedadRrhh && !mol && !asl) continue;

            const trabajo = jornada && TRABAJADO.has(jornada.estado);
            const descanso = horario?.es_descanso;
            const molSalida = mol && Number(mol.marcaciones) > 1 ? horaBogota(mol.ultima) : '';
            const fila = {
                'Cédula': ficha.cedula, Nombre: ficha.nombre, Cargo: ficha.cargo || '', 'Campaña': ficha.campania || '',
                'Centro de costo': ficha.centro_costo || '', 'Jefe directo': ficha.jefe_directo || '', Ciudad: ficha.ciudad || '',
                'Modelo de trabajo': modeloTrabajo(horario, ficha), Marcaje: esAgente ? 'AsisLock' : 'Biométrico',
                Fecha: fechaDMY(fecha), 'Día': diaSemana(fecha),
                'Entrada turno': descanso ? '' : horaTurno(horario?.hora_entrada),
                'Salida turno': descanso ? '' : horaTurno(horario?.hora_salida),
                Novedad: textoNovedad(novedadRrhh, horario),
                'Biométrico llegada': horaBogota(mol?.primera),
                'Biométrico salida': molSalida
            };
            if (esAgente) {
                fila['AsisLock primer login'] = horaBogota(asl?.primer_login);
                fila['AsisLock último registro'] = horaBogota(asl?.ultimo_registro);
            }
            const sinFuente = esAgente ? 'Sin conexión' : 'Sin marcación';
            Object.assign(fila, {
                'Hora llegada': trabajo ? horaBogota(jornada.hora_entrada_real) : '',
                'Hora salida': trabajo ? horaBogota(jornada.hora_salida_real) : '',
                Fuente: trabajo ? (FUENTE[jornada.origen_entrada] || jornada.origen_entrada || '') : (horario && !descanso && !novedadRrhh ? sinFuente : ''),
                Diferencia: trabajo && horario && !descanso ? hhmmss(jornada.segundos_tarde) : '',
                'Estado tiempo': trabajo && horario && !descanso ? (Number(jornada.segundos_tarde) > 0 ? 'Retardo' : 'Cumplió') : '',
                'Resultado final': resultadoFinal({ jornada, horario, novedadRrhh, fecha, hoy })
            });
            if (esAgente) fila.Validador = validador({ jornada, horario, molinete: mol, fecha, combinar });
            Object.assign(fila, {
                'Almuerzo turno (min)': horario && !descanso ? Number(horario.minutos_almuerzo) || 0 : '',
                'Almuerzo real (min)': trabajo ? Number(jornada.minutos_pausa_almuerzo) || 0 : '',
                'Horas trabajadas': trabajo ? Math.round((Number(jornada.minutos_trabajados) || 0) / 60 * 100) / 100 : ''
            });
            (esAgente ? agentes : biometrico).push(fila);
        }
    }
    return { agentes, biometrico };
}

module.exports = { ENCABEZADOS_AGENTES, ENCABEZADOS_BIOMETRICO, filas, horaBogota, resultadoFinal, validador, fechaTexto };
