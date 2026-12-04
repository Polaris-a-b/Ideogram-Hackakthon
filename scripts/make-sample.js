#!/usr/bin/env node
// Generates the product photos used by the smoke test's dress step.
//
//   node scripts/make-sample.js            # make any missing samples
//   node scripts/make-sample.js --force    # regenerate all
//   node scripts/make-sample.js --only jacket|trousers
//
// Uses `generate` from server/ideogram.js when it exists (and is not in mock mode),
// otherwise calls the Ideogram API directly. Spends Ideogram credits (1 image per sample).
// Never prints the API key.

import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { access, mkdir, writeFile } from 'node:fs/promises';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.chdir(ROOT); // dotenv reads .env from cwd
await import('dotenv/config');
const sharp = (await import('sharp')).default;

const SAMPLES_DIR = path.join(ROOT, 'samples');
const NEGATIVE = 'logo, brand name, wordmark, chest logo, printed text, text, letters, words, numbers, label, tag, watermark, emblem, badge, person, model, face, hands, mannequin head, hanger, helmet, goggles, props, grey background, gradient background, vignette, coloured background, shadows on background';

const SAMPLES = {
  jacket: {
    file: 'shell-jacket.png',
    prompt: 'Professional e-commerce studio product photograph of a technical hardshell mountain jacket, invisible ghost-mannequin front view, slate grey waterproof three-layer fabric with a subtle matte sheen, large empty adjustable storm hood standing upright, articulated sleeves, watertight centre zip with a small minimal pull tab, two chest pockets with laminated zips, clean taped seams, adjustable hem and velcro cuffs, minimalist premium alpine design, isolated on a pure bright white (#FFFFFF) seamless background, soft even diffused lighting, crisp fabric detail, centred, full garment visible, plain unbranded fabric with no logos and no text anywhere',
  },
  trousers: {
    file: 'trousers.png',
    prompt: 'Professional e-commerce studio product photograph of technical alpine softshell trousers, invisible ghost-mannequin front view, charcoal black stretch fabric, articulated knees, slim tapered fit, zip thigh pocket with a small minimal pull tab, integrated plain webbing belt, reinforced instep patches at the hem, minimalist premium mountaineering design, isolated on a pure bright white (#FFFFFF) seamless background, soft even diffused lighting, crisp fabric detail, centred, full garment visible, plain unbranded fabric with no logos and no text anywhere',
  },
};

const argv = process.argv.slice(2);
const FORCE = argv.includes('--force');
const onlyIdx = argv.indexOf('--only');
const ONLY = onlyIdx >= 0 ? argv[onlyIdx + 1] : null;
if (ONLY && !SAMPLES[ONLY]) { console.error(`--only must be one of: ${Object.keys(SAMPLES).join(', ')}`); process.exit(2); }

// ---------- generator: server/ideogram.js if ready, else direct API ----------
async function loadServerGenerate() {
  const p = path.join(ROOT, 'server', 'ideogram.js');
  try { await access(p); } catch { return null; }
  try {
    const mod = await import(pathToFileURL(p).href);
    if (typeof mod.generate !== 'function') { console.log('server/ideogram.js has no generate export; using direct API'); return null; }
    if (mod.isMock) { console.log('server/ideogram.js is in mock mode (IDEOGRAM_MOCK=1); using direct API'); return null; }
    return async ({ prompt, negativePrompt }) => {
      const out = await mod.generate({ prompt, negativePrompt, numImages: 1, aspectRatio: '1x1' });
      const buf = out?.images?.[0]?.buffer;
      if (!Buffer.isBuffer(buf)) throw new Error('server/ideogram.js generate() returned no images[0].buffer');
      return buf;
    };
  } catch (e) {
    console.log(`server/ideogram.js failed to import (${e.message}); using direct API`);
    return null;
  }
}

const ENDPOINTS = [
  'https://api.ideogram.ai/v2/image/generate/ideogram-3',
  'https://api.ideogram.ai/v1/ideogram-v3/generate',
];

async function directGenerate({ prompt, negativePrompt }) {
  const key = process.env.IDEOGRAM_API_KEY;
  if (!key) throw new Error('IDEOGRAM_API_KEY is not set (expected in .env)');
  let lastErr;
  for (const url of ENDPOINTS) {
    for (const withAspect of [true, false]) {
      const fd = new FormData();
      fd.append('prompt', prompt);
      fd.append('negative_prompt', negativePrompt);
      fd.append('num_images', '1');
      if (withAspect) fd.append('aspect_ratio', '1x1');
      let r;
      try {
        r = await fetch(url, { method: 'POST', headers: { 'Api-Key': key }, body: fd, signal: AbortSignal.timeout(120_000) });
      } catch (e) { lastErr = new Error(`${url}: network error ${e.message}`); break; }
      const text = await r.text();
      if (r.status === 404) { lastErr = new Error(`${url}: 404`); break; }
      if ((r.status === 400 || r.status === 422) && withAspect && /aspect/i.test(text)) { lastErr = new Error(`${url}: ${r.status} ${text.slice(0, 300)}`); continue; }
      if (!r.ok) throw new Error(`Ideogram ${url} -> HTTP ${r.status}: ${text.slice(0, 500)}`);
      let j;
      try { j = JSON.parse(text); } catch { throw new Error(`Ideogram returned non-JSON: ${text.slice(0, 200)}`); }
      const item = j.data?.[0];
      if (!item?.url) throw new Error(`Ideogram returned no image url (is_image_safe=${item?.is_image_safe}): ${text.slice(0, 300)}`);
      const img = await fetch(item.url, { signal: AbortSignal.timeout(60_000) });
      if (!img.ok) throw new Error(`downloading generated image -> HTTP ${img.status}`);
      console.log(`  via ${url} (${item.resolution || '?'})`);
      return Buffer.from(await img.arrayBuffer());
    }
  }
  throw lastErr || new Error('all Ideogram endpoints failed');
}

// ---------- main ----------
await mkdir(SAMPLES_DIR, { recursive: true });
const serverGenerate = await loadServerGenerate();
const gen = serverGenerate || directGenerate;
console.log(`generator: ${serverGenerate ? 'server/ideogram.js generate()' : 'direct Ideogram API'}`);

let failed = 0;
for (const [name, s] of Object.entries(SAMPLES)) {
  if (ONLY && name !== ONLY) continue;
  const out = path.join(SAMPLES_DIR, s.file);
  if (!FORCE) {
    try { await access(out); console.log(`${name}: ${path.relative(ROOT, out)} exists (use --force to regenerate)`); continue; } catch {}
  }
  const t0 = performance.now();
  try {
    console.log(`${name}: generating...`);
    const raw = await gen({ prompt: s.prompt, negativePrompt: NEGATIVE });
    const png = await sharp(raw).png().toBuffer();
    const meta = await sharp(png).metadata();
    if (meta.format !== 'png' || !meta.width || !meta.height) throw new Error('result is not a valid PNG');
    await writeFile(out, png);
    console.log(`${name}: saved ${path.relative(ROOT, out)} ${meta.width}x${meta.height} ${(png.length / 1024).toFixed(0)}KB in ${((performance.now() - t0) / 1000).toFixed(1)}s`);
  } catch (e) {
    failed++;
    console.error(`${name}: FAILED - ${e.message}`);
  }
}
process.exit(failed ? 1 : 0);
