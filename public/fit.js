// Adjust fit: pick a garment, one part of it (e.g. sleeves), a direction and an amount.
// Renders into #fitPanel (inside the Dress step) and calls POST /api/edit/fit.
// Reuses app.js's run()/api()/applyImageResponse() via window.studio so the busy overlay,
// error toasts and history behave exactly like every other edit.

const panel = document.getElementById('fitPanel');

const GARMENTS = ['jacket', 'top', 'trousers', 'skirt', 'dress'];
const PART_NAMES = {
  overall: 'Overall size',
  sleeves: 'Sleeves',
  length: 'Length',
  shoulders: 'Shoulders',
  waist: 'Waist',
  legs: 'Legs',
};
const CHANGES = {
  overall: ['smaller', 'larger'],
  sleeves: ['shorter', 'longer', 'slimmer', 'looser'],
  length: ['shorter', 'longer'],
  shoulders: ['slimmer', 'looser'],
  waist: ['slimmer', 'looser'],
  legs: ['shorter', 'longer', 'slimmer', 'looser'],
};
const CHANGE_LABEL = { smaller: 'Smaller', larger: 'Larger', shorter: 'Shorter', longer: 'Longer', slimmer: 'Slimmer', looser: 'Looser' };
const AMOUNTS = [
  { id: 'slight', label: 'A little' },
  { id: 'moderate', label: 'Noticeably' },
  { id: 'large', label: 'A lot' },
];

const isBottom = (g) => /trouser|pant|jean|legging|short|jogger|chino|tight/i.test(g);
const isSkirt = (g) => /skirt/i.test(g);
function partsFor(garment) {
  if (isBottom(garment)) return ['overall', 'waist', 'legs'];
  if (isSkirt(garment)) return ['overall', 'waist', 'length'];
  return ['overall', 'sleeves', 'length', 'shoulders', 'waist'];
}

const st = { garment: 'jacket', part: 'sleeves', change: 'shorter', amount: 'moderate' };

function h(tag, attrs = {}, text) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  if (text !== undefined) n.textContent = text;
  return n;
}

function radioGroup(label, items, current, onPick, cls = 'chips') {
  const g = h('div', { class: cls, role: 'radiogroup', 'aria-label': label });
  for (const it of items) {
    const b = h('button', {
      type: 'button',
      class: cls === 'chips' ? 'chip' : 'segmented__opt',
      role: 'radio',
      'aria-checked': String(it.id === current),
    }, it.label);
    b.addEventListener('click', () => onPick(it.id));
    g.append(b);
  }
  return g;
}

function field(labelText, control, forId) {
  const f = h('div', { class: 'field' });
  f.append(h(forId ? 'label' : 'span', forId ? { class: 'field__label', for: forId } : { class: 'field__label' }, labelText), control);
  return f;
}

let input; // garment input survives re-renders so typing keeps focus

function render() {
  const parts = partsFor(st.garment);
  if (!parts.includes(st.part)) st.part = parts.includes('sleeves') ? 'sleeves' : parts[parts.length - 1];
  if (!CHANGES[st.part].includes(st.change)) st.change = CHANGES[st.part][0];

  const body = h('div', { class: 'fit__body' });

  const wrap = h('div');
  wrap.append(input);
  const sugg = h('div', { class: 'chips fit__garments' });
  for (const g of GARMENTS) {
    const b = h('button', { type: 'button', class: 'chip chip--suggest', 'aria-pressed': String(st.garment === g) }, g);
    if (st.garment === g) b.classList.add('is-active');
    b.addEventListener('click', () => { input.value = g; st.garment = g; render(); });
    sugg.append(b);
  }
  wrap.append(sugg);
  body.append(field('Garment', wrap, 'fitGarment'));

  body.append(field('Part', radioGroup('Part to adjust', parts.map((p) => ({ id: p, label: PART_NAMES[p] })), st.part, (p) => { st.part = p; render(); })));

  const ch = radioGroup('Adjustment', CHANGES[st.part].map((c) => ({ id: c, label: CHANGE_LABEL[c] })), st.change, (c) => { st.change = c; render(); }, 'segmented');
  ch.style.gridTemplateColumns = `repeat(${CHANGES[st.part].length}, 1fr)`;
  body.append(field('Adjustment', ch));

  const am = radioGroup('Amount', AMOUNTS, st.amount, (a) => { st.amount = a; render(); }, 'segmented');
  am.style.gridTemplateColumns = 'repeat(3, 1fr)';
  body.append(field('Amount', am));

  body.append(paintControls());

  const btn = h('button', { type: 'button', class: 'btn btn--primary btn--block', 'data-key': 'fit', 'data-busy-label': 'Tailoring…' });
  btn.append(h('span', { class: 'btn__label' }, 'Apply fit'));
  btn.addEventListener('click', apply);
  body.append(btn);

  panel.querySelector('.fit__body')?.remove();
  panel.append(body);
  // Let app.js sync disabled/loading state for the new button.
  window.studio?.render?.();
}

