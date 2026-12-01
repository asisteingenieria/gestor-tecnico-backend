/**
 * Corrige la hora de entrada de una jornada a una hora ANTERIOR a la registrada (asistencia.md §97).
 *
 * Caso: el molinete registró la primera marcación con una hora equivocada (8:20:36 en vez de 7:25:20) y después
 * la corrigieron en ZKBio con aprobación del jefe. El Gestor ya la había leído y no vuelve a leerla, así que la
 * jornada sigue arrancando a la hora vieja.
 *
 * `jornada_evento` es append-only: no se edita la entrada vieja. Se agrega una entrada de corrección
 * (origen 'director', con nota) a la hora correcta; el cálculo toma la entrada más temprana, así que la jornada,
 * la llegada tarde y el tiempo trabajado quedan con la hora corregida, y la trazabilidad muestra las dos con la nota.
 *
 *   node scripts/corregirEntradaJornada.js --jornada=7034 --hora=07:25:20 --nota="Molinete corregido en ZKBio, aprobado por el jefe de Tecnología"
 *   ... --aplicar      (sin --aplicar solo muestra qué haría)
 *
 * La hora es de Bogotá, del mismo día laboral de la jornada.
 */
require('dotenv').config({ quiet: true });
const db = require('../config/db');
const jornadaRepo = require('../repositories/asistencia/jornadaRepository');
const eventoRepo = require('../repositories/asistencia/jornadaEventoRepository');
const { calcularEstadoConDatos, construirTotales } = require('../services/asistencia/jornadaCalculo');
const { combinarFechaHora, instanteATextoBogota } = require('../utils/fechaBogota');

const arg = (nombre) => process.argv.find((a) => a.startsWith(`--${nombre}=`))?.slice(nombre.length + 3) ?? null;
const comoFecha = (v) => (v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10));
const resumen = (j) => `estado ${j.estado}, ${j.minutos_tarde ?? '-'} min tarde (${j.segundos_tarde ?? '-'} s), ${j.minutos_trabajados ?? '-'} min trabajados`;

async function main() {
    const jornadaId = Number(arg('jornada'));
    const hora = arg('hora');
    const nota = arg('nota');
    const aplicar = process.argv.includes('--aplicar');
    if (!jornadaId || !/^\d{2}:\d{2}(:\d{2})?$/.test(hora || '') || !nota) {
        throw new Error('Uso: --jornada=ID --hora=HH:MM:SS (Bogotá) --nota="motivo" [--aplicar]');
    }

    const conn = await db.getConnection();
    try {
        await conn.beginTransaction();
        const jornada = await jornadaRepo.findByIdParaActualizar(jornadaId, conn);
        if (!jornada) throw new Error(`No existe la jornada ${jornadaId}`);
        const fecha = comoFecha(jornada.fecha);
        const nueva = combinarFechaHora(fecha, hora.length === 5 ? `${hora}:00` : hora);

        const eventos = await eventoRepo.findByJornada(jornadaId, conn);
        const entrada = [...eventos].filter((e) => e.tipo === 'entrada').sort((a, b) => a.ocurrido_en - b.ocurrido_en)[0];
        if (entrada && entrada.ocurrido_en.getTime() === nueva.getTime()) {
            console.log(`Jornada ${jornadaId}: ya tiene la entrada a esa hora. No hay nada que corregir.`);
            await conn.rollback();
            return;
        }
        console.log(`Jornada ${jornadaId} · ficha ${jornada.users_company_id} · ${fecha}`);
        console.log(`  Entrada actual:  ${entrada ? `${instanteATextoBogota(entrada.ocurrido_en)} (origen ${entrada.origen})` : 'ninguna'}`);
        console.log(`  Entrada nueva:   ${instanteATextoBogota(nueva)}`);
        console.log(`  Antes:           ${resumen(jornada)}`);
        if (entrada && nueva >= entrada.ocurrido_en) {
            throw new Error('La hora nueva no es anterior a la entrada registrada: este script solo adelanta la entrada');
        }

        await eventoRepo.insertar({ jornadaId, tipo: 'entrada', origen: 'director', nota, ocurridoEn: nueva }, conn);
        const { estadoCalculado, eventos: todos } = await calcularEstadoConDatos(jornada.users_company_id, fecha, jornadaId, new Date(), conn);
        await jornadaRepo.actualizarTotales(jornadaId, construirTotales(estadoCalculado, todos), conn);
        const despues = await jornadaRepo.findByIdParaActualizar(jornadaId, conn);
        console.log(`  Después:         ${resumen(despues)}`);

        if (aplicar) {
            await conn.commit();
            console.log('Aplicado.');
        } else {
            await conn.rollback();
            console.log('Simulación: no se guardó nada. Repite con --aplicar.');
        }
    } catch (error) {
        await conn.rollback();
        throw error;
    } finally {
        conn.release();
    }
}

main()
    .catch((error) => { console.error('Error:', error.message); process.exitCode = 1; })
    .finally(() => db.end());
