// ============================================================
// Cliente · Aplicación (interfaz + eventos del usuario)
// Los eventos del puntero para cursores se procesan con RxJS
// (fromEvent -> map -> throttleTime) antes de enviarse.
// ============================================================
import { createConnection, newId, socketUrl } from './net.js';
import { drawElement, drawCursor, hitTest, normalizeRect } from './render.js';

const { fromEvent, map, filter, throttleTime } = window.rxjs;

const COLORS = ['#1d1d1f', '#1f6feb', '#e5484d', '#2da44e', '#bf8700', '#8250df', '#ffd33d', '#a2f0c4'];
const $ = (id) => document.getElementById(id);
const canvas = $('board');
const ctx = canvas.getContext('2d');

// Estado local de la vista (reflejo del estado autoritativo del servidor)
const state = {
    me: null, room: null, version: 0,
    elements: new Map(), users: [], history: [], cursors: new Map(),
    tool: 'pen', color: COLORS[1],
    draft: null, drag: null, selectedId: null
};

// ---------- Utilidades de interfaz ----------
const toast = (text, kind = '') => {
    const div = document.createElement('div');
    div.className = `toast ${kind}`;
    div.textContent = text;
    $('toasts').appendChild(div);
    setTimeout(() => div.remove(), 4000);
};

const time = (ms) => new Date(ms).toLocaleTimeString();
const ACTION_LABEL = { add: 'creó', move: 'movió', update: 'editó', delete: 'eliminó' };

let frameRequested = false;
const requestRender = () => {
    if (frameRequested) return;
    frameRequested = true;
    requestAnimationFrame(() => { frameRequested = false; render(); });
};

const render = () => {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    for (const el of state.elements.values()) {
        const dragging = state.drag && state.drag.id === el.id;
        drawElement(ctx, el, { selected: el.id === state.selectedId, dx: dragging ? state.drag.dx : 0, dy: dragging ? state.drag.dy : 0 });
    }
    if (state.draft) drawElement(ctx, state.draft.type === 'rect' ? normalizeRect(state.draft) : state.draft);
    for (const c of state.cursors.values()) drawCursor(ctx, c);
};

const renderUsers = () => {
    $('users').innerHTML = '';
    for (const u of state.users) {
        const li = document.createElement('li');
        li.innerHTML = `<span class="avatar" style="background:${u.color}"></span>`;
        li.append(u.name + (state.me && u.clientId === state.me.clientId ? ' (tú)' : ''));
        $('users').appendChild(li);
    }
};

const renderHistory = () => {
    $('version-label').textContent = `v${state.version}`;
    $('history').innerHTML = '';
    for (const h of [...state.history].reverse().slice(0, 40)) {
        const li = document.createElement('li');
        li.className = h.conflict ? 'conflict' : '';
        li.textContent = `v${h.version} · ${time(h.at)} · ${h.user} ${ACTION_LABEL[h.action] ?? h.action}` +
            (h.conflict ? ` (sobrescribió a ${h.conflict.overwrote})` : '');
        $('history').appendChild(li);
    }
};

const setStatus = (status, delay) => {
    $('status-dot').className = `dot ${status}`;
    const text = { connecting: 'Conectando…', online: 'En línea', offline: 'Desconectado', reconnecting: `Reconectando en ${Math.round((delay ?? 0) / 1000)} s…` };
    $('status-text').textContent = text[status] ?? status;
};

// ---------- Mensajes del servidor ----------
const handlers = {
    welcome: (msg) => {
        state.me = msg.user;
        state.version = msg.snapshot.version;
        state.elements = new Map(msg.snapshot.elements.map((e) => [e.id, e]));
        state.users = msg.snapshot.users;
        state.history = msg.snapshot.history;
        state.cursors.clear();
        $('join-screen').classList.add('hidden');
        $('board-screen').classList.remove('hidden');
        $('room-label').textContent = msg.snapshot.code;
        location.hash = msg.snapshot.code;
        renderUsers(); renderHistory(); requestRender();
        toast(`Sala ${msg.snapshot.code} sincronizada (v${msg.snapshot.version})`);
    },
    presence: (msg) => {
        state.users = msg.users;
        const ids = new Set(msg.users.map((u) => u.clientId));
        for (const id of state.cursors.keys()) if (!ids.has(id)) state.cursors.delete(id);
        renderUsers(); requestRender();
    },
    applied: (msg) => {
        if (msg.removedId) state.elements.delete(msg.removedId);
        else state.elements.set(msg.element.id, msg.element);
        state.version = msg.version;
        state.history = [...state.history, msg.entry].slice(-200);
        if (msg.entry.conflict) {
            toast(`Conflicto en v${msg.version}: ${msg.entry.user} sobrescribió el cambio de ${msg.entry.conflict.overwrote}`, 'warn');
        }
        renderHistory(); requestRender();
    },
    cursor: (msg) => { state.cursors.set(msg.clientId, msg); requestRender(); },
    error: (msg) => {
        if (!state.me) $('join-error').textContent = msg.error.message;
        else toast(msg.error.message, 'warn');
    }
};

const conn = createConnection({
    url: socketUrl(),
    onMessage: (msg) => handlers[msg.type]?.(msg),
    onStatus: setStatus
});

// Envía la operación y espera la confirmación del servidor (o el timeout)
const submit = async (op) => {
    try {
        const ack = await conn.sendOp(op);
        if (ack.conflict) toast(`Tu cambio se aplicó, pero sobrescribió el de ${ack.conflict.overwrote}`, 'warn');
    } catch (err) {
        toast(`Operación no aplicada: ${err.message}`, 'warn');
    }
};

