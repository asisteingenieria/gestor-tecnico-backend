/**
 * Recupera marcaciones del molinete que el Gestor no leyó porque la persona está en ZKBio en un área
 * que no se lee (SERVGENERALES, AGENTES CLARO…), asistencia.md §112. Cada fila pasa por el mismo
 * procesar() del intermediario: entrada = primera marcación, cruces y salida con las mismas reglas.
 * Idempotente: una fila ya copiada da "duplicado".
 *
 * El archivo es la exportación (CSV o separado por tabuladores, con encabezado) de esta consulta en
 * la base del molinete, ajustando cédulas y fecha:
 *
 *   SELECT unique_key, pin, last_name AS cedula, dept_name AS departamento, reader_name AS lector,
 *          to_char(event_time, 'YYYY-MM-DD HH24:MI:SS') AS event_time,
 *          to_char(create_time, 'YYYY-MM-DD HH24:MI:SS.MS') AS create_time
 *     FROM acc_transaction
 *    WHERE event_no = 0
 *      AND last_name IN ('53093366', '1013676657')
 *      AND event_time >= '2026-12-04' AND event_time < '2026-12-05'
 *    ORDER BY event_time;
 *
 *   node scripts/recuperarMarcacionesMolinete.js --archivo=marcaciones.csv            simula
 *   node scripts/recuperarMarcacionesMolinete.js --archivo=marcaciones.csv --aplicar  guarda
 *
 * Se corre el mismo día, antes del cierre nocturno: con la jornada cerrada las marcaciones se ignoran.
 *
 * Días pasados (§134, Pymes): con --retroactivo cada marcación se evalúa a su propia hora (sin el límite de
 * atraso), la copia que quedó ignorada como agente (no_staff) se vuelve a procesar, las ausencias del cierre
 * toman la entrada y al final cada día pasado se cierra con la salida en la última marcación. Solo para quien
 * ya marca por molinete según su ficha (staff o centro de costo de Pymes):
 *   node scripts/recuperarMarcacionesMolinete.js --archivo=pymes.csv --retroactivo [--aplicar]
 *
 * Agentes (§154): quien según su ficha marca por AsisLock (agente, asesor) solo queda con la marcación
 * informativa, con su ficha y sin jornada, como en la lectura en vivo (§137); nunca le abre ni le cierra la jornada.
 *
 * Backoffice (§139): pasó a medirse solo por el biométrico. Sus marcaciones que quedaron guardadas como de agente
 * (desde el 2026-12-04, cuando se empezaron a copiar las áreas de agentes) se rehacen sin archivo, en retroactivo:
 *   node scripts/recuperarMarcacionesMolinete.js --backoffice-guardadas [--aplicar]
 *
 * Coordinadores (§156): igual que el backoffice; la misma opción trae a los dos (lo ya registrado sale duplicado):
 *   node scripts/recuperarMarcacionesMolinete.js --coordinadores-guardadas [--aplicar]
 */
require('dotenv').config({ quiet: true });
const fs = require('fs');
const molineteService = require('../services/asistencia/molineteService');

const COLUMNAS = ['unique_key', 'pin', 'cedula', 'departamento', 'lector', 'event_time', 'create_time'];

function leerArgumento(nombre) {
    const arg = process.argv.find((a) => a.startsWith(`--${nombre}=`));
    return arg ? arg.slice(nombre.length + 3) : null;
}

const limpiar = (v) => String(v ?? '').trim().replace(/^"(.*)"$/, '$1').trim();

/** Texto con encabezado → filas. Separador: tabulador, punto y coma o coma (el del encabezado). */
function leerArchivo(ruta) {
    const lineas = fs.readFileSync(ruta, 'utf8').replace(/^﻿/, '').split(/\r?\n/).filter((l) => l.trim());
    if (lineas.length < 2) throw new Error('El archivo no tiene filas (¿falta el encabezado?)');
    const separador = ['\t', ';', ','].find((s) => lineas[0].includes(s));
    if (!separador) throw new Error('No se reconoce el separador del encabezado');
    const encabezado = lineas[0].split(separador).map((c) => limpiar(c).toLowerCase());
    const faltan = COLUMNAS.filter((c) => !encabezado.includes(c));
    if (faltan.length) throw new Error(`Faltan columnas: ${faltan.join(', ')}`);
    return lineas.slice(1).map((linea) => {
        const valores = linea.split(separador);
        return Object.fromEntries(COLUMNAS.map((c) => [c, limpiar(valores[encabezado.indexOf(c)]) || null]));
    });
}

const FORMATO = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/;

async function main() {
    const aplicar = process.argv.includes('--aplicar');
    const backoffice = process.argv.includes('--backoffice-guardadas') || process.argv.includes('--coordinadores-guardadas');
    const ruta = leerArgumento('archivo');
    if (!ruta && !backoffice) throw new Error('Falta --archivo=ruta.csv (o --coordinadores-guardadas)');
    const retroactivo = backoffice || process.argv.includes('--retroactivo');
    const marcaciones = backoffice ? await molineteService.marcacionesGuardadasSoloBiometrico() : leerArchivo(ruta);
    const malas = marcaciones.filter((m) => !m.unique_key || !FORMATO.test(m.event_time || '') || !FORMATO.test(m.create_time || ''));
    if (malas.length) throw new Error(`${malas.length} fila(s) sin unique_key o con fechas que no son AAAA-MM-DD HH:MM:SS (la primera: ${JSON.stringify(malas[0])})`);

    const salida = await molineteService.recuperarMarcaciones({ marcaciones, aplicar, retroactivo });
    console.log(`${aplicar ? 'APLICANDO' : 'SIMULACIÓN (agrega --aplicar para guardar)'} · ${salida.length} marcación(es)`);
    const conteo = {};
    for (const r of salida) {
        const f = r.fila;
        const base = `  ${f.event_time} · ${f.cedula} · ${f.departamento ?? '-'} · ${f.lector ?? '-'}`;
        let estado;
        let clave;
        if (aplicar) {
            estado = `${r.resultado}${r.accion ? ` (${r.accion})` : ''}${r.motivo ? ` [${r.motivo}]` : ''}`;
            clave = estado;
        } else if (r.ya_copiada) {
            estado = clave = 'ya copiada';
        } else if (r.agente) {
            estado = `informativa en la ficha ${r.fichas[0]} (usa AsisLock: no toca su jornada)`;
            clave = 'informativa (agente)';
        } else if (r.fichas.length === 1) {
            estado = `por registrar en la ficha ${r.fichas[0]}`;
            clave = 'por registrar';
        } else {
            estado = clave = r.fichas.length === 0 ? 'SIN FICHA con esa cédula' : 'CÉDULA AMBIGUA';
        }
        conteo[clave] = (conteo[clave] || 0) + 1;
        console.log(`${base} → ${estado}`);
    }
    console.log('Resumen:', conteo);
    for (const d of salida.diasCerrados || []) console.log(`  día cerrado: ficha ${d.users_company_id} · ${d.fecha} → ${d.estado}`);
}

// Sale con process.exit, como recuperarRechazadosAsislock.js: cada evento lanza el aviso en vivo sin
// esperarlo y cerrar el pool antes lo haría fallar.
main()
    .then(() => process.exit(0))
    .catch((error) => {
        console.error('Error:', error.message);
        process.exit(1);
    });
