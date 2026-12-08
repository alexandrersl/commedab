const waiting = new Set<() => void>();
let held = 0;

/**
 * Un écran tient une saisie non enregistrée (formulaire de recette modifié) : la page ne doit
 * pas se recharger sous lui. Rend de quoi le relâcher.
 */
export function holdReload(): () => void {
  held += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    held -= 1;
    if (held === 0) for (const listener of [...waiting]) listener();
  };
}

export function reloadHeld(): boolean {
  return held > 0;
}

/** Appelle `listener` chaque fois que plus aucun écran ne retient le rechargement. */
export function onReloadFree(listener: () => void): void {
  waiting.add(listener);
}
