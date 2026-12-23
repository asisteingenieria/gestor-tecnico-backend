/**
 * Vista de horas extra (asistencia.md §170): una sola vista para financiera, Workforce, director, jefe, coordinador y
 * empleado. El servicio arma una fila ("item") por cada hora extra del mes en cualquier estado y por cada domingo o
 * festivo de la malla; aquí se filtran, se suman por persona (con el dinero del reporte, §169) y se agrupan. Puro: sin
 * E/S; las fechas llegan como 'YYYY-MM-DD'.
 */
const reglas = require('./reporteHorasExtra');

const { CLASES } = reglas;

// Estados de la vista, en el orden de la franja de estados. "Parcial" se separa de "Cumplida" (las dos se pagan).
const ESTADOS_HORA_EXTRA = ['pendiente', 'por_cumplir', 'cumplida', 'parcial', 'no_cumplida', 'rechazada', 'cancelada'];
const ESTADOS_DOMINGO = ['domingo_cumplido', 'domingo_no_cumplido'];
// Recargo nocturno del turno ordinario (§173): un solo estado, el día con noche trabajada dentro del turno.
const ESTADO_TURNO = 'turno_nocturno';
const ESTADOS = [...ESTADOS_HORA_EXTRA, ...ESTADOS_DOMINGO, ESTADO_TURNO];
const AGRUPACIONES = ['campania', 'centro', 'cargo', 'jefe', 'empleado', 'dia'];
const TIPOS = ['solicitadas', 'malla', 'turno', 'todas'];
// Ya ocurridas: su base del cumplimiento es lo aprobado.
const OCURRIDAS = new Set(['cumplida', 'parcial', 'no_cumplida']);

/** Estado de la vista de una hora extra: el de la solicitud y, si está aprobada, el de su cumplimiento (§113). */
function estadoDeHoraExtra(estadoSolicitud, estadoCumplimiento = null) {
    if (estadoSolicitud !== 'aprobada') return estadoSolicitud;
    if (estadoCumplimiento === 'programada') return 'por_cumplir';
    if (estadoCumplimiento === 'no_cumplio') return 'no_cumplida';
    if (estadoCumplimiento === 'parcial') return 'parcial';
    return 'cumplida'; // cumplio y las viejas sin franja
}

/** Estado de la vista de un domingo o festivo de la malla (§125): cumplido si se paga algo. */
function estadoDeDomingo(estado) {
    return estado === 'cumplio' || estado === 'parcial' ? 'domingo_cumplido' : 'domingo_no_cumplido';
}

