// All Ideogram prompts live here. The prompts are the product: keep them precise.
import { hexToName, describeHex } from './colours.js';

const suffix = (brand) => (brand && brand.promptSuffix ? ' ' + brand.promptSuffix.trim() : '');

// Said on every edit: identity, pose, framing and scene must survive.
const KEEP =
  'Keep the same person with the identical face, facial features, skin tone, body shape and proportions, ' +
  'in the same pose and expression, with the same camera angle, framing and crop, the same background and the same lighting.';

const clean = (s) => String(s || '').trim().replace(/\s+/g, ' ').replace(/[.\s]+$/, '');

export function candidatePrompt(model, brand) {
  const who = model === 'man' ? 'man' : 'woman';
  return (
    `Full-body e-commerce studio photograph of a ${who} fashion house model, ` +
    'neutral relaxed expression, standing straight and facing the camera, arms relaxed at the sides, ' +
    'wearing a plain fitted white t-shirt, slim black trousers and white minimal sneakers. ' +
    'Seamless light-grey studio background, soft even lighting. ' +
    'The whole body is in frame from head to toe, with a little space above the head and below the feet, centred. ' +
    'Natural skin texture, realistic proportions, no accessories, no jewellery, no bag.' +
    suffix(brand)
  );
}

export const CANDIDATE_NEGATIVE =
  'text, logo, watermark, cropped head, cropped feet, close-up, half body, sitting, accessories, hat, sunglasses, ' +
  'busy background, outdoor scene, distorted hands, extra fingers, extra limbs';

export function hairMakeupPrompt({ hair, makeup }, brand) {
  const h = clean(hair);
  const m = clean(makeup);
  const parts = ['Edit this photo of a fashion house model: restyle only the hair and makeup.'];
  parts.push(h ? `Hair: ${h}.` : 'Keep the hair exactly as it is.');
  parts.push(m ? `Makeup: ${m}.` : 'Keep the makeup exactly as it is.');
  parts.push(KEEP);
  parts.push('Keep the clothing and shoes exactly as they are. Change nothing except the hair and makeup.');
  return parts.join(' ') + suffix(brand);
}

export function dressPrompt(sizes, brand) {
  const n = sizes.length;
  const garments = n === 1 ? 'the garment shown in the reference image' : `the ${n} garments shown in the reference images`;
  let fit;
  const given = sizes.map((s) => clean(s));
  if (given.every((s) => !s)) {
    fit = 'fitted true to size with a natural, realistic fit';
  } else if (n === 1 || given.every((s) => s === given[0])) {
    fit = `fitted as size ${given[0] || 'M'}`;
  } else {
    fit = 'fitted as ' + given.map((s, i) => `size ${s || 'M'} for reference image ${i + 1}`).join(', ');
  }
  return (
    `Dress the model in ${garments}. ` +
    `Wear the garment${n === 1 ? '' : 's'} exactly as in the reference image${n === 1 ? '' : 's'}, true to colour, cut and details ` +
    '(fabric, seams, zips, pockets, trims and proportions, and any logo or printed or embroidered branding in the same position, shape and size), ' +
    `${fit}, without changing the garment's intended fit. ` +
    'Match the fit and silhouette of each garment exactly as designed in its reference: skin-tight, compression or second-skin garments ' +
    '(leggings, tights, bike shorts, sports bras, fitted tops, bodysuits) must hug the body tightly with no loose fabric, following the body\'s contours; ' +
    'slim-fit garments stay slim; relaxed or oversized garments stay relaxed. Do not loosen, lengthen, widen or restyle the garments. ' +
    'Completely replace the clothing the new garments cover, so none of the old clothing\'s shape, volume or fabric remains underneath. ' +
    'Replace only the clothing that the new garments cover; keep any other clothing and the shoes as they are unless a reference shows them. ' +
    'Take only the garments from the references, not the person, mannequin, hanger, tags or background. ' +
    KEEP +
    ' Keep the hair and makeup unchanged.' +
    suffix(brand)
  );
}

export function colourPrompt({ item, hex }, brand) {
  const it = clean(item);
  const name = hexToName(hex);
  return (
    `Change the colour of the ${it} to exactly ${hex} — a ${describeHex(hex)} (close to ${name}). ` +
    'Match this exact shade: not lighter, brighter or more saturated. ' +
    `Keep its material, texture and details: the same fabric, seams, zips, pockets, cut and fit, and any logo or branding in the same position, shape and size, with natural shading and highlights in the new colour. ` +
    `Do not change the colour of anything other than the ${it}. ` +
    KEEP +
    ' Keep the hair, makeup and all other clothing unchanged.' +
    suffix(brand)
  );
}

