// Product page import: find product photos on a pasted page URL (or a direct image URL).
// No Ideogram calls. Guards against SSRF (private/loopback/link-local hosts) on every redirect hop.
import dns from 'node:dns/promises';
import net from 'node:net';

const TIMEOUT_MS = 12_000;
const MAX_PAGE_BYTES = 6 * 1024 * 1024;
const MAX_IMAGE_BYTES = 15 * 1024 * 1024;
const MAX_REDIRECTS = 5;

const BROWSER_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  'Accept-Language': 'en-US,en;q=0.9',
};
const PAGE_ACCEPT = 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8';
const IMAGE_ACCEPT = 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8';

export class ImportError extends Error {
  constructor(kind, message) {
    super(message);
    this.kind = kind; // 'bad_url' | 'blocked' | 'no_images'
  }
}

function isPrivateIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return (
      a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19))
    );
  }
  const v6 = ip.toLowerCase();
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(v6);
  if (mapped) return isPrivateIp(mapped[1]);
  return (
    v6 === '::' || v6 === '::1' ||
    v6.startsWith('fc') || v6.startsWith('fd') ||
    /^fe[89ab]/.test(v6) || v6.startsWith('ff')
  );
}

async function assertPublicUrl(raw) {
  let u;
  try {
    u = new URL(raw);
  } catch {
    throw new ImportError('bad_url', 'Paste a full product link starting with http:// or https://.');
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    throw new ImportError('bad_url', 'Paste a full product link starting with http:// or https://.');
  }
  if (u.username || u.password) throw new ImportError('bad_url', 'That link isn’t supported. Paste a normal product page link.');
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
    throw new ImportError('bad_url', 'That link points to a private address. Paste a public product page link.');
  }
  let addrs;
  try {
    addrs = net.isIP(host) ? [{ address: host }] : await dns.lookup(host, { all: true, verbatim: true });
  } catch {
    throw new ImportError('blocked', 'host lookup failed');
  }
  if (!addrs.length || addrs.some((a) => isPrivateIp(a.address))) {
    throw new ImportError('bad_url', 'That link points to a private address. Paste a public product page link.');
  }
  return u;
}

// fetch with manual redirects (each hop re-validated), a timeout and a body size cap.
async function safeFetch(rawUrl, accept, maxBytes) {
  let url = rawUrl;
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const u = await assertPublicUrl(url);
    let res;
    try {
      res = await fetch(u, { headers: { ...BROWSER_HEADERS, Accept: accept }, redirect: 'manual', signal });
    } catch (err) {
      throw new ImportError('blocked', `fetch failed: ${err.name === 'TimeoutError' ? 'timeout' : err.message}`);
    }
    if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
      url = new URL(res.headers.get('location'), u).href;
      continue;
    }
    if (!res.ok) throw new ImportError('blocked', `HTTP ${res.status} from ${u.host}`);
    const len = Number(res.headers.get('content-length') || 0);
    if (len && len > maxBytes) throw new ImportError('blocked', `too large (${len} bytes)`);
    let buf;
    try {
      buf = Buffer.from(await res.arrayBuffer());
    } catch (err) {
      throw new ImportError('blocked', `read failed: ${err.name === 'TimeoutError' ? 'timeout' : err.message}`);
    }
    if (buf.length > maxBytes) throw new ImportError('blocked', `too large (${buf.length} bytes)`);
    return { url: u.href, contentType: (res.headers.get('content-type') || '').toLowerCase(), buffer: buf };
  }
  throw new ImportError('blocked', 'too many redirects');
}

export function decodeEntities(s) {
  return String(s || '')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#0*39;|&apos;|&#x0*27;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)));
}

function attrs(tag) {
  const out = {};
  const re = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*("([^"]*)"|'([^']*)'|([^\s"'>]+))/g;
  let m;
  while ((m = re.exec(tag))) out[m[1].toLowerCase()] = m[3] ?? m[4] ?? m[5] ?? '';
  return out;
}

