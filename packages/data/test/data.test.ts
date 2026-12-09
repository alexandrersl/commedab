import { CATALOG, DEFAULT_CATEGORIES } from '@commedab/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { createData, type Data } from '../src/data';
import type { Database } from '../src/database';
import { purchaseIdOf } from '../src/ids';
import { readListLines, readProducts, readPurchases } from '../src/reads';
import { localOfStored } from '../src/time';
import { memoryDatabase } from './memory-database';

process.env.TZ = 'Europe/Paris';

const HOUSEHOLD = 'h1';
let db: Database;
let data: Data;
let clock: Date;

function at(iso: string): void {
  clock = new Date(iso);
}

function entry(id: string) {
  const found = CATALOG.find((e) => e.id === id);
  if (found === undefined) throw new Error(id);
  return found;
}

/** Ce que crée le trigger d'inscription (specs techniques 5.6). */
async function signUp(): Promise<void> {
  await db.execute('INSERT INTO household (id, catalog_contribution) VALUES (?, 1)', [HOUSEHOLD]);
  for (const [index, c] of DEFAULT_CATEGORIES.entries()) {
    await db.execute(
      'INSERT INTO category (id, household_id, key, name, position, system_key) VALUES (?, ?, ?, ?, ?, ?)',
      [`c-${c.key}`, HOUSEHOLD, c.key, c.name, index + 1, c.systemKey],
    );
  }
}

async function lines() {
  return readListLines(db);
}

async function purchases() {
  return readPurchases(db);
}

beforeEach(async () => {
  db = memoryDatabase();
  at('2026-10-29T09:00:00Z');
  data = createData(db, { now: () => clock });
  await signUp();
});

describe('produits (EF-2.8, EF-3.7)', () => {
  it('crée un produit depuis le catalogue, dans son rayon, et l’ajoute à la liste', async () => {
    const id = await data.products.createProduct({
      name: 'Lait demi-écrémé',
      entry: entry('lait-demi-ecreme'),
      addToList: true,
    });
    const product = await db.getOptional<Record<string, unknown>>(
      'SELECT * FROM product WHERE id = ?',
      [id],
    );
    expect(product).toMatchObject({
      household_id: HOUSEHOLD,
      name_normalized: 'lait demi ecreme',
      category_id: 'c-cremerie',
      unit_label: 'bouteille',
      pack_size: 6,
      catalog_entry_id: 'lait-demi-ecreme',
      catalog_qty: 1,
      catalog_per_days: 7,
    });
    expect(await lines()).toMatchObject([{ productId: id, quantity: 1, origin: 'manual' }]);
  });

  it('crée un produit inconnu à classer, à la pièce, sans l’ajouter', async () => {
    const id = await data.products.createProduct({ name: ' Chia ', entry: null, addToList: false });
    expect(
      await db.getOptional(
        'SELECT name, category_id, unit_label, pack_size FROM product WHERE id = ?',
        [id],
      ),
    ).toEqual({ name: 'Chia', category_id: null, unit_label: 'pièce', pack_size: 1 });
    expect(await lines()).toEqual([]);
  });

  it('modifie la fiche et recalcule le nom normalisé', async () => {
    const id = await data.products.createProduct({ name: 'Chia', entry: null, addToList: false });
    await data.products.updateProduct(id, {
      name: 'Graines de chia',
      declaredDaysPerUnit: 1.4,
    });
    expect(
      await db.getOptional('SELECT name_normalized, declared_days_per_unit FROM product'),
    ).toEqual({ name_normalized: 'graines de chia', declared_days_per_unit: 1.4 });
    expect(() => data.products.updateProduct(id, { name: '  ' })).toThrow();
  });
});

