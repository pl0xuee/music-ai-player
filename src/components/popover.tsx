/**
 * Whether a pop-up hung below `anchor` should open upward instead.
 *
 * The pickers and the row menus are positioned absolutely inside scrolling
 * panels — the drawers, the library list — so a list opened near the bottom
 * edge was either clipped by its scroller or stretched it, and the user had to
 * scroll to read the menu they had just opened. Measured against the nearest
 * scroller (and the window), the list flips when it does not fit below and
 * there is more room above. Call it with the pop-up rendered in its downward
 * position, before paint, so the flip is never seen.
 */
export function opensUpward(anchor: HTMLElement, popup: HTMLElement): boolean {
  const box = anchor.getBoundingClientRect();
  const bounds = visibleBounds(anchor);
  // The gap the stylesheet leaves between the trigger and the list.
  const need = popup.offsetHeight + 8;
  const below = bounds.bottom - box.bottom;
  const above = box.top - bounds.top;
  return below < need && above > below;
}

/** The part of the window the nearest scrolling ancestor actually shows. */
function visibleBounds(element: HTMLElement): { top: number; bottom: number } {
  let top = 0;
  let bottom = window.innerHeight;
  for (let node = element.parentElement; node !== null; node = node.parentElement) {
    const overflow = getComputedStyle(node).overflowY;
    if (overflow === "auto" || overflow === "scroll" || overflow === "hidden") {
      const rect = node.getBoundingClientRect();
      top = Math.max(top, rect.top);
      bottom = Math.min(bottom, rect.bottom);
      break;
    }
  }
  return { top, bottom };
}
