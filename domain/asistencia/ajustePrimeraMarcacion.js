// Ajuste de la primera marcación del molinete (asistencia.md §99): corrigieron en ZKBio la primera marcación del
// día después de que el Gestor la leyó. Decide si se puede mover la del Gestor a la hora corregida. Puro: recibe
// instantes ya convertidos y la fecha laboral de la corregida.
//
//   actual     { uniqueKey, instante }  primera marcación registrada en el Gestor ese día (o null)
//   siguiente  { instante }             la que le sigue en el Gestor (o null)
//   corregida  { uniqueKey, instante }  primera marcación de ZKBio ese día (o null)
//   fechaCorregida                      día laboral de la corregida
//   ocupadaPorOtra                      la unique_key corregida ya está copiada en otra fila del Gestor
//
// Devuelve { ajustar: boolean, motivo }. Con ajustar = false, `motivo` dice por qué no; 'sin_cambios' no es error.

const MOTIVOS = Object.freeze({
    sin_marcacion_molinete: 'El molinete no tiene marcaciones de esa persona ese día',
    sin_marcacion_gestor: 'El Gestor no tiene marcaciones del molinete de esa persona ese día',
    sin_cambios: 'La primera marcación del Gestor ya coincide con la del molinete',
    otro_dia: 'La hora corregida cae en otro día: hay que corregirlo a mano',
    cambia_orden: 'La hora corregida queda después de otra marcación del día: cambia el orden y hay que corregirlo a mano',
    ya_copiada: 'La marcación corregida ya está copiada en el Gestor como otra marcación: hay que corregirlo a mano'
});

function decidirAjuste({ actual, siguiente, corregida, fecha, fechaCorregida, ocupadaPorOtra = false }) {
    const no = (motivo) => ({ ajustar: false, motivo });
    if (!corregida) return no('sin_marcacion_molinete');
    if (!actual) return no('sin_marcacion_gestor');
    const mismaHora = actual.instante?.getTime() === corregida.instante.getTime();
    if (mismaHora && String(actual.uniqueKey) === String(corregida.uniqueKey)) return no('sin_cambios');
    if (fechaCorregida !== fecha) return no('otro_dia');
    if (siguiente && corregida.instante >= siguiente.instante) return no('cambia_orden');
    if (ocupadaPorOtra) return no('ya_copiada');
    return { ajustar: true, motivo: null };
}

module.exports = { decidirAjuste, MOTIVOS };
