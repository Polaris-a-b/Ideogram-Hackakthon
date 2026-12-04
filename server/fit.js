// Fit adjustments: alter one part of one garment (e.g. "jacket sleeves, a little shorter") with a precise edit.
// Self-contained: index.js calls registerFitRoute(app, deps) once.
//
// POST /api/edit/fit  { garment, part, change, amount }  -> standard image response (pushes a history step)
//   part:   overall | sleeves | length | shoulders | waist | legs
//   change: smaller | larger | shorter | longer | slimmer | looser   (must suit the part, see PARTS)
//   amount: slight | moderate | large
//   optional multipart file `mask` (PNG, painted area black, rest white): only that area may change.

import multer from 'multer';
import sharp from 'sharp';

// Mirrors KEEP in prompts.js (not exported there).
const KEEP =
  'Keep the same person with the identical face, facial features, skin tone, body shape and proportions, ' +
  'in the same pose and expression, with the same camera angle, framing and crop, the same background and the same lighting.';

const clean = (s) => String(s || '').trim().replace(/\s+/g, ' ').replace(/[.\s]+$/, '');

export const PARTS = {
  overall: { name: 'overall size', changes: ['smaller', 'larger'] },
  sleeves: { name: 'sleeves', changes: ['shorter', 'longer', 'slimmer', 'looser'] },
  length: { name: 'length', changes: ['shorter', 'longer'] },
  shoulders: { name: 'shoulders', changes: ['slimmer', 'looser'] },
  waist: { name: 'waist', changes: ['slimmer', 'looser'] },
  legs: { name: 'legs', changes: ['shorter', 'longer', 'slimmer', 'looser'] },
};

const AMOUNTS = {
  slight: { word: 'very slightly', cm: 2, sizes: 'half a size', scale: 'This is a very small, subtle alteration: only about 2 cm, the width of a finger. ' },
  moderate: { word: 'a little', cm: 4, sizes: 'one size', scale: 'This is a modest alteration of about 4 cm, the width of two fingers, not a restyle. ' },
  large: { word: 'clearly', cm: 8, sizes: 'two sizes', scale: 'This is a clear alteration of about 8 cm. ' },
};
const AMOUNT_LABEL = { slight: 'a little', moderate: 'noticeably', large: 'a lot' };

// Length changes are anchored to body landmarks (models ignore centimetres and jump to a new style otherwise).
const ENDS = {
  sleeves: {
    shorter: {
      slight: 'so the cuffs end exactly at the wrist bone instead of over it; the sleeves are still full length',
      moderate: 'so the cuffs end just above the wrist, showing the wrist bone; the sleeves still cover almost the whole forearm and are still long sleeves',
      large: 'to a three-quarter length, so the cuffs end at mid-forearm',
    },
    longer: {
      slight: 'so the cuffs just touch the base of the thumb',
      moderate: 'so the cuffs cover the wrist and the top of the hand',
      large: 'so the cuffs fall over half of the hand, like deliberately oversized sleeves',
    },
  },
  legs: {
    shorter: {
      slight: 'so the hems end exactly at the ankle bone; the trousers are still full length',
      moderate: 'so the hems end just above the ankle, showing the ankle, as a slightly cropped length',
      large: 'to a cropped length, so the hems end at mid-calf',
    },
    longer: {
      slight: 'so the hems just touch the top of the shoes',
      moderate: 'so the hems rest on the shoes with a slight break',
      large: 'so the hems pool over the shoes with a full break',
    },
  },
  length: {
    shorter: {
      slight: 'so the hem sits about two finger-widths higher than now',
      moderate: 'so the hem sits about a hand-width higher than now',
      large: 'to a cropped length, so the hem ends at the natural waist',
    },
    longer: {
      slight: 'so the hem sits about two finger-widths lower than now',
      moderate: 'so the hem sits about a hand-width lower than now',
      large: 'so the hem falls to the upper thigh',
    },
  },
};

