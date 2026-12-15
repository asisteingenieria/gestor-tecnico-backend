/**
 * Aplica los cambios de coordinador programados cuya fecha ya llegó (asistencia.md §135, migración 121): les cambia el
 * jefe inmediato del contrato vigente. Los que ya no se pueden aplicar (retirado, RRHH le cambió el jefe, el
 * coordinador nuevo se retiró…) quedan descartados con la nota y se le avisa al jefe en la campana. No reimplementa
 * nada: delega en cambioCoordinadorService. Idempotente: una segunda corrida no encuentra nada.
 *
 * Cron a las 00:05 hora Bogotá (05:05 UTC):  5 5 * * *  cd /root/gestor-tecnico-backend && node scripts/aplicarCambiosCoordinador.js
 *
 *   node scripts/aplicarCambiosCoordinador.js
 */
const db = require('../config/db');
const cambioCoordinadorService = require('../services/asistencia/cambioCoordinadorService');

(async () => {
    try {
        const r = await cambioCoordinadorService.aplicarProgramados();
        console.log(`[${new Date().toISOString()}] Cambios de coordinador del ${r.hoy}: ${r.aplicados} aplicado(s), ${r.descartados} descartado(s).`);
        await db.end();
        process.exit(0);
    } catch (error) {
        console.error('Error aplicando los cambios de coordinador:', error);
        process.exit(1);
    }
})();
