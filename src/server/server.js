// ============================================================
// Imperative Shell · Servidor HTTP + WebSocket
// Responsabilidades: abrir conexiones, leer/escribir sockets, reloj,
// logs y apagado. Las reglas del dominio viven en src/core y el
// procesamiento de eventos en pipeline.js.
// ============================================================
import express from 'express';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { WebSocketServer } from 'ws';
import { auditTime } from 'rxjs';

import { createPipeline } from './pipeline.js';
import { createConnections } from './connections.js';
import { parseMessage, parseJoin, parseCursor } from '../core/protocol.js';
import { colorFor } from '../core/board.js';

const PORT = Number(process.env.PORT) || 3000;
const HEARTBEAT_MS = 30_000;
const SHUTDOWN_TIMEOUT_MS = 3_000;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..', '..');

// ---------- HTTP: interfaz y WebSocket en el mismo origen (un solo enlace del túnel) ----------
const app = express();
app.use(express.static(path.join(ROOT, 'public')));
app.use('/vendor/rxjs', express.static(path.join(ROOT, 'node_modules', 'rxjs', 'dist', 'bundles')));
app.get('/health', (_req, res) => res.json({ ok: true, clients: connections.count() }));

const server = createServer(app);
const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 64 * 1024 });

const pipeline = createPipeline();
const connections = createConnections();
const log = (...args) => console.log(new Date().toISOString(), ...args);

// ---------- Efectos: qué hacer con cada resultado del núcleo ----------
const effects = {
    join: ({ cmd, result }) => {
        if (!result.ok) return connections.send(cmd.user.clientId, { type: 'error', error: result.error });
        connections.joinRoom(cmd.user.clientId, cmd.room);
        connections.send(cmd.user.clientId, { type: 'welcome', user: cmd.user, snapshot: result.value.snapshot });
        connections.broadcast(cmd.room, { type: 'presence', users: result.value.users });
        log(`[join] ${cmd.user.name} -> sala ${cmd.room}`);
    },
    leave: ({ cmd, result }) => {
        if (!result.ok) return;
        connections.broadcast(cmd.room, { type: 'presence', users: result.value.users });
        log(`[leave] ${cmd.user.name} <- sala ${cmd.room}`);
    },
    op: ({ cmd, result }) => {
        if (!result.ok) {
            return connections.send(cmd.user.clientId, { type: 'ack', opId: cmd.opId, ok: false, error: result.error });
        }
        const event = result.value;
        connections.send(cmd.user.clientId, { type: 'ack', opId: cmd.opId, ok: true, version: event.version, conflict: event.entry.conflict });
        connections.broadcast(cmd.room, { type: 'applied', ...event });
    }
};

// Suscripciones (se guardan para liberarlas al apagar)
const subscriptions = [
    pipeline.outcomes$.subscribe({
        next: (outcome) => {
            try { effects[outcome.cmd.kind]?.(outcome); } catch (err) { log('[effects] error', err.message); }
        },
        error: (err) => log('[outcomes$] error', err)
    }),
    pipeline.cursors$.subscribe({
        next: (e) => connections.broadcast(e.room, { type: 'cursor', clientId: e.user.clientId, name: e.user.name, color: e.user.color, x: e.x, y: e.y }, e.user.clientId),
        error: (err) => log('[cursors$] error', err)
    }),
    pipeline.stats$.pipe(auditTime(10_000)).subscribe((s) => log('[stats]', s)),
    pipeline.metrics$.subscribe((m) => log('[metrics 10s]', m))
];

// ---------- WebSocket: cada conexión es manejada por el event loop sin bloquear ----------
wss.on('connection', (ws, req) => {
    const clientId = randomUUID();
    let session = null; // { room, user }
    ws.isAlive = true;
    connections.register(clientId, ws);
    log(`[connect] ${clientId} desde ${req.socket.remoteAddress}`);

    const sendError = (error) => connections.send(clientId, { type: 'error', error });

    const leaveCurrent = () => {
        if (!session) return;
        connections.leaveRoom(clientId, session.room);
        pipeline.input$.next({ kind: 'leave', room: session.room, user: session.user });
        session = null;
    };

    // Enrutador de mensajes: solo traduce mensajes a eventos del pipeline
    const routes = {
        join: (msg) => {
            const parsed = parseJoin(msg);
            if (!parsed.ok) return sendError(parsed.error);
            leaveCurrent();
            const user = { clientId, name: parsed.value.name, color: colorFor(clientId) };
            session = { room: parsed.value.room, user };
            pipeline.input$.next({ kind: 'join', room: session.room, user });
        },
        op: (msg) => {
            if (!session) return sendError({ code: 'NOT_JOINED', message: 'Primero ingresa a una sala' });
            pipeline.input$.next({ kind: 'op', room: session.room, user: session.user, opId: String(msg.opId ?? ''), op: msg.op });
        },
        cursor: (msg) => {
            if (!session) return;
            const c = parseCursor(msg);
            if (c.ok) pipeline.input$.next({ kind: 'cursor', room: session.room, user: session.user, ...c.value });
        }
    };

    ws.on('message', (data) => {
        const parsed = parseMessage(data);
        if (!parsed.ok) return sendError(parsed.error);
        routes[parsed.value.type](parsed.value);
    });

    ws.on('pong', () => { ws.isAlive = true; });

    ws.on('close', () => {
        leaveCurrent();
        connections.unregister(clientId);
        log(`[disconnect] ${clientId}`);
    });

    ws.on('error', (err) => log(`[ws error] ${clientId}`, err.message));
});

// Heartbeat: detecta clientes caídos (wifi perdido, laptop suspendida) y los cierra
const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
        if (!ws.isAlive) { ws.terminate(); continue; }
        ws.isAlive = false;
        ws.ping();
    }
}, HEARTBEAT_MS);

// ---------- Apagado ordenado con espera asíncrona y límite de tiempo ----------
const timeout = (ms) => new Promise((_, reject) => setTimeout(() => reject(new Error(`timeout ${ms} ms`)), ms));
const closeHttp = () => new Promise((resolve) => server.close(() => resolve()));

const shutdown = async (signal) => {
    log(`[shutdown] ${signal} recibido, cerrando...`);
    clearInterval(heartbeat);
    for (const ws of wss.clients) ws.close(1001, 'Servidor apagándose');
    subscriptions.forEach((s) => s.unsubscribe());   // liberar suscripciones
    pipeline.input$.complete();
    wss.close();
    try {
        await Promise.race([closeHttp(), timeout(SHUTDOWN_TIMEOUT_MS)]);
        log('[shutdown] cerrado correctamente');
    } catch (err) {
        log('[shutdown] forzado:', err.message);
    }
    process.exit(0);
};

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

server.listen(PORT, () => log(`SyncBoard escuchando en http://localhost:${PORT}`));
