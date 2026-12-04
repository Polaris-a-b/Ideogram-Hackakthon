// server/ideogram.js — Ideogram API client for House Model Studio.
//
// Endpoints (base https://api.ideogram.ai, auth header `Api-Key`, all multipart/form-data):
//   generate()        no character refs  -> POST /v2/image/generate/ideogram-4-6
//                                           (exact `size` from aspectRatio, e.g. 2x3 -> 1024x1536;
//                                            no negative_prompt field, so it is appended as "Avoid: ...")
//                     characterReferenceImages -> POST /v2/image/generate/ideogram-3-character
//                                           (ONE character image is used; referenceImages become
//                                            style_reference_images, max 10; aspect_ratio enum like "2x3")
//                     referenceImages only  -> POST /v2/image/generate/ideogram-3 (style_reference_images)
//   preciseEdit()     POST /v2/image/precise-edit/ideogram-4-6
//                     Output is the input image's exact width/height; unchanged pixels copied through.
//                     reference_images: max 4 (max 3 when a mask is sent). Extra refs are dropped.
//                     mask: black = edit, white = keep, same size as image, must contain both
//                     (resized here to the image size if it differs). Max 50MB per file.
//                     Optional `quality` ('very_low'|'low'|'medium'|'high') on generate/preciseEdit
//                     overrides IDEOGRAM_GEN_QUALITY / IDEOGRAM_EDIT_QUALITY (default 'medium'). 'high'
//                     renders several candidates and returns the best: slower, pricier. On the 3.0
//                     endpoints it maps to rendering_speed (high->quality, medium->default, low->turbo).
//   upscale()         POST /v2/image/upscale/auto (upscale_factor x2; prompt is ignored by this endpoint)
//   pollGeneration()  GET  /v2/generations/{generation_id}  (status pending | completed | failed)
//   Video (not wrapped here): POST /v2/video/generate/{model}, e.g. seedance-2-5-image-to-video,
//                     always async -> poll with pollGeneration(); completed data has object_type
//                     'video.generation' (returned as `videos: [{ url }]`).
//
// Limits: result URLs expire (24 h) so everything is downloaded and converted to PNG immediately.
// 422 = prompt failed safety check (not billed); 200 with is_image_safe:false = image withheld.
// 429 = in-flight limit (default 10 images/videos at once across the org). 402 = out of credits.
// Uploaded product photos are auto-rotated (EXIF) and shrunk to <= 2048 px before upload.

import sharp from 'sharp';

const BASE = 'https://api.ideogram.ai';
const TIMEOUT_MS = 90_000;
const MAX_RETRIES = 3;
const MAX_RETRY_AFTER_MS = 30_000;
const QUALITIES = new Set(['very_low', 'low', 'medium', 'high']);
const validQuality = (q) => (QUALITIES.has(q) ? q : null);
// Per-call `quality` wins; else env default; else 'medium'. Invalid values are ignored.
const EDIT_QUALITY = (q) => validQuality(q) || validQuality(process.env.IDEOGRAM_EDIT_QUALITY) || 'medium';
const GEN_QUALITY = (q) => validQuality(q) || validQuality(process.env.IDEOGRAM_GEN_QUALITY) || 'medium';
// Ideogram 3.0 endpoints take rendering_speed instead of quality.
const V3_SPEED = { very_low: 'turbo', low: 'turbo', medium: 'default', high: 'quality' };

export const isMock = process.env.IDEOGRAM_MOCK === '1';
const mockOn = () => process.env.IDEOGRAM_MOCK === '1';

export class IdeogramError extends Error {
  constructor(message, { status = 500, code = 'ideogram_error', retryable = false, userMessage } = {}) {
    super(message);
    this.name = 'IdeogramError';
    this.status = status;
    this.code = code;
    this.retryable = retryable;
    this.userMessage = userMessage || 'Something went wrong talking to Ideogram. Please try again.';
  }
}

