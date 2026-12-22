const empleadoRepo = require('../../repositories/asistencia/empleadoRepository');
const horarioAsignadoRepo = require('../../repositories/asistencia/horarioAsignadoRepository');
const resumenMensualRepo = require('../../repositories/asistencia/resumenMensualRepository');
const equipoService = require('./equipoService');
const { totalesEquipo, resumenConSemanas, aprobadasPorFecha } = require('../../domain/asistencia/resumenMensual');
const { porEmpleado, novedadesPorFecha, ajustarAgregado } = require('../../domain/asistencia/novedadesAsistencia');
const { rangoDelMes, fechaLaboral, semanaCompleta, combinarFechaHora, sumarDias } = require('../../utils/fechaBogota');
const { NoEncontradoError, ValidacionError } = require('../../errors/AppError');
const reportesExcel = require('../../domain/asistencia/reportesExcel');
const entradasBiometrico = require('../../domain/asistencia/entradasBiometrico');
const conexionesAgentes = require('../../domain/asistencia/conexionesAgentes');
const asislockRegistroRepo = require('../../repositories/asistencia/asislockRegistroRepository');
const molineteMarcacionRepo = require('../../repositories/asistencia/molineteMarcacionRepository');
const { asislock: reglasAsislock } = require('../../domain/asistencia');
const XLSX = require('xlsx');
const reporteDiarioService = require('./reporteDiarioService');

// Asistencia vista por financiera (asistencia.md §32): la trazabilidad de cualquier empleado
// activo, buscándolo por campaña. Solo lectura; el permiso lo da el rol (isFinanciera).

async function campanias() {
    return empleadoRepo.findCampaniasConEmpleados();
}

async function empleados({ campaniaId }) {
    return empleadoRepo.findActivosPorCampania(campaniaId ?? null);
}

// Asistencia en vivo de toda la empresa, o de una campaña (§47): el mismo tablero que "Equipo hoy"
// del jefe, con campaña, centro de costo, jefe de área y turno de hoy de cada persona.
async function enVivo({ campaniaId }) {
    const empleadosActivos = await empleadoRepo.findActivosPorCampania(campaniaId ?? null);
    return equipoService.estadoEnVivo(empleadosActivos);
}

async function empleadoActivo(empleadoId) {
    const empleado = await empleadoRepo.findActivo(empleadoId);
    if (!empleado) throw new NoEncontradoError('El empleado no existe o no tiene un contrato activo');
    return empleado;
}

async function jornadasDe({ empleadoId, desde, hasta }) {
    await empleadoActivo(empleadoId);
    return equipoService.jornadasDeEmpleado(empleadoId, desde, hasta);
}

/** La misma trazabilidad que ve el jefe, más el empleado y su horario del día. */
async function trazabilidadDe({ empleadoId, fecha }) {
    const empleado = await empleadoActivo(empleadoId);
    const [horario] = await horarioAsignadoRepo.findRango(empleadoId, fecha, fecha);
    let trazabilidad = null;
    try {
        trazabilidad = await equipoService.trazabilidadDeEmpleado(empleadoId, fecha);
    } catch (error) {
        // Sin jornada ese día: se muestra el empleado y su horario igual.
        if (!(error instanceof NoEncontradoError)) throw error;
    }
    return { empleado, horario: horario ?? null, ...(trazabilidad ?? { fecha, jornada: null, asislock: null, molinete: null, eventos: [] }) };
}

