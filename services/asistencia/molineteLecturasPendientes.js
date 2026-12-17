const crypto = require('crypto');
const { AppError } = require('../../errors/AppError');

// Lecturas de ZKBio que el Gestor le pide al intermediario del molinete (asistencia.md §117).
//
// El servidor del Gestor no alcanza la base del molinete (§80): para el ajuste de la primera marcación (§99) deja
// aquí lo que necesita leer, el intermediario lo recoge en su siguiente GET /estado (cada ~2 s), lo lee en ZKBio y lo
// devuelve con POST /ajustes/:id. Quien pidió espera esa respuesta, con un tope de tiempo.
//
// Vive en memoria a propósito (sin tabla ni migración): es una espera de segundos. Si se reinicia el backend con una
// lectura pendiente, quien la pidió recibe el error y la repite. Un solo proceso de pm2, así que una sola cola.

const ESPERA_MS = 30000;
const MAX_PENDIENTES = 20;

function crearCola({ esperaMs = ESPERA_MS, maxPendientes = MAX_PENDIENTES, nuevoId = () => crypto.randomUUID() } = {}) {
    const pendientes = new Map();

    /**
     * Pide la primera marcación de una cédula en una ventana [desde, hasta) de hora de Bogotá.
     * Resuelve con la fila de ZKBio (o null si no hay) cuando responde el intermediario.
     */
    function pedirPrimeraDelDia({ cedula, desde, hasta, departamentos }) {
        return pedir({ tipo: 'primera_del_dia', cedula, desde, hasta, departamentos });
    }

    /**
     * Una página de marcaciones de unas cédulas en [desde, hasta) de hora de Bogotá (§155: Workforce cargó horarios de
     * días pasados). Resuelve con { marcaciones, siguiente }; `siguiente` es el cursor de la página que sigue o null.
     */
    function pedirMarcaciones({ cedulas, desde, hasta, departamentos, despues = null, limite }) {
        return pedir({ tipo: 'marcaciones_rango', cedulas, desde, hasta, departamentos, despues, limite });
    }

    function pedir(datos) {
        if (pendientes.size >= maxPendientes) {
            return Promise.reject(new AppError('Hay demasiadas lecturas del molinete en espera; intenta en un momento', 429, 'MOLINETE_OCUPADO'));
        }
        const id = nuevoId();
        return new Promise((resolve, reject) => {
            const temporizador = setTimeout(() => {
                pendientes.delete(id);
                reject(new AppError(
                    `El intermediario del molinete no respondió en ${Math.round(esperaMs / 1000)} s; no se cambió nada, intenta de nuevo`,
                    504, 'MOLINETE_SIN_RESPUESTA'
                ));
            }, esperaMs);
            temporizador.unref?.();
            pendientes.set(id, {
                solicitud: { id, ...datos },
                resolve: (valor) => { clearTimeout(temporizador); resolve(valor); },
                reject: (error) => { clearTimeout(temporizador); reject(error); }
            });
        });
    }

    /** Lo que el intermediario debe leer (va en GET /estado). Se repite hasta que responda o venza. */
    const listar = () => [...pendientes.values()].map((p) => p.solicitud);

    /**
     * Respuesta del intermediario. false si ya no se espera (venció o el id no existe). La primera del día resuelve con
     * `fila`; una lectura de marcaciones (§155), con `{ marcaciones, siguiente }`.
     */
    function responder(id, { fila = null, marcaciones, siguiente = null, error = null } = {}) {
        const pendiente = pendientes.get(id);
        if (!pendiente) return false;
        pendientes.delete(id);
        if (error) pendiente.reject(new AppError(`El intermediario no pudo leer el molinete: ${error}`, 502, 'MOLINETE_ERROR_LECTURA'));
        else if (pendiente.solicitud.tipo === 'marcaciones_rango') pendiente.resolve({ marcaciones: marcaciones ?? [], siguiente });
        else pendiente.resolve(fila);
        return true;
    }

    return { pedirPrimeraDelDia, pedirMarcaciones, listar, responder, get tamano() { return pendientes.size; } };
}

module.exports = { crearCola, ESPERA_MS, cola: crearCola() };