// What the change means for each part, phrased as a tailoring instruction.
function describe(g, part, change, a, amount) {
  const end = ENDS[part]?.[change]?.[amount];
  switch (part) {
    case 'overall':
      return change === 'smaller'
        ? `Make the ${g} fit ${a.sizes} smaller overall: ${a.word} closer to the body through the chest, waist, shoulders and sleeves, with less excess fabric, proportionally shorter where needed`
        : `Make the ${g} fit ${a.sizes} larger overall: ${a.word} roomier through the chest, waist, shoulders and sleeves, with more ease and natural folds, proportionally longer where needed`;
    case 'sleeves':
      if (change === 'shorter') return `Shorten the sleeves of the ${g} ${end}`;
      if (change === 'longer') return `Lengthen the sleeves of the ${g} ${end}`;
      if (change === 'slimmer') return `Make the sleeves of the ${g} ${a.word} slimmer and more fitted around the arm, with less loose fabric`;
      return `Make the sleeves of the ${g} ${a.word} looser and roomier around the arm, with more ease and soft folds`;
    case 'length':
      return change === 'shorter'
        ? `Shorten the ${g} ${end}`
        : `Lengthen the ${g} ${end}`;
    case 'shoulders':
      return change === 'slimmer'
        ? `Make the shoulders of the ${g} ${a.word} narrower and more fitted, with the shoulder seams sitting closer to the natural shoulder`
        : `Make the shoulders of the ${g} ${a.word} broader and more relaxed, with a slightly dropped shoulder seam`;
    case 'waist':
      return change === 'slimmer'
        ? `Take in the waist of the ${g} ${a.word}, so it is more fitted and shaped at the waist`
        : `Let out the waist of the ${g} ${a.word}, so it is straighter and roomier at the waist`;
    case 'legs':
      if (change === 'shorter') return `Shorten the legs of the ${g} ${end}`;
      if (change === 'longer') return `Lengthen the legs of the ${g} ${end}`;
      if (change === 'slimmer') return `Make the legs of the ${g} ${a.word} slimmer and more tapered, with less loose fabric`;
      return `Make the legs of the ${g} ${a.word} wider and roomier, with a more relaxed straight cut`;
    default:
      return '';
  }
}

// With a painted mask the area itself sets the amount, so the wording describes the result at the area's edge.
function describeMasked(g, part, change) {
  const what = part === 'overall' ? `the ${g}` : `the ${PARTS[part].name} of the ${g}`;
  if (change === 'shorter') {
    return `Shorten ${what} so the fabric ends at the edge of the area being edited, with the same neat finished cuff or hem moved up to the new edge; ` +
      'where fabric is removed, show what was underneath (skin, other clothing or background) naturally';
  }
  if (change === 'longer') {
    return `Lengthen ${what} so the fabric extends to fill the area being edited, ending with the same finished cuff or hem detail`;
  }
  return `${describe(g, part, change, AMOUNTS.moderate, 'moderate')}, within the area being edited`;
}

