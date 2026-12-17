const horarioService = require('../../services/asistencia/horarioService');
const biometricoDiasPasadosService = require('../../services/asistencia/biometricoDiasPasadosService');
const { autorDe } = require('./autor');
const { enviarExcel } = require('./excel');

function datosPlantillaDe(req) {
    return {
        nombre: req.body.nombre,
        horaEntrada: req.body.hora_entrada,
        horaSalida: req.body.hora_salida,
        minutosAlmuerzo: req.body.minutos_almuerzo,
        horaAlmuerzoInicio: req.body.hora_almuerzo_inicio,
        toleranciaEntradaMin: req.body.tolerancia_entrada_min,
        centroCostoId: req.body.centro_costo_id
    };
}

async function listarPlantillas(req, res) {
    res.json(await horarioService.listarPlantillas({ directorUsersCompanyId: req.user.users_company_id }));
}

async function crearPlantilla(req, res) {
    const resultado = await horarioService.crearPlantilla({
        ...datosPlantillaDe(req),
        directorUsersCompanyId: req.user.users_company_id,
        creadoPor: autorDe(req)
    });
    res.status(201).json(resultado);
}

async function actualizarPlantilla(req, res) {
    const resultado = await horarioService.actualizarPlantilla({
        directorUsersCompanyId: req.user.users_company_id,
        id: Number(req.params.id),
        campos: datosPlantillaDe(req)
    });
    res.json(resultado);
}

async function eliminarPlantilla(req, res) {
    const resultado = await horarioService.eliminarPlantilla({ directorUsersCompanyId: req.user.users_company_id, id: Number(req.params.id) });
    res.json(resultado);
}

// Marcas de la grilla (§108): cambios, intercambios, libres y horas extra de la semana.
async function marcasHorarios(req, res) {
    res.json(await horarioService.marcasDeHorarios({
        directorUsersCompanyId: req.user.users_company_id,
        desde: req.query.desde,
        hasta: req.query.hasta,
        alcance: req.query.alcance,
        campaniaId: req.query.campania_id ? Number(req.query.campania_id) : null
    }));
}

// Horarios del equipo en solo consulta, para el coordinador (§146).
async function horariosVistaEquipo(req, res) {
    res.json(await horarioService.horariosVistaEquipo({ usersCompanyId: req.user.users_company_id, desde: req.query.desde, hasta: req.query.hasta }));
}

async function marcasVistaEquipo(req, res) {
    res.json(await horarioService.marcasVistaEquipo({ usersCompanyId: req.user.users_company_id, desde: req.query.desde, hasta: req.query.hasta }));
}

async function consultarHorarios(req, res) {
    const resultado = await horarioService.consultarHorarios({
        directorUsersCompanyId: req.user.users_company_id,
        empleadoId: req.query.empleadoId ? Number(req.query.empleadoId) : null,
        desde: req.query.desde,
        hasta: req.query.hasta,
        alcance: req.query.alcance,
        campaniaId: req.query.campania_id ? Number(req.query.campania_id) : null
    });
    res.json(resultado);
}

async function asignarMasivo(req, res) {
    const resultado = await horarioService.asignarMasivo({
        directorUsersCompanyId: req.user.users_company_id,
        empleados: req.body.empleados,
        desde: req.body.desde,
        hasta: req.body.hasta,
        diasSemana: req.body.dias_semana,
        plantillaId: req.body.plantilla_id,
        valores: req.body.plantilla_id ? null : {
            horaEntrada: req.body.hora_entrada,
            horaSalida: req.body.hora_salida,
            minutosAlmuerzo: req.body.minutos_almuerzo,
            horaAlmuerzoInicio: req.body.hora_almuerzo_inicio,
            toleranciaEntradaMin: req.body.tolerancia_entrada_min
        },
        modalidad: req.body.modalidad || null,
        creadoPor: autorDe(req)
    });
    res.status(201).json(resultado);
}

async function actualizarAsignacion(req, res) {
    const resultado = await horarioService.actualizarAsignacion({
        directorUsersCompanyId: req.user.users_company_id,
        idhorarioAsignado: Number(req.params.id),
        campos: {
            horaEntrada: req.body.hora_entrada,
            horaSalida: req.body.hora_salida,
            minutosAlmuerzo: req.body.minutos_almuerzo,
            horaAlmuerzoInicio: req.body.hora_almuerzo_inicio,
            toleranciaEntradaMin: req.body.tolerancia_entrada_min,
            esDescanso: req.body.es_descanso,
            modalidad: req.body.modalidad === undefined ? undefined : (req.body.modalidad || null),
            notas: req.body.notas
        },
        modificadoPor: autorDe(req)
    });
    res.json(resultado);
}

async function eliminarAsignacion(req, res) {
    const resultado = await horarioService.eliminarAsignacion({
        directorUsersCompanyId: req.user.users_company_id,
        idhorarioAsignado: Number(req.params.id)
    });
    res.json(resultado);
}

// Malla de horarios en Excel (§55): la vista previa y la aplicación reciben el mismo archivo.
async function previsualizarMalla(req, res) {
    res.json(await horarioService.previsualizarMalla({
        directorUsersCompanyId: req.user.users_company_id,
        buffer: req.file?.buffer
    }));
}

async function aplicarMalla(req, res) {
    res.json(await horarioService.aplicarMalla({
        directorUsersCompanyId: req.user.users_company_id,
        buffer: req.file?.buffer,
        creadoPor: autorDe(req)
    }));
}

