// ============================================================
// Functional Core · Protocolo y métricas
// Interpretación pura de mensajes entrantes y cálculo de estadísticas.
// ============================================================
import { ok, fail, validateRoomCode, validateUserName } from './validation.js';
 
export const CLIENT_MESSAGE_TYPES = Object.freeze(['join', 'op', 'cursor']);
 
// Texto crudo del WebSocket -> mensaje validado o error explícito
export const parseMessage = (raw) => {
  let msg;
  try {
    msg = JSON.parse(String(raw));
  } catch {
    return fail('BAD_JSON', 'El mensaje no es JSON válido');
  }
  if (!msg || typeof msg !== 'object' || !CLIENT_MESSAGE_TYPES.includes(msg.type)) {
    return fail('BAD_MESSAGE', 'Tipo de mensaje no soportado');
  }
  return ok(msg);
};
 
export const parseJoin = (msg) => {
  const room = validateRoomCode(msg.room);
  if (!room.ok) return room;
  const name = validateUserName(msg.name);
  if (!name.ok) return name;
  return ok({ room: room.value, name: name.value });
};
 
export const parseCursor = (msg) =>
  Number.isFinite(msg.x) && Number.isFinite(msg.y)
    ? ok({ x: Math.round(msg.x), y: Math.round(msg.y) })
    : fail('BAD_CURSOR', 'Cursor inválido');
 
// Métricas: cuenta eventos por tipo (usada con bufferTime en el pipeline)
export const countByKind = (events) =>
  events.reduce((acc, e) => ({ ...acc, [e.kind]: (acc[e.kind] ?? 0) + 1 }), {});
 
// Acumulador de estadísticas de resultados (usado con scan)
export const emptyStats = Object.freeze({ accepted: 0, rejected: 0, conflicts: 0 });
 
export const accumulateStats = (stats, outcome) => {
  if (outcome.cmd.kind !== 'op') return stats;
  if (!outcome.result.ok) return { ...stats, rejected: stats.rejected + 1 };
  return {
    ...stats,
    accepted: stats.accepted + 1,
    conflicts: stats.conflicts + (outcome.result.value.entry.conflict ? 1 : 0)
  };
};
