import { CATALOG, type CatalogEntry } from './catalog';
import { normalizeName } from './normalize';
import { search, submitResult, type SearchableProduct } from './search';

/** Une ligne d'ingrédient lue : « 200 g de lardons » → lardons, 200, g. */
export interface ParsedIngredient {
  /** Le texte de la ligne, tel que tapé. */
  text: string;
  name: string;
  /** Nulle : sans quantité, ou une mesure qu'aucun calcul ne convertit (cuillère, gousse). */
  quantity: number | null;
  /** Nulle : l'unité du produit. */
  unit: 'g' | 'kg' | 'ml' | 'cl' | 'l' | 'pièce' | null;
  /** Le nom précédé de sa mesure de cuisine (« tranches d'emmental »), cherché en premier. */
  measured: string | null;
}

/** Produit retenu pour une ligne : à l'utilisateur, tiré du catalogue, ou à créer. */
export type IngredientMatch =
  | { kind: 'product'; productId: string }
  | { kind: 'catalog'; entry: CatalogEntry }
  | { kind: 'new'; name: string };

export interface ResolvedIngredient extends ParsedIngredient {
  match: IngredientMatch;
  /** Vrai quand le produit ne porte qu'une partie du nom tapé (« lardons fumés » → Lardons). */
  approximate: boolean;
}

const MEASURES: Readonly<Record<string, ParsedIngredient['unit']>> = {
  g: 'g',
  gr: 'g',
  gramme: 'g',
  grammes: 'g',
  kg: 'kg',
  kilo: 'kg',
  kilos: 'kg',
  ml: 'ml',
  cl: 'cl',
  l: 'l',
  litre: 'l',
  litres: 'l',
  piece: 'pièce',
  pieces: 'pièce',
};

/**
 * Mesures de cuisine qu'aucune contenance ne convertit : la quantité est oubliée, l'ingrédient
 * manquant dès que le produit est épuisé (EF-4.4), plutôt qu'une gousse comptée pour une tête.
 */
const VAGUE = new Set([
  'c',
  'cs',
  'cc',
  'cas',
  'cac',
  'cuillere',
  'cuilleres',
  'cuil',
  'pincee',
  'pincees',
  'gousse',
  'gousses',
  'tranche',
  'tranches',
  'brin',
  'brins',
  'botte',
  'bottes',
  'feuille',
  'feuilles',
  'verre',
  'verres',
  'tasse',
  'tasses',
  'sachet',
  'sachets',
  'boite',
  'boites',
  'filet',
  'noix',
  'morceau',
  'morceaux',
  'poignee',
  'poignees',
  'zeste',
  'zestes',
  'bouquet',
  'bouquets',
]);

/** Articles devant un nom, comparés accents compris : « dés de jambon » garde « dés ». */
const ARTICLES = new Set(['de', 'du', 'des', 'un', 'une', 'la', 'le', 'les']);

/** Mots qui suivent une mesure (« à soupe », « à café », « de ») ou précèdent un nom. */
const LINKS = new Set(['a', 'soupe', 'cafe', 's', ...ARTICLES]);

/** « d'huile » → « huile » ; rend null pour un mot sans élision. */
function elided(word: string): string | null {
  const match = /^(?:d|l|qu)'(.+)$/i.exec(word);
  return match === null ? null : (match[1] ?? null);
}

/** Retire en tête du nom liaisons, articles et élisions (« de lardons », « d'huile »). */
function nameOf(words: readonly string[]): string {
  const rest = [...words];
  while (rest.length > 0) {
    const word = rest[0] ?? '';
    const tail = elided(word);
    if (tail !== null) {
      rest[0] = tail;
      break;
    }
    if (rest.length > 1 && ARTICLES.has(word.toLowerCase())) rest.shift();
    else break;
  }
  return rest.join(' ');
}

/** Mesures vagues, liaisons et articles en tête : « tranches d'emmental » → « emmental ». */
function withoutMeasure(name: string): string {
  const words = name.split(' ');
  let start = 0;
  while (start < words.length - 1) {
    const word = words[start] ?? '';
    const normalized = normalizeName(word);
    if (VAGUE.has(normalized) || LINKS.has(normalized)) start += 1;
    else if (elided(word) !== null && VAGUE.has(normalizeName(words[start - 1] ?? ''))) {
      return nameOf(words.slice(start));
    } else break;
  }
  return nameOf(words.slice(start));
}

const FRACTIONS: Readonly<Record<string, number>> = { '½': 0.5, '¼': 0.25, '¾': 0.75 };

function number(token: string): number | null {
  const fraction = FRACTIONS[token];
  if (fraction !== undefined) return fraction;
  const ratio = /^(\d+)\/(\d+)$/.exec(token);
  if (ratio !== null) return Number(ratio[1]) / Number(ratio[2]);
  if (!/^\d+(?:[.,]\d+)?$/.test(token)) return null;
  return Number(token.replace(',', '.'));
}

/** « 200g » → 200 et g ; « 1,5l » → 1,5 et l. */
function glued(token: string): { quantity: number; unit: string } | null {
  const match = /^(\d+(?:[.,]\d+)?)([a-zA-Z]+)$/.exec(token);
  if (match === null) return null;
  const quantity = number(match[1] ?? '');
  return quantity === null ? null : { quantity, unit: (match[2] ?? '').toLowerCase() };
}

/**
 * Lit une ligne : quantité et mesure en tête (« 200 g de lardons », « 3 oeufs », « 1 c. à s.
 * d'huile ») ou mesure en fin (« lardons 200 g ») ; sans quantité, le nom seul. Puces et
 * parenthèses sont ignorées. Rend null pour une ligne vide.
 */