async function apply() {
  const s = window.studio;
  if (!s) return;
  const garment = (input.value || '').trim() || 'jacket';
  const payload = { garment, part: st.part, change: st.change, amount: st.amount };
  const what = st.part === 'overall' ? garment : `${garment} ${PART_NAMES[st.part].toLowerCase()}`;
  const mask = paint.on && paint.dirty ? await maskBlob() : null;
  let body = { json: payload };
  if (mask) {
    const form = new FormData();
    for (const [k, v] of Object.entries(payload)) form.append(k, v);
    form.append('mask', mask, 'mask.png');
    body = { form };
  }
  let ok = false;
  await s.run('fit', `Adjusting fit: ${what} ${st.change}${mask ? ' (painted area)' : ''}`, async () => {
    await s.applyImageResponse(await s.api('/api/edit/fit', { method: 'POST', ...body }));
    ok = true;
  });
  if (ok && paint.on) setPaint(false); // the image changed; a stale mask would no longer line up
}

/* ───────── Paint-to-edit brush ─────────
   A canvas laid exactly over the displayed stage image, at the image's natural resolution.
   Painted pixels become the edit mask (black = change, white = keep), so Ideogram can only
   alter the painted area — e.g. just the last few centimetres of each sleeve. */
const BRUSHES = [
  { id: 14, label: 'S' },
  { id: 28, label: 'M' },
  { id: 48, label: 'L' },
];
const paint = { on: false, dirty: false, erase: false, size: 28, canvas: null, last: null, src: null };
const frame = document.getElementById('frame');
const stageImg = document.getElementById('stageImg');

function paintControls() {
  const box = h('div', { class: 'fit__paint' });
  const toggle = h('button', { type: 'button', class: 'btn btn--quiet btn--sm fit__paint-toggle', 'aria-pressed': String(paint.on) });
  toggle.append(h('span', { class: 'btn__label' }, paint.on ? 'Stop painting' : 'Paint the area to change'));
  toggle.addEventListener('click', () => setPaint(!paint.on));
  box.append(toggle);
  if (!paint.on) {
    box.append(h('p', { class: 'hint' }, 'Optional, for precise changes: paint over the exact area on the image, e.g. the end of each sleeve. Only that area will change.'));
    return box;
  }
  const tools = h('div', { class: 'fit__paint-tools' });
  const sizes = radioGroup('Brush size', BRUSHES, paint.size, (v) => { paint.size = v; render(); }, 'segmented');
  sizes.style.gridTemplateColumns = 'repeat(3, 1fr)';
  sizes.classList.add('fit__brush');
  const erase = h('button', { type: 'button', class: 'chip', role: 'switch', 'aria-checked': String(paint.erase) }, 'Erase');
  erase.addEventListener('click', () => { paint.erase = !paint.erase; render(); });
  const clear = h('button', { type: 'button', class: 'chip' }, 'Clear');
  clear.addEventListener('click', clearPaint);
  tools.append(sizes, erase, clear);
  box.append(tools);
  box.append(h('p', { class: 'hint' },
    st.change === 'longer'
      ? 'Paint where the fabric should extend to, e.g. from the cuff down over the wrist.'
      : 'Paint over the part that should change, plus a little around it.'));
  return box;
}

function contentRect() {
  // The stage image uses object-fit: contain, so find the drawn image inside the frame.
  const fw = frame.clientWidth, fh = frame.clientHeight;
  const nw = stageImg.naturalWidth, nh = stageImg.naturalHeight;
  if (!nw || !nh || !fw || !fh) return null;
  const k = Math.min(fw / nw, fh / nh);
  const w = nw * k, hgt = nh * k;
  return { left: (fw - w) / 2, top: (fh - hgt) / 2, width: w, height: hgt, nw, nh };
}

