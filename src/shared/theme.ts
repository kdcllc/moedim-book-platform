/** The System / Light / Dark choice shared by every page. public/theme-init.js applies it before first paint. */
import { el } from "../dom";

export const THEME_KEY = "moedim-theme";
export type ThemeChoice = "system" | "light" | "dark";

const CHOICES: ReadonlyArray<readonly [ThemeChoice, string]> = [
  ["system", "System"],
  ["light", "Light"],
  ["dark", "Dark"],
];

export function readTheme(storage?: Pick<Storage, "getItem">): ThemeChoice {
  try {
    const value = (storage ?? localStorage).getItem(THEME_KEY);
    return value === "light" || value === "dark" ? value : "system";
  } catch {
    return "system";
  }
}

export function applyTheme(choice: ThemeChoice, root: HTMLElement = document.documentElement): void {
  if (choice === "system") root.removeAttribute("data-theme");
  else root.setAttribute("data-theme", choice);
}

export function saveTheme(choice: ThemeChoice): void {
  try {
    localStorage.setItem(THEME_KEY, choice);
  } catch {
    // Storage blocked or full: the choice lasts for this page only.
  }
}

let toggles = 0;

export function mountThemeToggle(): HTMLElement {
  toggles += 1;
  const group = el("fieldset", "theme-toggle");
  group.append(el("legend", null, "Theme"));
  const current = readTheme();
  const radios = CHOICES.map(([value, text]) => {
    const radio = el("input");
    radio.type = "radio";
    radio.name = `theme-choice-${toggles}`;
    radio.value = value;
    radio.checked = value === current;
    radio.addEventListener("change", () => {
      applyTheme(value);
      saveTheme(value);
    });
    const label = el("label");
    label.append(radio, el("span", null, text));
    group.append(label);
    return radio;
  });
  // Another tab changed the choice (key is null when storage was cleared).
  window.addEventListener("storage", (event) => {
    if (event.key !== THEME_KEY && event.key !== null) return;
    const choice = readTheme();
    applyTheme(choice);
    for (const radio of radios) radio.checked = radio.value === choice;
  });
  return group;
}
