// House Model Studio — front end (vanilla ES module, no dependencies).
// Every route / body / response follows CONTRACT.md.

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

const TIMEOUT_MS = 150_000;
const MAX_PRODUCTS = 4;
const SIZES = ['XS', 'S', 'M', 'L', 'XL'];
const DEFAULT_SIZE = 'M';
const HEX_RE = /^#?([0-9a-f]{6})$/i;

const SWATCHES = [
  { hex: '#1F6F5C', name: 'Glacier teal' },
  { hex: '#111214', name: 'Black' },
  { hex: '#4A4F55', name: 'Graphite' },
  { hex: '#E6DFD1', name: 'Bone' },
  { hex: '#2F4A3A', name: 'Forest' },
  { hex: '#1F3B73', name: 'Sapphire' },
  { hex: '#C4502B', name: 'Ember' },
  { hex: '#7A1F2B', name: 'Bordeaux' },
];

const CROP_NAMES = { square: 'Square 1:1', portrait: 'Portrait 4:5', story: 'Story 9:16', landscape: 'Landscape 16:9' };

const MSG = {
  network: "Can't reach the studio server. Check that it's running, then try again.",
  timeout: 'That took longer than 150 seconds, so we stopped waiting. Please try again.',
  unexpected: 'The server sent an unexpected response. Please try again.',
  generic: 'Something went wrong. Please try again.',
};

/* ───────── State ───────── */
const state = {
  status: { mock: false, features: {} },
  brands: [],
  brand: null,
  models: { woman: null, man: null },
  modelChoice: 'woman',
  candidates: null,          // { model, urls: [a, b] }
  session: null,
  previewId: null,           // historyId being previewed (not current)
  products: [],              // { id, file, url, size }
  tweakRef: null,            // { file, url }
  hex: SWATCHES[0].hex,
  scene: null,               // selected ad scene id
  scenePicked: false,        // true when the user clicked the setting card (not the auto-selected first one)
  sceneBeforeRef: null,      // auto-selected setting set aside while a reference ad is attached
  framing: 'waist',          // ad framing: detail | bust | waist | full | reference (only with adRef)
  framingBeforeRef: null,    // framing to restore when the reference ad is removed
  adRef: null,               // optional reference ad { file, url }
  ideasOpen: false,          // "More ideas" expanded
  importTitle: '',           // title of the last imported product page
  outfitTitle: '',           // title of the last outfit link imported in step 2
  busy: null,                // { key, step, start, overlay }
  displayed: null,           // url currently in the stage <img>
  imgFailed: false,
};

/* ───────── API ───────── */
class ApiError extends Error {
  constructor(message, code = 'internal', status = 0) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

function statusFallback(status) {
  if (status === 409) return 'Another edit is still running. Give it a moment, then try again.';
  if (status === 413) return 'Those images are too large to upload. Try smaller files.';
  if (status === 404) return "The studio server doesn't support that yet.";
  if (status >= 500) return 'The studio server hit a problem. Please try again.';
  return MSG.generic;
}

async function request(path, { method = 'GET', json, form, timeout = TIMEOUT_MS } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout);
  try {
    const init = { method, signal: ctrl.signal, headers: { Accept: 'application/json' } };
    if (json !== undefined) {
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(json);
    } else if (form) {
      init.body = form;
    }
    const res = await fetch(path, init);
    return res;
  } catch (err) {
    if (err?.name === 'AbortError') throw new ApiError(MSG.timeout, 'timeout');
    throw new ApiError(MSG.network, 'network');
  } finally {
    clearTimeout(timer);
  }
}

async function readError(res) {
  let data = null;
  try { data = await res.json(); } catch { /* non-JSON */ }
  const message = typeof data?.error?.message === 'string' && data.error.message.trim()
    ? data.error.message
    : statusFallback(res.status);
  return new ApiError(message, data?.error?.code || 'internal', res.status);
}

async function api(path, opts) {
  const res = await request(path, opts);
  if (!res.ok) throw await readError(res);
  try {
    return await res.json();
  } catch {
    throw new ApiError(MSG.unexpected, 'bad_response', res.status);
  }
}

/* ───────── Helpers ───────── */
function bust(url) {
  if (!url || url.includes('?')) return url;   // server already versions model URLs
  return url + '?v=' + Date.now();
}

function preload(url) {
  return new Promise((resolve, reject) => {
    if (!url) return reject(new Error('no url'));
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => {
      if (img.decode) img.decode().then(resolve, resolve);
      else resolve();
    };
    img.onerror = () => reject(new Error('load failed'));
    img.src = url;
  });
}
const preloadQuiet = (url) => preload(url).catch(() => {});

const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : '');
const normHex = (v) => {
  const m = HEX_RE.exec(String(v || '').trim());
  return m ? '#' + m[1].toUpperCase() : null;
};
function brandName(id) {
  return state.brands.find((b) => b.id === id)?.name || (id === 'arcteryx' ? "Arc'teryx" : cap(id || ''));
}
const uid = () => Math.random().toString(36).slice(2, 10);

/* ───────── Elements ───────── */
const el = {
  mockBadge: $('#mockBadge'),
  modelOpts: $$('[data-model]'),
  modelEmpty: $('#modelEmpty'),
  modelCard: $('#modelCard'),
  modelThumb: $('#modelThumb'),
  brandChips: $('#brandChips'),
  startHint: $('#startHint'),
  lockNote: $('#lockNote'),
  hair: $('#hairInput'),
  makeup: $('#makeupInput'),
  dropzone: $('#dropzone'),
  productInput: $('#productInput'),
  products: $('#products'),
  productCount: $('#productCount'),
  importInput: $('#importInput'),
  brandImportInput: $('#brandImportInput'),
  brandImportFrom: $('#brandImportFrom'),
  importFrom: $('#importFrom'),
  item: $('#itemInput'),
  swatches: $('#swatches'),
  picker: $('#colourPicker'),
  hexInput: $('#hexInput'),
  hexWrap: $('#hexWrap'),
  colourName: $('#colourName'),
  tweak: $('#tweakInput'),
  tweakRefAdd: $('#tweakRefAdd'),
  tweakRefInput: $('#tweakRefInput'),
  tweakRefItem: $('#tweakRefItem'),
  tweakRefImg: $('#tweakRefImg'),
  tweakRefName: $('#tweakRefName'),
  tweakRefRemove: $('#tweakRefRemove'),
  stepVideo: $('#stepVideo'),
  stepScene: $('#stepScene'),
  scenes: $('#scenes'),
  sceneField: $('#sceneField'),
  sceneHint: $('#sceneHint'),
  framing: $('#framing'),
  framingOpts: $$('[data-framing]'),
  headline: $('#headlineInput'),
  adDesc: $('#adDescInput'),
  adDescCount: $('#adDescCount'),
  adIdeasRow: $('#adIdeasRow'),
  adIdeas: $('#adIdeas'),
  adRef: $('#adRef'),
  adRefDrop: $('#adRefDrop'),
  adRefInput: $('#adRefInput'),
  adRefItem: $('#adRefItem'),
  adRefImg: $('#adRefImg'),
  adRefRemove: $('#adRefRemove'),
  cropNum: $('#cropNum'),
  videoNum: $('#videoNum'),
  lockText: $('#lockText'),
  videoEl: $('#videoEl'),
  ctxTitle: $('#ctxTitle'),
  ctxSub: $('#ctxSub'),
  undoGroup: $('#undoGroup'),
  downloadBtn: $('#downloadBtn'),
  toast: $('#toast'),
  toastMsg: $('#toastMsg'),
  toastClose: $('#toastClose'),
  frame: $('#frame'),
  stageImg: $('#stageImg'),
  empty: $('#empty'),
  emptyTitle: $('#emptyTitle'),
  emptySub: $('#emptySub'),
  caption: $('#caption'),
  candidates: $('#candidates'),
  candidateBtns: $$('[data-candidate]'),
  cancelCandidates: $('#cancelCandidates'),
  overlay: $('#overlay'),
  overlayStep: $('#overlayStep'),
  overlayHint: $('#overlayHint'),
  overlayElapsed: $('#overlayElapsed'),
  history: $('#history'),
  historyEmpty: $('#historyEmpty'),
  backToLatest: $('#backToLatest'),
};