// Strong product-fidelity instruction, used when the dressed products are passed as references.
export function productFidelity(n, { afterUserRef = false } = {}) {
  const refs = afterUserRef
    ? `The last ${n === 1 ? 'reference image shows' : `${n} reference images show`}`
    : `The reference image${n === 1 ? ' shows' : 's show'}`;
  return (
    `${refs} the exact product${n === 1 ? '' : 's'} the person is wearing. ` +
    'Reproduce each garment as an exact replica of its reference: identical logos, wordmarks, labels and embroidery ' +
    'in the same position, size, shape and colour, and the same zips, pockets, seams, panels, trims, hardware and fabric texture. ' +
    'Do not redesign, simplify, move or remove any detail, and do not invent any new logos or text. ' +
    'Keep each garment’s colour exactly as it is in the input photo, even if it differs from the reference. '
  );
}

export function tweakPrompt({ text, hasImage, productCount = 0 }, brand) {
  const t = clean(text);
  return (
    `Edit this photo: ${t}. ` +
    (hasImage ? `Use the ${productCount ? 'first ' : ''}reference image as the visual guide for this change. ` : '') +
    (productCount ? productFidelity(productCount, { afterUserRef: hasImage }) : '') +
    'Apply only this change. Keep everything the request does not mention exactly as it is: ' +
    'the same person with the identical face, skin tone and body, the same pose, framing and crop, the same background, lighting, clothing (including any logos), hair and makeup.' +
    suffix(brand)
  );
}

// Ad scene: deliberately NOT the brand promptSuffix (its studio/background wording would fight the scene).
// Logo preservation is restated here instead.
export const FRAMINGS = {
  detail: {
    label: 'detail',
    text:
      "Extreme close-up product detail shot, like a macro campaign crop: frame only the garment's signature area (collar, hood, chest logo, buttons or hardware) " +
      'from about the chin down to mid-chest, with the face cropped out above the mouth or out of frame entirely, and the body filling the whole frame edge to edge. ' +
      'No full figure, no visible legs or full torso. The product fills almost the entire frame, with its fabric texture, zips, buttons, stitching and logo crisp, large and legible.',
  },
  bust: {
    label: 'bust',
    text: 'Head-and-shoulders portrait cropped at mid-chest. The collar or hood and the chest logo are clearly visible.',
  },
  waist: { label: 'waist-up', text: 'Medium shot from the waist up, cropped close. The garment fills most of the frame.' },
  full: { label: 'full-length', text: 'Full-length editorial shot with room around the figure.' },
};

export function scenePrompt({ scene, headline, productCount = 0, framing = 'waist' }, brand) {
  const desc = clean(scene.description || scene.name);
  const brandName = brand && brand.name ? `${brand.name} ` : '';
  const frame = FRAMINGS[framing] || FRAMINGS.waist;
  const style = brand && brand.adStyle ? `Campaign style: ${clean(brand.adStyle)}. ` : '';
  const direction = brand && brand.adDirection ? ` ${clean(brand.adDirection)}.` : '';
  const h = String(headline || '').trim().replace(/\s+/g, ' ').replace(/["“”]/g, "'"); // keep trailing punctuation: the headline is rendered exactly as typed
  return (
    `Turn this photo into a real ${brandName}advertising campaign photograph, re-composed from scratch. ` +
    `Framing: ${frame.text} ` +
    'Re-frame and re-compose the shot to this framing; do not keep the original full-body studio framing with only a new background. ' +
    `Setting: ${desc}. ` +
    'Keep the same person with the identical face, facial features, skin tone, body, hair and makeup, ' +
    'wearing exactly the same outfit: the same garments, colours, fabrics, fit, logos, labels and details, unchanged. ' +
    (productCount ? productFidelity(productCount) : '') +
    style +
    'Pose and expression follow this campaign style and suit the framing; not a stiff catalogue pose: not standing straight facing the camera with arms at the sides. ' +
    'Photorealistic, sharp focus on the product.' +
    direction +
    ' Keep any logos, labels and branding that are part of the garments exactly as they are. ' +
    (h
      ? `Add the headline "${h}", spelled exactly, in clean, modest-size typography set in a corner or along one edge, like a printed campaign, never covering the product or the face. No other text, captions or watermarks.`
      : 'No text, captions, headlines or watermarks anywhere in the image.')
  );
}

// Camera try-on: the edited image is the shopper's own photo; the first reference is the styled house model.
export function tryOnPrompt({ productCount = 0 }) {
  return (
    'Virtual try-on. Dress the person in this photo in the exact outfit worn by the model in the first reference image: ' +
    'the same garments, colours, fabrics, fit, logos, labels and details. Replace only the clothing the outfit covers. ' +
    (productCount
      ? `The other ${productCount === 1 ? 'reference image shows the exact product' : `${productCount} reference images show the exact products`}; ` +
        'reproduce each one faithfully, keeping every logo, wordmark and label in the same position, size and colour. '
      : '') +
    'Keep this person exactly as they are: the identical face, facial features, expression, skin tone, hair, body shape and pose, ' +
    'the same camera angle, framing and background, and the same lighting falling naturally on the new clothes. ' +
    'Photorealistic, natural drape and folds, true-to-life colour. No text or watermarks.'
  );
}
