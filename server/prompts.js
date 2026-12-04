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
// afterUserRef: the tweak's own image comes first. afterStyleRef: an ad style/composition reference comes first.
// tweak: the edit itself may change other clothing, so the rest of the outfit is kept unless it asks otherwise.
export function productFidelity(n, { afterUserRef = false, afterStyleRef = false, tweak = false } = {}) {
  const refs = afterStyleRef
    ? `The ${n === 1 ? 'product reference image' : `${n} product reference images`} after the style reference ${n === 1 ? 'shows' : 'show'}`
    : afterUserRef
      ? `The last ${n === 1 ? 'reference image shows' : `${n} reference images show`}`
      : `The reference image${n === 1 ? ' shows' : 's show'}`;
  const its = afterStyleRef ? 'product reference' : 'reference';
  const others = '(for example trousers, gloves, caps or goggles styled with a jacket, or the model wearing it)';
  return (
    `${refs} the exact product${n === 1 ? '' : 's'} the person is wearing. ` +
    (n === 1
      ? `Copy only that product from it: any other clothing or accessories in the product photo ${others} are not part of the product and are never copied; ` +
        'the rest of the outfit, which the product does not cover, stays as in the input photo'
      : `Copy only the product from each: any other clothing or accessories in a product photo ${others} are not part of that product and are never copied; ` +
        'the rest of the outfit, which the products do not cover, stays as in the input photo') +
    (tweak ? ' unless this edit asks to change it. ' : '. ') +
    `Reproduce each garment as an exact replica of its ${its}: identical logos, wordmarks, labels and embroidery ` +
    'in the same position, size, shape and colour, and the same zips, pockets, seams, panels, trims, hardware and fabric texture. ' +
    'Do not redesign, simplify, move or remove any detail, and do not invent any new logos or text. ' +
    `Keep each garment’s colour exactly as it is in the input photo, even if it differs from the ${its}. `
  );
}

export function tweakPrompt({ text, hasImage, productCount = 0 }, brand) {
  const t = clean(text);
  return (
    `Edit this photo: ${t}. ` +
    (hasImage ? `Use the ${productCount ? 'first ' : ''}reference image as the visual guide for this change. ` : '') +
    (productCount ? productFidelity(productCount, { afterUserRef: hasImage, tweak: true }) : '') +
    'Apply only this change. Keep everything the request does not mention exactly as it is: ' +
    'the same person with the identical face, skin tone and body, the same pose, framing and crop, the same background, lighting, clothing (including any logos), hair and makeup.' +
    suffix(brand)
  );
}

// Ad scene: deliberately NOT the brand promptSuffix (its studio/background wording would fight the scene).
// Logo preservation is restated here instead.
// Each framing states an exact crop that props cannot widen, plus where hands and props may go.
export const FRAMINGS = {
  detail: {
    label: 'detail',
    text:
      "Extreme close-up product detail shot, like a macro campaign crop: frame only the garment's signature area (collar, hood, chest logo, buttons or hardware) " +
      'from about the chin down to mid-chest, with any hand action from the brief visibly in progress (fingertips on a collar point, lapel edge or hood cord), ' +
      'the face cropped out above the mouth or out of frame entirely, and the body filling the whole frame edge to edge. ' +
      'No full figure, no visible legs or full torso, and props never widen this crop. ' +
      'The product fills almost the entire frame, with its fabric texture, zips, buttons, stitching and logo crisp, large and legible. ' +
      'Every logo, button and zip pull inside the frame is shown whole and uncovered; a hand in the shot touches only the collar edge or fabric beside the hardware.',
  },
  bust: {
    label: 'bust',
    text:
      'Head-and-shoulders portrait: the top of the frame just above the head and the bottom edge at mid-chest, just below the chest logo or top buttons. ' +
      'Keep this crop even when the brief has props: anything held is raised beside the face or shoulder or falls below the bottom edge, ' +
      'nothing is held in front of the chest, and the crop never widens to the waist. ' +
      'The collar or hood and the chest logo are clearly visible.',
  },
  waist: {
    label: 'waist-up',
    text:
      'Medium shot from just above the head down to the hips: the bottom edge of the frame cuts across the hips or the very top of the thighs, never lower, ' +
      'with the knees, lower legs, feet and floor out of frame, even when the brief has props or describes walking or stepping and even when the setting mentions a floor or carpet. ' +
      'Any prop is held within this crop, to the side and clear of the front of the garment. ' +
      'The garment fills most of the frame, with some of the setting visible on one side.',
  },
  full: {
    label: 'full-length',
    text:
      'Full-length editorial shot: the whole figure from the top of the head to the shoes, both feet in frame and not cropped, ' +
      'the figure taking up about two-thirds of the frame height, with the setting clearly visible around and above it so the location tells the story.',
  },
  // Only valid with a style reference image (the route rejects it otherwise). scenePrompt adapts the text to the photo's shape.
  reference: { label: 'matched', text: referenceFramingText('portrait') },
};

