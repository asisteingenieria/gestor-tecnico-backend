const iniciarPausaSchema = {
    body: { tipo: { requerido: true, enum: ['bano', 'almuerzo'] } }
};

const trazabilidadParamsSchema = {
    params: { fecha: { requerido: true, tipo: 'fecha' } }
};

const rangoQuerySchema = {
    query: {
        desde: { tipo: 'fecha' },
        hasta: { tipo: 'fecha' }
    }
};

// El jefe solicita por su equipo (§51): las fichas y la franja (fecha + hora inicio/fin); la clase la
// determina el servidor para cada persona según su turno.
// Plantilla de la malla del jefe (§75, §111): rango y, opcional, un centro de costo de su equipo.
const plantillaMallaQuerySchema = {
    query: {
        desde: { tipo: 'fecha' },
        hasta: { tipo: 'fecha' },
        centro_costo_id: { tipo: 'entero' }
    }
};

const plantillaMallaVistaEquipoQuerySchema = {
    query: {
        desde: { tipo: 'fecha' },
        hasta: { tipo: 'fecha' },
        coordinador_id: { tipo: 'entero' }
    }
};

const solicitarHoraExtraSchema = {
    body: {
        empleados: { requerido: true, tipo: 'array', minimo: 1 },
        fecha: { requerido: true, tipo: 'fecha' },
        hora_inicio: { requerido: true, tipo: 'hora' },
        hora_fin: { requerido: true, tipo: 'hora' },
        motivo: { requerido: true, tipo: 'texto' }
    }
};

// Previsualización de la clasificación antes de enviar (no guarda nada).
const previsualizarHoraExtraSchema = {
    body: {
        empleados: { requerido: true, tipo: 'array', minimo: 1 },
        fecha: { requerido: true, tipo: 'fecha' },
        hora_inicio: { requerido: true, tipo: 'hora' },
        hora_fin: { requerido: true, tipo: 'hora' }
    }
};

const misHorasExtraQuerySchema = {
    query: { estado: { enum: ['pendiente', 'aprobada', 'rechazada', 'cancelada'] } }
};

const idParamSchema = {
    params: { id: { requerido: true, tipo: 'entero' } }
};

const empleadoIdParamSchema = {
    params: { empleadoId: { requerido: true, tipo: 'entero' } }
};

const trazabilidadEquipoParamsSchema = {
    params: {
        empleadoId: { requerido: true, tipo: 'entero' },
        fecha: { requerido: true, tipo: 'fecha' }
    }
};

const crearPlantillaSchema = {
    body: {
        nombre: { requerido: true, tipo: 'texto' },
        hora_entrada: { requerido: true, tipo: 'texto' },
        hora_salida: { requerido: true, tipo: 'texto' },
        minutos_almuerzo: { tipo: 'entero' },
        hora_almuerzo_inicio: { tipo: 'texto' },
        tolerancia_entrada_min: { tipo: 'entero' },
        centro_costo_id: { tipo: 'entero' }
    }
};

const actualizarPlantillaSchema = {
    params: { id: { requerido: true, tipo: 'entero' } },
    body: {
        nombre: { tipo: 'texto' },
        hora_entrada: { tipo: 'texto' },
        hora_salida: { tipo: 'texto' },
        minutos_almuerzo: { tipo: 'entero' },
        hora_almuerzo_inicio: { tipo: 'texto' },
        tolerancia_entrada_min: { tipo: 'entero' },
        centro_costo_id: { tipo: 'entero' }
    }
};

// Horarios del equipo en solo consulta (§146): siempre con rango.
const horariosVistaEquipoQuerySchema = {
    query: {
        desde: { requerido: true, tipo: 'fecha' },
        hasta: { requerido: true, tipo: 'fecha' }
    }
};

const consultarHorariosQuerySchema = {
    query: {
        empleadoId: { tipo: 'entero' },
        desde: { tipo: 'fecha' },
        hasta: { tipo: 'fecha' },
        // Quien ve todas las campañas (§68, §74): consulta los horarios de otra campaña o de todas.
        alcance: { tipo: 'texto', enum: ['todas'] },
        campania_id: { tipo: 'entero' }
    }
};

const asignarHorarioSchema = {
    body: {
        empleados: { requerido: true, tipo: 'array', minimo: 1 },
        desde: { requerido: true, tipo: 'fecha' },
        hasta: { requerido: true, tipo: 'fecha' },
        dias_semana: { tipo: 'array', valores: [1, 2, 3, 4, 5, 6, 7] },
        plantilla_id: { tipo: 'entero' },
        hora_entrada: { tipo: 'texto' },
        hora_salida: { tipo: 'texto' },
        modalidad: { enum: ['presencial', 'virtual'] }
    }
};

