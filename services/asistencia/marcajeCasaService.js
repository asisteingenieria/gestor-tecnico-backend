const jornadaRepo = require('../../repositories/asistencia/jornadaRepository');
const eventoRepo = require('../../repositories/asistencia/jornadaEventoRepository');
const horarioRepo = require('../../repositories/asistencia/horarioAsignadoRepository');
const empleadoRepo = require('../../repositories/asistencia/empleadoRepository');
const parametroRepo = require('../../repositories/asistencia/parametroRepository');
const marcajeService = require('./marcajeService');
const marcajeCasa = require('../../domain/asistencia/marcajeCasa');
const { fechaLaboral } = require('../../utils/fechaBogota');
const { NoEncontradoError, ReglaAsistenciaError } = require('../../errors/AppError');

// Marcaje desde el portal en los días en casa (asistencia.md §164): quién puede, cuándo, y la entrada y la salida
// pasando por el marcaje de siempre (marcajeService, origen 'empleado' = "Portal").

async function estado({ usersCompanyId, ahora = new Date() }) {
    if (!usersCompanyId) throw new NoEncontradoError('Tu usuario no está vinculado a una ficha de RRHH');
    const fecha = fechaLaboral(ahora);
    const [ficha, params, horario, jornada] = await Promise.all([
        empleadoRepo.findActivo(usersCompanyId),
        parametroRepo.obtener(),
        horarioRepo.findByEmpleadoYFecha(usersCompanyId, fecha),
        jornadaRepo.findPorFecha(usersCompanyId, fecha)
    ]);
    const eventos = jornada ? await eventoRepo.findByJornada(jornada.idjornada) : [];
    const habilitado = Boolean(ficha) && marcajeCasa.habilitada(ficha.cedula, params.marcaje_portal_cedulas);
    return { fecha, ...marcajeCasa.estadoDelDia({ habilitado, horario, fecha, ahora, jornada, eventos }) };
}

async function marcarEntrada({ usersCompanyId, contexto }) {
    const actual = await estado({ usersCompanyId });
    if (!actual.puede_entrada) {
        const motivo = actual.puede_salida ? 'Ya marcaste la entrada de hoy' : actual.motivo;
        throw new ReglaAsistenciaError(motivo || 'Hoy no puedes marcar la entrada desde el portal');
    }
    await marcajeService.marcarEntrada({ usersCompanyId, contexto });
    return estado({ usersCompanyId });
}

async function marcarSalida({ usersCompanyId, contexto }) {
    const actual = await estado({ usersCompanyId });
    if (!actual.puede_salida) throw new ReglaAsistenciaError(actual.motivo || 'No tienes una jornada abierta en el portal');
    await marcajeService.marcarSalida({ usersCompanyId, contexto });
    return estado({ usersCompanyId });
}

module.exports = { estado, marcarEntrada, marcarSalida };
