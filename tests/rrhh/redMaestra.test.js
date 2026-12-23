const test = require('node:test');
const assert = require('node:assert/strict');
const rm = require('../../utils/redMaestra');

// Encabezados y filas tal como vienen en "PLANTILLA RM EJEMPLO.xlsx" (fecha como serial de Excel).
const ENCABEZADOS = ['DOCUMENTO', 'CEDULA', 'NOMBRE COMPLETO', 'CAMPAÑA', 'NOVEDADES', 'ESTADO AGENTE', 'CARGO RM',
    'ESTADO RM', 'REQUERIMIENTO', 'FECHA DE ENVIO', 'OBSERVACIÓN ', 'ESTADO REQUERIMIENTO'];
const FILA_PPT = ['PPT', 1402568, 'GUEDEZ VASQUEZ ADRIANNYS YASULIN', 'T&T INBOUND', 'ASESOR ACTIVO EN OTRO ALIADO',
    'ACTIVO', 'NO TRAMITADO', 'INACTIVO RM', 'REQ000008079444', 46325, 'CAMBIO DE CAMPAÑA', 'FINALIZADA'];
const FILA_CC = ['CEDULA', 53042178, 'PEÑUELA DIANA PAOLA', 'WCB MOVIL', null, 'ACTIVO', 'WEB CALL BACK (IN)',
    'ACTIVO RM', 'REQ000005133510', 45492, 'CAMBIO CAMPAÑA', 'FINALIZADA'];

const OPCIONES = [
    { id: 3, campo: 'cargo_rm', valor: 'NO TRAMITADO' },
    { id: 5, campo: 'cargo_rm', valor: 'WEB CALL BACK (IN)' },
    { id: 6, campo: 'estado_rm', valor: 'ACTIVO RM' },
    { id: 7, campo: 'estado_rm', valor: 'INACTIVO RM' },
    { id: 13, campo: 'estado_requerimiento', valor: 'FINALIZADA' }
];

test('lee la plantilla por nombre de columna, con el encabezado "OBSERVACIÓN " con espacio', () => {
    const { faltantes, filas } = rm.leerFilas([ENCABEZADOS, FILA_PPT, [null, null, ''], FILA_CC]);
    assert.deepEqual(faltantes, []);
    assert.equal(filas.length, 2, 'la fila vacía se salta');
    assert.equal(filas[0].fila, 2);
    assert.equal(filas[1].fila, 4);
    assert.equal(filas[0].cedula, '1402568');
    assert.equal(filas[0].requerimiento, 'REQ000008079444');
    assert.equal(filas[0].fecha_envio, '2026-10-30');
    assert.equal(filas[1].fecha_envio, '2024-07-19');
    assert.equal(filas[1].observacion, 'CAMBIO CAMPAÑA');
    assert.equal(filas[1].novedades, null);
});

test('sin columna CEDULA el archivo no se puede cargar', () => {
    const { faltantes } = rm.leerFilas([['DOCUMENTO', 'NOMBRE']]);
    assert.deepEqual(faltantes, ['CEDULA']);
});

test('cédula comparable: con puntos, como número decimal o con espacios', () => {
    assert.equal(rm.normalizarCedula('52.859.804'), '52859804');
    assert.equal(rm.normalizarCedula('52859804.0'), '52859804');
    assert.equal(rm.normalizarCedula(' 1402568 '), '1402568');
    assert.equal(rm.normalizarCedula(''), null);
});

test('fechas: serial de Excel, dd/mm/aaaa, aaaa-mm-dd e inválidas', () => {
    assert.equal(rm.fechaISO(45796), '2025-05-19');
    assert.equal(rm.fechaISO('05/11/2026'), '2026-11-05');
    assert.equal(rm.fechaISO('2026-11-05'), '2026-11-05');
    assert.equal(rm.fechaISO('31/02/2026'), null);
    assert.equal(rm.fechaISO('mañana'), null);
});

test('homologa "CAMBIO CAMPAÑA" con "CAMBIO DE CAMPAÑA" y "web call back (in)" con su opción', () => {
    assert.equal(rm.claveOpcion('CAMBIO CAMPAÑA'), rm.claveOpcion('Cambio de campaña'));
    assert.equal(rm.claveOpcion('web call back (in)'), rm.claveOpcion('WEB CALL BACK (IN)'));
    assert.notEqual(rm.claveOpcion('ACTIVO RM'), rm.claveOpcion('INACTIVO RM'));
});