const actualizarAsignacionSchema = {
    params: { id: { requerido: true, tipo: 'entero' } },
    body: {
        hora_entrada: { tipo: 'texto' },
        hora_salida: { tipo: 'texto' },
        minutos_almuerzo: { tipo: 'entero' },
        hora_almuerzo_inicio: { tipo: 'texto' },
        tolerancia_entrada_min: { tipo: 'entero' },
        es_descanso: { tipo: 'booleano' },
        // '' o null = sin modalidad del día: AsisLock recibe la del contrato (§58).
        modalidad: { enum: ['presencial', 'virtual'] },
        notas: { tipo: 'texto' }
    }
};

// Horarios de Workforce (recursoshumanos §67). Las reglas del turno y del rango las valida el dominio.
const horariosWorkforceQuerySchema = {
    query: {
        desde: { requerido: true, tipo: 'fecha' },
        hasta: { requerido: true, tipo: 'fecha' },
        campania_id: { tipo: 'entero' },
        centro_costo_id: { tipo: 'entero' }
    }
};

// Excel de entradas y salidas del personal biométrico (Workforce, §136). El tope de días lo valida el dominio.
const entradasBiometricoQuerySchema = {
    query: {
        desde: { requerido: true, tipo: 'fecha' },
        hasta: { requerido: true, tipo: 'fecha' },
        campania_id: { tipo: 'entero' }
    }
};

const estadoBiometricoQuerySchema = {
    query: { campania_id: { tipo: 'entero' }, dias: { tipo: 'entero' } }
};

const centrosWorkforceQuerySchema = {
    query: { campania_id: { tipo: 'entero' } }
};

const plantillaMallaWorkforceQuerySchema = {
    query: {
        desde: { tipo: 'fecha' },
        hasta: { tipo: 'fecha' },
        campania_id: { tipo: 'entero' },
        centro_costo_id: { tipo: 'entero' }
    }
};

const asignarHorarioWorkforceSchema = {
    body: {
        empleados: { requerido: true, tipo: 'array', minimo: 1 },
        desde: { requerido: true, tipo: 'fecha' },
        hasta: { requerido: true, tipo: 'fecha' },
        dias_semana: { tipo: 'array', valores: [1, 2, 3, 4, 5, 6, 7] },
        es_descanso: { tipo: 'booleano' },
        hora_entrada: { tipo: 'hora' },
        hora_salida: { tipo: 'hora' },
        minutos_almuerzo: { tipo: 'entero' },
        modalidad: { enum: ['presencial', 'virtual'] },
        notas: { tipo: 'texto' }
    }
};

const actualizarHorarioWorkforceSchema = {
    params: { id: { requerido: true, tipo: 'entero' } },
    body: {
        es_descanso: { tipo: 'booleano' },
        hora_entrada: { tipo: 'hora' },
        hora_salida: { tipo: 'hora' },
        minutos_almuerzo: { tipo: 'entero' },
        modalidad: { enum: ['presencial', 'virtual'] },
        notas: { tipo: 'texto' }
    }
};

const bandejaHorasExtraQuerySchema = {
    query: { estado: { enum: ['pendiente', 'aprobada', 'rechazada', 'cancelada'] } }
};

// Al aprobar, el jefe puede ajustar la clasificación mandando `tramos` [{clase, minutos}]. Si no
// los manda, se quedan los que calculó el servidor. El contenido de cada tramo lo valida el servicio.
const aprobarHoraExtraSchema = {
    params: { id: { requerido: true, tipo: 'entero' } },
    body: {
        tramos: { tipo: 'array' },
        comentario: { tipo: 'texto' }
    }
};

// Aprobar todas (§93): los ids que el director tiene en pantalla.
const aprobarVariasHoraExtraSchema = {
    body: {
        ids: { requerido: true, tipo: 'array', minimo: 1 },
        comentario: { tipo: 'texto' }
    }
};

const rechazarHoraExtraSchema = {
    params: { id: { requerido: true, tipo: 'entero' } },
    body: { comentario: { requerido: true, tipo: 'texto' } }
};

// Vista de horas extra (§170): los filtros (listas separadas por coma) los valida el servicio.
const vistaHorasExtraQuerySchema = {
    query: { periodo: { tipo: 'texto' }, agrupar: { tipo: 'texto' } }
};

