// ============================================================
// Cliente · Dibujo y geometría
// hitTest y bbox son funciones puras; draw* solo pintan en el canvas.
// ============================================================
 
export const NOTE_W = 180;
export const NOTE_H = 110;
 
// Caja que envuelve a un elemento (pura)
export const bbox = (el) => {
  if (el.type === 'stroke') {
    const xs = el.points.map((p) => p[0]);
    const ys = el.points.map((p) => p[1]);
    const pad = el.width / 2 + 4;
    return { x: Math.min(...xs) - pad, y: Math.min(...ys) - pad, w: Math.max(...xs) - Math.min(...xs) + pad * 2, h: Math.max(...ys) - Math.min(...ys) + pad * 2 };
  }
  if (el.type === 'note') return { x: el.x, y: el.y, w: NOTE_W, h: NOTE_H };
  return { x: el.x, y: el.y, w: el.w, h: el.h };
};
 
const inside = (b, x, y) => x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h;
 
// Devuelve el elemento superior bajo el punto (pura)
export const hitTest = (elements, x, y) =>
  [...elements].reverse().find((el) => inside(bbox(el), x, y)) ?? null;
 
// Normaliza un rectángulo dibujado hacia cualquier dirección (pura)
export const normalizeRect = (r) => ({
  ...r,
  x: Math.min(r.x, r.x + r.w), y: Math.min(r.y, r.y + r.h), w: Math.abs(r.w), h: Math.abs(r.h)
});
 
const wrapText = (ctx, text, maxWidth) => {
  const lines = [];
  for (const paragraph of text.split('\n')) {
    let line = '';
    for (const word of paragraph.split(' ')) {
      const test = line ? `${line} ${word}` : word;
      if (ctx.measureText(test).width > maxWidth && line) { lines.push(line); line = word; } else line = test;
    }
    lines.push(line);
  }
  return lines;
};
 
export const drawElement = (ctx, el, { selected = false, dx = 0, dy = 0 } = {}) => {
  ctx.save();
  ctx.translate(dx, dy);
  if (el.type === 'stroke') {
    ctx.strokeStyle = el.color; ctx.lineWidth = el.width; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    ctx.beginPath();
    el.points.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
    if (el.points.length === 1) ctx.lineTo(el.points[0][0] + 0.1, el.points[0][1]);
    ctx.stroke();
  } else if (el.type === 'rect') {
    ctx.strokeStyle = el.color; ctx.lineWidth = 3;
    ctx.strokeRect(el.x, el.y, el.w, el.h);
  } else if (el.type === 'note') {
    // Fondo claro del color elegido + borde fuerte: el texto siempre se lee
    ctx.fillStyle = '#ffffff'; ctx.fillRect(el.x, el.y, NOTE_W, NOTE_H);
    ctx.fillStyle = el.color; ctx.globalAlpha = 0.22;
    ctx.fillRect(el.x, el.y, NOTE_W, NOTE_H);
    ctx.globalAlpha = 1; ctx.strokeStyle = el.color; ctx.lineWidth = 2;
    ctx.strokeRect(el.x, el.y, NOTE_W, NOTE_H);
    ctx.fillStyle = '#1d1d1f'; ctx.font = '16px system-ui, sans-serif';
    wrapText(ctx, el.text, NOTE_W - 16).slice(0, 5).forEach((line, i) => ctx.fillText(line, el.x + 8, el.y + 24 + i * 20));
    if (el.updatedByName) {
      ctx.font = '11px system-ui, sans-serif'; ctx.fillStyle = 'rgba(0,0,0,.55)';
      ctx.fillText(`— ${el.updatedByName}`, el.x + 8, el.y + NOTE_H - 8);
    }
  }
  if (selected) {
    const b = bbox(el);
    ctx.setLineDash([6, 4]); ctx.strokeStyle = '#1f6feb'; ctx.lineWidth = 1.5;
    ctx.strokeRect(b.x - 2, b.y - 2, b.w + 4, b.h + 4);
  }
  ctx.restore();
};
 
export const drawCursor = (ctx, c) => {
  ctx.save();
  ctx.fillStyle = c.color;
  ctx.beginPath();
  ctx.moveTo(c.x, c.y); ctx.lineTo(c.x + 14, c.y + 5); ctx.lineTo(c.x + 5, c.y + 14); ctx.closePath();
  ctx.fill();
  ctx.font = '12px system-ui, sans-serif';
  const w = ctx.measureText(c.name).width + 10;
  ctx.fillRect(c.x + 14, c.y + 14, w, 18);
  ctx.fillStyle = '#fff';
  ctx.fillText(c.name, c.x + 19, c.y + 27);
  ctx.restore();
};
