// Applies the stored theme before the first paint (see src/shared/theme.ts). Classic script: load it in <head>.
try {
  const choice = localStorage.getItem("moedim-theme");
  if (choice === "light" || choice === "dark") document.documentElement.setAttribute("data-theme", choice);
} catch {
  // Storage blocked: the page follows the system.
}
