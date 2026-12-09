// ============================================================
// Functional Core · Lienzo de una sala
// Transformaciones inmutables: (estado, operación) -> nuevo estado | error
// Nunca se modifica el objeto recibido; siempre se crea uno nuevo.
// ============================================================
import { ok, fail } from './validation.js';
 
export const HISTORY_LIMIT = 200;
 
const PALETTE = ['#e5484d', '#1f6feb', '#2da44e', '#bf8700', '#8250df', '#d6409f', '#0e8a8a', '#f76b15'];
 
// Color estable para un usuario a partir de su id (misma entrada => misma salida)
export const colorFor = (id) => {
  const hash = [...String(id)].reduce((acc, ch) => (acc * 31 + ch.charCodeAt(0)) >>> 0, 7);
  return PALETTE[hash % PALETTE.length];
};
 
export const createRoom = (code) => ({ code, version: 0, elements: {}, users: {}, history: [] });
 
export const addUser = (room, user) => ({ ...room, users: { ...room.users, [user.clientId]: user } });
 
export const removeUser = (room, clientId) => {
  const { [clientId]: _removed, ...rest } = room.users;
  return { ...room, users: rest };
};
 
const omit = (obj, key) => {
  const { [key]: _removed, ...rest } = obj;
  return rest;
};
 
// Desplaza un elemento sin mutarlo
export const translate = (el, dx, dy) =>
  el.type === 'stroke'
    ? { ...el, points: el.points.map(([x, y]) => [x + dx, y + dy]) }
    : { ...el, x: el.x + dx, y: el.y + dy };
 
// Política de conflictos: hay conflicto si otro usuario cambió el elemento
// después de la versión que el cliente vio (baseVersion). Se aplica igual
// (última modificación aceptada gana) pero se deja constancia.
export const detectConflict = (el, baseVersion, actor) =>
  el.version > baseVersion && el.updatedBy !== actor.clientId
    ? { overwrote: el.updatedByName, previousVersion: el.version, baseVersion }
    : null;
 
// Función de orden superior: ejecuta fn solo si el elemento existe
const withElement = (room, id, fn) => {
  const el = room.elements[id];
  return el ? fn(el) : fail('NOT_FOUND', 'El elemento ya no existe (posiblemente fue eliminado)');
};
 
const handlers = {
  add: (room, op) => room.elements[op.element.id]
    ? fail('DUPLICATE_ID', 'Ya existe un elemento con ese id')
    : ok({ element: op.element, conflict: null }),
 
  move: (room, op, actor) => withElement(room, op.id, (el) =>
    ok({ element: translate(el, op.dx, op.dy), conflict: detectConflict(el, op.baseVersion, actor) })),
 
  update: (room, op, actor) => withElement(room, op.id, (el) =>
    'text' in op.patch && el.type !== 'note'
      ? fail('INVALID_OP', 'Solo las notas tienen texto')
      : ok({ element: { ...el, ...op.patch }, conflict: detectConflict(el, op.baseVersion, actor) })),
 
  delete: (room, op, actor) => withElement(room, op.id, (el) =>
    ok({ removedId: el.id, conflict: detectConflict(el, op.baseVersion, actor) }))
};
 
// Aplica una operación YA validada. El servidor es la autoridad: asigna la versión.
export const applyOperation = (room, op, actor, at) => {
  const handler = handlers[op.action];
  if (!handler) return fail('INVALID_OP', 'Acción desconocida');
  const result = handler(room, op, actor);
  if (!result.ok) return result;
 
  const version = room.version + 1;
  const { element, removedId, conflict } = result.value;
  const stamped = element
    ? { ...element, version, updatedBy: actor.clientId, updatedByName: actor.name, updatedAt: at }
    : null;
  const elements = stamped ? { ...room.elements, [stamped.id]: stamped } : omit(room.elements, removedId);
  const entry = { version, at, user: actor.name, action: op.action, elementId: stamped ? stamped.id : removedId, conflict };
  const history = [...room.history, entry].slice(-HISTORY_LIMIT);
 
  return ok({
    room: { ...room, version, elements, history },
    event: { version, action: op.action, element: stamped, removedId: removedId ?? null, entry }
  });
};
 
// Vista serializable del estado para enviar a un cliente que entra o se reconecta
export const toSnapshot = (room) => ({
  code: room.code,
  version: room.version,
  elements: Object.values(room.elements).sort((a, b) => a.version - b.version),
  users: Object.values(room.users),
  history: room.history.slice(-50)
});