/* ───────── Toast ───────── */
let toastTimer = null;
function showToast(message, { kind = 'error', ms = 9000 } = {}) {
  clearTimeout(toastTimer);
  el.toastMsg.textContent = message || MSG.generic;
  el.toast.classList.toggle('is-info', kind === 'info');
  el.toast.setAttribute('role', kind === 'info' ? 'status' : 'alert');
  el.toast.hidden = false;
  // restart the entry animation
  el.toast.style.animation = 'none';
  void el.toast.offsetWidth;
  el.toast.style.animation = '';
  if (ms) toastTimer = setTimeout(hideToast, ms);
}
function hideToast() {
  clearTimeout(toastTimer);
  el.toast.hidden = true;
}

/* ───────── Busy handling ───────── */
let tick = null;
async function run(key, step, fn, { overlay = true, hint = 'Usually 10–30 s' } = {}) {
  if (state.busy) return;
  hideToast();
  state.busy = { key, step, start: Date.now(), overlay, hint };
  render();
  tick = setInterval(renderElapsed, 1000);
  try {
    await fn();
  } catch (err) {
    showToast(err instanceof ApiError ? err.message : MSG.generic);
  } finally {
    clearInterval(tick);
    state.busy = null;
    render();
  }
}

function renderElapsed() {
  if (!state.busy) return;
  const s = Math.floor((Date.now() - state.busy.start) / 1000);
  el.overlayElapsed.textContent = `${s} s`;
}

/* ───────── Session updates ───────── */
async function refreshSession() {
  const data = await api('/api/session', { timeout: 20_000 });
  state.session = data?.session || null;
}

// Handle any "image response" ({ imageUrl, historyId, label, canUndo, canRedo }).
async function applyImageResponse(r) {
  if (!r || typeof r.imageUrl !== 'string') throw new ApiError(MSG.unexpected, 'bad_response');
  await preloadQuiet(r.imageUrl);           // swap only once the new image is ready
  state.previewId = null;
  state.candidates = null;
  try {
    await refreshSession();
  } catch { /* fall back to a local update below */ }
  const s = state.session;
  if (!s || s.historyId !== r.historyId) {
    const base = s || { brand: state.brand, model: state.modelChoice, history: [] };
    const history = Array.isArray(base.history) ? base.history.slice() : [];
    if (!history.some((h) => h.historyId === r.historyId)) {
      history.push({ historyId: r.historyId, imageUrl: r.imageUrl, label: r.label });
    }
    state.session = { ...base, ...r, history };
  }
}

/* ───────── Actions ───────── */
const BLOCKED_MSG = 'This site blocks page reading. Right-click a product photo, choose Copy Image Address, and paste that link here, or drag the photo straight into the tray.';
const FALLBACK_DOMAINS = { arcteryx: ['arcteryx.com'], gucci: ['gucci.com'] };

function looksLikeImageUrl(u) {
  try {
    const x = new URL(u);
    return /\.(png|jpe?g|webp|avif|gif)$/i.test(x.pathname) || /^media\./i.test(x.hostname) || /\/(style|images)\//i.test(x.pathname);
  } catch {
    return false;
  }
}

function brandFromUrl(u) {
  let host = '';
  try { host = new URL(u).hostname.toLowerCase(); } catch { return null; }
  for (const b of state.brands) {
    const list = Array.isArray(b.domains) && b.domains.length ? b.domains : FALLBACK_DOMAINS[b.id] || [];
    const hit = list.some((d) => {
      const dom = String(d).toLowerCase().replace(/^www\./, '');
      return dom && (host === dom || host.endsWith('.' + dom));
    });
    if (hit) return b.id;
  }
  return null;
}

// Some sites (e.g. media.gucci.com) refuse the server but allow the browser: fetch the photo here.
async function browserFetchImage(u) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 30_000);
  try {
    const res = await fetch(u, { mode: 'cors', credentials: 'omit', signal: ctrl.signal });
    if (!res.ok) throw new Error('bad status');
    const blob = await res.blob();
    const type = blob.type || '';
    if (!/^image\//i.test(type)) throw new Error('not an image');
    let name = 'product';
    try { name = decodeURIComponent(new URL(u).pathname.split('/').pop() || 'product'); } catch { /* keep default */ }
    if (!/\.[a-z0-9]{2,5}$/i.test(name)) name += '.' + (type.split('/')[1] || 'png').replace('jpeg', 'jpg').replace(/\+.*$/, '');
    return new File([blob], name, { type });
  } finally {
    clearTimeout(timer);
  }
}

// Turns a pasted or dropped link into image Files without touching the Dress tray.
// The server imports it first; if the server can't fetch a direct image link, the browser
// fetches it (CORS). Resolves to { files, offered, viaBrowser, title, brand }.
async function fetchLinkImages(url, {
  max = 1,
  name = (i, ext) => `image-${i + 1}.${ext}`,
  blocked = BLOCKED_MSG,
  empty = "That page didn't have any product photos we could use. Try another link, or upload photos.",
  failed = "The product photos couldn't be loaded. Please try again.",
} = {}) {
  let r = null;
  try {
    r = await api('/api/product/import', { method: 'POST', json: { url } });
  } catch (err) {
    if (!(err instanceof ApiError) || !['import_failed', 'bad_request'].includes(err.code)) throw err;
    if (!looksLikeImageUrl(url)) throw err.code === 'import_failed' ? new ApiError(blocked, 'blocked') : err;
    let file;
    try {
      file = await browserFetchImage(url);
    } catch {
      throw new ApiError(blocked, 'blocked');
    }
    return { files: [file], offered: 1, viaBrowser: true, title: '', brand: null };
  }
  const urls = Array.isArray(r?.images) ? r.images.filter((u) => typeof u === 'string' && u) : [];
  if (!urls.length) throw new ApiError(empty, 'bad_response');
  const files = [];
  for (const [i, u] of urls.slice(0, Math.max(max, 1)).entries()) {
    try {
      const res = await request(u, { timeout: 30_000 });
      if (!res.ok) continue;
      const blob = await res.blob();
      let type = blob.type || '';
      if (!/^image\//i.test(type)) {
        const ext = (/\.(png|jpe?g|webp)(?:$|\?)/i.exec(u) || [])[1] || 'png';
        type = ext.toLowerCase() === 'png' ? 'image/png' : ext.toLowerCase() === 'webp' ? 'image/webp' : 'image/jpeg';
      }
      const ext = type.split('/')[1].replace('jpeg', 'jpg');
      files.push(new File([blob], name(i, ext), { type }));
    } catch { /* skip this photo */ }
  }
  if (!files.length) throw new ApiError(failed, 'bad_response');
  return {
    files,
    offered: urls.length,
    viaBrowser: false,
    title: typeof r.title === 'string' ? r.title.trim() : '',
    brand: typeof r.brand === 'string' ? r.brand.trim().toLowerCase() : '',
  };
}

// Shared by the Brand-step and Dress-step link rows and by links dropped on the tray.
function importFromUrl(url, { key = 'importLink', inputEl = null } = {}) {
  if (state.products.length >= MAX_PRODUCTS) {
    showToast(`The tray already has ${MAX_PRODUCTS} photos. Remove one to import more.`, { kind: 'info', ms: 5000 });
    return;
  }
  run(key, 'Importing product', async () => {
    const base = state.products.length;
    const got = await fetchLinkImages(url, {
      max: MAX_PRODUCTS - base,
      name: (i, ext) => `product-${base + i + 1}.${ext}`,
    });
    addProducts(got.files, got.offered);
    let id;
    if (got.viaBrowser) {
      id = brandFromUrl(url);
      let host = '';
      try { host = new URL(url).hostname.replace(/^www\./, ''); } catch { /* ignore */ }
      state.importTitle = id ? brandName(id) : host;
    } else {
      state.importTitle = got.title;
      id = state.brands.some((b) => b.id === got.brand) ? got.brand : brandFromUrl(url);
    }
    if (id) state.brand = id;
    if (key === 'importOutfit') state.outfitTitle = state.importTitle;
    if (inputEl) inputEl.value = '';
  }, { overlay: false });
}

