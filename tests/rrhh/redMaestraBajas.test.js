const test = require('node:test');
const assert = require('node:assert');
const { leerFilasBajas, accionRM, mejorAccion, inicioDeMes } = require('../../utils/redMaestraBajas');
const { inicioMesRetiros, esRetiroDelMes } = require('../../domain/asistencia/retirosEquipo');

const ENCABEZADOS = ['CEDULA', 'Nombre', 'Cargo', 'Campaña', 'NOVEDADES', 'Estado', 'ESTA REAL RM', 'ESTADO RM',
    'RQ ESCALADO ', 'FECHA DE ENVIO', 'OBSERVACIÓN ', 'ESTADO RQ'];

test('lee el Excel de bajas por nombre de columna y guarda todo tal cual', () => {
    const { filas, faltantes, sin_cedula: sinCedula } = leerFilasBajas([
        ENCABEZADOS,
        [504021977, 'Vasquez Sanchez Yanira', 'Agente', 'T&T Outbound', 'STAFF FORMADORA', 'BAJA', '', 'INACTIVO RM',
            'req000003604252', 45033, 'RETIRO', 'EN CURSO'],
        ['', 'Sin cédula', '', '', '', 'BAJA', '', '', '', '', '', ''],
        ['1030531173', 'RAMIREZ PACHON JUAN', 'ASISTE ING', 'T&T OUTBOUND', null, 'baja', null, 'RQ EN CURSO',
            'REQ000008182687', '27/04/2023 - 08/05/2023', 'RETIRO', 'EN CURSO'],
        [null, null, null, null, null, null, null, null, null, null, null, null]
    ]);
    assert.deepStrictEqual(faltantes, []);
    assert.deepStrictEqual(sinCedula, [3]);
    assert.strictEqual(filas.length, 2);
    assert.strictEqual(filas[0].cedula, '504021977');
    assert.strictEqual(filas[0].cargo, 'Agente');
    assert.strictEqual(filas[0].requerimiento, 'REQ000003604252');
    assert.strictEqual(filas[0].fecha_envio, '2023-04-17');
    assert.strictEqual(filas[0].fecha_envio_texto, null);
    assert.strictEqual(filas[1].estado, 'BAJA');
    // La fecha que no es fecha se queda como texto.
    assert.strictEqual(filas[1].fecha_envio, null);
    assert.strictEqual(filas[1].fecha_envio_texto, '27/04/2023 - 08/05/2023');
});

test('sin columna CEDULA el archivo no sirve', () => {
    assert.deepStrictEqual(leerFilasBajas([['Nombre', 'Estado'], ['X', 'BAJA']]).faltantes, ['CEDULA']);
});

test('acción de un retiro: hecha, en trámite o falta', () => {
    const r = (estado_rm, observacion, estado_rq, requerimiento = 'REQ1') =>
        accionRM({ tipo: 'retiro', estado_rm, observacion, estado_rq, requerimiento });
    // §74.8: INACTIVO RM sin el requerimiento de retiro FINALIZADA no es hecha: sigue en trámite (pestaña Retiros).
    assert.strictEqual(r('INACTIVO RM', null, null, null), 'en_tramite');
    assert.strictEqual(r('INACTIVO RM', 'RETIRO', 'FINALIZADA'), 'hecha');
    // En el Excel de bajas el estado RM no siempre se actualizó: manda el requerimiento de retiro finalizado.
    assert.strictEqual(r('ACTIVO RM', 'RETIRO', 'FINALIZADA'), 'hecha');
    assert.strictEqual(r('RQ EN CURSO', 'RETIRO', 'EN CURSO'), 'en_tramite');
    assert.strictEqual(r('ACTIVO RM', 'RETIRO', 'INICIADA'), 'en_tramite');
    assert.strictEqual(r('ACTIVO RM', 'RQ ESCALADO', 'RQ ESCALADO'), 'en_tramite');
    assert.strictEqual(r('ACTIVO RM', 'RETIRO', null), 'en_tramite');
    assert.strictEqual(r('ACTIVO RM', 'RETIRO', null, null), 'falta');
    assert.strictEqual(r('ACTIVO RM', null, null, null), 'falta');
    assert.strictEqual(r('PENDIENTE', 'PENDIENTE', 'PENDIENTE', null), 'falta');
    // Un requerimiento de otro movimiento no da por hecha la baja.
    assert.strictEqual(r('ACTIVO RM', 'ASCENSO', 'FINALIZADA'), 'falta');
    assert.strictEqual(r('ACTIVO RM', 'INGRESO', 'FINALIZADA'), 'falta');
    assert.strictEqual(r(null, null, null, null), 'falta');
});

test('acción de un ingreso: ACTIVO RM o el requerimiento de ingreso', () => {
    const i = (estado_rm, observacion, estado_rq, requerimiento = 'REQ1') =>
        accionRM({ tipo: 'ingreso', estado_rm, observacion, estado_rq, requerimiento });
    assert.strictEqual(i('ACTIVO RM', null, null, null), 'hecha');
    assert.strictEqual(i('ACTIVO EN OTRO ALIADO', null, null, null), 'falta');
    assert.strictEqual(i(null, 'INGRESO', 'FINALIZADA'), 'hecha');
    assert.strictEqual(i(null, 'INGRESO', 'EN CURSO'), 'en_tramite');
    assert.strictEqual(i('RQ EN CURSO', null, null, null), 'en_tramite');
    assert.strictEqual(i(null, null, null, null), 'falta');
    // El requerimiento de retiro no cuenta para el ingreso.
    assert.strictEqual(i(null, 'RETIRO', 'FINALIZADA'), 'falta');
});

