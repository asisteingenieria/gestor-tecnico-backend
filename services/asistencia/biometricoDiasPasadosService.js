// Biométrico de los días pasados que carga Workforce (asistencia.md §155).
//
// Cuando Workforce asigna, edita o carga con la malla horarios de días pasados, el Gestor recalcula esas jornadas (§78
// de RRHH) pero solo con lo que ya tiene. Las marcaciones del molinete de esos días pueden no estar: el Gestor guarda
// las de los agentes desde el 4-dic (§137) y las de algunas áreas desde el 17-dic (§150), y el servidor no alcanza
// ZKBio (§80). Por eso, después de guardar, se le piden al intermediario (la misma cola de §117) las marcaciones de esas
// personas y días, en páginas, y cada una pasa por la recuperación retroactiva del molinete:
//   - staff, Pymes, backoffice (quien no marca por AsisLock): cuenta para su asistencia y el día pasado se cierra;
//   - agentes, asesores y coordinadores: queda informativa, con su ficha y sin tocar su jornada (§154);
//   - lo que ya estaba guardado no se duplica.
//
// Corre en segundo plano (puede tardar minutos con muchos días): el guardado responde enseguida con el id del trabajo y
// la pantalla consulta su avance. Vive en memoria, como la cola: si se reinicia el backend, el trabajo se pierde y basta
// con volver a guardar.
const crypto = require('crypto');
const empleadoRepo = require('../../repositories/asistencia/empleadoRepository');
const parametroRepo = require('../../repositories/asistencia/parametroRepository');
const { molinete } = require('../../domain/asistencia');
const { cola } = require('./molineteLecturasPendientes');
const molineteService = require('./molineteService');
const { NoEncontradoError } = require('../../errors/AppError');

const POR_LECTURA = 20;           // personas por lectura a ZKBio
const POR_PAGINA = 1000;          // marcaciones por página (cabe en el límite del cuerpo del intermediario)
const MAX_PAGINAS = 200;          // tope de seguridad por lectura
const MAX_DETALLE = 2000;         // filas del detalle que viajan a la pantalla
const VIGENCIA_MS = 2 * 3600000;  // un trabajo terminado se consulta hasta 2 h después
const MAX_TRABAJOS = 50;

const trabajos = new Map();

function limpiar(ahora = Date.now()) {
    for (const [id, t] of trabajos) {
        if (t.terminado_en && ahora - new Date(t.terminado_en).getTime() > VIGENCIA_MS) trabajos.delete(id);
    }
    while (trabajos.size > MAX_TRABAJOS) trabajos.delete(trabajos.keys().next().value);
}

/** Respuesta del intermediario a una página de marcaciones. */
function recibirLectura(id, cuerpo) {
    return { aceptada: cola.responder(id, cuerpo) };
}

/**
 * Pide el biométrico de unos días pasados ({ empleadoId, fecha }) y lo procesa en segundo plano. Devuelve el id del
 * trabajo para consultar su avance, o null si no hay días.
 */
function iniciar(dias) {
    if (!dias || dias.length === 0) return null;
    limpiar();
    const id = crypto.randomUUID();
    const trabajo = {
        id, estado: 'en_curso', mensaje: null,
        personas: new Set(dias.map((d) => Number(d.empleadoId))).size, dias: dias.length,
        lecturas: 0, lecturas_hechas: 0, paginas: 0,
        leidas: 0, de_los_dias: 0, registradas: 0, informativas: 0, ya_estaban: 0, rechazadas: 0, errores: 0,
        dias_cerrados: 0, detalle: [],
        iniciado_en: new Date().toISOString(), terminado_en: null
    };
    trabajos.set(id, trabajo);
    ejecutar(trabajo, dias).catch((error) => {
        trabajo.estado = 'error';
        trabajo.mensaje = error.message;
        trabajo.terminado_en = new Date().toISOString();
        console.error('[biometrico-dias-pasados]', error.message);
    });
    return id;
}

