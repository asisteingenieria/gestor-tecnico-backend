/**
 * Logeo de la intranet de los días en casa (asistencia.md §163). Tecnología y otro staff que se mide por el molinete
 * trabajan algunos días desde la casa (los sábados) y se loguean en la intranet, no en el molinete: el Gestor no
 * recibe nada y el día queda como ausencia. Se exporta el logeo de la intranet y se carga con
 * scripts/cargarLogeoIntranet.js.
 *
 * Puro: lee las filas del Excel y arma, por persona y día, la entrada (primer inicio de sesión) y la salida (último
 * fin). Una sesión sin fin (hora_finish 00:00:00, sesión abierta) no da salida: la pone el script a la hora
 * programada. Sin E/S.
 */

const COLUMNAS = {
    id: ['id_log'],
    cedula: ['id_user', 'cedula', 'identificacion'],
    nombre: ['nombre_user', 'nombre'],
    fecha: ['fecha'],
    inicio: ['hora_start', 'hora_inicio'],
    fin: ['hora_finish', 'hora_fin'],
    ip: ['ip_privada', 'ip']
};
const SIN_FIN = '00:00:00';

const normalizarEncabezado = (t) => String(t ?? '').trim().toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, '_');
const texto = (v) => (v === null || v === undefined ? '' : String(v).trim());

/** 'H:MM' o 'HH:MM:SS' (o fracción de día de Excel) → 'HH:MM:SS', o null. */
function hora(valor) {
    if (typeof valor === 'number' && valor >= 0 && valor < 1) {
        const s = Math.round(valor * 86400);
        return [Math.floor(s / 3600), Math.floor((s % 3600) / 60), s % 60].map((n) => String(n).padStart(2, '0')).join(':');
    }
    const m = texto(valor).match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
    if (!m || Number(m[1]) > 23 || Number(m[2]) > 59 || Number(m[3] ?? 0) > 59) return null;
    return `${m[1].padStart(2, '0')}:${m[2]}:${m[3] ?? '00'}`;
}

/** 'AAAA-MM-DD', 'DD/MM/AAAA' o serial de Excel → 'AAAA-MM-DD', o null. */
function fecha(valor) {
    if (typeof valor === 'number') return new Date(Math.round((valor - 25569) * 86400000)).toISOString().slice(0, 10);
    const t = texto(valor);
    let m = t.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (m) return `${m[1]}-${m[2]}-${m[3]}`;
    m = t.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
    if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
    return null;
}

/**
 * Filas del Excel (sheet_to_json con header: 1) → sesiones válidas y errores por fila.
 * @returns {{ sesiones: Array<{fila, id, cedula, nombre, fecha, inicio, fin, ip}>, errores: Array<{fila, motivo}>, error?: string }}
 */
function leerFilas(filas) {
    const [encabezados = [], ...datos] = filas;
    const nombres = encabezados.map(normalizarEncabezado);
    const indice = {};
    for (const [campo, opciones] of Object.entries(COLUMNAS)) indice[campo] = nombres.findIndex((n) => opciones.includes(n));
    for (const campo of ['cedula', 'fecha', 'inicio', 'fin']) {
        if (indice[campo] === -1) return { sesiones: [], errores: [], error: `Falta la columna ${COLUMNAS[campo][0]}` };
    }
    const valor = (fila, campo) => (indice[campo] === -1 ? null : fila[indice[campo]]);

    const sesiones = [];
    const errores = [];
    datos.forEach((f, i) => {
        if (!f || f.every((v) => texto(v) === '')) return;
        const numero = i + 2;
        const cedula = texto(valor(f, 'cedula')).replace(/[.\s-]/g, '');
        const dia = fecha(valor(f, 'fecha'));
        const inicio = hora(valor(f, 'inicio'));
        const finTexto = hora(valor(f, 'fin'));
        if (!cedula) return errores.push({ fila: numero, motivo: 'Sin cédula' });
        if (!dia) return errores.push({ fila: numero, motivo: 'Fecha no válida' });
        if (!inicio) return errores.push({ fila: numero, motivo: 'Hora de inicio no válida' });
        sesiones.push({
            fila: numero,
            id: texto(valor(f, 'id')) || null,
            cedula,
            nombre: texto(valor(f, 'nombre')).replace(/\s+/g, ' '),
            fecha: dia,
            inicio,
            // Sin fin o con 00:00:00 = la sesión quedó abierta.
            fin: finTexto && finTexto !== SIN_FIN ? finTexto : null,
            ip: texto(valor(f, 'ip')) || null
        });
    });
    return { sesiones, errores };
}

/**
 * Agrupa las sesiones por cédula y día: entrada = el primer inicio; salida = el último fin, o null si la última
 * sesión del día quedó abierta (o ninguna trae fin). Un fin anterior a su inicio (pasó la medianoche) se marca.
 */
function diasPorPersona(sesiones) {
    const grupos = new Map();
    for (const s of sesiones) {
        const clave = `${s.cedula}|${s.fecha}`;
        if (!grupos.has(clave)) grupos.set(clave, []);
        grupos.get(clave).push(s);
    }
    return [...grupos.values()].map((lista) => {
        const orden = [...lista].sort((a, b) => a.inicio.localeCompare(b.inicio));
        const ultima = orden[orden.length - 1];
        const fines = orden.filter((s) => s.fin).map((s) => s.fin).sort();
        const salida = ultima.fin ? fines[fines.length - 1] : null;
        return {
            cedula: orden[0].cedula,
            nombre: orden[0].nombre,
            fecha: orden[0].fecha,
            entrada: orden[0].inicio,
            salida,
            salida_pasa_medianoche: Boolean(salida && salida < orden[0].inicio),
            sesion_abierta: !ultima.fin,
            filas: orden.map((s) => s.fila),
            ids: orden.map((s) => s.id).filter(Boolean),
            ips: [...new Set(orden.map((s) => s.ip).filter(Boolean))]
        };
    }).sort((a, b) => a.fecha.localeCompare(b.fecha) || a.nombre.localeCompare(b.nombre));
}

/** Nota de la marcación: de qué logeo salió. */
function nota(dia) {
    const partes = ['Intranet (trabajo en casa)'];
    if (dia.ids.length) partes.push(`log ${dia.ids.join(', ')}`);
    if (dia.ips.length) partes.push(`IP ${dia.ips.join(', ')}`);
    return partes.join(' · ').slice(0, 255);
}

module.exports = { leerFilas, diasPorPersona, nota, hora, fecha };
