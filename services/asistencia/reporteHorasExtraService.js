const reporteRepo = require('../../repositories/asistencia/reporteHorasExtraRepository');
const horarioAsignadoRepo = require('../../repositories/asistencia/horarioAsignadoRepository');
const parametroRepo = require('../../repositories/asistencia/parametroRepository');
const semanaMalla = require('../../domain/asistencia/semanaMalla');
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
    const crudas = await crudasDelMes({ jefeId: jefeUsersCompanyId, desde, hasta });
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
    const crudas = await crudasDelMes({ campaniaId, desde, hasta });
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

/**
 * Horas extra aprobadas del mes más los domingos trabajados con turno (§107): el domingo de una semana de 42 h va como
 * dominical al 90 % y lo que la semana pasa de 42 h, hasta las horas del domingo, como extra dominical al 115 %. No
 * necesitan solicitud ni aprobación: salen del horario cargado y entran cuando la jornada del domingo termina (finalizada),
 * no al cargar la malla; cuenta lo trabajado hasta lo programado.
 */
async function crudasDelMes({ jefeId = null, campaniaId = null, desde, hasta }) {
    const [crudas, domingos] = await Promise.all([
        reporteRepo.reporteDelMes({ jefeId, campaniaId, desde, hasta }),
        reporteRepo.domingosTrabajados({ jefeId, campaniaId, desde, hasta })
    ]);
    if (domingos.length === 0) return crudas;
    const { horas_semanales_malla: horasSemana } = await parametroRepo.obtener();
    if (!Number.isFinite(horasSemana) || horasSemana <= 0) return crudas; // sin la 110 no hay con qué separar el 115 %
    const ids = [...new Set(domingos.map((d) => d.users_company_id))];
    const primerLunes = semanaMalla.lunesDe(domingos.map((d) => d.fecha).sort()[0]);
    const horarios = await horarioAsignadoRepo.findRangoPorEmpleados(ids, primerLunes, hasta);
    const porPersona = semanaMalla.domingosDelReporte({ domingos, horarios, minutosSemana: horasSemana * 60 });

    const filas = new Map(crudas.map((c) => [c.users_company_id, { ...c, minutos: { ...c.minutos } }]));
    for (const [id, m] of porPersona) {
        if (!filas.has(id)) {
            const d = domingos.find((x) => x.users_company_id === id);
            filas.set(id, {
                ...datosEmpleado(d), aclaraciones: null,
                minutos: { recargo_nocturno: 0, extras_diurnas: 0, extras_nocturnas: 0, dominicales_festivas: 0, extras_dominicales_festivas: 0 }
            });
        }
        const fila = filas.get(id);
        fila.minutos.dominicales_festivas += m.dominicales_festivas;
        fila.minutos.extras_dominicales_festivas += m.extras_dominicales_festivas;
    }
    return [...filas.values()].sort((a, b) => (a.campania ?? '').localeCompare(b.campania ?? '') || (a.nombre ?? '').localeCompare(b.nombre ?? ''));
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
