/**
 * Personal del equipo para jefes de área y directores, no coordinadores (asistencia.md §115): solo información laboral de la
 * gente vigente de su árbol, sin datos personales, salario, seguridad social ni documentos. Usa la misma lista
 * blanca de Workforce (utils/workforce.js, recursoshumanos §65) sin las columnas de retiro, porque el árbol solo
 * trae contratos vigentes.
 *
 * Puro: recibe las filas de personalEquipoRepository.laboralesDe(); `libroPersonalEquipo` escribe el .xlsx.
 */
const { CAMPOS_LABORALES } = require('./workforce');
const { fechaDMY } = require('./reporteEmpleados');
const { fechasReales } = require('./excelFechas');
const { fechaLaboral } = require('./fechaBogota');

const CAMPOS_DE_RETIRO = ['fecha_retiro', 'retiro_registrado_en', 'tipo_retiro', 'motivo_retiro'];
// Día (Bogotá) en que se creó la ficha en el sistema: la lista va de la más reciente a la más antigua.
const diaRegistro = (v) => {
    if (!v) return null;
    const d = v instanceof Date ? v : new Date(String(v).replace(' ', 'T') + 'Z');
    return Number.isNaN(d.getTime()) ? null : fechaLaboral(d);
};
const CAMPOS = [
    ['registrado_en', 'Fecha De Registro', (f) => diaRegistro(f.registrado_en), 'fecha'],
    ...CAMPOS_LABORALES.filter(([clave]) => !CAMPOS_DE_RETIRO.includes(clave))
];
const ENCABEZADOS = CAMPOS.map(([, h]) => h);

/** Fila del repositorio → objeto con claves JSON, solo los campos de la lista blanca. */
function empleadoPersonal(f) {
    return {
        id: f.id,
        directo: Boolean(f.directo),
        ...Object.fromEntries(CAMPOS.map(([clave, , valor]) => [clave, valor(f)]))
    };
}

/** Empleados ya presentados → objetos con los encabezados del Excel; fechas dd/mm/aaaa. */
function filasExcel(empleados) {
    return empleados.map((e) => Object.fromEntries(
        CAMPOS.map(([clave, h, , tipo]) => [h, tipo === 'fecha' ? fechaDMY(e[clave]) : e[clave]])
    ));
}

const ANCHOS = { 'Nombre Completo': 36, 'Director de Área': 32, 'Jefe de Área': 32, 'Jefe Inmediato': 32, 'Analista Encargado': 32, 'Gestor De Asistencia': 32 };

/** Libro "Personal" (y hoja "Resumen") con el personal del equipo. Devuelve el Buffer. */
function libroPersonalEquipo(empleados, generadoEn, XLSX = require('xlsx')) {
    const libro = XLSX.utils.book_new();
    const ws = XLSX.utils.json_to_sheet(filasExcel(empleados), { header: ENCABEZADOS });
    ws['!cols'] = ENCABEZADOS.map((h) => ({ wch: ANCHOS[h] || Math.max(12, h.length + 2) }));
    if (ws['!ref']) ws['!autofilter'] = { ref: ws['!ref'] };
    fechasReales(ws, XLSX);
    XLSX.utils.book_append_sheet(libro, ws, 'Personal');
    const resumen = XLSX.utils.aoa_to_sheet([
        ['Empleados', empleados.length],
        ['Generado', generadoEn || ''],
        ['Contenido', 'Solo información laboral del personal vigente de tu equipo: sin datos personales, salario ni documentos']
    ]);
    resumen['!cols'] = [{ wch: 12 }, { wch: 90 }];
    XLSX.utils.book_append_sheet(libro, resumen, 'Resumen');
    return XLSX.write(libro, { type: 'buffer', bookType: 'xlsx' });
}

/** personal_equipo_<AAAA-MM-DD>.xlsx */
const nombreArchivo = (hoy) => `personal_equipo_${hoy}.xlsx`;

module.exports = { CAMPOS, ENCABEZADOS, empleadoPersonal, filasExcel, libroPersonalEquipo, nombreArchivo };
