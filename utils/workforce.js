/**
 * Rol `workforce` (migración 114, claude/modulo recursoshumanos.md §65): consulta en solo lectura de
 * personal, novedades, traspasos, pasivo vacacional, reporte de horas extras y novedades de asistencia,
 * con descarga en Excel. Decidido con el usuario (2026-12-01):
 *   - Personal: solo información laboral. Nada personal (identificación secundaria, nacimiento, género, RH,
 *     dirección, teléfono, correo, hijos, contacto, banco, seguridad social, tallas), sin salario ni bonos y
 *     sin documentos ni expediente.
 *   - Novedades: sin el resumen del diagnóstico y sin soportes.
 *   - Traspasos: sin salarios ni bonos y sin soportes.
 *   - Pasivo vacacional y horas extras: solo días y horas, sin pesos ni salario.
 *
 * Puro: sin E/S. Lo usan routes/usersCompany.js, userCompanyController y el reporte de horas extras.
 */
const { fechaDMY, fechaHoraBogota } = require('./reporteEmpleados');
const { fechaLaboral } = require('./fechaBogota');
const { fechasReales } = require('./excelFechas');

const ROL = 'workforce';
const esWorkforce = (user) => user?.role === ROL;

const ETIQUETA_ESTADO = {
    activo: 'Activo', periodo_prueba: 'Periodo de prueba', suspendido: 'Suspendido',
    inactivo: 'Inactivo', retirado: 'Retirado'
};

const texto = (v) => (v === null || v === undefined ? '' : String(v).trim());
const nombreCompleto = (f) => [f.primer_nombre, f.segundo_nombre, f.primer_apellido, f.segundo_apellido]
    .filter(Boolean).join(' ').trim();
/** DATE de MySQL → 'AAAA-MM-DD' (o null). */
const iso = (f) => {
    if (!f) return null;
    if (f instanceof Date) return Number.isNaN(f.getTime()) ? null : f.toISOString().slice(0, 10);
    const s = String(f).slice(0, 10);
    return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
};

const diaRegistro = (v) => {
    if (!v) return null;
    const d = v instanceof Date ? v : new Date(String(v).replace(' ', 'T') + 'Z');
    return Number.isNaN(d.getTime()) ? null : fechaLaboral(d);
};

// [clave JSON, encabezado del Excel, valor de la fila de UserCompany.getParaExportar(), tipo].
// Lista blanca: lo que no está aquí no sale, aunque la consulta lo traiga.
const CAMPOS_LABORALES = [
    ['cedula', 'Número De Identificación', (f) => texto(f.numero_identificacion)],
    ['nombre', 'Nombre Completo', (f) => nombreCompleto(f)],
    ['estado', 'Estado', (f) => ETIQUETA_ESTADO[f.estado_contrato] || texto(f.estado_contrato) || 'Sin contrato'],
    ['cliente', 'Cliente', (f) => texto(f.cliente)],
    ['campania', 'Campaña', (f) => texto(f.campania)],
    ['area', 'Area', (f) => texto(f.area)],
    ['cargo', 'Cargo', (f) => texto(f.cargo)],
    ['centro_costo', 'Nombre_Centro_Costo', (f) => texto(f.centro_costo)],
    ['centro_costo_codigo', 'Codigo_Centro_Costo', (f) => texto(f.centro_costo_codigo)],
    ['ciudad_trabajo', 'Ciudad Donde Labora', (f) => texto(f.ciudad_trabajo)],
    ['piso', 'Piso', (f) => texto(f.piso)],
    ['modalidad', 'Modalidad', (f) => texto(f.modalidad)],
    ['oleada', 'Oleada', (f) => texto(f.oleada)],
    ['empresa', 'Empresa', (f) => texto(f.empresa)],
    ['tipo_contrato', 'Tipo De Contrato', (f) => texto(f.tipo_contrato)],
    ['fecha_ingreso', 'Fecha De Ingreso', (f) => iso(f.fecha_ingreso), 'fecha'],
    ['fecha_fin_periodo_prueba', 'Fecha Fin Periodo De Prueba', (f) => iso(f.fecha_fin_periodo_prueba), 'fecha'],
    ['fecha_fin_contrato', 'Fecha Fin Contrato', (f) => iso(f.fecha_fin_contrato), 'fecha'],
    ['fecha_retiro', 'Fecha De Retiro', (f) => iso(f.fecha_retiro), 'fecha'],
    // La que RRHH registró en el retiro; si la dejó vacía, la última jornada con entrada (§76).
    ['fecha_ultima_conexion', 'Fecha Última Conexión', (f) => iso(f.fecha_ultima_conexion) || iso(f.ultima_conexion_jornadas), 'fecha'],
    // Día (Bogotá) en que RRHH registró el retiro en el sistema (§71); retiro.created_at está en UTC.
    ['retiro_registrado_en', 'Retiro Registrado En', (f) => diaRegistro(f.retiro_registrado_en), 'fecha'],
    ['tipo_retiro', 'Tipo De Retiro', (f) => texto(f.tipo_retiro)],
    ['motivo_retiro', 'Motivo De Retiro', (f) => texto(f.motivo_retiro)],
    ['director_area', 'Director de Área', (f) => texto(f.director_area)],
    ['jefe_area', 'Jefe de Área', (f) => texto(f.jefe_area)],
    ['jefe_inmediato', 'Jefe Inmediato', (f) => texto(f.jefe_inmediato)],
    ['gestor_asistencia', 'Gestor De Asistencia', (f) => texto(f.gestor_asistencia)],
    ['analista_encargado', 'Analista Encargado', (f) => texto(f.analista_encargado)]
];

