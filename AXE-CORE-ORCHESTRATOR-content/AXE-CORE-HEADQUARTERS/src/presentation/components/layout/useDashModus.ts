import { useEffect } from 'react';

/**
 * Zet `data-axe-dash` op <html> zolang een dashboardtab open is. De composer
 * en het dok lezen dat en worden compact (één rij), zodat het raster ~150px
 * meer hoogte krijgt (Luka, 25 nov). Eén attribuut, de rest is CSS in
 * axe-dashboard.css; weg zodra de tab sluit.
 */
export function useDashModus(tab: string, aan = true) {
  useEffect(() => {
    if (!aan) return;
    const wortel = document.documentElement;
    wortel.dataset.axeDash = tab;
    return () => {
      if (wortel.dataset.axeDash === tab) delete wortel.dataset.axeDash;
    };
  }, [tab, aan]);
}


/**
 * Elke pagina in compacte stand, behalve de Browser (Luka, 2 dec 2026).
 *
 * Sinds elke pagina op de plaat van het browservak ligt, zie je de onderrand
 * van die plaat. Alleen de pagina's die zelf useDashModus aanriepen kregen de
 * composer van één rij; de rest de grote met agentsbalk erboven. Gemeten:
 * plaat 661 px op Tasks, 511 op Terminals, 468 op de Code-editor -- de rand
 * sprong bij elke tab op en neer. De Browser houdt de grote composer: daar is
 * hij de zoekbalk en de chat van de startpagina.
 */
export function paginaInCompacteStand(pad: string): boolean {
  return !(pad === '/browser' || pad.startsWith('/browser/'));
}

/** Zet data-axe-dash voor de hele schil; een pagina met eigen useDashModus wint. */
export function useCompacteStandPerPagina(pad: string) {
  useEffect(() => {
    const wortel = document.documentElement;
    // Ouder-effecten lopen na die van de pagina: heeft de pagina al een eigen
    // waarde gezet, dan blijft die staan.
    if (paginaInCompacteStand(pad)) {
      if (!wortel.dataset.axeDash) wortel.dataset.axeDash = 'pagina';
    } else if (wortel.dataset.axeDash === 'pagina') {
      delete wortel.dataset.axeDash;
    }
  }, [pad]);
}
