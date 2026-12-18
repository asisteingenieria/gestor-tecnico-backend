const XLSX = require('xlsx');
const reporteDiarioRepo = require('../../repositories/asistencia/reporteDiarioRepository');
const horarioAsignadoRepo = require('../../repositories/asistencia/horarioAsignadoRepository');
const novedadEquipoRepo = require('../../repositories/asistencia/novedadEquipoRepository');
const asislockRegistroRepo = require('../../repositories/asistencia/asislockRegistroRepository');
const molineteMarcacionRepo = require('../../repositories/asistencia/molineteMarcacionRepository');
const reporteDiario = require('../../domain/asistencia/reporteDiario');
const { fechaLaboral, combinarFechaHora, sumarDias } = require('../../utils/fechaBogota');

const ANCHOS = {
    Nombre: 36, Cargo: 24, 'Campaña': 22, 'Centro de costo': 22, 'Jefe directo': 32, 'Resultado final': 16,
    'AsisLock último registro': 14, 'AsisLock primer login': 14, 'Biométrico llegada': 12, 'Biométrico salida': 12
};

function hoja(libro, filas, header, nombre) {
    const ws = XLSX.utils.json_to_sheet(filas, { header });
    ws['!cols'] = header.map((h) => ({ wch: ANCHOS[h] || Math.max(10, Math.min(h.length + 2, 20)) }));
    if (filas.length) ws['!autofilter'] = { ref: ws['!ref'] };
    ws['!freeze'] = { xSplit: 2, ySplit: 1 };
    XLSX.utils.book_append_sheet(libro, ws, nombre);
}

/**
 * Hojas "Agentes" y "Biométrico" del reporte día a día (asistencia.md §141) de unas personas, agregadas a `libro`.
 * Devuelve cuántas filas y personas quedaron en cada una, para la hoja de notas de quien llama.
 */
async function agregarHojas(libro, usersCompanyIds, desde, hasta) {
    const hoy = fechaLaboral(new Date());
    const inicio = combinarFechaHora(desde, '00:00:00');
    const fin = combinarFechaHora(sumarDias(hasta, 1), '00:00:00');
    const [fichas, horarios, jornadas, novedades, molinete, asislock] = await Promise.all([
        reporteDiarioRepo.fichas(usersCompanyIds),
        horarioAsignadoRepo.findRangoPorEmpleados(usersCompanyIds, desde, hasta),
        reporteDiarioRepo.jornadas(usersCompanyIds, desde, hasta),
        novedadEquipoRepo.vigentesDe(usersCompanyIds, desde, hasta),
        molineteMarcacionRepo.resumenPorDia(usersCompanyIds, inicio, fin),
        asislockRegistroRepo.resumenPorDia(usersCompanyIds, inicio, fin)
    ]);
    const { agentes, biometrico } = reporteDiario.filas({
        fichas, horarios, jornadas, novedades, molinete, asislock, desde, hasta, hoy, combinar: combinarFechaHora
    });
    // Una hoja sin filas no se agrega (p. ej. Tecnología no tiene agentes); si las dos quedan vacías, va Biométrico vacía.
    if (agentes.length) hoja(libro, agentes, reporteDiario.ENCABEZADOS_AGENTES, 'Agentes');
    if (biometrico.length || !agentes.length) hoja(libro, biometrico, reporteDiario.ENCABEZADOS_BIOMETRICO, 'Biométrico');
    const personas = (filas) => new Set(filas.map((f) => f['Cédula'])).size;
    return { agentes: { filas: agentes.length, personas: personas(agentes) }, biometrico: { filas: biometrico.length, personas: personas(biometrico) } };
}

const NOTAS = [
    ['Agentes', 'Marcan por AsisLock: la hora de llegada es su primer login. Del biométrico solo la primera y la última marcación del día (no los cruces), informativas.'],
    ['Biométrico', 'Staff, coordinadores, backoffice y campañas sin AsisLock (Pymes): la llegada y la salida son las del molinete.'],
    ['Fuente', 'De dónde salió la llegada: AsisLock, Biométrico, Portal, Ajuste del jefe o Cierre automático. "Sin conexión"/"Sin marcación": tenía turno y no hay ingreso.'],
    ['Diferencia', 'Retraso exacto frente a la entrada del turno (sin tolerancia). Estado tiempo: Cumplió o Retardo.'],
    ['Resultado final', 'Cumplió, el retardo (hh:mm:ss), Injustificada (ausente), la novedad de RRHH, Libre, Descanso, Sin cerrar, Sin registro o Sin horario.'],
    ['Validador', 'Solo agentes. "Validar": pasó por el molinete antes de su hora y se conectó tarde, o pasó por el molinete y no se conectó.'],
    ['Horas', 'Hora de Colombia. Días hasta hoy; la jornada de hoy puede no tener salida todavía.']
];

module.exports = { agregarHojas, NOTAS };