/* Reference ad (optional, Ad scene step): style and composition only, never its clothing. */
const AD_REF_MAX_BYTES = 15 * 1024 * 1024;
const AD_REF_BLOCKED = "That site won't share the image. Save it, then choose the file here, or drag the image itself in.";
const IMAGE_TYPES = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', avif: 'image/avif', gif: 'image/gif', bmp: 'image/bmp', tif: 'image/tiff', tiff: 'image/tiff', heic: 'image/heic', heif: 'image/heif' };

function setAdRef(file) {
  if (file) {
    if (!isImageFile(file)) {
      showToast('The reference ad must be an image file (JPEG, PNG, WebP…).', { kind: 'info', ms: 5000 });
      return;
    }
    if (file.size > AD_REF_MAX_BYTES) {
      showToast('That reference image is over 15 MB. Try a smaller copy.', { kind: 'info', ms: 5000 });
      return;
    }
    if (!/^image\//i.test(file.type || '')) {
      // Some systems leave the type blank (e.g. HEIC); the server only accepts image/* uploads.
      const ext = (/\.([a-z0-9]+)$/i.exec(file.name || '') || [])[1]?.toLowerCase();
      file = new File([file], file.name, { type: IMAGE_TYPES[ext] || 'image/png' });
    }
  }
  if (state.adRef) URL.revokeObjectURL(state.adRef.url);
  const had = !!state.adRef;
  state.adRef = file ? { file, url: URL.createObjectURL(file) } : null;
  if (file) {
    // Attaching a reference selects "Match reference"; remember the framing to restore.
    if (state.framing !== 'reference') state.framingBeforeRef = state.framing;
    state.framing = 'reference';
    // The reference sets the setting: set aside the auto-selected card so it isn't sent (a clicked card still is).
    if (state.scene && !state.scenePicked) {
      state.sceneBeforeRef = state.scene;
      state.scene = null;
      state.sceneCleared = true;
    }
  } else if (had) {
    if (state.framing === 'reference') state.framing = state.framingBeforeRef || 'waist';
    // Bring back the auto-selected setting unless a card was clicked meanwhile.
    if (state.sceneBeforeRef && !state.scene) {
      state.scene = state.sceneBeforeRef;
      state.sceneCleared = false;
    }
  }
  if (!file) {
    state.framingBeforeRef = null;
    state.sceneBeforeRef = null;
  }
  render();
}

function adRefFromLink(url) {
  run('adRef', 'Fetching the reference ad', async () => {
    const got = await fetchLinkImages(url, {
      max: 1,
      name: (i, ext) => `reference-ad.${ext}`,
      blocked: AD_REF_BLOCKED,
      empty: "That link didn't have an image we could use. Drag the image itself in, or choose a file.",
      failed: "The reference image couldn't be loaded. Please try again.",
    });
    setAdRef(got.files[0]);
  }, { overlay: false });
}

// Files win over links; a link is fetched (server first, then the browser).
function adRefFromTransfer(dt, { quietIfEmpty = false } = {}) {
  if (!dt) return false;
  const files = [...(dt.files || [])];
  if (files.length) {
    setAdRef(files.find(isImageFile) || files[0]);
    return true;
  }
  const url = droppedUrl(dt);
  if (url) {
    adRefFromLink(url);
    return true;
  }
  if (!quietIfEmpty) showToast('Drop an image file, or an ad image dragged from another tab.', { kind: 'info', ms: 5000 });
  return false;
}

const actions = {
  candidates() {
    const model = state.modelChoice;
    const recast = !!state.models[model];
    run(recast ? 'recast' : 'candidates', `Generating two ${model} candidates`, async () => {
      const r = await api('/api/setup/candidates', { method: 'POST', json: { model } });
      const urls = Array.isArray(r?.candidates) ? r.candidates.filter((u) => typeof u === 'string') : [];
      if (urls.length < 2) throw new ApiError(MSG.unexpected, 'bad_response');
      await Promise.all(urls.slice(0, 2).map(preloadQuiet));
      state.candidates = { model, urls: urls.slice(0, 2) };
      state.previewId = null;
    });
  },

  choose(idx) {
    const c = state.candidates;
    if (!c) return;
    run(`choose-${idx}`, 'Saving your house model', async () => {
      const r = await api('/api/setup/choose', { method: 'POST', json: { model: c.model, candidateUrl: c.urls[idx] } });
      if (!r || typeof r.imageUrl !== 'string') throw new ApiError(MSG.unexpected, 'bad_response');
      const url = bust(r.imageUrl);
      await preloadQuiet(url);
      state.models[c.model] = url;
      state.candidates = null;
      const next = state.session ? 'Use “Start over” in step 2 to style the new model.' : 'Start a session in step 2 to style it.';
      showToast(`${cap(c.model)} house model saved. ${next}`, { kind: 'info', ms: 6000 });
    }, { hint: 'Just a moment' });
  },

  start() {
    const model = state.modelChoice;
    const brand = state.brand;
    run('start', 'Starting your session', async () => {
      const r = await api('/api/session/start', { method: 'POST', json: { brand, model } });
      await applyImageResponse(r);
    }, { hint: 'Just a moment' });
  },

  hair() {
    const hair = el.hair.value.trim();
    const makeup = el.makeup.value.trim();
    // Both empty is fine: the server falls back to the brand's default look.
    run('hair', 'Styling hair & makeup', async () => {
      await applyImageResponse(await api('/api/edit/hair-makeup', { method: 'POST', json: { hair, makeup } }));
    });
  },

  dress() {
    if (!state.products.length) {
      showToast('Add at least one product photo first.', { kind: 'info', ms: 5000 });
      return;
    }
    const form = new FormData();
    for (const p of state.products) {
      form.append('images[]', p.file, p.file.name);
      form.append('sizes[]', p.size);
    }
    run('dress', 'Dressing the model', async () => {
      await applyImageResponse(await api('/api/edit/dress', { method: 'POST', form }));
    });
  },

  importOutfit() {
    actions.importLink(el.brandImportInput, 'importOutfit');
  },

  importLink(inputEl = el.importInput, key = 'importLink') {
    const url = inputEl.value.trim();
    if (!url) {
      showToast('Paste a product page link first.', { kind: 'info', ms: 5000 });
      inputEl.focus();
      return;
    }
    importFromUrl(url, { key, inputEl });
  },

  colour() {
    const item = el.item.value.trim();
    const hex = normHex(state.hex);
    if (!item) {
      showToast('Name the item to recolour, for example “jacket”.', { kind: 'info', ms: 5000 });
      el.item.focus();
      return;
    }
    if (!hex) {
      showToast('Enter a colour as a 6-digit hex code, for example #1F6F5C.', { kind: 'info', ms: 5000 });
      el.hexInput.focus();
      return;
    }
    run('colour', `Recolouring the ${item}`, async () => {
      await applyImageResponse(await api('/api/edit/colour', { method: 'POST', json: { item, hex } }));
    });
  },

  tweak() {
    const text = el.tweak.value.trim();
    if (!text) {
      showToast('Describe the tweak you want first.', { kind: 'info', ms: 5000 });
      el.tweak.focus();
      return;
    }
    const form = new FormData();
    form.append('text', text);
    if (state.tweakRef) form.append('image', state.tweakRef.file, state.tweakRef.file.name);
    run('tweak', 'Applying your tweak', async () => {
      await applyImageResponse(await api('/api/edit/tweak', { method: 'POST', form }));
    });
  },

  scene() {
    const scene = state.scene;
    const description = adDescription();
    const ref = state.adRef;
    if (!scene && !description && !ref) {
      showToast('Describe the ad, pick a setting or add a reference ad.', { kind: 'info', ms: 5000 });
      el.adDesc.focus();
      return;
    }
    const headline = el.headline.value.trim().slice(0, 60);
    if (ref) {
      // With a reference ad: multipart, same fields plus the "reference" file.
      const form = new FormData();
      form.append('framing', state.framing);
      if (description) form.append('description', description);
      if (scene) form.append('scene', scene);
      if (headline) form.append('headline', headline);
      form.append('reference', ref.file, ref.file.name);
      run('scene', 'Creating ad photo', async () => {
        let r;
        try {
          r = await api('/api/edit/scene', { method: 'POST', form });
        } catch (err) {
          // A server that predates reference ads ignores multipart and finds no brief at all.
          if (err instanceof ApiError && err.code === 'bad_request' && /pick a scene or describe/i.test(err.message)) {
            throw new ApiError('Reference ads need the latest studio server. Restart it, or remove the reference to create the ad.', 'bad_request', err.status);
          }
          throw err;
        }
        await applyImageResponse(r);
      });
      return;
    }
    const body = { framing: state.framing === 'reference' ? state.framingBeforeRef || 'waist' : state.framing };
    if (description) body.description = description;
    if (scene) body.scene = scene;
    if (headline) body.headline = headline;
    run('scene', 'Creating ad photo', async () => {
      await applyImageResponse(await api('/api/edit/scene', { method: 'POST', json: body }));
    });
  },

  crop(preset) {
    run(`crop-${preset}`, `Cropping to ${CROP_NAMES[preset] || preset}`, async () => {
      await applyImageResponse(await api('/api/crop', { method: 'POST', json: { preset } }));
    }, { hint: 'A second or two' });
  },

  undo() {
    run('undo', 'Undoing', async () => {
      await applyImageResponse(await api('/api/undo', { method: 'POST' }));
    }, { overlay: false });
  },

  redo() {
    run('redo', 'Redoing', async () => {
      await applyImageResponse(await api('/api/redo', { method: 'POST' }));
    }, { overlay: false });
  },

  download() {
    run('download', 'Preparing download', async () => {
      const res = await request('/api/download');
      if (!res.ok) throw await readError(res);
      const type = res.headers.get('content-type') || '';
      if (!type.startsWith('image/')) throw new ApiError("The download didn't come back as an image. Please try again.", 'bad_response');
      const blob = await res.blob();
      const cd = res.headers.get('content-disposition') || '';
      const match = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(cd);
      const name = match ? decodeURIComponent(match[1]) : `house-model-${state.session?.historyId ?? 'image'}.png`;
      const href = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = href;
      a.download = name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(href), 10_000);
    }, { overlay: false });
  },

  video() {
    run('video', 'Rendering a short video', async () => {
      const r = await api('/api/video', { method: 'POST', json: { preset: 'default' } });
      if (!r?.jobId) throw new ApiError(MSG.unexpected, 'bad_response');
      const deadline = Date.now() + 5 * 60_000;
      while (Date.now() < deadline) {
        await new Promise((res) => setTimeout(res, 3000));
        const s = await api(`/api/video/${encodeURIComponent(r.jobId)}`, { timeout: 20_000 });
        if (s?.videoUrl && (s.status === 'done' || s.status === 'complete' || s.status === 'completed' || s.status === 'succeeded' || !s.status)) {
          el.videoEl.src = s.videoUrl;
          el.videoEl.hidden = false;
          el.videoEl.play?.().catch(() => {});
          return;
        }
        if (s?.status === 'failed' || s?.status === 'error') throw new ApiError('The video could not be made this time. Please try again.', 'ideogram_error');
      }
      throw new ApiError(MSG.timeout, 'timeout');
    }, { hint: 'Usually 1–2 min' });
  },
};