// Resumen mensual para financiera (asistencia.md §35): comparativo por campaña de toda la
// organización y, si se elige una campaña, su detalle (empleados + grilla día a día, como el jefe).
async function resumenMensual({ periodo, campaniaId = null }) {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(periodo || '')) {
        throw new ValidacionError('El periodo debe tener el formato AAAA-MM');
    }
    const { desde, hasta } = rangoDelMes(periodo);
    const periodoAnterior = mesAnterior(periodo);
    const rangoPrev = rangoDelMes(periodoAnterior);

    // Todas las campañas con empleados activos (aunque no tengan jornadas ese mes) + sus agregados.
    const [campaniasActivas, aggMes, aggPrev] = await Promise.all([
        empleadoRepo.findCampaniasConEmpleados(),
        resumenMensualRepo.agregadosPorEmpleado({ campaniaId: null, desde, hasta }),
        resumenMensualRepo.agregadosPorEmpleado({ campaniaId: null, desde: rangoPrev.desde, hasta: rangoPrev.hasta })
    ]);
    // Novedades de RRHH (§71.1): un día cubierto en que no trabajó no es ausencia sino "día con novedad".
    const hoy = fechaLaboral(new Date());
    const [mes, prev] = await Promise.all([
        conNovedades(aggMes, desde, hasta, hoy),
        conNovedades(aggPrev, rangoPrev.desde, rangoPrev.hasta, hoy)
    ]);
    const todos = mes.agregados;
    const todosPrev = prev.agregados;

    const agruparPorCampania = (filas) => {
        const mapa = new Map();
        for (const e of filas) {
            const clave = e.idcampania ?? 'sin_campania';
            if (!mapa.has(clave)) mapa.set(clave, []);
            mapa.get(clave).push(e);
        }
        return mapa;
    };
    const aggMapa = agruparPorCampania(todos);
    const prevMapa = agruparPorCampania(todosPrev);

    // Base: todas las campañas con dotación activa; se les pega el agregado del mes (0 si no hubo).
    const por_campania = campaniasActivas.map((cam) => {
        const clave = cam.idcampania ?? 'sin_campania';
        const totales = totalesEquipo(aggMapa.get(clave) || []);
        totales.empleados = cam.empleados; // dotación activa real, no solo quienes marcaron
        let anterior = null;
        if (prevMapa.has(clave)) { anterior = totalesEquipo(prevMapa.get(clave)); anterior.empleados = cam.empleados; }
        return { idcampania: cam.idcampania, campania: cam.nombre, totales, anterior };
    }).sort((a, b) => String(a.campania).localeCompare(String(b.campania)));

    const totales = totalesEquipo(todos);
    totales.empleados = campaniasActivas.reduce((acc, c) => acc + c.empleados, 0);

    // Detalle de una campaña: TODOS sus empleados activos (los que no marcaron van con ceros) + grilla.
    let campania = null;
    if (campaniaId != null) {
        const roster = await empleadoRepo.findActivosPorCampania(campaniaId);
        // La grilla lee de lunes a domingo de las semanas que cruzan el mes (§105), para la estadística semanal.
        const { lunes, domingo } = semanaCompleta(desde, hasta);
        const hastaHoySemanas = domingo < hoy ? domingo : hoy;
        const [dias, horarios, novedadesSemanas, ingresos] = await Promise.all([
            resumenMensualRepo.jornadasDiaPorCampania({ campaniaId, desde: lunes, hasta: domingo }),
            horarioAsignadoRepo.findRangoPorEmpleados(roster.map((r) => r.users_company_id), lunes, domingo),
            // Hasta el domingo: las de los días que vienen solo se ven en la grilla (§166).
            resumenMensualRepo.novedadesDeActivos({ desde: lunes, hasta: domingo }),
            // Fecha de ingreso (§167): lo anterior sale como "No vinculado", no como sin horario.
            empleadoRepo.fechasIngreso(roster.map((r) => r.users_company_id))
        ]);
        const novedadesSemanasDe = porEmpleado(novedadesSemanas);
        const aggPorEmp = new Map((aggMapa.get(Number(campaniaId)) || aggMapa.get(String(campaniaId)) || []).map((e) => [e.users_company_id, e]));
        const diasPorEmp = new Map();
        for (const d of dias) {
            if (!diasPorEmp.has(d.users_company_id)) diasPorEmp.set(d.users_company_id, []);
            diasPorEmp.get(d.users_company_id).push({
                fecha: d.fecha, estado: d.estado, minutos_tarde: d.minutos_tarde, segundos_tarde: d.segundos_tarde, minutos_trabajados: d.minutos_trabajados, minutos_extra: d.minutos_extra,
                // Entrada del día y primera marcación del molinete (§137): al agente que llegó a la sede y se conectó
                // tarde a AsisLock se le ve a qué hora pasó el molinete.
                hora_entrada_real: d.hora_entrada_real, primer_molinete: d.primer_molinete
            });
        }
        // Turnos del mes por empleado (§46): el día a día para el calendario y el último turno
        // (sin contar descansos) como su horario del mes.
        const turnosPorEmp = new Map();
        for (const h of horarios) {
            if (!turnosPorEmp.has(h.users_company_id)) turnosPorEmp.set(h.users_company_id, []);
            turnosPorEmp.get(h.users_company_id).push({
                fecha: h.fecha, plantilla: h.plantilla, hora_entrada: h.hora_entrada, hora_salida: h.hora_salida, es_descanso: !!h.es_descanso,
                es_libre: !!h.es_libre
            });
        }
        const fechaDe = (t) => (t.fecha instanceof Date ? t.fecha.toISOString().slice(0, 10) : String(t.fecha).slice(0, 10));
        const turnosDelMes = (id) => (turnosPorEmp.get(id) || []).filter((t) => fechaDe(t) >= desde && fechaDe(t) <= hasta);
        const empleadosCampania = roster.map((r) => {
            const agg = aggPorEmp.get(r.users_company_id) || resumenCero();
            // Grilla con los días con novedad marcados (también los que no tienen jornada), como la del jefe; de las
            // semanas completas que cruzan el mes (§105), hasta hoy.
            const novedadesDias = lunes <= hastaHoySemanas ? novedadesPorFecha(novedadesSemanasDe.get(r.users_company_id), lunes, hastaHoySemanas) : new Map();
            const proximas = hastaHoySemanas < domingo
                ? novedadesPorFecha(novedadesSemanasDe.get(r.users_company_id), lunes <= hastaHoySemanas ? sumarDias(hastaHoySemanas, 1) : lunes, domingo)
                : new Map();
            // Días de descanso de su malla (§73): marcados en la grilla y contados en `dias_descanso`.
            const turnosDelEmp = turnosPorEmp.get(r.users_company_id) || [];
            const descansos = new Set(turnosDelEmp.filter((t) => t.es_descanso).map(fechaDe));
            // Días libres aprobados (§86): descansos que la grilla muestra como "Libre".
            const libres = new Set(turnosDelEmp.filter((t) => t.es_libre).map(fechaDe));
            const resumenDiasDe = () => {
                // Cambios de turno y libres aprobados, también los que vienen (§103.2).
                const aprobadas = aprobadasPorFecha(horarios.filter((h) => h.users_company_id === r.users_company_id));
                const { dias, dias_descanso, dias_fuera_mes } = resumenConSemanas({
                    jornadas: diasPorEmp.get(r.users_company_id) || [], novedades: novedadesDias, descansos, libres, aprobadas, proximas,
                    ingreso: ingresos.get(r.users_company_id) || null
                }, desde, hasta);
                return { dias, dias_descanso, dias_fuera_mes };
            };
            return {
                ...agg,
                users_company_id: r.users_company_id,
                nombre: r.nombre,
                documento: r.cedula,
                cargo: r.cargo,
                centro_costo: r.centro_costo,
                turno: ultimoTurno(turnosDelMes(r.users_company_id)),
                turnos: turnosDelMes(r.users_company_id),
                ...resumenDiasDe(r.users_company_id)
            };
        });
        const totalesCampania = totalesEquipo(empleadosCampania);
        totalesCampania.empleados = empleadosCampania.length;
        campania = {
            idcampania: Number(campaniaId),
            nombre: roster[0]?.campania || por_campania.find((c) => String(c.idcampania) === String(campaniaId))?.campania || null,
            empleados: empleadosCampania,
            totales: totalesCampania,
            semanas_desde: lunes,
            semanas_hasta: domingo
        };
    }

    return { periodo, periodo_anterior: periodoAnterior, desde, hasta, por_campania, totales, campania };
}

