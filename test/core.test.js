// Pruebas automatizadas del núcleo funcional (node:test, sin dependencias extra)
// Ejecutar con:  npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
 
import { validateRoomCode, validateUserName, validateOperation } from '../src/core/validation.js';
import { createRoom, applyOperation, translate, toSnapshot } from '../src/core/board.js';
import { reduceCommand, initialState } from '../src/core/rooms.js';
import { parseMessage, accumulateStats, emptyStats, countByKind } from '../src/core/protocol.js';
 
const ana = { clientId: 'c-ana', name: 'Ana', color: '#1f6feb' };
const beto = { clientId: 'c-beto', name: 'Beto', color: '#e5484d' };
const note = { id: 'nota-001', type: 'note', x: 10, y: 20, text: 'Idea', color: '#ffd33d' };
 
// Helper: aplica una operación validada y devuelve el nuevo estado de la sala
const apply = (room, op, actor = ana) => {
  const valid = validateOperation(op);
  assert.equal(valid.ok, true, JSON.stringify(valid.error));
  return applyOperation(room, valid.value, actor, 1000);
};
 
test('el código de sala se normaliza y valida', () => {
  assert.deepEqual(validateRoomCode(' abc123 '), { ok: true, value: 'ABC123' });
  assert.equal(validateRoomCode('a b').ok, false);
  assert.equal(validateRoomCode('<script>').ok, false);
});
 
test('el nombre de usuario se limpia y limita', () => {
  assert.equal(validateUserName('  Leo  ').value, 'Leo');
  assert.equal(validateUserName('').ok, false);
  assert.equal(validateUserName('x'.repeat(30)).ok, false);
});
 
test('validateOperation rechaza tipos y campos inválidos', () => {
  assert.equal(validateOperation({ action: 'explode' }).ok, false);
  assert.equal(validateOperation({ action: 'add', element: { ...note, type: 'circle' } }).ok, false);
  assert.equal(validateOperation({ action: 'add', element: { ...note, color: 'red' } }).ok, false);
  assert.equal(validateOperation({ action: 'move', id: 'nota-001', dx: 'a', dy: 1 }).ok, false);
});
 
test('validateOperation descarta propiedades extra (no se inyectan campos)', () => {
  const r = validateOperation({ action: 'add', element: { ...note, admin: true } });
  assert.equal(r.ok, true);
  assert.equal('admin' in r.value.element, false);
});
 
test('agregar un elemento crea un estado nuevo sin mutar el anterior', () => {
  const room = createRoom('SALA1');
  const r = apply(room, { action: 'add', element: note });
  assert.equal(r.ok, true);
  assert.equal(room.version, 0);                       // el original no cambió
  assert.deepEqual(room.elements, {});
  assert.equal(r.value.room.version, 1);
  assert.equal(r.value.room.elements['nota-001'].updatedByName, 'Ana');
  assert.equal(r.value.room.history.length, 1);
});
 
test('no se permiten ids duplicados', () => {
  const room = apply(createRoom('SALA1'), { action: 'add', element: note }).value.room;
  const r = apply(room, { action: 'add', element: note });
  assert.equal(r.ok, false);
  assert.equal(r.error.code, 'DUPLICATE_ID');
});
 
test('mover y eliminar elementos', () => {
  let room = apply(createRoom('SALA1'), { action: 'add', element: note }).value.room;
  room = apply(room, { action: 'move', id: 'nota-001', dx: 5, dy: -5, baseVersion: 1 }).value.room;
  assert.equal(room.elements['nota-001'].x, 15);
  assert.equal(room.elements['nota-001'].y, 15);
  room = apply(room, { action: 'delete', id: 'nota-001', baseVersion: 2 }).value.room;
  assert.equal(room.elements['nota-001'], undefined);
  assert.equal(room.version, 3);
});
 
test('translate mueve todos los puntos de un trazo sin mutarlo', () => {
  const stroke = { type: 'stroke', points: [[0, 0], [1, 1]] };
  const moved = translate(stroke, 10, 10);
  assert.deepEqual(moved.points, [[10, 10], [11, 11]]);
  assert.deepEqual(stroke.points, [[0, 0], [1, 1]]);
});
 