function jsonLdImages(html) {
  const found = [];
  const re = /<script\b[^>]*type\s*=\s*["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  const isProduct = (t) => (Array.isArray(t) ? t : [t]).some((x) => typeof x === 'string' && /product/i.test(x));
  const pushImage = (img) => {
    if (!img) return;
    if (typeof img === 'string') found.push(img);
    else if (Array.isArray(img)) img.forEach(pushImage);
    else if (typeof img === 'object') pushImage(img.url || img.contentUrl || img['@id']);
  };
  const walk = (node, depth = 0) => {
    if (!node || typeof node !== 'object' || depth > 8) return;
    if (Array.isArray(node)) return node.forEach((n) => walk(n, depth + 1));
    if (isProduct(node['@type'])) pushImage(node.image);
    for (const v of Object.values(node)) if (v && typeof v === 'object') walk(v, depth + 1);
  };
  while ((m = re.exec(html))) {
    try {
      walk(JSON.parse(m[1].trim()));
    } catch {
      /* ignore malformed JSON-LD */
    }
  }
  return found;
}

function parsePage(html, pageUrl) {
  const metas = (html.match(/<meta\b[^>]*>/gi) || []).map(attrs);
  const metaVals = (names) =>
    metas.filter((a) => names.includes((a.property || a.name || '').toLowerCase()) && a.content).map((a) => a.content);
  const og = metaVals(['og:image', 'og:image:secure_url', 'og:image:url']);
  const ld = jsonLdImages(html);
  const tw = metaVals(['twitter:image', 'twitter:image:src']);
  const links = (html.match(/<link\b[^>]*>/gi) || [])
    .map(attrs)
    .filter((a) => (a.rel || '').toLowerCase().split(/\s+/).includes('image_src') && a.href)
    .map((a) => a.href);

  const seen = new Set();
  const candidates = [];
  for (const raw of [...og, ...ld, ...tw, ...links]) {
    let abs;
    try {
      abs = new URL(decodeEntities(raw).trim(), pageUrl);
    } catch {
      continue;
    }
    if (abs.protocol !== 'http:' && abs.protocol !== 'https:') continue;
    const p = abs.pathname.toLowerCase();
    if (/\.svg($|\?)/.test(p) || /favicon|logo|sprite|icon/.test(p)) continue;
    if (seen.has(abs.href)) continue;
    seen.add(abs.href);
    candidates.push(abs.href);
  }

  const ogTitle = metaVals(['og:title'])[0];
  const tMatch = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  const title = decodeEntities(ogTitle || (tMatch && tMatch[1]) || '').replace(/\s+/g, ' ').trim().slice(0, 200);
  return { title, candidates };
}

/**
 * Resolve a pasted URL to candidate product image buffers.
 * Returns { title, images: [Buffer] } — raw image bytes (caller normalises/size-checks).
 * `accept(buffer)` is an async predicate (size check); collection stops at `max` accepted images.
 */
export async function importProduct(rawUrl, { max = 4, accept = async () => true, log = () => {} } = {}) {
  const page = await safeFetch(String(rawUrl || '').trim(), PAGE_ACCEPT, MAX_PAGE_BYTES);
  if (page.contentType.startsWith('image/')) {
    if (await accept(page.buffer)) return { title: '', images: [page.buffer], finalUrl: page.url };
    throw new ImportError('no_images', 'direct image rejected');
  }
  const html = page.buffer.toString('utf8');
  const { title, candidates } = parsePage(html, page.url);
  log(`[import] ${page.url} title="${title}" candidates=${candidates.length}`);
  const images = [];
  for (const c of candidates.slice(0, 10)) {
    if (images.length >= max) break;
    try {
      const img = await safeFetch(c, IMAGE_ACCEPT, MAX_IMAGE_BYTES);
      if (img.contentType && !img.contentType.startsWith('image/') && !img.contentType.includes('octet-stream')) {
        log(`[import] skip ${c}: ${img.contentType}`);
        continue;
      }
      if (await accept(img.buffer)) images.push(img.buffer);
      else log(`[import] skip ${c}: too small or unreadable`);
    } catch (err) {
      log(`[import] skip ${c}: ${err.message}`);
    }
  }
  if (!images.length) throw new ImportError('no_images', `no usable images among ${candidates.length} candidates`);
  return { title, images, finalUrl: page.url };
}