test('de varias fuentes gana la acción más avanzada', () => {
    assert.strictEqual(mejorAccion('falta', 'en_tramite'), 'en_tramite');
    assert.strictEqual(mejorAccion('en_tramite', 'hecha', 'falta'), 'hecha');
    assert.strictEqual(mejorAccion('falta'), 'falta');
    assert.strictEqual(mejorAccion(), 'falta');
});

test('mes en curso de los retiros', () => {
    assert.strictEqual(inicioDeMes('2026-12-14'), '2026-12-01');
    assert.strictEqual(inicioMesRetiros('2026-12-14'), '2026-12-01');
    assert.strictEqual(esRetiroDelMes('2026-12-01', '2026-12-14'), true);
    assert.strictEqual(esRetiroDelMes('2026-11-30', '2026-12-14'), false);
    assert.strictEqual(esRetiroDelMes(new Date('2026-12-03T00:00:00Z'), '2026-12-14'), true);
    assert.strictEqual(esRetiroDelMes(null, '2026-12-14'), false);
});

test('FECHA DE ENVIO del Excel de bajas es la fecha de retiro en la RM de quien no la tiene', () => {
    const { fechasRetiroRmDelExcel } = require('../../utils/redMaestraBajas');
    const retiros = [
        { id: 1, fecha_ingreso: '2026-03-01', fecha_retiro_rm: null },
        { id: 2, fecha_ingreso: '2026-03-01', fecha_retiro_rm: '2026-11-05' },
        { id: 3, fecha_ingreso: '2026-09-01', fecha_retiro_rm: null },
        { id: 4, fecha_ingreso: '2026-01-01', fecha_retiro_rm: null }
    ];
    const filas = [
        { users_company_id: 1, fecha_envio: '2026-10-20', observacion: 'RETIRO' },
        { users_company_id: 1, fecha_envio: '2026-11-03', observacion: 'RETIRO' },
        { users_company_id: 1, fecha_envio: '2026-11-30', observacion: 'CAMBIO DE CAMPAÑA' },
        // Ya tiene fecha (la puso el jefe): no se pisa.
        { users_company_id: 2, fecha_envio: '2026-11-10', observacion: 'RETIRO' },
        // Enviada antes de su ingreso (un contrato anterior): no cuenta.
        { users_company_id: 3, fecha_envio: '2026-05-10', observacion: 'RETIRO' },
        // Futura, sin ficha y sin fecha real: no cuentan.
        { users_company_id: 4, fecha_envio: '2027-01-10', observacion: 'RETIRO' },
        { users_company_id: null, fecha_envio: '2026-11-10', observacion: 'RETIRO' },
        { users_company_id: 4, fecha_envio: null, observacion: 'RETIRO' },
        // Sin observación también es la baja; un retiro sin ficha en los retiros no cuenta.
        { users_company_id: 4, fecha_envio: '2026-12-01', observacion: null },
        { users_company_id: 9, fecha_envio: '2026-12-01', observacion: 'RETIRO' }
    ];
    assert.deepStrictEqual(fechasRetiroRmDelExcel(filas, retiros, '2026-12-14'), [
        { users_company_id: 1, fecha: '2026-11-03' },
        { users_company_id: 4, fecha: '2026-12-01' }
    ]);
});

test('el cargue de la RM reconoce el Excel de bajas y lo manda a la pestaña Bajas', () => {
    const { esExcelDeBajas } = require('../../utils/redMaestra');
    assert.strictEqual(esExcelDeBajas(ENCABEZADOS), true);
    assert.strictEqual(esExcelDeBajas(['CEDULA', 'NOMBRE COMPLETO', ' SEDE RM ', 'CAMPAÑA', 'ESTADO RM', 'REQUERIMIENTO',
        'FECHA DE ENVIO', 'OBSERVACIÓN ', 'ESTADO REQUERIMIENTO']), false);
    assert.strictEqual(esExcelDeBajas([]), false);
});

// ── §74.6: Pymes escalado a especialista y NUNCA / FRAUDE no se gestiona ─────────────────────
const { gestionRM, esPymes, esNoGestionable } = require('../../utils/redMaestraBajas');

test('los agentes de Pymes van escalados a especialista, por campaña de RRHH, RM o del Excel', () => {
    assert.strictEqual(gestionRM({ campanias: ['PYMES'] }), 'especialista');
    assert.strictEqual(gestionRM({ campanias: [null, 'PYMES WCB HOGAR'] }), 'especialista');
    assert.strictEqual(gestionRM({ campanias: ['Pymes Inbound'] }), 'especialista');
    assert.strictEqual(gestionRM({ campanias: ['T&T', 'T&T OUTBOUND'] }), null);
    assert.strictEqual(esPymes('HOGAR'), false);
    assert.strictEqual(gestionRM(), null);
});

test('una observación de NUNCA o FRAUDE saca a la persona de la gestión, aunque sea de Pymes', () => {
    assert.strictEqual(gestionRM({ textos: ['NUNCA RED MAESTRA FRAUDE'] }), 'no_gestionable');
    assert.strictEqual(gestionRM({ textos: [null, 'No se puede ingresar nunca en SSFF'] }), 'no_gestionable');
    assert.strictEqual(gestionRM({ campanias: ['PYMES'], textos: ['fraude'] }), 'no_gestionable');
    assert.strictEqual(gestionRM({ textos: ['RETIRO', 'TIENE NOVEDAD EN SSFF'] }), null);
    assert.strictEqual(esNoGestionable(undefined, ''), false);
});
