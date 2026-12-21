const test = require('node:test');
const assert = require('node:assert/strict');
const XLSX = require('xlsx');
const workforce = require('../../utils/workforce');
const reporteTraspasos = require('../../utils/reporteTraspasos');
const reporteNovedades = require('../../utils/reporteNovedades');
const { filasHorasExtra, encabezadosHorasExtra, filasCambiosTurno } = require('../../domain/asistencia/reportesExcel');

// Fila como la devuelve UserCompany.getParaExportar(), con datos personales y de nómina.
const fichaCompleta = {
    id: 7, numero_identificacion: '9000000001', primer_nombre: 'Marta', segundo_nombre: null,
    primer_apellido: 'Gomez', segundo_apellido: 'Ruiz', estado_contrato: 'activo',
    cliente: 'CLARO', campania: 'Claro Hogar', area: 'OPERACIONES', cargo: 'AGENTE', centro_costo: 'CLARO',
    centro_costo_codigo: '101', ciudad_trabajo: 'BOGOTA', modalidad: 'PRESENCIAL', tipo_contrato: 'INDEFINIDO',
    fecha_ingreso: new Date('2026-01-15T00:00:00Z'), fecha_retiro: null, jefe_area: 'Nelson Acero',
    // Lo que Workforce no debe ver:
    salario: 1750905, bono_no_prestacional: 100000, telefono: '3001234567', email: 'marta@correo.com',
    direccion: 'Calle 1', genero: 'F', grupo_sanguineo: 'O+', eps: 'SANITAS', numero_cuenta: '123',
    banco: 'BANCOLOMBIA', contacto_nombre: 'Pedro', fecha_nacimiento: '1990-01-01', numero_hijos: 2
};

test('esWorkforce solo para el rol workforce', () => {
    assert.equal(workforce.esWorkforce({ role: 'workforce' }), true);
    assert.equal(workforce.esWorkforce({ role: 'financiera' }), false);
    assert.equal(workforce.esWorkforce(null), false);
});

test('personal laboral: trae los datos del cargo y ninguno personal ni de nómina', () => {
    const e = workforce.empleadoLaboral(fichaCompleta);
    assert.equal(e.cedula, '9000000001');
    assert.equal(e.nombre, 'Marta Gomez Ruiz');
    assert.equal(e.estado, 'Activo');
    assert.equal(e.cargo, 'AGENTE');
    assert.equal(e.fecha_ingreso, '2026-01-15');
    const texto = JSON.stringify(e);
    for (const prohibido of ['1750905', '100000', '3001234567', 'marta@correo.com', 'Calle 1', 'O+', 'SANITAS', 'BANCOLOMBIA', 'Pedro', '1990-01-01']) {
        assert.ok(!texto.includes(prohibido), `no debe incluir ${prohibido}`);
    }
    for (const clave of ['salario', 'telefono', 'email', 'direccion', 'genero', 'eps', 'numero_cuenta', 'fecha_nacimiento']) {
        assert.ok(!(clave in e), `no debe tener ${clave}`);
    }
});

test('Excel de personal laboral: sin columnas de salario ni datos personales', () => {
    const buffer = workforce.libroPersonalLaboral([workforce.empleadoLaboral(fichaCompleta)], { estado: 'Todos', rango: 'Sin rango' }, '01/12/2026 10:00');
    const libro = XLSX.read(buffer, { type: 'buffer' });
    const [encabezados, fila] = XLSX.utils.sheet_to_json(libro.Sheets.Personal, { header: 1 });
    assert.deepEqual(encabezados, workforce.ENCABEZADOS_LABORALES);
    for (const h of encabezados) assert.ok(!/salario|bono|telefono|direcci|banco|eps|genero|rh|nacimiento/i.test(h), h);
    assert.equal(fila[0], '9000000001');
});