// Edits keep the input photo's size (portrait on the demo path), so a landscape full-length reference must be fitted, not cropped.
function referenceFramingText(shape = 'portrait') {
  const extra = shape === 'landscape' ? 'width' : shape === 'square' ? 'space' : 'height';
  return (
    `match the framing, camera height and crop of the style reference image, adapted to this ${shape} frame: ` +
    'if the reference shows the whole figure, keep the whole figure from the top of the head to both feet inside the frame, ' +
    `scaled down rather than cropped, with the setting filling the extra ${extra}.`
  );
}

// The art director's free-text brief: one line, no double quotes, no trailing punctuation (the prompt adds its own).
export const cleanBrief = (s) =>
  String(s || '').trim().replace(/\s+/g, ' ').replace(/["“”]/g, "'").replace(/[.,;:!?\s]+$/, '');

// Product visibility and hardware rules, said in every ad (scene only, brief or style reference).
// `src` names where the product truth lives: the product reference images, or the input photo when there are none.
function adProductRules(src) {
  return (
    'Nothing hides the product’s signature details: no hand, finger, prop, hair, strap, shadow, rain or reflection covers any logo, button, zip pull or chest panel. ' +
    'Hands touch only plain fabric beside the hardware (a collar point, lapel edge, cuff or hem), and props are held out to one side, beside the hip or below the hem, never in front of the chest or the front closure. ' +
    'No reflection or prop repeats a logo elsewhere in the frame, and the frame edge passes through plain fabric, never through a logo or button. ' +
    `Logo buttons, buckles and metal hardware are rigid cast pieces: copy their outline and letterforms stroke for stroke from ${src}, ` +
    'with the same number of letters and loops and nothing merged, doubled or extra, in the same metal tone and finish; ' +
    `within the frame, show the same number of buttons, zips, pockets and logos as ${src}, in the same places, ` +
    `and each zip keeps the width, colour and finish it has in ${src} (a slim laminated zip stays slim, never a thick coil). ` +
    `Seen from any angle or distance, every seam and colour-panel boundary keeps the shape and position it has in ${src} (straight seams stay straight), ` +
    `a small logo stays a clean, recognisable copy, and nothing that ${src} does not show is added (no extra zips, loops, tabs, trims or contrast accents). ` +
    'The scene’s light may add highlights, shadows, rain or frost to the garment but never changes its colours: each panel keeps its shade from the input photo, ' +
    'the contrast between panels stays the same, and small parts such as cuff tabs, zip pulls and trims keep their own colour. '
  );
}

const listAnd = (xs) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);

// styleReference: the first reference image is a user-supplied ad to borrow framing, pose, light and mood from
// (never its clothing, person, logos or text); the product references follow it.
// frameShape: 'portrait' | 'square' | 'landscape', the input photo's shape (only used to fit a matched reference framing).
export function scenePrompt({ scene, description, headline, productCount = 0, framing = 'waist', styleReference = false, frameShape = 'portrait' }, brand) {
  const desc = scene ? clean(scene.description || scene.name) : '';
  const brief = cleanBrief(description);
  const hasRef = !!styleReference;
  const brandName = brand && brand.name ? `${brand.name} ` : '';
  const known = typeof framing === 'string' && Object.hasOwn(FRAMINGS, framing);
  const frame = (!known || (framing === 'reference' && !hasRef) ? null : FRAMINGS[framing]) || FRAMINGS.waist;
  const frameText = frame === FRAMINGS.reference ? referenceFramingText(frameShape) : frame.text;
  const style = brand && brand.adStyle ? `Campaign style: ${clean(brand.adStyle)}. ` : '';
  const direction = brand && brand.adDirection ? ` ${clean(brand.adDirection)}.` : '';
  const h = String(headline || '').trim().replace(/\s+/g, ' ').replace(/["“”]/g, "'"); // keep trailing punctuation: the headline is rendered exactly as typed
  const src = productCount ? 'the product reference' : 'the input photo';
  const sources = [brief && 'the brief', hasRef && 'the style reference', 'the campaign style'].filter(Boolean);

  const styleRef = hasRef
    ? 'The FIRST reference image is a style and composition reference only: ' +
      (frame === FRAMINGS.reference
        ? 'match its framing and camera angle, the pose and body language, '
        : 'within the framing above, match its camera angle, the pose and body language, ') +
      'the lighting, colour grade, mood and type of setting as closely as possible. ' +
      'Its pose sets only the head, gaze, limbs and gesture: even when the style reference shows the body in profile or from behind, ' +
      'turn the torso so the front of the garment faces the camera, no further than three-quarters, with its logo, zips, buttons and every colour panel visible; ' +
      'only the head may be in profile. ' +
      'Keep its composition: the off-centre placement of the figure, the diagonal lines of the body and legs, and its gestures (for example one hand on a rail); the torso is turned about 30–45° toward the camera (three-quarter) so every button, zip and logo is visible, never square-on, centred and symmetrical. ' +
      'Its colour grade applies to the setting and skin, never to the garments’ colours, which keep the exact shades and panel contrast of the input photo. ' +
      'Do NOT copy its clothing, legwear, shoes, hosiery, jewellery, bags, accessories, person, face, hair, logos, text or brand marks: ' +
      `everything the person wears${productCount ? ' that is not in a product reference' : ''}, including the trouser length, any legwear${brand && brand.adShoes ? '' : ' and the shoes'}, ` +
      'stays exactly as in the photo being edited. ' +
      (productCount
        ? `The person stays the same and the garments come only from the product reference image${productCount === 1 ? ' that follows, which' : 's that follow, which'} must be reproduced exactly. `
        : 'The person and the garments stay exactly as they are in the photo being edited. ') +
      'If anything differs, the written brief and setting come first, then this style reference, then the campaign style. '
    : '';

  let setting;
  if (!brief) {
    setting = desc ? `Setting: ${desc}. ` : '';
  } else {
    setting =
      `Creative brief from the art director — follow it closely for the action, pose, expression, props, mood and setting, within the product rules that follow: ${brief}. ` +
      (desc
        ? `Setting: ${desc}, unless the brief describes its own setting, in which case use the brief's setting. `
        : hasRef
          ? 'If the brief does not describe a setting, use the type of setting shown in the style reference. '
          : 'If the brief does not describe a setting, choose one that fits the campaign style below. ') +
      `Whatever the brief says, the garments stay exact replicas of the ${hasRef ? 'product reference, never the style reference' : 'reference product'}, including every logo, button and detail. ` +
      'The brief may change how the garments are worn (hood up or down, zipped or open, collar turned up, sleeves pushed up) but never their design: ' +
      'worn open, every button, zip, pocket and logo is still there, in the same place, shape and number. ' +
      'Keep the framing above even when the brief implies another crop or mentions props: a prop that does not fit is cropped by the frame edge or left out, ' +
      'never moved up in front of the product to fit. ';
  }

  const identity =
    'Keep the same person, recognisably the same identity with the same facial features, skin tone, body, hair and makeup, ' +
    `but give them the expression, gaze, head angle and pose that ${listAnd(sources)} ${sources.length === 1 ? 'asks' : 'ask'} for ` +
    '(a requested raised eyebrow, narrowed eyes, smirk, look away or head in profile must be clearly visible; ' +
    'a head in profile is a true side view showing one eye and the line of the nose against the background), ' +
    'wearing exactly the same outfit: the same garments, colours, fabrics, fit, logos, labels and details, unchanged. ';

  // With a style reference the default pose recipe is only a fallback; the garment-front rule always holds.
  const pose = hasRef
    ? `Pose and expression suit the framing and follow ${listAnd(sources)}. ` +
      'Capture one real moment from a campaign shoot, not a held portrait: the body at an angle to the camera, weight on one leg, ' +
      'the arms doing something different from each other, not a stiff catalogue pose (standing straight, square to the camera and centred with arms at the sides), ' +
      'unless the style reference shows a different pose, in which case follow its pose for the head, limbs and gesture. ' +
      'Any action in the brief (walking, stepping, leaning, turning, wind, rain) is caught mid-movement in the limbs, hair and fabric. ' +
      'Whatever the pose, including one taken from the style reference, the side of the garment that carries its logo and closures faces the camera, turned no further than three-quarters; ' +
      'a profile or look-away applies to the head and gaze, not the torso. '
    : `Pose and expression suit the framing and follow ${listAnd(sources)}. ` +
      'Capture one real moment from a campaign shoot, not a held portrait: the body at an angle to the camera, weight on one leg, ' +
      'the arms doing something different from each other, and any action in the brief (walking, stepping, leaning, turning, wind, rain) caught mid-movement in the limbs, hair and fabric. ' +
      (frame !== FRAMINGS.detail ? 'Place the figure slightly off-centre with the setting visible on one side. ' : '') +
      'Not a stiff catalogue pose: not standing straight, square to the camera and centred with arms at the sides. ' +
      'Whatever the pose, the side of the garment that carries its logo and closures faces the camera, turned no further than three-quarters; ' +
      'a profile or look-away applies to the head and gaze, not the torso. ';

  const realism =
    'A real photograph from a professional fashion shoot, not CGI or an AI render: natural skin with pores and small imperfections, a few stray hairs, ' +
    'and real creases and folds in the fabric where the body bends and moves, with the cut, colour, logos and hardware staying exact. ' +
    `The light ${hasRef ? 'named in the brief or shown in the style reference' : 'named in the brief or campaign style'} is clearly visible in the highlights and shadows: ` +
    'for direct or hard flash, a bright frontal highlight on face and fabric, a crisp shadow cast on the surface just behind the figure and the background falling off darker, ' +
    'without blowing out pale fabric or hiding any detail. Sharp focus on the product.';

  return (
    `Turn this photo into a real ${brandName}advertising campaign photograph, re-composed from scratch. ` +
    `Framing: ${frameText} ` +
    'Re-frame and re-compose the shot to this framing; do not keep the original full-body studio framing with only a new background, ' +
    'and do not keep its straight, front-facing standing pose with the arms at the sides: rebuild the body into the pose asked for below ' +
    '(sitting, perching, crossed legs, mid-step, leaning, turning, sprawling), with the front of the garment still toward the camera. ' +
    styleRef +
    setting +
    identity +
    (productCount ? productFidelity(productCount, { afterStyleRef: hasRef }) : '') +
    adProductRules(src) +
    (brand && brand.adShoes ? `Footwear is styling, not product: whenever the feet are in frame, the person wears ${brand.adShoes} instead of the shoes in the photo; nothing else outside the product changes. ` : '') +
    style +
    pose +
    realism +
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
