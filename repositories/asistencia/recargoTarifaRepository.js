const db = require('../../config/db');

// Tarifas de recargos y horas extra con vigencia (migración 128, asistencia.md §169). Son pocas filas
// (una por cambio de ley): se traen todas y el dominio elige la vigente en cada fecha.

async function todas(conn = db) {
    const [filas] = await conn.query(
        `SELECT DATE_FORMAT(vigente_desde, '%Y-%m-%d') AS vigente_desde, horas_mes,
                pct_recargo_nocturno, pct_extra_diurna, pct_extra_nocturna, pct_dominical, festivo_paga_hora, domingo_paga_hora
           FROM recargo_tarifa
          ORDER BY vigente_desde`
    );
    return filas.map((f) => ({
        vigente_desde: f.vigente_desde,
        horas_mes: Number(f.horas_mes),
        pct_recargo_nocturno: Number(f.pct_recargo_nocturno),
        pct_extra_diurna: Number(f.pct_extra_diurna),
        pct_extra_nocturna: Number(f.pct_extra_nocturna),
        pct_dominical: Number(f.pct_dominical),
        festivo_paga_hora: Number(f.festivo_paga_hora),
        domingo_paga_hora: Number(f.domingo_paga_hora)
    }));
}

module.exports = { todas };