test('novedad para Workforce sin diagnóstico; el Excel la omite', () => {
    const n = { idnovedad_rrhh: 1, tipo_novedad_nombre: 'Incapacidad', resumen_diagnostico: 'Gripe', total_dias: 3 };
    assert.deepEqual(workforce.novedadParaWorkforce(n), { idnovedad_rrhh: 1, tipo_novedad_nombre: 'Incapacidad', total_dias: 3 });
    const [fila] = reporteNovedades.armarFilas([n], { omitir: ['Diagnóstico'] });
    assert.ok(!('Diagnóstico' in fila));
    assert.ok('Diagnóstico' in reporteNovedades.armarFilas([n])[0]);
});

test('traspaso para Workforce sin salarios ni bonos; el Excel tampoco los trae', () => {
    const t = { idtraspaso: 1, empleado_nombre: 'Marta', tipo_nombre: 'Cambio de salario', salario_anterior: 1, salario_nuevo: 2, bono_cafeteria_nuevo: 3, fecha_inicio: '2026-11-02' };
    const limpio = workforce.traspasoParaWorkforce(t);
    assert.ok(!('salario_anterior' in limpio) && !('salario_nuevo' in limpio) && !('bono_cafeteria_nuevo' in limpio));
    const [fila] = reporteTraspasos.armarFilas([t], { conSalarios: false });
    assert.ok(!Object.keys(fila).some((h) => /salario|bono/i.test(h)));
    const [conSalarios] = reporteTraspasos.armarFilas([t]);
    assert.equal(conSalarios['Salario Nuevo'], 2);
});

test('traspasos: filtros de búsqueda y rango por fecha de inicio', () => {
    const filas = [
        { empleado_nombre: 'Marta Gómez', tipo_nombre: 'Encargo', fecha_inicio: '2026-11-02' },
        { empleado_nombre: 'Pedro Ruiz', tipo_nombre: 'Encargo', fecha_inicio: '2026-10-02' }
    ];
    assert.equal(reporteTraspasos.filtrar(filas, { q: 'gomez' }).length, 1);
    assert.equal(reporteTraspasos.filtrar(filas, { desde: '2026-11-01' }).length, 1);
    assert.equal(reporteTraspasos.filtrar(filas, { hasta: '2026-10-31' })[0].empleado_nombre, 'Pedro Ruiz');
    assert.ok(reporteTraspasos.parsearFiltros({ desde: '2026-12-01', hasta: '2026-11-01' }).error);
});

test('reporte de horas extras en Excel: sin dinero no hay pesos ni valor hora', () => {
    const fila = { documento: '1', nombre: 'Marta', campania: 'Claro', extras_diurnas: 2, total_horas: 2, valor_hora: 7000, total_dinero: 17500, extras_diurnas_dinero: 17500 };
    const [sin] = filasHorasExtra([fila], { conDinero: false });
    assert.ok(!Object.keys(sin).some((h) => /\$|valor hora/i.test(h)));
    assert.equal(sin['Extras diurnas (h)'], 2);
    assert.ok(!encabezadosHorasExtra({ conDinero: false }).some((h) => h.includes('$')));
    const [con] = filasHorasExtra([fila], { conDinero: true });
    assert.equal(con['Total $'], 17500);
});

test('novedades de asistencia en Excel: una fila por empleado y día, con turno anterior y nuevo', () => {
    const filas = filasCambiosTurno([{
        idsolicitud_cambio_turno: 5, tipo: 'libre', estado: 'aprobada', creado_en: new Date('2026-11-26T15:30:00Z'),
        solicitante: 'Coord', aprobador: 'Jefe', motivo: 'Cita', dias: [
            { empleado: 'Marta', cedula: '9000000002', fecha: '2026-11-27', es_descanso: 1, anterior_es_descanso: 0, anterior_hora_entrada: '08:00:00', anterior_hora_salida: '17:00:00' },
            { empleado: 'Pedro', fecha: '2026-11-27', es_descanso: 0, hora_entrada: '10:00:00', hora_salida: '19:00:00' }
        ]
    }]);
    assert.equal(filas.length, 2);
    assert.equal(filas[0].Tipo, 'Libre');
    assert.equal(filas[0]['Fecha solicitud'], '26/11/2026 10:30');
    assert.equal(filas[0]['Turno anterior'], '08:00 - 17:00');
    assert.equal(filas[0]['Turno nuevo'], 'Descanso');
    assert.equal(filas[1]['Turno nuevo'], '10:00 - 19:00');
    assert.equal(filas[1].Fecha, '27/11/2026');
    assert.equal(filas[0]['Cédula'], '9000000002'); // §159
    assert.equal(filas[1]['Cédula'], '');
});