// ---------- Coordenadas del lienzo (el canvas lógico es 1600x900 en todos los dispositivos) ----------
const toBoardPoint = (ev) => {
    const r = canvas.getBoundingClientRect();
    return [Math.round((ev.clientX - r.left) * (canvas.width / r.width)), Math.round((ev.clientY - r.top) * (canvas.height / r.height))];
};

// ---------- Herramientas ----------
canvas.addEventListener('pointerdown', (ev) => {
    if (!state.me) return;
    canvas.setPointerCapture(ev.pointerId);
    const [x, y] = toBoardPoint(ev);
    const hit = hitTest(state.elements.values(), x, y);

    if (state.tool === 'pen') state.draft = { id: newId(), type: 'stroke', points: [[x, y]], width: 3, color: state.color };
    if (state.tool === 'rect') state.draft = { id: newId(), type: 'rect', x, y, w: 0, h: 0, color: state.color };
    if (state.tool === 'note') {
        const text = prompt('Texto de la nota:');
        if (text) submit({ action: 'add', element: { id: newId(), type: 'note', x, y, text: text.slice(0, 300), color: state.color } });
    }
    if (state.tool === 'move' && hit) {
        state.selectedId = hit.id;
        state.drag = { id: hit.id, start: [x, y], dx: 0, dy: 0, baseVersion: hit.version };
    }
    if (state.tool === 'erase' && hit) submit({ action: 'delete', id: hit.id, baseVersion: hit.version });
    requestRender();
});

canvas.addEventListener('pointermove', (ev) => {
    if (!state.draft && !state.drag) return;
    const [x, y] = toBoardPoint(ev);
    if (state.draft?.type === 'stroke') state.draft.points.push([x, y]);
    if (state.draft?.type === 'rect') { state.draft.w = x - state.draft.x; state.draft.h = y - state.draft.y; }
    if (state.drag) { state.drag.dx = x - state.drag.start[0]; state.drag.dy = y - state.drag.start[1]; }
    requestRender();
});

const finishPointer = () => {
    const { draft, drag } = state;
    state.draft = null; state.drag = null;
    if (draft?.type === 'stroke') {
        const step = Math.ceil(draft.points.length / 2000); // respetar el límite del servidor
        submit({ action: 'add', element: { ...draft, points: draft.points.filter((_, i) => i % step === 0) } });
    }
    if (draft?.type === 'rect') {
        const r = normalizeRect(draft);
        if (r.w > 3 && r.h > 3) submit({ action: 'add', element: r });
    }
    if (drag && (drag.dx || drag.dy)) submit({ action: 'move', id: drag.id, dx: drag.dx, dy: drag.dy, baseVersion: drag.baseVersion });
    requestRender();
};
canvas.addEventListener('pointerup', finishPointer);
canvas.addEventListener('pointercancel', finishPointer);

// Doble clic sobre una nota: editar texto
canvas.addEventListener('dblclick', (ev) => {
    const [x, y] = toBoardPoint(ev);
    const hit = hitTest(state.elements.values(), x, y);
    if (hit?.type !== 'note') return;
    const baseVersion = hit.version; // versión que vio este usuario al empezar a editar
    const text = prompt('Editar nota:', hit.text);
    if (text !== null) submit({ action: 'update', id: hit.id, patch: { text: text.slice(0, 300) }, baseVersion });
});

// ---------- Flujo reactivo de presencia (RxJS) ----------
const cursorSubscription = fromEvent(canvas, 'pointermove').pipe(
    filter(() => state.me !== null),
    map(toBoardPoint),
    throttleTime(40) // máx. ~25 envíos/s por cliente; el servidor vuelve a limitar
).subscribe(([x, y]) => conn.sendCursor(x, y));

// ---------- Controles ----------
$('tools').addEventListener('click', (ev) => {
    const btn = ev.target.closest('button[data-tool]');
    if (!btn) return;
    state.tool = btn.dataset.tool;
    state.selectedId = null;
    document.querySelectorAll('#tools button').forEach((b) => b.classList.toggle('active', b === btn));
    requestRender();
});

COLORS.forEach((c) => {
    const b = document.createElement('button');
    b.className = `swatch${c === state.color ? ' active' : ''}`;
    b.style.background = c;
    b.title = c;
    b.addEventListener('click', () => {
        state.color = c;
        document.querySelectorAll('.swatch').forEach((s) => s.classList.toggle('active', s === b));
    });
    $('colors').appendChild(b);
});

const randomRoom = () => {
    $('room-input').value = Math.random().toString(36).slice(2, 8).toUpperCase();
};
$('new-room-btn').addEventListener('click', randomRoom);
$('private-room-btn').addEventListener('click', randomRoom);

$('join-form').addEventListener('submit', (ev) => {
    ev.preventDefault();
    $('join-error').textContent = '';
    conn.join($('room-input').value.trim().toUpperCase(), $('name-input').value.trim());
});

$('drop-btn').addEventListener('click', () => { toast('Conexión cerrada a propósito: probando reconexión…'); conn.simulateDrop(); });

$('leave-btn').addEventListener('click', () => {
    cursorSubscription.unsubscribe(); // liberar la suscripción al dejar de necesitarla
    conn.close();
    location.hash = '';
    location.reload();
});

// Si el enlace trae #CODIGO, se rellena la sala
if (location.hash.length > 1) $('room-input').value = location.hash.slice(1).toUpperCase();
