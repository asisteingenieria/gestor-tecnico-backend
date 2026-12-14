const test = require('node:test');
const assert = require('node:assert/strict');
const XLSX = require('xlsx');
const p = require('../../utils/personalEquipo');

const fila = {
    id: 7, directo: 1, numero_identificacion: '9000000002', primer_nombre: 'ANA', primer_apellido: 'RUIZ',
    estado_contrato: 'activo', registrado_en: new Date('2026-12-10T02:00:00Z'), campania: 'T&T', area: 'Operaciones', cargo: 'AGENTE', centro_costo: 'CBAT OUTBOUND',
    centro_costo_codigo: '2411115', fecha_ingreso: new Date('2026-11-04T00:00:00Z'), jefe_area: 'KEVIN B',
    // datos que no deben salir aunque vinieran en la fila
    email: 'ana@x.com', telefono: '300', salario: 1500000, fecha_nacimiento: '1990-01-01', direccion: 'KR 1'
};

test('solo campos laborales: sin datos personales, salario ni retiro', () => {
    const e = p.empleadoPersonal(fila);
    for (const k of ['email', 'telefono', 'salario', 'fecha_nacimiento', 'direccion', 'fecha_retiro', 'motivo_retiro', 'tipo_retiro']) {
        assert.equal(k in e, false, k);
    }
    assert.equal(e.cedula, '9000000002');
    assert.equal(e.nombre, 'ANA RUIZ');
    assert.equal(e.estado, 'Activo');
    assert.equal(e.centro_costo, 'CBAT OUTBOUND');
    assert.equal(e.fecha_ingreso, '2026-11-04');
    assert.equal(e.directo, true);
    assert.equal(e.registrado_en, '2026-12-09'); // 9 p. m. de Bogotá sigue siendo el 9
});

test('encabezados sin columnas de retiro', () => {
    assert.equal(p.ENCABEZADOS[0], 'Fecha De Registro');
    assert.ok(p.ENCABEZADOS.includes('Nombre_Centro_Costo'));
    assert.ok(p.ENCABEZADOS.includes('Jefe de Área'));
    assert.equal(p.ENCABEZADOS.some((h) => /retiro/i.test(h)), false);
});

test('el libro trae la hoja Activos con los encabezados y una fila', () => {
    const libro = XLSX.read(p.libroPersonalEquipo([p.empleadoPersonal(fila)], '09/12/2026 10:00'));
    assert.deepEqual(libro.SheetNames, ['Activos', 'Retiros', 'Resumen']);
    const hoja = XLSX.utils.sheet_to_json(libro.Sheets.Activos, { header: 1 });
    assert.deepEqual(hoja[0], p.ENCABEZADOS);
    assert.equal(hoja.length, 2);
    assert.equal(hoja[1][1], '9000000002');
});

test('nombre del archivo', () => {
    assert.equal(p.nombreArchivo('2026-12-09'), 'personal_equipo_2026-12-09.xlsx');
});

test('Personal solo para jefes y directores, no para coordinadores', () => {
    const { veraPersonalEquipo } = require('../../domain/asistencia/vistaTodasCampanias');
    assert.equal(veraPersonalEquipo({ gestiona: true, cargo: 'JEFE DE OPERACIONES' }), true);
    assert.equal(veraPersonalEquipo({ gestiona: true, cargo: 'Director de Operaciones' }), true);
    assert.equal(veraPersonalEquipo({ gestiona: true, cargo: 'JEFE DE BACKOFFICE' }), true);
    assert.equal(veraPersonalEquipo({ gestiona: true, cargo: 'Coordinador' }), false);
    assert.equal(veraPersonalEquipo({ gestiona: true, cargo: 'COORDINADOR BACKOFFICE PE' }), false);
    assert.equal(veraPersonalEquipo({ gestiona: false, cargo: 'JEFE DE OPERACIONES' }), false);
});

test('retirados que tenía a cargo: hoja Retiros con fecha, tipo y registro del retiro, sin motivo (§133)', () => {
    const r = p.empleadoRetirado({ ...fila, estado_contrato: 'retirado', fecha_retiro: new Date('2026-11-30T00:00:00Z'),
        tipo_retiro: 'RENUNCIA', retiro_registrado_en: new Date('2026-12-01T22:00:00Z'), motivo_retiro: 'personal' });
    assert.equal(r.retirado, true);
    assert.equal(r.fecha_retiro, '2026-11-30');
    assert.equal(r.tipo_retiro, 'RENUNCIA');
    assert.equal(r.retiro_registrado_en, '2026-12-01');
    assert.equal('motivo_retiro' in r, false);
    assert.equal('email' in r, false);
    assert.ok(p.ENCABEZADOS_RETIRADOS.includes('Fecha De Retiro'));
    assert.equal(p.ENCABEZADOS_RETIRADOS.includes('Motivo De Retiro'), false);
    const libro = XLSX.read(p.libroPersonalEquipo([p.empleadoPersonal(fila)], 'hoy', undefined, [r]));
    const hoja = XLSX.utils.sheet_to_json(libro.Sheets.Retiros, { header: 1 });
    assert.deepEqual(hoja[0], p.ENCABEZADOS_RETIRADOS);
    assert.equal(hoja.length, 2);
    const resumen = XLSX.utils.sheet_to_json(libro.Sheets.Resumen, { header: 1 });
    assert.deepEqual(resumen.slice(0, 2), [['Activos', 1], ['Retirados', 1]]);
});