function placeCanvas() {
  const c = paint.canvas;
  if (!c) return;
  const r = contentRect();
  if (!r || stageImg.hidden) { c.hidden = true; return; }
  c.hidden = false;
  if (c.width !== r.nw || c.height !== r.nh) { c.width = r.nw; c.height = r.nh; paint.dirty = false; }
  Object.assign(c.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
}

function toImage(e) {
  const b = paint.canvas.getBoundingClientRect();
  return { x: ((e.clientX - b.left) * paint.canvas.width) / b.width, y: ((e.clientY - b.top) * paint.canvas.height) / b.height, k: paint.canvas.width / b.width };
}

function stroke(from, to) {
  const ctx = paint.canvas.getContext('2d');
  ctx.globalCompositeOperation = paint.erase ? 'destination-out' : 'source-over';
  ctx.strokeStyle = ctx.fillStyle = '#1d5c5e';
  ctx.lineCap = ctx.lineJoin = 'round';
  ctx.lineWidth = paint.size * to.k;
  ctx.beginPath();
  if (from) { ctx.moveTo(from.x, from.y); ctx.lineTo(to.x, to.y); ctx.stroke(); }
  else { ctx.arc(to.x, to.y, ctx.lineWidth / 2, 0, Math.PI * 2); ctx.fill(); }
  if (!paint.erase) paint.dirty = true;
}

function makeCanvas() {
  const c = h('canvas', { class: 'fit-paint', 'aria-label': 'Paint the area to change' });
  c.addEventListener('pointerdown', (e) => {
    if (document.body.querySelector('.overlay:not([hidden])')) return; // an edit is running
    c.setPointerCapture(e.pointerId);
    const p = toImage(e);
    stroke(null, p);
    paint.last = p;
  });
  c.addEventListener('pointermove', (e) => {
    if (!paint.last) return;
    const p = toImage(e);
    stroke(paint.last, p);
    paint.last = p;
  });
  const end = () => { paint.last = null; };
  c.addEventListener('pointerup', end);
  c.addEventListener('pointercancel', end);
  frame.append(c);
  return c;
}

function clearPaint() {
  if (paint.canvas) paint.canvas.getContext('2d').clearRect(0, 0, paint.canvas.width, paint.canvas.height);
  paint.dirty = false;
}

function setPaint(on) {
  if (on && !stageImg.src) return;
  // Edits apply to the latest image, so leave any history preview first.
  const back = document.getElementById('backToLatest');
  if (on && back && !back.hidden && !back.disabled) back.click();
  paint.on = on;
  if (on) {
    if (!paint.canvas) paint.canvas = makeCanvas();
    paint.src = stageImg.currentSrc || stageImg.src;
    clearPaint();
    placeCanvas();
  } else if (paint.canvas) {
    paint.canvas.remove();
    paint.canvas = null;
    paint.dirty = false;
  }
  frame.classList.toggle('is-painting', on);
  render();
}

// Black where painted, white elsewhere, at the image's natural size.
function maskBlob() {
  const c = paint.canvas;
  const m = h('canvas');
  m.width = c.width;
  m.height = c.height;
  const ctx = m.getContext('2d');
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, m.width, m.height);
  ctx.globalCompositeOperation = 'destination-in';
  ctx.drawImage(c, 0, 0);
  ctx.globalCompositeOperation = 'destination-over';
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, m.width, m.height);
  return new Promise((ok) => m.toBlob(ok, 'image/png'));
}

if (frame && stageImg) {
  new ResizeObserver(placeCanvas).observe(frame);
  // A new image on stage (another edit, undo, history click) invalidates the painting.
  stageImg.addEventListener('load', () => {
    if (!paint.on) return;
    if ((stageImg.currentSrc || stageImg.src) !== paint.src) setPaint(false);
    else placeCanvas();
  });
}

if (panel) {
  panel.append(h('h3', { class: 'fit__title' }, 'Adjust fit'));
  panel.append(h('p', { class: 'hint' }, 'Change one part at a time, e.g. just the sleeves.'));
  input = h('input', { class: 'input', id: 'fitGarment', type: 'text', autocomplete: 'off', maxlength: '40', value: st.garment, placeholder: 'e.g. jacket' });
  input.addEventListener('input', () => {
    const before = partsFor(st.garment).join();
    st.garment = input.value.trim();
    if (partsFor(st.garment).join() !== before) render();
  });
  render();
}
