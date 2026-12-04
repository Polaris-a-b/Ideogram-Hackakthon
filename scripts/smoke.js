#!/usr/bin/env node
// Smoke test for the House Model Studio demo path (see CONTRACT.md).
//
//   node scripts/smoke.js [--runs N] [--recast] [--busy | --no-busy]
//   BASE_URL=http://localhost:3102 node scripts/smoke.js --runs 2
//
// Env:
//   BASE_URL      server origin (default http://localhost:3000)
//   SMOKE_SCENE   scene id for the ad step (default alpine-ridge)
//   SMOKE_SAMPLE  product photo for the dress step (default samples/shell-jacket.png)
//   DRESS_FIELD   multipart field names for dress: "plain" -> images/sizes,
//                 "brackets" -> images[]/sizes[] (default plain)
//
// No dependencies: global fetch / FormData / Blob only.

import { readFile, writeFile, mkdir, access } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE = (process.env.BASE_URL || 'http://localhost:3000').replace(/\/+$/, '');
const OUT_DIR = path.join(ROOT, 'outputs', 'smoke');
const REQUEST_TIMEOUT_MS = 180_000;
const MIN_IMAGE_BYTES = 2_000;
const SCENE_ID = process.env.SMOKE_SCENE || 'alpine-ridge';

// ---------- args ----------
const argv = process.argv.slice(2);
function flag(name) { return argv.includes(name); }
function opt(name, def) {
  const i = argv.indexOf(name);
  if (i === -1) return def;
  const v = argv[i + 1];
  if (v === undefined || v.startsWith('--')) { console.error(`${name} needs a value`); process.exit(2); }
  return v;
}
const RUNS = Number.parseInt(opt('--runs', '1'), 10);
if (!Number.isInteger(RUNS) || RUNS < 1) { console.error('--runs must be a positive integer'); process.exit(2); }
const RECAST = flag('--recast');
const DRESS_BRACKETS = (process.env.DRESS_FIELD || 'plain') === 'brackets';
const IMAGES_FIELD = DRESS_BRACKETS ? 'images[]' : 'images';
const SIZES_FIELD = DRESS_BRACKETS ? 'sizes[]' : 'sizes';

// ---------- output ----------
const C = process.stdout.isTTY
  ? { red: s => `\x1b[31m${s}\x1b[0m`, green: s => `\x1b[32m${s}\x1b[0m`, yellow: s => `\x1b[33m${s}\x1b[0m`, bold: s => `\x1b[1m${s}\x1b[0m`, dim: s => `\x1b[2m${s}\x1b[0m` }
  : { red: s => s, green: s => s, yellow: s => s, bold: s => s, dim: s => s };

const rows = [];      // { run, step, status, ms, ok, detail }
const warnings = [];  // strings

function warn(msg) { warnings.push(msg); }

function printTable() {
  const head = ['run', 'step', 'http', 'ms', 'result', 'detail'];
  const data = rows.map(r => [String(r.run), r.step, String(r.status ?? '-'), String(r.ms), r.ok ? 'PASS' : 'FAIL', r.detail || '']);
  const widths = head.map((h, i) => Math.max(h.length, ...data.map(d => d[i].length)));
  widths[5] = Math.min(widths[5], 70);
  const line = cells => cells.map((c, i) => (i === 5 ? c.slice(0, 70) : c).padEnd(widths[i])).join('  ');
  console.log('\n' + C.bold(line(head)));
  console.log(widths.map(w => '-'.repeat(w)).join('  '));
  for (const d of data) {
    const s = line(d);
    console.log(d[4] === 'PASS' ? s : C.red(s));
  }
}

function printWarnings() {
  if (!warnings.length) return;
  console.log('\n' + C.yellow(C.bold(`WARNINGS (${warnings.length})`)));
  for (const w of [...new Set(warnings)]) console.log(C.yellow('  - ' + w));
}

class StepError extends Error {
  constructor(message, res) { super(message); this.res = res; }
}