// Corrige los agregados del periodo con las novedades de RRHH (§71.1): resta las ausencias cubiertas y suma
// `dias_novedad` (solo hasta hoy). Quien no marcó ninguna jornada pero tuvo novedad entra con ceros, para que
// cuente en su campaña. Devuelve también las novedades por empleado, para la grilla del detalle.
async function conNovedades(agregados, desde, hasta, hoy) {
    const hastaHoy = hasta < hoy ? hasta : hoy;
    const filas = desde <= hastaHoy ? await resumenMensualRepo.novedadesDeActivos({ desde, hasta: hastaHoy }) : [];
    const novedadesDe = porEmpleado(filas);
    if (novedadesDe.size === 0) {
        return { agregados: agregados.map((a) => ({ ...a, dias_novedad: 0 })), novedadesDe };
    }
    const estados = await resumenMensualRepo.estadosDia({ usersCompanyIds: [...novedadesDe.keys()], desde, hasta: hastaHoy });
    const estadosDe = new Map();
    for (const e of estados) {
        if (!estadosDe.has(e.users_company_id)) estadosDe.set(e.users_company_id, new Map());
        estadosDe.get(e.users_company_id).set(e.fecha, e.estado);
    }
    const ajustar = (agg) => {
        const lista = novedadesDe.get(agg.users_company_id);
        if (!lista) return { ...agg, dias_novedad: 0 };
        return ajustarAgregado(agg, estadosDe.get(agg.users_company_id) || new Map(), novedadesPorFecha(lista, desde, hastaHoy));
    };
    const resultado = agregados.map(ajustar);
    const conAgregado = new Set(agregados.map((a) => a.users_company_id));
    for (const [id, lista] of novedadesDe) {
        if (conAgregado.has(id)) continue;
        const f = lista[0];
        const fila = ajustar({
            ...resumenCero(), users_company_id: id, documento: f.documento, nombre: f.nombre,
            idcampania: f.idcampania, campania: f.campania, cargo: f.cargo
        });
        if (fila.dias_novedad > 0) resultado.push(fila);
    }
    return { agregados: resultado, novedadesDe };
}

