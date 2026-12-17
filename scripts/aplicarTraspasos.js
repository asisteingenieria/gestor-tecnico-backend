/**
 * Pasa a la ficha los traspasos cuya fecha de inicio llegó y devuelve a lo anterior los encargos y trabajos en casa
 * que terminaron (claude/modulo recursoshumanos.md §79, migración 124). Los que ya llegaron se aplican al guardarlos;
 * este proceso es para los de fecha futura. Idempotente: una segunda corrida no encuentra nada.
 *
 * Cron a las 00:10 hora Bogotá (05:10 UTC):  10 5 * * *  cd /root/gestor-tecnico-backend && node scripts/aplicarTraspasos.js
 *
 *   node scripts/aplicarTraspasos.js
 */
const db = require('../config/db');
const Traspaso = require('../models/Traspaso');
const { fechaLaboral } = require('../utils/fechaBogota');

(async () => {
    try {
        const hoy = fechaLaboral(new Date());
        const r = await Traspaso.aplicarPendientes(hoy);
        console.log(`[${new Date().toISOString()}] Traspasos del ${hoy}: ${r.aplicados} aplicado(s) a la ficha, ${r.revertidos} vuelto(s) a lo anterior, ${r.errores.length} con error.`);
        for (const e of r.errores) console.log(`  traspaso ${e.idtraspaso}: ${e.error}`);
        await db.end();
        process.exit(r.errores.length ? 1 : 0);
    } catch (error) {
        console.error('Error aplicando los traspasos:', error);
        process.exit(1);
    }
})();
