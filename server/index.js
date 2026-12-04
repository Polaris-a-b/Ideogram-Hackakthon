import 'dotenv/config';
import express from 'express';
import multer from 'multer';
import sharp from 'sharp';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import * as ideogram from './ideogram.js';
import { normaliseHex } from './colours.js';
import { importProduct, ImportError } from './importer.js';
import { mountDetail } from './detail.js';
import {
  candidatePrompt,
  CANDIDATE_NEGATIVE,
  hairMakeupPrompt,
  dressPrompt,
  colourPrompt,
  tweakPrompt,
  scenePrompt,
  FRAMINGS,
  tryOnPrompt,
} from './prompts.js';
import { registerFitRoute } from './fit.js';

// ---------------------------------------------------------------- paths
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC_DIR = path.join(ROOT, 'public');
const OUTPUTS_ROOT = path.join(ROOT, 'outputs'); // served at /outputs
const MODELS_ROOT = path.join(ROOT, 'models'); // served at /models
// Mock mode keeps its own house models, results and session so placeholders never leak into the live demo.
const MOCK = !!ideogram.isMock;
const SUB = MOCK ? 'mock' : '';
const OUTPUTS_DIR = path.join(OUTPUTS_ROOT, SUB);
const OUTPUTS_URL = MOCK ? '/outputs/mock' : '/outputs';
const MODELS_DIR = path.join(MODELS_ROOT, SUB);
const MODELS_URL = MOCK ? '/models/mock' : '/models';
const UPLOADS_DIR = path.join(OUTPUTS_DIR, 'uploads');
const BRANDS_DIR = path.join(ROOT, 'brands');
const SESSION_FILE = path.join(OUTPUTS_DIR, 'session.json');
for (const d of [OUTPUTS_DIR, UPLOADS_DIR, MODELS_DIR]) fs.mkdirSync(d, { recursive: true });

const MODELS = ['woman', 'man'];
const CROP_PRESETS = {
  square: { w: 1, h: 1, label: 'Crop 1:1' },
  portrait: { w: 4, h: 5, label: 'Crop 4:5' },
  story: { w: 9, h: 16, label: 'Crop 9:16' },
  landscape: { w: 16, h: 9, label: 'Crop 16:9' },
};

// ---------------------------------------------------------------- errors
class HttpError extends Error {
  constructor(status, code, message, detail) {
    super(message);
    this.status = status;
    this.code = code;
    this.detail = detail;
  }
}
const bad = (message) => new HttpError(400, 'bad_request', message);
const NO_SESSION = () => new HttpError(400, 'no_session', 'Start a session with a house model first.');

const isIdeogramError = (err) =>
  !!err && ((ideogram.IdeogramError && err instanceof ideogram.IdeogramError) || err.name === 'IdeogramError');

function toPublicError(err) {
  if (err instanceof HttpError) return { status: err.status, code: err.code, message: err.message };
  if (isIdeogramError(err)) {
    if (err.code === 'not_supported') {
      return { status: 501, code: 'not_supported', message: err.userMessage || 'That isn’t supported yet.' };
    }
    const status = err.status === 429 || err.status === 503 ? 503 : 502;
    return {
      status,
      code: 'ideogram_error',
      message: err.userMessage || 'Ideogram couldn’t complete that just now. Please try again.',
    };
  }
  if (err instanceof multer.MulterError) {
    const messages = {
      LIMIT_FILE_SIZE: 'Each image must be 15 MB or smaller.',
      LIMIT_FILE_COUNT: 'Too many files. Upload up to 4 product photos.',
      LIMIT_UNEXPECTED_FILE: 'Too many files. Upload up to 4 product photos (or 1 reference image for a tweak).',
      LIMIT_FIELD_VALUE: 'One of the text fields is too long.',
    };
    if (err.code === 'LIMIT_UNEXPECTED_FILE' && !/^images?(\[\])?$/.test(err.field || '')) {
      return { status: 400, code: 'bad_request', message: `Unexpected upload field “${err.field}”.` };
    }
    return { status: 400, code: 'bad_request', message: messages[err.code] || 'That upload couldn’t be read. Please try again.' };
  }
  if (err && err.type === 'entity.parse.failed') {
    return { status: 400, code: 'bad_request', message: 'That request wasn’t valid JSON.' };
  }
  if (err && err.type === 'entity.too.large') {
    return { status: 400, code: 'bad_request', message: 'That request is too large.' };
  }
  return { status: 500, code: 'internal', message: 'Something went wrong on our side. Please try again.' };
}

