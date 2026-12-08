// ============================================================
// Functional Core · Validaciones
// Funciones puras: reciben datos y devuelven un resultado explícito
//   { ok: true, value }  o  { ok: false, error: { code, message } }
// No tocan red, interfaz, reloj ni almacenamiento.
// ============================================================

export const LIMITS = Object.freeze({
    maxPoints: 2000,   // puntos máximos de un trazo
    maxText: 300,      // caracteres máximos de una nota
    maxCoord: 10000,   // coordenada máxima permitida
    maxName: 20,       // longitud máxima del nombre de usuario
    maxWidth: 50       // grosor máximo de un trazo
});

const ROOM_RE = /^[A-Z0-9]{4,8}$/;
const COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const ID_RE = /^[A-Za-z0-9_-]{6,64}$/;

// Constructores de resultados (evitan lanzar excepciones)
export const ok = (value) => ({ ok: true, value });
export const fail = (code, message) => ({ ok: false, error: { code, message } });

// Predicados pequeños y reutilizables
const isNum = (n) => typeof n === 'number' && Number.isFinite(n) && Math.abs(n) <= LIMITS.maxCoord;
const isId = (id) => typeof id === 'string' && ID_RE.test(id);
const isColor = (c) => typeof c === 'string' && COLOR_RE.test(c);
const isText = (t) => typeof t === 'string' && t.length <= LIMITS.maxText;
const isPoint = (p) => Array.isArray(p) && p.length === 2 && isNum(p[0]) && isNum(p[1]);
const toBaseVersion = (v) => (Number.isInteger(v) && v >= 0 ? v : 0);

export const validateRoomCode = (raw) => {
    const code = typeof raw === 'string' ? raw.trim().toUpperCase() : '';
    return ROOM_RE.test(code)
        ? ok(code)
        : fail('INVALID_ROOM', 'El código de sala debe tener de 4 a 8 letras o números');
};

export const validateUserName = (raw) => {
    const name = typeof raw === 'string' ? raw.trim().replace(/[<>]/g, '') : '';
    return name.length >= 1 && name.length <= LIMITS.maxName
        ? ok(name)
        : fail('INVALID_NAME', `El nombre debe tener entre 1 y ${LIMITS.maxName} caracteres`);
};

// Tabla de validadores por tipo de elemento (función de orden superior: lookup de funciones)
const shapeRules = {
    stroke: (e) => Array.isArray(e.points) && e.points.length >= 1 &&
        e.points.length <= LIMITS.maxPoints && e.points.every(isPoint) &&
        isNum(e.width) && e.width > 0 && e.width <= LIMITS.maxWidth,
    rect: (e) => isNum(e.x) && isNum(e.y) && isNum(e.w) && isNum(e.h) && e.w > 0 && e.h > 0,
    note: (e) => isNum(e.x) && isNum(e.y) && isText(e.text)
};

// Solo se copian los campos conocidos: el cliente no puede inyectar propiedades extra
const pickFields = {
    stroke: (e) => ({ type: 'stroke', points: e.points.map(([x, y]) => [x, y]), width: e.width, color: e.color }),
    rect: (e) => ({ type: 'rect', x: e.x, y: e.y, w: e.w, h: e.h, color: e.color }),
    note: (e) => ({ type: 'note', x: e.x, y: e.y, text: e.text, color: e.color })
};

export const validateElement = (el) => {
    if (!el || typeof el !== 'object') return fail('INVALID_ELEMENT', 'Elemento vacío');
    const rule = shapeRules[el.type];
    if (!rule) return fail('INVALID_ELEMENT', `Tipo de elemento no soportado: ${String(el.type)}`);
    if (!isId(el.id)) return fail('INVALID_ELEMENT', 'Identificador de elemento inválido');
    if (!isColor(el.color)) return fail('INVALID_ELEMENT', 'Color inválido');
    if (!rule(el)) return fail('INVALID_ELEMENT', `Datos inválidos para ${el.type}`);
    return ok({ id: el.id, ...pickFields[el.type](el) });
};

const validatePatch = (patch) => {
    if (!patch || typeof patch !== 'object') return fail('INVALID_OP', 'Cambio vacío');
    const clean = {};
    if ('text' in patch) {
        if (!isText(patch.text)) return fail('INVALID_OP', 'Texto inválido');
        clean.text = patch.text;
    }
    if ('color' in patch) {
        if (!isColor(patch.color)) return fail('INVALID_OP', 'Color inválido');
        clean.color = patch.color;
    }
    return Object.keys(clean).length > 0 ? ok(clean) : fail('INVALID_OP', 'No hay cambios');
};

// Cada acción tiene su propio validador; validateOperation solo despacha
const opValidators = {
    add: (op) => {
        const r = validateElement(op.element);
        return r.ok ? ok({ action: 'add', element: r.value }) : r;
    },
    move: (op) => isId(op.id) && isNum(op.dx) && isNum(op.dy)
        ? ok({ action: 'move', id: op.id, dx: op.dx, dy: op.dy, baseVersion: toBaseVersion(op.baseVersion) })
        : fail('INVALID_OP', 'Movimiento inválido'),
    update: (op) => {
        if (!isId(op.id)) return fail('INVALID_OP', 'Identificador inválido');
        const p = validatePatch(op.patch);
        return p.ok
            ? ok({ action: 'update', id: op.id, patch: p.value, baseVersion: toBaseVersion(op.baseVersion) })
            : p;
    },
    delete: (op) => isId(op.id)
        ? ok({ action: 'delete', id: op.id, baseVersion: toBaseVersion(op.baseVersion) })
        : fail('INVALID_OP', 'Identificador inválido')
};

export const validateOperation = (op) => {
    if (!op || typeof op !== 'object') return fail('INVALID_OP', 'Operación vacía');
    const validator = opValidators[op.action];
    return validator ? validator(op) : fail('INVALID_OP', `Acción desconocida: ${String(op.action)}`);
};
