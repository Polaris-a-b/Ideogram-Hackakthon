// server/detail.js — "Fix details": clean up one small area (a logo, a necklace) at higher resolution.
//
// Small details garble because they cover only a few pixels of an 832x1248 image. Here we:
//   1. crop a padded box around the area,
//   2. upscale the crop so the detail fills the frame,
//   3. run ideogram.preciseEdit on the crop with a mask (box = edit, padding = keep) and the product photo as reference,
//   4. scale the result back and paste it into the full image through a feathered mask,
// so nothing outside the box can change.

import sharp from 'sharp';
import * as ideogram from './ideogram.js';

const PAD = 0.6;          // padding around the box, as a fraction of the box size (context for the model)
const MIN_PAD_PX = 32;
const TARGET_LONG = 1024; // upscale the crop to about this long side
const MAX_SCALE = 4;
const FEATHER_PX = 6;     // soft edge when pasting back

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

// box: { x, y, w, h } as fractions (0–1) of the image. Returns pixel rects for the box and the padded crop.
export function regionFor(box, width, height) {
  const n = (v) => (Number.isFinite(+v) ? clamp(+v, 0, 1) : NaN);
  const bx = n(box?.x), by = n(box?.y), bw = n(box?.w), bh = n(box?.h);
  if ([bx, by, bw, bh].some(Number.isNaN) || bw <= 0 || bh <= 0) return null;

  const left = Math.round(bx * width);
  const top = Math.round(by * height);
  const w = Math.max(8, Math.min(width - left, Math.round(bw * width)));
  const h = Math.max(8, Math.min(height - top, Math.round(bh * height)));

  const padX = Math.max(MIN_PAD_PX, Math.round(w * PAD));
  const padY = Math.max(MIN_PAD_PX, Math.round(h * PAD));
  const cl = clamp(left - padX, 0, width - 1);
  const ct = clamp(top - padY, 0, height - 1);
  const cr = clamp(left + w + padX, cl + 1, width);
  const cb = clamp(top + h + padY, ct + 1, height);

  return {
    box: { left, top, width: w, height: h },
    crop: { left: cl, top: ct, width: cr - cl, height: cb - ct },
  };
}

export function detailPrompt(text) {
  const what = String(text || '').trim().replace(/\s+/g, ' ').replace(/[.\s]+$/, '');
  return (
    `This is a close-up crop of a fashion product photo. Clean up and sharpen ${what ? `the ${what}` : 'the logo or detail'} in the marked area. ` +
    'Match the reference image exactly: the same logo or detail shape, proportions, spacing, colours and finish ' +
    '(any lettering or wordmark spelled letter for letter exactly as in the reference), ' +
    'in the same material (embroidered, printed, metal or stone), with crisp clean edges. ' +
    'Keep the fabric texture, folds, lighting, shading and grain of the surrounding photo, so the area blends in seamlessly. ' +
    'Do not move, resize or restyle it, and do not add any new text, logos or watermarks.'
  );
}

