const reporteRepo = require('../../repositories/asistencia/reporteHorasExtraRepository');
const reglas = require('../../domain/asistencia').reporteHorasExtra;
const { rangoDelMes } = require('../../utils/fechaBogota');
const { ValidacionError } = require('../../errors/AppError');
const reportesExcel = require('../../domain/asistencia/reportesExcel');
const XLSX = require('xlsx');

// Reporte mensual de horas extras (asistencia.md §32). Se calcula en vivo con las horas aprobadas
// del mes: no hay envío ni aprobación. El jefe ve su equipo; financiera ve a todos (o por campaña)
// y, además, el costo en dinero por campaña y totales.

function assertPeriodo(periodo) {
    if (!reglas.esPeriodo(periodo)) throw new ValidacionError('El periodo debe tener el formato AAAA-MM');
}

/** Reporte del equipo de un jefe de área, en horas (sin dinero). */
async function miReporte({ jefeUsersCompanyId, periodo }) {
    assertPeriodo(periodo);
    const { desde, hasta } = rangoDelMes(periodo);
    const crudas = await reporteRepo.reporteDelMes({ jefeId: jefeUsersCompanyId, desde, hasta });
    const filas = crudas.map((c) => reglas.filaReporte(datosEmpleado(c), c.minutos));
    return { periodo, filas, totales: reglas.totalesDe(filas) };
}

/**
 * Reporte para financiera: el mismo que ve el jefe pero de todos los empleados (o de una campaña),
 * con el valor en dinero de cada hora extra, agrupado por campaña y con totales.
 */
// `conDinero: false` (Workforce, recursoshumanos §65): solo horas, sin valor hora, pesos ni salario.
async function reporteFinanciera({ periodo, campaniaId = null, conDinero = true }) {
    assertPeriodo(periodo);
    const { desde, hasta } = rangoDelMes(periodo);
    const crudas = await reporteRepo.reporteDelMes({ campaniaId, desde, hasta });
    const filas = crudas.map((c) => {
        const fila = reglas.filaReporte(datosEmpleado(c), c.minutos, { conDinero });
        if (!conDinero) delete fila.salario;
        return fila;
    });
    return {
        periodo,
        con_dinero: conDinero,
        filas,
        por_campania: agruparPorCampania(filas),
        totales: reglas.totalesDe(filas)
    };
}

/** El mismo reporte en Excel (hoja "Horas extra" y hoja "Resumen"). */
async function excelFinanciera({ periodo, campaniaId = null, conDinero = true }) {
    const reporte = await reporteFinanciera({ periodo, campaniaId, conDinero });
    const libro = XLSX.utils.book_new();
    const header = reportesExcel.encabezadosHorasExtra({ conDinero });
    const ws = XLSX.utils.json_to_sheet(reportesExcel.filasHorasExtra(reporte.filas, { conDinero }), { header });
    ws['!cols'] = header.map((h) => ({ wch: h === 'Nombre' ? 36 : Math.max(10, Math.min(h.length + 2, 30)) }));
    ws['!autofilter'] = { ref: ws['!ref'] };
    XLSX.utils.book_append_sheet(libro, ws, 'Horas extra');
    const t = reporte.totales;
    const resumen = XLSX.utils.aoa_to_sheet([
        ['Periodo', periodo],
        ['Campaña', campaniaId ? (reporte.por_campania[0]?.campania || String(campaniaId)) : 'Todas'],
        ['Empleados', t.empleados],
        ['Total horas', t.total_horas],
        ...(conDinero ? [['Total $', t.total_dinero ?? 0]] : []),
        [],
        ['Campaña', 'Empleados', 'Horas', ...(conDinero ? ['Costo $'] : [])],
        ...reporte.por_campania.map((g) => [g.campania, g.totales.empleados, g.totales.total_horas, ...(conDinero ? [g.totales.total_dinero ?? 0] : [])])
    ]);
    resumen['!cols'] = [{ wch: 30 }, { wch: 14 }, { wch: 12 }, { wch: 16 }];
    XLSX.utils.book_append_sheet(libro, resumen, 'Resumen');
    return {
        nombre: `horas_extra_${periodo}.xlsx`,
        buffer: XLSX.write(libro, { type: 'buffer', bookType: 'xlsx', compression: true })
    };
}

const datosEmpleado = (c) => ({
    users_company_id: c.users_company_id,
    documento: c.documento,
    nombre: c.nombre,
    idcampania: c.idcampania,
    campania: c.campania,
    centro_costo: c.centro_costo,
    cargo: c.cargo,
    salario: c.salario,
    aclaraciones: c.aclaraciones
});

// Agrupa las filas (ya con dinero) por campaña, con los totales de cada una.
function agruparPorCampania(filas) {
    const mapa = new Map();
    for (const f of filas) {
        const clave = f.idcampania ?? 'sin_campania';
        if (!mapa.has(clave)) mapa.set(clave, { idcampania: f.idcampania ?? null, campania: f.campania || 'Sin campaña', filas: [] });
        mapa.get(clave).filas.push(f);
    }
    return [...mapa.values()].map((g) => ({
        idcampania: g.idcampania,
        campania: g.campania,
        totales: reglas.totalesDe(g.filas)
    }));
}

module.exports = { miReporte, reporteFinanciera, excelFinanciera };