const eventoManualSchema = {
    params: { id: { requerido: true, tipo: 'entero' } },
    body: {
        tipo: {
            requerido: true,
            enum: ['entrada', 'inicio_bano', 'fin_bano', 'inicio_break', 'fin_break', 'inicio_almuerzo', 'fin_almuerzo', 'inicio_capacitacion', 'fin_capacitacion', 'salida', 'inicio_extra', 'fin_extra']
        },
        nota: { requerido: true, tipo: 'texto' }
    }
};

// Reporte mensual de horas extras (§32). El formato AAAA-MM del periodo y el contenido de cada
// fila los valida el dominio, que da mensajes por empleado.
// Historial de novedades del equipo (§56).
const novedadesEquipoQuerySchema = {
    query: {
        desde: { tipo: 'fecha' },
        hasta: { tipo: 'fecha' },
        empleado_id: { tipo: 'entero' },
        tipo_novedad_id: { tipo: 'entero' }
    }
};

// Pasivo vacacional del equipo (claude/modulo recursoshumanos.md §58.6): fecha de cálculo, por defecto hoy.
const pasivoEquipoQuerySchema = {
    query: { fecha: { tipo: 'fecha' } }
};

// Retiros del equipo para la Red Maestra (§59): la fecha vacía o null borra la fecha registrada.
const retirosEquipoQuerySchema = {
    query: { pendientes: { enum: ['true', 'false'] } }
};

const retiroRmSchema = {
    params: { empleadoId: { requerido: true, tipo: 'entero' } },
    body: { fecha_retiro_rm: { tipo: 'fecha' } }
};

const periodoQuerySchema = {
    query: { periodo: { requerido: true, tipo: 'texto' } }
};

// Reporte de financiera: el periodo y, opcionalmente, una campaña.
const reporteFinancieraQuerySchema = {
    query: {
        periodo: { requerido: true, tipo: 'texto' },
        campania_id: { tipo: 'entero' },
        // Filtro por estado de la hora extra (§124); sin él, el reporte por empleado.
        estado: { tipo: 'texto', enum: ['pendiente', 'por_cumplir', 'cumplida', 'no_cumplida', 'rechazada', 'cancelada', 'domingo_cumplido', 'domingo_no_cumplido'] }
    }
};

const empleadosFinancieraQuerySchema = {
    query: { campania_id: { tipo: 'entero' } }
};

// "Equipo hoy" (§68): sin filtros es su equipo; `alcance=todas` o `campania_id` para quien ve todas las campañas.
const equipoQuerySchema = {
    query: { alcance: { tipo: 'texto', enum: ['todas'] }, campania_id: { tipo: 'entero' } }
};

const jornadasEmpleadoSchema = {
    params: { empleadoId: { requerido: true, tipo: 'entero' } },
    query: { desde: { tipo: 'fecha' }, hasta: { tipo: 'fecha' } }
};

// Cambios de turno (§50). Qué campos aplican según el tipo (fecha y empleado2 en un intercambio;
// desde/hasta y plantilla, horas o descanso en un cambio de horario) lo valida el servicio.
const ESTADOS_CAMBIO_TURNO = ['pendiente', 'aprobada', 'rechazada'];

const solicitarCambioTurnoSchema = {
    body: {
        // 'libre' = días libres completos, novedad de asistencia del coordinador (§86).
        tipo: { requerido: true, enum: ['cambio_horario', 'intercambio', 'libre'] },
        // El general; con `items` cada caso puede traer el suyo (§145.1). El servicio exige que todos queden con uno.
        motivo: { tipo: 'texto' },
        // Uno (empleado_id) o varios (empleado_ids, cambio de turno y libre, §144); el servicio exige al menos uno.
        empleado_id: { tipo: 'entero' },
        empleado_ids: { tipo: 'array' },
        // Casos con su propia persona (o pareja), fechas y turno (§145); el servicio valida cada uno.
        items: { tipo: 'array' },
        empleado2_id: { tipo: 'entero' },
        fecha: { tipo: 'fecha' },
        desde: { tipo: 'fecha' },
        hasta: { tipo: 'fecha' },
        plantilla_id: { tipo: 'entero' },
        hora_entrada: { tipo: 'hora' },
        hora_salida: { tipo: 'hora' },
        minutos_almuerzo: { tipo: 'entero' },
        es_descanso: { tipo: 'booleano' }
    }
};

