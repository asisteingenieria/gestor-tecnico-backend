/**
 * Revisión de solo lectura del cumplimiento de las horas extra de un mes (asistencia.md §113.1): cuántas hay en
 * cada estado y el detalle de las no cumplidas y de las que siguen por cumplir con la franja ya pasada. No escribe
 * nada; sirve para ver en producción cómo quedan las horas extra ya aprobadas antes o después de desplegar.
 *
 *   node scripts/revisarCumplimientoHorasExtra.js --periodo=2026-11
 *   node scripts/revisarCumplimientoHorasExtra.js --periodo=2026-11 --campania=12
 */
require('dotenv').config({ quiet: true });
const reporteHorasExtraService = require('../services/asistencia/reporteHorasExtraService');
const { rangoDelMes } = require('../utils/fechaBogota');

function leerArgumento(nombre) {
    const arg = process.argv.find((a) => a.startsWith(`--${nombre}=`));
    return arg ? arg.slice(nombre.length + 3) : null;
}

const horas = (minutos) => Math.round(((Number(minutos) || 0) / 60) * 100) / 100;

const ETIQUETA = {
    pendiente: 'Pendiente por aprobar',
    por_cumplir: 'Aprobada por cumplir',
    cumplida: 'Cumplida (cumplió, parcial o sin franja)',
    no_cumplida: 'No cumplida',
    rechazada: 'Rechazada',
    cancelada: 'Cancelada'
};

async function main() {
    const periodo = leerArgumento('periodo');
    if (!/^\d{4}-\d{2}$/.test(periodo || '')) throw new Error('Falta --periodo=AAAA-MM');
    const campania = leerArgumento('campania');
    const { desde, hasta } = rangoDelMes(periodo);
    const auditoria = await reporteHorasExtraService.auditoriaDelMes({ campaniaId: campania ? Number(campania) : null, desde, hasta });

    console.log(`Horas extra de ${periodo}${campania ? ` (campaña ${campania})` : ''}: ${auditoria.length}`);
    for (const [categoria, etiqueta] of Object.entries(ETIQUETA)) {
        const de = auditoria.filter((h) => h.categoria === categoria);
        if (de.length === 0) continue;
        const aprobadas = de.reduce((acc, h) => acc + h.minutos_aprobados, 0);
        const cumplidas = de.reduce((acc, h) => acc + h.minutos_cumplidos, 0);
        console.log(`  ${etiqueta}: ${de.length} · aprobadas ${horas(aprobadas)} h · cumplidas ${horas(cumplidas)} h`);
    }

    const detalle = (titulo, filas) => {
        if (filas.length === 0) return;
        console.log(`\n${titulo} (${filas.length}):`);
        for (const h of filas) {
            const franja = h.hora_inicio && h.hora_fin ? `${h.hora_inicio}-${h.hora_fin}` : 'sin franja';
            const registro = h.ultimo_registro ? `último registro ${h.ultimo_registro}` : 'sin registros ese día';
            const cumplido = h.estado_cumplimiento === 'parcial' ? ` · ${horas(h.minutos_cumplidos)} de ${horas(h.minutos_aprobados)} h` : '';
            console.log(`  ${h.fecha} ${franja} · ${h.documento} ${h.nombre} · ${h.campania ?? '-'}${cumplido} · ${registro}`);
        }
    };
    detalle('No cumplidas', auditoria.filter((h) => h.categoria === 'no_cumplida'));
    detalle('Parciales', auditoria.filter((h) => h.estado_cumplimiento === 'parcial'));
    detalle('Por cumplir', auditoria.filter((h) => h.categoria === 'por_cumplir'));
}

main()
    .then(() => process.exit(0))
    .catch((error) => {
        console.error('Error:', error.message);
        process.exit(1);
    });