const normalizar = (t) => String(t ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
const sumaMinutos = (tramos) => (tramos || []).reduce((acc, t) => acc + (Number(t.minutos) || 0), 0);
const horas = (minutos) => reglas.horasDeMinutos(minutos);
const pct = (parte, todo) => (todo > 0 ? Math.round((parte / todo) * 1000) / 10 : null);

/**
 * ¿La fila pasa los filtros? `ficha` es la de la persona (ids de campaña, centro, cargo y su línea de mando).
 * `sinEstado` ignora el filtro de estado (para contar cuántas hay en cada estado con los demás filtros).
 * Los filtros de costo son por persona: se aplican después, con las filas ya sumadas.
 */
function pasaFiltros(item, ficha, f = {}, { sinEstado = false } = {}) {
    if (f.desde && item.fecha < f.desde) return false;
    if (f.hasta && item.fecha > f.hasta) return false;
    if (f.tipo === 'solicitadas' && item.tipo !== 'solicitada') return false;
    if (f.tipo === 'malla' && item.tipo !== 'malla') return false;
    if (f.tipo === 'turno' && item.tipo !== 'turno') return false;
    if (!sinEstado && f.estados?.length && !f.estados.includes(item.estado)) return false;
    const fi = ficha || {};
    if (f.campanias?.length && !f.campanias.includes(Number(fi.idcampania))) return false;
    if (f.centros?.length && !f.centros.includes(Number(fi.idcentro_costo))) return false;
    if (f.cargos?.length && !f.cargos.includes(Number(fi.idcargo))) return false;
    if (f.jefe && ![fi.jefe_inmediato_id, fi.jefe_area_id, fi.director_area_id].map(Number).includes(Number(f.jefe))) return false;
    if (f.clases?.length && !(item.tramos || []).some((t) => f.clases.includes(t.clase))) return false;
    if (f.q) {
        const q = normalizar(f.q);
        const doc = String(item.documento ?? fi.documento ?? '');
        if (!normalizar(fi.nombre ?? item.nombre).includes(q) && !doc.includes(q.replace(/\D/g, '') || '\u0000')) return false;
    }
    return true;
}

/**
 * Lo que cuenta una fila: lo pagado (solo de las clases del filtro), la base del cumplimiento (lo aprobado de las ya
 * ocurridas; lo programado del domingo) y lo que está por cumplir. Con filtro de clase la base se reparte en proporción
 * a los tramos de esas clases.
 */
function medidaDe(item, clases = null) {
    const pagados = clases?.length ? (item.pagados || []).filter((t) => clases.includes(t.clase)) : (item.pagados || []);
    const proporcion = clases?.length && sumaMinutos(item.tramos) > 0
        ? sumaMinutos((item.tramos || []).filter((t) => clases.includes(t.clase))) / sumaMinutos(item.tramos)
        : 1;
    let base = 0;
    if (item.tipo === 'malla' || item.tipo === 'turno') base = Number(item.minutos_programados) || 0;
    else if (OCURRIDAS.has(item.estado)) base = Number(item.minutos_aprobados) || 0;
    return {
        pagados,
        minutosPagados: sumaMinutos(pagados),
        base: Math.round(base * proporcion),
        porCumplir: item.estado === 'por_cumplir' ? Math.round((Number(item.minutos_aprobados) || 0) * proporcion) : 0
    };
}

const DATOS_FICHA = ['users_company_id', 'documento', 'nombre', 'idcampania', 'campania', 'idcentro_costo', 'centro_costo',
    'idcargo', 'cargo', 'jefe_inmediato_id', 'jefe_inmediato', 'jefe_area_id', 'jefe_area', 'director_area_id', 'director_area'];

/**
 * Una fila por persona con lo de sus `items`: horas por clase, total, dinero (§169, solo `conDinero`), aprobado,
 * cumplido, % de cumplimiento, por cumplir y pendientes. `fichas` = Map users_company_id → ficha.
 */
function filasPorPersona(items, fichas, { conDinero = false, tarifas = [], clases = null } = {}) {
    const acum = new Map();
    for (const it of items) {
        const id = Number(it.users_company_id);
        if (!acum.has(id)) {
            acum.set(id, { item: it, minutos: {}, fechados: [], base: 0, cumplidos: 0, porCumplir: 0, porCumplirN: 0, pendientes: 0, solicitudes: 0, malla: 0, turnos: 0, rnTurno: 0 });
        }
        const a = acum.get(id);
        const m = medidaDe(it, clases);
        for (const t of m.pagados) {
            a.minutos[t.clase] = (a.minutos[t.clase] || 0) + Number(t.minutos);
            a.fechados.push({ fecha: it.fecha, clase: t.clase, minutos: Number(t.minutos) });
        }
        a.base += m.base;
        a.cumplidos += m.minutosPagados;
        a.porCumplir += m.porCumplir;
        if (it.estado === 'por_cumplir') a.porCumplirN += 1;
        if (it.estado === 'pendiente') a.pendientes += 1;
        if (it.tipo === 'malla') a.malla += 1;
        else if (it.tipo === 'turno') {
            a.turnos += 1;
            a.rnTurno += m.minutosPagados;
        } else a.solicitudes += 1;
    }
    const filas = [];
    for (const [id, a] of acum) {
        const ficha = fichas.get(id) || {};
        const datos = {};
        for (const k of DATOS_FICHA) datos[k] = ficha[k] ?? a.item[k] ?? null;
        datos.users_company_id = id;
        const salario = a.item.salario ?? null;
        const fila = reglas.filaReporte({ ...datos, salario }, a.minutos, {
            conDinero, porTarifa: reglas.minutosPorTarifa(a.fechados, tarifas)
        });
        if (!conDinero) delete fila.salario;
        else fila.sin_salario = !(Number(salario) > 0);
        Object.assign(fila, {
            minutos_aprobados: a.base,
            minutos_cumplidos: a.cumplidos,
            cumplimiento_pct: pct(a.cumplidos, a.base),
            por_cumplir_horas: horas(a.porCumplir),
            por_cumplir: a.porCumplirN,
            pendientes: a.pendientes,
            solicitudes: a.solicitudes,
            dias_malla: a.malla,
            dias_turno_nocturno: a.turnos,
            rn_turno_horas: horas(a.rnTurno)
        });
        filas.push(fila);
    }
    return filas.sort((x, y) => y.total_horas - x.total_horas || String(x.nombre).localeCompare(String(y.nombre)));
}

/** Filtros de costo (solo financiera): rango del costo total de la persona y "solo sin salario registrado". */
function pasaFiltrosDeCosto(fila, f = {}) {
    if (f.sinSalario && !fila.sin_salario) return false;
    if (f.costoMin != null && !(Number(fila.total_dinero) >= f.costoMin)) return false;
    if (f.costoMax != null && !(Number(fila.total_dinero) <= f.costoMax)) return false;
    return true;
}

/** Totales de un conjunto de filas de personas: los del reporte más aprobado, cumplido, % y por cumplir. */
function totalesDe(filas) {
    const t = reglas.totalesDe(filas);
    const aprobados = filas.reduce((acc, f) => acc + (f.minutos_aprobados || 0), 0);
    const cumplidos = filas.reduce((acc, f) => acc + (f.minutos_cumplidos || 0), 0);
    return {
        ...t,
        aprobadas_horas: horas(aprobados),
        cumplidas_horas: horas(cumplidos),
        cumplimiento_pct: pct(cumplidos, aprobados),
        por_cumplir_horas: reglas.horasDeMinutos(filas.reduce((acc, f) => acc + Math.round((f.por_cumplir_horas || 0) * 60), 0)),
        por_cumplir: filas.reduce((acc, f) => acc + (f.por_cumplir || 0), 0),
        pendientes: filas.reduce((acc, f) => acc + (f.pendientes || 0), 0)
    };
}

/** Cuántas hay en cada estado y sus horas (lo pagado si se pagó; si no, lo aprobado, solicitado o programado). */
function porEstado(items) {
    const r = Object.fromEntries(ESTADOS.map((e) => [e, { cantidad: 0, horas: 0 }]));
    const minutos = Object.fromEntries(ESTADOS.map((e) => [e, 0]));
    for (const it of items) {
        if (!r[it.estado]) continue;
        r[it.estado].cantidad += 1;
        const pagado = sumaMinutos(it.pagados);
        minutos[it.estado] += pagado > 0 ? pagado
            : Number(it.minutos_aprobados) || Number(it.minutos_solicitados) || Number(it.minutos_programados) || 0;
    }
    for (const e of ESTADOS) r[e].horas = horas(minutos[e]);
    return r;
}

/** Horas (y dinero) por clase de unos totales, con su % del total de horas. */
function porClase(totales, { conDinero = false } = {}) {
    return CLASES.map((c) => ({
        clase: c,
        horas: totales[c] || 0,
        pct: pct(totales[c] || 0, totales.total_horas || 0) ?? 0,
        ...(conDinero ? { dinero: totales[`${c}_dinero`] ?? 0 } : {})
    }));
}

/** Suma por clase de unas filas ya con dinero (totalesDe del reporte no suma el dinero por clase). */
function dineroPorClase(filas) {
    return Object.fromEntries(CLASES.map((c) => [`${c}_dinero`,
        Math.round(filas.reduce((acc, f) => acc + (Number(f[`${c}_dinero`]) || 0), 0) * 100) / 100]));
}

const sumarDia = (fecha, n) => {
    const d = new Date(`${fecha}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
};

/**
 * Horas pagadas por día y clase, de `desde` a `hasta`, con domingo, festivo, hoy y futuro marcados (los días después
 * de hoy aún no suman). `festivos`: Set de 'YYYY-MM-DD'.
 */
function porDia(items, { desde, hasta, hoy, festivos = new Set(), clases = null }) {
    const minutos = new Map();
    for (const it of items) {
        for (const t of medidaDe(it, clases).pagados) {
            if (!minutos.has(it.fecha)) minutos.set(it.fecha, {});
            const m = minutos.get(it.fecha);
            m[t.clase] = (m[t.clase] || 0) + Number(t.minutos);
        }
    }
    const dias = [];
    for (let f = desde; f <= hasta; f = sumarDia(f, 1)) {
        const m = minutos.get(f) || {};
        const porClaseDia = Object.fromEntries(CLASES.map((c) => [c, horas(m[c] || 0)]));
        dias.push({
            fecha: f,
            domingo: new Date(`${f}T00:00:00Z`).getUTCDay() === 0,
            festivo: festivos.has(f),
            hoy: f === hoy,
            futuro: f > hoy,
            ...porClaseDia,
            total: horas(CLASES.reduce((acc, c) => acc + (m[c] || 0), 0))
        });
    }
    return dias;
}

// Clave y etiqueta del grupo de una fila según "Agrupar por".
const SIN = { campania: 'Sin campaña', centro: 'Sin centro de costo', cargo: 'Sin cargo', jefe: 'Sin coordinador' };
function grupoDe(agrupar, item, ficha = {}) {
    switch (agrupar) {
    case 'campania': return { clave: String(ficha.idcampania ?? 0), etiqueta: ficha.campania || SIN.campania, id: ficha.idcampania ?? null };
    case 'centro': return { clave: String(ficha.idcentro_costo ?? 0), etiqueta: ficha.centro_costo || SIN.centro, id: ficha.idcentro_costo ?? null };
    case 'cargo': return { clave: String(ficha.idcargo ?? 0), etiqueta: ficha.cargo || SIN.cargo, id: ficha.idcargo ?? null };
    case 'jefe': return { clave: String(ficha.jefe_inmediato_id ?? 0), etiqueta: ficha.jefe_inmediato || SIN.jefe, id: ficha.jefe_inmediato_id ?? null };
    case 'dia': return { clave: item.fecha, etiqueta: item.fecha, id: null };
    default: return { clave: String(item.users_company_id), etiqueta: ficha.nombre || item.nombre, id: Number(item.users_company_id) };
    }
}

// El valor más repetido de un campo entre unas filas (el coordinador de un centro, el centro de un coordinador).
function masComun(filas, campo) {
    const conteo = new Map();
    for (const f of filas) if (f[campo]) conteo.set(f[campo], (conteo.get(f[campo]) || 0) + 1);
    let mejor = null;
    for (const [v, n] of conteo) if (!mejor || n > mejor[1]) mejor = [v, n];
    return mejor ? mejor[0] : null;
}

/** Reparte unas filas por grupo: Map clave → { clave, etiqueta, id, items }. */
function repartir(items, fichas, agrupar) {
    const grupos = new Map();
    for (const it of items) {
        const g = grupoDe(agrupar, it, fichas.get(Number(it.users_company_id)));
        if (!grupos.has(g.clave)) grupos.set(g.clave, { ...g, items: [] });
        grupos.get(g.clave).items.push(it);
    }
    return grupos;
}

/**
 * Grupos de la tabla para "Agrupar por" (no aplica a 'empleado', que es la lista de personas). Cada grupo trae sus
 * totales, cuántas personas tiene y su contexto (centros de la campaña con sus totales, coordinador del centro, centro
 * del coordinador). Los días van en orden; el resto, de más a menos horas.
 */
function grupos(items, fichas, agrupar, opciones = {}) {
    const lista = [];
    for (const g of repartir(items, fichas, agrupar).values()) {
        const filas = filasPorPersona(g.items, fichas, opciones);
        const grupo = { clave: g.clave, etiqueta: g.etiqueta, id: g.id, empleados: filas.length, totales: totalesDe(filas) };
        if (opciones.conDinero) Object.assign(grupo.totales, dineroPorClase(filas));
        if (agrupar === 'campania') {
            grupo.subgrupos = grupos(g.items, fichas, 'centro', opciones);
            grupo.centros = grupo.subgrupos.length;
        }
        if (agrupar === 'centro') grupo.coordinador = masComun(filas, 'jefe_inmediato');
        if (agrupar === 'jefe') grupo.centro_costo = masComun(filas, 'centro_costo');
        lista.push(grupo);
    }
    return agrupar === 'dia'
        ? lista.sort((a, b) => a.clave.localeCompare(b.clave))
        : lista.sort((a, b) => b.totales.total_horas - a.totales.total_horas || String(a.etiqueta).localeCompare(String(b.etiqueta)));
}

/** Las filas de un grupo (y subgrupo de centro, en campañas) de "Agrupar por". */
function itemsDelGrupo(items, fichas, agrupar, clave, subclave = null) {
    return items.filter((it) => {
        const ficha = fichas.get(Number(it.users_company_id));
        if (grupoDe(agrupar, it, ficha).clave !== String(clave)) return false;
        return subclave == null || grupoDe('centro', it, ficha).clave === String(subclave);
    });
}

/** Una página de una lista: { items, total, page, por_pagina, paginas }. */
function paginar(lista, page = 1, porPagina = 50) {
    const total = lista.length;
    const paginas = Math.max(1, Math.ceil(total / porPagina));
    const p = Math.min(Math.max(1, Number(page) || 1), paginas);
    return { items: lista.slice((p - 1) * porPagina, p * porPagina), total, page: p, por_pagina: porPagina, paginas };
}

/**
 * % de pago vigentes en `fecha` para el tooltip y la leyenda, con hasta cuándo rigen (el día antes de la siguiente
 * vigencia). El dominical/festivo trae los dos: festivo entre semana y domingo de la malla (§169).
 */
function infoTarifa(tarifas, fecha) {
    const t = reglas.tarifaVigente(tarifas, fecha);
    const f = reglas.factoresDe(t);
    const fd = reglas.factoresDe(t, { domingo: true });
    const desde = String(t.vigente_desde).slice(0, 10);
    const siguiente = (tarifas || []).map((x) => String(x.vigente_desde).slice(0, 10)).filter((d) => d > desde).sort()[0] ?? null;
    const p = (x) => Math.round(x * 1000) / 10;
    const n = (x) => Number(x) || 0;
    return {
        vigente_desde: desde,
        vigente_hasta: siguiente ? sumarDia(siguiente, -1) : null,
        horas_mes: Number(t.horas_mes),
        pct: {
            recargo_nocturno: p(f.recargo_nocturno),
            extras_diurnas: p(f.extras_diurnas),
            extras_nocturnas: p(f.extras_nocturnas),
            dominicales_festivas: p(f.dominicales_festivas),
            dominicales_domingo: p(fd.dominicales_festivas),
            extras_dominicales_festivas: p(f.extras_dominicales_festivas),
            extras_nocturnas_dominicales_festivas: p(f.extras_nocturnas_dominicales_festivas)
        },
        // Recargo sobre la hora ordinaria por clase (§170.1), tal cual la tarifa: lo que se suma a la hora. Las extras y el
        // festivo trabajado se pagan además con la hora (125 % = recargo 25 %); el nocturno y el domingo de la malla, solo el recargo.
        recargo: {
            recargo_nocturno: n(t.pct_recargo_nocturno),
            extras_diurnas: n(t.pct_extra_diurna),
            extras_nocturnas: n(t.pct_extra_nocturna),
            dominicales_festivas: n(t.pct_dominical),
            dominicales_domingo: n(t.pct_dominical),
            extras_dominicales_festivas: n(t.pct_extra_diurna) + n(t.pct_dominical),
            extras_nocturnas_dominicales_festivas: n(t.pct_extra_nocturna) + n(t.pct_dominical)
        }
    };
}

/** Opciones de los filtros dentro del alcance: campañas, centros, cargos y jefes de las personas con filas. */
function opcionesDeFiltro(fichasEnAlcance) {
    const mapa = (pares) => [...new Map(pares.filter(([id]) => id != null).map(([id, nombre, extra]) => [Number(id), { id: Number(id), nombre: nombre || '—', ...extra }])).values()]
        .sort((a, b) => a.nombre.localeCompare(b.nombre));
    const fs = [...fichasEnAlcance];
    const jefes = new Map();
    const sumarJefe = (id, nombre, rol) => {
        if (id == null) return;
        const j = jefes.get(Number(id)) || { id: Number(id), nombre: nombre || '—', roles: [] };
        if (!j.roles.includes(rol)) j.roles.push(rol);
        jefes.set(Number(id), j);
    };
    for (const f of fs) {
        sumarJefe(f.jefe_inmediato_id, f.jefe_inmediato, 'coordinador');
        sumarJefe(f.jefe_area_id, f.jefe_area, 'jefe_area');
        sumarJefe(f.director_area_id, f.director_area, 'director');
    }
    return {
        campanias: mapa(fs.map((f) => [f.idcampania, f.campania])),
        centros: mapa(fs.map((f) => [f.idcentro_costo, f.centro_costo, { idcampania: f.idcampania ?? null }])),
        cargos: mapa(fs.map((f) => [f.idcargo, f.cargo])),
        jefes: [...jefes.values()].sort((a, b) => a.nombre.localeCompare(b.nombre))
    };
}

module.exports = {
    ESTADOS, ESTADOS_HORA_EXTRA, ESTADOS_DOMINGO, ESTADO_TURNO, AGRUPACIONES, TIPOS,
    estadoDeHoraExtra, estadoDeDomingo, pasaFiltros, pasaFiltrosDeCosto, medidaDe, filasPorPersona, totalesDe,
    dineroPorClase, porEstado, porClase, porDia, grupos, itemsDelGrupo, paginar, infoTarifa, opcionesDeFiltro
};
