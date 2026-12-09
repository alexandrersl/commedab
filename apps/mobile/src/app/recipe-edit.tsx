import {
  ingredientText,
  normalizeName,
  parseIngredientLine,
  parseIngredientText,
  resolveIngredient,
  type IngredientMatch,
  type ResolvedIngredient,
  type SearchableProduct,
} from '@commedab/core';
import type { IngredientInput, RecipeRecord } from '@commedab/data';
import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';
import { Platform, View } from 'react-native';
import { Button } from '../components/button';
import { Divider, ListRow, RowGroup } from '../components/list-row';
import { Screen } from '../components/screen';
import { ScreenHeader } from '../components/screen-header';
import { EmptyState, OfflineBanner, SkeletonRows } from '../components/states';
import { Text } from '../components/text';
import { TextInput } from '../components/text-input';
import { useToast } from '../components/toast';
import { capitalize, ingredientQuantity } from '../copy/words';
import { useEngine, type Engine } from '../data/engine';
import { useData, useSyncStatus } from '../data/provider';
import { IngredientPanel } from '../screens/recipes/ingredient-panel';
import type { IngredientPick } from '../screens/recipes/ingredient-search';
import { useWrite } from '../data/use-write';
import { holdReload } from '../pwa/unsaved';

function back() {
  if (router.canGoBack()) router.back();
  else router.replace('/recipes');
}

/**
 * Création et modification d'une recette (EF-4.2) : « Modifier » ouvre ce même écran
 * préchargé. Le formulaire ne se monte qu'une fois la recette lue : ouvert avant (page
 * rechargée sur cet écran), il partirait vide et l'enregistrer écraserait la recette.
 */
export default function RecipeEdit() {
  const params = useLocalSearchParams<{ id?: string; name?: string; toList?: string }>();
  const { id } = params;
  const engine = useEngine();
  const existing = id === undefined ? undefined : engine.recipeById.get(id);

  if (id !== undefined && existing === undefined) {
    return (
      <Screen>
        <ScreenHeader
          form="modal"
          title="Modifier la recette"
          leftAction={{ label: 'Annuler', onPress: back }}
        />
        {engine.loading ? (
          <SkeletonRows header={false} />
        ) : (
          <EmptyState
            title="Cette recette n'existe plus"
            body="Elle a peut-être été supprimée depuis un autre appareil."
            action={{ label: 'Retour aux recettes', onPress: back }}
          />
        )}
      </Screen>
    );
  }
  return (
    <RecipeForm
      key={id ?? 'new'}
      existing={existing}
      initialName={params.name}
      toList={params.toList !== undefined}
    />
  );
}

/** Ligne du champ des ingrédients, avec le produit retenu (EF-4.2). */
interface Line extends ResolvedIngredient {
  /** Clé de correction : le nom normalisé, stable quand on insère une ligne au-dessus. */
  key: string;
  /** Une ligne plus haut désigne déjà ce produit : elle seule compte. */
  repeated: boolean;
}

function matchKey(match: IngredientMatch): string {
  if (match.kind === 'product') return `product:${match.productId}`;
  if (match.kind === 'catalog') return `catalog:${match.entry.id}`;
  return `new:${normalizeName(match.name)}`;
}

/**
 * Le texte d'une recette enregistrée, une ligne par ingrédient, et pour chaque ligne son produit :
 * la relecture n'a pas à le retrouver par son nom, qui peut contenir une quantité.
 */
function draftOf(
  recipe: RecipeRecord | undefined,
  engine: Engine,
): { text: string; fixes: ReadonlyMap<string, IngredientMatch> } {
  const lines: string[] = [];
  const fixes = new Map<string, IngredientMatch>();
  for (const ingredient of recipe?.ingredients ?? []) {
    const product = engine.productById.get(ingredient.productId);
    if (product === undefined) continue;
    const line = ingredientText(product.name, ingredient.quantity, ingredient.unit);
    const parsed = parseIngredientLine(line);
    if (parsed === null) continue;
    lines.push(line);
    fixes.set(normalizeName(parsed.name), { kind: 'product', productId: product.id });
  }
  return { text: lines.join('\n'), fixes };
}

