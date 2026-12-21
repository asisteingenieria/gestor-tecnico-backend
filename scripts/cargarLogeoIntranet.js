/**
 * Carga el logeo de la intranet de los días en casa como entrada y salida del día (asistencia.md §163).
 * Para Tecnología y otro staff que se mide por el molinete y trabaja algunos días desde la casa (los sábados): esos
 * días no pasan por el molinete y quedan como ausencia.
 *
 *   node scripts/cargarLogeoIntranet.js --excel "<ruta>/logeo_diciembre_2026.xlsx"            # simula
 *   node scripts/cargarLogeoIntranet.js --excel "<ruta>/logeo_diciembre_2026.xlsx" --aplicar
 *
 * Columnas: id_user (cédula), fecha, hora_start, hora_finish; opcionales id_log, nombre_user, ip_privada.
 * Por persona y día: entrada = primer inicio, salida = último fin (origen 'intranet', migración 125, con la nota del
 * log y la IP). Si la última sesión quedó abierta (00:00:00), la salida va a la hora de salida programada con origen
 * 'sistema', como el cierre del día, y queda la alerta "no marcó salida".
 * - Llena el día si no tiene jornada o si es una ausencia sin marcaciones, y lo recalcula.
 * - No toca un día que ya tiene marcaciones (molinete, AsisLock, portal…): lo reporta.
 * - Idempotente: un día ya cargado desde la intranet no se vuelve a cargar.
 * - No carga días de hoy en adelante.
 * El archivo lleva cédulas: no va al repo.
 */
require('dotenv').config();
const XLSX = require('xlsx');
const db = require('../config/db');
const jornadaRepo = require('../repositories/asistencia/jornadaRepository');
const eventoRepo = require('../repositories/asistencia/jornadaEventoRepository');
const horarioRepo = require('../repositories/asistencia/horarioAsignadoRepository');
const { fichasPorCedula } = require('../services/asistencia/fichaPorCedulaService');
const { calcularEstadoConDatos, construirTotales } = require('../services/asistencia/jornadaCalculo');
const logeo = require('../domain/asistencia/logeoIntranet');
const { fechaLaboral, combinarFechaHora, sumarDias } = require('../utils/fechaBogota');

const args = process.argv.slice(2);
const valor = (nombre) => { const i = args.indexOf(nombre); return i === -1 ? null : args[i + 1]; };
const rutaExcel = valor('--excel');
const aplicar = args.includes('--aplicar');

const horaTexto = (instante) => instante.toLocaleTimeString('es-CO', { timeZone: 'America/Bogota', hour12: false });

/** Instante de una hora del día; si queda antes de `despuesDe`, es del día siguiente (pasó la medianoche). */
function instante(fecha, hora, despuesDe = null) {
    const t = combinarFechaHora(fecha, hora);
    return despuesDe && t <= despuesDe ? combinarFechaHora(sumarDias(fecha, 1), hora) : t;
}

