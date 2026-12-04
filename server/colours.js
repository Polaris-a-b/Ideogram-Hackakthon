// Hex -> nearest plain colour name (CIE Lab distance), so prompts say
// "#1F6F5C (bottle green)" instead of a bare hex the model may ignore.

const NAMED = {
  'black': '#0A0A0A',
  'charcoal grey': '#36454F',
  'dark grey': '#555555',
  'mid grey': '#808080',
  'slate grey': '#708090',
  'silver grey': '#B5B5B5',
  'light grey': '#D3D3D3',
  'white': '#FFFFFF',
  'off-white': '#F5F3EE',
  'cream': '#F3E9D2',
  'beige': '#D9C7A7',
  'sand': '#C2B280',
  'stone': '#A39E93',
  'taupe': '#8B7D6B',
  'khaki': '#C3B091',
  'camel': '#C19A6B',
  'tan': '#D2B48C',
  'rust': '#B7410E',
  'burnt orange': '#CC5500',
  'terracotta': '#E2725B',
  'brown': '#6F4E37',
  'dark brown': '#4B3621',
  'chocolate brown': '#3D2B1F',
  'olive green': '#708238',
  'dark olive green': '#556B2F',
  'moss green': '#8A9A5B',
  'sage green': '#9CAF88',
  'grey-green': '#7D8B74',
  'blue-grey': '#6E8494',
  'pale blue-grey': '#C5D3DC',
  'glacier blue': '#9FC5D3',
  'forest green': '#228B22',
  'hunter green': '#355E3B',
  'dark slate green': '#2F4F3F',
  'bottle green': '#006A4E',
  'pine green': '#01796F',
  'emerald green': '#50C878',
  'kelly green': '#4CBB17',
  'lime green': '#32CD32',
  'mint green': '#98FF98',
  'chartreuse': '#DFFF00',
  'teal': '#008080',
  'dark teal': '#014D4E',
  'turquoise': '#40E0D0',
  'ice blue': '#AFDBF5',
  'sky blue': '#87CEEB',
  'light blue': '#ADD8E6',
  'powder blue': '#B0E0E6',
  'steel blue': '#4682B4',
  'denim blue': '#1560BD',
  'cobalt blue': '#0047AB',
  'royal blue': '#4169E1',
  'bright blue': '#0066FF',
  'navy blue': '#1F2A44',
  'midnight blue': '#191970',
  'purple': '#800080',
  'violet': '#8F00FF',
  'lavender': '#B57EDC',
  'lilac': '#C8A2C8',
  'plum': '#8E4585',
  'aubergine': '#614051',
  'burgundy': '#800020',
  'maroon': '#800000',
  'wine red': '#722F37',
  'red': '#C8102E',
  'bright red': '#FF0000',
  'crimson': '#DC143C',
  'scarlet': '#FF2400',
  'coral': '#FF7F50',
  'salmon pink': '#FA8072',
  'pale pink': '#F4C2C2',
  'pink': '#FFC0CB',
  'dusty rose': '#DCAE96',
  'hot pink': '#FF69B4',
  'magenta': '#FF00FF',
  'orange': '#FF7F00',
  'bright orange': '#FF5F00',
  'amber': '#FFBF00',
  'mustard yellow': '#E1AD01',
  'ochre': '#CC7722',
  'golden yellow': '#D4AF37',
  'lemon yellow': '#FFF44F',
  'bright yellow': '#FFEF00',
  'pale yellow': '#FFFACD',
};

function hexToRgb(hex) {
  const h = hex.replace('#', '');
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
}

function rgbToLab([r, g, b]) {
  const lin = (c) => {
    c /= 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  const [R, G, B] = [lin(r), lin(g), lin(b)];
  const x = (R * 0.4124 + G * 0.3576 + B * 0.1805) / 0.95047;
  const y = R * 0.2126 + G * 0.7152 + B * 0.0722;
  const z = (R * 0.0193 + G * 0.1192 + B * 0.9505) / 1.08883;
  const f = (t) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const [fx, fy, fz] = [f(x), f(y), f(z)];
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

const PALETTE = Object.entries(NAMED).map(([name, hex]) => ({ name, lab: rgbToLab(hexToRgb(hex)) }));

/** Normalise "#abc" / "abc" / "#aabbcc" to "#AABBCC"; returns null if invalid. */
export function normaliseHex(input) {
  if (typeof input !== 'string') return null;
  let h = input.trim().replace(/^#/, '');
  if (/^[0-9a-fA-F]{3}$/.test(h)) h = h.split('').map((c) => c + c).join('');
  if (!/^[0-9a-fA-F]{6}$/.test(h)) return null;
  return '#' + h.toUpperCase();
}

/** Nearest plain colour name for a hex like "#1F6F5C". */
export function hexToName(hex) {
  const norm = normaliseHex(hex);
  if (!norm) return 'colour';
  const lab = rgbToLab(hexToRgb(norm));
  let best = PALETTE[0];
  let bestD = Infinity;
  for (const p of PALETTE) {
    const d = (p.lab[0] - lab[0]) ** 2 + (p.lab[1] - lab[1]) ** 2 + (p.lab[2] - lab[2]) ** 2;
    if (d < bestD) {
      bestD = d;
      best = p;
    }
  }
  return best.name;
}

/**
 * Plain-language description of a hex shade, e.g. "#1F6F5C" -> "dark, muted teal-green".
 * Uses HSL lightness and hue; colourfulness uses chroma (max - min), which tracks how muted a
 * colour looks better than HSL saturation (HSL inflates saturation for dark colours).
 */
export function describeHex(hex) {
  const norm = normaliseHex(hex);
  if (!norm) return 'colour';
  const [r, g, b] = hexToRgb(norm).map((v) => v / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  const L = ((max + min) / 2) * 100;
  const C = d * 100;
  let H = 0;
  if (d > 0) {
    if (max === r) H = 60 * (((g - b) / d) % 6);
    else if (max === g) H = 60 * ((b - r) / d + 2);
    else H = 60 * ((r - g) / d + 4);
    if (H < 0) H += 360;
  }
  const light = L < 20 ? 'very dark' : L < 38 ? 'dark' : L < 62 ? 'medium' : L < 80 ? 'light' : 'pale';

  if (C < 10) {
    const tint = C < 3 ? '' : H >= 170 && H < 290 ? 'cool ' : H < 75 || H >= 330 ? 'warm ' : '';
    const noun = L < 12 ? 'near-black' : L >= 97 ? 'white' : L >= 80 ? 'off-white' : 'grey';
    return `${light}, ${tint}neutral ${noun}`;
  }

  let hue =
    H < 10 || H >= 345 ? 'red' :
    H < 22 ? 'red-orange' :
    H < 40 ? 'orange' :
    H < 50 ? 'yellow-orange' :
    H < 68 ? 'yellow' :
    H < 90 ? 'yellow-green' :
    H < 145 ? 'green' :
    H < 170 ? 'teal-green' :
    H < 195 ? 'teal' :
    H < 250 ? 'blue' :
    H < 290 ? 'purple' : 'pink';
  if (L < 38 && ['red', 'red-orange', 'orange', 'yellow-orange'].includes(hue)) hue = hue === 'red' ? 'red-brown' : 'brown';

  const sat = C < 15 ? 'greyish' : C < 45 ? 'muted' : C > 70 ? (L < 38 ? 'rich' : 'vivid') : '';
  return sat ? `${light}, ${sat} ${hue}` : `${light} ${hue}`;
}