// Plantilla de cargue de la malla con el equipo del jefe (§75).
// Plantilla de la malla del coordinador, solo descarga (§152).
async function plantillaMallaVistaEquipo(req, res) {
    const r = await horarioService.plantillaMallaVistaEquipo({
        usersCompanyId: req.user.users_company_id,
        desde: req.query.desde,
        hasta: req.query.hasta,
        coordinadorId: req.query.coordinador_id
    });
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${r.nombre}"`);
    res.setHeader('X-Total-Personas', String(r.personas));
    res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition, X-Total-Personas');
    res.send(r.buffer);
}

async function plantillaMalla(req, res) {
    const r = await horarioService.plantillaMallaExcel({
        directorUsersCompanyId: req.user.users_company_id,
        desde: req.query.desde,
        hasta: req.query.hasta,
        centroCostoId: req.query.centro_costo_id
    });
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${r.nombre}"`);
    res.setHeader('X-Total-Personas', String(r.personas));
    res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition, X-Total-Personas');
    res.send(r.buffer);
}

// --- Horarios de Workforce (recursoshumanos §67) ---

const turnoDe = (body) => ({
    esDescanso: body.es_descanso === true,
    horaEntrada: body.hora_entrada,
    horaSalida: body.hora_salida,
    minutosAlmuerzo: body.minutos_almuerzo === undefined || body.minutos_almuerzo === null || body.minutos_almuerzo === '' ? 0 : Number(body.minutos_almuerzo)
});

async function horariosWorkforce(req, res) {
    res.json(await horarioService.horariosWorkforce({
        campaniaId: req.query.campania_id, centroCostoId: req.query.centro_costo_id, desde: req.query.desde, hasta: req.query.hasta
    }));
}

async function excelHorariosWorkforce(req, res) {
    const { nombre, buffer } = await horarioService.excelHorariosWorkforce({
        campaniaId: req.query.campania_id, centroCostoId: req.query.centro_costo_id, desde: req.query.desde, hasta: req.query.hasta
    });
    enviarExcel(res, nombre, buffer);
}

async function sinHorarioWorkforce(req, res) {
    res.json(await horarioService.sinHorarioWorkforce({
        campaniaId: req.query.campania_id, centroCostoId: req.query.centro_costo_id, desde: req.query.desde, hasta: req.query.hasta
    }));
}

async function sinHorarioTodasCampanias(req, res) {
    res.json(await horarioService.sinHorarioTodasCampanias({
        usersCompanyId: req.user.users_company_id,
        campaniaId: req.query.campania_id, centroCostoId: req.query.centro_costo_id, desde: req.query.desde, hasta: req.query.hasta
    }));
}

async function centrosWorkforce(req, res) {
    res.json(await horarioService.centrosWorkforce({ campaniaId: req.query.campania_id }));
}

async function asignarWorkforce(req, res) {
    res.status(201).json(await horarioService.asignarWorkforce({
        empleados: req.body.empleados,
        desde: req.body.desde,
        hasta: req.body.hasta,
        diasSemana: req.body.dias_semana,
        turno: turnoDe(req.body),
        modalidad: req.body.modalidad || null,
        notas: req.body.notas ? String(req.body.notas).trim().slice(0, 200) : null,
        creadoPor: autorDe(req)
    }));
}

async function actualizarWorkforce(req, res) {
    res.json(await horarioService.actualizarWorkforce({
        idhorarioAsignado: Number(req.params.id),
        turno: turnoDe(req.body),
        // '' o null = vuelve a la modalidad del contrato (§58); sin el campo, no se toca.
        modalidad: req.body.modalidad === undefined ? undefined : (req.body.modalidad || null),
        notas: req.body.notas === undefined ? undefined : (String(req.body.notas || '').trim().slice(0, 255) || null),
        modificadoPor: autorDe(req)
    }));
}

async function plantillaMallaWorkforce(req, res) {
    const r = await horarioService.plantillaMallaWorkforce({
        campaniaId: req.query.campania_id, centroCostoId: req.query.centro_costo_id, desde: req.query.desde, hasta: req.query.hasta
    });
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${r.nombre}"`);
    res.setHeader('X-Total-Personas', String(r.personas));
    res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition, X-Total-Personas');
    res.send(r.buffer);
}

async function previsualizarMallaWorkforce(req, res) {
    res.json(await horarioService.previsualizarMallaWorkforce({ buffer: req.file?.buffer }));
}

async function aplicarMallaWorkforce(req, res) {
    res.json(await horarioService.aplicarMallaWorkforce({ buffer: req.file?.buffer, creadoPor: autorDe(req) }));
}

// Avance de la consulta al biométrico de los días pasados que guardó Workforce (§155).
async function biometricoDiasPasados(req, res) {
    res.json({ success: true, ...biometricoDiasPasadosService.estado(req.params.id) });
}

module.exports = {
    biometricoDiasPasados, plantillaMallaVistaEquipo,
    horariosVistaEquipo,
    marcasVistaEquipo,
    horariosWorkforce,
    sinHorarioWorkforce,
    sinHorarioTodasCampanias,
    excelHorariosWorkforce,
    centrosWorkforce,
    asignarWorkforce,
    actualizarWorkforce,
    plantillaMallaWorkforce,
    previsualizarMallaWorkforce,
    aplicarMallaWorkforce,
    plantillaMalla,
    previsualizarMalla,
    aplicarMalla,
    listarPlantillas,
    crearPlantilla,
    actualizarPlantilla,
    eliminarPlantilla,
    consultarHorarios,
    marcasHorarios,
    asignarMasivo,
    actualizarAsignacion,
    eliminarAsignacion
};
