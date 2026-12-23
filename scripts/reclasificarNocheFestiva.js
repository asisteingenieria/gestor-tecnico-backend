/**
 * §173 (asistencia.md): las horas extra solicitadas antes de desplegar la regla, de domingo o festivo y con noche, quedaron
 * con esa noche como extra dominical diurna (HED-F, 215 %). Este script pasa esa parte a extra nocturna dominical (HEN-F,
 * 265 %) desde el parámetro recargo_nocturno_desde. Solo mueve minutos de HED-F a HEN-F: no cambia el total ni lo que
 * ajustó el aprobador. Va después de la migración 132. Se puede correr más de una vez: lo ya movido no se vuelve a mover.
 *
 *   node scripts/reclasificarNocheFestiva.js            # solo muestra qué cambiaría
 *   node scripts/reclasificarNocheFestiva.js --aplicar
 */
const db = require('../config/db');
const parametroRepo = require('../repositories/asistencia/parametroRepository');
const horaExtraService = require('../services/asistencia/horaExtraService');

(async () => {
    const aplicar = process.argv.includes('--aplicar');
    const desde = String((await parametroRepo.obtener()).recargo_nocturno_desde ?? '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(desde)) {
        console.error('Falta el parámetro recargo_nocturno_desde: corre primero la migración 132.');
        process.exit(1);
    }
    const cambios = await horaExtraService.reclasificarNocheFestiva({ desde, aplicar });
    const texto = (ts) => ts.map((t) => `${t.clase} ${t.minutos} min`).join(', ');
    for (const c of cambios) {
        console.log(`#${c.idhora_extra} ${c.fecha} ${c.hora_inicio}-${c.hora_fin} (${c.estado}): ${texto(c.antes)}  →  ${texto(c.despues)}`);
    }
    console.log(`${cambios.length} horas extra ${aplicar ? 'reclasificadas' : 'por reclasificar (corre con --aplicar)'} desde ${desde}.`);
    await db.end();
})().catch((e) => {
    console.error(e);
    process.exit(1);
});