const aprobarVariasCambioTurnoSchema = {
    body: {
        ids: { requerido: true, tipo: 'array', minimo: 1 },
        comentario: { tipo: 'texto' }
    }
};

const estadoCambioTurnoQuerySchema = {
    query: { estado: { enum: ESTADOS_CAMBIO_TURNO } }
};

const financieraCambiosTurnoQuerySchema = {
    query: { estado: { enum: ESTADOS_CAMBIO_TURNO }, desde: { tipo: 'fecha' }, hasta: { tipo: 'fecha' } }
};

const plantillasCambioTurnoQuerySchema = {
    query: { empleadoId: { requerido: true, tipo: 'entero' } }
};

const horariosCambioTurnoQuerySchema = {
    query: {
        empleados: { requerido: true, tipo: 'texto' },
        desde: { requerido: true, tipo: 'fecha' },
        hasta: { requerido: true, tipo: 'fecha' }
    }
};

const aprobarCambioTurnoSchema = {
    params: { id: { requerido: true, tipo: 'entero' } },
    body: { comentario: { tipo: 'texto' } }
};

const rechazarCambioTurnoSchema = {
    params: { id: { requerido: true, tipo: 'entero' } },
    body: { motivo_rechazo: { requerido: true, tipo: 'texto' } }
};

// Ajuste de la primera marcación del molinete (§99): la cédula de la ficha y el día laboral.
const ajustePrimeraMarcacionSchema = {
    body: {
        cedula: { requerido: true, tipo: 'texto' },
        fecha: { requerido: true, tipo: 'fecha' }
    }
};

const miAjustePrimeraMarcacionSchema = {
    body: {
        cedula: { requerido: false, tipo: 'texto' },
        fecha: { requerido: true, tipo: 'fecha' }
    }
};

// Cambio de coordinador por el jefe (§135): personas, coordinador de destino y fecha efectiva (hoy o futura).
const cambioCoordinadorSchema = {
    body: {
        empleados: { requerido: true, tipo: 'array', minimo: 1 },
        destino_id: { requerido: true, tipo: 'entero' },
        fecha: { requerido: true, tipo: 'fecha' }
    }
};

const cancelarCambioCoordinadorSchema = {
    body: { ids: { requerido: true, tipo: 'array', minimo: 1 } }
};

module.exports = {
    horariosVistaEquipoQuerySchema,
    cambioCoordinadorSchema,
    cancelarCambioCoordinadorSchema,
    miAjustePrimeraMarcacionSchema,
    plantillaMallaQuerySchema,
    solicitarCambioTurnoSchema,
    aprobarVariasCambioTurnoSchema,
    estadoCambioTurnoQuerySchema,
    financieraCambiosTurnoQuerySchema,
    plantillasCambioTurnoQuerySchema,
    horariosCambioTurnoQuerySchema,
    aprobarCambioTurnoSchema,
    rechazarCambioTurnoSchema,
    periodoQuerySchema,
    novedadesEquipoQuerySchema,
    pasivoEquipoQuerySchema,
    retirosEquipoQuerySchema,
    retiroRmSchema,
    reporteFinancieraQuerySchema,
    empleadosFinancieraQuerySchema,
    equipoQuerySchema,
    jornadasEmpleadoSchema,
    iniciarPausaSchema,
    trazabilidadParamsSchema,
    rangoQuerySchema,
    solicitarHoraExtraSchema,
    previsualizarHoraExtraSchema,
    misHorasExtraQuerySchema,
    idParamSchema,
    empleadoIdParamSchema,
    trazabilidadEquipoParamsSchema,
    crearPlantillaSchema,
    actualizarPlantillaSchema,
    consultarHorariosQuerySchema,
    asignarHorarioSchema,
    actualizarAsignacionSchema,
    horariosWorkforceQuerySchema,
    entradasBiometricoQuerySchema,
    estadoBiometricoQuerySchema,
    plantillaMallaVistaEquipoQuerySchema,
    centrosWorkforceQuerySchema,
    plantillaMallaWorkforceQuerySchema,
    asignarHorarioWorkforceSchema,
    actualizarHorarioWorkforceSchema,
    bandejaHorasExtraQuerySchema,
    aprobarHoraExtraSchema,
    aprobarVariasHoraExtraSchema,
    rechazarHoraExtraSchema,
    vistaHorasExtraQuerySchema,
    eventoManualSchema,
    ajustePrimeraMarcacionSchema
};