async function procesarDia(dia, hoy) {
    const base = `${dia.fecha} ${dia.nombre || dia.cedula}`;
    if (dia.fecha >= hoy) return { base, resultado: 'omitido', detalle: 'hoy o futuro: no se carga' };

    const fichas = await fichasPorCedula(dia.cedula);
    if (fichas.length !== 1) return { base, resultado: 'omitido', detalle: fichas.length ? 'cédula con más de una ficha' : 'sin ficha con esa cédula' };
    const usersCompanyId = fichas[0];

    const conn = await db.getConnection();
    try {
        await conn.beginTransaction();
        const horario = await horarioRepo.findByEmpleadoYFecha(usersCompanyId, dia.fecha, conn);
        let jornada = await jornadaRepo.findPorFecha(usersCompanyId, dia.fecha, conn);
        const eventos = jornada ? await eventoRepo.findByJornada(jornada.idjornada, conn) : [];
        if (eventos.some((e) => e.origen === 'intranet')) {
            await conn.rollback();
            return { base, resultado: 'ya_cargado', detalle: 'ya tiene la marcación de la intranet' };
        }
        if (eventos.length > 0) {
            await conn.rollback();
            const fuentes = [...new Set(eventos.map((e) => e.origen))].join(', ');
            return { base, resultado: 'omitido', detalle: `ya tiene marcaciones (${fuentes}, estado ${jornada.estado}): no se toca` };
        }

        const entrada = instante(dia.fecha, dia.entrada);
        const programada = horario && !horario.es_descanso ? instante(dia.fecha, horario.hora_salida, entrada) : null;
        const salida = dia.salida ? instante(dia.fecha, dia.salida, entrada) : programada;
        if (!salida) {
            await conn.rollback();
            return { base, resultado: 'omitido', detalle: 'la sesión quedó abierta y no tiene horario ese día para cerrarla' };
        }

        const accion = jornada ? `reemplaza la ${jornada.estado}` : 'crea la jornada';
        const detalle = `${accion}: entrada ${horaTexto(entrada)}, salida ${horaTexto(salida)}`
            + (dia.salida ? '' : ' (sesión abierta: a la hora programada)')
            + (horario ? (horario.es_descanso ? ' · era su día de descanso' : '') : ' · sin horario ese día');
        if (!aplicar) {
            await conn.rollback();
            return { base, resultado: 'se_cargaria', detalle };
        }

        if (!jornada) {
            const id = await jornadaRepo.crear({ usersCompanyId, fecha: dia.fecha, horarioAsignadoId: horario?.idhorario_asignado ?? null }, conn);
            jornada = { idjornada: id };
        } else if (!jornada.horario_asignado_id && horario) {
            await jornadaRepo.vincularHorario(jornada.idjornada, horario.idhorario_asignado, conn);
        }
        const nota = logeo.nota(dia);
        await eventoRepo.insertar({ jornadaId: jornada.idjornada, tipo: 'entrada', origen: 'intranet', nota, ocurridoEn: entrada }, conn);
        await eventoRepo.insertar({
            jornadaId: jornada.idjornada,
            tipo: 'salida',
            origen: dia.salida ? 'intranet' : 'sistema',
            nota: dia.salida ? nota : 'Intranet: la sesión quedó abierta; salida a la hora programada',
            ocurridoEn: salida
        }, conn);
        const { estadoCalculado, eventos: nuevos } = await calcularEstadoConDatos(usersCompanyId, dia.fecha, jornada.idjornada, salida, conn);
        await jornadaRepo.actualizarTotales(jornada.idjornada, construirTotales(estadoCalculado, nuevos), conn);
        if (!dia.salida) await jornadaRepo.marcarCerradaAutomaticamente(jornada.idjornada, conn);
        await conn.commit();
        return { base, resultado: 'cargado', detalle: `${detalle} → ${estadoCalculado.estado}` };
    } catch (e) {
        await conn.rollback();
        throw e;
    } finally {
        conn.release();
    }
}

async function main() {
    if (!rutaExcel) throw new Error('Uso: node scripts/cargarLogeoIntranet.js --excel <archivo.xlsx> [--aplicar]');
    const libro = XLSX.readFile(rutaExcel);
    const filas = XLSX.utils.sheet_to_json(libro.Sheets[libro.SheetNames[0]], { header: 1, raw: true, defval: null });
    const { sesiones, errores, error } = logeo.leerFilas(filas);
    if (error) throw new Error(error);

    const dias = logeo.diasPorPersona(sesiones);
    const hoy = fechaLaboral(new Date());
    console.log(`${aplicar ? 'APLICANDO' : 'SIMULACIÓN (agrega --aplicar para guardar)'} · ${sesiones.length} sesiones · ${dias.length} días de persona`);
    for (const e of errores) console.log(`  fila ${e.fila}: ${e.motivo}`);

    const resumen = {};
    for (const dia of dias) {
        const r = await procesarDia(dia, hoy);
        resumen[r.resultado] = (resumen[r.resultado] || 0) + 1;
        console.log(`  ${r.base} (filas ${dia.filas.join(', ')}) · ${r.resultado}: ${r.detalle}`);
    }
    console.log('Resumen:', resumen);
}

main()
    .catch((e) => { console.error(e.message || e); process.exitCode = 1; })
    .finally(() => db.end());