describe('liste (EF-1.3 à EF-1.5, EF-2.9 à EF-2.11)', () => {
  let milk: string;

  beforeEach(async () => {
    milk = await data.products.createProduct({
      name: 'Lait',
      entry: entry('lait-demi-ecreme'),
      addToList: false,
    });
  });

  it('incrémente la ligne non cochée au lieu d’en créer une seconde', async () => {
    await data.list.addProduct(milk);
    await data.list.acceptSuggestion(milk, 2);
    expect(await lines()).toMatchObject([{ quantity: 3, origin: 'manual' }]);
  });

  it('refuse une suggestion puis l’annule en rendant le refus précédent (EF-2.6)', async () => {
    const declined = async () =>
      (await db.getOptional<{ declined_at: string | null }>('SELECT declined_at FROM product'))
        ?.declined_at;
    expect(await data.list.declineSuggestion(milk)).toBeNull();
    const first = await declined();
    expect(first).not.toBeNull();
    expect(await data.list.declineSuggestion(milk)).toBe(first);
    await data.list.restoreDecline(milk, null);
    expect(await declined()).toBeNull();
  });

  it('réactive un produit archivé ajouté à la liste (EF-3.5)', async () => {
    await data.products.stopBuying(milk);
    await data.list.addProduct(milk);
    expect(await db.getOptional('SELECT archived_at FROM product')).toEqual({ archived_at: null });
  });

  it('reprend un produit archivé sans l’ajouter à la liste, et refuse de le régler avant (EF-3.8)', async () => {
    await data.products.stopBuying(milk);
    await expect(data.products.updateProduct(milk, { packSize: 2 })).rejects.toThrow('archivé');
    await data.products.resumeBuying(milk);
    expect(await db.getOptional('SELECT archived_at FROM product')).toEqual({ archived_at: null });
    expect(await lines()).toEqual([]);
    await data.products.updateProduct(milk, { packSize: 2 });
  });

  it('supprime un produit jamais acheté avec sa ligne et ses ingrédients, puis l’annule (EF-3.9)', async () => {
    const typo = await data.products.createProduct({ name: 'Pome', entry: null, addToList: true });
    const recipe = await data.recipes.saveRecipe({
      name: 'Compote',
      notes: null,
      ingredients: [{ productId: typo, quantity: null, unit: null }],
    });
    const ingredients = () =>
      db.getAll('SELECT id FROM recipe_ingredient WHERE recipe_id = ? AND deleted_at IS NULL', [
        recipe,
      ]);

    at('2026-10-29T10:00:00Z');
    const deleted = await data.products.deleteProduct(typo);
    expect((await readProducts(db)).map((p) => p.name)).not.toContain('Pome');
    expect((await lines()).filter((l) => l.productId === typo)).toEqual([]);
    expect(await ingredients()).toEqual([]);
    await expect(data.list.addProduct(typo)).rejects.toThrow('inconnu');

    await data.products.restoreProduct(deleted);
    expect((await readProducts(db)).map((p) => p.name)).toContain('Pome');
    expect((await lines()).filter((l) => l.productId === typo)).toHaveLength(1);
    expect(await ingredients()).toHaveLength(1);
  });

  it('ne supprime un produit déjà acheté qu’une fois archivé, et cache alors ses achats', async () => {
    const line = await data.list.addProduct(milk);
    await data.list.checkLine(line);
    await expect(data.products.deleteProduct(milk)).rejects.toThrow('non archivé');

    await data.products.stopBuying(milk);
    const deleted = await data.products.deleteProduct(milk);
    expect(await purchases()).toEqual([]);
    expect(await lines()).toEqual([]);

    await data.products.restoreProduct(deleted);
    expect(await purchases()).toHaveLength(1);
    expect(await lines()).toHaveLength(1);
  });

  it('crée l’achat de la coche, le corrige, le supprime au décochage et le recrée', async () => {
    const line = await data.list.acceptSuggestion(milk, 2);
    at('2026-10-29T17:30:00Z');
    await data.list.checkLine(line);
    expect(await purchases()).toEqual([
      {
        id: purchaseIdOf(line),
        productId: milk,
        quantity: 12,
        occurredAt: '2026-10-29T18:30:00',
        fromRecipe: false,
        listLineId: line,
      },
    ]);

    await data.list.setLineQuantity(line, 1);
    expect(await purchases()).toMatchObject([{ quantity: 6 }]);

    await data.list.uncheckLine(line);
    expect(await purchases()).toEqual([]);
    expect(await lines()).toMatchObject([{ id: line, checkedAt: null, quantity: 1 }]);

    await data.list.checkLine(line);
    expect((await purchases()).map((p) => p.id)).toEqual([purchaseIdOf(line)]);
  });

  it('retire une ligne cochée avec son achat', async () => {
    const line = await data.list.addProduct(milk);
    await data.list.checkLine(line);
    await data.list.removeLine(line);
    expect(await purchases()).toEqual([]);
    expect(await lines()).toEqual([]);
  });

  it('fond une ligne décochée dans la ligne ajoutée entre-temps', async () => {
    const first = await data.list.addProduct(milk);
    await data.list.checkLine(first);
    const second = await data.list.addProduct(milk, 2);
    await data.list.uncheckLine(first);
    expect(await lines()).toMatchObject([{ id: second, quantity: 3, checkedAt: null }]);
    expect(await purchases()).toEqual([]);
  });

  it('refuse une quantité de ligne non entière', async () => {
    await expect(data.list.addProduct(milk, 1.5)).rejects.toThrow();
  });
});