// image: Buffer (PNG/JPEG). Resolves to a PNG Buffer the same size as `image`.
export async function fixRegion({ image, box, prompt, referenceImages = [], quality }) {
  const base = sharp(image, { failOn: 'none' });
  const { width, height } = await base.metadata();
  const r = regionFor(box, width, height);
  if (!r) {
    throw new ideogram.IdeogramError('bad detail box', {
      status: 400, code: 'bad_request', userMessage: 'Drag a box over the detail you want to fix.',
    });
  }
  const { crop } = r;
  // Box position inside the crop.
  const bx = r.box.left - crop.left, by = r.box.top - crop.top, bw = r.box.width, bh = r.box.height;

  // 1–2. Crop and upscale.
  const scale = clamp(TARGET_LONG / Math.max(crop.width, crop.height), 1, MAX_SCALE);
  const upW = Math.round(crop.width * scale), upH = Math.round(crop.height * scale);
  const cropUp = await sharp(image, { failOn: 'none' })
    .extract(crop)
    .resize(upW, upH, { kernel: 'lanczos3' })
    .png()
    .toBuffer();

  // Edit mask for Ideogram at the upscaled size: black = edit (the box, grown a little), white = keep.
  const grow = Math.round(4 * scale);
  const mx = Math.max(0, Math.round(bx * scale) - grow), my = Math.max(0, Math.round(by * scale) - grow);
  const mw = Math.min(upW - mx, Math.round(bw * scale) + 2 * grow), mh = Math.min(upH - my, Math.round(bh * scale) + 2 * grow);
  const editMask = await sharp(Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${upW}" height="${upH}">` +
    `<rect width="100%" height="100%" fill="#fff"/><rect x="${mx}" y="${my}" width="${mw}" height="${mh}" fill="#000"/></svg>`,
  )).png().toBuffer();

  // 3. Clean up the crop.
  const result = await ideogram.preciseEdit({
    image: cropUp,
    prompt: prompt || detailPrompt(),
    referenceImages,
    mask: editMask,
    ...(quality ? { quality } : {}),
  });
  const edited = result?.images?.[0]?.buffer;
  if (!edited) {
    throw new ideogram.IdeogramError('no image from detail edit', {
      status: 502, code: 'ideogram_error', retryable: true, userMessage: 'Ideogram didn’t return an image. Try again.',
    });
  }

  // 4. Scale back down and paste through a feathered mask (opaque in the box, fading out over FEATHER_PX).
  const patchRgb = await sharp(edited, { failOn: 'none' })
    .resize(crop.width, crop.height, { fit: 'fill', kernel: 'lanczos3' })
    .removeAlpha()
    .toBuffer();
  const f = FEATHER_PX;
  const alpha = await sharp(Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${crop.width}" height="${crop.height}">` +
    `<rect width="100%" height="100%" fill="#000"/>` +
    `<rect x="${Math.max(0, bx - f)}" y="${Math.max(0, by - f)}" width="${bw + 2 * f}" height="${bh + 2 * f}" fill="#fff"/></svg>`,
  ))
    .blur(Math.max(0.3, f / 2))
    .greyscale()
    .toColourspace('b-w')
    .raw()
    .toBuffer();
  const patch = await sharp(patchRgb)
    .joinChannel(alpha, { raw: { width: crop.width, height: crop.height, channels: 1 } })
    .png()
    .toBuffer();

  return sharp(image, { failOn: 'none' })
    .composite([{ input: patch, left: crop.left, top: crop.top }])
    .png()
    .toBuffer();
}

// ---------------------------------------------------------------- route
// POST /api/edit/detail  JSON { box: { x, y, w, h } (fractions 0–1 of the current image), text?: string }
// -> the normal image response. Mounted from server/index.js with its helpers, so this file owns no session state:
//   mountDetail(app, { exclusive, requireSession, readCurrentImage, saveOutput, pushStep, loadProductRefs, bad });
// Must be mounted before the /api 404 handler.
export function mountDetail(app, deps) {
  const { exclusive, requireSession, readCurrentImage, saveOutput, pushStep, loadProductRefs, bad } = deps;
  app.post('/api/edit/detail', (req, res, next) => {
    (async () => {
      requireSession();
      const body = req.body || {};
      const text = typeof body.text === 'string' ? body.text.trim().slice(0, 300) : '';
      const result = await exclusive(async () => {
        requireSession();
        const image = await readCurrentImage();
        const { width, height } = await sharp(image, { failOn: 'none' }).metadata();
        if (!regionFor(body.box, width, height)) throw bad('Drag a box over the detail you want to fix.');
        const referenceImages = await loadProductRefs(3); // max 3 refs when a mask is sent
        console.log(`[detail] box=${JSON.stringify(body.box)} refs=${referenceImages.length} text="${text}"`);
        const t0 = Date.now();
        const out = await fixRegion({
          image,
          box: body.box,
          prompt: detailPrompt(text),
          referenceImages,
          quality: 'high',
        });
        const saved = await saveOutput(out, 'detail');
        console.log(`[detail] done in ${Date.now() - t0} ms -> ${saved.imageUrl}`);
        return pushStep({ ...saved, label: 'Fix details' });
      });
      res.json(result);
    })().catch(next);
  });
}