export function parseIngredientLine(line: string): ParsedIngredient | null {
  const text = line.trim();
  const cleaned = text
    .replace(/^[-*•·–—]+\s*/, '')
    .replace(/\([^)]*\)/g, ' ')
    .replace(/’/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
  if (cleaned === '') return null;
  const words = cleaned.split(' ');

  let quantity: number | null = null;
  let unit: ParsedIngredient['unit'] = null;
  let vague = false;
  let rest = words;
  let measured: string | null = null;

  const first = words[0] ?? '';
  const stuck = glued(first);
  const lead = number(first);
  if (stuck !== null) {
    quantity = stuck.quantity;
    rest = words.slice(1);
    const measure = MEASURES[stuck.unit];
    if (measure !== undefined) unit = measure;
    else vague = VAGUE.has(normalizeName(stuck.unit));
  } else if (lead !== null && words.length > 1) {
    quantity = lead;
    rest = words.slice(1);
    const next = normalizeName(rest[0] ?? '');
    const measure = MEASURES[next];
    if (measure !== undefined && rest.length > 1) {
      unit = measure;
      rest = rest.slice(1);
    } else if (VAGUE.has(next.split(' ')[0] ?? '') && rest.length > 1) {
      vague = true;
      measured = rest.join(' ');
      rest = rest.slice(1);
    }
  } else if (words.length > 1) {
    const last = words.at(-1) ?? '';
    const before = words.at(-2) ?? '';
    const tail = glued(last);
    const tailUnit = MEASURES[normalizeName(last)];
    const tailNumber = number(before);
    if (tail !== null && MEASURES[tail.unit] !== undefined) {
      quantity = tail.quantity;
      unit = MEASURES[tail.unit] ?? null;
      rest = words.slice(0, -1);
    } else if (tailUnit !== undefined && tailNumber !== null && words.length > 2) {
      quantity = tailNumber;
      unit = tailUnit;
      rest = words.slice(0, -2);
    }
  }

  // Ce qui reste des mesures vagues (« . à s. », « à café ») avant le nom.
  while (vague && rest.length > 1) {
    const word = normalizeName(rest[0] ?? '');
    if (elided(rest[0] ?? '') === null && (word === '' || LINKS.has(word) || VAGUE.has(word))) {
      rest = rest.slice(1);
    } else break;
  }
  const name = nameOf(rest).replace(/^[\s.,;:]+|[\s.,;:]+$/g, '');
  if (normalizeName(name) === '') return null;
  return vague
    ? { text, name, quantity: null, unit: null, measured }
    : { text, name, quantity, unit, measured: null };
}

/** Lignes du texte d'une recette ; « sel, poivre » donne deux lignes, « 1,5 kg » une. */
export function parseIngredientText(text: string): ParsedIngredient[] {
  return text
    .split(/\n|,\s+|;\s*/)
    .map(parseIngredientLine)
    .filter((parsed): parsed is ParsedIngredient => parsed !== null);
}

function exactMatch(
  query: string,
  products: readonly SearchableProduct[],
  catalog: readonly CatalogEntry[],
): IngredientMatch | null {
  const target = submitResult(search({ query, products, catalog }));
  if (target?.kind === 'product') return { kind: 'product', productId: target.product.id };
  if (target?.kind === 'catalog') return { kind: 'catalog', entry: target.entry };
  return null;
}

/**
 * Le produit d'une ligne : celui que le nom désigne exactement (au pluriel près, alias compris),
 * produit de l'utilisateur d'abord, puis entrée du catalogue ; à défaut, marqué approché, celui
 * que désigne le nom sans sa mesure (« tranches d'emmental » → Emmental) ou son début, mot à
 * mot (« lardons fumés » → Lardons) ; à défaut, un produit à créer sous le nom tapé.
 */
export function resolveIngredient(
  parsed: ParsedIngredient,
  products: readonly SearchableProduct[],
  catalog: readonly CatalogEntry[] = CATALOG,
): ResolvedIngredient {
  const whole = parsed.measured === null ? null : exactMatch(parsed.measured, products, catalog);
  if (whole !== null) return { ...parsed, match: whole, approximate: false };
  const exact = exactMatch(parsed.name, products, catalog);
  if (exact !== null) return { ...parsed, match: exact, approximate: false };
  const bare = withoutMeasure(parsed.name);
  const measured = bare === parsed.name ? null : exactMatch(bare, products, catalog);
  if (measured !== null) return { ...parsed, match: measured, approximate: true };
  const words = bare.split(' ');
  for (let length = words.length - 1; length > 0; length -= 1) {
    const prefix = words.slice(0, length).join(' ');
    // Un mot de liaison en fin de préfixe (« pommes de ») ne désigne rien.
    if (LINKS.has(normalizeName(words[length - 1] ?? ''))) continue;
    const match = exactMatch(prefix, products, catalog);
    if (match !== null) return { ...parsed, match, approximate: true };
  }
  return { ...parsed, match: { kind: 'new', name: parsed.name }, approximate: false };
}

/** Texte d'un ingrédient enregistré, que `parseIngredientLine` relit à l'identique. */
export function ingredientText(name: string, quantity: number | null, unit: string | null): string {
  if (quantity === null) return name;
  const amount = String(quantity).replace('.', ',');
  return unit === null ? `${amount} ${name}` : `${amount} ${unit} ${name}`;
}
