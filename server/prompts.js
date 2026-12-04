// All Ideogram prompts live here. The prompts are the product: keep them precise.
import { hexToName } from './colours.js';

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
    `${fit}, with natural drape and realistic folds on the body. ` +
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
    `Change the colour of the ${it} to ${hex} (${name}). ` +
    `Keep its material, texture and details: the same fabric, seams, zips, pockets, cut and fit, and any logo or branding in the same position, shape and size, with natural shading and highlights in the new colour. ` +
    `Do not change the colour of anything other than the ${it}. ` +
    KEEP +
    ' Keep the hair, makeup and all other clothing unchanged.' +
    suffix(brand)
  );
}

export function tweakPrompt({ text, hasImage }, brand) {
  const t = clean(text);
  return (
    `Edit this photo: ${t}. ` +
    (hasImage ? 'Use the reference image as the visual guide for this change. ' : '') +
    'Apply only this change. Keep everything the request does not mention exactly as it is: ' +
    'the same person with the identical face, skin tone and body, the same pose, framing and crop, the same background, lighting, clothing (including any logos), hair and makeup.' +
    suffix(brand)
  );
}
