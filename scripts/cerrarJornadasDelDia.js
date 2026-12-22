/**
 * Cierre nocturno de asistencia (asistencia.md §10): cierra con una salida de origen='sistema'
 * las jornadas del día que quedaron sin marcar salida, y crea jornadas 'ausente' para quienes
 * tenían horario asignado y nunca marcaron entrada. Pensado para correr por cron a las 23:30
 * hora Bogotá (04:30 UTC). No reimplementa nada: delega todo en cierreService. Recorre los empleados activos y,
 * además, a quien no está activo pero dejó la jornada del día abierta (retirado después de marcar entrada, §131):
 * a ese solo se le cierra la jornada, nunca se le crea ausencia.
 *
 *   node scripts/cerrarJornadasDelDia.js
 *
 * Un día que ya pasó (p. ej. después de cargar tarde su malla, asistencia.md §77): crea las ausencias de quien tenía
 * turno y no se logueó, y cierra a la hora de salida programada las que quedaron abiertas. Solo días anteriores a hoy.
 *   node scripts/cerrarJornadasDelDia.js --fecha=2026-11-21
 */
const db = require('../config/db');
const cierreService = require('../services/asistencia/cierreService');
const jornadaRepo = require('../repositories/asistencia/jornadaRepository');
const { fechaLaboral } = require('../utils/fechaBogota');

async function empleadosActivos() {
    const [filas] = await db.query(
        `SELECT DISTINCT uc.id
         FROM users_company uc
         JOIN contrato c ON c.users_company_id = uc.id
         JOIN estado_contrato ec ON ec.idestado_contrato = c.estado_contrato_idestado_contrato
         WHERE ec.nombre IN ('activo', 'periodo_prueba', 'inhabilitado')`
    );
    return filas.map((f) => f.id);
}

(async () => {
    try {
        const ahora = new Date();
        const hoy = fechaLaboral(ahora);
        const argFecha = process.argv.find((a) => a.startsWith('--fecha='));
        const fecha = argFecha ? argFecha.slice('--fecha='.length) : hoy;
        if (argFecha && !(/^\d{4}-\d{2}-\d{2}$/.test(fecha) && fecha < hoy)) {
            throw new Error(`--fecha debe ser un día anterior a hoy (${hoy}) con formato AAAA-MM-DD`);
        }
        const activos = await empleadosActivos();
        // Quien ya no está activo pero dejó la jornada abierta (se retiró después de marcar entrada) también se
        // cierra. A él no se le crea ausencia: normalizarJornada solo crea una cuando no hay jornada (§131).
        const abiertas = await jornadaRepo.findAbiertasDelDia(fecha);
        const setActivos = new Set(activos);
        const noActivosAbiertos = abiertas.filter((id) => !setActivos.has(id));
        const empleados = [...activos, ...noActivosAbiertos];

        console.log(`Cerrando jornadas de ${fecha} para ${activos.length} empleados activos`
            + ` y ${noActivosAbiertos.length} no activo(s) con la jornada abierta...`);

        let cerradas = 0;
        let ausentes = 0;
        for (const usersCompanyId of empleados) {
            const resultado = await cierreService.normalizarJornada(usersCompanyId, fecha, ahora);
            if (!resultado) continue;
            if (resultado.estado === 'ausente') ausentes += 1;
            else cerradas += 1;
        }

        console.log(`Listo: ${cerradas} jornada(s) cerrada(s) automáticamente, ${ausentes} marcada(s) ausente.`);
        process.exit(0);
    } catch (error) {
        console.error('Error en el cierre nocturno de asistencia:', error.message);
        process.exit(1);
    }
})();