/**
 * Le nom et un ingrédient au moins sont obligatoires ; « Annuler » ne garde rien,
 * « Enregistrer » attend une modification. Les ingrédients s'écrivent un par ligne (« 200 g de
 * lardons ») ; chacun montre en dessous le produit retenu, qu'un tap corrige, et un produit
 * nouveau n'est créé qu'à l'enregistrement. Ouvert depuis le panneau Ajouter (`initialName`,
 * `toList`), l'écran reprend le nom tapé, place le curseur dans les ingrédients, et la recette
 * enregistrée part sur la liste.
 */
function RecipeForm({
  existing,
  initialName,
  toList,
}: {
  existing: RecipeRecord | undefined;
  initialName: string | undefined;
  toList: boolean;
}) {
  const toast = useToast();
  const engine = useEngine();
  const data = useData();
  const write = useWrite();
  const { online } = useSyncStatus();
  const [name, setName] = useState(existing?.name ?? initialName ?? '');
  const [notes, setNotes] = useState(existing?.notes ?? '');
  const [draft] = useState(() => draftOf(existing, engine));
  const [text, setText] = useState(draft.text);
  const [fixes, setFixes] = useState(draft.fixes);
  const [nameError, setNameError] = useState<string | null>(null);
  const [ingredientsError, setIngredientsError] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const [fixing, setFixing] = useState<Line | null>(null);
  const [noting, setNoting] = useState(notes !== '');
  const [initial] = useState(() => JSON.stringify([name, notes, text]));
  const changed = JSON.stringify([name, notes, text]) !== initial || fixes !== draft.fixes;
  // Une mise à jour de l'app ne recharge pas la page sous une recette en cours de saisie.
  useEffect(() => (changed ? holdReload() : undefined), [changed]);
  const [saving, setSaving] = useState(false);

  const searchable: SearchableProduct[] = useMemo(
    () =>
      engine.products.map((p) => ({
        id: p.id,
        name: p.name,
        catalogEntryId: p.catalogEntryId,
        archivedAt: p.archivedAt,
        purchaseCount: engine.purchaseCount(p.id),
      })),
    [engine],
  );
  const lines = useMemo((): Line[] => {
    const seen = new Set<string>();
    return parseIngredientText(text).map((parsed) => {
      const key = normalizeName(parsed.name);
      const fix = fixes.get(key);
      const resolved =
        fix === undefined
          ? resolveIngredient(parsed, searchable)
          : { ...parsed, match: fix, approximate: false };
      const target = matchKey(resolved.match);
      const repeated = seen.has(target);
      seen.add(target);
      return { ...resolved, key, repeated };
    });
  }, [text, fixes, searchable]);
  const kept = lines.filter((line) => !line.repeated);
  const lineCount = text.split('\n').length;
  const added = useMemo(
    () =>
      new Set(
        kept.flatMap((line) => (line.match.kind === 'product' ? [line.match.productId] : [])),
      ),
    [kept],
  );

  const appendLine = (line: string) =>
    setText((current) =>
      current.trim() === '' ? line : `${current.replace(/\s+$/, '')}\n${line}`,
    );

  const pickToAppend = (choice: IngredientPick): Promise<boolean> => {
    if (choice.kind === 'product') {
      const product = engine.productById.get(choice.productId);
      if (product !== undefined) appendLine(product.name);
    } else appendLine(choice.kind === 'catalog' ? choice.entry.name : choice.name);
    return Promise.resolve(true);
  };

  const pickToFix = (choice: IngredientPick): Promise<boolean> => {
    if (fixing !== null) {
      const match: IngredientMatch =
        choice.kind === 'product'
          ? { kind: 'product', productId: choice.productId }
          : choice.kind === 'catalog'
            ? { kind: 'catalog', entry: choice.entry }
            : choice.entry === null
              ? { kind: 'new', name: choice.name }
              : { kind: 'catalog', entry: choice.entry };
      const key = fixing.key;
      setFixes((map) => new Map(map).set(key, match));
    }
    setFixing(null);
    return Promise.resolve(true);
  };

  const save = async () => {
    if (name.trim() === '') {
      setNameError('Donne un nom à ta recette');
      return;
    }
    if (kept.length === 0) {
      setIngredientsError(true);
      return;
    }
    setSaving(true);
    const input = {
      ...(existing === undefined ? {} : { id: existing.id }),
      name,
      notes: notes.trim() === '' ? null : notes.trim(),
      ingredients: kept.map(({ match, quantity, unit }): IngredientInput => {
        if (match.kind === 'product') return { productId: match.productId, quantity, unit };
        const create =
          match.kind === 'catalog'
            ? { name: match.entry.name, entry: match.entry }
            : { name: capitalize(match.name), entry: null };
        return { create, quantity, unit };
      }),
    };
    const ok = await write(async () => {
      const recipeId = await data.recipes.saveRecipe(input);
      if (toList) await data.list.setRecipeTimes({ recipeId, listRecipeId: null, times: 1 });
    });
    setSaving(false);
    if (!ok) return;
    if (toList) toast.show({ message: `${name.trim()} est sur ta liste` });
    back();
  };

  return (
    <View className="flex-1">
      <Screen>
        <ScreenHeader
          form="modal"
          title={existing === undefined ? 'Nouvelle recette' : 'Modifier la recette'}
          leftAction={{ label: 'Annuler', onPress: back }}
          actions={[
            { label: 'Enregistrer', onPress: () => void save(), disabled: saving || !changed },
          ]}
        />
        {!online && (
          <OfflineBanner text="Hors ligne · tes modifications seront envoyées plus tard" />
        )}
        <TextInput
          label="Nom"
          value={name}
          placeholder="Ex. Carbonara"
          error={nameError}
          onChangeText={(value) => {
            setName(value);
            if (value.trim() !== '') setNameError(null);
          }}
        />

        <TextInput
          label="Ingrédients"
          multiline
          // Sur le web, le champ ne grandit pas de lui-même avec son texte.
          {...(Platform.OS === 'web' ? { numberOfLines: Math.max(4, lineCount + 1) } : {})}
          autoFocus={initialName !== undefined}
          value={text}
          error={ingredientsError && kept.length === 0 ? 'Ajoute au moins un ingrédient' : null}
          placeholder={'200 g de lardons\n3 oeufs\nparmesan'}
          onChangeText={(value) => {
            setText(value);
            if (value.trim() !== '') setIngredientsError(false);
          }}
        />
        {lines.length > 0 && (
          <RowGroup>
            {lines.map((line, index) => (
              <View key={`${line.key}-${index}`}>
                {index > 0 && <Divider />}
                <ListRow
                  checkbox={false}
                  name={nameOf(line.match, engine)}
                  nameDetail={ingredientQuantity(line.quantity, line.unit)}
                  subtitle={hintOf(line)}
                  dim={line.repeated}
                  onPress={() => setFixing(line)}
                  accessory={
                    line.match.kind === 'product' || line.repeated ? undefined : (
                      <Text variant="caption" tone="action">
                        nouveau
                      </Text>
                    )
                  }
                />
              </View>
            ))}
          </RowGroup>
        )}
        <Button
          variant="text"
          label="Choisir dans mes produits"
          onPress={() => setChoosing(true)}
        />
        {noting ? (
          <TextInput
            label="Note"
            labelHidden
            multiline
            autoFocus={notes === ''}
            value={notes}
            onChangeText={setNotes}
            onBlur={() => setNoting(notes.trim() !== '')}
            placeholder="Un tour de main, une variante, ce que tu veux…"
          />
        ) : (
          <Button
            variant="text"
            tone="muted"
            label="Ajouter une note"
            onPress={() => setNoting(true)}
          />
        )}
      </Screen>
      {choosing && (
        <IngredientPanel
          engine={engine}
          added={added}
          onPick={pickToAppend}
          onClose={() => setChoosing(false)}
        />
      )}
      {fixing !== null && (
        <IngredientPanel
          engine={engine}
          added={added}
          initialQuery={fixing.name}
          onPick={pickToFix}
          onClose={() => setFixing(null)}
        />
      )}
    </View>
  );
}

/** Le produit retenu, sous son nom à lui : celui de l'utilisateur, du catalogue, ou le tapé. */
function nameOf(match: IngredientMatch, engine: Engine): string {
  if (match.kind === 'product') return engine.productById.get(match.productId)?.name ?? '…';
  if (match.kind === 'catalog') return match.entry.name;
  return capitalize(match.name);
}

/** Ce qui mérite un coup d'œil : un produit approché, ou une ligne déjà comptée plus haut. */
function hintOf(line: Line): string | null {
  if (line.repeated) return 'Déjà plus haut';
  if (line.approximate) return `Pour « ${line.name} » · touche pour changer`;
  return null;
}