/* ───────── Rendering ───────── */
function render() {
  renderStatus();
  renderModel();
  renderBrand();
  renderLocks();
  renderProducts();
  renderColour();
  renderTweakRef();
  renderScenes();
  renderAdRef();
  renderButtons();
  renderStage();
  renderHistory();
  renderOverlay();
}

// Scenes and ad ideas follow the running session's brand, else the selected brand chip.
function adBrand() {
  const id = state.session?.brand || state.brand;
  return state.brands.find((x) => x.id === id) || null;
}

function brandScenes() {
  const b = adBrand();
  return Array.isArray(b?.scenes) ? b.scenes.filter((sc) => sc && sc.id) : [];
}

const MAX_AD_IDEAS = 12;
const AD_IDEAS_SHOWN = 4;    // the rest sit behind "More ideas" so the panel stays compact
const AD_DESC_MAX = 500;

function brandAdIdeas() {
  const b = adBrand();
  if (!Array.isArray(b?.adIdeas)) return [];
  return b.adIdeas
    .filter((i) => i && typeof i.text === 'string' && i.text.trim())
    .map((i) => ({ label: String(i.label || '').trim() || i.text.trim().slice(0, 28), text: i.text.trim() }))
    .slice(0, MAX_AD_IDEAS);
}

const adDescription = () => el.adDesc.value.trim().slice(0, AD_DESC_MAX);

function renderStatus() {
  el.mockBadge.hidden = !state.status.mock;
  const f = state.status.features || {};
  el.undoGroup.hidden = !f.undo || !state.session;
  el.stepVideo.hidden = !f.video;
  const showScene = !!f.scene || state.brands.some((b) => (Array.isArray(b.scenes) && b.scenes.length) || (Array.isArray(b.adIdeas) && b.adIdeas.length));
  el.stepScene.hidden = !showScene;
  el.cropNum.textContent = showScene ? '8' : '7';
  el.videoNum.textContent = showScene ? '9' : '8';
  el.lockText.textContent = `Steps 3–${showScene ? 8 : 7} unlock once a session has started.`;
}

function renderScenes() {
  const scenes = brandScenes();
  // The setting is optional, but the first one is pre-selected so Create ad works straight away;
  // clicking the selected card clears it (remembered in state.sceneCleared).
  if (state.scene && !scenes.some((sc) => sc.id === state.scene)) { state.scene = null; state.sceneCleared = false; state.scenePicked = false; }
  if (!state.scene && !state.sceneCleared && scenes.length) {
    if (!state.adRef) state.scene = scenes[0].id;
    else { state.sceneBeforeRef = scenes[0].id; state.sceneCleared = true; } // a reference ad sets the setting
  }
  el.sceneField.hidden = !scenes.length;
  const sig = scenes.map((sc) => `${sc.id}|${sc.name}|${sc.description}`).join('~');
  if (el.scenes.dataset.sig !== sig) {
    el.scenes.textContent = '';
    for (const sc of scenes) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'scene';
      b.setAttribute('role', 'radio');
      b.dataset.scene = sc.id;
      b.innerHTML = '<span class="scene__name"></span><span class="scene__desc"></span>';
      $('.scene__name', b).textContent = sc.name || sc.id;
      $('.scene__desc', b).textContent = sc.description || '';
      b.title = sc.description ? `${sc.name || sc.id}: ${sc.description}` : sc.name || sc.id;
      el.scenes.append(b);
    }
    el.scenes.dataset.sig = sig;
  }
  // "Match reference" exists only while a reference ad is attached.
  if (state.framing === 'reference' && !state.adRef) state.framing = state.framingBeforeRef || 'waist';
  el.framing.classList.toggle('has-ref', !!state.adRef);
  if (state.adRef) el.framing.style.setProperty('--ref-thumb', `url("${state.adRef.url}")`);
  else el.framing.style.removeProperty('--ref-thumb');
  el.framingOpts.forEach((o) => {
    const on = o.dataset.framing === state.framing;
    if (o.dataset.framing === 'reference') o.hidden = !state.adRef;
    o.setAttribute('aria-checked', String(on));
    o.tabIndex = on ? 0 : -1;
    o.disabled = !!state.busy;
  });
  $$('.scene', el.scenes).forEach((b, i) => {
    const on = b.dataset.scene === state.scene;
    b.setAttribute('aria-checked', String(on));
    b.tabIndex = on || (!state.scene && i === 0) ? 0 : -1;
  });
  renderAdIdeas();
  renderAdDescCount();
}

