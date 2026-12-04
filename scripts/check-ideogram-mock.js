#!/usr/bin/env node
// Offline check of server/ideogram.js in mock mode (no network, no credits).
//   node scripts/check-ideogram-mock.js
process.env.IDEOGRAM_MOCK = '1';
const sharp = (await import('sharp')).default;
const m = await import('../server/ideogram.js');

let failed = 0;
const ok = (cond, msg) => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${msg}`); if (!cond) failed++; };
async function checkResult(label, p, wantN) {
  const t0 = performance.now();
  let r;
  try { r = await p; } catch (e) { ok(false, `${label} threw ${e.name}: ${e.message}`); return null; }
  const ms = Math.round(performance.now() - t0);
  ok(Array.isArray(r?.images) && r.images.length === wantN, `${label}: ${r?.images?.length} image(s), want ${wantN} (${ms}ms)`);
  for (const [i, img] of (r?.images || []).entries()) {
    ok(Buffer.isBuffer(img.buffer) && img.mimeType === 'image/png', `${label}[${i}]: Buffer + mimeType image/png (got ${img.mimeType})`);
    const meta = await sharp(img.buffer).metadata();
    ok(meta.format === 'png' && meta.width === 832 && meta.height === 1248, `${label}[${i}]: ${meta.format} ${meta.width}x${meta.height}, want png 832x1248`);
  }
  return r;
}

ok(m.isMock === true, 'isMock === true with IDEOGRAM_MOCK=1');
for (const fn of ['generate', 'preciseEdit', 'upscale', 'pollGeneration']) ok(typeof m[fn] === 'function', `exports ${fn}()`);
ok(typeof m.IdeogramError === 'function', 'exports IdeogramError');
const e = new m.IdeogramError('x', { status: 409, code: 'busy', retryable: true, userMessage: 'u' });
ok(e instanceof Error && e.status === 409 && e.code === 'busy' && e.retryable === true && e.userMessage === 'u', 'IdeogramError carries status/code/retryable/userMessage');

const src = (await sharp({ create: { width: 832, height: 1248, channels: 3, background: '#888' } }).png().toBuffer());
const g2 = await checkResult('generate numImages:2', m.generate({ prompt: 'house model woman, studio', numImages: 2 }), 2);
if (g2?.images?.length === 2) ok(!g2.images[0].buffer.equals(g2.images[1].buffer), 'generate numImages:2 placeholders differ');
await checkResult('generate', m.generate({ prompt: 'one' }), 1);
await checkResult('preciseEdit', m.preciseEdit({ image: src, prompt: 'change hair' }), 1);
await checkResult('preciseEdit w/ refs', m.preciseEdit({ image: src, prompt: 'dress', referenceImages: [src, src] }), 1);
await checkResult('upscale', m.upscale({ image: src, prompt: '' }), 1);
try {
  const r = await m.pollGeneration('abc');
  console.log(`INFO  pollGeneration in mock resolved: ${JSON.stringify(Object.keys(r || {}))}`);
} catch (err) {
  ok(err instanceof m.IdeogramError, `pollGeneration threw IdeogramError code=${err.code}`);
}
console.log(failed ? `\n${failed} FAILED` : '\nALL PASS');
process.exit(failed ? 1 : 0);
