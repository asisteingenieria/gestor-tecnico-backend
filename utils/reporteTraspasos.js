/**
 * Descarga en Excel de los traspasos (claude/modulo recursoshumanos.md §65), con la búsqueda de la pantalla y un
 * rango opcional sobre la fecha de inicio. Workforce la recibe sin salarios ni bonos (`conSalarios: false`).
 *
 * Puro: recibe la query y las filas de Traspaso.getAll(); `generarLibro` escribe el .xlsx con la librería que se le pase.
 */
const { fechaDMY, fechaHoraBogota } = require('./reporteEmpleados');
const { fechasReales } = require('./excelFechas');

const FECHA_ISO = /^\d{4}-\d{2}-\d{2}$/;
const fechaValida = (t) => {
    if (!FECHA_ISO.test(t)) return false;
    const d = new Date(`${t}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === t;
};

const ESTADOS = { activo: 'Activo', finalizado: 'Finalizado', cancelado: 'Cancelado' };

/** `q` (texto), `desde`/`hasta` (AAAA-MM-DD sobre la fecha de inicio). */
function parsearFiltros(query = {}) {
    const q = String(query.q || '').trim().slice(0, 100);
    const desde = query.desde ? String(query.desde) : null;
    const hasta = query.hasta ? String(query.hasta) : null;
    if (desde && !fechaValida(desde)) return { error: 'La fecha "desde" no es válida (AAAA-MM-DD)' };
    if (hasta && !fechaValida(hasta)) return { error: 'La fecha "hasta" no es válida (AAAA-MM-DD)' };
    if (desde && hasta && desde > hasta) return { error: 'La fecha "desde" no puede ser posterior a "hasta"' };
    return { filtros: { q, desde, hasta } };
}

const sinTildes = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const dia = (f) => {
    if (!f) return '';
    if (f instanceof Date) return Number.isNaN(f.getTime()) ? '' : f.toISOString().slice(0, 10);
    return String(f).slice(0, 10);
};

/** Mismos campos de búsqueda que la pantalla (Traspasos.jsx) más el rango por fecha de inicio. */
function filtrar(filas, { q = '', desde = null, hasta = null } = {}) {
    const termino = sinTildes(q);
    return filas.filter((t) => {
        if (termino) {
            const campos = [t.empleado_nombre, t.empleado_identificacion, t.tipo_nombre, t.area_nueva_nombre, t.campania_nueva_nombre];
            if (!campos.some((c) => sinTildes(c).includes(termino))) return false;
        }
        const inicio = dia(t.fecha_inicio);
        if (desde && (!inicio || inicio < desde)) return false;
        if (hasta && (!inicio || inicio > hasta)) return false;
        return true;
    });
}

const texto = (v) => (v === null || v === undefined ? '' : String(v).trim());
const numero = (v) => (v === null || v === undefined || v === '' ? '' : Number(v));
const siNo = (v) => (v === null || v === undefined ? '' : (Number(v) ? 'SI' : 'NO'));

// [encabezado, valor, esSalario]
const COLUMNAS = [
    ['Número De Identificación', (t) => texto(t.empleado_identificacion)],
    ['Empleado', (t) => texto(t.empleado_nombre)],
    ['Tipo De Traspaso', (t) => texto(t.tipo_nombre)],
    ['Estado', (t) => ESTADOS[t.estado] || texto(t.estado)],
    ['Fecha Inicio', (t) => fechaDMY(t.fecha_inicio)],
    ['Fecha Fin', (t) => fechaDMY(t.fecha_fin)],
    ['Ratificación', (t) => siNo(t.ratificacion)],
    ['Tipo De Contrato Anterior', (t) => texto(t.tipo_contrato_anterior_nombre)],
    ['Ciudad Anterior', (t) => texto(t.ciudad_anterior_nombre)],
    ['Fecha Ingreso Anterior', (t) => fechaDMY(t.fecha_ingreso_anterior)],
    ['Área Anterior', (t) => texto(t.area_anterior_nombre)],
    ['Área Nueva', (t) => texto(t.area_nueva_nombre)],
    ['Campaña Anterior', (t) => texto(t.campania_anterior_nombre)],
    ['Campaña Nueva', (t) => texto(t.campania_nueva_nombre)],
    ['Centro De Costo Anterior', (t) => texto(t.centro_costo_anterior_nombre)],
    ['Centro De Costo Nuevo', (t) => texto(t.centro_costo_nuevo_nombre)],
    ['Cargo Anterior', (t) => texto(t.cargo_anterior_nombre)],
    ['Cargo Nuevo', (t) => texto(t.cargo_nuevo_nombre)],
    ['Cargo SSFF Anterior', (t) => texto(t.cargo_ssff_anterior)],
    ['Cargo SSFF Nuevo', (t) => texto(t.cargo_ssff_nuevo)],
    ['Salario Anterior', (t) => numero(t.salario_anterior), true],
    ['Salario Nuevo', (t) => numero(t.salario_nuevo), true],
    ['Bono No Prestacional Anterior', (t) => numero(t.bono_no_prestacional_anterior), true],
    ['Bono No Prestacional Nuevo', (t) => numero(t.bono_no_prestacional_nuevo), true],
    ['Bono Cafetería Anterior', (t) => numero(t.bono_cafeteria_anterior), true],
    ['Bono Cafetería Nuevo', (t) => numero(t.bono_cafeteria_nuevo), true],
    ['Jefe De Área Anterior', (t) => texto(t.jefe_area_anterior_nombre)],
    ['Jefe De Área Nuevo', (t) => texto(t.jefe_area_nuevo_nombre)],
    ['Jefe Inmediato Anterior', (t) => texto(t.jefe_inmediato_anterior_nombre)],
    ['Jefe Inmediato Nuevo', (t) => texto(t.jefe_inmediato_nuevo_nombre)],
    ['Modalidad Anterior', (t) => texto(t.modalidad_anterior_nombre)],
    ['Modalidad Nueva', (t) => texto(t.modalidad_nombre)],
    ['Fecha Inicio Trabajo En Casa', (t) => fechaDMY(t.fecha_inicio_trabajo_casa)],
    ['Fecha Fin Trabajo En Casa', (t) => fechaDMY(t.fecha_fin_trabajo_casa)],
    ['Diadema', (t) => texto(t.diadema)],
    ['Equipo De Cómputo', (t) => texto(t.equipo_computo)],
    ['Soportes Cargados', (t) => numero(t.soportes_cargados)],
    ['Soportes Requeridos', (t) => numero(t.soportes_requeridos)],
    ['Observaciones', (t) => texto(t.observaciones)],
    ['Fecha De Registro', (t) => fechaHoraBogota(t.created_at)]
];

const columnasDe = (conSalarios) => COLUMNAS.filter(([, , esSalario]) => conSalarios || !esSalario);
const encabezados = (conSalarios = true) => columnasDe(conSalarios).map(([h]) => h);

function armarFilas(filas, { conSalarios = true } = {}) {
    const columnas = columnasDe(conSalarios);
    return filas.map((t) => Object.fromEntries(columnas.map(([h, valor]) => [h, valor(t)])));
}

function nombreArchivo({ desde, hasta }, hoy) {
    return desde || hasta ? `traspasos_${desde || 'inicio'}_a_${hasta || hoy}.xlsx` : `traspasos_${hoy}.xlsx`;
}

const ANCHOS = { 'Empleado': 36, 'Tipo De Traspaso': 26, 'Observaciones': 50 };

function generarLibro(filasExcel, { q, desde, hasta }, generadoEn, XLSX = require('xlsx'), { conSalarios = true } = {}) {
    const libro = XLSX.utils.book_new();
    const header = encabezados(conSalarios);
    const ws = XLSX.utils.json_to_sheet(filasExcel, { header });
    ws['!cols'] = header.map((h) => ({ wch: ANCHOS[h] || Math.max(12, h.length + 2) }));
    ws['!autofilter'] = { ref: ws['!ref'] };
    fechasReales(ws, XLSX);
    XLSX.utils.book_append_sheet(libro, ws, 'Traspasos');
    const d = desde ? fechaDMY(desde) : null;
    const h = hasta ? fechaDMY(hasta) : null;
    const rango = d || h ? `Fecha de inicio ${d && h ? `del ${d} al ${h}` : d ? `desde el ${d}` : `hasta el ${h}`}` : 'Sin rango de fechas';
    const resumen = XLSX.utils.aoa_to_sheet([
        ['Búsqueda', q || 'Sin búsqueda'], ['Rango', rango],
        ['Traspasos', filasExcel.length], ['Generado', generadoEn || '']
    ]);
    resumen['!cols'] = [{ wch: 14 }, { wch: 60 }];
    XLSX.utils.book_append_sheet(libro, resumen, 'Filtros');
    return XLSX.write(libro, { type: 'buffer', bookType: 'xlsx' });
}

module.exports = { parsearFiltros, filtrar, armarFilas, encabezados, nombreArchivo, generarLibro };