// ---------------------------------------------------------------- helpers

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function apiKey() {
  const key = process.env.IDEOGRAM_API_KEY;
  if (!key || !key.trim()) {
    throw new IdeogramError('IDEOGRAM_API_KEY is not set', {
      status: 500,
      code: 'no_api_key',
      userMessage: 'The Ideogram API key is missing. Add IDEOGRAM_API_KEY to .env or run in mock mode.',
    });
  }
  return key.trim();
}

function parseRetryAfter(value) {
  if (!value) return null;
  const secs = Number(value);
  if (Number.isFinite(secs)) return Math.max(0, secs * 1000);
  const date = Date.parse(value);
  if (Number.isFinite(date)) return Math.max(0, date - Date.now());
  return null;
}

function errorFromResponse(status, bodyText) {
  let detail = bodyText || '';
  let rejectReason;
  try {
    const j = JSON.parse(bodyText);
    rejectReason = j.reject_reason;
    detail = j.error || j.message || j.detail || bodyText;
    if (typeof detail !== 'string') detail = JSON.stringify(detail);
  } catch { /* not JSON */ }
  const message = `Ideogram ${status}${rejectReason ? ` (${rejectReason})` : ''}: ${String(detail).slice(0, 500)}`;

  if (status === 401) return new IdeogramError(message, { status, code: 'unauthorized', userMessage: 'The Ideogram API key was rejected.' });
  if (status === 402) return new IdeogramError(message, { status, code: 'payment_required', userMessage: 'The Ideogram account is out of credits or has hit a plan limit.' });
  if (status === 403) return new IdeogramError(message, { status, code: 'forbidden', userMessage: 'This Ideogram key does not have access to that feature.' });
  if (status === 404) return new IdeogramError(message, { status, code: 'not_found', userMessage: 'Ideogram could not find that item.' });
  if (status === 413) return new IdeogramError(message, { status, code: 'too_large', userMessage: 'That image is too large for Ideogram. Try a smaller file.' });
  if (status === 422) return new IdeogramError(message, { status, code: 'safety', userMessage: 'Ideogram declined this image for safety reasons. Try rewording.' });
  if (status === 429) return new IdeogramError(message, { status, code: 'rate_limited', retryable: true, userMessage: 'Ideogram is busy, try again in a moment.' });
  if (status >= 500) return new IdeogramError(message, { status, code: 'upstream_error', retryable: true, userMessage: 'Ideogram is having trouble right now. Please try again.' });
  return new IdeogramError(message, { status, code: 'bad_request', userMessage: 'Ideogram could not process that request. Try a different image or wording.' });
}

// fetch with 90 s timeout + retries on 429/5xx (honouring Retry-After). `makeInit` builds a fresh
// RequestInit for each attempt (multipart bodies are rebuilt so retries are safe).
async function request(url, makeInit, { label = 'request' } = {}) {
  for (let attempt = 0; ; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    let res;
    try {
      res = await fetch(url, { ...makeInit(), signal: controller.signal });
    } catch (err) {
      clearTimeout(timer);
      if (err?.name === 'AbortError') {
        throw new IdeogramError(`Ideogram ${label} timed out after ${TIMEOUT_MS / 1000}s`, {
          status: 504, code: 'timeout', retryable: true,
          userMessage: 'Ideogram took too long to respond. Please try again.',
        });
      }
      throw new IdeogramError(`Network error during Ideogram ${label}: ${err?.message || err}`, {
        status: 502, code: 'network', retryable: true,
        userMessage: 'Could not reach Ideogram. Check the internet connection and try again.',
      });
    }
    if (res.ok) {
      try {
        return { res, buffer: Buffer.from(await res.arrayBuffer()) };
      } catch (err) {
        throw new IdeogramError(`Ideogram ${label} body read failed: ${err?.message || err}`, {
          status: 504, code: 'timeout', retryable: true,
          userMessage: 'Ideogram took too long to respond. Please try again.',
        });
      } finally {
        clearTimeout(timer);
      }
    }
    const text = await res.text().catch(() => '');
    clearTimeout(timer);
    const error = errorFromResponse(res.status, text);
    if (!error.retryable || attempt >= MAX_RETRIES) throw error;
    const wait = Math.min(parseRetryAfter(res.headers.get('retry-after')) ?? 2000 * 2 ** attempt, MAX_RETRY_AFTER_MS);
    console.warn(`[ideogram] ${label} got ${res.status}; retry ${attempt + 1}/${MAX_RETRIES} in ${Math.round(wait)}ms`);
    await sleep(wait);
  }
}