test('personal laboral: búsqueda sin tildes y filtro de campaña como en la pantalla', () => {
    const lista = [
        { nombre: 'Martha Gómez', cedula: '1', cargo: 'AGENTE', campania: 'Claro Hogar' },
        { nombre: 'Pedro Ruiz', cedula: '2', cargo: 'COORDINADOR', campania: '' }
    ];
    assert.equal(workforce.filtrarLaborales(lista, { q: 'gomez' }).length, 1);
    assert.equal(workforce.filtrarLaborales(lista, { campanias: ['Sin campaña'] })[0].nombre, 'Pedro Ruiz');
    assert.deepEqual(workforce.filtrosPantalla({ q: ' ana ', campanias: 'Claro Hogar|Sin campaña' }), { q: 'ana', campanias: ['Claro Hogar', 'Sin campaña'] });
});

test('histórico de asistencia en Excel: empleados y días en horas, sin pesos', () => {
    const { filasAsistenciaEmpleados, filasAsistenciaDias, ENCABEZADOS_ASISTENCIA_EMPLEADOS, ENCABEZADOS_ASISTENCIA_DIAS } = require('../../domain/asistencia/reportesExcel');
    const [e] = filasAsistenciaEmpleados([{ documento: '1', nombre: 'Marta', campania: 'Claro', dias_trabajados: 4, dias_puntuales: 3, dias_tarde: 1, segundos_tarde: 150, minutos_trabajados: 1890, ausencias: 1, dias_novedad: 2 }]);
    assert.equal(e['Puntualidad %'], 75);
    assert.equal(e['Horas trabajadas'], 31.5);
    assert.equal(e['Retraso total (min)'], 2.5);
    const [d] = filasAsistenciaDias([{ fecha: '2026-11-03', documento: '1', nombre: 'Marta', estado: 'finalizada', hora_entrada: '08:00:00', hora_salida: '17:00:00', es_descanso: 0, hora_entrada_real: new Date('2026-11-03T13:02:30Z'), segundos_tarde: 150, minutos_trabajados: 480, cerrada_automaticamente: 0 }]);
    assert.equal(d.Fecha, '03/11/2026');
    assert.equal(d.Turno, '08:00 - 17:00');
    assert.equal(d['Entrada real'], '03/11/2026 08:02');
    assert.equal(d.Estado, 'Finalizada');
    assert.equal(filasAsistenciaDias([{ fecha: '2026-11-04', estado: 'ausente' }])[0].Turno, 'Sin horario');
    for (const h of [...ENCABEZADOS_ASISTENCIA_EMPLEADOS, ...ENCABEZADOS_ASISTENCIA_DIAS]) assert.ok(!/\$|salario|valor/i.test(h), h);
});

test('horarios de Workforce: turno, rango y solo de hoy en adelante', () => {
    const r = require('../../domain/asistencia/horarioWorkforce');
    const base = { empleados: [1], desde: '2026-12-02', hasta: '2026-12-08', hoy: '2026-12-01', fechas: ['2026-12-02'] };
    assert.equal(r.errorAsignacion({ ...base, horaEntrada: '08:00', horaSalida: '17:00', minutosAlmuerzo: 60 }), null);
    assert.equal(r.errorAsignacion({ ...base, esDescanso: true }), null);
    assert.match(r.errorAsignacion({ ...base, desde: '2026-11-30', horaEntrada: '08:00', horaSalida: '17:00' }), /hoy en adelante/);
    assert.match(r.errorAsignacion({ ...base, horaEntrada: '22:00', horaSalida: '06:00' }), /medianoche/);
    assert.match(r.errorAsignacion({ ...base, horaEntrada: '08:00', horaSalida: '09:00', minutosAlmuerzo: 60 }), /almuerzo/i);
    assert.match(r.errorAsignacion({ ...base, hasta: '2027-03-01', horaEntrada: '08:00', horaSalida: '17:00' }), /máximo/);
    assert.match(r.errorAsignacion({ ...base, fechas: [], horaEntrada: '08:00', horaSalida: '17:00' }), /días de la semana/);
    assert.match(r.errorAsignacion({ ...base, empleados: [], horaEntrada: '08:00', horaSalida: '17:00' }), /empleado/);
    assert.equal(r.editable('2026-12-01', '2026-12-01'), true);
    assert.equal(r.editable(new Date('2026-11-30T00:00:00Z'), '2026-12-01'), false);
    assert.deepEqual(r.valoresTurno({ esDescanso: true, horaEntrada: '08:00' }), { esDescanso: true, horaEntrada: '00:00:00', horaSalida: '00:00:00', minutosAlmuerzo: 0 });
    assert.equal(r.valoresTurno({ horaEntrada: '08:00', horaSalida: '17:00', minutosAlmuerzo: 60 }).horaSalida, '17:00:00');
    assert.match(r.errorRangoConsulta('2026-12-01', '2027-01-15'), /máximo/);
});

