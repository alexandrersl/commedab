import {
  applyRecipe,
  normalizeName,
  packUnits,
  productDraft,
  productState,
  resolvePeriod,
  shoppingSessions,
  type CatalogEntry,
  type LineOrigin,
  type ListLine,
  type ListRecipe,
  type ProductState,
} from '@commedab/core';
import type { Database, SqlContext } from './database';
import { newId, purchaseIdOf } from './ids';
import { toProduct } from './records';
import {
  readCategories,
  readListLines,
  readListRecipes,
  readProducts,
  readPurchases,
  readRecipes,
  readSettings,
  watch,
  type Subscription,
} from './reads';
import type { AppTables } from './schema';
import { local, stored } from './time';

export interface ProductChanges {
  name?: string;
  categoryId?: string | null;
  unitLabel?: string;
  packSize?: number;
  contentsQty?: number | null;
  contentsUnit?: string | null;
  /** Rythme déclaré en jours par unité ; nul rend la main au rythme appris (EF-3.3). */
  declaredDaysPerUnit?: number | null;
}

/** Ingrédient d'une recette : un produit existant, ou un produit créé à l'enregistrement. */
export type IngredientInput = { quantity: number | null; unit: string | null } & (
  { productId: string } | { create: { name: string; entry: CatalogEntry | null } }
);

export interface RecipeInput {
  /** Absent : nouvelle recette. */
  id?: string;
  name: string;
  notes: string | null;
  ingredients: readonly IngredientInput[];
}

/** Achat supprimé, gardé par l'écran le temps du message éphémère qui l'annule (ENF-8). */
export type DeletedPurchase = AppTables['stock_event'];

/** Ce que `deleteProduct` a retiré avec le produit, par identifiant : les dates relues après
 * synchronisation n'ont plus la forme écrite, et ne se comparent pas. */
export interface DeletedProduct {
  productId: string;
  lineIds: string[];
  ingredientIds: string[];
}

const PRODUCT_COLUMNS: Record<keyof ProductChanges, string> = {
  name: 'name',
  categoryId: 'category_id',
  unitLabel: 'unit_label',
  packSize: 'pack_size',
  contentsQty: 'contents_qty',
  contentsUnit: 'contents_unit',
  declaredDaysPerUnit: 'declared_days_per_unit',
};

function checkPacks(packs: number): void {
  if (!Number.isInteger(packs) || packs < 1) {
    throw new Error(`Quantité de ligne invalide : ${packs} (entier ≥ 1 attendu)`);
  }
}

function cleanName(name: string): string {
  const trimmed = name.trim().replace(/\s+/g, ' ');
  if (trimmed === '') throw new Error('Le nom est obligatoire.');
  return trimmed;
}

async function householdId(tx: SqlContext): Promise<string> {
  const row = await tx.getOptional<{ id: string }>('SELECT id FROM household LIMIT 1');
  if (row === null) throw new Error("Le compte n'est pas encore synchronisé.");
  return row.id;
}

async function lineOf(tx: SqlContext, lineId: string): Promise<AppTables['list_line']> {
  const line = await tx.getOptional<AppTables['list_line']>(
    'SELECT * FROM list_line WHERE id = ?',
    [lineId],
  );
  if (line === null) throw new Error(`Ligne inconnue : ${lineId}`);
  return line;
}

function pendingLineOf(tx: SqlContext, productId: string) {
  return tx.getOptional<AppTables['list_line']>(
    `SELECT * FROM list_line
     WHERE product_id = ? AND checked_at IS NULL AND deleted_at IS NULL`,
    [productId],
  );
}

async function productOf(tx: SqlContext, productId: string) {
  const row = await tx.getOptional<AppTables['product']>(
    'SELECT * FROM product WHERE id = ? AND deleted_at IS NULL',
    [productId],
  );
  if (row === null) throw new Error(`Produit inconnu : ${productId}`);
  return toProduct(row);
}

/** Les deux opérations du compte qui passent par le serveur (specs techniques 5.6). */
export interface AccountServer {
  /** Fait envoyer l'export par e-mail ; rend quand la demande est acceptée. */
  requestExport(): Promise<void>;
  /** Supprime le compte et ses données sur le serveur, puis vide la base de l'appareil. */
  deleteAccount(): Promise<void>;
}