async function callApi(method, path, buildForm, label) {
  const key = apiKey();
  const started = Date.now();
  const { buffer } = await request(
    BASE + path,
    () => ({ method, headers: { 'Api-Key': key, Accept: 'application/json' }, body: buildForm ? buildForm() : undefined }),
    { label },
  );
  let json;
  try {
    json = JSON.parse(buffer.toString('utf8'));
  } catch {
    throw new IdeogramError(`Ideogram ${label} returned non-JSON`, { status: 502, code: 'bad_response' });
  }
  console.log(`[ideogram] ${label} ok in ${Date.now() - started}ms`);
  return json;
}

function sniffMime(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png';
  if (buf[0] === 0xff && buf[1] === 0xd8) return 'image/jpeg';
  if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}

// Input image as-is when it is PNG/JPEG/WEBP; otherwise re-encode to PNG.
async function asUpload(buf) {
  if (!Buffer.isBuffer(buf)) throw new IdeogramError('Image input must be a Buffer', { status: 400, code: 'bad_request', userMessage: 'That image could not be read.' });
  const mime = sniffMime(buf);
  if (mime) return { buf, mime };
  try {
    return { buf: await sharp(buf).png().toBuffer(), mime: 'image/png' };
  } catch (err) {
    throw new IdeogramError(`Unreadable image: ${err.message}`, { status: 400, code: 'bad_request', userMessage: 'That image could not be read. Try a PNG or JPEG.' });
  }
}

// Reference/product photos: honour EXIF rotation, cap at 2048 px, send as JPEG/PNG.
async function asReference(buf) {
  try {
    const img = sharp(buf, { failOn: 'none' }).rotate();
    const meta = await img.metadata();
    const resized = img.resize({ width: 2048, height: 2048, fit: 'inside', withoutEnlargement: true });
    if (meta.hasAlpha) return { buf: await resized.png().toBuffer(), mime: 'image/png' };
    return { buf: await resized.jpeg({ quality: 92 }).toBuffer(), mime: 'image/jpeg' };
  } catch (err) {
    throw new IdeogramError(`Unreadable reference image: ${err.message}`, { status: 400, code: 'bad_request', userMessage: 'One of the product photos could not be read. Try a PNG or JPEG.' });
  }
}

function appendFile(form, field, { buf, mime }, name) {
  const ext = mime === 'image/jpeg' ? 'jpg' : mime === 'image/webp' ? 'webp' : 'png';
  form.append(field, new Blob([buf], { type: mime }), `${name}.${ext}`);
}

// 2x3 -> 1024x1536 etc. Sides multiples of 32, ~1.5 MP (2K price tier, fast).
function sizeFor(aspectRatio) {
  const m = /^(\d+)\s*[x:]\s*(\d+)$/i.exec(String(aspectRatio || '').trim());
  if (!m) return '1024x1536';
  const a = Number(m[1]), b = Number(m[2]);
  if (!a || !b || a / b > 6 || b / a > 6) return '1024x1536';
  const target = 1024 * 1536;
  const r32 = (v) => Math.max(256, Math.round(v / 32) * 32);
  return `${r32(Math.sqrt(target * a / b))}x${r32(Math.sqrt(target * b / a))}`;
}

const V3_ASPECTS = new Set(['1x3', '3x1', '1x2', '2x1', '9x16', '16x9', '10x16', '16x10', '2x3', '3x2', '3x4', '4x3', '4x5', '5x4', '1x1']);
const v3Aspect = (ar) => {
  const v = String(ar || '').replace(':', 'x');
  return V3_ASPECTS.has(v) ? v : '2x3';
};

async function toPng(buf) {
  return sharp(buf, { failOn: 'none' }).png().toBuffer();
}

async function downloadImage(url) {
  const { buffer } = await request(url, () => ({ method: 'GET' }), { label: 'download' });
  try {
    return { buffer: await toPng(buffer), mimeType: 'image/png' };
  } catch (err) {
    throw new IdeogramError(`Downloaded result was not an image: ${err.message}`, { status: 502, code: 'bad_response' });
  }
}