test('Excel de horarios: una fila por persona y día, con los días sin horario y la traza', () => {
    const { filasHorarios, ENCABEZADOS_HORARIOS } = require('../../domain/asistencia/reportesExcel');
    const empleados = [{ users_company_id: 7, numero_identificacion: '1', nombre_propio: 'Marta', campania: 'Claro', centro_costo: 'CBAH' }];
    const filas = filasHorarios(empleados, ['2026-12-07', '2026-12-08', '2026-12-09'], [
        { users_company_id: 7, fecha: '2026-12-07', hora_entrada: '08:00:00', hora_salida: '17:00:00', minutos_almuerzo: 60, es_descanso: 0, modalidad: 'virtual',
            asignado_por: 'Workforce Prueba', asignado_en: new Date('2026-12-01T17:01:00Z'), modificado_por: 'Ana', modificado_en: new Date('2026-12-01T18:30:00Z') },
        { users_company_id: 7, fecha: new Date('2026-12-08T00:00:00Z'), hora_entrada: '00:00:00', hora_salida: '00:00:00', es_descanso: 1, es_libre: 1 }
    ]);
    assert.equal(filas.length, 3);
    assert.deepEqual(Object.keys(filas[0]), ENCABEZADOS_HORARIOS);
    assert.equal(filas[0]['Día'], 'Lunes');
    assert.equal(filas[0].Turno, '08:00 - 17:00');
    assert.equal(filas[0].Modalidad, 'Virtual');
    assert.equal(filas[0]['Asignado el'], '01/12/2026 12:01');
    assert.equal(filas[0]['Editado el'], '01/12/2026 13:30');
    assert.equal(filas[1].Turno, 'Libre');
    assert.equal(filas[1]['Asignado por'], 'Sin registro');
    assert.equal(filas[2].Turno, 'Sin horario');
});
test('Workforce: quién no tiene horario por campaña, centro y persona (§70)', () => {
    const { coberturaHorarios } = require('../../domain/asistencia/horarioWorkforce');
    const empleados = [
        { users_company_id: 1, nombre_propio: 'Ana', idcampania: 10, campania: 'Claro', centro_costo_id: 5, centro_costo: 'Inbound' },
        { users_company_id: 2, nombre_propio: 'Beto', idcampania: 10, campania: 'Claro', centro_costo_id: 5, centro_costo: 'Inbound' },
        { users_company_id: 3, nombre_propio: 'Caro', idcampania: 10, campania: 'Claro', centro_costo_id: 6, centro_costo: 'Outbound' },
        { users_company_id: 4, nombre_propio: 'Dani', idcampania: null, campania: null, centro_costo_id: null, centro_costo: null }
    ];
    const r = coberturaHorarios(empleados, [{ users_company_id: 1, dias: 7 }, { users_company_id: 2, dias: 5 }], 7);
    assert.deepEqual(
        { e: r.totales.empleados, s: r.totales.sin_horario, n: r.totales.sin_ningun_horario, d: r.totales.dias_sin_horario },
        { e: 4, s: 3, n: 2, d: 16 });
    const claro = r.campanias.find((c) => c.idcampania === 10);
    assert.equal(claro.sin_horario, 2);
    assert.deepEqual(claro.centros.map((c) => [c.centro_costo, c.sin_horario, c.dias_sin_horario]), [['Inbound', 1, 2], ['Outbound', 1, 7]]);
    assert.equal(r.campanias.find((c) => c.idcampania === null).campania, 'Sin campaña');
    assert.deepEqual(r.personas.map((p) => [p.nombre_propio, p.dias_sin_horario]), [['Caro', 7], ['Dani', 7], ['Beto', 2]]);
    assert.ok(!r.personas.some((p) => p.users_company_id === 1), 'quien tiene todos los días no aparece');
});

