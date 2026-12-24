const { enviarExcel } = require('./excel');
const cambioTurnoService = require('../../services/asistencia/cambioTurnoService');
const { autorDe } = require('./autor');

async function permisos(req, res) {
    res.json(await cambioTurnoService.permisos({ usersCompanyId: req.user.users_company_id }));
}

async function empleados(req, res) {
    res.json(await cambioTurnoService.empleadosSolicitables({ usersCompanyId: req.user.users_company_id }));
}

async function plantillas(req, res) {
    res.json(await cambioTurnoService.plantillasPara({ solicitanteUsersCompanyId: req.user.users_company_id, empleadoId: req.query.empleadoId }));
}

// `empleados` llega como "12,34" en la query.
async function horarios(req, res) {
    const resultado = await cambioTurnoService.horariosDe({
        solicitanteUsersCompanyId: req.user.users_company_id,
        empleados: String(req.query.empleados).split(',').map(Number).filter(Number.isInteger),
        desde: req.query.desde,
        hasta: req.query.hasta
    });
    res.json(resultado);
}

async function solicitar(req, res) {
    const b = req.body;
    const resultado = await cambioTurnoService.solicitar({
        solicitanteUsersCompanyId: req.user.users_company_id,
        tipo: b.tipo,
        motivo: b.motivo,
        empleadoId: b.empleado_id,
        empleado2Id: b.empleado2_id,
        empleadoIds: b.empleado_ids,
        // Casos con su propia persona, fechas y turno (§145).
        items: Array.isArray(b.items) ? b.items.map((i) => ({
            empleadoId: i?.empleado_id,
            empleado2Id: i?.empleado2_id,
            fecha: i?.fecha,
            desde: i?.desde,
            hasta: i?.hasta,
            plantillaId: i?.plantilla_id,
            valores: { horaEntrada: i?.hora_entrada, horaSalida: i?.hora_salida, minutosAlmuerzo: i?.minutos_almuerzo },
            esDescanso: i?.es_descanso === true,
            motivo: typeof i?.motivo === 'string' ? i.motivo : undefined
        })) : undefined,
        fecha: b.fecha,
        desde: b.desde,
        hasta: b.hasta,
        plantillaId: b.plantilla_id,
        valores: { horaEntrada: b.hora_entrada, horaSalida: b.hora_salida, minutosAlmuerzo: b.minutos_almuerzo },
        esDescanso: b.es_descanso === true,
        solicitadoPor: autorDe(req)
    });
    res.status(201).json(resultado);
}

async function misSolicitudes(req, res) {
    res.json(await cambioTurnoService.misSolicitudes({ usersCompanyId: req.user.users_company_id }));
}

async function bandeja(req, res) {
    res.json(await cambioTurnoService.bandeja({ directorUsersCompanyId: req.user.users_company_id, estado: req.query.estado }));
}

async function aprobarVarias(req, res) {
    res.json(await cambioTurnoService.aprobarVarias({
        directorUsersCompanyId: req.user.users_company_id,
        ids: req.body.ids,
        comentario: req.body.comentario,
        resueltoPor: autorDe(req)
    }));
}

async function aprobar(req, res) {
    const resultado = await cambioTurnoService.aprobar({
        directorUsersCompanyId: req.user.users_company_id,
        id: Number(req.params.id),
        comentario: req.body.comentario,
        resueltoPor: autorDe(req)
    });
    res.json(resultado);
}

async function rechazar(req, res) {
    const resultado = await cambioTurnoService.rechazar({
        directorUsersCompanyId: req.user.users_company_id,
        id: Number(req.params.id),
        motivoRechazo: req.body.motivo_rechazo,
        resueltoPor: autorDe(req)
    });
    res.json(resultado);
}

async function todas(req, res) {
    res.json(await cambioTurnoService.todas({ estado: req.query.estado, desde: req.query.desde, hasta: req.query.hasta }));
}

async function todasExcel(req, res) {
    const { nombre, buffer } = await cambioTurnoService.excelTodas({ estado: req.query.estado, desde: req.query.desde, hasta: req.query.hasta });
    enviarExcel(res, nombre, buffer);
}

// Novedades del centro de costo del coordinador, solo consulta (§147).
async function delCentro(req, res) {
    res.json(await cambioTurnoService.delCentro({ usersCompanyId: req.user.users_company_id }));
}

// Traza de todas las novedades del árbol del director, solo consulta (§176).
async function delArbol(req, res) {
    res.json(await cambioTurnoService.delArbol({ usersCompanyId: req.user.users_company_id }));
}

module.exports = { delArbol, delCentro, permisos, empleados, plantillas, horarios, solicitar, misSolicitudes, bandeja, aprobar, aprobarVarias, rechazar, todas, todasExcel };