test('resuelve cédulas y listas, y marca los valores nuevos una sola vez', () => {
    const { filas } = rm.leerFilas([ENCABEZADOS, FILA_PPT, FILA_CC, ['CEDULA', '999', 'X', '', '', 'ACTIVO', 'VACACIONES']]);
    const empleados = [
        { id: 10, cedula: '1402568', nombre: 'Adriannys', es_claro_vigente: 1 },
        { id: 11, cedula: '53.042.178', nombre: 'Diana', es_claro_vigente: 0 }
    ];
    const r = rm.resolverFilas(filas, empleados, OPCIONES);
    const [ppt, cc, desconocido] = r.filas;

    assert.equal(ppt.users_company_id, 10);
    assert.deepEqual(ppt.errores, []);
    assert.equal(ppt.ids.cargo_rm.id, 3);
    assert.equal(ppt.ids.estado_rm.id, 7);
    assert.equal(ppt.ids.observacion, undefined, 'OBSERVACIÓN no es lista: es texto libre (§73.2)');

    assert.equal(cc.users_company_id, 11, 'encuentra la cédula escrita con puntos en el Gestor');
    assert.equal(cc.observacion, 'CAMBIO CAMPAÑA', 'la observación queda tal cual la escribe la RM');
    assert.ok(cc.advertencias.some((a) => a.includes('No es un empleado vigente de Claro')));

    assert.equal(desconocido.users_company_id, null);
    assert.ok(desconocido.errores[0].includes('no está registrada'));
    assert.deepEqual(desconocido.ids.cargo_rm, { nuevo: 'VACACIONES' });
    assert.deepEqual(r.opciones_nuevas, [{ campo: 'cargo_rm', valor: 'VACACIONES' }]);
    assert.equal(desconocido.ids.estado_agente, undefined, 'ESTADO AGENTE no es lista: se guarda como texto (§73)');
});

test('sin número de requerimiento sus datos se guardan igual (§73) y se avisa', () => {
    const { filas } = rm.leerFilas([ENCABEZADOS, ['CEDULA', 1402568, '', '', '', '', '', '', '', 46325, 'INGRESO', 'PENDIENTE']]);
    const r = rm.resolverFilas(filas, [{ id: 10, cedula: '1402568', es_claro_vigente: 1 }], OPCIONES);
    assert.ok(rm.tieneRequerimiento(r.filas[0]));
    assert.equal(r.filas[0].observacion, 'INGRESO', 'la observación se guarda aunque no haya número');
    assert.ok(r.filas[0].ids.estado_requerimiento, 'el estado se resuelve aunque no haya número');
    assert.ok(r.filas[0].advertencias.some((a) => a.includes('Sin número de requerimiento')));
});

// Plantilla "PLANTILLA RM ASISTE" (2026-12-10): sin DOCUMENTO, con SEDE RM.
const ENC_ASISTE = ['CEDULA', 'NOMBRE COMPLETO', 'SEDE RM', 'CAMPAÑA', 'NOVEDADES', 'ESTADO AGENTE', 'CARGO RM',
    'ESTADO RM', 'REQUERIMIENTO', 'FECHA DE ENVIO', 'OBSERVACIÓN ', 'ESTADO REQUERIMIENTO'];

test('plantilla RM ASISTE: guarda tal cual cédula, nombre, sede, campaña y estado agente (§73)', () => {
    const { filas, faltantes } = rm.leerFilas([ENC_ASISTE,
        [52859804, 'AGUILAR BERNAL MILENA ANDREA', 'ASISTE ING', 'WCB MOVIL', '', 'baja', 'WEB CALL BACK (IN)', 'ACTIVO RM',
            'REQ000006220809', 45796, 'INGRESO', '']]);
    assert.deepEqual(faltantes, []);
    const f = filas[0];
    assert.equal(f.cedula, '52859804');
    assert.equal(f.nombre, 'AGUILAR BERNAL MILENA ANDREA');
    assert.equal(f.sede, 'ASISTE ING');
    assert.equal(f.campania, 'WCB MOVIL');
    assert.equal(f.estado_agente, 'BAJA');
});