test('Workforce: día de Bogotá en que se registró el retiro (§71)', () => {
    const { empleadoLaboral } = require('../../utils/workforce');
    // 1-dic 23:30 UTC = 1-dic 6:30 p. m. en Bogotá; 2-dic 03:00 UTC = 1-dic 10 p. m.
    assert.equal(empleadoLaboral({ retiro_registrado_en: new Date('2026-12-01T23:30:00Z') }).retiro_registrado_en, '2026-12-01');
    assert.equal(empleadoLaboral({ retiro_registrado_en: new Date('2026-12-02T03:00:00Z') }).retiro_registrado_en, '2026-12-01');
    assert.equal(empleadoLaboral({ retiro_registrado_en: null }).retiro_registrado_en, null);
});

test('Sin horario: fechas del rango sin horario de cada persona, para el Excel (§132)', () => {
    const { conFechasSinHorario } = require('../../domain/asistencia/horarioWorkforce');
    const fechas = ['2026-12-14', '2026-12-15', '2026-12-16'];
    const r = conFechasSinHorario(
        [{ users_company_id: 1, nombre_propio: 'Ana' }, { users_company_id: 2, nombre_propio: 'Beto' }],
        fechas,
        [{ users_company_id: 1, fecha: '2026-12-15' }, { users_company_id: '1', fecha: '2026-12-15' }]
    );
    assert.deepEqual(r.map((p) => p.fechas_sin_horario), [['2026-12-14', '2026-12-16'], fechas]);
    assert.equal(r[0].nombre_propio, 'Ana');
});

test('Sin horario: quién debe cargarle el horario (§132)', () => {
    const { coberturaHorarios, quienCargaHorario } = require('../../domain/asistencia/horarioWorkforce');
    const r = coberturaHorarios([
        { users_company_id: 1, nombre_propio: 'Ana', gestor_id: 9, gestor_nombre: 'GERALDIN CRUZ', gestor_cedula: '1', gestor_cargo: 'DIRECTOR FINANCIERO', gestor_vigente: 1 },
        { users_company_id: 2, nombre_propio: 'Beto', gestor_id: 8, gestor_nombre: 'EDWIN BELLO', gestor_vigente: 0 },
        { users_company_id: 3, nombre_propio: 'Caro', gestor_id: null }
    ], [], 7);
    const por = Object.fromEntries(r.personas.map((p) => [p.nombre_propio, quienCargaHorario(p)]));
    assert.deepEqual(por, {
        Ana: 'GERALDIN CRUZ (DIRECTOR FINANCIERO)',
        Beto: 'EDWIN BELLO — retirado, revisar jefe',
        Caro: 'Sin jefe asignado'
    });
});

test('Workforce: los retirados traen la fecha de última conexión del retiro (§76)', () => {
    const { empleadoLaboral, ENCABEZADOS_LABORALES, filasExcelLaborales } = require('../../utils/workforce');
    const e = empleadoLaboral({ estado_contrato: 'retirado', fecha_retiro: new Date('2026-11-30T00:00:00Z'), fecha_ultima_conexion: new Date('2026-11-28T00:00:00Z') });
    assert.equal(e.fecha_ultima_conexion, '2026-11-28');
    assert.equal(ENCABEZADOS_LABORALES[ENCABEZADOS_LABORALES.indexOf('Fecha De Retiro') + 1], 'Fecha Última Conexión');
    assert.equal(filasExcelLaborales([e])[0]['Fecha Última Conexión'], '28/11/2026');
    assert.equal(empleadoLaboral({ estado_contrato: 'activo' }).fecha_ultima_conexion, null);
});

