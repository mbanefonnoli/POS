/**
 * The layered cup drawings.
 *
 * Carried over from the approved prototype, which is binding for these. They
 * are not decoration: they tell a barista what the drink is before they read
 * the word, and they change with size and milk so the choice is visible.
 *
 * One deliberate change from the prototype. There, a barista ticket looked up
 * its picture by matching TILE COLOUR (`BASE.findIndex(x => x.t == l.m.t)`),
 * so two products sharing a colour drew each other's cup and any product the
 * owner added drew nothing. Here a product names its drawing.
 */

/** Layer fills. Named for what they are, so a recipe reads like a recipe. */
const IN = {
  espresso: '#3b1a0e',
  crema: '#c98b45',
  foam: '#fffaf0',
  water: '#6e3a1d',
  matcha: '#86a83f',
  tea: '#bb5f22',
  chocolate: '#5a2c1a',
  lemon: '#f5dc62',
  mint: '#b9cf7a',
} as const;

/** Milk recolours its own layer. */
export const MILK_FILL: Record<string, string> = {
  Whole: '#f8ead2',
  Skimmed: '#f4f1ea',
  Oat: '#dfc59b',
  Soy: '#ecdcb4',
};
const DEFAULT_MILK = '#f8ead2';

type Layer = [keyof typeof IN | 'milk', number];

/**
 * Recipes, top of cup downward as fractions of the cup's height.
 * A drawing is referenced by these names from `product.drawing`.
 */
const DRINKS: Record<string, { layers: Layer[]; iced?: boolean }> = {
  'cup-espresso':  { layers: [['espresso', 0.26], ['crema', 0.07]] },
  'cup-cappuccino':{ layers: [['espresso', 0.24], ['milk', 0.28], ['foam', 0.28]] },
  'cup-flatwhite': { layers: [['espresso', 0.30], ['milk', 0.42], ['foam', 0.08]] },
  'cup-latte':     { layers: [['espresso', 0.18], ['milk', 0.56], ['foam', 0.12]] },
  'cup-americano': { layers: [['water', 0.72], ['crema', 0.06]] },
  'cup-chocolate': { layers: [['chocolate', 0.60], ['foam', 0.20]] },
  'cup-matcha':    { layers: [['milk', 0.45], ['matcha', 0.38]] },
  'cup-tea-black': { layers: [['tea', 0.80]] },
  'cup-tea-mint':  { layers: [['mint', 0.80]] },
  'cup-iced-latte':{ layers: [['milk', 0.42], ['espresso', 0.34]], iced: true },
  'cup-cold-brew': { layers: [['espresso', 0.78]], iced: true },
  'cup-lemonade':  { layers: [['lemon', 0.80]], iced: true },
};

/** Things that are not in a cup. */
const OBJECTS: Record<string, string> = {
  bottle:
    '<path d="M42 8h16v10q10 6 10 18v50q0 8-8 8H40q-8 0-8-8V36q0-12 10-18z" fill="#eaf8ff"/>' +
    '<path d="M32 48h36v38q0 8-8 8H40q-8 0-8-8z" fill="#6bbbe0"/>' +
    '<path d="M40 6h20v9H40z" fill="#2a5f86"/>',
  croissant:
    '<path d="M8 72Q12 28 50 26T92 72Q84 80 74 72 66 56 50 56T26 72Q16 80 8 72z" fill="#c9751f"/>' +
    '<path d="M34 31q-4 14 0 28M50 26v30M66 31q4 14 0 28M19 45q4 10 9 22M81 45q-4 10-9 22" ' +
    'stroke="#8e4710" stroke-width="3.5" fill="none" stroke-linecap="round"/>',
  cake:
    '<path d="M10 50 88 34v42L10 88z" fill="#fff3cf"/><path d="M10 50 62 24 88 34z" fill="#d8315b"/>' +
    '<path d="M10 80 88 68v8L10 88z" fill="#a8642f"/>',
  cookie:
    '<circle cx="50" cy="54" r="38" fill="#c98743"/><g fill="#4a2112">' +
    '<circle cx="38" cy="40" r="6"/><circle cx="62" cy="36" r="5"/><circle cx="66" cy="60" r="7"/>' +
    '<circle cx="42" cy="66" r="6"/><circle cx="26" cy="56" r="4"/></g>',
};

const CUP_PATH = 'M21 15H79L71 89Q70 95 64 95H36Q30 95 29 89Z';
let uid = 0;

export interface CupOptions {
  /** `product.drawing` */
  readonly drawing: string;
  /** The chosen milk's name, if the drink takes milk. */
  readonly milk?: string;
  /** 0–1. Size scales the whole cup, as in the prototype. */
  readonly scale?: number;
}

/**
 * Returns SVG markup. No user-supplied text is interpolated — only numbers
 * and values from the tables above — so this cannot carry an injection.
 */
export function cup({ drawing, milk, scale = 1 }: CupOptions): string {
  const object = OBJECTS[drawing];
  if (object) return `<svg viewBox="0 0 100 100" aria-hidden="true" focusable="false">${object}</svg>`;

  const recipe = DRINKS[drawing] ?? DRINKS['cup-latte']!;
  const milkFill = (milk && MILK_FILL[milk]) || DEFAULT_MILK;
  const clipId = `cup${uid++}`;

  let y = 95;
  const bands = recipe.layers
    .map(([kind, fraction]) => {
      const h = fraction * 78;
      y -= h;
      const fill = kind === 'milk' ? milkFill : IN[kind];
      return `<rect x="15" y="${y.toFixed(2)}" width="70" height="${(h + 0.6).toFixed(2)}"${
        kind === 'milk' ? ' data-milk' : ''
      } fill="${fill}"/>`;
    })
    .join('');

  const ice = recipe.iced
    ? '<g fill="#ffffff8c">' +
      '<rect x="33" y="28" width="17" height="17" rx="3" transform="rotate(14 41 36)"/>' +
      '<rect x="53" y="37" width="16" height="16" rx="3" transform="rotate(-18 61 45)"/>' +
      '<rect x="38" y="51" width="15" height="15" rx="3" transform="rotate(30 45 58)"/></g>'
    : '';

  // Iced drinks get a straw; hot drinks get the handle curl.
  const garnish = recipe.iced
    ? '<path d="M60 40 72 2" stroke="#8a0f2e" stroke-width="5"/>'
    : '<path d="M76 34q24-3 21 17T72 73" fill="none" stroke="#fff" stroke-width="7"/>';

  return (
    `<svg viewBox="0 0 108 100" aria-hidden="true" focusable="false">` +
    `<clipPath id="${clipId}"><path d="${CUP_PATH}"/></clipPath>` +
    `<g class="cup" style="transform:scale(${scale})">` +
    garnish +
    `<path d="${CUP_PATH}" fill="#ffffffb0"/>` +
    `<g clip-path="url(#${clipId})">${bands}${ice}` +
    `<path d="M26 15h8l6 80h-8z" fill="#ffffff4d"/></g></g></svg>`
  );
}

export const DRAWING_NAMES = [...Object.keys(DRINKS), ...Object.keys(OBJECTS)];
export const hasDrawing = (name: string): boolean =>
  name in DRINKS || name in OBJECTS;
