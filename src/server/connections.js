// ============================================================
// Imperative Shell · Registro de conexiones
// Guarda qué socket pertenece a qué cliente y a qué sala.
// Aquí sí hay estado mutable (Map/Set) porque son efectos: sockets reales.
// ============================================================
import { WebSocket } from 'ws';

export const createConnections = () => {
    const sockets = new Map();   // clientId -> ws
    const members = new Map();   // roomCode -> Set<clientId>

    const isOpen = (ws) => ws && ws.readyState === WebSocket.OPEN;

    const register = (clientId, ws) => sockets.set(clientId, ws);

    const unregister = (clientId) => sockets.delete(clientId);

    const joinRoom = (clientId, room) => {
        if (!members.has(room)) members.set(room, new Set());
        members.get(room).add(clientId);
    };

    const leaveRoom = (clientId, room) => {
        const set = members.get(room);
        if (!set) return;
        set.delete(clientId);
        if (set.size === 0) members.delete(room);
    };

    const send = (clientId, payload) => {
        const ws = sockets.get(clientId);
        if (isOpen(ws)) ws.send(JSON.stringify(payload));
    };

    // Solo se envía a la sala indicada => aislamiento entre salas
    const broadcast = (room, payload, exceptId = null) => {
        const json = JSON.stringify(payload);
        for (const id of members.get(room) ?? []) {
            const ws = sockets.get(id);
            if (id !== exceptId && isOpen(ws)) ws.send(json);
        }
    };

    const count = () => sockets.size;

    return { register, unregister, joinRoom, leaveRoom, send, broadcast, count };
};
