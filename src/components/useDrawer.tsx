import { useEffect, useRef } from "react";

/**
 * The keyboard half of a drawer, kept in one place so every drawer behaves the
 * same way.
 *
 * - Escape closes it — unless something inside already used that Escape (the
 *   Picker closing its list, a field putting back what it held), in which case
 *   it called `preventDefault` and one key press must not do two things. React
 *   runs its handlers at the root, before this window listener, so the flag is
 *   already set by the time it is read here.
 * - Opening moves focus into the drawer. The drawers are last in the document
 *   and sit over a blurred library, so leaving focus on the rail button meant
 *   tabbing through every row behind the scrim to reach the first field.
 * - Closing hands focus back to whatever had it before, so the keyboard user is
 *   where they started rather than at the top of the page.
 *
 * Returns the ref for the drawer's `<section>`. Focus goes to the element
 * marked `data-autofocus` if there is one and it can take it, else to the
 * drawer itself.
 */
export function useDrawer(open: boolean, onClose: () => void) {
  const ref = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  });

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === "Escape" && !event.defaultPrevented) onCloseRef.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  useEffect(() => {
    if (!open) return undefined;
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const root = ref.current;
    if (root !== null) {
      // The drawer itself, not its first field: a field focused on open wears
      // its focus ring before anyone has touched the keyboard, and a text box
      // would swallow the first key meant as a shortcut. One Tab from here
      // reaches the first field, which is all the keyboard user needed.
      const wanted = root.querySelector<HTMLElement>("[data-autofocus]:not(:disabled)");
      if (!root.hasAttribute("tabindex")) root.tabIndex = -1;
      const target = wanted ?? root;
      // `preventScroll`, because the drawer is still sliding in: scrolling to a
      // field on the way would jolt the body of the drawer under the pointer.
      target?.focus({ preventScroll: true });
    }
    return () => {
      // Only if focus is still inside the drawer (or nowhere). Someone who
      // clicked into the library to close it has put focus where they want it.
      const now = document.activeElement;
      const lost = now === null || now === document.body || (root?.contains(now) ?? false);
      if (lost && before !== null && before.isConnected) before.focus({ preventScroll: true });
    };
  }, [open]);

  return ref;
}