// Último turno trabajable de la lista (vienen ordenados por fecha), o null si solo hay descansos.
function ultimoTurno(turnos) {
    const trabajables = turnos.filter((t) => !t.es_descanso);
    const ultimo = trabajables[trabajables.length - 1];
    return ultimo ? { plantilla: ultimo.plantilla, hora_entrada: ultimo.hora_entrada, hora_salida: ultimo.hora_salida } : null;
}

// Totales en cero para un empleado activo que no marcó ninguna jornada en el mes.
function resumenCero() {
    return {
        dias_trabajados: 0, dias_puntuales: 0, dias_tarde: 0, ausencias: 0, dias_novedad: 0,
        minutos_trabajados: 0, minutos_tarde: 0, segundos_tarde: 0, minutos_extra: 0, minutos_bano: 0,
        minutos_break: 0, minutos_almuerzo: 0, minutos_capacitacion: 0, minutos_salida_anticipada: 0,
        porcentaje_puntualidad: null
    };
}

// Mes anterior de un periodo 'AAAA-MM'.
function mesAnterior(periodo) {
    const [a, m] = periodo.split('-').map(Number);
    return m === 1 ? `${a - 1}-12` : `${a}-${String(m - 1).padStart(2, '0')}`;
}

/**
 * Excel del histórico de asistencia del mes (financiera y Workforce, recursoshumanos §66): hoja "Campañas" (el
 * comparativo de la pantalla), "Empleados" (todos los activos, con ceros si no marcaron; ausencias ya corregidas
 * con las novedades de RRHH) y "Días" (cada jornada del mes con turno, entrada, salida, retraso y pausas).
 * Solo tiempos: no lleva salario ni pesos.
 */