test('Excel Días: primer registro del molinete junto a la entrada de AsisLock (§137)', () => {
    const { filasAsistenciaDias, ENCABEZADOS_ASISTENCIA_DIAS } = require('../../domain/asistencia/reportesExcel');
    assert.ok(ENCABEZADOS_ASISTENCIA_DIAS.includes('Primer registro molinete'));
    const [d] = filasAsistenciaDias([{
        fecha: '2026-12-15', estado: 'finalizada', hora_entrada: '07:00:00', hora_salida: '16:00:00', es_descanso: 0,
        hora_entrada_real: new Date('2026-12-15T16:10:00Z'), primer_molinete: new Date('2026-12-15T11:55:00Z')
    }]);
    assert.equal(d['Entrada real'], '15/12/2026 11:10');
    assert.equal(d['Primer registro molinete'], '15/12/2026 06:55');
    assert.equal(filasAsistenciaDias([{ fecha: '2026-12-15', estado: 'ausente' }])[0]['Primer registro molinete'], '');
});

test('horarios de Workforce en días pasados (§78): hasta 62 días atrás', () => {
    const r = require('../../domain/asistencia/horarioWorkforce');
    const turno = { horaEntrada: '08:00', horaSalida: '17:00', minutosAlmuerzo: 60 };
    const base = { empleados: [1], hoy: '2026-12-16', desdeMinimo: '2026-10-15', fechas: ['2026-11-02'] };
    assert.equal(r.MAX_DIAS_ATRAS, 62);
    assert.equal(r.errorAsignacion({ ...base, desde: '2026-11-02', hasta: '2026-11-08', ...turno }), null);
    assert.equal(r.errorAsignacion({ ...base, desde: '2026-10-15', hasta: '2026-10-15', ...turno }), null);
    assert.match(r.errorAsignacion({ ...base, desde: '2026-10-14', hasta: '2026-10-20', ...turno }), /15\/10\/2026.*62 días/);
    assert.equal(r.editable('2026-10-15', '2026-10-15'), true);
    assert.equal(r.editable('2026-10-14', '2026-10-15'), false);
    const { errorDeRango } = require('../../domain/asistencia/plantillaMalla');
    assert.equal(errorDeRango('2026-11-01', '2026-11-30', '2026-12-16', 30, '2026-10-15'), null);
    assert.match(errorDeRango('2026-10-01', '2026-10-30', '2026-12-16', 30, '2026-10-15'), /15\/10\/2026/);
    assert.match(errorDeRango('2026-12-01', '2026-12-20', '2026-12-16', 20), /hoy o después/);
    assert.equal(r.errorDiasPasados(r.MAX_DIAS_PASADOS_POR_CARGUE), null);
    assert.match(r.errorDiasPasados(r.MAX_DIAS_PASADOS_POR_CARGUE + 1), /Divide el cargue/);
});

