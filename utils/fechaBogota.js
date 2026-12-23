// Colombia es UTC-5 todo el año, sin horario de verano.
const OFFSET_BOGOTA_MINUTOS = 5 * 60;

function normalizarFecha(fecha) {
    return fecha instanceof Date ? fecha.toISOString().slice(0, 10) : fecha;
}

// Fecha laboral (America/Bogota) correspondiente a un instante UTC. Nunca usar CURDATE().
function fechaLaboral(instante) {
    const desplazado = new Date(instante.getTime() - OFFSET_BOGOTA_MINUTOS * 60 * 1000);
    const anio = desplazado.getUTCFullYear();
    const mes = String(desplazado.getUTCMonth() + 1).padStart(2, '0');
    const dia = String(desplazado.getUTCDate()).padStart(2, '0');
    return `${anio}-${mes}-${dia}`;
}

// Combina una fecha (DATE) con una hora local de Bogotá (TIME) en el instante UTC comparable.
function combinarFechaHora(fecha, hora) {
    const comoSiFueraUTC = new Date(`${normalizarFecha(fecha)}T${hora}Z`);
    return new Date(comoSiFueraUTC.getTime() + OFFSET_BOGOTA_MINUTOS * 60 * 1000);
}

// Suma (o resta) días a una fecha 'YYYY-MM-DD', sin zona horaria de por medio.
function sumarDias(fecha, dias) {
    const d = new Date(`${normalizarFecha(fecha)}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + dias);
    return d.toISOString().slice(0, 10);
}

// Primer y último día de un mes 'YYYY-MM'.
function rangoDelMes(periodo) {
    const [anio, mes] = periodo.split('-').map(Number);
    const ultimo = new Date(Date.UTC(anio, mes, 0)).getUTCDate();
    return { desde: `${periodo}-01`, hasta: `${periodo}-${String(ultimo).padStart(2, '0')}` };
}

// Semanas completas de calendario (lunes a domingo) que cubren el rango: el lunes de la semana de `desde` y el
// domingo de la de `hasta`. El histórico cuenta así la semana que cruza de mes (asistencia.md §105).
function semanaCompleta(desde, hasta) {
    const diaSemana = (f) => new Date(`${normalizarFecha(f)}T00:00:00Z`).getUTCDay(); // 0 domingo … 6 sábado
    return {
        lunes: sumarDias(desde, -((diaSemana(desde) + 6) % 7)),
        domingo: sumarDias(hasta, (7 - diaSemana(hasta)) % 7)
    };
}

// Mes 'YYYY-MM' desplazado `n` meses (negativo hacia atrás).
function sumarMeses(periodo, n) {
    const [anio, mes] = periodo.split('-').map(Number);
    const d = new Date(Date.UTC(anio, mes - 1 + n, 1));
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

// Los `cantidad` meses que terminan en `periodo`, del más antiguo al más reciente.
function periodosHasta(periodo, cantidad) {
    return Array.from({ length: cantidad }, (_, i) => sumarMeses(periodo, i - cantidad + 1));
}

// 'YYYY-MM-DD HH:MM:SS[.mmm]' en hora de Bogotá, sin zona (como guardan sus fechas otros sistemas,
// p. ej. el molinete) → instante UTC. null si el texto no tiene esa forma.
function textoBogotaAInstante(texto) {
    const m = typeof texto === 'string' && texto.trim().match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?)$/);
    if (!m) return null;
    const instante = combinarFechaHora(m[1], m[2]);
    return Number.isNaN(instante.getTime()) ? null : instante;
}

// Instante UTC → 'YYYY-MM-DD HH:MM:SS.mmm' en hora de Bogotá, sin zona (el inverso del anterior).
function instanteATextoBogota(instante) {
    const desplazado = new Date(instante.getTime() - OFFSET_BOGOTA_MINUTOS * 60 * 1000);
    return desplazado.toISOString().replace('T', ' ').replace('Z', '');
}

// Minutos desde la medianoche (hora de Bogotá) de `fecha` hasta un instante UTC; puede pasar de 1440 o ser negativo.
function minutosDesdeMedianoche(instante, fecha) {
    if (!instante) return null;
    return Math.floor((new Date(instante).getTime() - combinarFechaHora(fecha, '00:00:00').getTime()) / 60000);
}

module.exports = {
    fechaLaboral, combinarFechaHora, sumarDias, rangoDelMes, semanaCompleta, normalizarFecha, sumarMeses, periodosHasta,
    textoBogotaAInstante, instanteATextoBogota, minutosDesdeMedianoche
};
