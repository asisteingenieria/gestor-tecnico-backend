const UserCompany = require('../models/UserCompany');
const NovedadRrhh = require('../models/NovedadRrhh');
const Traspaso = require('../models/Traspaso');
const Vacaciones = require('../models/Vacaciones');
const Retiro = require('../models/Retiro');
const Inhabilitacion = require('../models/Inhabilitacion');
const inhabilitadoService = require('../services/asistencia/inhabilitadoService');
const EmpleadoDocumento = require('../models/EmpleadoDocumento');
const EmpleadoArchivo = require('../models/EmpleadoArchivo');
const expedienteDisco = require('../utils/expedienteDisco');
const { CATEGORIA_POR_CLAVE, carpetaExpediente, subtipoNovedad } = require('../utils/expedientes');
const importEmpleadosExcel = require('../utils/importEmpleadosExcel');
const importEmpleadosService = require('../services/importEmpleadosService');
const { validarObligatorios } = require('../utils/validarEmpleado');
const fs = require('fs');
const { soportesNovedad, soportesTraspaso, documentosEmpleado } = require('../middleware/uploadSoportesRrhh');
const { fechaLaboral } = require('../utils/fechaBogota');
const retiroEquipoService = require('../services/asistencia/retiroEquipoService');
const cambioCoordinadorService = require('../services/asistencia/cambioCoordinadorService');
const reporteJefaturas = require('../utils/reporteJefaturas');
const reporteEmpleados = require('../utils/reporteEmpleados');
const reporteNovedades = require('../utils/reporteNovedades');
const pasivoVacacional = require('../utils/pasivoVacacional');
const vacacionesNovedad = require('../utils/vacacionesNovedad');
const camposNovedad = require('../utils/camposNovedad');
const PasivoVacacional = require('../models/PasivoVacacional');
const workforce = require('../utils/workforce');
const reporteTraspasos = require('../utils/reporteTraspasos');

const { prepararTraspaso, ETIQUETAS: ETIQUETAS_TRASPASO } = require('../utils/camposTraspaso');

// Valida un traspaso según su tipo (hoja "TRASPASOS", migración 070) y deja en NULL lo que no
// aplica. Devuelve { error } o { datos }.
async function prepararPayloadTraspaso(body) {
    if (!body.contrato_id) return { error: 'Selecciona un empleado con contrato' };
    if (!body.tipo_traspaso_id) return { error: 'El tipo de traspaso es obligatorio' };
    const codigo = await Traspaso.codigoDeTipo(body.tipo_traspaso_id);
    if (!codigo) return { error: 'Tipo de traspaso inválido' };
    const { datos, faltantes } = prepararTraspaso(codigo, body);
    if (faltantes.length) return { error: `Faltan datos para este tipo de traspaso: ${faltantes.map(f => ETIQUETAS_TRASPASO[f] || f).join(', ')}` };
    return { datos };
}

// Un ID de catálogo o de contrato que no existe llega a MySQL como violación de FK: es un dato
// inválido del cliente (400), no un error del servidor.
const esReferenciaInvalida = (error) => error.status === 400 || error.code === 'ER_NO_REFERENCED_ROW_2' || error.code === 'ER_NO_REFERENCED_ROW';
const MENSAJE_REFERENCIA_INVALIDA = 'Alguno de los datos seleccionados (empleado, contrato o catálogo) no existe';

// Un archivo que no es Excel (o un Excel sin la hoja de empleados) se leía como "0 filas" y la
// previsualización salía en blanco sin explicar nada.
const ARCHIVO_SIN_EMPLEADOS = 'El archivo no tiene filas de empleados: revisa que sea la plantilla de empleados (hoja "Empleados") con al menos una fila llena';

const fechaDia = (f) => (f ? String(f).slice(0, 10) : '');

// Inhabilitado (migración 127, recursoshumanos §80): solo con el botón Inhabilitar, no eligiéndolo en el formulario.
async function eligeInhabilitado(data) {
    const elegido = data?.contrato?.estado_contrato_id;
    if (!elegido) return false;
    return String(elegido) === String(await Inhabilitacion.idEstadoInhabilitado());
}
const MENSAJE_ELEGIR_INHABILITADO = 'El estado inhabilitado se pone con el botón Inhabilitar del detalle del empleado';

function validarNovedad({ contrato_id, tipo_novedad_id, fecha_inicial, fecha_final, fecha_retorno, total_dias }) {
    if (!contrato_id || !tipo_novedad_id || !fecha_inicial) return 'contrato_id, tipo_novedad_id y fecha_inicial son obligatorios';
    if (fecha_final && fechaDia(fecha_final) < fechaDia(fecha_inicial)) return 'La fecha final no puede ser anterior a la fecha inicial';
    if (fecha_retorno && fechaDia(fecha_retorno) < fechaDia(fecha_inicial)) return 'La fecha de retorno no puede ser anterior a la fecha inicial';
    if (Number(total_dias) < 0) return 'El total de días no puede ser negativo';
    return null;
}

// Valida la novedad y, si es de Vacaciones, su modalidad (disfrutadas/compensadas/ambas, §59).
// Devuelve { error } o { datos } con los campos de vacaciones normalizados y total_dias = su suma.
async function prepararNovedad(body) {
    const error = validarNovedad(body);
    if (error) return { error };
    const tipo = await NovedadRrhh.nombreTipo(body.tipo_novedad_id);
    const { error: errorVacaciones, campos } = vacacionesNovedad.normalizar(body, vacacionesNovedad.esVacaciones(tipo));
    if (errorVacaciones) return { error: errorVacaciones };
    // Sin los campos que no aplican al tipo (origen/diagnóstico fuera de incapacidades, fechas de descanso en compensadas, §59.1).
    return { datos: camposNovedad.limpiarPorTipo({ ...body, ...campos }, tipo) };
}

function validarVacaciones(body) {
    if (!body.contrato_id || !body.fecha_corte) return 'contrato_id y fecha_corte son obligatorios';
    for (const campo of ['dias_trabajados', 'dias_acumulados', 'dias_tomados', 'dias_compensados', 'pasivo_vacacional']) {
        if (Number(body[campo]) < 0) return 'Los días y el pasivo vacacional no pueden ser negativos';
    }
    for (const periodo of (body.periodos || [])) {
        if (periodo.fecha_inicio && periodo.fecha_final && fechaDia(periodo.fecha_final) < fechaDia(periodo.fecha_inicio)) {
            return `El periodo ${periodo.periodo_tomado || ''} termina antes de empezar`.replace('  ', ' ');
        }
    }
    return null;
}

const rutaArchivoSoporte = soportesNovedad.ruta;
const borrarArchivoSoporte = soportesNovedad.borrar;

// Envía un archivo de soporte (novedad o traspaso) con su nombre original, para verlo en el navegador.
// Los primeros bytes de un PDF son "%PDF-".
async function empiezaComoPdf(ruta) {
    const handle = await fs.promises.open(ruta, 'r');
    try {
        const { buffer, bytesRead } = await handle.read(Buffer.alloc(5), 0, 5, 0);
        return bytesRead === 5 && buffer.toString('latin1') === '%PDF-';
    } finally {
        await handle.close();
    }
}