const ENCABEZADOS_LABORALES = CAMPOS_LABORALES.map(([, h]) => h);

/** Fila de UserCompany.getParaExportar() → solo los datos laborales, con claves JSON. */
function empleadoLaboral(f) {
    return {
        id: f.id,
        estado_contrato: f.estado_contrato || null,
        ...Object.fromEntries(CAMPOS_LABORALES.map(([clave, , valor]) => [clave, valor(f)]))
    };
}

/** Filas ya laborales (empleadoLaboral) → objetos con los encabezados del Excel; fechas dd/mm/aaaa. */
function filasExcelLaborales(empleados) {
    return empleados.map((e) => Object.fromEntries(
        CAMPOS_LABORALES.map(([clave, h, , tipo]) => [h, tipo === 'fecha' ? fechaDMY(e[clave]) : e[clave]])
    ));
}

const sinTildes = (t) => String(t || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
const SEPARADOR = '|';

/** Búsqueda (`q`) y campañas (`campanias`, separadas por "|") de la query, como las aplica la pantalla. */
function filtrosPantalla(query = {}) {
    return {
        q: String(query.q || '').trim().slice(0, 100),
        campanias: String(query.campanias || '').split(SEPARADOR).map((c) => c.trim()).filter(Boolean)
    };
}

/** Misma regla que PersonalLaboral.jsx: nombre, cédula, cargo o campaña contienen la búsqueda; campaña en la lista. */
function filtrarLaborales(empleados, { q = '', campanias = [] } = {}) {
    const termino = sinTildes(q);
    return empleados.filter((e) => {
        if (termino && ![e.nombre, e.cedula, e.cargo, e.campania].some((v) => sinTildes(v).includes(termino))) return false;
        if (campanias.length && !campanias.includes(e.campania || 'Sin campaña')) return false;
        return true;
    });
}

const ANCHOS = { 'Nombre Completo': 36, 'Director de Área': 32, 'Jefe de Área': 32, 'Jefe Inmediato': 32, 'Analista Encargado': 32, 'Gestor De Asistencia': 32 };

/** Libro de personal laboral: hoja "Personal" y hoja "Filtros". */
function libroPersonalLaboral(empleados, { estado, rango, busqueda = '', campanias = [] }, generadoEn, XLSX = require('xlsx')) {
    const libro = XLSX.utils.book_new();
    const filas = filasExcelLaborales(empleados);
    const ws = XLSX.utils.json_to_sheet(filas, { header: ENCABEZADOS_LABORALES });
    ws['!cols'] = ENCABEZADOS_LABORALES.map((h) => ({ wch: ANCHOS[h] || Math.max(12, h.length + 2) }));
    ws['!autofilter'] = { ref: ws['!ref'] };
    fechasReales(ws, XLSX);
    XLSX.utils.book_append_sheet(libro, ws, 'Personal');
    const resumen = XLSX.utils.aoa_to_sheet([
        ['Estado', estado], ['Rango', rango], ['Búsqueda', busqueda || 'Sin búsqueda'],
        ['Campaña', campanias.length ? campanias.join(', ') : 'Todas'], ['Empleados', filas.length], ['Generado', generadoEn || ''],
        ['Contenido', 'Solo información laboral: sin datos personales, salario ni documentos']
    ]);
    resumen['!cols'] = [{ wch: 14 }, { wch: 70 }];
    XLSX.utils.book_append_sheet(libro, resumen, 'Filtros');
    return XLSX.write(libro, { type: 'buffer', bookType: 'xlsx' });
}

const quitar = (obj, campos) => (obj ? Object.fromEntries(Object.entries(obj).filter(([k]) => !campos.includes(k))) : obj);

// Novedades: el diagnóstico es dato de salud.
const CAMPOS_NOVEDAD_OCULTOS = ['resumen_diagnostico'];
const novedadParaWorkforce = (n) => quitar(n, CAMPOS_NOVEDAD_OCULTOS);

// Traspasos: sin salarios ni bonos (anteriores y nuevos).
const CAMPOS_TRASPASO_OCULTOS = [
    'salario_anterior', 'salario_nuevo',
    'bono_no_prestacional_anterior', 'bono_no_prestacional_nuevo',
    'bono_cafeteria_anterior', 'bono_cafeteria_nuevo'
];
const traspasoParaWorkforce = (t) => quitar(t, CAMPOS_TRASPASO_OCULTOS);

// Reporte de horas extras: sin salario (las filas se arman sin dinero, ver reporteHorasExtraService).
const CAMPOS_HORA_EXTRA_OCULTOS = ['salario'];
const filaHorasExtraParaWorkforce = (f) => quitar(f, CAMPOS_HORA_EXTRA_OCULTOS);

module.exports = {
    ROL, esWorkforce,
    CAMPOS_LABORALES, ENCABEZADOS_LABORALES, empleadoLaboral, filasExcelLaborales, libroPersonalLaboral,
    filtrosPantalla, filtrarLaborales,
    CAMPOS_NOVEDAD_OCULTOS, novedadParaWorkforce,
    CAMPOS_TRASPASO_OCULTOS, traspasoParaWorkforce,
    CAMPOS_HORA_EXTRA_OCULTOS, filaHorasExtraParaWorkforce,
    fechaHoraBogota
};
