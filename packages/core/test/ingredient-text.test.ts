import { describe, expect, it } from 'vitest';
import {
  CATALOG,
  ingredientText,
  parseIngredientLine,
  parseIngredientText,
  resolveIngredient,
  type ParsedIngredient,
  type SearchableProduct,
} from '../src/index';

function parsed(line: string): ParsedIngredient {
  const result = parseIngredientLine(line);
  if (result === null) throw new Error(`Ligne vide : ${line}`);
  return result;
}

function label(line: string, products: SearchableProduct[] = []): string {
  const { match, approximate } = resolveIngredient(parsed(line), products);
  const name =
    match.kind === 'product'
      ? `produit:${match.productId}`
      : match.kind === 'catalog'
        ? `catalogue:${match.entry.name}`
        : `nouveau:${match.name}`;
  return approximate ? `${name}~` : name;
}

function product(id: string, name: string, catalogEntryId: string | null = null) {
  return { id, name, catalogEntryId, archivedAt: null, purchaseCount: 1 };
}

describe('lecture d’une ligne d’ingrédient (EF-4.2)', () => {
  it.each([
    ['200 g de lardons', 'lardons', 200, 'g'],
    ['200g de lardons', 'lardons', 200, 'g'],
    ['Lardons 200 g', 'Lardons', 200, 'g'],
    ['lardons 200g', 'lardons', 200, 'g'],
    ['3 oeufs', 'oeufs', 3, null],
    ['20 cl de crème fraîche', 'crème fraîche', 20, 'cl'],
    ['1,5 kg pommes de terre', 'pommes de terre', 1.5, 'kg'],
    ['- 1 l de lait', 'lait', 1, 'l'],
    ['½ citron', 'citron', 0.5, null],
    ['1/2 citron', 'citron', 0.5, null],
    ['2 pièces oignons', 'oignons', 2, 'pièce'],
    ['6 oeufs (gros)', 'oeufs', 6, null],
    ['du riz', 'riz', null, null],
    ['Farine T55', 'Farine T55', null, null],
    ['Coca 1,5 L', 'Coca', 1.5, 'l'],
  ])('« %s » → %s, %s %s', (line, name, quantity, unit) => {
    expect(parsed(line)).toMatchObject({ name, quantity, unit });
  });

  it.each([
    ['2 gousses d’ail', 'ail'],
    ["1 c. à s. d'huile d'olive", "huile d'olive"],
    ['1 pincée de sel', 'sel'],
    ['4 tranches de jambon', 'jambon'],
  ])('oublie une mesure qu’aucune contenance ne convertit : « %s »', (line, name) => {
    expect(parsed(line)).toMatchObject({ name, quantity: null, unit: null });
  });

  it('sépare les lignes et les virgules suivies d’une espace, pas une virgule décimale', () => {
    expect(parseIngredientText('sel, poivre\n\n1,5 kg farine').map((p) => p.name)).toEqual([
      'sel',
      'poivre',
      'farine',
    ]);
  });

  it('ignore une ligne vide ou faite de ponctuation', () => {
    expect(parseIngredientLine('   ')).toBeNull();
    expect(parseIngredientLine('- ')).toBeNull();
  });
});

describe('produit d’une ligne', () => {
  it('trouve l’entrée du catalogue, au pluriel près et par ses alias', () => {
    expect(label('3 oeufs')).toBe('catalogue:Œufs');
    expect(label('1 oignon')).toBe('catalogue:Oignons');
    expect(label('Coca 1,5 L')).toBe('catalogue:Soda au cola');
  });

  it('préfère le produit de l’utilisateur à l’entrée du catalogue', () => {
    expect(label('200 g de lardons', [product('l', 'Lardons', 'lardons')])).toBe('produit:l');
  });

  it('se contente du début du nom, marqué approché', () => {
    expect(label('200 g de lardons fumés')).toBe('catalogue:Lardons~');
    expect(label('un bouquet de persil')).toBe('catalogue:Persil~');
  });

  it('ne s’arrête pas sur un mot de liaison', () => {
    expect(label('pommes de terre nouvelles')).toBe('catalogue:Pommes de terre~');
  });

  it('garde le nom tapé quand rien ne correspond', () => {
    expect(label('2 tranches de pain de mie maison')).toBe('catalogue:Pain de mie~');
    expect(label('sauce secrète')).toBe('nouveau:sauce secrète');
    expect(label('sauce secrète', [product('e', 'Sauce secrète')])).toBe('produit:e');
  });

  it('trouve la longue traîne du catalogue', () => {
    expect(label("tranches d'emmental")).toBe("catalogue:Tranches d'emmental");
    expect(label("4 tranches d'emmental")).toBe("catalogue:Tranches d'emmental");
    expect(label('2 gousses d’ail')).toBe('catalogue:Ail');
    expect(label('3 tranches de jambon de pays')).toBe('catalogue:Jambon de pays');
  });

  it('relit à l’identique un ingrédient enregistré', () => {
    const products = [product('l', 'Lardons'), product('o', 'Oeufs'), product('s', 'Sel')];
    for (const [name, quantity, unit] of [
      ['Lardons', 200, 'g'],
      ['Oeufs', 3, null],
      ['Sel', null, null],
      ['Lardons', 0.5, 'kg'],
      ['Oeufs', 2, 'pièce'],
    ] as const) {
      const line = resolveIngredient(parsed(ingredientText(name, quantity, unit)), products);
      expect(line).toMatchObject({ quantity, unit, approximate: false });
      expect(line.match).toMatchObject({ kind: 'product' });
    }
  });
});

describe('catalogue entier relu par la saisie des ingrédients', () => {
  const entries = CATALOG.filter((entry) => !entry.deprecated);

  it('chaque nom et alias désigne exactement son entrée', () => {
    const wrong = entries.flatMap((entry) =>
      [entry.name, ...entry.aliases].flatMap((text) => {
        const { match, approximate } = resolveIngredient(parsed(text), []);
        const ok = match.kind === 'catalog' && match.entry.id === entry.id && !approximate;
        return ok ? [] : [`${text} → ${match.kind === 'catalog' ? match.entry.id : match.kind}`];
      }),
    );
    expect(wrong).toEqual([]);
  });

  it.each([
    [null, null],
    [200, 'g'],
    [2, 'pièce'],
    [1.5, 'l'],
  ] as const)('une recette se relit à l’identique (%s %s)', (quantity, unit) => {
    const wrong = entries.flatMap((entry) => {
      const line = parsed(ingredientText(entry.name, quantity, unit));
      const { match, approximate } = resolveIngredient(line, []);
      const ok =
        match.kind === 'catalog' &&
        match.entry.id === entry.id &&
        !approximate &&
        line.quantity === quantity &&
        line.unit === unit;
      return ok ? [] : [entry.name];
    });
    expect(wrong).toEqual([]);
  });
});