function sendError(res, err, req) {
  const pub = toPublicError(err);
  const where = req ? `${req.method} ${req.originalUrl}` : '';
  if (pub.status >= 500) {
    console.error(`[error] ${where} -> ${pub.status} ${pub.code}:`, err && err.stack ? err.stack : err, err && err.detail ? err.detail : '');
  } else {
    console.warn(`[warn] ${where} -> ${pub.status} ${pub.code}: ${err && err.message}`);
  }
  if (res.headersSent) return;
  res.status(pub.status).json({ error: { code: pub.code, message: pub.message } });
}

// Express 4 does not catch async errors; wrap every handler.
const ah = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

// ---------------------------------------------------------------- brands
function loadBrands() {
  const brands = {};
  let files = [];
  try {
    files = fs.readdirSync(BRANDS_DIR).filter((f) => f.endsWith('.json'));
  } catch (err) {
    console.error('[brands] cannot read brands dir:', err.message);
  }
  for (const f of files) {
    try {
      const b = JSON.parse(fs.readFileSync(path.join(BRANDS_DIR, f), 'utf8'));
      const id = b.id || path.basename(f, '.json');
      brands[id] = { ...b, id };
    } catch (err) {
      console.error(`[brands] skipping ${f}:`, err.message);
    }
  }
  return brands;
}
const getBrand = (id) => loadBrands()[id] || null;
const defaultBrand = () => getBrand('arcteryx') || Object.values(loadBrands())[0] || null;

// ---------------------------------------------------------------- files
const newId = () => Date.now().toString(36) + crypto.randomBytes(3).toString('hex');
const isPng = (buf) => Buffer.isBuffer(buf) && buf.length > 8 && buf.readUInt32BE(0) === 0x89504e47;

async function saveOutput(buffer, tag) {
  const png = isPng(buffer) ? buffer : await sharp(buffer).png().toBuffer();
  const name = `${tag}-${newId()}.png`;
  await fs.promises.writeFile(path.join(OUTPUTS_DIR, name), png);
  return { file: name, imageUrl: `${OUTPUTS_URL}/${name}` };
}

// Normalise an uploaded image to a JPEG/PNG buffer Ideogram accepts; keep a copy in outputs/uploads.
async function normaliseUpload(file, tag) {
  let out;
  try {
    out = await sharp(file.buffer, { failOn: 'none' })
      .rotate()
      .resize({ width: 2048, height: 2048, fit: 'inside', withoutEnlargement: true })
      .flatten({ background: '#ffffff' })
      .jpeg({ quality: 92 })
      .toBuffer();
  } catch (err) {
    throw new HttpError(400, 'bad_request', `We couldn’t read “${file.originalname || 'that file'}”. Please use a JPEG or PNG image.`, err.message);
  }
  const name = `${tag}-${newId()}.jpg`;
  await fs.promises.writeFile(path.join(UPLOADS_DIR, name), out);
  return { buffer: out, file: name };
}

// Product photos from the last dress step (session.products), read back as reference buffers.
async function loadProductRefs(max = 4) {
  const out = [];
  for (const p of (session && Array.isArray(session.products) ? session.products : []).slice(0, max)) {
    try {
      out.push(await fs.promises.readFile(path.join(UPLOADS_DIR, p.file)));
    } catch (err) {
      console.warn(`[products] missing ${p.file}: ${err.message}`);
    }
  }
  return out;
}

