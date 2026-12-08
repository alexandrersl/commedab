import { captureError } from '../monitoring';
import { onReloadFree, reloadHeld } from './unsaved';

/** Laisse à un champ qu'on quitte le temps d'enregistrer sa valeur sur l'appareil. */
const SETTLE_MS = 1000;

/** Une saisie est en cours : un champ a le curseur, ou un écran retient le rechargement. */
function busy(): boolean {
  const focused = document.activeElement;
  return (
    reloadHeld() || focused instanceof HTMLInputElement || focused instanceof HTMLTextAreaElement
  );
}

/**
 * Enregistre le service worker du build web (`dist/sw.js`, specs techniques 6.4), pas en
 * développement où il n'existe pas. Une app gardée ouverte ne navigue jamais : la nouvelle
 * version se cherche à chaque retour au premier plan. Quand elle prend la main, la page se
 * recharge pour charger ses fichiers (les anciens ne sont plus en cache ni sur le serveur),
 * mais pas sous une saisie : elle attend que le champ soit quitté ou le formulaire refermé.
 */
export function registerServiceWorker(): void {
  if (__DEV__ || !('serviceWorker' in navigator)) return;
  const updating = navigator.serviceWorker.controller !== null;
  let due = false;
  const reload = () => {
    if (!due || busy()) return;
    due = false;
    window.location.reload();
  };
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    due = updating;
    reload();
  });
  document.addEventListener('focusout', () => setTimeout(reload, SETTLE_MS));
  onReloadFree(reload);
  navigator.serviceWorker.register('/sw.js').then(
    (registration) => {
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState !== 'visible') return;
        // Hors ligne, la recherche échoue : la prochaine la refera.
        registration.update().catch(() => undefined);
        reload();
      });
    },
    (error: unknown) => {
      console.warn('Service worker non enregistré', error);
      captureError(error);
    },
  );
}
