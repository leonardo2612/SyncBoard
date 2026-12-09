// ============================================================
// Pipeline reactivo (RxJS)
// Un único flujo de entrada (input$) del que se derivan varios flujos:
//   outcomes$ -> sincronización de salas (consumidor 1)
//   stats$    -> estadísticas de operaciones (consumidor 2)
//   cursors$  -> presencia con control de ráfagas (throttleTime)
//   metrics$  -> conteo de eventos cada 10 s (bufferTime)
// La lógica de negocio NO está aquí: el pipeline solo compone
// funciones puras del Functional Core.
// ============================================================
import {
    Subject, filter, map, scan, share, groupBy, mergeMap,
    throttleTime, debounceTime, bufferTime, asyncScheduler
} from 'rxjs';
import { reduceCommand, initialState } from '../core/rooms.js';
import { fail } from '../core/validation.js';
import { countByKind, accumulateStats, emptyStats } from '../core/protocol.js';

const COMMAND_KINDS = new Set(['join', 'leave', 'op']);

// Envoltura defensiva: si algo inesperado lanza una excepción, el flujo NO muere;
// se conserva el estado anterior y se devuelve un error explícito.
const safeReduce = (state, cmd) => {
    try {
        return reduceCommand(state, cmd);
    } catch (err) {
        return { rooms: state.rooms, outcome: { cmd, result: fail('INTERNAL', err.message) } };
    }
};

export const createPipeline = ({ now = () => Date.now(), cursorMs = 50, metricsMs = 10_000 } = {}) => {
    // Fuente de eventos: el shell (server.js) empuja aquí todo lo que llega por WebSocket
    const input$ = new Subject();

    // Comandos que cambian el estado: se ordenan y versionan en un único scan
    const outcomes$ = input$.pipe(
        filter((e) => COMMAND_KINDS.has(e.kind)),
        map((e) => ({ ...e, at: now() })),          // el reloj se inyecta (efecto) antes del núcleo
        scan(safeReduce, initialState),             // estado autoritativo de todas las salas
        map((state) => state.outcome),
        share()                                     // un solo cálculo, varios suscriptores
    );

    // Segundo consumidor de los mismos resultados: estadísticas acumuladas
    const stats$ = outcomes$.pipe(scan(accumulateStats, emptyStats));

    // Presencia: los cursores se limitan por usuario; NO pasan por el scan,
    // así que una ráfaga de cursores nunca retrasa ni elimina operaciones de edición
    const cursors$ = input$.pipe(
        filter((e) => e.kind === 'cursor'),
        groupBy((e) => e.user.clientId, { duration: (group$) => group$.pipe(debounceTime(60_000)) }),
        mergeMap((group$) => group$.pipe(throttleTime(cursorMs, asyncScheduler, { leading: true, trailing: true }))),
        share()
    );

    // Métricas de tráfico: cuántos eventos de cada tipo llegaron en cada ventana
    const metrics$ = input$.pipe(
        bufferTime(metricsMs),
        filter((batch) => batch.length > 0),
        map(countByKind)
    );

    return { input$, outcomes$, stats$, cursors$, metrics$ };
};