test('PPT de 7 dígitos: encuentra la ficha PPT con el prefijo 600, no una CC', () => {
    const { filas } = rm.leerFilas([ENC_ASISTE, [1402568, 'GUEDEZ', 'ASISTE ING', 'T&T INBOUND', '', 'ACTIVO', '', '', '', '', '', '']]);
    const ppt = rm.resolverFilas(filas, [{ id: 7, cedula: '6001402568', tipo_documento: 'PPT', es_claro_vigente: 1 }], OPCIONES);
    assert.equal(ppt.filas[0].users_company_id, 7);
    assert.equal(ppt.filas[0].cedula, '1402568', 'la cédula de la RM queda como venía');
    const cc = rm.resolverFilas(filas, [{ id: 8, cedula: '6001402568', tipo_documento: 'CC', es_claro_vigente: 1 }], OPCIONES);
    assert.equal(cc.filas[0].users_company_id, null);
});

test('fecha de envío que no es fecha se guarda como texto y la descarga la devuelve igual', () => {
    const { filas } = rm.leerFilas([ENC_ASISTE, [1, 'X', '', '', '', '', '', '', 'PENDIENTE', 'PENDIENTE', '', '']]);
    assert.equal(filas[0].fecha_envio, null);
    assert.equal(filas[0].fecha_envio_texto, 'PENDIENTE');
    const r = rm.resolverFilas(filas, [{ id: 1, cedula: '1', es_claro_vigente: 1 }], OPCIONES);
    assert.ok(r.filas[0].advertencias.some((a) => a.includes('se guarda como texto')));
    const [fila] = rm.filasExport([{ cedula: '1', req_numero: 'PENDIENTE', req_fecha_envio: null, req_fecha_envio_texto: 'PENDIENTE' }]);
    assert.equal(fila['FECHA DE ENVIO'], 'PENDIENTE');
});

test('descarga: columnas de la plantilla en su orden; CEDULA, NOMBRE, CAMPAÑA y ESTADO AGENTE de RRHH (§73.4)', () => {
    const [fila] = rm.filasExport([
        { cedula: '6001402568', cedula_rm: '1402568', nombre: 'GUEDEZ VASQUEZ ADRIANNYS', nombre_rm: 'GUEDEZ VASQUEZ ADRIANNYS YASULIN',
            sede_rm: 'ASISTE ING', campania: 'T&T', campania_rm: 'T&T INBOUND', estado_agente: 'ACTIVO', estado_agente_rm: 'BAJA' }
    ]);
    assert.deepEqual(Object.keys(fila), ['CEDULA', 'NOMBRE COMPLETO', 'SEDE RM', 'CAMPAÑA', 'NOVEDADES',
        'ESTADO AGENTE', 'CARGO RM', 'ESTADO RM', 'REQUERIMIENTO', 'FECHA DE ENVIO', 'OBSERVACIÓN', 'ESTADO REQUERIMIENTO',
        'DOCUMENTO', 'CENTRO DE COSTO', 'USUARIO SSFF', 'ESTADO EN GESTOR']);
    assert.equal(fila.CEDULA, '6001402568');
    assert.equal(fila['NOMBRE COMPLETO'], 'GUEDEZ VASQUEZ ADRIANNYS');
    assert.equal(fila['CAMPAÑA'], 'T&T');
    assert.equal(fila['ESTADO AGENTE'], 'ACTIVO');
    assert.equal(fila['SEDE RM'], 'ASISTE ING', 'lo que no viene de RRHH sale como lo trajo la RM');
    const [soloRm] = rm.filasExport([{ cedula_rm: '1402568', nombre_rm: 'X', campania_rm: 'T&T INBOUND', estado_agente_rm: 'BAJA' }]);
    assert.equal(soloRm.CEDULA, '1402568', 'sin dato de RRHH, el de la RM');
    assert.equal(soloRm['ESTADO AGENTE'], 'BAJA');
});

test('descarga: CC sale como CEDULA y la fecha como dd/mm/aaaa', () => {
    const [fila] = rm.filasExport([{
        tipo_documento: 'CC', cedula: '53042178', nombre: 'PEÑUELA DIANA PAOLA', campania: 'MOVIL',
        centro_costo: 'CBAM WEB CALL BACK', usuario_ssff: 'dpenuela', estado_rm: 'ACTIVO RM',
        req_numero: 'REQ000005133510', req_fecha_envio: '2024-07-19', estado_contrato: 'activo'
    }]);
    assert.equal(fila.DOCUMENTO, 'CEDULA');
    assert.equal(fila['FECHA DE ENVIO'], '19/07/2024');
    assert.equal(fila['CENTRO DE COSTO'], 'CBAM WEB CALL BACK');
    assert.equal(rm.documentoRM('PPT'), 'PPT');
});