// Turn an Ideogram `data` array into { images } (downloading + converting each one).
async function collectImages(data, label) {
  const items = Array.isArray(data) ? data : [];
  const safe = items.filter((d) => d && d.url && d.is_image_safe !== false);
  if (!safe.length) {
    if (items.length) {
      throw new IdeogramError(`Ideogram ${label}: all ${items.length} result(s) withheld by safety check`, {
        status: 422, code: 'safety', userMessage: 'Ideogram declined this image for safety reasons. Try rewording.',
      });
    }
    throw new IdeogramError(`Ideogram ${label}: response contained no images`, {
      status: 502, code: 'bad_response', retryable: true, userMessage: 'Ideogram returned no image. Please try again.',
    });
  }
  const images = await Promise.all(safe.map((d) => downloadImage(d.url)));
  return { images };
}

function requirePrompt(prompt) {
  if (!prompt || !String(prompt).trim()) {
    throw new IdeogramError('Prompt is required', { status: 400, code: 'bad_request', userMessage: 'Please describe the change you want.' });
  }
  return String(prompt).trim();
}

// ---------------------------------------------------------------- mock mode

const xmlEscape = (s) => String(s).replace(/[<>&'"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[c]));

function hashHue(s) {
  let h = 0;
  for (const ch of String(s)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return h % 360;
}

function wrap(text, width, maxLines) {
  const words = String(text).split(/\s+/).filter(Boolean);
  const lines = [];
  let line = '';
  for (const w of words) {
    if ((line + ' ' + w).trim().length > width) {
      if (line) lines.push(line);
      line = w.slice(0, width);
      if (lines.length >= maxLines) break;
    } else {
      line = (line + ' ' + w).trim();
    }
  }
  if (line && lines.length < maxLines) lines.push(line);
  if (words.join(' ').length > lines.join(' ').length && lines.length) lines[lines.length - 1] = lines[lines.length - 1].replace(/.{0,3}$/, '...');
  return lines;
}

async function mockImage(op, prompt = '', variant = 0, total = 1) {
  const W = 832, H = 1248;
  const hex = /#([0-9a-fA-F]{6})\b/.exec(prompt || '');
  const hue = (hashHue(op + prompt) + variant * 137) % 360;
  const top = hex ? `#${hex[1]}` : `hsl(${hue}, 45%, 82%)`;
  const bottom = hex ? `#${hex[1]}` : `hsl(${(hue + 40) % 360}, 40%, 62%)`;
  const topOpacity = hex ? 0.35 : 1;
  const lines = wrap(prompt || '(no prompt)', 34, 6);
  const stamp = new Date().toLocaleString('en-GB', { hour12: false });
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <defs>
    <linearGradient id="g" x1="0" y1="0" x2="0.4" y2="1">
      <stop offset="0" stop-color="${top}" stop-opacity="${topOpacity}"/>
      <stop offset="1" stop-color="${bottom}" stop-opacity="1"/>
    </linearGradient>
  </defs>
  <rect width="${W}" height="${H}" fill="#f4f1ec"/>
  <rect width="${W}" height="${H}" fill="url(#g)"/>
  <ellipse cx="${W / 2}" cy="${H * 0.36}" rx="120" ry="150" fill="#ffffff" fill-opacity="0.35"/>
  <rect x="${W / 2 - 190}" y="${H * 0.5}" width="380" height="${H * 0.42}" rx="140" fill="#ffffff" fill-opacity="0.28"/>
  <text x="${W / 2}" y="210" text-anchor="middle" font-family="Helvetica, Arial, sans-serif" font-size="170" font-weight="700" fill="#1b1b1b" fill-opacity="0.82" letter-spacing="12">MOCK</text>
  <text x="${W / 2}" y="290" text-anchor="middle" font-family="Helvetica, Arial, sans-serif" font-size="44" font-weight="600" fill="#1b1b1b">${xmlEscape(op)}${total > 1 ? ` · ${variant + 1}/${total}` : ''}</text>
  ${lines.map((l, i) => `<text x="${W / 2}" y="${H * 0.62 + i * 40}" text-anchor="middle" font-family="Helvetica, Arial, sans-serif" font-size="30" fill="#1b1b1b">${xmlEscape(l)}</text>`).join('\n  ')}
  ${hex ? `<rect x="${W / 2 - 110}" y="${H - 190}" width="220" height="56" rx="28" fill="#${hex[1]}" stroke="#ffffff" stroke-width="3"/><text x="${W / 2}" y="${H - 152}" text-anchor="middle" font-family="Helvetica, Arial, sans-serif" font-size="26" font-weight="600" fill="#ffffff">#${xmlEscape(hex[1].toUpperCase())}</text>` : ''}
  <text x="${W / 2}" y="${H - 60}" text-anchor="middle" font-family="Menlo, monospace" font-size="24" fill="#1b1b1b" fill-opacity="0.7">${xmlEscape(stamp)}</text>
</svg>`;
  const buffer = await sharp(Buffer.from(svg)).png().toBuffer();
  return { buffer, mimeType: 'image/png' };
}

async function mockResult(op, prompt, count = 1) {
  await sleep(700);
  const n = Math.max(1, Math.min(4, Number(count) || 1));
  const images = [];
  for (let i = 0; i < n; i++) images.push(await mockImage(op, prompt, i, n));
  return { images };
}

// ---------------------------------------------------------------- public API

export async function generate({ prompt, aspectRatio = '2x3', numImages = 1, referenceImages = [], characterReferenceImages = [], negativePrompt, quality } = {}) {
  const text = requirePrompt(prompt);
  const n = Math.max(1, Math.min(4, Number(numImages) || 1));
  if (mockOn()) return mockResult('generate', text, n);

  const charRefs = (characterReferenceImages || []).filter(Boolean);
  const styleRefs = (referenceImages || []).filter(Boolean).slice(0, 10);

  if (charRefs.length || styleRefs.length) {
    const character = charRefs.length ? await asReference(charRefs[0]) : null;
    const styles = await Promise.all(styleRefs.map(asReference));
    const path = character ? '/v2/image/generate/ideogram-3-character' : '/v2/image/generate/ideogram-3';
    const json = await callApi('POST', path, () => {
      const form = new FormData();
      form.append('prompt', text);
      if (negativePrompt) form.append('negative_prompt', String(negativePrompt));
      form.append('aspect_ratio', v3Aspect(aspectRatio));
      form.append('num_images', String(n));
      form.append('rendering_speed', V3_SPEED[validQuality(quality)] || 'default');
      if (character) appendFile(form, 'character_reference_images', character, 'character');
      styles.forEach((s, i) => appendFile(form, 'style_reference_images', s, `style${i}`));
      return form;
    }, character ? 'generate (3.0 character)' : 'generate (3.0 style refs)');
    return collectImages(json.data, 'generate');
  }

  const fullPrompt = negativePrompt ? `${text}\n\nAvoid: ${negativePrompt}` : text;
  const json = await callApi('POST', '/v2/image/generate/ideogram-4-6', () => {
    const form = new FormData();
    form.append('prompt', fullPrompt);
    form.append('size', sizeFor(aspectRatio));
    form.append('num_images', String(n));
    form.append('quality', GEN_QUALITY(quality));
    return form;
  }, 'generate (4.6)');
  return collectImages(json.data, 'generate');
}

export async function preciseEdit({ image, prompt, referenceImages = [], mask, quality } = {}) {
  const text = requirePrompt(prompt);
  if (mockOn()) return mockResult('preciseEdit', text, 1);
  if (!image) throw new IdeogramError('preciseEdit requires an image', { status: 400, code: 'bad_request', userMessage: 'There is no image to edit yet.' });

  const main = await asUpload(image);
  let maskUp = null;
  if (mask) {
    const meta = await sharp(main.buf).metadata();
    const mbuf = await sharp(mask, { failOn: 'none' })
      .resize(meta.width, meta.height, { fit: 'fill' })
      .flatten({ background: '#ffffff' })
      .greyscale()
      .png()
      .toBuffer();
    maskUp = { buf: mbuf, mime: 'image/png' };
  }
  const maxRefs = maskUp ? 3 : 4;
  const refsIn = (referenceImages || []).filter(Boolean);
  if (refsIn.length > maxRefs) console.warn(`[ideogram] preciseEdit: ${refsIn.length} reference images given, using first ${maxRefs}`);
  const refs = await Promise.all(refsIn.slice(0, maxRefs).map(asReference));

  const send = (mainUp, refUps) =>
    callApi('POST', '/v2/image/precise-edit/ideogram-4-6', () => {
      const form = new FormData();
      form.append('prompt', text);
      appendFile(form, 'image', mainUp, 'image');
      refUps.forEach((r, i) => appendFile(form, 'reference_images', r, `reference${i}`));
      if (maskUp) appendFile(form, 'mask', maskUp, 'mask');
      form.append('quality', EDIT_QUALITY(quality));
      form.append('num_images', '1');
      return form;
    }, `preciseEdit (${EDIT_QUALITY(quality)}, ${refs.length} ref${refs.length === 1 ? '' : 's'}${maskUp ? ', mask' : ''})`);

  let json;
  try {
    json = await send(main, refs);
  } catch (err) {
    // Ideogram occasionally rejects a valid image ("Could not read a source image"); re-encoding
    // every input once as a fresh baseline JPEG fixes it, so retry a single time.
    if (!(err instanceof IdeogramError && err.status === 400 && /could not read a source image/i.test(err.message))) throw err;
    console.warn('[ideogram] preciseEdit: source image unreadable, retrying with re-encoded inputs');
    const reencode = async (u) => ({ buf: await sharp(u.buf, { failOn: 'none' }).flatten({ background: '#ffffff' }).jpeg({ quality: 90, mozjpeg: false }).toBuffer(), mime: 'image/jpeg' });
    json = await send(await reencode(main), await Promise.all(refs.map(reencode)));
  }
  return collectImages(json.data, 'preciseEdit');
}

export async function upscale({ image, prompt } = {}) {
  if (mockOn()) return mockResult('upscale', prompt || 'upscale x2', 1);
  if (!image) throw new IdeogramError('upscale requires an image', { status: 400, code: 'bad_request', userMessage: 'There is no image to upscale yet.' });
  const main = await asUpload(image);
  const json = await callApi('POST', '/v2/image/upscale/auto', () => {
    const form = new FormData();
    appendFile(form, 'image', main, 'image');
    form.append('upscale_factor', 'x2');
    return form;
  }, 'upscale');
  return collectImages(json.data, 'upscale');
}

// Returns { status: 'pending'|'completed'|'failed', images: [...], videos: [{ url, buffer? }], failureReason? }.
export async function pollGeneration(id) {
  if (!id) throw new IdeogramError('pollGeneration requires an id', { status: 400, code: 'bad_request', userMessage: 'Missing job id.' });
  if (mockOn()) {
    const r = await mockResult('pollGeneration', String(id), 1);
    return { status: 'completed', ...r, videos: [] };
  }
  const json = await callApi('GET', `/v2/generations/${encodeURIComponent(id)}`, null, 'pollGeneration');
  const status = json.status || 'pending';
  if (status === 'failed') {
    return { status, images: [], videos: [], failureReason: json.failure_reason || 'failed' };
  }
  if (status !== 'completed') return { status, images: [], videos: [] };
  const data = Array.isArray(json.data) ? json.data : [];
  const videoItems = data.filter((d) => d && (d.object_type === 'video.generation' || /\.(mp4|webm|mov)(\?|$)/i.test(d.url || '')));
  const imageItems = data.filter((d) => !videoItems.includes(d));
  const images = imageItems.length ? (await collectImages(imageItems, 'pollGeneration')).images : [];
  const videos = await Promise.all(videoItems.map(async (v) => {
    const url = v.url || v.video_url;
    if (!url) return { url: null };
    const { buffer } = await request(url, () => ({ method: 'GET' }), { label: 'video download' });
    return { url, buffer, mimeType: 'video/mp4' };
  }));
  return { status, images, videos };
}