describe('recettes sur la liste (EF-4.5, specs techniques 4.6)', () => {
  it('ajoute les manquants, cumule une ligne existante, compte ×2 puis retire', async () => {
    const butter = await data.products.createProduct({
      name: 'Beurre',
      entry: entry('beurre'),
      addToList: false,
    });
    const flour = await data.products.createProduct({
      name: 'Farine',
      entry: entry('farine'),
      addToList: true,
    });
    const recipe = await data.recipes.saveRecipe({
      name: 'Sablés',
      notes: null,
      ingredients: [
        { productId: butter, quantity: 125, unit: 'g' },
        { productId: flour, quantity: 250, unit: 'g' },
      ],
    });

    const listRecipe = await data.list.setRecipeTimes({
      recipeId: recipe,
      listRecipeId: null,
      times: 1,
    });
    expect(await lines()).toMatchObject([
      { productId: flour, quantity: 2, origin: 'manual', recipeId: recipe },
      { productId: butter, quantity: 1, origin: 'recipe', recipeId: recipe },
    ]);

    await data.list.setRecipeTimes({ recipeId: recipe, listRecipeId: listRecipe, times: 3 });
    expect((await lines()).map((l) => l.quantity)).toEqual([2, 2]);

    await data.list.setRecipeTimes({ recipeId: recipe, listRecipeId: listRecipe, times: 0 });
    expect(await lines()).toMatchObject([{ productId: flour, quantity: 1 }]);
    expect(await db.getAll('SELECT * FROM list_recipe WHERE deleted_at IS NULL')).toEqual([]);
  });

  it('modifie les ingrédients sans doublon et garde les retirés en suppression logique', async () => {
    const a = await data.products.createProduct({ name: 'A', entry: null, addToList: false });
    const b = await data.products.createProduct({ name: 'B', entry: null, addToList: false });
    const id = await data.recipes.saveRecipe({
      name: 'R',
      notes: null,
      ingredients: [{ productId: a, quantity: null, unit: null }],
    });
    await data.recipes.saveRecipe({
      id,
      name: 'R',
      notes: 'au four',
      ingredients: [{ productId: b, quantity: 2, unit: null }],
    });
    expect(
      await db.getAll(
        'SELECT product_id, quantity, deleted_at IS NOT NULL AS deleted FROM recipe_ingredient ORDER BY product_id',
      ),
    ).toEqual([
      { product_id: a, quantity: null, deleted: 1 },
      { product_id: b, quantity: 2, deleted: 0 },
    ]);
    await expect(
      data.recipes.saveRecipe({
        name: 'R',
        notes: null,
        ingredients: [
          { productId: a, quantity: null, unit: null },
          { productId: a, quantity: 1, unit: null },
        ],
      }),
    ).rejects.toThrow('double');
  });

  it('crée à l’enregistrement les produits nouveaux de la recette, et rien si elle échoue', async () => {
    const id = await data.recipes.saveRecipe({
      name: 'Croque',
      notes: null,
      ingredients: [
        { create: { name: "Tranches d'emmental", entry: null }, quantity: null, unit: null },
        { create: { name: 'Jambon blanc', entry: entry('jambon-blanc') }, quantity: 2, unit: null },
      ],
    });
    expect(
      await db.getAll(
        `SELECT p.name, p.catalog_entry_id, i.quantity FROM recipe_ingredient i
         JOIN product p ON p.id = i.product_id WHERE i.recipe_id = ? ORDER BY p.name`,
        [id],
      ),
    ).toEqual([
      { name: 'Jambon blanc', catalog_entry_id: 'jambon-blanc', quantity: 2 },
      { name: "Tranches d'emmental", catalog_entry_id: null, quantity: null },
    ]);
    const twice = await data.products.createProduct({ name: 'B', entry: null, addToList: false });
    await expect(
      data.recipes.saveRecipe({
        name: 'R',
        notes: null,
        ingredients: [
          { create: { name: 'Fantôme', entry: null }, quantity: null, unit: null },
          { productId: twice, quantity: null, unit: null },
          { productId: twice, quantity: 1, unit: null },
        ],
      }),
    ).rejects.toThrow('double');
    expect(await db.getOptional("SELECT id FROM product WHERE name = 'Fantôme'")).toBeNull();
  });
});