function enviarSoporte(res, soporte, ruta) {
    if (!ruta || !fs.existsSync(ruta)) {
        return res.status(404).json({ success: false, message: 'Soporte no encontrado' });
    }
    res.setHeader('Content-Type', soporte.mime);
    res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(soporte.nombre_original)}`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.sendFile(ruta);
}

const CAMPOS_PERSONALES = [
    'numero_identificacion', 'tipo_identificacion_id',
    'numero_identificacion_secundaria', 'tipo_identificacion_secundaria_id',
    'fecha_expedicion', 'ciudad_expedicion_id',
    'primer_nombre', 'segundo_nombre', 'primer_apellido', 'segundo_apellido',
    'fecha_nacimiento', 'ciudad_nacimiento_id', 'numero_hijos',
    'estado_civil_id', 'grupo_sanguineo_id', 'genero_id',
    'email', 'telefono', 'usuario_ssff', 'rut',
    'declarante_renta', 'libreta_militar_numero'
];

function extraerCampos(body) {
    const data = {};
    for (const campo of CAMPOS_PERSONALES) {
        data[campo] = body[campo];
    }
    data.contrato = body.contrato || {};
    data.salario = body.salario || {};
    data.seguridad_social = body.seguridad_social || {};
    data.cuenta_bancaria = body.cuenta_bancaria || {};
    data.direccion = body.direccion || {};
    data.contacto_emergencia = body.contacto_emergencia || {};
    data.vacunacion = body.vacunacion || null;
    data.dotacion = body.dotacion || null;
    data.recursos = body.recursos || null;
    return data;
}

const userCompanyController = {
    async getAll(req, res) {
        try {
            const soloSinUsuario = req.query.sin_usuario === 'true';
            const empleados = await UserCompany.getAll({ soloSinUsuario });
            res.json({ empleados });
        } catch (error) {
            console.error('Error al obtener empleados:', error);
            res.status(500).json({ success: false, message: 'Error interno del servidor', error: error.message });
        }
    },

    async getById(req, res) {
        try {
            const empleado = await UserCompany.getByIdCompleto(req.params.id);
            if (!empleado) {
                return res.status(404).json({ success: false, message: 'Empleado no encontrado' });
            }
            res.json({ empleado });
        } catch (error) {
            console.error('Error al obtener empleado:', error);
            res.status(500).json({ success: false, message: 'Error interno del servidor', error: error.message });
        }
    },

    async getCatalogos(req, res) {
        try {
            const catalogos = await UserCompany.getCatalogos();
            res.json({ catalogos });
        } catch (error) {
            console.error('Error al obtener catálogos:', error);
            res.status(500).json({ success: false, message: 'Error interno del servidor', error: error.message });
        }
    },

    async create(req, res) {
        try {
            const data = extraerCampos(req.body);
            // Analista encargado = quien registra el empleado, tomado del login (no del
            // formulario) — por eso se pisa aquí sin importar lo que traiga el body.
            data.contrato.analista_encargado_id = req.user.users_company_id || null;
            if (await eligeInhabilitado(data)) {
                return res.status(400).json({ success: false, message: MENSAJE_ELEGIR_INHABILITADO });
            }

            const errorValidacion = validarObligatorios(data);
            if (errorValidacion) {
                return res.status(400).json({ success: false, message: errorValidacion });
            }

            const empleado = await UserCompany.create(data);
            global.emitirEmpleadosCambio?.();
            res.status(201).json({ success: true, message: 'Empleado creado exitosamente', empleado });
        } catch (error) {
            console.error('Error al crear empleado:', error);
            if (error.message.includes('Ya existe')) {
                return res.status(409).json({ success: false, message: error.message, type: 'DUPLICATE_IDENTIFICACION' });
            }
            if (esReferenciaInvalida(error)) {
                return res.status(400).json({ success: false, message: error.status === 400 ? error.message : MENSAJE_REFERENCIA_INVALIDA });
            }
            res.status(500).json({ success: false, message: 'Error interno del servidor', error: error.message });
        }
    },

    async update(req, res) {
        try {
            const { id } = req.params;
            const data = extraerCampos(req.body);

            const existe = await UserCompany.getById(id);
            if (!existe) {
                return res.status(404).json({ success: false, message: 'Empleado no encontrado' });
            }

            if (await eligeInhabilitado(data)) {
                return res.status(400).json({ success: false, message: MENSAJE_ELEGIR_INHABILITADO });
            }

            const errorValidacion = validarObligatorios(data);
            if (errorValidacion) {
                return res.status(400).json({ success: false, message: errorValidacion });
            }

            const actualizado = await UserCompany.update(id, data);
            if (!actualizado) {
                return res.status(404).json({ success: false, message: 'No se pudo actualizar el empleado' });
            }
            global.emitirEmpleadosCambio?.();
            res.json({ success: true, message: 'Empleado actualizado exitosamente' });
        } catch (error) {
            console.error('Error al actualizar empleado:', error);
            if (error.message.includes('Ya existe')) {
                return res.status(409).json({ success: false, message: error.message, type: 'DUPLICATE_IDENTIFICACION' });
            }
            if (esReferenciaInvalida(error)) {
                return res.status(400).json({ success: false, message: error.status === 400 ? error.message : MENSAJE_REFERENCIA_INVALIDA });
            }
            res.status(500).json({ success: false, message: 'Error interno del servidor', error: error.message });
        }
    },

    async delete(req, res) {
        try {
            const { id } = req.params;

            const existe = await UserCompany.getById(id);
            if (!existe) {
                return res.status(404).json({ success: false, message: 'Empleado no encontrado' });
            }

            // Las novedades y traspasos caen por CASCADE con el contrato, pero sus archivos de
            // soporte están en disco: se recogen antes y se borran después del commit.
            const archivosNovedades = await NovedadRrhh.archivosDeEmpleado(id);
            const archivosTraspasos = await Traspaso.archivosDeEmpleado(id);
            const archivosDocumentos = await EmpleadoDocumento.archivosDeEmpleado(id);
            // El expediente documental (097) NO se borra del disco: son los documentos de Gestión Humana
            // (muchos copiados de la carpeta compartida). Sus registros caen por CASCADE; los archivos se
            // quedan en storage/expedientes/ y se vuelven a asociar con registrarExpedientes.js si hace falta.
            await UserCompany.delete(id);
            archivosNovedades.forEach(borrarArchivoSoporte);
            archivosTraspasos.forEach(soportesTraspaso.borrar);
            archivosDocumentos.forEach(documentosEmpleado.borrar);
            global.emitirEmpleadosCambio?.();
            res.json({ success: true, message: 'Empleado eliminado exitosamente. Los activos asignados quedaron sin empleado.' });
        } catch (error) {
            console.error('Error al eliminar empleado:', error);
            res.status(500).json({ success: false, message: 'Error interno del servidor', error: error.message });
        }
    },

    // ==================== IMPORT MASIVO DESDE EXCEL ====================

    async previewImportExcel(req, res) {
        try {
            if (!req.file) {
                return res.status(400).json({ success: false, message: 'No se recibió ningún archivo' });
            }
            const { filas, errores_parseo } = importEmpleadosExcel.parsearArchivo(req.file.buffer);
            if (filas.length === 0 && errores_parseo.length === 0) {
                return res.status(400).json({ success: false, message: ARCHIVO_SIN_EMPLEADOS });
            }
            const reporte = await importEmpleadosService.previsualizar(filas);
            res.json({ success: true, errores_parseo, ...reporte });
        } catch (error) {
            console.error('Error al previsualizar import de empleados:', error);
            res.status(500).json({ success: false, message: 'Error interno del servidor', error: error.message });
        }
    },

    async commitImportExcel(req, res) {
        try {
            if (!req.file) {
                return res.status(400).json({ success: false, message: 'No se recibió ningún archivo' });
            }
            const { filas, errores_parseo } = importEmpleadosExcel.parsearArchivo(req.file.buffer);
            if (filas.length === 0 && errores_parseo.length === 0) {
                return res.status(400).json({ success: false, message: ARCHIVO_SIN_EMPLEADOS });
            }
            const reporte = await importEmpleadosService.confirmar(filas);
            global.emitirEmpleadosCambio?.();
            res.json({ success: true, message: 'Importación completada', errores_parseo, ...reporte });
        } catch (error) {
            if (error.codigo === 'NO_COINCIDE_CATALOGO') {
                return res.status(409).json({ success: false, message: error.message, no_coinciden: error.noCoinciden });
            }
            console.error('Error al confirmar import de empleados:', error);
            res.status(500).json({ success: false, message: 'Error interno del servidor', error: error.message });
        }
    },

    async getGastoTotal(req, res) {
        try {
            const gasto = await UserCompany.getGastoTotal();
            res.json({ gasto });
        } catch (error) {
            console.error('Error al obtener gasto total:', error);
            res.status(500).json({ success: false, message: 'Error interno del servidor', error: error.message });
        }
    },

    // Descarga en Excel de la jefatura de cada empleado vigente y quién le sube el horario (§51).
    async exportarJefaturas(req, res) {
        try {
            const filas = await UserCompany.getJefaturas();
            const buffer = reporteJefaturas.generarLibro(reporteJefaturas.armarReporteJefaturas(filas));
            res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
            res.setHeader('Content-Disposition', `attachment; filename="jefaturas_${fechaLaboral(new Date())}.xlsx"`);
            res.send(buffer);
        } catch (error) {
            console.error('Error al exportar jefaturas:', error);
            res.status(500).json({ success: false, message: 'Error interno del servidor', error: error.message });
        }
    },

    // Descarga en Excel de los empleados con toda su información, filtrada por estado y rango de fechas
    // (ingreso, retiro o registro), combinables (§56). Solo RRHH y financiera.
    async exportarEmpleados(req, res) {
        try {
            const { filtros, error } = reporteEmpleados.parsearFiltros(req.query);
            if (error) return res.status(400).json({ success: false, message: error });
            const filas = await UserCompany.getParaExportar(filtros);
            const ahora = new Date();
            const hoy = fechaLaboral(ahora);
            const buffer = reporteEmpleados.generarLibro(
                reporteEmpleados.armarFilas(filas), filtros, reporteEmpleados.fechaHoraBogota(ahora)
            );
            res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
            res.setHeader('Content-Disposition', `attachment; filename="${reporteEmpleados.nombreArchivo(filtros, hoy)}"`);
            res.setHeader('X-Total-Empleados', String(filas.length));
            res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition, X-Total-Empleados');
            res.send(buffer);
        } catch (error) {
            console.error('Error al exportar empleados:', error);
            res.status(500).json({ success: false, message: 'Error interno del servidor', error: error.message });
        }
    },

    // Personal con solo información laboral (Workforce, §65): mismos filtros que la descarga de empleados (§56),
    // sin datos personales, salario ni documentos (lista blanca de utils/workforce.js).
    async getPersonalLaboral(req, res) {
        try {
            const { filtros, error } = reporteEmpleados.parsearFiltros(req.query);
            if (error) return res.status(400).json({ success: false, message: error });
            const filas = await UserCompany.getParaExportar(filtros);
            res.json({ success: true, empleados: filas.map(workforce.empleadoLaboral) });
        } catch (error) {
            console.error('Error al obtener el personal laboral:', error);
            res.status(500).json({ success: false, message: 'Error interno del servidor', error: error.message });
        }
    },

    async exportarPersonalLaboral(req, res) {
        try {
            const { filtros, error } = reporteEmpleados.parsearFiltros(req.query);
            if (error) return res.status(400).json({ success: false, message: error });
            const pantalla = workforce.filtrosPantalla(req.query);
            const empleados = workforce.filtrarLaborales((await UserCompany.getParaExportar(filtros)).map(workforce.empleadoLaboral), pantalla);
            const ahora = new Date();
            const hoy = fechaLaboral(ahora);
            const buffer = workforce.libroPersonalLaboral(
                empleados,
                { ...reporteEmpleados.describirFiltros(filtros), busqueda: pantalla.q, campanias: pantalla.campanias },
                reporteEmpleados.fechaHoraBogota(ahora)
            );
            res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
            res.setHeader('Content-Disposition', `attachment; filename="${reporteEmpleados.nombreArchivo(filtros, hoy).replace(/^empleados_/, 'personal_laboral_')}"`);
            res.setHeader('X-Total-Empleados', String(empleados.length));
            res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition, X-Total-Empleados');
            res.send(buffer);
        } catch (error) {
            console.error('Error al exportar el personal laboral:', error);
            res.status(500).json({ success: false, message: 'Error interno del servidor', error: error.message });
        }
    },

    async getActivos(req, res) {
        try {
            const { id } = req.params;

            const existe = await UserCompany.getById(id);
            if (!existe) {
                return res.status(404).json({ success: false, message: 'Empleado no encontrado' });
            }

            const activos = await UserCompany.getActivos(id);
            res.json({ empleado: existe, activos });
        } catch (error) {
            console.error('Error al obtener activos del empleado:', error);
            res.status(500).json({ success: false, message: 'Error interno del servidor', error: error.message });
        }
    },

    async assignActivo(req, res) {
        try {
            const { id, activoId } = req.params;

            const empleado = await UserCompany.getById(id);
            if (!empleado) {
                return res.status(404).json({ success: false, message: 'Empleado no encontrado' });
            }

            const ok = await UserCompany.assignActivo(id, activoId);
            if (!ok) {
                return res.status(404).json({ success: false, message: 'Activo no encontrado' });
            }
            res.json({ success: true, message: 'Activo asignado exitosamente' });
        } catch (error) {
            console.error('Error al asignar activo:', error);
            res.status(500).json({ success: false, message: 'Error interno del servidor', error: error.message });
        }
    },

    async unassignActivo(req, res) {
        try {
            const { id, activoId } = req.params;

            const empleado = await UserCompany.getById(id);
            if (!empleado) {
                return res.status(404).json({ success: false, message: 'Empleado no encontrado' });
            }

            const ok = await UserCompany.unassignActivo(activoId);
            if (!ok) {
                return res.status(404).json({ success: false, message: 'Activo no encontrado' });
            }
            res.json({ success: true, message: 'Activo desasignado exitosamente' });
        } catch (error) {
            console.error('Error al desasignar activo:', error);
            res.status(500).json({ success: false, message: 'Error interno del servidor', error: error.message });
        }
    },

    // ==================== NOVEDADES RRHH ====================

    async getNovedades(req, res) {
        try {
            const { contrato_id, tipo_novedad_id, desde, hasta } = req.query;
            const novedades = await NovedadRrhh.getAll({ contrato_id, tipo_novedad_id, desde, hasta });
            // Workforce no ve el diagnóstico (§65).
            res.json({ novedades: workforce.esWorkforce(req.user) ? novedades.map(workforce.novedadParaWorkforce) : novedades });
        } catch (error) {
            console.error('Error al obtener novedades:', error);
            res.status(500).json({ success: false, message: 'Error interno del servidor', error: error.message });
        }
    },

    // Descarga en Excel del Consolidado de novedades con los mismos filtros de la pantalla (§57).
    async exportarNovedades(req, res) {
        try {
            const { filtros, error } = reporteNovedades.parsearFiltros(req.query);
            if (error) return res.status(400).json({ success: false, message: error });
            const filas = reporteNovedades.filtrar(await NovedadRrhh.getAll(), filtros);
            const ahora = new Date();
            const opciones = { omitir: workforce.esWorkforce(req.user) ? ['Diagnóstico'] : [] };
            const buffer = reporteNovedades.generarLibro(
                reporteNovedades.armarFilas(filas, opciones), filtros, reporteEmpleados.fechaHoraBogota(ahora), undefined, opciones
            );
            res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
            res.setHeader('Content-Disposition', `attachment; filename="${reporteNovedades.nombreArchivo(filtros, fechaLaboral(ahora))}"`);
            res.setHeader('X-Total-Novedades', String(filas.length));
            res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition, X-Total-Novedades');
            res.send(buffer);
        } catch (error) {
            console.error('Error al exportar novedades:', error);
            res.status(500).json({ success: false, message: 'Error interno del servidor', error: error.message });
        }
    },

    // ---- Pasivo vacacional calculado (§58) ----

    async getPasivoVacacional(req, res) {
        try {
            const fecha = req.query.fecha || fechaLaboral(new Date());
            if (!pasivoVacacional.fechaValida(fecha)) {
                return res.status(400).json({ success: false, message: 'La fecha no es válida (AAAA-MM-DD)' });
            }
            const [empleados, novedades, festivos] = await Promise.all([
                PasivoVacacional.getEmpleados(fecha), PasivoVacacional.getNovedadesVacaciones(), PasivoVacacional.getFestivos()
            ]);
            const resultado = pasivoVacacional.calcular(empleados, novedades, fecha, { festivos });
            // RRHH ve el pasivo solo en días; el salario y el valor en pesos son de financiera.
            const conValores = pasivoVacacional.veValores(req.user);
            res.json({ fecha, con_valores: conValores, ...(conValores ? resultado : pasivoVacacional.sinValores(resultado)) });
        } catch (error) {
            console.error('Error al calcular el pasivo vacacional:', error);
            res.status(500).json({ success: false, message: 'Error interno del servidor', error: error.message });
        }
    },

    async exportarPasivoVacacional(req, res) {
        try {
            const ahora = new Date();
            const fecha = req.query.fecha || fechaLaboral(ahora);
            if (!pasivoVacacional.fechaValida(fecha)) {
                return res.status(400).json({ success: false, message: 'La fecha no es válida (AAAA-MM-DD)' });
            }
            const [empleados, novedades, festivos] = await Promise.all([
                PasivoVacacional.getEmpleados(fecha), PasivoVacacional.getNovedadesVacaciones(), PasivoVacacional.getFestivos()
            ]);
            const resultado = pasivoVacacional.calcular(empleados, novedades, fecha, { festivos });
            const buffer = pasivoVacacional.generarLibro(
                resultado, fecha, reporteEmpleados.fechaHoraBogota(ahora), undefined,
                { conValores: pasivoVacacional.veValores(req.user) }
            );
            res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
            res.setHeader('Content-Disposition', `attachment; filename="pasivo_vacacional_${fecha}.xlsx"`);
            res.setHeader('X-Total-Empleados', String(resultado.filas.length));
            res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition, X-Total-Empleados');
            res.send(buffer);
        } catch (error) {
            console.error('Error al exportar el pasivo vacacional:', error);
            res.status(500).json({ success: false, message: 'Error interno del servidor', error: error.message });
        }
    },

    // Financiera ajusta el saldo inicial (fecha de corte, disfrutados y compensados al corte) de un empleado (§58.2).
    async ajustarSaldoPasivo(req, res) {
        try {
            const empleadoId = Number(req.params.empleadoId);
            if (!Number.isInteger(empleadoId) || empleadoId <= 0) {
                return res.status(400).json({ success: false, message: 'Empleado no válido' });
            }
            const { error, datos } = pasivoVacacional.validarAjuste(req.body, fechaLaboral(new Date()));
            if (error) return res.status(400).json({ success: false, message: error });
            if (!(await PasivoVacacional.empleadoExiste(empleadoId))) {
                return res.status(404).json({ success: false, message: 'Empleado no encontrado' });
            }
            // El corte no puede caer dentro de unas vacaciones registradas: daría disfrutados negativos (§58.9).
            const enCurso = pasivoVacacional.vacacionesEnCurso(
                datos.fecha_corte, await PasivoVacacional.getNovedadesVacaciones([empleadoId])
            );
            if (enCurso) {
                return res.status(400).json({ success: false, message: pasivoVacacional.errorCorteEnVacaciones(enCurso) });
            }
            await PasivoVacacional.ajustarSaldo(empleadoId, datos, req.user.id);
            res.json({ success: true, message: 'Saldo del pasivo vacacional ajustado' });
        } catch (error) {
            console.error('Error al ajustar el saldo del pasivo vacacional:', error);
            res.status(500).json({ success: false, message: 'Error interno del servidor', error: error.message });
        }
    },

    async historialSaldoPasivo(req, res) {
        try {
            const empleadoId = Number(req.params.empleadoId);
            if (!Number.isInteger(empleadoId) || empleadoId <= 0) {
                return res.status(400).json({ success: false, message: 'Empleado no válido' });
            }
            res.json({ success: true, ajustes: await PasivoVacacional.historialAjustes(empleadoId) });
        } catch (error) {
            console.error('Error al consultar los ajustes del pasivo vacacional:', error);
            res.status(500).json({ success: false, message: 'Error interno del servidor', error: error.message });
        }
    },


    async getNovedadById(req, res) {
        try {
            const novedad = await NovedadRrhh.getById(req.params.novedadId);
            if (!novedad) {
                return res.status(404).json({ success: false, message: 'Novedad no encontrada' });
            }
            res.json({ novedad: workforce.esWorkforce(req.user) ? workforce.novedadParaWorkforce(novedad) : novedad });
        } catch (error) {
            console.error('Error al obtener novedad:', error);
            res.status(500).json({ success: false, message: 'Error interno del servidor', error: error.message });
        }
    },

    async createNovedad(req, res) {
        try {
            const { error: errorValidacion, datos } = await prepararNovedad(req.body);
            if (errorValidacion) {
                return res.status(400).json({ success: false, message: errorValidacion });
            }
            const novedad = await NovedadRrhh.create(datos);
            res.status(201).json({ success: true, message: 'Novedad creada exitosamente', novedad });
        } catch (error) {
            console.error('Error al crear novedad:', error);
            if (esReferenciaInvalida(error)) {
                return res.status(400).json({ success: false, message: error.status === 400 ? error.message : MENSAJE_REFERENCIA_INVALIDA });
            }
            res.status(500).json({ success: false, message: 'Error interno del servidor', error: error.message });
        }
    },

    async updateNovedad(req, res) {
        try {
            const { error: errorValidacion, datos } = await prepararNovedad(req.body);
            if (errorValidacion) {
                return res.status(400).json({ success: false, message: errorValidacion });
            }
            const ok = await NovedadRrhh.update(req.params.novedadId, datos);
            if (!ok) {
                return res.status(404).json({ success: false, message: 'Novedad no encontrada' });
            }
            res.json({ success: true, message: 'Novedad actualizada exitosamente' });
        } catch (error) {
            console.error('Error al actualizar novedad:', error);
            if (esReferenciaInvalida(error)) {
                return res.status(400).json({ success: false, message: error.status === 400 ? error.message : MENSAJE_REFERENCIA_INVALIDA });
            }
            res.status(500).json({ success: false, message: 'Error interno del servidor', error: error.message });
        }
    },

    async deleteNovedad(req, res) {
        try {
            const archivos = await NovedadRrhh.archivosDeNovedad(req.params.novedadId);
            const ok = await NovedadRrhh.delete(req.params.novedadId);
            if (!ok) {
                return res.status(404).json({ success: false, message: 'Novedad no encontrada' });
            }
            archivos.forEach(borrarArchivoSoporte);
            res.json({ success: true, message: 'Novedad eliminada exitosamente' });
        } catch (error) {
            console.error('Error al eliminar novedad:', error);
            res.status(500).json({ success: false, message: 'Error interno del servidor', error: error.message });
        }
    },

    // ---- Soportes documentales de una novedad (PDF o imagen, migración 069) ----

    async getSoportesNovedad(req, res) {
        try {
            if (!await NovedadRrhh.getById(req.params.novedadId)) {
                return res.status(404).json({ success: false, message: 'Novedad no encontrada' });
            }
            const [soportes, expediente] = await Promise.all([
                NovedadRrhh.getSoportes(req.params.novedadId),
                NovedadRrhh.getDocumentosExpediente(req.params.novedadId)
            ]);
            res.json({ soportes, expediente });
        } catch (error) {
            console.error('Error al obtener soportes de la novedad:', error);
            res.status(500).json({ success: false, message: 'Error interno del servidor', error: error.message });
        }
    },

    // Documento del expediente enlazado a la novedad (migración 098, cargue masivo §50).
    async descargarDocumentoExpedienteNovedad(req, res) {
        try {
            const archivo = await NovedadRrhh.getDocumentoExpediente(req.params.novedadId, req.params.archivoId);
            const ruta = archivo && expedienteDisco.rutaSegura(archivo.ruta);
            if (!ruta || !fs.existsSync(ruta)) {
                return res.status(404).json({ success: false, message: 'Archivo no encontrado' });
            }
            const disposicion = req.query.descargar ? 'attachment' : 'inline';
            res.setHeader('Content-Type', archivo.mime);
            res.setHeader('Content-Disposition', `${disposicion}; filename*=UTF-8''${encodeURIComponent(archivo.nombre)}`);
            res.setHeader('X-Content-Type-Options', 'nosniff');
            res.sendFile(ruta);
        } catch (error) {
            console.error('Error al descargar documento del expediente de la novedad:', error);
            res.status(500).json({ success: false, message: 'Error interno del servidor', error: error.message });
        }
    },

    async subirSoporteNovedad(req, res) {
        const { novedadId, tipoSoporteId } = req.params;
        try {
            if (!req.file) {
                return res.status(400).json({ success: false, message: 'Falta el archivo del soporte' });
            }
            if (!await NovedadRrhh.getById(novedadId)) {
                borrarArchivoSoporte(req.file.filename);
                return res.status(404).json({ success: false, message: 'Novedad no encontrada' });
            }
            if (!await NovedadRrhh.soporteAplica(novedadId, tipoSoporteId)) {
                borrarArchivoSoporte(req.file.filename);
                return res.status(400).json({ success: false, message: 'Ese soporte no aplica al tipo de esta novedad' });
            }
            const anterior = await NovedadRrhh.guardarSoporte(novedadId, tipoSoporteId, {
                nombre: req.file.filename, nombreOriginal: req.file.originalname, mime: req.file.mimetype, tamano: req.file.size
            }, req.user?.id);
            if (anterior) borrarArchivoSoporte(anterior);
            res.status(201).json({ success: true, message: 'Soporte cargado', soportes: await NovedadRrhh.getSoportes(novedadId) });
        } catch (error) {
            if (req.file) borrarArchivoSoporte(req.file.filename);
            console.error('Error al cargar soporte de la novedad:', error);
            res.status(500).json({ success: false, message: 'Error interno del servidor', error: error.message });
        }
    },

    async descargarSoporteNovedad(req, res) {
        try {
            const soporte = await NovedadRrhh.getSoporte(req.params.novedadId, req.params.tipoSoporteId);
            enviarSoporte(res, soporte, soporte && rutaArchivoSoporte(soporte.archivo));
        } catch (error) {
            console.error('Error al descargar soporte de la novedad:', error);
            res.status(500).json({ success: false, message: 'Error interno del servidor', error: error.message });
        }
    },

    async eliminarSoporteNovedad(req, res) {
        try {
            const archivo = await NovedadRrhh.eliminarSoporte(req.params.novedadId, req.params.tipoSoporteId);
            if (!archivo) {
                return res.status(404).json({ success: false, message: 'Soporte no encontrado' });
            }
            borrarArchivoSoporte(archivo);
            res.json({ success: true, message: 'Soporte eliminado', soportes: await NovedadRrhh.getSoportes(req.params.novedadId) });
        } catch (error) {
            console.error('Error al eliminar soporte de la novedad:', error);
            res.status(500).json({ success: false, message: 'Error interno del servidor', error: error.message });
        }
    },

    // ==================== DOCUMENTOS DEL EMPLEADO (migración 088) ====================
    // Documentación del empleado y contrato y anexos: un PDF unificado por tipo, hasta 50 MB.

    async getDocumentosEmpleado(req, res) {
        try {
            if (!await UserCompany.getById(req.params.id)) {
                return res.status(404).json({ success: false, message: 'Empleado no encontrado' });
            }
            res.json({ success: true, documentos: await EmpleadoDocumento.getByEmpleado(req.params.id) });
        } catch (error) {
            console.error('Error al obtener documentos del empleado:', error);
            res.status(500).json({ success: false, message: 'Error interno del servidor', error: error.message });
        }
    },

    async subirDocumentoEmpleado(req, res) {
        const { id, tipo } = req.params;
        const descartar = () => req.file && documentosEmpleado.borrar(req.file.filename);
        try {
            if (!EmpleadoDocumento.esTipoValido(tipo)) {
                descartar();
                return res.status(400).json({ success: false, message: 'Tipo de documento no válido' });
            }
            if (!req.file) {
                return res.status(400).json({ success: false, message: 'Falta el archivo PDF' });
            }
            // El mime lo declara el navegador: se comprueba que el contenido sea de verdad un PDF.
            if (!await empiezaComoPdf(req.file.path)) {
                descartar();
                return res.status(400).json({ success: false, message: 'El archivo no es un PDF válido' });
            }
            if (!await UserCompany.getById(id)) {
                descartar();
                return res.status(404).json({ success: false, message: 'Empleado no encontrado' });
            }
            const anterior = await EmpleadoDocumento.guardar(id, tipo, {
                nombre: req.file.filename, nombreOriginal: req.file.originalname, mime: req.file.mimetype, tamano: req.file.size
            }, req.user?.id);
            if (anterior) documentosEmpleado.borrar(anterior);
            res.status(201).json({ success: true, message: 'Documento cargado', documentos: await EmpleadoDocumento.getByEmpleado(id) });
        } catch (error) {
            descartar();
            console.error('Error al cargar documento del empleado:', error);
            res.status(500).json({ success: false, message: 'Error interno del servidor', error: error.message });
        }
    },

    async descargarDocumentoEmpleado(req, res) {
        try {
            if (!EmpleadoDocumento.esTipoValido(req.params.tipo)) {
                return res.status(404).json({ success: false, message: 'Documento no encontrado' });
            }
            const documento = await EmpleadoDocumento.get(req.params.id, req.params.tipo);
            enviarSoporte(res, documento, documento && documentosEmpleado.ruta(documento.archivo));
        } catch (error) {
            console.error('Error al descargar documento del empleado:', error);
            res.status(500).json({ success: false, message: 'Error interno del servidor', error: error.message });
        }
    },

    async eliminarDocumentoEmpleado(req, res) {
        try {
            const archivo = EmpleadoDocumento.esTipoValido(req.params.tipo)
                ? await EmpleadoDocumento.eliminar(req.params.id, req.params.tipo)
                : null;
            if (!archivo) {
                return res.status(404).json({ success: false, message: 'Documento no encontrado' });
            }
            documentosEmpleado.borrar(archivo);
            res.json({ success: true, message: 'Documento eliminado', documentos: await EmpleadoDocumento.getByEmpleado(req.params.id) });
        } catch (error) {
            console.error('Error al eliminar documento del empleado:', error);
            res.status(500).json({ success: false, message: 'Error interno del servidor', error: error.message });
        }
    },

    // ==================== EXPEDIENTE DOCUMENTAL (migración 097, §49) ====================
    // Carpetas 1.SELECCION … 6.NOVEDADES del empleado en storage/expedientes/<año>/<NOMBRE>/.

    async getExpediente(req, res) {
        try {
            const empleado = await UserCompany.getById(req.params.id);
            if (!empleado) {
                return res.status(404).json({ success: false, message: 'Empleado no encontrado' });
            }
            // Empleados registrados antes de la 097 (o desde Hydra) reciben su carpeta en la primera consulta.
            const carpeta = empleado.expediente_carpeta
                || await EmpleadoArchivo.fijarCarpetaSiFalta(empleado.id, carpetaExpediente(empleado, empleado.fecha_ingreso));
            expedienteDisco.crearEstructura(carpeta).catch((e) => console.error('No se pudo crear la carpeta del expediente:', e.message));
            res.json({ success: true, expediente: await EmpleadoArchivo.getExpediente(empleado.id) });
        } catch (error) {
            console.error('Error al obtener el expediente:', error);
            res.status(500).json({ success: false, message: 'Error interno del servidor', error: error.message });
        }
    },

    async descargarArchivoExpediente(req, res) {
        try {
            const archivo = await EmpleadoArchivo.get(req.params.id, req.params.archivoId);
            const ruta = archivo && expedienteDisco.rutaSegura(archivo.ruta);
            if (!ruta || !fs.existsSync(ruta)) {
                return res.status(404).json({ success: false, message: 'Archivo no encontrado' });
            }
            const disposicion = req.query.descargar ? 'attachment' : 'inline';
            res.setHeader('Content-Type', archivo.mime);
            res.setHeader('Content-Disposition', `${disposicion}; filename*=UTF-8''${encodeURIComponent(archivo.nombre)}`);
            res.setHeader('X-Content-Type-Options', 'nosniff');
            res.sendFile(ruta);
        } catch (error) {
            console.error('Error al descargar archivo del expediente:', error);
            res.status(500).json({ success: false, message: 'Error interno del servidor', error: error.message });
        }
    },

    async subirArchivoExpediente(req, res) {
        const temporal = req.file?.path;
        const descartar = () => temporal && fs.promises.unlink(temporal).catch(() => {});
        try {
            const { id, categoria } = req.params;
            if (!EmpleadoArchivo.esCategoriaValida(categoria) || categoria === 'otros') {
                descartar();
                return res.status(400).json({ success: false, message: 'Carpeta del expediente no válida' });
            }
            if (!req.file) {
                return res.status(400).json({ success: false, message: 'Falta el archivo' });
            }
            if (req.file.mimetype === 'application/pdf' && !await empiezaComoPdf(temporal)) {
                descartar();
                return res.status(400).json({ success: false, message: 'El archivo no es un PDF válido' });
            }
            const empleado = await UserCompany.getById(id);
            if (!empleado) {
                descartar();
                return res.status(404).json({ success: false, message: 'Empleado no encontrado' });
            }
            // En NOVEDADES va en la subcarpeta del tipo (INC, LNR, VACACIONES…), con el mismo nombre que
            // usa Gestión Humana; en las demás carpetas, directo.
            const subcarpeta = categoria === 'novedades' && String(req.body.subcarpeta || '').trim()
                ? subtipoNovedad(req.body.subcarpeta).slice(0, 100)
                : null;
            if (categoria === 'novedades' && !subcarpeta) {
                descartar();
                return res.status(400).json({ success: false, message: 'Indica el tipo de novedad (por ejemplo INC, LNR, VACACIONES)' });
            }
            const carpeta = empleado.expediente_carpeta
                || await EmpleadoArchivo.fijarCarpetaSiFalta(empleado.id, carpetaExpediente(empleado, empleado.fecha_ingreso));
            await expedienteDisco.crearEstructura(carpeta);
            const relativaDir = [carpeta, CATEGORIA_POR_CLAVE[categoria].carpeta, subcarpeta].filter(Boolean).join('/');
            const dir = expedienteDisco.rutaSegura(relativaDir);
            await fs.promises.mkdir(dir, { recursive: true });
            const nombre = expedienteDisco.nombreLibre(dir, expedienteDisco.nombreArchivoSeguro(req.file.originalname));
            await fs.promises.rename(temporal, `${dir}/${nombre}`);
            try {
                await EmpleadoArchivo.registrar({
                    usersCompanyId: empleado.id, categoria, subcarpeta, nombre, ruta: `${relativaDir}/${nombre}`,
                    mime: req.file.mimetype, tamano: req.file.size, origen: 'sistema', subidoPor: req.user?.id
                });
            } catch (error) {
                await fs.promises.unlink(`${dir}/${nombre}`).catch(() => {});
                throw error;
            }
            res.status(201).json({ success: true, message: 'Archivo cargado', expediente: await EmpleadoArchivo.getExpediente(empleado.id) });
        } catch (error) {
            descartar();
            console.error('Error al cargar archivo al expediente:', error);
            res.status(500).json({ success: false, message: 'Error interno del servidor', error: error.message });
        }
    },

    async eliminarArchivoExpediente(req, res) {
        try {
            const archivo = await EmpleadoArchivo.eliminar(req.params.id, req.params.archivoId);
            if (!archivo) {
                return res.status(404).json({ success: false, message: 'Archivo no encontrado' });
            }
            const ruta = expedienteDisco.rutaSegura(archivo.ruta);
            if (ruta) fs.promises.unlink(ruta).catch((e) => { if (e.code !== 'ENOENT') console.error('No se pudo borrar', ruta, e.message); });
            res.json({ success: true, message: 'Archivo eliminado', expediente: await EmpleadoArchivo.getExpediente(req.params.id) });
        } catch (error) {
            console.error('Error al eliminar archivo del expediente:', error);
            res.status(500).json({ success: false, message: 'Error interno del servidor', error: error.message });
        }
    },

    // ==================== TRASPASOS ====================

    async getTraspasos(req, res) {
        try {
            const { contrato_id, desde, hasta } = req.query;
            const traspasos = await Traspaso.getAll({ contrato_id, desde, hasta });
            // Workforce no ve salarios ni bonos (§65).
            res.json({ traspasos: workforce.esWorkforce(req.user) ? traspasos.map(workforce.traspasoParaWorkforce) : traspasos });
        } catch (error) {
            console.error('Error al obtener traspasos:', error);
            res.status(500).json({ success: false, message: 'Error interno del servidor', error: error.message });
        }
    },

    async getTraspasoById(req, res) {
        try {
            const traspaso = await Traspaso.getById(req.params.traspasoId);
            if (!traspaso) {
                return res.status(404).json({ success: false, message: 'Traspaso no encontrado' });
            }
            res.json({ traspaso: workforce.esWorkforce(req.user) ? workforce.traspasoParaWorkforce(traspaso) : traspaso });
        } catch (error) {
            console.error('Error al obtener traspaso:', error);
            res.status(500).json({ success: false, message: 'Error interno del servidor', error: error.message });
        }
    },

    // Descarga en Excel de los traspasos con la búsqueda y el rango por fecha de inicio (§65). Workforce, sin salarios.
    async exportarTraspasos(req, res) {
        try {
            const { filtros, error } = reporteTraspasos.parsearFiltros(req.query);
            if (error) return res.status(400).json({ success: false, message: error });
            const filas = reporteTraspasos.filtrar(await Traspaso.getAll({}), filtros);
            const ahora = new Date();
            const opciones = { conSalarios: !workforce.esWorkforce(req.user) };
            const buffer = reporteTraspasos.generarLibro(
                reporteTraspasos.armarFilas(filas, opciones), filtros, reporteEmpleados.fechaHoraBogota(ahora), undefined, opciones
            );
            res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
            res.setHeader('Content-Disposition', `attachment; filename="${reporteTraspasos.nombreArchivo(filtros, fechaLaboral(ahora))}"`);
            res.setHeader('X-Total-Traspasos', String(filas.length));
            res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition, X-Total-Traspasos');
            res.send(buffer);
        } catch (error) {
            console.error('Error al exportar traspasos:', error);
            res.status(500).json({ success: false, message: 'Error interno del servidor', error: error.message });
        }
    },

    async createTraspaso(req, res) {
        try {
            const { error, datos } = await prepararPayloadTraspaso(req.body);
            if (error) return res.status(400).json({ success: false, message: error });
            const traspaso = await Traspaso.create(datos, { hoy: fechaLaboral(new Date()), userId: req.user?.id });
            const aplicado = traspaso.ficha?.aplicado ? ' y aplicado a la ficha del empleado' : '';
            res.status(201).json({ success: true, message: `Traspaso creado exitosamente${aplicado}`, traspaso });
        } catch (error) {
            if (error.status === 409) return res.status(409).json({ success: false, message: error.message });
            console.error('Error al crear traspaso:', error);
            res.status(500).json({ success: false, message: 'Error interno del servidor', error: error.message });
        }
    },

    async updateTraspaso(req, res) {
        try {
            const { error, datos } = await prepararPayloadTraspaso(req.body);
            if (error) return res.status(400).json({ success: false, message: error });
            const ok = await Traspaso.update(req.params.traspasoId, datos, { hoy: fechaLaboral(new Date()), userId: req.user?.id });
            if (!ok) {
                return res.status(404).json({ success: false, message: 'Traspaso no encontrado' });
            }
            res.json({ success: true, message: 'Traspaso actualizado exitosamente' });
        } catch (error) {
            if (error.status === 409) return res.status(409).json({ success: false, message: error.message });
            console.error('Error al actualizar traspaso:', error);
            res.status(500).json({ success: false, message: 'Error interno del servidor', error: error.message });
        }
    },

    async deleteTraspaso(req, res) {
        try {
            const archivos = await Traspaso.archivosDeTraspaso(req.params.traspasoId);
            const ok = await Traspaso.delete(req.params.traspasoId);
            if (!ok) {
                return res.status(404).json({ success: false, message: 'Traspaso no encontrado' });
            }
            archivos.forEach(soportesTraspaso.borrar);
            res.json({ success: true, message: 'Traspaso eliminado exitosamente' });
        } catch (error) {
            if (error.status === 409) return res.status(409).json({ success: false, message: error.message });
            console.error('Error al eliminar traspaso:', error);
            res.status(500).json({ success: false, message: 'Error interno del servidor', error: error.message });
        }
    },

    // ---- Alertas de traspasos (migración 070) ----

    async getAlertasTraspasos(req, res) {
        try {
            res.json({ alertas: await Traspaso.getAlertas(fechaLaboral(new Date())) });
        } catch (error) {
            console.error('Error al obtener alertas de traspasos:', error);
            res.status(500).json({ success: false, message: 'Error interno del servidor', error: error.message });
        }
    },

    async reenviarAlertaEvaluacion(req, res) {
        try {
            if (!await Traspaso.getById(req.params.traspasoId)) {
                return res.status(404).json({ success: false, message: 'Traspaso no encontrado' });
            }
            const ok = await Traspaso.reenviarAlertaEvaluacion(req.params.traspasoId, { hoy: fechaLaboral(new Date()), userId: req.user?.id });
            if (!ok) {
                return res.status(409).json({ success: false, message: 'No hay evaluación pendiente: el traspaso no es una ratificación o ya tiene el formato de evaluación' });
            }
            res.json({ success: true, message: 'Recordatorio enviado al director' });
        } catch (error) {
            console.error('Error al reenviar alerta de evaluación:', error);
            res.status(500).json({ success: false, message: 'Error interno del servidor', error: error.message });
        }
    },

    // ---- Documentos de un traspaso (PDF o imagen, migración 070) ----

    async getSoportesTraspaso(req, res) {
        try {
            if (!await Traspaso.getById(req.params.traspasoId)) {
                return res.status(404).json({ success: false, message: 'Traspaso no encontrado' });
            }
            res.json({ soportes: await Traspaso.getSoportes(req.params.traspasoId) });
        } catch (error) {
            console.error('Error al obtener documentos del traspaso:', error);
            res.status(500).json({ success: false, message: 'Error interno del servidor', error: error.message });
        }
    },

    async subirSoporteTraspaso(req, res) {
        const { traspasoId, tipoSoporteId } = req.params;
        try {
            if (!req.file) {
                return res.status(400).json({ success: false, message: 'Falta el archivo del documento' });
            }
            if (!await Traspaso.getById(traspasoId)) {
                soportesTraspaso.borrar(req.file.filename);
                return res.status(404).json({ success: false, message: 'Traspaso no encontrado' });
            }
            if (!await Traspaso.soporteAplica(traspasoId, tipoSoporteId)) {
                soportesTraspaso.borrar(req.file.filename);
                return res.status(400).json({ success: false, message: 'Ese documento no aplica al tipo de este traspaso' });
            }
            const anterior = await Traspaso.guardarSoporte(traspasoId, tipoSoporteId, {
                nombre: req.file.filename, nombreOriginal: req.file.originalname, mime: req.file.mimetype, tamano: req.file.size
            }, req.user?.id);
            if (anterior) soportesTraspaso.borrar(anterior);
            res.status(201).json({ success: true, message: 'Documento cargado', soportes: await Traspaso.getSoportes(traspasoId) });
        } catch (error) {
            if (req.file) soportesTraspaso.borrar(req.file.filename);
            console.error('Error al cargar documento del traspaso:', error);
            res.status(500).json({ success: false, message: 'Error interno del servidor', error: error.message });
        }
    },

    async descargarSoporteTraspaso(req, res) {
        try {
            const soporte = await Traspaso.getSoporte(req.params.traspasoId, req.params.tipoSoporteId);
            enviarSoporte(res, soporte, soporte && soportesTraspaso.ruta(soporte.archivo));
        } catch (error) {
            console.error('Error al descargar documento del traspaso:', error);
            res.status(500).json({ success: false, message: 'Error interno del servidor', error: error.message });
        }
    },

    async eliminarSoporteTraspaso(req, res) {
        try {
            const archivo = await Traspaso.eliminarSoporte(req.params.traspasoId, req.params.tipoSoporteId);
            if (!archivo) {
                return res.status(404).json({ success: false, message: 'Documento no encontrado' });
            }
            soportesTraspaso.borrar(archivo);
            res.json({ success: true, message: 'Documento eliminado', soportes: await Traspaso.getSoportes(req.params.traspasoId) });
        } catch (error) {
            console.error('Error al eliminar documento del traspaso:', error);
            res.status(500).json({ success: false, message: 'Error interno del servidor', error: error.message });
        }
    },

    // ==================== PASIVO VACACIONAL ====================

    async getVacaciones(req, res) {
        try {
            const { contrato_id } = req.query;
            const vacaciones = await Vacaciones.getAll({ contrato_id });
            res.json({ vacaciones });
        } catch (error) {
            console.error('Error al obtener vacaciones:', error);
            res.status(500).json({ success: false, message: 'Error interno del servidor', error: error.message });
        }
    },

    async getVacacionesById(req, res) {
        try {
            const vacaciones = await Vacaciones.getById(req.params.vacacionesId);
            if (!vacaciones) {
                return res.status(404).json({ success: false, message: 'Registro de vacaciones no encontrado' });
            }
            res.json({ vacaciones });
        } catch (error) {
            console.error('Error al obtener vacaciones:', error);
            res.status(500).json({ success: false, message: 'Error interno del servidor', error: error.message });
        }
    },

    async createVacaciones(req, res) {
        try {
            const errorValidacion = validarVacaciones(req.body);
            if (errorValidacion) {
                return res.status(400).json({ success: false, message: errorValidacion });
            }
            const vacaciones = await Vacaciones.create(req.body);
            res.status(201).json({ success: true, message: 'Registro de vacaciones creado exitosamente', vacaciones });
        } catch (error) {
            console.error('Error al crear vacaciones:', error);
            if (esReferenciaInvalida(error)) {
                return res.status(400).json({ success: false, message: error.status === 400 ? error.message : MENSAJE_REFERENCIA_INVALIDA });
            }
            res.status(500).json({ success: false, message: 'Error interno del servidor', error: error.message });
        }
    },

    async updateVacaciones(req, res) {
        try {
            const errorValidacion = validarVacaciones(req.body);
            if (errorValidacion) {
                return res.status(400).json({ success: false, message: errorValidacion });
            }
            const ok = await Vacaciones.update(req.params.vacacionesId, req.body);
            if (!ok) {
                return res.status(404).json({ success: false, message: 'Registro de vacaciones no encontrado' });
            }
            res.json({ success: true, message: 'Registro de vacaciones actualizado exitosamente' });
        } catch (error) {
            console.error('Error al actualizar vacaciones:', error);
            if (esReferenciaInvalida(error)) {
                return res.status(400).json({ success: false, message: error.status === 400 ? error.message : MENSAJE_REFERENCIA_INVALIDA });
            }
            res.status(500).json({ success: false, message: 'Error interno del servidor', error: error.message });
        }
    },

    async deleteVacaciones(req, res) {
        try {
            const ok = await Vacaciones.delete(req.params.vacacionesId);
            if (!ok) {
                return res.status(404).json({ success: false, message: 'Registro de vacaciones no encontrado' });
            }
            res.json({ success: true, message: 'Registro de vacaciones eliminado exitosamente' });
        } catch (error) {
            console.error('Error al eliminar vacaciones:', error);
            res.status(500).json({ success: false, message: 'Error interno del servidor', error: error.message });
        }
    },

    // ==================== HISTORIAL DE JEFE INMEDIATO ====================
    // Cambios de coordinador que hizo el jefe desde Equipo (asistencia.md §135, migración 121).

    async getCambiosCoordinador(req, res) {
        try {
            const historial = await cambioCoordinadorService.historial(Number(req.params.id));
            res.json({ historial });
        } catch (error) {
            console.error('Error al obtener el historial de jefe inmediato:', error);
            res.status(500).json({ success: false, message: 'Error interno del servidor', error: error.message });
        }
    },

    // ==================== RETIRO ====================

    async getRetiro(req, res) {
        try {
            const { id } = req.params;
            const existe = await UserCompany.getById(id);
            if (!existe) {
                return res.status(404).json({ success: false, message: 'Empleado no encontrado' });
            }
            const retiro = await Retiro.getByUserCompanyId(id);
            res.json({ retiro });
        } catch (error) {
            console.error('Error al obtener retiro:', error);
            res.status(500).json({ success: false, message: 'Error interno del servidor', error: error.message });
        }
    },

    async registrarRetiro(req, res) {
        try {
            const { id } = req.params;
            const { fecha_retiro, tipo_retiro_id } = req.body;
            if (!fecha_retiro || !tipo_retiro_id) {
                return res.status(400).json({ success: false, message: 'La fecha de retiro y el tipo de retiro son obligatorios' });
            }
            const existe = await UserCompany.getById(id);
            if (!existe) {
                return res.status(404).json({ success: false, message: 'Empleado no encontrado' });
            }
            await Retiro.registrar(id, req.body);
            global.emitirEmpleadosCambio?.();
            // Retiro de Claro: avisa a sus jefes para que registren el retiro en la Red Maestra (asistencia.md §59).
            // Best-effort: el retiro ya quedó guardado; si el aviso falla, igual lo ven como pendiente en Equipo → Retiros.
            retiroEquipoService.avisarRetiro(Number(id)).catch((e) => console.error('Error al avisar el retiro a los jefes:', e.message));
            res.status(201).json({ success: true, message: 'Retiro registrado exitosamente' });
        } catch (error) {
            console.error('Error al registrar retiro:', error);
            if (error.status === 400) {
                return res.status(400).json({ success: false, message: error.message });
            }
            if (error.message.includes('ya tiene un retiro') || error.message.includes('no tiene contrato')) {
                return res.status(409).json({ success: false, message: error.message });
            }
            res.status(500).json({ success: false, message: 'Error interno del servidor', error: error.message });
        }
    },

    async actualizarRetiro(req, res) {
        try {
            const { id } = req.params;
            const { fecha_retiro, tipo_retiro_id } = req.body;
            if (!fecha_retiro || !tipo_retiro_id) {
                return res.status(400).json({ success: false, message: 'La fecha de retiro y el tipo de retiro son obligatorios' });
            }
            await Retiro.actualizar(id, req.body);
            global.emitirEmpleadosCambio?.();
            res.json({ success: true, message: 'Retiro actualizado exitosamente' });
        } catch (error) {
            console.error('Error al actualizar retiro:', error);
            if (error.status === 400) {
                return res.status(400).json({ success: false, message: error.message });
            }
            if (error.message.includes('no tiene un retiro')) {
                return res.status(404).json({ success: false, message: error.message });
            }
            res.status(500).json({ success: false, message: 'Error interno del servidor', error: error.message });
        }
    },

    // Inhabilitar (migración 127, recursoshumanos §80): próximo a retirarse. Avisa al coordinador, al jefe de área y al
    // director en la campana del portal; desde ahí RRHH solo puede registrar su retiro.
    async inhabilitar(req, res) {
        try {
            const { id } = req.params;
            const existe = await UserCompany.getById(id);
            if (!existe) {
                return res.status(404).json({ success: false, message: 'Empleado no encontrado' });
            }
            await Inhabilitacion.inhabilitar(Number(id), req.user?.id);
            global.emitirEmpleadosCambio?.();
            // Best-effort: el estado ya quedó guardado; si el aviso falla, igual ven el distintivo en sus pantallas.
            const { avisados } = await inhabilitadoService.avisarInhabilitado(Number(id))
                .catch((e) => { console.error('Error al avisar el inhabilitado a los jefes:', e.message); return { avisados: 0 }; });
            res.json({ success: true, message: `Empleado inhabilitado${avisados ? `: se avisó a ${avisados} ${avisados === 1 ? 'jefe' : 'jefes'}` : ''}`, avisados });
        } catch (error) {
            if (error.status === 409) return res.status(409).json({ success: false, message: error.message });
            console.error('Error al inhabilitar empleado:', error);
            res.status(500).json({ success: false, message: 'Error interno del servidor', error: error.message });
        }
    },

    // Quitar el inhabilitado (recursoshumanos §82): solo financiera, por si se inhabilitó por error. Vuelve al estado
    // que tenía y avisa a los mismos jefes que se canceló el paz y salvo.
    async quitarInhabilitado(req, res) {
        try {
            const { id } = req.params;
            const existe = await UserCompany.getById(id);
            if (!existe) {
                return res.status(404).json({ success: false, message: 'Empleado no encontrado' });
            }
            const estado = await Inhabilitacion.quitar(Number(id), req.user?.id);
            global.emitirEmpleadosCambio?.();
            const { avisados } = await inhabilitadoService.avisarCancelado(Number(id))
                .catch((e) => { console.error('Error al avisar que se quitó el inhabilitado:', e.message); return { avisados: 0 }; });
            res.json({ success: true, message: `Se quitó el inhabilitado: vuelve a ${estado.replace('_', ' ')}${avisados ? ` y se avisó a ${avisados} ${avisados === 1 ? 'jefe' : 'jefes'}` : ''}`, estado, avisados });
        } catch (error) {
            if (error.status === 409) return res.status(409).json({ success: false, message: error.message });
            console.error('Error al quitar el inhabilitado:', error);
            res.status(500).json({ success: false, message: 'Error interno del servidor', error: error.message });
        }
    },

    async reactivarEmpleado(req, res) {
        try {
            const { id } = req.params;
            await Retiro.reactivar(id);
            global.emitirEmpleadosCambio?.();
            res.json({ success: true, message: 'Empleado reactivado exitosamente' });
        } catch (error) {
            console.error('Error al reactivar empleado:', error);
            if (error.message.includes('no tiene un retiro') || error.message.includes('no tiene contrato')) {
                return res.status(404).json({ success: false, message: error.message });
            }
            res.status(500).json({ success: false, message: 'Error interno del servidor', error: error.message });
        }
    }
};

module.exports = userCompanyController;
