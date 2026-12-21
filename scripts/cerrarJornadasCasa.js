/**
 * Cierra las jornadas de los días en casa que se abrieron en el portal y quedaron sin salida (asistencia.md §164).
 * Media hora después de la salida programada (parámetro `marcaje_portal_cierre_min`), la salida queda a la hora
 * programada con origen 'sistema', igual que el cierre del día (cierreService.normalizarJornada): alerta "no marcó
 * salida" y cerrada automáticamente. Mira hoy y ayer (turnos que pasan la medianoche).
 *
 * Cron cada 15 minutos (UTC): `*\/15 * * * * cd /root/gestor-tecnico-backend && node scripts/cerrarJornadasCasa.js`
 *   node scripts/cerrarJornadasCasa.js            # cierra
 *   node scripts/cerrarJornadasCasa.js --simular  # solo dice qué cerraría
 */
require('dotenv').config();
const db = require('../config/db');
const horarioRepo = require('../repositories/asistencia/horarioAsignadoRepository');
const parametroRepo = require('../repositories/asistencia/parametroRepository');
const { normalizarJornada } = require('../services/asistencia/cierreService');
const marcajeCasa = require('../domain/asistencia/marcajeCasa');
const { fechaLaboral, sumarDias } = require('../utils/fechaBogota');

const simular = process.argv.includes('--simular');

async function main() {
    const ahora = new Date();
    const hoy = fechaLaboral(ahora);
    const params = await parametroRepo.obtener();
    const minutosCierre = Number(params.marcaje_portal_cierre_min) || 30;

    // Jornadas abiertas de hoy y ayer cuya entrada se marcó en el portal.
    const [abiertas] = await db.query(
        `SELECT j.idjornada, j.users_company_id, DATE_FORMAT(j.fecha, '%Y-%m-%d') AS fecha
           FROM jornada j
          WHERE j.estado IN ('en_curso', 'en_pausa') AND j.fecha IN (?, ?)
            AND EXISTS (SELECT 1 FROM jornada_evento e
                         WHERE e.jornada_id = j.idjornada AND e.tipo = 'entrada' AND e.origen = 'empleado')`,
        [sumarDias(hoy, -1), hoy]
    );

    let cerradas = 0;
    for (const j of abiertas) {
        const horario = await horarioRepo.findByEmpleadoYFecha(j.users_company_id, j.fecha);
        if (!marcajeCasa.debeCerrarse({ horario, fecha: j.fecha, ahora, minutosCierre })) continue;
        if (simular) {
            console.log(`cerraría ficha ${j.users_company_id} · ${j.fecha} · salida ${String(horario.hora_salida).slice(0, 5)}`);
            continue;
        }
        const conn = await db.getConnection();
        try {
            await conn.beginTransaction();
            const r = await normalizarJornada(j.users_company_id, j.fecha, ahora, conn);
            await conn.commit();
            cerradas += 1;
            console.log(`${new Date().toISOString()} cerrada ficha ${j.users_company_id} · ${j.fecha} → ${r?.estado ?? 'sin cambios'}`);
        } catch (e) {
            await conn.rollback();
            console.error(`Error cerrando la jornada ${j.idjornada}:`, e.message);
        } finally {
            conn.release();
        }
    }
    if (cerradas || simular) console.log(`${abiertas.length} abiertas en el portal · ${cerradas} cerradas`);
}

main()
    .catch((e) => { console.error(e); process.exitCode = 1; })
    .finally(() => db.end());