describe('historique des achats (EF-3.4)', () => {
  it('supprime un achat pour de bon et le restaure à l’identique', async () => {
    const milk = await data.products.createProduct({ name: 'Lait', entry: null, addToList: true });
    const [line] = await lines();
    await data.list.checkLine(line?.id ?? '');
    const before = await purchases();
    const deleted = await data.purchases.deletePurchase(before[0]?.id ?? '');
    expect(await purchases()).toEqual([]);
    if (deleted !== null) await data.purchases.restorePurchase(deleted);
    expect(await purchases()).toEqual(before);
    await data.purchases.editPurchase(before[0]?.id ?? '', {
      quantity: 3,
      occurredAt: new Date('2026-10-20T08:00:00Z'),
    });
    expect(await purchases()).toMatchObject([
      { productId: milk, quantity: 3, occurredAt: '2026-10-20T10:00:00' },
    ]);
  });
});

describe('rayons (EF-5.1, RG-9)', () => {
  it("enregistre l'ordre choisi, les rayons système restant en fin de parcours", async () => {
    const keys = async () =>
      (await db.getAll<{ key: string }>('SELECT key FROM category ORDER BY position')).map(
        (c) => c.key,
      );
    await data.categories.setCategoryOrder(['c-surgeles', 'c-boissons', 'c-hygiene-beaute']);
    expect(await keys()).toEqual([
      'boissons',
      'hygiene-beaute',
      'bebe-animaux',
      'entretien-maison',
      'fruits-legumes',
      'boulangerie',
      'epicerie-salee',
      'epicerie-sucree',
      'surgeles',
      'cremerie',
      'viande-poisson-traiteur',
    ]);
  });
});

describe('compte (EF-5.4, EF-5.5)', () => {
  it('règle la contribution au catalogue', async () => {
    await data.account.setCatalogContribution(false);
    const settings: unknown[] = [];
    const stop = data.account.watch({ onResult: (s) => settings.push(s) });
    await new Promise((resolve) => setTimeout(resolve, 0));
    await data.account.setCatalogContribution(true);
    await new Promise((resolve) => setTimeout(resolve, 0));
    stop();
    expect(settings).toEqual([
      { householdId: HOUSEHOLD, catalogContribution: false },
      { householdId: HOUSEHOLD, catalogContribution: true },
    ]);
  });

  it('confie l’export et la suppression du compte au serveur (5.6)', async () => {
    const calls: string[] = [];
    const remote = createData(db, {
      now: () => clock,
      server: {
        requestExport: async () => void calls.push('export'),
        deleteAccount: async () => void calls.push('delete'),
      },
    });
    await remote.account.requestExport();
    await remote.account.deleteAccount();
    expect(calls).toEqual(['export', 'delete']);
    await expect(data.account.requestExport()).rejects.toThrow();
  });
});

describe('dates', () => {
  it('lit les instants écrits par la synchro comme par l’appareil, en heure locale', () => {
    expect(localOfStored('2026-10-29 14:00:00Z')).toBe('2026-10-29T15:00:00');
    expect(localOfStored('2026-10-24T22:30:00.000Z')).toBe('2026-10-25T00:30:00');
  });
});
