// ============================================================
// Cliente · Conexión WebSocket (periferia imperativa del navegador)
// - Reconexión automática con espera exponencial
// - Confirmación (ack) de cada operación con límite de tiempo
// ============================================================

export const newId = () =>
    (crypto.randomUUID ? crypto.randomUUID() : `id-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`);

// Misma dirección del sitio: ws:// en local, wss:// a través del túnel HTTPS
export const socketUrl = () => `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`;

export const createConnection = ({ url, onMessage, onStatus, ackTimeoutMs = 5000 }) => {
    let ws = null;
    let attempts = 0;
    let closedByUser = false;
    let joinMsg = null;
    const pending = new Map(); // opId -> { resolve, reject, timer }

    const raw = (obj) => {
        if (ws && ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify(obj));
            return true;
        }
        return false;
    };

    const settle = (msg) => {
        const p = pending.get(msg.opId);
        if (!p) return;
        clearTimeout(p.timer);
        pending.delete(msg.opId);
        if (msg.ok) p.resolve(msg);
        else p.reject(Object.assign(new Error(msg.error.message), { code: msg.error.code }));
    };

    const failPending = (reason) => {
        for (const [opId, p] of pending) {
            clearTimeout(p.timer);
            p.reject(new Error(reason));
            pending.delete(opId);
        }
    };

    const connect = () => {
        onStatus('connecting');
        ws = new WebSocket(url);

        ws.addEventListener('open', () => {
            attempts = 0;
            onStatus('online');
            if (joinMsg) raw(joinMsg); // al reconectar se vuelve a pedir el estado vigente de la sala
        });

        ws.addEventListener('message', (ev) => {
            let msg;
            try { msg = JSON.parse(ev.data); } catch { return; }
            if (msg.type === 'ack') settle(msg);
            onMessage(msg);
        });

        ws.addEventListener('close', () => {
            failPending('Conexión perdida antes de la confirmación');
            if (closedByUser) return onStatus('offline');
            const delay = Math.min(10_000, 500 * 2 ** attempts++); // 0.5s, 1s, 2s, 4s... máx 10s
            onStatus('reconnecting', delay);
            setTimeout(connect, delay);
        });

        ws.addEventListener('error', () => { /* el evento close se encarga de reconectar */ });
    };

    const join = (room, name) => {
        joinMsg = { type: 'join', room, name };
        if (!ws) connect(); else raw(joinMsg);
    };

    // Espera asíncrona real: la promesa se resuelve con el ack o se rechaza por timeout
    const sendOp = (op) => new Promise((resolve, reject) => {
        const opId = newId();
        if (!raw({ type: 'op', opId, op })) return reject(new Error('Sin conexión con el servidor'));
        const timer = setTimeout(() => {
            pending.delete(opId);
            reject(new Error(`Sin confirmación en ${ackTimeoutMs / 1000} s`));
        }, ackTimeoutMs);
        pending.set(opId, { resolve, reject, timer });
    });

    const sendCursor = (x, y) => raw({ type: 'cursor', x, y });

    const close = () => { closedByUser = true; ws?.close(); };

    // Cierra el socket SIN marcarlo como salida voluntaria => dispara la reconexión
    const simulateDrop = () => ws?.close();

    return { join, sendOp, sendCursor, close, simulateDrop };
};
