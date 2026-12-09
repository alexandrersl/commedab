import { daysBetween } from './date';
import { checkDateTime, checkPeriod, checkProduct } from './guard';
import type { LocalDate, LocalDateTime, Product, RateSource } from './model';
import { EPSILON, packsFor } from './quantity';
import type { ListView } from './session';
import type { ProductState } from './state';

/** Éléments de la justification d'une suggestion (EF-2.5), mis en mots par l'écran. */
export interface Justification {
  stock: number;
  depletionDate: LocalDate | null;
  source: RateSource;
  intervalCount: number;
}

export interface Suggestion {
  productId: string;
  /** Packs. */
  quantity: number;
  justification: Justification;
}

/**
 * Suggestions couvrant `periodDays` jours (specs techniques 4.5), un nombre entier d'au moins
 * 1 : le besoin `r × P − stock`, s'il est positif, arrondi au pack supérieur. Un produit
 * archivé, sans rythme, dont une ligne est affichée (4.7) ou dont la suggestion vient d'être
 * refusée n'est pas suggéré. Un refus vaut jusqu'à la première ouverture `openedAt` qui suit la
 * fin d'une session de courses terminée après lui, ou `P` jours.
 */
export function suggestForPeriod(input: {
  products: readonly Product[];
  states: ReadonlyMap<string, ProductState>;
  periodDays: number;
  list: ListView;
  now: LocalDateTime;
  openedAt: LocalDateTime;
}): Suggestion[] {
  checkPeriod(input.periodDays);
  checkDateTime('now', input.now);
  checkDateTime('openedAt', input.openedAt);
  input.products.forEach(checkProduct);
  const declined = (at: LocalDateTime | null) =>
    at !== null &&
    daysBetween(at, input.now) < input.periodDays &&
    !input.list.sessions.some((s) => s.closesAt > at && s.closesAt <= input.openedAt);
  const listed = new Set(
    input.list.lines.flatMap(({ line, state }) => (state === 'past' ? [] : [line.productId])),
  );
  const suggestions: Suggestion[] = [];

  for (const product of input.products) {
    const state = input.states.get(product.id);
    if (state === undefined || listed.has(product.id) || product.archivedAt !== null) continue;
    if (declined(product.declinedAt)) continue;
    const need = state.rate.perDay * input.periodDays - state.stock;
    if (state.rate.perDay <= 0 || need <= EPSILON) continue;
    suggestions.push({
      productId: product.id,
      quantity: packsFor(need, product.packSize),
      justification: {
        stock: state.stock,
        depletionDate: state.depletionDate,
        source: state.rate.source,
        intervalCount: state.rate.intervalCount,
      },
    });
  }
  return suggestions;
}