test('conflicto: dos usuarios editan el mismo elemento desde la misma versión', () => {
  let room = apply(createRoom('SALA1'), { action: 'add', element: note }).value.room; // v1
  // Ana y Beto vieron la versión 1. Ana edita primero:
  const first = apply(room, { action: 'update', id: 'nota-001', patch: { text: 'Ana' }, baseVersion: 1 }, ana);
  assert.equal(first.value.event.entry.conflict, null);
  room = first.value.room; // v2
  // Beto edita con baseVersion 1 => conflicto, gana la última modificación aceptada
  const second = apply(room, { action: 'update', id: 'nota-001', patch: { text: 'Beto' }, baseVersion: 1 }, beto);
  assert.equal(second.ok, true);
  assert.equal(second.value.room.elements['nota-001'].text, 'Beto');
  assert.deepEqual(second.value.event.entry.conflict, { overwrote: 'Ana', previousVersion: 2, baseVersion: 1 });
});
 
test('conflicto: editar un elemento eliminado devuelve un error explícito', () => {
  let room = apply(createRoom('SALA1'), { action: 'add', element: note }).value.room;
  room = apply(room, { action: 'delete', id: 'nota-001', baseVersion: 1 }, ana).value.room;
  const r = apply(room, { action: 'move', id: 'nota-001', dx: 1, dy: 1, baseVersion: 1 }, beto);
  assert.equal(r.ok, false);
  assert.equal(r.error.code, 'NOT_FOUND');
});
 
test('reduceCommand aísla las salas', () => {
  const join = (room, user) => ({ kind: 'join', room, user, at: 1 });
  let s = reduceCommand(initialState, join('AAAA', ana));
  s = reduceCommand(s, join('BBBB', beto));
  s = reduceCommand(s, { kind: 'op', room: 'AAAA', user: ana, at: 2, op: { action: 'add', element: note } });
  assert.equal(s.outcome.result.ok, true);
  assert.equal(Object.keys(s.rooms.AAAA.elements).length, 1);
  assert.equal(Object.keys(s.rooms.BBBB.elements).length, 0);
});
 
test('al salir el último usuario la sala conserva su estado (recuperación)', () => {
  let s = reduceCommand(initialState, { kind: 'join', room: 'AAAA', user: ana, at: 1 });
  s = reduceCommand(s, { kind: 'op', room: 'AAAA', user: ana, at: 2, op: { action: 'add', element: note } });
  s = reduceCommand(s, { kind: 'leave', room: 'AAAA', user: ana, at: 3 });
  s = reduceCommand(s, { kind: 'join', room: 'AAAA', user: beto, at: 4 });
  const snap = s.outcome.result.value.snapshot;
  assert.equal(snap.elements.length, 1);
  assert.equal(snap.version, 1);
  assert.deepEqual(snap.users.map((u) => u.name), ['Beto']);
});
 
test('toSnapshot devuelve elementos ordenados por versión', () => {
  let room = apply(createRoom('S1S1'), { action: 'add', element: note }).value.room;
  room = apply(room, { action: 'add', element: { ...note, id: 'nota-002' } }).value.room;
  assert.deepEqual(toSnapshot(room).elements.map((e) => e.id), ['nota-001', 'nota-002']);
});
 
test('parseMessage reporta JSON inválido sin lanzar excepciones', () => {
  assert.equal(parseMessage('{malo').error.code, 'BAD_JSON');
  assert.equal(parseMessage('{"type":"hack"}').error.code, 'BAD_MESSAGE');
  assert.equal(parseMessage('{"type":"cursor","x":1,"y":2}').ok, true);
});
 
test('métricas puras: countByKind y accumulateStats', () => {
  assert.deepEqual(countByKind([{ kind: 'op' }, { kind: 'op' }, { kind: 'cursor' }]), { op: 2, cursor: 1 });
  const okOutcome = { cmd: { kind: 'op' }, result: { ok: true, value: { entry: { conflict: { overwrote: 'Ana' } } } } };
  const badOutcome = { cmd: { kind: 'op' }, result: { ok: false } };
  const stats = [okOutcome, badOutcome].reduce(accumulateStats, emptyStats);
  assert.deepEqual(stats, { accepted: 1, rejected: 1, conflicts: 1 });
});
