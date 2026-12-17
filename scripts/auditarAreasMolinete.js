/**
 * ¿Quién marca por biométrico pero está en ZKBio en un área que el Gestor no lee? (asistencia.md §149.1). Solo lee.
 *
 * 1. En la base del molinete (ZKBio), exportar con encabezado (CSV o tabuladores):
 *
 *   SELECT last_name AS cedula, dept_name AS departamento, COUNT(*) AS marcaciones,
 *          COUNT(DISTINCT event_time::date) AS dias, to_char(MAX(event_time), 'YYYY-MM-DD HH24:MI') AS ultima
 *     FROM acc_transaction
 *    WHERE event_no = 0 AND event_time >= current_date - 30
 *    GROUP BY last_name, dept_name
 *    ORDER BY dept_name, last_name;
 *
 * 2. node scripts/auditarAreasMolinete.js --archivo=areas.csv
 *
 * Lista a quien tiene ficha activa, marca por biométrico (staff, Pymes, backoffice…) y tiene marcaciones en un área
 * que no se lee: sale "No ha llegado". Arreglo: moverlo de área en ZKBio, o sumar el área a
 * molinete_departamentos_por_persona (§149), y recuperar lo marcado con recuperarMarcacionesMolinete.js --retroactivo.
 */
require('dotenv').config({ quiet: true });
const fs = require('fs');
const { auditarAreas } = require('../services/asistencia/molineteAuditoriaService');

const COLUMNAS = ['cedula', 'departamento', 'marcaciones', 'dias', 'ultima'];
const limpiar = (v) => String(v ?? '').trim().replace(/^"(.*)"$/, '$1').trim();

function leerArchivo(ruta) {
    const lineas = fs.readFileSync(ruta, 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/).filter((l) => l.trim());
    if (lineas.length < 2) throw new Error('El archivo no tiene filas (¿falta el encabezado?)');
    const separador = ['\t', ';', ','].find((s) => lineas[0].includes(s));
    if (!separador) throw new Error('No se reconoce el separador del encabezado');
    const encabezado = lineas[0].split(separador).map((c) => limpiar(c).toLowerCase());
    const faltan = COLUMNAS.filter((c) => !encabezado.includes(c));
    if (faltan.length) throw new Error(`Faltan columnas: ${faltan.join(', ')}`);
    return lineas.slice(1).map((linea) => {
        const v = linea.split(separador);
        return Object.fromEntries(COLUMNAS.map((c) => [c, limpiar(v[encabezado.indexOf(c)]) || null]));
    });
}

async function main() {
    const arg = process.argv.find((a) => a.startsWith('--archivo='));
    if (!arg) throw new Error('Falta --archivo=areas.csv');
    const { perdidas, areasNoLeidas, sinFicha } = await auditarAreas(leerArchivo(arg.slice(10)));
    console.log('Áreas que no se leen (cédulas con marcaciones):', areasNoLeidas);
    console.log(`Sin ficha activa (visitantes, retirados o cédula mal escrita en ZKBio): ${sinFicha}`);
    console.log(`\nMarcan por biométrico y el Gestor NO las lee: ${perdidas.length}`);
    for (const p of perdidas) {
        console.log(`  ${p.area} · ${p.cedula} · ${p.nombre} · ${p.cargo ?? '-'} · ${p.centro_costo ?? '-'}`
            + ` · ${p.marcaciones} marcaciones en ${p.dias} días, última ${p.ultima}`);
    }
}

main().then(() => process.exit(0)).catch((e) => { console.error(e.message); process.exit(1); });
