import { createContext, useContext } from "react";

/**
 * Where menus portal their popups. Inside the editor's settings panel (a native popover in the top layer) this is the panel
 * itself, so a menu opened from it stays above it and a click in the menu is not a click outside the panel.
 */
export const PopupContainer = createContext<HTMLElement | null>(null);

export function usePopupPortal() {
  const container = useContext(PopupContainer);
  return container ? { container } : undefined;
}