/** Avance o resultado de un trabajo. */
function estado(id) {
    const t = trabajos.get(id);
    if (!t) throw new NoEncontradoError('No se encontró esa consulta al biométrico (pudo vencer o reiniciarse el servidor): vuelve a guardar los horarios');
    return { ...t, detalle_truncado: t.detalle.length >= MAX_DETALLE };
}

async function ejecutar(trabajo, dias) {
    const ids = [...new Set(dias.map((d) => Number(d.empleadoId)))];
    const empleados = await empleadoRepo.findActivosDonde({ usersCompanyIds: ids });
    const empleadoDe = new Map(empleados.map((e) => [Number(e.users_company_id), e]));
    const cedulaDe = new Map(empleados.map((e) => [Number(e.users_company_id), e.cedula]));

    // Cédula como la trae ZKBio → persona y días pedidos.
    const diasPorCedula = new Map();
    const personaPorCedula = new Map();
    for (const { empleadoId, fecha } of dias) {
        for (const c of molinete.cedulasEnZkbio(cedulaDe.get(Number(empleadoId)))) {
            if (!diasPorCedula.has(c)) diasPorCedula.set(c, new Set());
            diasPorCedula.get(c).add(fecha);
            personaPorCedula.set(c, Number(empleadoId));
        }
    }

    const departamentos = molinete.areasDeLectura(await parametroRepo.obtener());
    const lecturas = molinete.lecturasDeDias(dias, cedulaDe, POR_LECTURA);
    trabajo.lecturas = lecturas.length;

    for (const lectura of lecturas) {
        let despues = null;
        for (let pagina = 1; pagina <= MAX_PAGINAS; pagina++) {
            const { marcaciones, siguiente } = await cola.pedirMarcaciones({ ...lectura, departamentos, despues, limite: POR_PAGINA });
            trabajo.paginas++;
            trabajo.leidas += marcaciones.length;
            await procesarPagina(trabajo, molinete.marcacionesDeLosDias(marcaciones, diasPorCedula), personaPorCedula, empleadoDe);
            if (!siguiente) break;
            despues = siguiente;
        }
        trabajo.lecturas_hechas++;
    }
    trabajo.estado = 'listo';
    trabajo.terminado_en = new Date().toISOString();
}

async function procesarPagina(trabajo, filas, personaPorCedula, empleadoDe) {
    if (filas.length === 0) return;
    trabajo.de_los_dias += filas.length;
    const salida = await molineteService.recuperarMarcaciones({ marcaciones: filas, aplicar: true, retroactivo: true });
    for (const r of salida) {
        const informativa = r.resultado === 'ignorado' && String(r.motivo ?? '').includes('informativa');
        if (r.resultado === 'registrado') trabajo.registradas++;
        else if (informativa) trabajo.informativas++;
        else if (r.resultado === 'duplicado') trabajo.ya_estaban++;
        else if (r.resultado === 'error') trabajo.errores++;
        else trabajo.rechazadas++;
        if (trabajo.detalle.length >= MAX_DETALLE || r.resultado === 'duplicado') continue;
        const empleado = empleadoDe.get(personaPorCedula.get(String(r.fila.cedula ?? '').trim()));
        trabajo.detalle.push({
            users_company_id: empleado?.users_company_id ?? null,
            nombre: empleado?.nombre ?? null,
            cedula: empleado?.cedula ?? r.fila.cedula,
            campania: empleado?.campania ?? null,
            fecha: String(r.fila.event_time).slice(0, 10),
            hora: String(r.fila.event_time).slice(11, 19),
            departamento: r.fila.departamento ?? null,
            lector: r.fila.lector ?? null,
            resultado: informativa ? 'informativa' : r.resultado,
            accion: r.accion ?? null,
            motivo: informativa ? null : (r.motivo ?? null)
        });
    }
    trabajo.dias_cerrados += (salida.diasCerrados || []).length;
}

module.exports = { iniciar, estado, recibirLectura, POR_LECTURA, POR_PAGINA };