test('el libro generado se vuelve a leer con la misma lectura del cargue', () => {
    const XLSX = require('xlsx');
    const buffer = rm.generarLibro([{
        tipo_documento: 'PPT', cedula: '1402568', nombre: 'GUEDEZ', estado_rm: 'INACTIVO RM',
        req_numero: 'REQ1', req_fecha_envio: '2026-10-30', req_observacion: 'CAMBIO DE CAMPAÑA'
    }], [{ cedula: '1402568', nombre: 'GUEDEZ', numero: 'REQ1', fecha_envio: '2026-10-30' }]);
    const leido = rm.parsearArchivo(buffer, XLSX);
    assert.equal(leido.hoja, 'Red Maestra');
    assert.equal(leido.filas[0].cedula, '1402568');
    assert.equal(leido.filas[0].fecha_envio, '2026-10-30');
    assert.equal(leido.filas[0].estado_rm, 'INACTIVO RM');
});

test('tipo de personal por cargo: agentes, coordinadores, backoffice y otros', () => {
    assert.equal(rm.tipoPersonal('AGENTE CALL CENTER'), 'agente');
    assert.equal(rm.tipoPersonal('Agente'), 'agente');
    assert.equal(rm.tipoPersonal('COORDINADOR CALL'), 'coordinador');
    assert.equal(rm.tipoPersonal('COORDINADOR BACKOFFICE PE'), 'coordinador');
    assert.equal(rm.tipoPersonal('BACKOFFICE'), 'backoffice');
    assert.equal(rm.tipoPersonal('BACKOFFICE PE'), 'backoffice');
    assert.equal(rm.tipoPersonal('JEFE DE BACKOFFICE'), 'otro');
    assert.equal(rm.tipoPersonal('ANALISTA DE CALIDAD'), 'otro');
    assert.equal(rm.tipoPersonal(null), 'otro');
});

test('el estado agente sale del estado del contrato en RRHH', () => {
    assert.equal(rm.estadoAgente('activo'), 'ACTIVO');
    assert.equal(rm.estadoAgente('periodo_prueba'), 'ACTIVO');
    assert.equal(rm.estadoAgente('suspendido'), 'ACTIVO');
    assert.equal(rm.estadoAgente('retirado'), 'RETIRADO');
    assert.equal(rm.estadoAgente('inactivo'), 'RETIRADO');
    assert.equal(rm.estadoAgente(null), null);
});

test('una observación de más de 500 caracteres no se carga (§73.2)', () => {
    const { filas } = rm.leerFilas([ENCABEZADOS, ['CEDULA', 1402568, '', '', '', '', '', '', 'REQ1', 46325, 'X'.repeat(501), '']]);
    const r = rm.resolverFilas(filas, [{ id: 10, cedula: '1402568', es_claro_vigente: 1 }], OPCIONES);
    assert.ok(r.filas[0].errores.some((e) => e.includes('500 caracteres')));
});

test('si la cédula de la RM es la identificación secundaria en RRHH, la encuentra y avisa (§73.5)', () => {
    const { filas } = rm.leerFilas([ENCABEZADOS, ['CEDULA', 91111111, 'APELLIDO PRUEBA NOMBRE']]);
    const empleados = [
        { id: 30, cedula: '6009999999', tipo_documento: 'PA', cedula_secundaria: '91111111', es_claro_vigente: 1 },
        { id: 31, cedula: '91111111', tipo_documento: 'CC', es_claro_vigente: 1, cedula_secundaria: null }
    ];
    const [principal] = rm.resolverFilas(filas, [empleados[1], empleados[0]], OPCIONES).filas;
    assert.equal(principal.users_company_id, 31, 'la identificación principal manda sobre la secundaria');
    const [secundaria] = rm.resolverFilas(filas, [empleados[0]], OPCIONES).filas;
    assert.equal(secundaria.users_company_id, 30);
    assert.deepEqual(secundaria.errores, []);
    assert.ok(secundaria.advertencias.some((a) => a.includes('identificación secundaria: en RRHH es PA 6009999999')));
});