export function fitPrompt({ garment, part, change, amount, productCount = 0, masked = false }, brand) {
  const g = clean(garment) || 'jacket';
  const a = AMOUNTS[amount] || AMOUNTS.moderate;
  const end = ENDS[part]?.[change];
  const scope = part === 'overall' ? `the ${g}` : `the ${PARTS[part].name} of the ${g}`;
  return (
    `Tailoring alteration. ${masked ? describeMasked(g, part, change) : describe(g, part, change, a, amount)}. ` +
    (masked || end ? '' : a.scale) +
    (masked || amount !== 'slight'
      ? ''
      : `The ${g} must still read as the same style of garment: long sleeves stay long sleeves, full-length trousers stay full-length, and the overall look is unchanged at a glance. `) +
    `Change only ${scope}. ` +
    (part === 'overall'
      ? ''
      : `Keep every other part of the ${g} exactly as it is, with the same cut and proportions elsewhere. `) +
    `Keep the ${g}'s colour, fabric, texture, seams, zips, pockets, cuffs, trims and hardware, ` +
    'and any logo, label or branding in the same position, shape and size, moving details with the new edge rather than removing them. ' +
    (part === 'overall'
      ? ''
      : `Do not touch any area outside the ${PARTS[part].name}: logos, embroidery, pockets and details elsewhere on the ${g} stay exactly as they are, pixel for pixel. `) +
    (productCount
      ? `The reference image${productCount === 1 ? ' shows the exact product' : 's show the exact products'} being worn: ` +
        'keep every logo, wordmark, label, embroidery, colour and detail identical to the reference, ' +
        `in the same position, size and shape. Only the fit of the ${scope.replace(/^the /, '')} differs from the reference. `
      : '') +
    'The fabric drapes and folds naturally for the new fit, and any newly visible skin or clothing looks natural and consistent. ' +
    KEEP +
    ' Keep the hair, makeup and all other clothing unchanged.' +
    (brand && brand.promptSuffix ? ' ' + brand.promptSuffix.trim() : '')
  );
}

export function fitLabel({ garment, part, change, amount, masked = false }) {
  const g = clean(garment) || 'jacket';
  const what = part === 'overall' ? g : `${g} ${PARTS[part].name}`;
  return `Fit: ${what} ${change} (${masked ? 'painted area' : AMOUNT_LABEL[amount] || 'noticeably'})`;
}

const maskUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024, files: 1, fields: 10, fieldSize: 1024 },
}).single('mask');

// Clean up the painted mask: pure black (edit) / white (keep). Null when nothing usable was painted.
async function readMask(file) {
  if (!file || !file.buffer || !file.buffer.length) return null;
  let png;
  try {
    png = await sharp(file.buffer, { failOn: 'none' }).flatten({ background: '#ffffff' }).greyscale().threshold(128).png().toBuffer();
  } catch {
    return null;
  }
  const { channels } = await sharp(png).stats();
  const { min, max } = channels[0];
  return min < 128 && max >= 128 ? png : null; // needs both painted and unpainted pixels
}

// deps: { ah, runEdit, requireSession, brand: () => brand|null, bad: (msg) => Error, limitText, productRefs: () => Promise<Buffer[]> }
export function registerFitRoute(app, { ah, runEdit, requireSession, brand, bad, limitText, productRefs }) {
  app.post(
    '/api/edit/fit',
    maskUpload,
    ah(async (req, res) => {
      requireSession();
      const body = req.body || {};
      const garment = limitText(body.garment, 40, 'garment name') || 'jacket';
      const part = String(body.part || '').trim();
      const change = String(body.change || '').trim();
      const amount = String(body.amount || 'moderate').trim();
      if (!PARTS[part]) throw bad('Choose which part to adjust, e.g. sleeves.');
      if (!PARTS[part].changes.includes(change)) {
        const c = PARTS[part].changes;
        throw bad(`You can make the ${PARTS[part].name} ${c.slice(0, -1).join(', ')} or ${c[c.length - 1]}.`);
      }
      if (!AMOUNTS[amount]) throw bad('Choose how much to adjust: a little, noticeably or a lot.');
      // Product photos from the last dress step keep logos and details exact.
      // A mask allows at most 3 reference images.
      const mask = await readMask(req.file);
      const referenceImages = productRefs ? (await productRefs()).slice(0, mask ? 3 : 4) : [];
      const args = { garment, part, change, amount, productCount: referenceImages.length, masked: !!mask };
      const edit = { tag: 'fit', label: fitLabel(args), prompt: fitPrompt(args, brand()), referenceImages };
      if (mask) edit.mask = mask; // needs runEdit to pass `mask` through to ideogram.preciseEdit
      res.json(await runEdit(edit));
    })
  );
}
