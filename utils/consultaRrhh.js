// Consulta de RRHH por cargo (claude/modulo recursoshumanos.md §64): la Directora de Gestión Humana entra con
// su cédula (cuenta_empleado) y, además de lo de directora en asistencia, ve en SOLO LECTURA lo que ve RRHH:
// empleados (lista, ficha y documentos), novedades, traspasos y el pasivo vacacional (en días, como RRHH).
// Sale del cargo del contrato activo al iniciar sesión y viaja en el token como `consulta_rrhh`.
const { normalizarCargo } = require('../domain/asistencia/vistaTodasCampanias');

const CARGOS_CONSULTA_RRHH = ['DIRECTOR DE GESTION HUMANA'];

function esCargoConsultaRrhh(cargo) {
    const normalizado = normalizarCargo(cargo);
    return normalizado !== '' && CARGOS_CONSULTA_RRHH.includes(normalizado);
}

// Lo único de fuera de /api/auth y /api/asistencia a lo que llega una cuenta por cédula con la consulta:
// lecturas del módulo de empleados y los documentos de contratación de la ficha. Nunca escrituras.
function esRutaDeConsultaRrhh(metodo, ruta) {
    if (!['GET', 'HEAD'].includes(String(metodo || '').toUpperCase())) return false;
    const r = String(ruta || '');
    return r === '/api/users-company'
        || r.startsWith('/api/users-company/')
        || r.startsWith('/api/contratacion-hydra/empleados/');
}

module.exports = { CARGOS_CONSULTA_RRHH, esCargoConsultaRrhh, esRutaDeConsultaRrhh };