test('orden de la RM: activos por registro en RRHH, retirados por modificación/registro del retiro (§73.6)', () => {
    const lista = rm.ordenarRecientes([
        { nombre: 'A', estado_agente: 'ACTIVO', registrado_en: '2026-11-01T15:00:00Z' },
        { nombre: 'B', estado_agente: 'RETIRADO', registrado_en: '2025-01-01T15:00:00Z',
            retiro_registrado_en: '2026-12-01T15:00:00Z', retiro_modificado_en: '2026-12-09T15:00:00Z' },
        { nombre: 'C', estado_agente: 'ACTIVO', registrado_en: '2026-12-05T15:00:00Z' },
        { nombre: 'D', estado_agente: 'RETIRADO', registrado_en: '2024-01-01T15:00:00Z', retiro_registrado_en: '2026-11-20T15:00:00Z' },
        { nombre: 'E', estado_agente: 'ACTIVO', registrado_en: null }
    ]);
    assert.deepEqual(lista.map((r) => r.nombre), ['B', 'C', 'D', 'A', 'E']);
});

// ── §74.7: actualización masiva con la plantilla RM ──────────────────────────────────────────
const { marcarActualizacion } = require('../../utils/redMaestra');

const filaRm = (extra) => ({ fila: 2, users_company_id: 10, errores: [], advertencias: [], cedula: '123', nombre: null, sede: null,
    campania: null, estado_agente: null, novedades: null, cargo_rm: null, estado_rm: null, requerimiento: null,
    fecha_envio: null, fecha_envio_texto: null, observacion: null, estado_requerimiento: null, ...extra });
const actualRm = { en_rm: true, gestion_rm: null, cedula_rm: '123', nombre_rm: 'PEREZ ANA', sede_rm: 'ASISTE ING',
    campania_rm: 'T&T INBOUND', estado_agente_rm: 'ACTIVO', novedades: null, cargo_rm: 'TMK IN OUTSOUR TYT', estado_rm: 'RQ EN CURSO' };

test('actualización: dice qué cambia y no cuenta las celdas vacías ni mayúsculas distintas', () => {
    const [f] = marcarActualizacion([filaRm({ nombre: 'Perez Ana', estado_rm: 'ACTIVO RM', sede: 'asiste ing' })], new Map([[10, actualRm]]));
    assert.strictEqual(f.estado_actualizacion, 'actualiza');
    assert.deepStrictEqual(f.cambios, ['Estado RM']);
});

test('actualización: lo que ya está guardado queda sin cambios y quien no tenía datos de la RM es nuevo', () => {
    const [igual] = marcarActualizacion([filaRm({ estado_rm: 'RQ EN CURSO' })], new Map([[10, actualRm]]));
    assert.strictEqual(igual.estado_actualizacion, 'sin_cambios');
    const [nuevo] = marcarActualizacion([filaRm({ estado_rm: 'ACTIVO RM' })], new Map([[10, { en_rm: false }]]));
    assert.strictEqual(nuevo.estado_actualizacion, 'nuevo');
});

test('actualización: requerimiento nuevo o con estado distinto', () => {
    const reqs = new Map([[10, [{ numero: 'REQ1', fecha_envio: '2026-12-01', observacion: 'INGRESO', estado_requerimiento: 'EN CURSO' }]]]);
    const [nuevo] = marcarActualizacion([filaRm({ requerimiento: 'REQ2', observacion: 'INGRESO' })], new Map([[10, actualRm]]), reqs);
    assert.deepStrictEqual(nuevo.cambios, ['Requerimiento nuevo']);
    const [estado] = marcarActualizacion([filaRm({ requerimiento: 'REQ1', fecha_envio: '2026-12-01', estado_requerimiento: 'FINALIZADA' })], new Map([[10, actualRm]]), reqs);
    assert.deepStrictEqual(estado.cambios, ['Estado requerimiento']);
});

test('actualización: se omite a quien no se gestiona y a la persona repetida, salvo su última fila', () => {
    const [fraude] = marcarActualizacion([filaRm({ estado_rm: 'ACTIVO RM' })], new Map([[10, { ...actualRm, gestion_rm: 'no_gestionable' }]]));
    assert.match(fraude.errores[0], /No se gestiona/);
    const [primera, ultima] = marcarActualizacion([filaRm({ estado_rm: 'ACTIVO RM' }), filaRm({ fila: 5, estado_rm: 'INACTIVO RM' })], new Map([[10, actualRm]]));
    assert.match(primera.errores[0], /fila 5/);
    assert.strictEqual(ultima.estado_actualizacion, 'actualiza');
});