function renderAdIdeas() {
  const ideas = brandAdIdeas();
  const sig = ideas.map((i) => `${i.label}|${i.text}`).join('~');
  if (el.adIdeas.dataset.sig !== sig) {
    el.adIdeas.textContent = '';
    ideas.forEach((idea, i) => {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'chip';
      chip.dataset.idea = String(i);
      chip.textContent = idea.label;
      chip.title = idea.text;
      el.adIdeas.append(chip);
    });
    if (ideas.length > AD_IDEAS_SHOWN) {
      const more = document.createElement('button');
      more.type = 'button';
      more.className = 'chip chip--more';
      more.dataset.ideasToggle = '';
      more.setAttribute('aria-controls', 'adIdeas');
      more.innerHTML = '<span class="chip--more__label"></span><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4.5 6.5 8 10l3.5-3.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
      el.adIdeas.append(more);
    }
    el.adIdeas.dataset.sig = sig;
  }
  el.adIdeasRow.hidden = !ideas.length;
  const current = el.adDesc.value.trim();
  const open = state.ideasOpen;
  $$('[data-idea]', el.adIdeas).forEach((c) => {
    const i = Number(c.dataset.idea);
    const idea = ideas[i];
    c.classList.toggle('is-active', !!idea && idea.text.slice(0, AD_DESC_MAX) === current);
    c.hidden = !open && i >= AD_IDEAS_SHOWN;
  });
  const more = $('[data-ideas-toggle]', el.adIdeas);
  if (more) {
    const extra = ideas.length - AD_IDEAS_SHOWN;
    $('.chip--more__label', more).textContent = open ? 'Fewer ideas' : 'More ideas';
    more.setAttribute('aria-expanded', String(open));
    more.title = open ? 'Show fewer ideas' : `Show ${extra} more idea${extra === 1 ? '' : 's'}`;
    more.classList.toggle('is-open', open);
  }
}

function renderAdRef() {
  const r = state.adRef;
  el.adRefItem.hidden = !r;
  el.adRefDrop.hidden = !!r;
  if (r && el.adRefImg.getAttribute('src') !== r.url) {
    el.adRefImg.src = r.url;
    el.adRefItem.title = r.file.name;
  }
  el.adRefInput.disabled = !!state.busy;
  el.adRefRemove.disabled = !!state.busy;
}

function renderAdDescCount() {
  const n = el.adDesc.value.length;
  el.adDescCount.textContent = `${n} / ${AD_DESC_MAX}`;
  el.adDescCount.classList.toggle('is-full', n >= AD_DESC_MAX);
}

function renderModel() {
  const m = state.modelChoice;
  for (const opt of el.modelOpts) {
    const on = opt.dataset.model === m;
    opt.setAttribute('aria-checked', String(on));
    opt.tabIndex = on ? 0 : -1;
    opt.disabled = !!state.busy;
  }
  $$('[data-model-name]').forEach((n) => (n.textContent = m));
  $$('[data-model-name-cap]').forEach((n) => (n.textContent = cap(m)));
  const url = state.models[m];
  el.modelEmpty.hidden = !!url;
  el.modelCard.hidden = !url;
  if (url && el.modelThumb.getAttribute('src') !== url) {
    el.modelThumb.src = url;
    el.modelThumb.alt = `${cap(m)} house model`;
  }
  $('#step1').classList.toggle('is-done', !!url);
}

function renderBrand() {
  if (!el.brandChips.childElementCount || el.brandChips.dataset.count !== String(state.brands.length)) {
    el.brandChips.textContent = '';
    for (const b of state.brands) {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'chip chip--brand';
      chip.setAttribute('role', 'radio');
      chip.dataset.brand = b.id;
      chip.textContent = b.name;
      el.brandChips.append(chip);
    }
    el.brandChips.dataset.count = String(state.brands.length);
  }
  $$('[data-brand]', el.brandChips).forEach((c) => {
    const on = c.dataset.brand === state.brand;
    c.setAttribute('aria-checked', String(on));
    c.tabIndex = on ? 0 : -1;
  });
  const startBtn = $('[data-key="start"]');
  const label = $('.btn__label', startBtn);
  const s = state.session;
  const sameAsSession = s && s.model === state.modelChoice && s.brand === state.brand;
  if (!startBtn.classList.contains('is-loading')) {
    label.textContent = s ? (sameAsSession ? 'Start over' : 'Start new session') : 'Start session';
  }
  startBtn.classList.toggle('btn--primary', !s);
  startBtn.classList.toggle('btn--quiet', !!s);

  let hint = '';
  if (!state.models[state.modelChoice]) hint = `Choose a ${state.modelChoice} house model in step 1 first.`;
  else if (!state.brand) hint = 'Pick a brand to continue.';
  else if (s) hint = `Session running: ${brandName(s.brand)} · ${cap(s.model)}. Starting over clears the history.`;
  const from = state.outfitTitle ? `From: ${state.outfitTitle}` : '';
  el.brandImportFrom.textContent = from;
  el.brandImportFrom.title = from;
  el.brandImportFrom.hidden = !from;
  el.startHint.textContent = hint;
  el.startHint.hidden = !hint;
  $('#step2').classList.toggle('is-done', !!s);
}

function renderLocks() {
  const locked = !state.session;
  $$('[data-needs-session]').forEach((fs) => {
    fs.disabled = locked;
    fs.setAttribute('aria-disabled', String(locked));
  });
  el.lockNote.hidden = !locked;
}

function renderProducts() {
  const ids = state.products.map((p) => p.id).join(',');
  if (el.products.dataset.ids !== ids) {
    el.products.textContent = '';
    state.products.forEach((p, i) => {
      const li = document.createElement('li');
      li.className = 'product';
      li.innerHTML = `
        <img class="product__img" alt="">
        <div class="product__row">
          <label for="size-${p.id}">Size</label>
          <select class="select" id="size-${p.id}" data-size-for="${p.id}">
            ${SIZES.map((s) => `<option value="${s}"${s === p.size ? ' selected' : ''}>${s}</option>`).join('')}
          </select>
        </div>
        <button type="button" class="icon-btn product__remove" data-remove="${p.id}" aria-label="Remove product ${i + 1}">
          <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>
        </button>`;
      const img = $('img', li);
      img.src = p.url;
      img.alt = p.file.name;
      el.products.append(li);
    });
    el.products.dataset.ids = ids;
  }
  el.productCount.textContent = `${state.products.length} / ${MAX_PRODUCTS}`;
  const from = state.products.length && state.importTitle ? `From: ${state.importTitle}` : '';
  el.importFrom.textContent = from;
  el.importFrom.title = from;
  el.importFrom.hidden = !from;
  el.dropzone.classList.toggle('is-full', state.products.length >= MAX_PRODUCTS);
  $$('select, [data-remove]', el.products).forEach((c) => (c.disabled = !!state.busy));
}

function renderColour() {
  if (!el.swatches.childElementCount) {
    for (const s of SWATCHES) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'swatch';
      b.setAttribute('role', 'radio');
      b.dataset.hex = s.hex;
      b.style.setProperty('--c', s.hex);
      b.title = `${s.name} ${s.hex}`;
      b.setAttribute('aria-label', `${s.name} ${s.hex}`);
      el.swatches.append(b);
    }
  }
  const hex = normHex(state.hex);
  let anyOn = false;
  $$('.swatch', el.swatches).forEach((b) => {
    const on = hex === b.dataset.hex;
    anyOn ||= on;
    b.setAttribute('aria-checked', String(on));
  });
  $$('.swatch', el.swatches).forEach((b, i) => (b.tabIndex = (anyOn ? b.getAttribute('aria-checked') === 'true' : i === 0) ? 0 : -1));
  if (hex) {
    if (document.activeElement !== el.hexInput) el.hexInput.value = hex;
    if (el.picker.value.toUpperCase() !== hex) el.picker.value = hex.toLowerCase();
    el.hexWrap.style.setProperty('--chosen', hex);
  }
  el.hexInput.setAttribute('aria-invalid', String(!hex));
  const named = SWATCHES.find((s) => s.hex === hex);
  el.colourName.textContent = hex ? (named ? named.name : 'Custom') : 'Enter #RRGGBB';
}

