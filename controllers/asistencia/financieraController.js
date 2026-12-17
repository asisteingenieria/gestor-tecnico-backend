const financieraService = require('../../services/asistencia/financieraService');
const molineteAuditoriaService = require('../../services/asistencia/molineteAuditoriaService');
const reporteService = require('../../services/asistencia/reporteHorasExtraService');
const homeService = require('../../services/asistencia/homeFinancieraService');
const { esWorkforce } = require('../../utils/workforce');
const { enviarExcel } = require('./excel');

// Reporte de horas extras con dinero y trazabilidad de asistencia por campaña, para financiera
// (asistencia.md §32).

// Workforce (recursoshumanos §65) consulta el mismo reporte en horas, sin dinero ni salario.
const conDinero = (req) => !esWorkforce(req.user);

async function reporte(req, res) {
    res.json(await reporteService.reporteFinanciera({
        periodo: req.query.periodo,
        campaniaId: req.query.campania_id ? Number(req.query.campania_id) : null,
        conDinero: conDinero(req),
        estado: req.query.estado || null
    }));
}

async function reporteExcel(req, res) {
    const { nombre, buffer } = await reporteService.excelFinanciera({
        periodo: req.query.periodo,
        campaniaId: req.query.campania_id ? Number(req.query.campania_id) : null,
        conDinero: conDinero(req),
        estado: req.query.estado || null
    });
    enviarExcel(res, nombre, buffer);
}

async function resumenMensual(req, res) {
    res.json(await financieraService.resumenMensual({
        periodo: req.query.periodo,
        campaniaId: req.query.campania_id ? Number(req.query.campania_id) : null
    }));
}

async function resumenMensualExcel(req, res) {
    const { nombre, buffer } = await financieraService.excelMensual({
        periodo: req.query.periodo,
        campaniaId: req.query.campania_id ? Number(req.query.campania_id) : null
    });
    enviarExcel(res, nombre, buffer);
}

// Entradas y salidas del personal que se mide solo por biométrico (Workforce, §136).
async function entradasBiometricoExcel(req, res) {
    const { nombre, buffer } = await financieraService.excelEntradasBiometrico({
        campaniaId: req.query.campania_id ? Number(req.query.campania_id) : null,
        desde: req.query.desde,
        hasta: req.query.hasta
    });
    enviarExcel(res, nombre, buffer);
}

// Conexiones de los agentes: AsisLock y molinete, primera y última, por día (Workforce, §138).
async function conexionesAgentesExcel(req, res) {
    const { nombre, buffer } = await financieraService.excelConexionesAgentes({
        campaniaId: req.query.campania_id ? Number(req.query.campania_id) : null,
        desde: req.query.desde,
        hasta: req.query.hasta
    });
    enviarExcel(res, nombre, buffer);
}

async function campanias(req, res) {
    res.json(await financieraService.campanias());
}

async function empleados(req, res) {
    res.json(await financieraService.empleados({ campaniaId: req.query.campania_id ? Number(req.query.campania_id) : null }));
}

async function enVivo(req, res) {
    res.json(await financieraService.enVivo({ campaniaId: req.query.campania_id ? Number(req.query.campania_id) : null }));
}

async function jornadasDe(req, res) {
    res.json(await financieraService.jornadasDe({
        empleadoId: Number(req.params.empleadoId),
        desde: req.query.desde,
        hasta: req.query.hasta
    }));
}

async function trazabilidadDe(req, res) {
    res.json(await financieraService.trazabilidadDe({ empleadoId: Number(req.params.empleadoId), fecha: req.params.fecha }));
}

async function home(req, res) {
    res.json(await homeService.resumen({ periodo: req.query.periodo }));
}

// Empleados contratados que en ZKBio están en un área que no les corresponde (Workforce, §150).
async function alertasAreaBiometrico(req, res) {
    res.json({ success: true, ...(await molineteAuditoriaService.alertasDeArea()) });
}

// Estado biométrico: departamento de ZKBio de cada empleado (Workforce, §151).
async function estadoBiometrico(req, res) {
    res.json({ success: true, ...(await molineteAuditoriaService.estadoBiometrico({
        campaniaId: req.query.campania_id ? Number(req.query.campania_id) : null,
        dias: req.query.dias ? Number(req.query.dias) : undefined
    })) });
}

module.exports = { estadoBiometrico, alertasAreaBiometrico, reporte, reporteExcel, resumenMensual, resumenMensualExcel, entradasBiometricoExcel, conexionesAgentesExcel, home, campanias, empleados, enVivo, jornadasDe, trazabilidadDe };
