// The wizard's step list: all ten steps, each done, current or not yet. A sidebar on wide screens, a heading line
// and a sideways strip on narrow ones (create.css).

import { WIZARD_STEPS, type WizardStep } from "./api-types";
import { canOpen, laterStep, STEP_NAMES, stepIndex } from "./router";
import { button, h } from "./ui";

export function renderStepper(opts: {
  current: WizardStep;
  furthest: WizardStep | null;
  hasOrder: boolean;
  go(step: WizardStep): void;
}): HTMLElement {
  const { current, furthest } = opts;
  // Every step before the furthest one reached is done.
  const reached = stepIndex(laterStep(furthest, current) ?? current);
  const items = WIZARD_STEPS.map((s, i) => {
    const name = STEP_NAMES[s];
    const done = s !== current && i < reached;
    const mark = h("span", { class: "step-mark", "aria-hidden": "true" }, s === current ? "▶" : done ? "✓" : "○");
    if (s === current) return h("li", {}, [mark, h("span", { class: "step-cur", "aria-current": "step" }, name)]);
    const state = h("span", { class: "sr-only" }, done ? ", done" : ", not done yet");
    if (opts.hasOrder && canOpen(s, current, furthest)) {
      const open = button(name, () => opts.go(s), { ariaLabel: `Step ${i + 1}, ${name}`, nav: true });
      return h("li", {}, [mark, open, state]);
    }
    // A plain span cannot carry an aria-label, so the number is visually hidden text.
    const later = h("span", { class: "step-later" }, [h("span", { class: "sr-only" }, `Step ${i + 1}, `), name]);
    return h("li", {}, [mark, later, state]);
  });
  const line = `Step ${stepIndex(current) + 1} of ${WIZARD_STEPS.length}: ${STEP_NAMES[current]}`;
  return h("nav", { "aria-label": "Steps" }, [
    // the header's progress bar already says this to a screen reader
    h("p", { class: "stepper-line", "aria-hidden": "true" }, line),
    h("ol", { class: "steps" }, items),
  ]);
}

/** Scrolls the narrow strip sideways (never the page) so the current step is in view. */
export function centerCurrentStep(root: HTMLElement): void {
  const list = root.querySelector<HTMLElement>(".steps");
  const item = root.querySelector<HTMLElement>("[aria-current=step]")?.parentElement;
  if (list && item) list.scrollLeft = item.offsetLeft - (list.clientWidth - item.offsetWidth) / 2;
}