function renderTweakRef() {
  const r = state.tweakRef;
  el.tweakRefItem.hidden = !r;
  el.tweakRefAdd.hidden = !!r;
  if (r && el.tweakRefImg.getAttribute('src') !== r.url) {
    el.tweakRefImg.src = r.url;
    el.tweakRefName.textContent = r.file.name;
  }
  el.tweakRefRemove.disabled = !!state.busy;
}

function renderButtons() {
  const busy = !!state.busy;
  const hasSession = !!state.session;
  const enabled = {
    candidates: true,
    recast: true,
    start: !!state.models[state.modelChoice] && !!state.brand,
    hair: hasSession,
    dress: hasSession && state.products.length > 0,
    colour: hasSession && !!normHex(state.hex) && !!el.item.value.trim(),
    tweak: hasSession && !!el.tweak.value.trim(),
    scene: hasSession && (!!state.scene || !!adDescription() || !!state.adRef),
    importLink: hasSession && state.products.length < MAX_PRODUCTS,
    importOutfit: true,
    undo: hasSession && !!state.session?.canUndo,
    redo: hasSession && !!state.session?.canRedo,
    download: hasSession && !!state.session?.imageUrl,
    video: hasSession,
  };
  $$('[data-key]').forEach((btn) => {
    const key = btn.dataset.key;
    const base = key.startsWith('crop-') ? hasSession : key.startsWith('choose-') ? !!state.candidates : enabled[key] ?? true;
    const loading = busy && state.busy.key === key;
    btn.disabled = busy || !base;
    btn.classList.toggle('is-loading', loading);
    btn.setAttribute('aria-busy', String(loading));
    const label = $('.btn__label', btn);
    if (label && btn.dataset.busyLabel) {
      if (loading) {
        if (!btn.dataset.idleLabel) btn.dataset.idleLabel = label.textContent;
        label.textContent = btn.dataset.busyLabel;
      } else if (btn.dataset.idleLabel) {
        label.textContent = btn.dataset.idleLabel;
        delete btn.dataset.idleLabel;
      }
    }
  });
  // Brand chips, chips and the candidates cancel button follow the busy lock too.
  $$('.chip, .swatch, .scene').forEach((c) => (c.disabled = busy));
  el.cancelCandidates.disabled = busy;
  el.sceneHint.hidden = !!state.scene || !!adDescription() || !!state.adRef;
  el.downloadBtn.hidden = !hasSession || !state.session?.imageUrl;
  el.backToLatest.disabled = busy;
}

function currentStageImage() {
  const s = state.session;
  if (s) {
    if (state.previewId != null) {
      const idx = (s.history || []).findIndex((h) => h.historyId === state.previewId);
      if (idx >= 0) return { url: s.history[idx].imageUrl, preview: { ...s.history[idx], n: idx + 1 } };
    }
    return { url: s.imageUrl };
  }
  const m = state.models[state.modelChoice];
  if (m) return { url: m, modelOnly: true };
  return null;
}

let swapToken = 0;
function showStageImage(url) {
  if (!url) {
    swapToken++;
    state.displayed = null;
    el.stageImg.hidden = true;
    el.stageImg.removeAttribute('src');
    return;
  }
  if (state.displayed === url && !state.imgFailed) return;
  const token = ++swapToken;
  preload(url).then(() => {
    if (token !== swapToken) return;
    state.imgFailed = false;
    state.displayed = url;
    el.stageImg.src = url;
    el.stageImg.hidden = false;
    renderEmpty();
  }, () => {
    if (token !== swapToken) return;
    state.imgFailed = true;
    state.displayed = url;
    el.stageImg.hidden = true;
    renderEmpty();
  });
}

function renderEmpty() {
  const target = currentStageImage();
  const showingImage = !el.stageImg.hidden && target;
  el.empty.hidden = !!showingImage && !state.imgFailed;
  if (state.imgFailed && target) {
    el.emptyTitle.textContent = "This image couldn't be loaded";
    el.emptySub.textContent = 'Check the server is running, then refresh the page.';
  } else if (!state.models[state.modelChoice]) {
    el.emptyTitle.textContent = 'Pick a house model to begin';
    el.emptySub.textContent = `Choose Woman or Man on the left, then generate two candidates.`;
  } else {
    el.emptyTitle.textContent = 'Loading…';
    el.emptySub.textContent = '';
  }
}

function renderStage() {
  const s = state.session;
  const cand = state.candidates;

  // Context bar
  if (cand) {
    el.ctxTitle.textContent = `New ${cand.model} house model`;
    el.ctxSub.textContent = 'Click the candidate you prefer';
  } else if (s) {
    const hist = s.history || [];
    const idx = hist.findIndex((h) => h.historyId === s.historyId);
    el.ctxTitle.textContent = `${brandName(s.brand)} · ${cap(s.model)}`;
    el.ctxSub.textContent = `${s.label || 'Current image'}${idx >= 0 ? ` · step ${idx + 1} of ${hist.length}` : ''}`;
  } else if (state.models[state.modelChoice]) {
    el.ctxTitle.textContent = `${cap(state.modelChoice)} house model`;
    el.ctxSub.textContent = 'Start a session in step 2 to begin styling';
  } else {
    el.ctxTitle.textContent = 'No session yet';
    el.ctxSub.textContent = 'Pick a house model to begin';
  }

  // Candidates vs single frame
  el.candidates.hidden = !cand;
  el.frame.hidden = !!cand;
  if (cand) {
    el.candidateBtns.forEach((btn, i) => {
      const img = $('img', btn);
      if (img.getAttribute('src') !== cand.urls[i]) img.src = cand.urls[i];
    });
    el.cancelCandidates.hidden = !state.models[cand.model];
    el.caption.hidden = true;
    return;
  }

  const target = currentStageImage();
  showStageImage(target?.url || null);
  renderEmpty();

  let caption = '';
  if (target?.preview && target.url !== s?.imageUrl) caption = `Previewing step ${target.preview.n} · ${target.preview.label || ''}`;
  else if (target?.preview) caption = `Step ${target.preview.n} · ${target.preview.label || ''}`;
  else if (target?.modelOnly) caption = `${cap(state.modelChoice)} house model · start a session to style`;
  el.caption.textContent = caption;
  el.caption.hidden = !caption || (el.stageImg.hidden && !state.imgFailed);
  el.backToLatest.hidden = !(state.previewId != null && target?.preview && state.previewId !== s?.historyId);
}

function renderHistory() {
  const s = state.session;
  const hist = s?.history || [];
  const sig = hist.map((h) => `${h.historyId}|${h.imageUrl}|${h.label}`).join('~');
  if (el.history.dataset.sig !== sig) {
    el.history.textContent = '';
    hist.forEach((h, i) => {
      const li = document.createElement('li');
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'shot';
      b.dataset.historyId = String(h.historyId);
      b.innerHTML = `<img class="shot__img" alt="" loading="lazy"><span class="shot__text"><span class="shot__num">Step ${i + 1}</span><span class="shot__label"></span></span>`;
      $('img', b).src = h.imageUrl;
      $('.shot__label', b).textContent = h.label || 'Edit';
      b.title = `Step ${i + 1}: ${h.label || 'Edit'}`;
      li.append(b);
      el.history.append(li);
    });
    el.history.dataset.sig = sig;
    // keep the newest step in view
    setTimeout(() => { el.history.scrollLeft = el.history.scrollWidth; }, 0);
  }
  el.historyEmpty.hidden = hist.length > 0;
  $$('.shot', el.history).forEach((b) => {
    const id = b.dataset.historyId;
    const isCurrent = String(s?.historyId) === id;
    const isPreview = state.previewId != null && String(state.previewId) === id && !isCurrent;
    b.classList.toggle('is-current', isCurrent);
    b.classList.toggle('is-preview', isPreview);
    b.setAttribute('aria-current', isCurrent ? 'step' : 'false');
    b.setAttribute('aria-label', `${b.title}${isCurrent ? ' (current)' : ''}`);
  });
}