const OFFLINE_SERVER: AccountServer = {
  requestExport: () => Promise.reject(new Error('Aucun serveur')),
  deleteAccount: () => Promise.reject(new Error('Aucun serveur')),
};

/** Insère le produit, repris de `entry` s'il y en a une (EF-2.8, EF-3.7) ; rend son identifiant. */
async function insertProduct(
  tx: SqlContext,
  name: string,
  entry: CatalogEntry | null,
  at: string,
): Promise<string> {
  const draft = productDraft(name, entry);
  const category =
    draft.categoryKey === null
      ? null
      : await tx.getOptional<{ id: string }>('SELECT id FROM category WHERE key = ?', [
          draft.categoryKey,
        ]);
  const id = newId();
  await tx.execute(
    `INSERT INTO product
       (id, household_id, name, name_normalized, category_id, unit_label, pack_size,
        contents_qty, contents_unit, catalog_entry_id, catalog_version, catalog_qty,
        catalog_per_days, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      await householdId(tx),
      draft.name,
      draft.nameNormalized,
      category?.id ?? null,
      draft.unitLabel,
      draft.packSize,
      draft.contentsQty,
      draft.contentsUnit,
      draft.catalogEntryId,
      draft.catalogVersion,
      draft.catalogQty,
      draft.catalogPerDays,
      at,
      at,
    ],
  );
  return id;
}

async function checkNotArchived(tx: SqlContext, productId: string): Promise<void> {
  const row = await tx.getOptional<{ archived_at: string | null }>(
    'SELECT archived_at FROM product WHERE id = ? AND deleted_at IS NULL',
    [productId],
  );
  if (row === null) throw new Error(`Produit inconnu : ${productId}`);
  if (row.archived_at !== null) {
    throw new Error(`Produit archivé, réglages en lecture seule : ${productId}`);
  }
}

/**
 * Couche d'accès aux données (specs techniques 6.2) : un dépôt par entité, chacun avec ses
 * requêtes réactives et ses commandes. Chaque commande s'exécute dans une transaction et tire
 * tout calcul de `core`.
 */
export function createData(
  db: Database,
  {
    now = () => new Date(),
    server = OFFLINE_SERVER,
  }: { now?: () => Date; server?: AccountServer } = {},
) {
  /** Met le produit sur la liste : incrémente sa ligne non cochée ou en crée une (EF-2.9, EF-2.10). */
  async function addToList(
    tx: SqlContext,
    productId: string,
    packs: number,
    origin: LineOrigin,
    at: string,
  ): Promise<string> {
    checkPacks(packs);
    await productOf(tx, productId);
    await tx.execute(
      'UPDATE product SET archived_at = NULL, updated_at = ? WHERE id = ? AND archived_at IS NOT NULL',
      [at, productId],
    );
    const pending = await pendingLineOf(tx, productId);
    if (pending !== null) {
      await tx.execute('UPDATE list_line SET quantity = ?, updated_at = ? WHERE id = ?', [
        (pending.quantity ?? 0) + packs,
        at,
        pending.id,
      ]);
      return pending.id;
    }
    const id = newId();
    await tx.execute(
      `INSERT INTO list_line (id, household_id, product_id, quantity, origin, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [id, await householdId(tx), productId, packs, origin, at, at],
    );
    return id;
  }

  async function setPurchaseOfLine(tx: SqlContext, line: AppTables['list_line'], at: string) {
    const product = await productOf(tx, line.product_id ?? '');
    const quantity = packUnits(product, line.quantity ?? 0);
    const id = purchaseIdOf(line.id);
    const existing = await tx.getOptional('SELECT id FROM stock_event WHERE id = ?', [id]);
    if (existing === null) {
      await tx.execute(
        `INSERT INTO stock_event
           (id, household_id, product_id, type, quantity, occurred_at, list_line_id, created_at, updated_at)
         VALUES (?, ?, ?, 'purchased', ?, ?, ?, ?, ?)`,
        [id, line.household_id, line.product_id, quantity, line.checked_at, line.id, at, at],
      );
    } else {
      await tx.execute('UPDATE stock_event SET quantity = ?, updated_at = ? WHERE id = ?', [
        quantity,
        at,
        id,
      ]);
    }
  }

  async function removeLineIn(tx: SqlContext, line: AppTables['list_line'], at: string) {
    await tx.execute('UPDATE list_line SET deleted_at = ?, updated_at = ? WHERE id = ?', [
      at,
      at,
      line.id,
    ]);
    if (line.checked_at !== null) {
      await tx.execute('DELETE FROM stock_event WHERE id = ?', [purchaseIdOf(line.id)]);
    }
  }

  const list = {
    /** Lignes non retirées et recettes de la liste, que `listView` met en forme (4.7). */
    watch(subscription: Subscription<{ lines: ListLine[]; recipes: ListRecipe[] }>) {
      return watch(
        db,
        ['list_line', 'list_recipe'],
        async (tx) => ({ lines: await readListLines(tx), recipes: await readListRecipes(tx) }),
        subscription,
      );
    },

    /** Ajout autre qu'une suggestion ou une recette : ancre le stock à zéro (4.4). */
    addProduct(productId: string, packs = 1): Promise<string> {
      return db.writeTransaction((tx) => addToList(tx, productId, packs, 'manual', stored(now())));
    },

    acceptSuggestion(productId: string, packs: number): Promise<string> {
      return db.writeTransaction((tx) =>
        addToList(tx, productId, packs, 'suggestion', stored(now())),
      );
    },

    /**
     * La croix d'une suggestion : « j'en ai encore » (EF-2.6, 4.4). Rend la date du refus
     * précédent, de quoi l'annuler par `restoreDecline`.
     */
    declineSuggestion(productId: string): Promise<string | null> {
      const at = stored(now());
      return db.writeTransaction(async (tx) => {
        const row = await tx.getOptional<{ declined_at: string | null }>(
          'SELECT declined_at FROM product WHERE id = ?',
          [productId],
        );
        if (row === null) throw new Error(`Produit inconnu : ${productId}`);
        await tx.execute('UPDATE product SET declined_at = ?, updated_at = ? WHERE id = ?', [
          at,
          at,
          productId,
        ]);
        return row.declined_at;
      });
    },

    restoreDecline(productId: string, previous: string | null): Promise<void> {
      return db.writeTransaction(async (tx) => {
        await tx.execute('UPDATE product SET declined_at = ?, updated_at = ? WHERE id = ?', [
          previous,
          stored(now()),
          productId,
        ]);
      });
    },

    /** Coche la ligne et crée son achat, daté de la coche (EF-1.3, 5.5). */
    checkLine(lineId: string): Promise<void> {
      return db.writeTransaction(async (tx) => {
        const line = await lineOf(tx, lineId);
        if (line.checked_at !== null || line.deleted_at !== null) return;
        const at = stored(now());
        await tx.execute('UPDATE list_line SET checked_at = ?, updated_at = ? WHERE id = ?', [
          at,
          at,
          lineId,
        ]);
        await setPurchaseOfLine(tx, { ...line, checked_at: at }, at);
      });
    },

    /**
     * Décoche la ligne et supprime son achat (EF-1.3). Si le produit a été remis sur la liste
     * entre-temps, la ligne décochée se fond dans la nouvelle : un produit n'a jamais deux lignes
     * non cochées (EF-2.9).
     */
    uncheckLine(lineId: string): Promise<void> {
      return db.writeTransaction(async (tx) => {
        const line = await lineOf(tx, lineId);
        if (line.checked_at === null || line.deleted_at !== null) return;
        const at = stored(now());
        await tx.execute('DELETE FROM stock_event WHERE id = ?', [purchaseIdOf(lineId)]);
        const pending = await pendingLineOf(tx, line.product_id ?? '');
        if (pending === null) {
          await tx.execute('UPDATE list_line SET checked_at = NULL, updated_at = ? WHERE id = ?', [
            at,
            lineId,
          ]);
          return;
        }
        await tx.execute('UPDATE list_line SET quantity = ?, updated_at = ? WHERE id = ?', [
          (pending.quantity ?? 0) + (line.quantity ?? 0),
          at,
          pending.id,
        ]);
        await tx.execute(
          'UPDATE list_line SET checked_at = NULL, deleted_at = ?, updated_at = ? WHERE id = ?',
          [at, at, lineId],
        );
      });
    },

    /** Change la quantité ; sur une ligne cochée, celle de son achat (EF-1.4). 0 retire la ligne. */
    setLineQuantity(lineId: string, packs: number): Promise<void> {
      return db.writeTransaction(async (tx) => {
        const line = await lineOf(tx, lineId);
        const at = stored(now());
        if (packs === 0) return removeLineIn(tx, line, at);
        checkPacks(packs);
        await tx.execute('UPDATE list_line SET quantity = ?, updated_at = ? WHERE id = ?', [
          packs,
          at,
          lineId,
        ]);
        if (line.checked_at !== null) await setPurchaseOfLine(tx, { ...line, quantity: packs }, at);
      });
    },

    /** Retire la ligne ; cochée, son achat est supprimé (EF-1.5). */
    removeLine(lineId: string): Promise<void> {
      return db.writeTransaction(async (tx) =>
        removeLineIn(tx, await lineOf(tx, lineId), stored(now())),
      );
    },

    /**
     * Compte la recette `times` fois sur la liste (EF-4.5, 4.6). `listRecipeId` : la recette de
     * la liste affichée en pastille, nulle si elle n'y est pas. 0 la retire. Rend l'identifiant
     * de la recette de la liste, nul une fois retirée.
     */
    setRecipeTimes(input: {
      recipeId: string;
      listRecipeId: string | null;
      times: number;
    }): Promise<string | null> {
      return db.writeTransaction(async (tx) => {
        const at = now();
        const atStored = stored(at);
        const recipe = (await readRecipes(tx)).find((r) => r.id === input.recipeId);
        if (recipe === undefined) throw new Error(`Recette inconnue : ${input.recipeId}`);
        const listRecipe =
          input.listRecipeId === null
            ? undefined
            : (await readListRecipes(tx)).find((r) => r.id === input.listRecipeId);
        const from = listRecipe?.times ?? 0;

        const products = new Map((await readProducts(tx)).map((p) => [p.id, p]));
        const purchases = await readPurchases(tx);
        const lines = await readListLines(tx);
        const { days } = resolvePeriod(shoppingSessions(purchases.map((p) => p.occurredAt)));
        const states = new Map<string, ProductState>();
        for (const { productId } of recipe.ingredients) {
          const product = products.get(productId);
          if (product === undefined) continue;
          states.set(
            productId,
            productState(
              product,
              purchases.filter((p) => p.productId === productId),
              lines.filter((l) => l.productId === productId),
              local(at),
              days,
            ),
          );
        }
        const pending = lines.filter((line) => line.checkedAt === null);
        const changes = applyRecipe({
          recipe,
          from,
          to: input.times,
          products,
          states,
          listLines: pending,
        });

        for (const change of changes) {
          const line = pending.find((l) => l.productId === change.productId);
          if (line === undefined) {
            const id = newId();
            await tx.execute(
              `INSERT INTO list_line
                 (id, household_id, product_id, quantity, origin, recipe_id, created_at, updated_at)
               VALUES (?, ?, ?, ?, 'recipe', ?, ?, ?)`,
              [
                id,
                await householdId(tx),
                change.productId,
                change.quantity,
                recipe.id,
                atStored,
                atStored,
              ],
            );
          } else if (change.quantity === 0) {
            await tx.execute('UPDATE list_line SET deleted_at = ?, updated_at = ? WHERE id = ?', [
              atStored,
              atStored,
              line.id,
            ]);
          } else {
            await tx.execute(
              `UPDATE list_line SET quantity = ?, recipe_id = coalesce(recipe_id, ?), updated_at = ?
               WHERE id = ?`,
              [
                change.quantity,
                change.quantity > line.quantity ? recipe.id : null,
                atStored,
                line.id,
              ],
            );
          }
        }

        if (listRecipe === undefined) {
          if (input.times === 0) return null;
          const id = newId();
          await tx.execute(
            `INSERT INTO list_recipe (id, household_id, recipe_id, times, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?)`,
            [id, await householdId(tx), recipe.id, input.times, atStored, atStored],
          );
          return id;
        }
        if (input.times === 0) {
          await tx.execute('UPDATE list_recipe SET deleted_at = ?, updated_at = ? WHERE id = ?', [
            atStored,
            atStored,
            listRecipe.id,
          ]);
          return null;
        }
        await tx.execute('UPDATE list_recipe SET times = ?, updated_at = ? WHERE id = ?', [
          input.times,
          atStored,
          listRecipe.id,
        ]);
        return listRecipe.id;
      });
    },
  };

  const products = {
    watch(subscription: Subscription<Awaited<ReturnType<typeof readProducts>>>) {
      return watch(db, ['product'], readProducts, subscription);
    },

    /**
     * Crée le produit, repris de `entry` s'il y en a une (EF-2.8, EF-3.7), et l'ajoute à la
     * liste si `addToList` ; rend son identifiant.
     */
    createProduct(input: {
      name: string;
      entry: CatalogEntry | null;
      addToList: boolean;
    }): Promise<string> {
      return db.writeTransaction(async (tx) => {
        const at = stored(now());
        const id = await insertProduct(tx, input.name, input.entry, at);
        if (input.addToList) await addToList(tx, id, 1, 'manual', at);
        return id;
      });
    },

    /** Modifie la fiche (EF-3.3, EF-3.6) ; seul le nom est obligatoire. Refusé sur un produit archivé (EF-3.5). */
    updateProduct(productId: string, changes: ProductChanges): Promise<void> {
      const clean: ProductChanges = { ...changes };
      if (clean.name !== undefined) clean.name = cleanName(clean.name);
      if (clean.packSize !== undefined && !(clean.packSize > 0)) {
        throw new Error(`Taille de pack invalide : ${clean.packSize}`);
      }
      const keys = Object.keys(clean) as (keyof ProductChanges)[];
      if (keys.length === 0) return Promise.resolve();
      const columns = keys.map((key) => `${PRODUCT_COLUMNS[key]} = ?`);
      const values = keys.map((key) => clean[key]);
      if (clean.name !== undefined) {
        columns.push('name_normalized = ?');
        values.push(normalizeName(clean.name));
      }
      return db.writeTransaction(async (tx) => {
        await checkNotArchived(tx, productId);
        await tx.execute(`UPDATE product SET ${columns.join(', ')}, updated_at = ? WHERE id = ?`, [
          ...values,
          stored(now()),
          productId,
        ]);
      });
    },

    /** « Je n'en achète plus » : archive le produit (EF-3.5). */
    stopBuying(productId: string): Promise<void> {
      const at = stored(now());
      return db.writeTransaction(async (tx) => {
        await tx.execute('UPDATE product SET archived_at = ?, updated_at = ? WHERE id = ?', [
          at,
          at,
          productId,
        ]);
      });
    },

    /**
     * Supprime un produit jamais acheté, ou archivé (EF-3.9), avec ses lignes de liste et sa
     * place dans les recettes ; ses achats restent en base, sans plus être lus. Rend ce qui a
     * été retiré, de quoi l'annuler par `restoreProduct`.
     */
    deleteProduct(productId: string): Promise<DeletedProduct> {
      const at = stored(now());
      return db.writeTransaction(async (tx) => {
        const product = await productOf(tx, productId);
        const bought = await tx.getOptional('SELECT id FROM stock_event WHERE product_id = ?', [
          productId,
        ]);
        if (bought !== null && product.archivedAt === null) {
          throw new Error(`Produit acheté et non archivé : ${productId}`);
        }
        const idsOf = (table: string) =>
          tx
            .getAll<{ id: string }>(
              `SELECT id FROM ${table} WHERE product_id = ? AND deleted_at IS NULL`,
              [productId],
            )
            .then((rows) => rows.map((row) => row.id));
        const deleted = {
          productId,
          lineIds: await idsOf('list_line'),
          ingredientIds: await idsOf('recipe_ingredient'),
        };
        await tx.execute('UPDATE product SET deleted_at = ?, updated_at = ? WHERE id = ?', [
          at,
          at,
          productId,
        ]);
        for (const [table, ids] of [
          ['list_line', deleted.lineIds],
          ['recipe_ingredient', deleted.ingredientIds],
        ] as const) {
          for (const id of ids) {
            await tx.execute(`UPDATE ${table} SET deleted_at = ?, updated_at = ? WHERE id = ?`, [
              at,
              at,
              id,
            ]);
          }
        }
        return deleted;
      });
    },

    /** Annule `deleteProduct` : le produit revient, avec ce que sa suppression avait retiré. */
    restoreProduct(deleted: DeletedProduct): Promise<void> {
      const at = stored(now());
      return db.writeTransaction(async (tx) => {
        await tx.execute('UPDATE product SET deleted_at = NULL, updated_at = ? WHERE id = ?', [
          at,
          deleted.productId,
        ]);
        for (const [table, ids] of [
          ['list_line', deleted.lineIds],
          ['recipe_ingredient', deleted.ingredientIds],
        ] as const) {
          for (const id of ids) {
            await tx.execute(`UPDATE ${table} SET deleted_at = NULL, updated_at = ? WHERE id = ?`, [
              at,
              id,
            ]);
          }
        }
      });
    },

    /** « Reprendre » : réactive le produit, sans l'ajouter à la liste (EF-3.8). */
    resumeBuying(productId: string): Promise<void> {
      const at = stored(now());
      return db.writeTransaction(async (tx) => {
        await tx.execute(
          'UPDATE product SET archived_at = NULL, updated_at = ? WHERE id = ? AND archived_at IS NOT NULL',
          [at, productId],
        );
      });
    },
  };

  const purchases = {
    watch(subscription: Subscription<Awaited<ReturnType<typeof readPurchases>>>) {
      return watch(db, ['stock_event', 'list_line'], (tx) => readPurchases(tx), subscription);
    },

    /** Corrige un achat depuis l'historique (EF-3.4). */
    editPurchase(
      purchaseId: string,
      changes: { quantity?: number; occurredAt?: Date },
    ): Promise<void> {
      if (changes.quantity !== undefined && !(changes.quantity >= 0)) {
        throw new Error(`Quantité d'achat invalide : ${changes.quantity}`);
      }
      return db.writeTransaction(async (tx) => {
        const at = stored(now());
        if (changes.quantity !== undefined) {
          await tx.execute('UPDATE stock_event SET quantity = ?, updated_at = ? WHERE id = ?', [
            changes.quantity,
            at,
            purchaseId,
          ]);
        }
        if (changes.occurredAt !== undefined) {
          await tx.execute('UPDATE stock_event SET occurred_at = ?, updated_at = ? WHERE id = ?', [
            stored(changes.occurredAt),
            at,
            purchaseId,
          ]);
        }
      });
    },

    /** Supprime l'achat pour de bon (3.2) ; rend de quoi l'annuler par `restorePurchase`. */
    deletePurchase(purchaseId: string): Promise<DeletedPurchase | null> {
      return db.writeTransaction(async (tx) => {
        const row = await tx.getOptional<DeletedPurchase>(
          'SELECT * FROM stock_event WHERE id = ?',
          [purchaseId],
        );
        await tx.execute('DELETE FROM stock_event WHERE id = ?', [purchaseId]);
        return row;
      });
    },

    restorePurchase(row: DeletedPurchase): Promise<void> {
      return db.writeTransaction(async (tx) => {
        await tx.execute(
          `INSERT INTO stock_event
             (id, household_id, product_id, type, quantity, occurred_at, list_line_id, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            row.id,
            row.household_id,
            row.product_id,
            row.type,
            row.quantity,
            row.occurred_at,
            row.list_line_id,
            row.created_at,
            stored(now()),
          ],
        );
      });
    },
  };

  const recipes = {
    watch(subscription: Subscription<Awaited<ReturnType<typeof readRecipes>>>) {
      return watch(db, ['recipe', 'recipe_ingredient'], readRecipes, subscription);
    },

    /** Crée ou modifie une recette et ses ingrédients (EF-4.2) ; rend son identifiant. */
    saveRecipe(input: RecipeInput): Promise<string> {
      const name = cleanName(input.name);
      return db.writeTransaction(async (tx) => {
        const at = stored(now());
        const household = await householdId(tx);
        // Les produits nouveaux ne naissent qu'ici : « Annuler » n'en laisse aucun derrière lui.
        const ingredients: { productId: string; quantity: number | null; unit: string | null }[] =
          [];
        for (const ingredient of input.ingredients) {
          const productId =
            'productId' in ingredient
              ? ingredient.productId
              : await insertProduct(tx, ingredient.create.name, ingredient.create.entry, at);
          ingredients.push({ productId, quantity: ingredient.quantity, unit: ingredient.unit });
        }
        const seen = new Set<string>();
        for (const { productId } of ingredients) {
          if (seen.has(productId)) throw new Error(`Ingrédient en double : ${productId}`);
          seen.add(productId);
        }
        const id = input.id ?? newId();
        if (input.id === undefined) {
          await tx.execute(
            `INSERT INTO recipe (id, household_id, name, notes, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?)`,
            [id, household, name, input.notes, at, at],
          );
        } else {
          await tx.execute('UPDATE recipe SET name = ?, notes = ?, updated_at = ? WHERE id = ?', [
            name,
            input.notes,
            at,
            id,
          ]);
        }
        const current = await tx.getAll<AppTables['recipe_ingredient']>(
          'SELECT * FROM recipe_ingredient WHERE recipe_id = ? AND deleted_at IS NULL',
          [id],
        );
        for (const row of current) {
          if (!seen.has(row.product_id ?? '')) {
            await tx.execute(
              'UPDATE recipe_ingredient SET deleted_at = ?, updated_at = ? WHERE id = ?',
              [at, at, row.id],
            );
          }
        }
        for (const ingredient of ingredients) {
          const row = current.find((r) => r.product_id === ingredient.productId);
          if (row === undefined) {
            await tx.execute(
              `INSERT INTO recipe_ingredient
                 (id, household_id, recipe_id, product_id, quantity, unit, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
              [
                newId(),
                household,
                id,
                ingredient.productId,
                ingredient.quantity,
                ingredient.unit,
                at,
                at,
              ],
            );
          } else if (row.quantity !== ingredient.quantity || row.unit !== ingredient.unit) {
            await tx.execute(
              'UPDATE recipe_ingredient SET quantity = ?, unit = ?, updated_at = ? WHERE id = ?',
              [ingredient.quantity, ingredient.unit, at, row.id],
            );
          }
        }
        return id;
      });
    },

    /** Supprime la recette, après confirmation à l'écran ; ses lignes restent sur la liste (EF-4.6). */
    deleteRecipe(recipeId: string): Promise<void> {
      const at = stored(now());
      return db.writeTransaction(async (tx) => {
        await tx.execute('UPDATE recipe SET deleted_at = ?, updated_at = ? WHERE id = ?', [
          at,
          at,
          recipeId,
        ]);
      });
    },
  };

  const categories = {
    watch(subscription: Subscription<Awaited<ReturnType<typeof readCategories>>>) {
      return watch(db, ['category'], readCategories, subscription);
    },

    /**
     * Enregistre l'ordre des rayons choisi à l'écran. Les rayons système restent en fin de
     * parcours, ordonnés entre eux (EF-5.1, RG-9) ; un rayon absent de `categoryIds` garde sa
     * place relative, après ceux de son groupe qui sont cités.
     */
    setCategoryOrder(categoryIds: readonly string[]): Promise<void> {
      return db.writeTransaction(async (tx) => {
        const all = await readCategories(tx);
        const rank = (id: string) => {
          const index = categoryIds.indexOf(id);
          return index === -1 ? categoryIds.length : index;
        };
        const ordered = [...all].sort(
          (a, b) =>
            Number(a.systemKey !== null) - Number(b.systemKey !== null) ||
            rank(a.id) - rank(b.id) ||
            a.position - b.position,
        );
        const at = stored(now());
        for (const [index, category] of ordered.entries()) {
          if (category.position !== index + 1) {
            await tx.execute('UPDATE category SET position = ?, updated_at = ? WHERE id = ?', [
              index + 1,
              at,
              category.id,
            ]);
          }
        }
      });
    },
  };

  const account = {
    watch(subscription: Subscription<Awaited<ReturnType<typeof readSettings>>>) {
      return watch(db, ['household'], readSettings, subscription);
    },

    /** « Aider à améliorer le catalogue » (EF-5.4). */
    setCatalogContribution(enabled: boolean): Promise<void> {
      return db.writeTransaction(async (tx) => {
        await tx.execute(
          'UPDATE household SET catalog_contribution = ?, updated_at = ? WHERE id = ?',
          [enabled ? 1 : 0, stored(now()), await householdId(tx)],
        );
      });
    },

    /** « Exporter mes données » : envoyé par e-mail par le serveur (EF-5.5, 5.6). */
    requestExport(): Promise<void> {
      return server.requestExport();
    },

    /** « Supprimer mon compte », après confirmation (EF-5.6). */
    deleteAccount(): Promise<void> {
      return server.deleteAccount();
    },
  };

  return { list, products, purchases, recipes, categories, account };
}

export type Data = ReturnType<typeof createData>;
