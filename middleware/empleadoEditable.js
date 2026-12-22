const Inhabilitacion = require('../models/Inhabilitacion');
const { errorDeEdicion } = require('../domain/asistencia/inhabilitado');

// Bloqueo de escritura en la información de un empleado según su estado (claude/modulo recursoshumanos.md §80-§81):
// - retirado o inactivo: solo consulta (no se edita, no se suben documentos); financiera lo reactiva;
// - inhabilitado: solo se registra su retiro; sus documentos y el expediente sí se cargan (`documentos: true`).
// Va en la ruta antes del controller (y antes de multer, para no guardar el archivo de una petición rechazada).
// `deDonde(req)` dice de quién es lo que se escribe: { ucId } | { contratoId } | { novedadId } | { traspasoId } | { vacacionesId }.
function empleadoEditable(deDonde, opciones = {}) {
    return async (req, res, next) => {
        try {
            const estado = await Inhabilitacion.estadoDe(deDonde(req));
            const error = errorDeEdicion(estado, opciones);
            if (error) return res.status(409).json({ success: false, message: error, codigo: 'EMPLEADO_NO_EDITABLE' });
            next();
        } catch (e) {
            console.error('Error al revisar si el empleado se puede editar:', e);
            res.status(500).json({ success: false, message: 'Error interno del servidor' });
        }
    };
}

const porEmpleado = (opciones) => empleadoEditable((req) => ({ ucId: req.params.id }), opciones);
// Crear y editar novedades, traspasos y vacaciones traen el contrato en el body. Al editar se revisa también el
// registro que ya existe (porNovedad/porTraspaso/porVacaciones), por si lo pasan a otro contrato.
const porContrato = empleadoEditable((req) => ({ contratoId: req.body?.contrato_id }));
const porNovedad = empleadoEditable((req) => ({ novedadId: req.params.novedadId }));
const porTraspaso = empleadoEditable((req) => ({ traspasoId: req.params.traspasoId }));
const porVacaciones = empleadoEditable((req) => ({ vacacionesId: req.params.vacacionesId }));

module.exports = { empleadoEditable, porEmpleado, porContrato, porNovedad, porTraspaso, porVacaciones };