function fail(step, res, message) {
  printTable();
  printWarnings();
  console.error('\n' + C.red(C.bold('================ SMOKE FAILED ================')));
  console.error(C.red(`step:    ${step}`));
  console.error(C.red(`reason:  ${message}`));
  if (res) {
    console.error(C.red(`request: ${res.method} ${res.url}`));
    console.error(C.red(`status:  ${res.status}`));
    console.error(C.red(`type:    ${res.contentType || '-'}`));
    const body = res.json !== undefined ? JSON.stringify(res.json, null, 2) : (res.text ?? `<${res.bytes?.length ?? 0} bytes binary>`);
    console.error(C.red('body:\n' + String(body).slice(0, 3000)));
  }
  console.error(C.red(C.bold('==============================================')));
  process.exit(1);
}

// ---------- http ----------
async function request(method, urlPath, { json, form } = {}) {
  const url = new URL(urlPath, BASE + '/').toString();
  const init = { method, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS), headers: {} };
  if (json !== undefined) { init.body = JSON.stringify(json); init.headers['content-type'] = 'application/json'; }
  if (form !== undefined) init.body = form; // fetch sets the multipart boundary
  let r;
  try {
    r = await fetch(url, init);
  } catch (e) {
    const cause = e.cause?.code || e.cause?.message || e.name;
    throw new StepError(`network error: ${e.message} (${cause})`, { method, url, status: 'ERR', text: String(e.stack || e) });
  }
  const contentType = r.headers.get('content-type') || '';
  const bytes = Buffer.from(await r.arrayBuffer());
  const res = { method, url, status: r.status, headers: r.headers, contentType, bytes };
  if (contentType.includes('application/json')) {
    try { res.json = JSON.parse(bytes.toString('utf8')); } catch { res.text = bytes.toString('utf8'); }
  } else if (contentType.startsWith('text/')) {
    res.text = bytes.toString('utf8');
  }
  return res;
}

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
function pngInfo(buf) {
  if (!buf || buf.length < 24 || !buf.subarray(0, 8).equals(PNG_MAGIC)) return null;
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

function expectStatus(res, code) {
  if (res.status !== code) throw new StepError(`expected HTTP ${code}, got ${res.status}`, res);
}

async function fetchPng(imageUrl, ctx) {
  const res = await request('GET', imageUrl);
  if (res.status !== 200) throw new StepError(`GET ${ctx} imageUrl -> ${res.status}`, res);
  if (!res.contentType.startsWith('image/png')) throw new StepError(`GET ${ctx} imageUrl content-type is "${res.contentType}", expected image/png`, res);
  if (res.bytes.length < MIN_IMAGE_BYTES) throw new StepError(`GET ${ctx} imageUrl body is only ${res.bytes.length} bytes`, res);
  const info = pngInfo(res.bytes);
  if (!info) throw new StepError(`GET ${ctx} imageUrl body is not a PNG (bad magic bytes)`, res);
  return { ...info, size: res.bytes.length, bytes: res.bytes };
}

// Validates a contract "image response" and the image it points to.
async function checkImageResponse(res, stepName, prevHistoryId) {
  expectStatus(res, 200);
  const j = res.json;
  if (!j || typeof j !== 'object') throw new StepError('response is not JSON', res);
  if (typeof j.imageUrl !== 'string' || !j.imageUrl) throw new StepError('imageUrl missing', res);
  if (j.historyId === undefined || j.historyId === null || j.historyId === '') throw new StepError('historyId missing', res);
  for (const k of ['label', 'canUndo', 'canRedo']) {
    if (!(k in j)) warn(`${stepName}: response missing "${k}" (CONTRACT image response)`);
  }
  if ('canUndo' in j && typeof j.canUndo !== 'boolean') warn(`${stepName}: canUndo is not boolean (${JSON.stringify(j.canUndo)})`);
  if ('canRedo' in j && typeof j.canRedo !== 'boolean') warn(`${stepName}: canRedo is not boolean (${JSON.stringify(j.canRedo)})`);
  if (prevHistoryId !== undefined && String(j.historyId) === String(prevHistoryId)) {
    warn(`${stepName}: historyId did not change from previous step (${j.historyId})`);
  }
  if (/^https?:\/\//i.test(j.imageUrl)) warn(`${stepName}: imageUrl is absolute (${j.imageUrl}); CONTRACT says root-relative`);
  const img = await fetchPng(j.imageUrl, stepName);
  return { ...j, img };
}

function checkErrorShape(res, wantStatus, wantCode) {
  if (res.status !== wantStatus) throw new StepError(`expected HTTP ${wantStatus}, got ${res.status}`, res);
  const e = res.json?.error;
  if (!e || typeof e !== 'object') throw new StepError('error body missing { error: { code, message } }', res);
  if (typeof e.code !== 'string' || !e.code) throw new StepError('error.code missing', res);
  if (typeof e.message !== 'string' || !e.message) throw new StepError('error.message missing', res);
  if (wantCode && e.code !== wantCode) throw new StepError(`expected error.code "${wantCode}", got "${e.code}"`, res);
  if (/\n\s+at\s|Error:|stack/i.test(e.message)) warn(`error.message looks like a stack trace / raw error: "${e.message.slice(0, 120)}"`);
  return e;
}

async function step(run, name, fn) {
  const t0 = performance.now();
  try {
    const out = await fn();
    const ms = Math.round(performance.now() - t0);
    rows.push({ run, step: name, status: out?.status ?? 200, ms, ok: true, detail: out?.detail || '' });
    return out;
  } catch (e) {
    const ms = Math.round(performance.now() - t0);
    rows.push({ run, step: name, status: e.res?.status ?? 'ERR', ms, ok: false, detail: e.message });
    fail(`${name} (run ${run})`, e.res, e.message + (e instanceof StepError ? '' : '\n' + (e.stack || '')));
  }
}

const describe = (r) => `hid=${r.historyId} ${r.img.width}x${r.img.height} ${(r.img.size / 1024).toFixed(0)}KB${r.label ? ` "${String(r.label).slice(0, 24)}"` : ''}`;

// ---------- sample ----------
async function loadSample() {
  const p = process.env.SMOKE_SAMPLE ? path.resolve(process.env.SMOKE_SAMPLE) : path.join(ROOT, 'samples', 'shell-jacket.png');
  try { await access(p); } catch { fail('load sample', null, `sample product photo not found: ${p} (run: node scripts/make-sample.js)`); }
  const buf = await readFile(p);
  const isPng = buf.subarray(0, 8).equals(PNG_MAGIC);
  const isJpeg = buf[0] === 0xff && buf[1] === 0xd8;
  if (!isPng && !isJpeg) fail('load sample', null, `sample is not a PNG/JPEG: ${p}`);
  return { buf, name: path.basename(p), type: isPng ? 'image/png' : 'image/jpeg' };
}

// ---------- main ----------
async function main() {
  console.log(C.bold(`House Model Studio smoke -> ${BASE}`) + C.dim(`  runs=${RUNS}${RECAST ? ' recast' : ''} dress-fields=${IMAGES_FIELD}/${SIZES_FIELD}`));
  await mkdir(OUT_DIR, { recursive: true });
  const sample = await loadSample();

  // 0. status
  let mock = false;
  await step(0, 'GET /api/status', async () => {
    const res = await request('GET', '/api/status');
    expectStatus(res, 200);
    const j = res.json;
    if (!j || typeof j.mock !== 'boolean') throw new StepError('status.mock missing or not boolean', res);
    if (!j.features || typeof j.features !== 'object') warn('status.features missing');
    else for (const k of ['crop', 'video', 'undo', 'upscale']) if (typeof j.features[k] !== 'boolean') warn(`status.features.${k} missing/not boolean`);
    mock = j.mock;
    return { status: res.status, detail: `mock=${j.mock} features=${JSON.stringify(j.features || {})}` };
  });
  console.log(mock ? C.yellow('Server is in MOCK mode (no Ideogram calls).') : C.bold(C.yellow('Server is LIVE: this run spends Ideogram credits.')));
  const BUSY = flag('--busy') || (mock && !flag('--no-busy'));

  await step(0, 'GET /api/brands', async () => {
    const res = await request('GET', '/api/brands');
    expectStatus(res, 200);
    const list = res.json?.brands;
    if (!Array.isArray(list)) throw new StepError('brands is not an array', res);
    if (!list.some(b => b?.id === 'arcteryx')) throw new StepError('arcteryx brand not listed', res);
    const scenes = list[0]?.scenes;
    if (!Array.isArray(scenes) || scenes.length < 1) throw new StepError('brands[0].scenes missing or empty', res);
    for (const sc of scenes) if (!sc?.id || !sc?.name) warn(`brands[0].scenes entry missing id/name: ${JSON.stringify(sc)}`);
    const arc = list.find(b => b.id === 'arcteryx');
    if (!arc?.scenes?.some(sc => sc.id === SCENE_ID)) warn(`arcteryx scenes do not include "${SCENE_ID}" (smoke uses it)`);
    return { status: 200, detail: list.map(b => `${b.id}:${b.name} scenes=[${(b.scenes || []).map(sc => sc.id).join(',')}]`).join(', ') };
  });

  // 1. house model (once)
  const models = await step(0, 'GET /api/models', async () => {
    const res = await request('GET', '/api/models');
    expectStatus(res, 200);
    const m = res.json?.models;
    if (!m || typeof m !== 'object' || !('woman' in m) || !('man' in m)) throw new StepError('models.{woman,man} missing', res);
    return { status: 200, models: m, detail: `woman=${m.woman ?? 'null'} man=${m.man ?? 'null'}` };
  });

  if (!models.models.woman || RECAST) {
    const cands = await step(0, 'POST /api/setup/candidates', async () => {
      const res = await request('POST', '/api/setup/candidates', { json: { model: 'woman' } });
      expectStatus(res, 200);
      const c = res.json?.candidates;
      if (!Array.isArray(c) || c.length !== 2 || !c.every(u => typeof u === 'string' && u)) throw new StepError('expected candidates: [url, url]', res);
      if (c[0] === c[1]) throw new StepError('both candidates have the same URL', res);
      const imgs = [];
      for (const u of c) imgs.push(await fetchPng(u, 'candidate'));
      if (imgs[0].bytes.equals(imgs[1].bytes)) warn('setup/candidates: the two candidate images are byte-identical');
      return { status: 200, candidates: c, detail: c.map((u, i) => `${u} ${imgs[i].width}x${imgs[i].height}`).join(' | ') };
    });
    await step(0, 'POST /api/setup/choose', async () => {
      const res = await request('POST', '/api/setup/choose', { json: { model: 'woman', candidateUrl: cands.candidates[0] } });
      expectStatus(res, 200);
      if (typeof res.json?.imageUrl !== 'string') throw new StepError('imageUrl missing', res);
      const img = await fetchPng(res.json.imageUrl, 'chosen model');
      return { status: 200, detail: `${res.json.imageUrl} ${img.width}x${img.height}` };
    });
    await step(0, 'GET /api/models (after)', async () => {
      const res = await request('GET', '/api/models');
      expectStatus(res, 200);
      if (!res.json?.models?.woman) throw new StepError('models.woman still null after choose', res);
      await fetchPng(res.json.models.woman, 'models.woman');
      return { status: 200, detail: `woman=${res.json.models.woman}` };
    });
  } else {
    await step(0, 'fetch models.woman', async () => {
      const img = await fetchPng(models.models.woman, 'models.woman');
      if (!mock && img.width === 832 && img.height === 1248) {
        warn('models.woman is 832x1248 = the MOCK placeholder size. A mock run probably overwrote models/woman.png; re-run with --recast before the demo.');
      }
      return { status: 200, detail: `exists ${img.width}x${img.height} (skip setup; --recast to redo)` };
    });
  }

  // 2..8 session path, N times
  const runTimes = [];
  for (let run = 1; run <= RUNS; run++) {
    const tRun = performance.now();
    const hist = [];

    const start = await step(run, 'POST /api/session/start', async () => {
      const res = await request('POST', '/api/session/start', { json: { brand: 'arcteryx', model: 'woman' } });
      const r = await checkImageResponse(res, 'session/start');
      if (r.canUndo === true) warn('session/start: canUndo is true on a fresh session');
      return { ...r, status: 200, detail: describe(r) };
    });
    hist.push(start.historyId);

    const hair = await step(run, 'POST /api/edit/hair-makeup', async () => {
      const res = await request('POST', '/api/edit/hair-makeup', { json: { hair: 'sleek low bun, a few loose strands', makeup: 'natural dewy skin, soft brown liner' } });
      const r = await checkImageResponse(res, 'hair-makeup', start.historyId);
      return { ...r, status: 200, detail: describe(r) };
    });
    hist.push(hair.historyId);

    // error paths, once, while a session exists (they must not change the current image)
    if (run === 1) {
      await step(run, 'ERR colour bad hex -> 400', async () => {
        const res = await request('POST', '/api/edit/colour', { json: { item: 'jacket', hex: 'not-a-colour' } });
        const e = checkErrorShape(res, 400);
        if (e.code !== 'bad_request') warn(`colour bad hex: error.code is "${e.code}", expected "bad_request"`);
        return { status: res.status, detail: `${e.code}: ${e.message}` };
      });
      await step(run, 'ERR dress no files -> 400', async () => {
        const fd = new FormData();
        fd.append(SIZES_FIELD, 'M');
        const res = await request('POST', '/api/edit/dress', { form: fd });
        const e = checkErrorShape(res, 400);
        if (e.code !== 'bad_request') warn(`dress no files: error.code is "${e.code}", expected "bad_request"`);
        return { status: res.status, detail: `${e.code}: ${e.message}` };
      });
      await step(run, 'ERR scene unknown -> 400', async () => {
        const res = await request('POST', '/api/edit/scene', { json: { scene: 'no-such-scene-xyz' } });
        const e = checkErrorShape(res, 400);
        if (e.code !== 'bad_request') warn(`scene unknown: error.code is "${e.code}", expected "bad_request"`);
        return { status: res.status, detail: `${e.code}: ${e.message}` };
      });
      await step(run, 'ERR scene headline >60 -> 400', async () => {
        const res = await request('POST', '/api/edit/scene', { json: { scene: SCENE_ID, headline: 'H'.repeat(61) } });
        const e = checkErrorShape(res, 400);
        if (e.code !== 'bad_request') warn(`scene long headline: error.code is "${e.code}", expected "bad_request"`);
        return { status: res.status, detail: `${e.code}: ${e.message}` };
      });
      await step(run, 'ERR colour no body -> 400', async () => {
        const res = await request('POST', '/api/edit/colour', { json: {} });
        const e = checkErrorShape(res, 400);
        return { status: res.status, detail: `${e.code}: ${e.message}` };
      });
      await step(run, 'GET /api/session (unchanged)', async () => {
        const res = await request('GET', '/api/session');
        expectStatus(res, 200);
        const s = res.json?.session;
        if (!s) throw new StepError('session is null mid-run', res);
        if (String(s.historyId) !== String(hair.historyId)) throw new StepError(`a rejected request changed the session (historyId ${hair.historyId} -> ${s.historyId})`, res);
        return { status: 200, detail: `historyId still ${s.historyId}` };
      });
    }

    const dress = await step(run, 'POST /api/edit/dress', async () => {
      const fd = new FormData();
      fd.append(IMAGES_FIELD, new Blob([sample.buf], { type: sample.type }), sample.name);
      fd.append(SIZES_FIELD, 'M');
      const res = await request('POST', '/api/edit/dress', { form: fd });
      const r = await checkImageResponse(res, 'dress', hair.historyId);
      return { ...r, status: 200, detail: describe(r) };
    });
    hist.push(dress.historyId);

    const colour = await step(run, 'POST /api/edit/colour', async () => {
      const res = await request('POST', '/api/edit/colour', { json: { item: 'jacket', hex: '#1F6F5C' } });
      const r = await checkImageResponse(res, 'colour', dress.historyId);
      return { ...r, status: 200, detail: describe(r) };
    });
    hist.push(colour.historyId);

    const tweak = await step(run, 'POST /api/edit/tweak', async () => {
      const fd = new FormData();
      fd.append('text', 'add a subtle smile');
      const res = await request('POST', '/api/edit/tweak', { form: fd });
      const r = await checkImageResponse(res, 'tweak', colour.historyId);
      return { ...r, status: 200, detail: describe(r) };
    });
    hist.push(tweak.historyId);

    const scene = await step(run, 'POST /api/edit/scene', async () => {
      const res = await request('POST', '/api/edit/scene', { json: { scene: SCENE_ID, headline: 'Built for the ridge.' } });
      const r = await checkImageResponse(res, 'scene', tweak.historyId);
      if (typeof r.label !== 'string' || !r.label.startsWith('Ad:')) throw new StepError(`label should start with "Ad:", got ${JSON.stringify(r.label)}`, res);
      return { ...r, status: 200, detail: describe(r) };
    });
    hist.push(scene.historyId);

    const crop = await step(run, 'POST /api/crop portrait', async () => {
      const res = await request('POST', '/api/crop', { json: { preset: 'portrait' } });
      const r = await checkImageResponse(res, 'crop', scene.historyId);
      const ratio = r.img.width / r.img.height;
      if (Math.abs(ratio - 0.8) > 0.01) throw new StepError(`portrait crop should be 4:5, got ${r.img.width}x${r.img.height} (ratio ${ratio.toFixed(3)})`, res);
      return { ...r, status: 200, detail: describe(r) };
    });
    hist.push(crop.historyId);

    await step(run, 'GET /api/download', async () => {
      const res = await request('GET', '/api/download');
      expectStatus(res, 200);
      if (!res.contentType.startsWith('image/png')) throw new StepError(`content-type "${res.contentType}", expected image/png`, res);
      const cd = res.headers.get('content-disposition') || '';
      if (!/attachment/i.test(cd)) throw new StepError(`content-disposition "${cd}" is not an attachment`, res);
      const want = `house-model-${crop.historyId}.png`;
      if (!cd.includes(want)) warn(`download: filename in "${cd}" is not "${want}"`);
      const info = pngInfo(res.bytes);
      if (!info || res.bytes.length < MIN_IMAGE_BYTES) throw new StepError(`download body is not a non-trivial PNG (${res.bytes.length} bytes)`, res);
      if (!res.bytes.equals(crop.img.bytes)) warn('download: bytes differ from the current (crop) imageUrl');
      const file = path.join(OUT_DIR, `run${run}-${Date.now()}-${String(crop.historyId).replace(/[^\w.-]/g, '_')}.png`);
      await writeFile(file, res.bytes);
      return { status: 200, detail: `${info.width}x${info.height} -> ${path.relative(ROOT, file)}` };
    });

    await step(run, 'GET /api/session', async () => {
      const res = await request('GET', '/api/session');
      expectStatus(res, 200);
      const s = res.json?.session;
      if (!s) throw new StepError('session is null after the demo path', res);
      if (String(s.historyId) !== String(crop.historyId)) throw new StepError(`session.historyId ${s.historyId} != last step ${crop.historyId}`, res);
      if (s.brand !== 'arcteryx' || s.model !== 'woman') warn(`session brand/model is ${s.brand}/${s.model}`);
      if (!Array.isArray(s.history)) throw new StepError('session.history is not an array', res);
      const ids = s.history.map(h => String(h.historyId));
      const missing = hist.filter(h => !ids.includes(String(h)));
      if (missing.length) warn(`session.history is missing steps from this run: ${missing.join(', ')}`);
      if (s.history.length !== hist.length) warn(`session.history has ${s.history.length} steps, expected ${hist.length} (start + 6 edits) for a fresh session`);
      if (new Set(ids).size !== ids.length) warn('session.history has duplicate historyIds');
      return { status: 200, detail: `history=${s.history.length} steps, current=${s.historyId}` };
    });

    if (BUSY && run === RUNS) {
      await step(run, 'ERR concurrent edits -> 409 busy', async () => {
        const mk = () => { const fd = new FormData(); fd.append('text', 'slightly warmer light'); return request('POST', '/api/edit/tweak', { form: fd }); };
        const [a, b] = await Promise.all([mk(), mk()]);
        const codes = [a.status, b.status].sort();
        const busy = [a, b].find(r => r.status === 409);
        if (codes[0] !== 200 || codes[1] !== 409) throw new StepError(`expected one 200 and one 409, got ${a.status} and ${b.status}`, busy || b);
        const e = checkErrorShape(busy, 409, 'busy');
        return { status: '200+409', detail: `${e.code}: ${e.message}` };
      });
    }

    runTimes.push(Math.round(performance.now() - tRun));
  }

  printTable();
  printWarnings();
  const total = runTimes.reduce((a, b) => a + b, 0);
  console.log('\n' + C.green(C.bold(`SMOKE PASSED`)) + `  ${rows.length} checks, ${RUNS} run(s), session path ${runTimes.map(t => (t / 1000).toFixed(1) + 's').join(' / ')} (total ${(total / 1000).toFixed(1)}s)${mock ? ' [mock]' : ' [live]'}`);
  console.log(C.dim(`finals saved in ${path.relative(ROOT, OUT_DIR)}/`));
}

main().catch(e => fail('unexpected', e.res, e.stack || String(e)));