function modelFile(model) {
  return path.join(MODELS_DIR, `${model}.png`);
}
function modelUrl(model) {
  try {
    const st = fs.statSync(modelFile(model));
    return `${MODELS_URL}/${model}.png?v=${Math.round(st.mtimeMs)}`;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- session
let session = null; // { brand, model, history: [{ historyId, imageUrl, label, file, cropSource? }], index }

function persistSession() {
  try {
    const tmp = SESSION_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(session, null, 2));
    fs.renameSync(tmp, SESSION_FILE);
  } catch (err) {
    console.error('[session] could not persist:', err.message);
  }
}

function loadSession() {
  try {
    if (!fs.existsSync(SESSION_FILE)) return;
    const s = JSON.parse(fs.readFileSync(SESSION_FILE, 'utf8'));
    if (!s || !Array.isArray(s.history)) return;
    const history = s.history.filter(
      (h) => h && h.file && h.historyId && fs.existsSync(path.join(OUTPUTS_DIR, h.file))
    );
    if (!history.length) return;
    const index = Math.min(Math.max(Number.isInteger(s.index) ? s.index : history.length - 1, 0), history.length - 1);
    const products = (Array.isArray(s.products) ? s.products : []).filter(
      (p) => p && typeof p.file === 'string' && /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/.test(p.file) && fs.existsSync(path.join(UPLOADS_DIR, p.file))
    );
    session = { brand: s.brand, model: s.model, history, index, products };
    console.log(`[session] restored ${history.length} step(s), current: ${history[index].label}`);
  } catch (err) {
    console.error('[session] could not restore, starting fresh:', err.message);
    session = null;
  }
}

function requireSession() {
  if (!session || !session.history || !session.history.length) throw NO_SESSION();
  return session;
}
const current = () => session.history[session.index];
const currentPath = () => path.join(OUTPUTS_DIR, current().file);

async function readCurrentImage() {
  try {
    return await fs.promises.readFile(currentPath());
  } catch (err) {
    throw new HttpError(500, 'internal', 'The current image is missing. Please start a new session.', err.message);
  }
}

function imageResponse() {
  const step = current();
  return {
    imageUrl: step.imageUrl,
    historyId: step.historyId,
    label: step.label,
    canUndo: session.index > 0,
    canRedo: session.index < session.history.length - 1,
  };
}

function pushStep({ file, imageUrl, label, cropSource }) {
  const step = { historyId: newId(), imageUrl, label, file };
  if (cropSource) step.cropSource = cropSource;
  session.history = session.history.slice(0, session.index + 1); // drop redo steps
  session.history.push(step);
  session.index = session.history.length - 1;
  persistSession();
  return imageResponse();
}

// ---------------------------------------------------------------- busy lock
let busy = false;
async function exclusive(fn) {
  if (busy) throw new HttpError(409, 'busy', 'Another edit is still running. Please wait for it to finish.');
  busy = true;
  try {
    return await fn();
  } finally {
    busy = false;
  }
}

function firstImage(result) {
  const img = result && Array.isArray(result.images) ? result.images[0] : null;
  if (!img || !img.buffer) throw new HttpError(502, 'ideogram_error', 'Ideogram didn’t return an image. Please try again.');
  return img.buffer;
}

// Runs a precise edit on the current image and appends the result as a new step.
async function runEdit({ tag, label, prompt, referenceImages = [], quality, mask, beforePush }) {
  return exclusive(async () => {
    requireSession();
    const image = await readCurrentImage();
    console.log(`[edit] ${label} (refs=${referenceImages.length}${quality ? `, quality=${quality}` : ''}): ${prompt}`);
    const t0 = Date.now();
    const opts = { image, prompt, referenceImages };
    if (quality) opts.quality = quality; // ignored by ideogram.js if unsupported
    if (mask) opts.mask = mask; // black = edit, white = keep (used by the Fit brush)
    const result = await ideogram.preciseEdit(opts);
    const saved = await saveOutput(firstImage(result), tag);
    console.log(`[edit] ${label} done in ${Date.now() - t0} ms -> ${saved.imageUrl}`);
    if (beforePush) beforePush();
    return pushStep({ ...saved, label });
  });
}

// ---------------------------------------------------------------- validation helpers
const str = (v) => (typeof v === 'string' ? v.trim() : '');
function requireModel(v) {
  const m = str(v).toLowerCase();
  if (!MODELS.includes(m)) throw bad('Choose a house model: “woman” or “man”.');
  return m;
}
function limitText(v, max, what) {
  const s = str(v);
  if (s.length > max) throw bad(`The ${what} is too long (max ${max} characters).`);
  return s;
}
const asArray = (v) => (v === undefined || v === null ? [] : Array.isArray(v) ? v : [v]);

// ---------------------------------------------------------------- uploads
const imageOnly = (req, file, cb) => {
  if (file.mimetype && file.mimetype.startsWith('image/')) return cb(null, true);
  cb(new HttpError(400, 'bad_request', `“${file.originalname || 'That file'}” isn’t an image. Please upload a photo file (JPEG, PNG, WebP, AVIF…).`));
};
const uploadLimits = (files) => ({ fileSize: 15 * 1024 * 1024, files, fields: 30, fieldSize: 64 * 1024 });
const dressUpload = multer({ storage: multer.memoryStorage(), limits: uploadLimits(4), fileFilter: imageOnly }).fields([
  { name: 'images', maxCount: 4 },
  { name: 'images[]', maxCount: 4 },
]);
const tweakMulter = multer({ storage: multer.memoryStorage(), limits: uploadLimits(1), fileFilter: imageOnly }).fields([
  { name: 'image', maxCount: 1 },
  { name: 'image[]', maxCount: 1 },
]);
const tweakUpload = (req, res, next) =>
  tweakMulter(req, res, (err) => {
    if (err instanceof multer.MulterError && (err.code === 'LIMIT_FILE_COUNT' || (err.code === 'LIMIT_UNEXPECTED_FILE' && /^image(\[\])?$/.test(err.field || '')))) {
      return next(bad('Attach at most one reference image to a tweak.'));
    }
    next(err);
  });

// ---------------------------------------------------------------- app
const app = express();
app.disable('x-powered-by');

app.use((req, res, next) => {
  if (!req.path.startsWith('/api/')) return next();
  const t0 = Date.now();
  res.on('finish', () => console.log(`${req.method} ${req.originalUrl} ${res.statusCode} ${Date.now() - t0}ms`));
  next();
});
app.use('/api', express.json({ limit: '1mb' }));

// --- status & lookups
app.get('/api/status', (req, res) => {
  res.json({ mock: !!ideogram.isMock, features: { crop: true, video: false, undo: true, upscale: false, scene: true } });
});

app.get('/api/brands', (req, res) => {
  res.json({
    brands: Object.values(loadBrands()).map((b) => ({
      id: b.id,
      name: b.name || b.id,
      domains: Array.isArray(b.domains) ? b.domains : [],
      scenes: (Array.isArray(b.scenes) ? b.scenes : []).map(({ id, name, description }) => ({ id, name, description })),
      adIdeas: (Array.isArray(b.adIdeas) ? b.adIdeas : [])
        .filter((i) => i && typeof i.label === 'string' && typeof i.text === 'string')
        .map(({ label, text }) => ({ label, text })),
    })),
  });
});

app.get('/api/models', (req, res) => {
  res.json({ models: { woman: modelUrl('woman'), man: modelUrl('man') } });
});

app.get('/api/session', (req, res) => {
  if (!session || !session.history.length) return res.json({ session: null });
  res.json({
    session: {
      brand: session.brand,
      model: session.model,
      ...imageResponse(),
      history: session.history.map(({ historyId, imageUrl, label }) => ({ historyId, imageUrl, label })),
    },
  });
});

// --- setup: house model candidates
app.post(
  '/api/setup/candidates',
  ah(async (req, res) => {
    const model = requireModel(req.body && req.body.model);
    const brandId = str(req.body && req.body.brand);
    const brand = brandId ? getBrand(brandId) : defaultBrand();
    if (brandId && !brand) throw bad(`Unknown brand “${brandId}”.`);
    const out = await exclusive(async () => {
      const prompt = candidatePrompt(model, brand);
      console.log(`[candidates] ${model}: ${prompt}`);
      const result = await ideogram.generate({ prompt, aspectRatio: '2x3', numImages: 2, negativePrompt: CANDIDATE_NEGATIVE });
      const images = (result && Array.isArray(result.images) ? result.images : []).filter((i) => i && i.buffer);
      if (!images.length) throw new HttpError(502, 'ideogram_error', 'Ideogram didn’t return any candidates. Please try again.');
      const candidates = [];
      for (const img of images.slice(0, 2)) candidates.push((await saveOutput(img.buffer, `candidate-${model}`)).imageUrl);
      return { candidates };
    });
    res.json(out);
  })
);

app.post(
  '/api/setup/choose',
  ah(async (req, res) => {
    const model = requireModel(req.body && req.body.model);
    const url = str(req.body && req.body.candidateUrl).split('?')[0];
    const prefix = OUTPUTS_URL + '/';
    const name = url.startsWith(prefix) ? url.slice(prefix.length) : '';
    const m = /^([A-Za-z0-9_-][A-Za-z0-9._-]*\.png)$/.exec(name);
    if (!m) throw bad('Pick one of the generated candidates.');
    const src = path.join(OUTPUTS_DIR, m[1]);
    if (!fs.existsSync(src)) throw bad('That candidate image no longer exists. Generate new candidates.');
    await fs.promises.copyFile(src, modelFile(model));
    console.log(`[setup] ${model} house model <- ${m[1]}`);
    res.json({ imageUrl: modelUrl(model) });
  })
);

// --- session
app.post(
  '/api/session/start',
  ah(async (req, res) => {
    const brandId = str(req.body && req.body.brand);
    if (!brandId) throw bad('Choose a brand.');
    const brand = getBrand(brandId);
    if (!brand) throw bad(`Unknown brand “${brandId}”.`);
    const model = requireModel(req.body && req.body.model);
    const src = modelFile(model);
    if (!fs.existsSync(src)) {
      throw new HttpError(400, 'no_house_model', `There’s no ${model} house model yet. Generate and choose one in setup first.`);
    }
    const out = await exclusive(async () => {
      const saved = await saveOutput(await fs.promises.readFile(src), `start-${model}`);
      session = { brand: brand.id, model, history: [], index: -1, products: [] };
      return pushStep({ ...saved, label: 'House model' });
    });
    res.json(out);
  })
);

// --- edits
app.post(
  '/api/edit/hair-makeup',
  ah(async (req, res) => {
    requireSession();
    let hair = limitText(req.body && req.body.hair, 500, 'hair description');
    let makeup = limitText(req.body && req.body.makeup, 500, 'makeup description');
    const brand = getBrand(session.brand);
    if (!hair && !makeup) {
      hair = (brand && brand.defaultHair) || '';
      makeup = (brand && brand.defaultMakeup) || '';
      if (!hair && !makeup) throw bad('Describe the hair or makeup you want.');
    }
    res.json(await runEdit({ tag: 'hair-makeup', label: 'Hair & makeup', prompt: hairMakeupPrompt({ hair, makeup }, brand) }));
  })
);

app.post(
  '/api/edit/dress',
  dressUpload,
  ah(async (req, res) => {
    requireSession();
    const files = [...((req.files && req.files.images) || []), ...((req.files && req.files['images[]']) || [])];
    if (!files.length) throw bad('Add at least one product photo.');
    if (files.length > 4) throw bad('Upload up to 4 product photos.');
    const rawSizes = asArray(req.body && (req.body.sizes ?? req.body['sizes[]']));
    const sizes = files.map((_, i) => limitText(typeof rawSizes[i] === 'string' ? rawSizes[i] : '', 20, 'size'));
    if (busy) throw new HttpError(409, 'busy', 'Another edit is still running. Please wait for it to finish.');
    const uploads = [];
    for (const f of files) uploads.push(await normaliseUpload(f, 'product'));
    const brand = getBrand(session.brand);
    const products = uploads.map((u, i) => ({ file: u.file, size: sizes[i] || '' }));
    res.json(
      await runEdit({
        tag: 'dressed',
        label: 'Dressed',
        prompt: dressPrompt(sizes, brand),
        referenceImages: uploads.map((u) => u.buffer),
        quality: process.env.IDEOGRAM_DRESS_QUALITY || 'high', // fit and detail fidelity matter most here
        beforePush: () => {
          session.products = products; // latest outfit = reference for scene/tweak fidelity
        },
      })
    );
  })
);

app.post(
  '/api/edit/colour',
  ah(async (req, res) => {
    requireSession();
    const item = limitText(req.body && req.body.item, 60, 'item name');
    if (!item) throw bad('Say which item to recolour, e.g. “jacket”.');
    const hex = normaliseHex(req.body && req.body.hex);
    if (!hex) throw bad('Pick a colour as a hex code like #1F6F5C.');
    const brand = getBrand(session.brand);
    res.json(
      await runEdit({ tag: 'colour', label: `Colour: ${item} → ${hex}`, prompt: colourPrompt({ item, hex }, brand) })
    );
  })
);

app.post(
  '/api/edit/tweak',
  tweakUpload,
  ah(async (req, res) => {
    requireSession();
    const text = limitText(req.body && req.body.text, 1000, 'tweak');
    if (!text) throw bad('Describe the change you want.');
    const file = (req.files && (req.files.image || req.files['image[]']) || [])[0];
    if (busy) throw new HttpError(409, 'busy', 'Another edit is still running. Please wait for it to finish.');
    const own = file ? [(await normaliseUpload(file, 'tweak-ref')).buffer] : [];
    const products = await loadProductRefs(4 - own.length);
    const referenceImages = [...own, ...products];
    console.log(`[tweak] refs=${referenceImages.length} (own=${own.length}, products=${products.length})`);
    const brand = getBrand(session.brand);
    res.json(
      await runEdit({
        tag: 'tweak',
        label: 'Tweak',
        prompt: tweakPrompt({ text, hasImage: own.length > 0, productCount: products.length }, brand),
        referenceImages,
      })
    );
  })
);

// JSON as before, or multipart with the same text fields plus an optional "reference" image (style/composition only).
const sceneMulter = multer({ storage: multer.memoryStorage(), limits: uploadLimits(1), fileFilter: imageOnly }).single('reference');
const sceneUpload = (req, res, next) =>
  sceneMulter(req, res, (err) => {
    if (err instanceof multer.MulterError && (err.code === 'LIMIT_FILE_COUNT' || (err.code === 'LIMIT_UNEXPECTED_FILE' && err.field === 'reference'))) {
      return next(bad('Attach at most one reference image to an ad.'));
    }
    if (err instanceof multer.MulterError && err.code === 'LIMIT_UNEXPECTED_FILE') {
      return next(bad(`Unexpected upload field “${err.field}”. Attach the reference image as “reference”.`));
    }
    next(err);
  });

app.post(
  '/api/edit/scene',
  sceneUpload,
  ah(async (req, res) => {
    requireSession();
    const brand = getBrand(session.brand);
    const scenes = brand && Array.isArray(brand.scenes) ? brand.scenes : [];
    const refFile = req.file || null;
    const rawDesc = req.body && req.body.description;
    if (rawDesc !== undefined && rawDesc !== null && typeof rawDesc !== 'string') throw bad('The description must be text.');
    const description = str(rawDesc).replace(/\s+/g, ' ');
    if (description.length > 500) throw bad('Keep the description to 500 characters or fewer.');
    const sceneId = str(req.body && req.body.scene).toLowerCase();
    if (!sceneId && !description && !refFile) throw bad('Pick a scene, describe the ad you want or add a reference image.');
    let scene = null;
    if (sceneId) {
      scene = scenes.find((s) => s && s.id === sceneId);
      if (!scene) {
        const names = scenes.map((s) => s.name || s.id).join(', ');
        throw bad(`Unknown scene “${sceneId}”.${names ? ` Choose one of: ${names}.` : ''}`);
      }
    }
    const raw = req.body && req.body.headline;
    if (raw !== undefined && raw !== null && typeof raw !== 'string') throw bad('The headline must be text.');
    const headline = str(raw).replace(/\s+/g, ' ');
    if (headline.length > 60) throw bad('Keep the headline to 60 characters or fewer.');
    const rawFraming = req.body && req.body.framing;
    const framingHelp = refFile
      ? 'Choose a framing: detail, bust, waist, full or reference (Match reference).'
      : 'Choose a framing: detail, bust, waist or full.';
    if (rawFraming !== undefined && rawFraming !== null && typeof rawFraming !== 'string') throw bad(framingHelp);
    const framing = str(rawFraming).toLowerCase() || 'waist';
    if (!Object.hasOwn(FRAMINGS, framing)) throw bad(framingHelp);
    if (framing === 'reference' && !refFile) throw bad('Match reference needs a reference image.');
    if (busy) throw new HttpError(409, 'busy', 'Another edit is still running. Please wait for it to finish.');
    // A matched reference framing is fitted to the current photo's shape (portrait unless it was cropped).
    let frameShape = 'portrait';
    if (framing === 'reference') {
      try {
        const { width, height } = await sharp(await readCurrentImage(), { failOn: 'none' }).metadata();
        if (width && height) frameShape = width > height * 1.05 ? 'landscape' : height > width * 1.05 ? 'portrait' : 'square';
      } catch {
        // keep portrait; runEdit reports a missing image itself
      }
    }
    // Style reference first, then up to 3 product photos (precise edit takes 4 references).
    const styleRef = refFile ? (await normaliseUpload(refFile, 'ad-reference')).buffer : null;
    const products = await loadProductRefs(styleRef ? 3 : 4);
    const referenceImages = styleRef ? [styleRef, ...products] : products;
    console.log(`[scene] refs=${referenceImages.length} framing=${framing} scene=${scene ? scene.id : 'custom'} brief=${description ? description.length + ' chars' : 'none'} styleRef=${styleRef ? 'yes' : 'no'}`);
    res.json(
      await runEdit({
        tag: `ad-${scene ? scene.id : 'custom'}`,
        label: `Ad: ${scene ? scene.name || scene.id : 'Custom'} · ${FRAMINGS[framing].label}${styleRef ? ' · ref' : ''}`,
        prompt: scenePrompt({ scene, description, headline, productCount: products.length, framing, styleReference: !!styleRef, frameShape }, brand),
        referenceImages,
        quality: process.env.IDEOGRAM_AD_QUALITY || 'high',
      })
    );
  })
);

// --- product import from a pasted page URL (no Ideogram call, no busy lock)
app.post(
  '/api/product/import',
  ah(async (req, res) => {
    const url = str(req.body && req.body.url);
    if (!url) throw bad('Paste a product page link.');
    if (url.length > 2048) throw bad('That link is too long.');
    const saved = [];
    const accept = async (buf) => {
      try {
        const m = await sharp(buf, { failOn: 'none' }).metadata();
        if (m.format === 'svg') return false;
        if (m.width && m.height && Math.min(m.width, m.height) < 300) return false;
        const { file } = await normaliseUpload({ buffer: buf, originalname: 'import' }, 'import');
        saved.push(`${OUTPUTS_URL}/uploads/${file}`);
        return true;
      } catch {
        return false;
      }
    };
    let title = '';
    let finalUrl = url;
    try {
      ({ title, finalUrl } = await importProduct(url, { max: 4, accept, log: (m) => console.log(m) }));
    } catch (err) {
      if (err instanceof ImportError) {
        console.warn(`[import] ${url} failed (${err.kind}): ${err.message}`);
        if (err.kind === 'bad_url') throw bad(err.message);
        if (err.kind === 'no_images' && !saved.length) {
          throw bad('Couldn’t find product photos on that page. Save a photo and drop it in instead.');
        }
        if (!saved.length) {
          throw new HttpError(502, 'import_failed', 'That site didn’t let us read the page. Save a photo and drop it in instead.');
        }
      } else {
        throw err;
      }
    }
    let brandId = null;
    try {
      const host = new URL(finalUrl || url).hostname.toLowerCase().replace(/\.$/, '');
      const match = Object.values(loadBrands()).find((b) =>
        (Array.isArray(b.domains) ? b.domains : []).some((d) => {
          const dom = String(d).toLowerCase();
          return host === dom || host.endsWith('.' + dom);
        })
      );
      brandId = match ? match.id : null;
    } catch {
      brandId = null;
    }
    console.log(`[import] ${url} -> ${saved.length} image(s), brand=${brandId}`);
    res.json({ title, images: saved, brand: brandId });
  })
);

// --- crop (local, sharp attention strategy)
app.post(
  '/api/crop',
  ah(async (req, res) => {
    requireSession();
    const presetId = str(req.body && req.body.preset).toLowerCase();
    const preset = CROP_PRESETS[presetId];
    if (!preset) throw bad('Choose a crop: square, portrait, story or landscape.');
    const out = await exclusive(async () => {
      // Re-cropping a crop starts from the uncropped source so crops don't compound.
      const srcFile = current().cropSource || current().file;
      const srcPath = path.join(OUTPUTS_DIR, srcFile);
      if (!fs.existsSync(srcPath)) throw new HttpError(500, 'internal', 'The current image is missing. Please start a new session.');
      const meta = await sharp(srcPath).metadata();
      const W = meta.width;
      const H = meta.height;
      const ratio = preset.w / preset.h;
      let w;
      let h;
      if (W / H > ratio) {
        h = H;
        w = Math.round(H * ratio);
      } else {
        w = W;
        h = Math.round(W / ratio);
      }
      const buf = await sharp(srcPath)
        .resize(Math.max(1, w), Math.max(1, h), { fit: 'cover', position: sharp.strategy.attention })
        .png()
        .toBuffer();
      const saved = await saveOutput(buf, `crop-${presetId}`);
      return pushStep({ ...saved, label: preset.label, cropSource: srcFile });
    });
    res.json(out);
  })
);

// --- undo / redo
app.post(
  '/api/undo',
  ah(async (req, res) => {
    requireSession();
    if (busy) throw new HttpError(409, 'busy', 'Another edit is still running. Please wait for it to finish.');
    if (session.index <= 0) throw bad('Nothing to undo.');
    session.index -= 1;
    persistSession();
    res.json(imageResponse());
  })
);
app.post(
  '/api/redo',
  ah(async (req, res) => {
    requireSession();
    if (busy) throw new HttpError(409, 'busy', 'Another edit is still running. Please wait for it to finish.');
    if (session.index >= session.history.length - 1) throw bad('Nothing to redo.');
    session.index += 1;
    persistSession();
    res.json(imageResponse());
  })
);

// --- download
app.get(
  '/api/download',
  ah(async (req, res) => {
    requireSession();
    const step = current();
    const file = path.join(OUTPUTS_DIR, step.file);
    if (!fs.existsSync(file)) throw new HttpError(500, 'internal', 'The current image is missing. Please start a new session.');
    res.download(file, `house-model-${step.historyId}.png`, (err) => {
      if (err && !res.headersSent) sendError(res, err, req);
      else if (err) console.error('[download] failed mid-stream:', err.message);
    });
  })
);

// --- fit adjustments (server/fit.js): POST /api/edit/fit
registerFitRoute(app, { ah, runEdit, requireSession, brand: () => getBrand(session.brand), bad, limitText, productRefs: () => loadProductRefs(3) });

// --- camera try-on: dress the shopper's photo in the current outfit (not added to history)
const tryOnUpload = multer({ storage: multer.memoryStorage(), limits: uploadLimits(1), fileFilter: imageOnly }).single('photo');
app.post(
  '/api/tryon',
  tryOnUpload,
  ah(async (req, res) => {
    requireSession();
    if (!req.file) throw bad('Take a photo first.');
    const photo = await normaliseUpload(req.file, 'tryon-photo');
    const out = await exclusive(async () => {
      const styled = await readCurrentImage();
      const products = await loadProductRefs(3);
      const prompt = tryOnPrompt({ productCount: products.length });
      console.log(`[tryon] refs=${1 + products.length}`);
      const t0 = Date.now();
      const result = await ideogram.preciseEdit({ image: photo.buffer, prompt, referenceImages: [styled, ...products] });
      const saved = await saveOutput(firstImage(result), 'tryon');
      console.log(`[tryon] done in ${Date.now() - t0} ms -> ${saved.imageUrl}`);
      return { imageUrl: saved.imageUrl };
    });
    res.json(out);
  })
);

// --- video (Level 3: not implemented)
const notSupported = (req, res) =>
  res.status(501).json({ error: { code: 'not_supported', message: 'Video isn’t available yet.' } });
app.post('/api/video', notSupported);
app.get('/api/video/:jobId', notSupported);

mountDetail(app, { exclusive, requireSession, readCurrentImage, saveOutput, pushStep, loadProductRefs, bad });

// --- unknown API routes
app.use('/api', (req, res) => {
  res.status(404).json({ error: { code: 'not_found', message: 'Unknown API route.' } });
});

// --- static
// Roots are served so both live (/outputs/x.png) and mock (/outputs/mock/x.png) URLs resolve.
app.use('/outputs', express.static(OUTPUTS_ROOT, { index: false }));
app.use('/models', express.static(MODELS_ROOT, { index: false }));
app.use(express.static(PUBLIC_DIR));

// --- error handler (must have 4 args)
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => sendError(res, err, req));

// ---------------------------------------------------------------- boot
process.on('unhandledRejection', (err) => console.error('[unhandledRejection]', err));
process.on('uncaughtException', (err) => console.error('[uncaughtException]', err));

loadSession();
const PORT = Number(process.env.PORT) || 3000;
const server = app.listen(PORT, () => {
  console.log(`House Model Studio on http://localhost:${PORT} (mock: ${MOCK}; storage: ${path.relative(ROOT, OUTPUTS_DIR) || 'outputs'}, ${path.relative(ROOT, MODELS_DIR)})`);
});
// Ideogram calls can take a while with retries; don't let Node cut long requests.
server.requestTimeout = 10 * 60 * 1000;
server.on('error', (err) => {
  console.error(`[server] ${err.message}`);
  if (err.code === 'EADDRINUSE') process.exit(1);
});