test('verificación de los días pasados recalculados (§78)', () => {
    const r = require('../../domain/asistencia/horarioWorkforce');
    const turno = { es_descanso: 0, hora_entrada: '08:00:00', hora_salida: '17:00:00' };
    const descanso = { es_descanso: 1, hora_entrada: '00:00:00', hora_salida: '00:00:00' };
    const fin = (extra = {}) => ({ estado: 'finalizada', horario_asignado_id: 5, minutos_tarde: 0, segundos_tarde: 0, minutos_trabajados: 480, ...extra });
    const empleado = { users_company_id: 7, nombre_propio: 'Marta', numero_identificacion: '1' };

    assert.equal(r.resultadoDia({ horario: turno, despues: fin() }), 'puntual');
    assert.equal(r.resultadoDia({ horario: turno, despues: fin({ minutos_tarde: 4 }) }), 'tarde');
    assert.equal(r.resultadoDia({ horario: turno, despues: { estado: 'ausente' } }), 'ausente');
    assert.equal(r.resultadoDia({ horario: turno, despues: { estado: 'ausente' }, novedad: 'VACACIONES' }), 'novedad');
    assert.equal(r.resultadoDia({ horario: descanso, despues: null }), 'descanso');
    assert.equal(r.resultadoDia({ horario: descanso, despues: fin() }), 'trabajo_en_descanso');
    assert.equal(r.resultadoDia({ horario: null, despues: fin() }), 'sin_horario');

    // Sin horario antes (jornada sin enlazar) → ahora tarde: cambió.
    const v1 = r.verificacionDia({ empleado, fecha: '2026-11-03', horario: turno, antes: fin({ horario_asignado_id: null }), despues: fin({ minutos_tarde: 12, segundos_tarde: 700 }) });
    assert.equal(v1.resultado, 'tarde');
    assert.equal(v1.cambio, true);
    assert.equal(v1.antes.con_horario, false);
    // Ausente que pasa a descanso: la ausencia se quitó.
    const v2 = r.verificacionDia({ empleado, fecha: '2026-11-04', horario: descanso, antes: { estado: 'ausente', horario_asignado_id: 4 }, despues: null });
    assert.equal(v2.resultado, 'descanso');
    assert.equal(v2.cambio, true);
    // Igual que antes: sin cambio.
    const v3 = r.verificacionDia({ empleado, fecha: '2026-11-05', horario: turno, antes: fin(), despues: fin() });
    assert.equal(v3.cambio, false);

    const resumen = r.resumenVerificacion([v3, v1, v2]);
    assert.equal(resumen.dias, 3);
    assert.equal(resumen.personas, 1);
    assert.equal(resumen.cambiaron, 2);
    assert.equal(resumen.tarde, 1);
    assert.equal(resumen.desde, '2026-11-03');
    assert.equal(resumen.hasta, '2026-11-05');
    assert.deepEqual(r.ordenarVerificacion([v3, v2, v1]).map((f) => f.resultado), ['tarde', 'puntual', 'descanso']);

    const novedades = [{ users_company_id: 7, tipo: 'INCAPACIDAD', fecha_inicial: new Date('2026-11-02T00:00:00Z'), fecha_final: '2026-11-04' }];
    assert.equal(r.novedadDelDia(novedades, 7, '2026-11-03'), 'INCAPACIDAD');
    assert.equal(r.novedadDelDia(novedades, 7, '2026-11-05'), null);
    assert.equal(r.novedadDelDia(novedades, 8, '2026-11-03'), null);
});

// Días cubiertos por horario o por novedad de RRHH (asistencia.md §161).
test('§161: los días en una novedad de RRHH no cuentan como sin horario', () => {
    const { diasCubiertos, conFechasSinHorario, coberturaHorarios } = require('../../domain/asistencia/horarioWorkforce');
    const fechas = ['2026-12-21', '2026-12-22', '2026-12-23', '2026-12-24', '2026-12-25', '2026-12-26', '2026-12-27'];
    // Horario hasta el martes y vacaciones del miércoles en adelante (más allá del rango).
    const horarios = [{ users_company_id: 5, fecha: '2026-12-21' }, { users_company_id: 5, fecha: new Date('2026-12-22T00:00:00Z') }];
    const novedades = [{ users_company_id: 5, tipo: 'Vacaciones', fecha_inicial: new Date('2026-12-23T00:00:00Z'), fecha_final: '2027-01-10' }];
    const cubiertos = diasCubiertos(horarios, novedades, fechas);
    assert.equal(cubiertos.length, 7);
    const conteos = [{ users_company_id: 5, dias: cubiertos.length }];
    const cobertura = coberturaHorarios([{ users_company_id: 5, campania: 'TECNOLOGIA' }], conteos, fechas.length);
    assert.equal(cobertura.personas.length, 0);
    // Un día con horario y novedad a la vez se cuenta una vez; sin fecha final es un solo día.
    const r = diasCubiertos([{ users_company_id: 6, fecha: '2026-12-21' }], [{ users_company_id: 6, fecha_inicial: '2026-12-21', fecha_final: null }], fechas);
    assert.equal(r.length, 1);
    assert.deepEqual(conFechasSinHorario([{ users_company_id: 6 }], fechas, r)[0].fechas_sin_horario, fechas.slice(1));
});
