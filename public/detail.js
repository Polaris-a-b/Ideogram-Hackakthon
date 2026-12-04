// public/detail.js — "Fix details": drag a box over a logo, wordmark or piece of jewellery on the stage image,
// and the server redraws just that area at higher resolution (POST /api/edit/detail).
// Self-contained module: it adds its own button to the stage bar and reloads the page on success,
// so app.js boots from /api/session and shows the new step.

const frame = document.getElementById('frame');
const img = document.getElementById('stageImg');
const actionsBar = document.querySelector('.stage__actions');

if (frame && img && actionsBar) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'btn btn--quiet detail-btn';
  btn.textContent = 'Fix details';
  btn.title = 'Drag a box over a logo or piece of jewellery to sharpen it';
  btn.hidden = true;
  actionsBar.prepend(btn);

  const layer = document.createElement('div');
  layer.className = 'detail-layer';
  layer.hidden = true;
  layer.innerHTML = `
    <p class="detail-hint">Drag a box over the logo or detail</p>
    <div class="detail-box" hidden></div>
    <form class="detail-panel" hidden>
      <input class="input detail-text" maxlength="300" placeholder="What is it? e.g. NORTHLINE wordmark">
      <div class="detail-row">
        <button type="button" class="btn btn--quiet btn--sm detail-cancel">Cancel</button>
        <button type="submit" class="btn btn--primary btn--sm detail-go">Fix this area</button>
      </div>
      <p class="detail-error" hidden></p>
    </form>`;
  frame.appendChild(layer);

  const hint = layer.querySelector('.detail-hint');
  const boxEl = layer.querySelector('.detail-box');
  const panel = layer.querySelector('.detail-panel');
  const textIn = layer.querySelector('.detail-text');
  const goBtn = layer.querySelector('.detail-go');
  const errEl = layer.querySelector('.detail-error');

  let box = null;   // fractions of the image
  let drag = null;  // { x0, y0 } in layer px
  let busy = false;

  // Only offer it when the latest session image is on stage: not a bare house model, and not while
  // previewing an older history step (the server always edits the latest step).
  const caption = document.getElementById('caption');
  const previewing = () => !!caption && !caption.hidden && /preview/i.test(caption.textContent || '');
  const sync = () => {
    const show = !img.hidden && /\/outputs\//.test(img.getAttribute('src') || '') && !previewing();
    btn.hidden = !show;
    if (!show && !layer.hidden && !busy) close();
  };
  new MutationObserver(sync).observe(img, { attributes: true, attributeFilter: ['src', 'hidden'] });
  if (caption) new MutationObserver(sync).observe(caption, { attributes: true, childList: true, characterData: true, subtree: true });
  sync();

  // The image is object-fit: contain, so find the rectangle it is actually drawn in.
  function drawnRect() {
    const fr = frame.getBoundingClientRect();
    const nw = img.naturalWidth || 2, nh = img.naturalHeight || 3;
    const s = Math.min(fr.width / nw, fr.height / nh);
    const w = nw * s, h = nh * s;
    return { left: (fr.width - w) / 2, top: (fr.height - h) / 2, width: w, height: h, fr };
  }

  function open() {
    box = null;
    boxEl.hidden = true;
    panel.hidden = true;
    errEl.hidden = true;
    hint.hidden = false;
    layer.hidden = false;
    frame.classList.add('is-detailing');
    btn.classList.add('is-active');
  }
  function close() {
    layer.hidden = true;
    frame.classList.remove('is-detailing');
    btn.classList.remove('is-active');
    drag = null;
  }

  function point(e) {
    const r = drawnRect();
    const x = Math.min(Math.max(e.clientX - r.fr.left, r.left), r.left + r.width);
    const y = Math.min(Math.max(e.clientY - r.fr.top, r.top), r.top + r.height);
    return { x, y, r };
  }
  function drawBox(a, b) {
    const left = Math.min(a.x, b.x), top = Math.min(a.y, b.y);
    boxEl.style.left = `${left}px`;
    boxEl.style.top = `${top}px`;
    boxEl.style.width = `${Math.abs(a.x - b.x)}px`;
    boxEl.style.height = `${Math.abs(a.y - b.y)}px`;
    boxEl.hidden = false;
  }

  layer.addEventListener('pointerdown', (e) => {
    if (busy || panel.contains(e.target)) return;
    e.preventDefault();
    const p = point(e);
    drag = { x0: p.x, y0: p.y };
    panel.hidden = true;
    hint.hidden = true;
    drawBox(p, p);
    layer.setPointerCapture(e.pointerId);
  });
  layer.addEventListener('pointermove', (e) => {
    if (!drag) return;
    drawBox({ x: drag.x0, y: drag.y0 }, point(e));
  });
  layer.addEventListener('pointerup', (e) => {
    if (!drag) return;
    const p = point(e);
    const a = { x: drag.x0, y: drag.y0 };
    drag = null;
    const w = Math.abs(a.x - p.x), h = Math.abs(a.y - p.y);
    if (w < 8 || h < 8) { boxEl.hidden = true; hint.hidden = false; return; }
    const r = p.r;
    box = {
      x: (Math.min(a.x, p.x) - r.left) / r.width,
      y: (Math.min(a.y, p.y) - r.top) / r.height,
      w: w / r.width,
      h: h / r.height,
    };
    // Put the panel below the box, or above it if there's no room.
    const below = Math.max(a.y, p.y) + 10;
    panel.style.top = below + 120 < r.fr.height ? `${below}px` : `${Math.max(8, Math.min(a.y, p.y) - 120)}px`;
    panel.hidden = false;
    errEl.hidden = true;
    textIn.focus();
  });

  async function submit(e) {
    e.preventDefault();
    if (!box || busy) return;
    busy = true;
    goBtn.disabled = true;
    goBtn.textContent = 'Fixing… (10–30 s)';
    errEl.hidden = true;
    try {
      const res = await fetch('/api/edit/detail', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ box, text: textIn.value }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error?.message || 'That didn’t work. Please try again.');
      const studio = window.studio;
      if (studio?.applyImageResponse) {
        // Update the stage and filmstrip in place, keeping anything typed elsewhere in the panel.
        await studio.applyImageResponse(data);
        studio.render?.();
        busy = false;
        goBtn.disabled = false;
        goBtn.textContent = 'Fix this area';
        textIn.value = '';
        close();
      } else {
        location.reload(); // fallback: app.js re-reads /api/session and shows the new step
      }
    } catch (err) {
      errEl.textContent = err.message || 'That didn’t work. Please try again.';
      errEl.hidden = false;
      busy = false;
      goBtn.disabled = false;
      goBtn.textContent = 'Fix this area';
    }
  }

  btn.addEventListener('click', () => (layer.hidden ? open() : !busy && close()));
  panel.addEventListener('submit', submit);
  layer.querySelector('.detail-cancel').addEventListener('click', () => !busy && close());
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !layer.hidden && !busy) close(); });
}
