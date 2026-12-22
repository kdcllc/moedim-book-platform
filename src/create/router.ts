// Steps are addressed as #/<step>. pushState/replaceState do not fire hashchange, so only the
// browser's own back/forward (or a typed hash) reaches onChange.
import { WIZARD_STEPS, type WizardStep } from "./api-types";

export function isStep(value: string): value is WizardStep {
  return (WIZARD_STEPS as readonly string[]).includes(value);
}

export function stepFromHash(hash: string = location.hash): WizardStep | null {
  const m = /^#\/([a-z]+)$/.exec(hash);
  return m && m[1] && isStep(m[1]) ? m[1] : null;
}

export function pushStep(step: WizardStep): void {
  if (stepFromHash() !== step) history.pushState(null, "", `#/${step}`);
}

export function replaceStep(step: WizardStep): void {
  history.replaceState(null, "", `#/${step}`);
}

export function onChange(cb: () => void): void {
  window.addEventListener("hashchange", cb);
}

export function stepIndex(step: WizardStep): number {
  return WIZARD_STEPS.indexOf(step);
}

export function onPop(cb: () => void): void {
  window.addEventListener("popstate", cb);
}

/** Short names for the header's step list. */
export const STEP_NAMES: Record<WizardStep, string> = {
  start: "Start",
  family: "Family",
  photos: "Photos",
  describe: "Describe",
  characters: "Characters",
  dedication: "Dedication",
  summary: "Summary",
  progress: "Making",
  review: "Review",
  delivery: "Delivery",
};

/** The later of two steps (null counts as nothing reached). */
export function laterStep(a: WizardStep | null, b: WizardStep | null): WizardStep | null {
  if (!a) return b;
  if (!b) return a;
  return stepIndex(a) >= stepIndex(b) ? a : b;
}

/** True when the step list links to `step`: an earlier step than the current one, or one already reached. */
export function canOpen(step: WizardStep, current: WizardStep, furthest: WizardStep | null): boolean {
  if (step === current) return false;
  const i = stepIndex(step);
  return i < stepIndex(current) || (furthest !== null && i <= stepIndex(furthest));
}

/**
 * The step to open on a fresh visit: the hash's step when it is one already reached (the saved step or the
 * furthest one), else the saved step.
 */
export function bootStep(hashStep: WizardStep | null, saved: WizardStep, furthest: WizardStep | null): WizardStep {
  const reach = laterStep(saved, furthest)!;
  return hashStep && stepIndex(hashStep) <= stepIndex(reach) ? hashStep : saved;
}

/** The step that shows a run while it is going. */
export function runStep(until: "descriptions" | "sheets" | "book" | null): WizardStep {
  return until === "descriptions" ? "describe" : until === "sheets" ? "characters" : "progress";
}

/** True when `step` opens read-only: a run is going and this is not the step that shows it (start excepted). */
export function pausedWhileRunning(
  step: WizardStep,
  run: { state: string; until: "descriptions" | "sheets" | "book" | null } | null | undefined,
): boolean {
  return !!run && run.state === "running" && step !== "start" && step !== runStep(run.until);
}

/**
 * The step a history move (browser Back/Forward or a typed hash) opens: the hash's step when the step list could
 * open it, else the current step (a step not reached yet, or no step, stays where it is).
 */
export function historyTarget(
  hashStep: WizardStep | null,
  current: WizardStep,
  furthest: WizardStep | null,
): WizardStep {
  return hashStep && (hashStep === current || canOpen(hashStep, current, furthest)) ? hashStep : current;
}

/** The support pages: #support (list), #support/new[/<orderId>] (new message) and #support/<thread id>. */
export type SupportRoute = { kind: "list" } | { kind: "new"; orderId: string | null } | { kind: "thread"; tid: string };

export function supportFromHash(hash: string = location.hash): SupportRoute | null {
  if (hash === "#support") return { kind: "list" };
  const m = /^#support\/([a-z0-9-]{1,40})(?:\/([a-z0-9][a-z0-9-]{0,39}))?$/.exec(hash);
  if (!m || !m[1]) return null;
  if (m[1] === "new") return { kind: "new", orderId: m[2] ?? null };
  return m[2] ? null : { kind: "thread", tid: m[1] };
}

export function supportHash(route: SupportRoute): string {
  return route.kind === "list"
    ? "#support"
    : route.kind === "new"
      ? route.orderId
        ? `#support/new/${route.orderId}`
        : "#support/new"
      : `#support/${route.tid}`;
}
