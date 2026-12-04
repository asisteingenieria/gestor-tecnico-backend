const test = require('node:test');
const assert = require('node:assert/strict');
const { marcasHorario } = require('../../domain/asistencia/marcasHorario');

const dia = (extra) => ({
    solicitud_id: 7, users_company_id: 1, fecha: '2026-12-10', tipo: 'cambio_horario', estado: 'aprobada', motivo: 'Cita médica',
    empleado: 'ANA PEREZ', plantilla: null, hora_entrada: '10:00:00', hora_salida: '17:30:00', es_descanso: 0,
    anterior_hora_entrada: '06:00:00', anterior_hora_salida: '13:30:00', anterior_es_descanso: 0, anterior_plantilla: 'Mañana',
    ...extra
});

test('cambio de horario: turno de antes y el nuevo', () => {
    const { cambios } = marcasHorario({ diasSolicitud: [dia()] });
    assert.deepEqual(cambios[0], {
        id: 7, tipo: 'cambio_horario', estado: 'aprobada', users_company_id: 1, fecha: '2026-12-10',
        nuevo: { descanso: false, entrada: '10:00', salida: '17:30', plantilla: null },
        anterior: { descanso: false, entrada: '06:00', salida: '13:30', plantilla: 'Mañana' },
        con: null, motivo: 'Cita médica'
    });
});

test('intercambio: nombra a la otra persona aunque no esté en la grilla', () => {
    const mio = dia({ tipo: 'intercambio', solicitud_id: 9, estado: 'pendiente' });
    const otro = dia({ tipo: 'intercambio', solicitud_id: 9, users_company_id: 2, empleado: 'LUIS GIL' });
    const { cambios } = marcasHorario({ diasSolicitud: [mio], diasContraparte: [mio, otro] });
    assert.deepEqual(cambios[0].con, { users_company_id: 2, nombre: 'LUIS GIL' });
    assert.equal(cambios[0].estado, 'pendiente');
});

test('sin horario antes: anterior null; libre: descanso', () => {
    const { cambios } = marcasHorario({ diasSolicitud: [dia({ tipo: 'libre', es_descanso: 1, hora_entrada: '00:00:00', anterior_hora_entrada: null, anterior_es_descanso: null })] });
    assert.equal(cambios[0].anterior, null);
    assert.deepEqual(cambios[0].nuevo, { descanso: true, entrada: null, salida: null, plantilla: null });
});

test('horas extra con franja, clases y minutos aprobados', () => {
    const { horas_extra } = marcasHorario({
        horasExtra: [
            { idhora_extra: 3, users_company_id: 1, fecha: new Date('2026-12-10T00:00:00Z'), hora_inicio: '17:30:00', hora_fin: '19:30:00', estado: 'aprobada', motivo: 'Cierre', minutos_estimados: 120, minutos_aprobados: 90 },
            { idhora_extra: 4, users_company_id: 1, fecha: '2026-12-11', hora_inicio: '18:00:00', hora_fin: '20:00:00', estado: 'pendiente', motivo: null, minutos_estimados: 120, minutos_aprobados: null }
        ],
        tramos: [{ idhora_extra: 3, clase: 'extras_diurnas', minutos: 90 }, { idhora_extra: 3, clase: 'extras_nocturnas', minutos: 30 }]
    });
    assert.deepEqual(horas_extra[0], {
        id: 3, users_company_id: 1, fecha: '2026-12-10', estado: 'aprobada', hora_inicio: '17:30', hora_fin: '19:30', minutos: 90,
        clases: [{ clase: 'extras_diurnas', minutos: 90 }, { clase: 'extras_nocturnas', minutos: 30 }], motivo: 'Cierre'
    });
    assert.equal(horas_extra[1].minutos, 120);
    assert.deepEqual(horas_extra[1].clases, []);
});