function renderOverlay() {
  const b = state.busy;
  el.overlay.hidden = !b || !b.overlay;
  if (b && b.overlay) {
    el.overlayStep.textContent = b.step;
    el.overlayHint.textContent = b.hint;
    renderElapsed();
  }
}

/* ───────── Files ───────── */
function isImageFile(f) {
  return f && /^image\//i.test(f.type || '') || /\.(png|jpe?g|webp|avif|gif|tiff?|bmp|heic|heif)$/i.test(f?.name || '');
}

function addProducts(fileList, offered = 0) {
  const files = [...(fileList || [])];
  if (!files.length) return;
  const images = files.filter(isImageFile);
  const room = MAX_PRODUCTS - state.products.length;
  const accepted = images.slice(0, Math.max(0, room));
  for (const file of accepted) {
    state.products.push({ id: uid(), file, url: URL.createObjectURL(file), size: DEFAULT_SIZE });
  }
  if (images.length < files.length) showToast('Only PNG, JPEG or WebP images can be used as product photos.', { kind: 'info', ms: 5000 });
  else if (accepted.length < Math.max(images.length, offered)) showToast(`Up to ${MAX_PRODUCTS} product photos at a time. Extra photos were skipped.`, { kind: 'info', ms: 5000 });
  render();
}

function droppedUrl(dt) {
  if (!dt) return '';
  const abs = (u) => {
    const v = String(u || '').trim();
    if (v.startsWith('//')) return 'https:' + v;
    return /^https?:\/\//i.test(v) ? v : '';
  };
  try {
    const html = dt.getData('text/html');
    if (html) {
      const img = new DOMParser().parseFromString(html, 'text/html').querySelector('img[src]');
      const src = abs(img?.getAttribute('src'));
      if (src) return src;
    }
  } catch { /* ignore */ }
  const list = (dt.getData('text/uri-list') || '').split(/\r?\n/).map((l) => l.trim()).find((l) => l && !l.startsWith('#'));
  return abs(list) || abs((dt.getData('text/plain') || '').split(/\s+/)[0]);
}

function removeProduct(id) {
  const i = state.products.findIndex((p) => p.id === id);
  if (i < 0) return;
  URL.revokeObjectURL(state.products[i].url);
  state.products.splice(i, 1);
  render();
}

function setTweakRef(file) {
  if (state.tweakRef) URL.revokeObjectURL(state.tweakRef.url);
  state.tweakRef = file ? { file, url: URL.createObjectURL(file) } : null;
  render();
}

