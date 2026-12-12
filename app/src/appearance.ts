// The window's theme. The person picks one in Settings, and the pick stays on this computer.
// With no pick, the window follows the system's theme, also when the system changes it.

export const APPEARANCES = ["system", "light", "dark"] as const;
export type Appearance = (typeof APPEARANCES)[number];

const KEY = "modelhum.appearance";
const systemDark = () => window.matchMedia("(prefers-color-scheme: dark)");

export function appearance(): Appearance {
  const picked = localStorage.getItem(KEY);
  return picked === "light" || picked === "dark" ? picked : "system";
}

function draw(): void {
  const picked = appearance();
  document.documentElement.dataset.theme = picked === "system" ? (systemDark().matches ? "dark" : "light") : picked;
}

export function setAppearance(picked: Appearance): void {
  if (picked === "system") localStorage.removeItem(KEY);
  else localStorage.setItem(KEY, picked);
  draw();
}

/** Draws the theme now, and again each time the system's theme changes. */
export function followAppearance(): void {
  draw();
  systemDark().addEventListener("change", draw);
}
