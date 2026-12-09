// ============================================================
// Functional Core · Reductor de salas
// Pensado para usarse con el operador scan de RxJS:
//   scan(reduceCommand, initialState)
// (estado, comando) -> { rooms, outcome }
// Cada sala vive en su propia clave => los eventos quedan aislados por sala.
// ============================================================
import { ok, fail, validateOperation } from './validation.js';
import { createRoom, addUser, removeUser, applyOperation, toSnapshot } from './board.js';
 
export const initialState = Object.freeze({ rooms: {}, outcome: null });
 
const unchanged = (rooms, cmd, result) => ({ rooms, outcome: { cmd, result } });
 
const reducers = {
  join: (rooms, cmd) => {
    const room = addUser(rooms[cmd.room] ?? createRoom(cmd.room), cmd.user);
    return {
      rooms: { ...rooms, [cmd.room]: room },
      outcome: { cmd, result: ok({ snapshot: toSnapshot(room), users: Object.values(room.users) }) }
    };
  },
 
  leave: (rooms, cmd) => {
    const current = rooms[cmd.room];
    if (!current) return unchanged(rooms, cmd, fail('NO_ROOM', 'La sala no existe'));
    // La sala se conserva aunque quede vacía: su estado sigue vigente mientras el servidor esté activo
    const room = removeUser(current, cmd.user.clientId);
    return {
      rooms: { ...rooms, [cmd.room]: room },
      outcome: { cmd, result: ok({ users: Object.values(room.users) }) }
    };
  },
 
  op: (rooms, cmd) => {
    const current = rooms[cmd.room];
    if (!current) return unchanged(rooms, cmd, fail('NO_ROOM', 'La sala no existe'));
    const valid = validateOperation(cmd.op);
    if (!valid.ok) return unchanged(rooms, cmd, valid);
    const applied = applyOperation(current, valid.value, cmd.user, cmd.at);
    if (!applied.ok) return unchanged(rooms, cmd, applied);
    return {
      rooms: { ...rooms, [cmd.room]: applied.value.room },
      outcome: { cmd, result: ok(applied.value.event) }
    };
  }
};
 
export const reduceCommand = (state, cmd) => {
  const reducer = reducers[cmd.kind];
  return reducer
    ? reducer(state.rooms, cmd)
    : unchanged(state.rooms, cmd, fail('UNKNOWN_COMMAND', `Comando desconocido: ${String(cmd.kind)}`));
};