async function excelMensual({ periodo, campaniaId = null }) {
    const resumen = await resumenMensual({ periodo, campaniaId: null });
    const { desde, hasta } = resumen;
    const hoy = fechaLaboral(new Date());
    const [roster, aggMes] = await Promise.all([
        empleadoRepo.findActivosPorCampania(campaniaId),
        resumenMensualRepo.agregadosPorEmpleado({ campaniaId, desde, hasta })
    ]);
    const { agregados } = await conNovedades(aggMes, desde, hasta, hoy);
    const aggPorEmp = new Map(agregados.map((a) => [a.users_company_id, a]));
    const empleadosMes = roster.map((r) => ({
        ...(aggPorEmp.get(r.users_company_id) || resumenCero()),
        documento: r.cedula, nombre: r.nombre, campania: r.campania, centro_costo: r.centro_costo, cargo: r.cargo
    })).sort((a, b) => String(a.campania || '').localeCompare(String(b.campania || '')) || String(a.nombre).localeCompare(String(b.nombre)));
    const porCampania = campaniaId != null
        ? resumen.por_campania.filter((c) => String(c.idcampania) === String(campaniaId))
        : resumen.por_campania;

    const libro = XLSX.utils.book_new();
    const hoja = (filas, header, nombre, anchos = {}) => {
        const ws = XLSX.utils.json_to_sheet(filas, { header });
        ws['!cols'] = header.map((h) => ({ wch: anchos[h] || Math.max(10, Math.min(h.length + 2, 24)) }));
        if (filas.length) ws['!autofilter'] = { ref: ws['!ref'] };
        XLSX.utils.book_append_sheet(libro, ws, nombre);
    };
    // Primero el día a día por empleado con la forma de la plantilla de Workforce (§141); después los resúmenes.
    const conteo = await reporteDiarioService.agregarHojas(libro, roster.map((r) => r.users_company_id), desde, hasta);
    hoja(reportesExcel.filasAsistenciaCampanias(porCampania), reportesExcel.ENCABEZADOS_ASISTENCIA_CAMPANIAS, 'Campañas', { 'Campaña': 30 });
    hoja(reportesExcel.filasAsistenciaEmpleados(empleadosMes), reportesExcel.ENCABEZADOS_ASISTENCIA_EMPLEADOS, 'Empleados', { Nombre: 36, 'Campaña': 22, 'Centro de costo': 24, Cargo: 26 });
    const nombreCampania = campaniaId != null ? (porCampania[0]?.campania || roster[0]?.campania || String(campaniaId)) : null;
    const filtros = XLSX.utils.aoa_to_sheet([
        ['Periodo', periodo], ['Desde', desde], ['Hasta', hasta], ['Campaña', nombreCampania || 'Todas'],
        ['Empleados', empleadosMes.length],
        ['Agentes', `${conteo.agentes.personas} personas · ${conteo.agentes.filas} días`],
        ['Biométrico', `${conteo.biometrico.personas} personas · ${conteo.biometrico.filas} días`],
        ['Nota', 'Ausencias corregidas con las novedades de RRHH (días con novedad). Solo tiempos, sin salario ni pesos.'],
        ...reporteDiarioService.NOTAS
    ]);
    filtros['!cols'] = [{ wch: 16 }, { wch: 130 }];
    XLSX.utils.book_append_sheet(libro, filtros, 'Filtros');
    const sufijo = nombreCampania ? `_${String(nombreCampania).normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-zA-Z0-9]+/g, '_').toLowerCase()}` : '';
    return {
        nombre: `asistencia${sufijo}_${periodo}.xlsx`,
        buffer: XLSX.write(libro, { type: 'buffer', bookType: 'xlsx', compression: true })
    };
}

/**
 * Excel de Workforce (§136): hora de entrada y de salida, día a día, del personal que se mide solo por biométrico,
 * de una campaña o de todas, en un rango de hasta dos meses.
 */
async function excelEntradasBiometrico({ campaniaId = null, desde, hasta }) {
    const error = entradasBiometrico.errorRango(desde, hasta);
    if (error) throw new ValidacionError(error);
    const jornadas = (await resumenMensualRepo.entradasSalidasDelRango({ campaniaId, desde, hasta }))
        .filter(entradasBiometrico.esSoloBiometrico);
    if (jornadas.length === 0) {
        throw new NoEncontradoError('No hay jornadas de personal biométrico en ese rango' + (campaniaId != null ? ' para esa campaña' : ''));
    }

    const libro = XLSX.utils.book_new();
    const header = entradasBiometrico.ENCABEZADOS;
    const ws = XLSX.utils.json_to_sheet(entradasBiometrico.filas(jornadas), { header });
    const anchos = { Nombre: 36, 'Campaña': 22, 'Centro de costo': 24, Cargo: 26, Turno: 14, 'Horas entre entrada y salida': 14, 'Origen entrada': 18, 'Origen salida': 18, 'Última marcación del biométrico': 16, 'Marcaciones en el biométrico': 14 };
    ws['!cols'] = header.map((h) => ({ wch: anchos[h] || Math.max(10, h.length + 2) }));
    ws['!autofilter'] = { ref: ws['!ref'] };
    XLSX.utils.book_append_sheet(libro, ws, 'Entradas y salidas');

    const nombreCampania = campaniaId != null ? (jornadas[0]?.campania || String(campaniaId)) : null;
    const personas = new Set(jornadas.map((j) => j.documento)).size;
    const filtros = XLSX.utils.aoa_to_sheet([
        ['Desde', desde], ['Hasta', hasta], ['Campaña', nombreCampania || 'Todas'],
        ['Personas', personas], ['Jornadas', jornadas.length],
        ['Quiénes', 'Personal que se mide solo por biométrico (molinete): staff y campañas sin AsisLock como Pymes (CBAP).'],
        ['Nota', 'Horas en hora de Colombia. Origen "Cierre automático": el cierre nocturno puso la salida sin marcación. La jornada de hoy, sin cerrar, no tiene salida: mira la última marcación.']
    ]);
    filtros['!cols'] = [{ wch: 14 }, { wch: 100 }];
    XLSX.utils.book_append_sheet(libro, filtros, 'Filtros');
    const sufijo = nombreCampania ? `_${String(nombreCampania).normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-zA-Z0-9]+/g, '_').toLowerCase()}` : '';
    return {
        nombre: `entradas_salidas_biometrico${sufijo}_${desde}_a_${hasta}.xlsx`,
        buffer: XLSX.write(libro, { type: 'buffer', bookType: 'xlsx', compression: true })
    };
}