/* ───────── Events ───────── */
function bindEvents() {
  // Generic action buttons
  document.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-action]');
    if (!btn || btn.disabled) return;
    const action = btn.dataset.action;
    if (action === 'crop') actions.crop(btn.dataset.preset);
    else actions[action]?.();
  });

  // Model segmented control
  el.modelOpts.forEach((opt) => {
    opt.addEventListener('click', () => {
      if (state.busy) return;
      state.modelChoice = opt.dataset.model;
      if (state.candidates && state.candidates.model !== state.modelChoice) state.candidates = null;
      render();
    });
    opt.addEventListener('keydown', (e) => {
      if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;
      e.preventDefault();
      const next = el.modelOpts.find((o) => o !== opt);
      next.click();
      next.focus();
    });
  });

  // Brand chips
  el.brandChips.addEventListener('click', (e) => {
    const chip = e.target.closest('[data-brand]');
    if (!chip || state.busy) return;
    state.brand = chip.dataset.brand;
    render();
  });

  // Suggestion chips fill their input
  $$('.chips--suggest').forEach((group) => {
    const input = $('#' + group.dataset.for);
    group.addEventListener('click', (e) => {
      const chip = e.target.closest('.chip');
      if (!chip || state.busy) return;
      input.value = chip.textContent.trim();
      syncSuggestChips();
      input.focus();
    });
    input.addEventListener('input', syncSuggestChips);
  });

  // Enter to apply in single-line inputs
  [el.hair, el.makeup].forEach((i) => i.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !state.busy) actions.hair(); }));
  el.item.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !state.busy) actions.colour(); });
  el.item.addEventListener('input', renderButtons);
  el.tweak.addEventListener('input', renderButtons);
  el.tweak.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !state.busy) actions.tweak();
  });

  // Products
  el.productInput.addEventListener('change', () => {
    addProducts(el.productInput.files);
    el.productInput.value = '';
  });
  ['dragenter', 'dragover'].forEach((t) => el.dropzone.addEventListener(t, (e) => {
    e.preventDefault();
    if (!el.dropzone.closest('fieldset').disabled) el.dropzone.classList.add('is-over');
  }));
  ['dragleave', 'dragend'].forEach((t) => el.dropzone.addEventListener(t, () => el.dropzone.classList.remove('is-over')));
  el.dropzone.addEventListener('drop', (e) => {
    e.preventDefault();
    el.dropzone.classList.remove('is-over');
    if (el.dropzone.closest('fieldset').disabled || state.busy) return;
    const dt = e.dataTransfer;
    if (dt?.files?.length) {
      addProducts(dt.files);
      return;
    }
    // A photo or link dragged from another tab: import its URL (server first, then the browser).
    const url = droppedUrl(dt);
    if (url) importFromUrl(url, { key: 'importLink' });
    else showToast('Drop image files, or a product photo dragged from another tab.', { kind: 'info', ms: 5000 });
  });
  // A file dropped anywhere else must never navigate away from the app.
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', (e) => e.preventDefault());

  el.products.addEventListener('click', (e) => {
    const rm = e.target.closest('[data-remove]');
    if (rm && !state.busy) removeProduct(rm.dataset.remove);
  });
  el.products.addEventListener('change', (e) => {
    const sel = e.target.closest('[data-size-for]');
    if (!sel) return;
    const p = state.products.find((x) => x.id === sel.dataset.sizeFor);
    if (p) p.size = sel.value;
  });

  // Colour
  el.swatches.addEventListener('click', (e) => {
    const sw = e.target.closest('.swatch');
    if (!sw || state.busy) return;
    state.hex = sw.dataset.hex;
    render();
  });
  el.swatches.addEventListener('keydown', (e) => {
    const keys = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };
    if (!(e.key in keys)) return;
    e.preventDefault();
    const all = $$('.swatch', el.swatches);
    const i = Math.max(0, all.indexOf(document.activeElement));
    const next = all[(i + keys[e.key] + all.length) % all.length];
    state.hex = next.dataset.hex;
    render();
    next.focus();
  });
  el.picker.addEventListener('input', () => {
    state.hex = el.picker.value.toUpperCase();
    el.hexInput.value = state.hex;
    render();
  });
  el.hexInput.addEventListener('input', () => {
    let v = el.hexInput.value.trim();
    if (v && !v.startsWith('#')) v = '#' + v;
    state.hex = v;
    renderColour();
    renderButtons();
  });
  el.hexInput.addEventListener('blur', () => {
    const h = normHex(el.hexInput.value);
    if (h) el.hexInput.value = h;
  });
  el.hexInput.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !state.busy) actions.colour(); });

  // Product link import
  el.importInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !state.busy) { e.preventDefault(); actions.importLink(); }
  });
  el.brandImportInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !state.busy) { e.preventDefault(); actions.importOutfit(); }
  });

  // Ad framing ("Match reference" is only visible while a reference ad is attached)
  el.framing.addEventListener('click', (e) => {
    const opt = e.target.closest('[data-framing]');
    if (!opt || opt.hidden || state.busy) return;
    state.framing = opt.dataset.framing;
    render();
  });
  el.framing.addEventListener('keydown', (e) => {
    const d = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (!d) return;
    const all = el.framingOpts.filter((o) => !o.hidden);
    const i = all.indexOf(e.target.closest('[data-framing]'));
    if (i < 0) return;
    e.preventDefault();
    const next = all[(i + d + all.length) % all.length];
    next.click();
    next.focus();
  });

  // Reference ad: file picker, drag-and-drop (files or an image from another tab), paste
  el.adRefInput.addEventListener('change', () => {
    const f = el.adRefInput.files?.[0];
    el.adRefInput.value = '';
    if (f && !state.busy) setAdRef(f);
  });
  ['dragenter', 'dragover'].forEach((t) => el.adRef.addEventListener(t, (e) => {
    e.preventDefault();
    if (!el.adRef.closest('fieldset').disabled && !state.busy) el.adRef.classList.add('is-over');
  }));
  el.adRef.addEventListener('dragleave', (e) => {
    if (!el.adRef.contains(e.relatedTarget)) el.adRef.classList.remove('is-over');
  });
  el.adRef.addEventListener('dragend', () => el.adRef.classList.remove('is-over'));
  el.adRef.addEventListener('drop', (e) => {
    e.preventDefault();
    e.stopPropagation();
    el.adRef.classList.remove('is-over');
    if (el.adRef.closest('fieldset').disabled || state.busy) return;
    adRefFromTransfer(e.dataTransfer);
  });
  el.adRef.addEventListener('paste', (e) => {
    if (el.adRef.closest('fieldset').disabled || state.busy) return;
    if (adRefFromTransfer(e.clipboardData, { quietIfEmpty: true })) e.preventDefault();
  });
  el.adRefRemove.addEventListener('click', () => {
    if (state.busy) return;
    setAdRef(null);
    el.adRefInput.focus({ preventScroll: true });
  });

  // Ad description
  el.adDesc.addEventListener('input', () => {
    renderAdDescCount();
    renderAdIdeas();
    renderButtons();
  });
  el.adDesc.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !state.busy) { e.preventDefault(); actions.scene(); }
  });
  el.adIdeas.addEventListener('click', (e) => {
    if (state.busy) return;
    if (e.target.closest('[data-ideas-toggle]')) {
      state.ideasOpen = !state.ideasOpen;
      renderAdIdeas();
      return;
    }
    const chip = e.target.closest('[data-idea]');
    if (!chip) return;
    const idea = brandAdIdeas()[Number(chip.dataset.idea)];
    if (!idea) return;
    el.adDesc.value = idea.text.slice(0, AD_DESC_MAX);
    el.adDesc.focus();
    el.adDesc.setSelectionRange(el.adDesc.value.length, el.adDesc.value.length);
    el.adDesc.scrollTop = el.adDesc.scrollHeight;
    renderAdDescCount();
    renderAdIdeas();
    renderButtons();
  });

  // Ad settings (optional): clicking the selected card clears it
  el.scenes.addEventListener('click', (e) => {
    const card = e.target.closest('.scene');
    if (!card || state.busy) return;
    state.scene = state.scene === card.dataset.scene ? null : card.dataset.scene;
    state.sceneCleared = state.scene === null;
    state.scenePicked = state.scene !== null;
    state.sceneBeforeRef = null; // the user chose: removing the reference keeps this choice
    render();
  });
  el.scenes.addEventListener('keydown', (e) => {
    const keys = { ArrowRight: 1, ArrowDown: 2, ArrowLeft: -1, ArrowUp: -2 };
    if (!(e.key in keys) || state.busy) return;
    e.preventDefault();
    const all = $$('.scene', el.scenes);
    if (!all.length) return;
    const i = Math.max(0, all.indexOf(document.activeElement));
    const next = all[(i + keys[e.key] + all.length) % all.length];
    state.scene = next.dataset.scene;
    state.scenePicked = true;
    state.sceneBeforeRef = null;
    render();
    next.focus();
  });
  el.headline.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !state.busy) actions.scene(); });

  // Tweak reference
  el.tweakRefInput.addEventListener('change', () => {
    const f = el.tweakRefInput.files?.[0];
    el.tweakRefInput.value = '';
    if (!f) return;
    if (!isImageFile(f)) {
      showToast('The reference must be a PNG, JPEG or WebP image.', { kind: 'info', ms: 5000 });
      return;
    }
    setTweakRef(f);
  });
  el.tweakRefRemove.addEventListener('click', () => { if (!state.busy) setTweakRef(null); });

  // Candidates
  el.candidateBtns.forEach((btn) => btn.addEventListener('click', () => {
    if (!btn.disabled) actions.choose(Number(btn.dataset.candidate));
  }));
  el.cancelCandidates.addEventListener('click', () => {
    if (state.busy) return;
    state.candidates = null;
    render();
  });

  // History filmstrip: preview only
  el.history.addEventListener('click', (e) => {
    const shot = e.target.closest('.shot');
    if (!shot || !state.session) return;
    const h = (state.session.history || []).find((x) => String(x.historyId) === shot.dataset.historyId);
    if (!h) return;
    state.previewId = h.historyId === state.session.historyId ? null : h.historyId;
    render();
  });
  el.backToLatest.addEventListener('click', () => {
    state.previewId = null;
    render();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (!el.toast.hidden) hideToast();
      else if (state.previewId != null) { state.previewId = null; render(); }
    }
  });

  el.toastClose.addEventListener('click', hideToast);
  el.stageImg.addEventListener('error', () => {
    if (!el.stageImg.getAttribute('src')) return;
    state.imgFailed = true;
    el.stageImg.hidden = true;
    renderEmpty();
  });
}

function syncSuggestChips() {
  $$('.chips--suggest').forEach((group) => {
    const v = $('#' + group.dataset.for).value.trim().toLowerCase();
    $$('.chip', group).forEach((c) => c.classList.toggle('is-active', c.textContent.trim().toLowerCase() === v));
  });
}

/* ───────── Boot ───────── */
async function boot() {
  bindEvents();
  render();

  const [status, brands, models, session] = await Promise.allSettled([
    api('/api/status', { timeout: 15_000 }),
    api('/api/brands', { timeout: 15_000 }),
    api('/api/models', { timeout: 15_000 }),
    api('/api/session', { timeout: 15_000 }),
  ]);

  if (status.status === 'fulfilled' && status.value) {
    state.status = { mock: !!status.value.mock, features: status.value.features || {} };
  }
  if (brands.status === 'fulfilled' && Array.isArray(brands.value?.brands)) {
    state.brands = brands.value.brands.filter((b) => b && b.id);
  }
  if (!state.brands.length) state.brands = [{ id: 'arcteryx', name: "Arc'teryx" }];
  state.brand = state.brands[0].id;

  if (models.status === 'fulfilled' && models.value?.models) {
    const m = models.value.models;
    state.models = { woman: m.woman ? bust(m.woman) : null, man: m.man ? bust(m.man) : null };
  }
  if (session.status === 'fulfilled' && session.value?.session) {
    const s = session.value.session;
    state.session = s;
    if (s.model === 'woman' || s.model === 'man') state.modelChoice = s.model;
    if (s.brand && state.brands.some((b) => b.id === s.brand)) state.brand = s.brand;
  } else if (!state.models.woman && state.models.man) {
    state.modelChoice = 'man';
  }

  const failed = [status, brands, models, session].filter((r) => r.status === 'rejected');
  if (failed.length === 4) showToast(MSG.network, { ms: 0 });
  else if (failed.length) showToast(failed[0].reason?.message || MSG.generic);

  render();
  setTimeout(() => document.body.classList.remove('is-booting'), 50);
}

boot();

// Bridge for add-on modules (fit.js) to reuse the edit runner, history handling and rendering.
window.studio = { run, api, applyImageResponse, render };
