// Qué cambia en la ficha (contrato, usuario SSFF y salario) cuando se aplica un traspaso y cuándo
// (claude/modulo recursoshumanos.md §79, migración 124). Puro, sin E/S.
//
// Reglas decididas con el usuario el 2026-12-17:
//   - Se aplica en la fecha de inicio (Trabajo en casa: su fecha de inicio de trabajo en casa si la trae). Si ya llegó,
//     al guardar; si es futura, el proceso nocturno ese día (scripts/aplicarTraspasos.js).
//   - Pasa a la ficha todo lo "nuevo" que se llenó: área, campaña, centro de costo, cargo, cargo y usuario SSFF, salario
//     y bonos (con historial salarial), jefe de área, jefe inmediato y modalidad. Solo lo que de verdad cambia
//     (nuevo ≠ anterior): el formulario prellena lo nuevo con lo actual, y aplicar un campo sin cambio pisaría lo que
//     RRHH haya corregido en la ficha entre el registro y la fecha de inicio.
//   - Encargo y Trabajo en casa vuelven a lo anterior al día siguiente de su fecha fin (el encargo se confirma después
//     con una Ratificación).
//   - Un traspaso ya aplicado no se edita ni se borra.
//   - Cambiar el jefe de área le quita a la persona el gestor de asistencia: pasa a gestionarla su jefe de área nuevo
//     (caso Karen Camacho, que seguía con Nuncira y no le salía a Mayra en la malla).

// [campo nuevo del traspaso, campo anterior, columna de contrato, obligatoria en contrato]
const CAMPOS_CONTRATO = [
    ['area_nueva_id', 'area_anterior_id', 'area_idarea', true],
    ['campania_nueva_id', 'campania_anterior_id', 'campania_idcampania', true],
    ['centro_costo_nuevo_id', 'centro_costo_anterior_id', 'centro_costo_idcentro_costo', true],
    ['cargo_nuevo_id', 'cargo_anterior_id', 'cargo_idcargo', true],
    ['cargo_ssff_nuevo', 'cargo_ssff_anterior', 'cargo_ssff', false],
    ['jefe_area_nuevo_id', 'jefe_area_anterior_id', 'jefe_area_id', false],
    ['jefe_inmediato_nuevo_id', 'jefe_inmediato_anterior_id', 'jefe_inmediato_id', false],
    ['modalidad_idmodalidad', 'modalidad_anterior_id', 'modalidad_idmodalidad', true]
];
const CAMPOS_SALARIO = [
    ['salario_nuevo', 'salario_anterior', 'salario'],
    ['bono_no_prestacional_nuevo', 'bono_no_prestacional_anterior', 'bono_no_prestacional'],
    ['bono_cafeteria_nuevo', 'bono_cafeteria_anterior', 'bono_cafeteria']
];
const TIPOS_QUE_VUELVEN = ['ENCARGO', 'TRABAJO_CASA'];

const vacio = (v) => v === undefined || v === null || String(v).trim() === '';
const fechaIso = (f) => (vacio(f) ? null : f instanceof Date ? f.toISOString().slice(0, 10) : String(f).slice(0, 10));
const igual = (a, b) => (vacio(a) && vacio(b)) || (!vacio(a) && !vacio(b) && String(a).trim() === String(b).trim());
const esNumero = (campo) => /_id$|^modalidad_idmodalidad$/.test(campo);
const valor = (v, campo) => (vacio(v) ? null : esNumero(campo) ? Number(v) : String(v).trim());

function diaSiguiente(fecha) {
    const d = new Date(`${fecha}T12:00:00Z`);
    d.setUTCDate(d.getUTCDate() + 1);
    return d.toISOString().slice(0, 10);
}

/** Fecha en que el traspaso pasa a la ficha. */
function fechaAplicacion(t) {
    if (t.tipo_codigo === 'TRABAJO_CASA' && !vacio(t.fecha_inicio_trabajo_casa)) return fechaIso(t.fecha_inicio_trabajo_casa);
    return fechaIso(t.fecha_inicio);
}

/** Fecha en que la ficha vuelve a lo anterior (día siguiente a la fecha fin), o null si el tipo no vuelve. */
function fechaReversion(t) {
    if (!TIPOS_QUE_VUELVEN.includes(t.tipo_codigo)) return null;
    const fin = t.tipo_codigo === 'TRABAJO_CASA' ? fechaIso(t.fecha_fin_trabajo_casa) : fechaIso(t.fecha_fin);
    return fin ? diaSiguiente(fin) : null;
}

/** Qué hacer hoy con el traspaso: 'aplicar', 'revertir' o null. Los registrados antes de la 124 no tocan la ficha. */
function accionPendiente(t, hoy) {
    if (!Number(t.aplica_ficha)) return null;
    if (!t.aplicado_en) {
        const desde = fechaAplicacion(t);
        return desde && desde <= hoy ? 'aplicar' : null;
    }
    if (t.revertido_en) return null;
    const vuelve = fechaReversion(t);
    return vuelve && vuelve <= hoy ? 'revertir' : null;
}

/**
 * Cambios para la ficha. `momento`: 'aplicar' (lo nuevo) o 'revertir' (lo anterior de lo que se cambió).
 * @returns {{ contrato: Object, usuarioSsff: string|null|undefined, salario: Object|null }}
 *   contrato: columna → valor (solo lo que cambia); usuarioSsff undefined = no se toca; salario: parcial
 *   { salario?, bono_no_prestacional?, bono_cafeteria? } o null.
 */
function cambiosDe(t, momento) {
    const revertir = momento === 'revertir';
    const contrato = {};
    for (const [nuevo, anterior, columna, obligatoria] of CAMPOS_CONTRATO) {
        if (vacio(t[nuevo]) || igual(t[nuevo], t[anterior])) continue;
        if (!revertir) contrato[columna] = valor(t[nuevo], nuevo);
        // Al volver, un campo obligatorio sin valor anterior guardado se deja como está.
        else if (!(obligatoria && vacio(t[anterior]))) contrato[columna] = valor(t[anterior], anterior);
    }
    let usuarioSsff;
    if (!vacio(t.usuario_ssff_nuevo) && !igual(t.usuario_ssff_nuevo, t.usuario_ssff_anterior)) {
        usuarioSsff = revertir ? valor(t.usuario_ssff_anterior, 'usuario_ssff') : valor(t.usuario_ssff_nuevo, 'usuario_ssff');
    }
    const salario = {};
    for (const [nuevo, anterior, columna] of CAMPOS_SALARIO) {
        if (vacio(t[nuevo]) || Number(t[nuevo]) === Number(t[anterior] ?? NaN)) continue;
        if (!revertir) salario[columna] = Number(t[nuevo]);
        else if (!vacio(t[anterior])) salario[columna] = Number(t[anterior]);
    }
    return { contrato, usuarioSsff, salario: Object.keys(salario).length ? salario : null };
}

/** El cambio de jefe de área le quita el gestor de asistencia (pasa a su jefe de área nuevo). */
function quitaGestor(jefeAreaActual, cambiosContrato) {
    return 'jefe_area_id' in cambiosContrato && !igual(jefeAreaActual, cambiosContrato.jefe_area_id);
}

module.exports = { CAMPOS_CONTRATO, fechaAplicacion, fechaReversion, accionPendiente, cambiosDe, quitaGestor };