/**
 * Excel de Workforce (§138): conexiones de los agentes por persona y día —primer login y último registro de AsisLock,
 * primera y última marcación del molinete—, de una campaña o de todas, en un rango de hasta dos meses.
 */
async function excelConexionesAgentes({ campaniaId = null, desde, hasta }) {
    const error = entradasBiometrico.errorRango(desde, hasta);
    if (error) throw new ValidacionError(error);
    const agentes = (await empleadoRepo.findActivosPorCampania(campaniaId)).filter(conexionesAgentes.esAgente);
    if (agentes.length === 0) throw new NoEncontradoError('No hay agentes activos' + (campaniaId != null ? ' en esa campaña' : ''));
    const ids = agentes.map((a) => a.users_company_id);
    const inicio = combinarFechaHora(desde, '00:00:00');
    const fin = combinarFechaHora(sumarDias(hasta, 1), '00:00:00');
    const [jornadas, asislock, molinete] = await Promise.all([
        resumenMensualRepo.entradasSalidasDelRango({ campaniaId, desde, hasta }),
        asislockRegistroRepo.resumenPorDia(ids, inicio, fin),
        molineteMarcacionRepo.resumenPorDia(ids, inicio, fin)
    ]);
    const filas = conexionesAgentes.filas({
        agentes,
        jornadas,
        asislock: asislock.map((a) => ({ ...a, modalidad: reglasAsislock.modalidadIngreso(a.conectado_biometrico) })),
        molinete
    });
    if (filas.length === 0) throw new NoEncontradoError('Los agentes no tienen jornadas ni conexiones en ese rango');

    const libro = XLSX.utils.book_new();
    const header = conexionesAgentes.ENCABEZADOS;
    const ws = XLSX.utils.json_to_sheet(filas, { header });
    const anchos = { Nombre: 36, 'Campaña': 22, 'Centro de costo': 24, Cargo: 26, Turno: 14 };
    ws['!cols'] = header.map((h) => ({ wch: anchos[h] || Math.max(10, Math.min(h.length + 2, 22)) }));
    ws['!autofilter'] = { ref: ws['!ref'] };
    XLSX.utils.book_append_sheet(libro, ws, 'Conexiones');

    const nombreCampania = campaniaId != null ? (agentes[0]?.campania || String(campaniaId)) : null;
    const resumen = XLSX.utils.aoa_to_sheet([
        ['Desde', desde], ['Hasta', hasta], ['Campaña', nombreCampania || 'Todas'],
        ['Agentes', new Set(filas.map((f) => f.Documento)).size], ['Filas (persona y día)', filas.length],
        ['Quiénes', 'Agentes activos: quienes marcan por AsisLock (agentes y asesores de las campañas; coordinadores y backoffice van por biométrico).'],
        ['Nota', 'Horas de Colombia. La asistencia del agente sale del primer login de AsisLock; el molinete es informativo. '
            + '"Molinete → AsisLock" = minutos entre la primera marcación del molinete y el primer login (positivo: se conectó después de llegar).']
    ]);
    resumen['!cols'] = [{ wch: 22 }, { wch: 110 }];
    XLSX.utils.book_append_sheet(libro, resumen, 'Filtros');
    const sufijo = nombreCampania ? `_${String(nombreCampania).normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-zA-Z0-9]+/g, '_').toLowerCase()}` : '';
    return {
        nombre: `conexiones_agentes${sufijo}_${desde}_a_${hasta}.xlsx`,
        buffer: XLSX.write(libro, { type: 'buffer', bookType: 'xlsx', compression: true })
    };
}

module.exports = { excelConexionesAgentes, campanias, empleados, enVivo, jornadasDe, trazabilidadDe, resumenMensual, excelMensual, excelEntradasBiometrico };
