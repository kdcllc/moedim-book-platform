// Wording that differs between the deployed (hosted) wizard and the local dev wizard. No DOM here, so it is
// unit-testable. HOSTED is decided at build time: the dev server is local, a production build is hosted. The local
// strings are only built in the dev server, so a production bundle carries none of the developer text.

export const HOSTED = !import.meta.env.DEV;

export interface WizardText {
  freeNote: string;
  startPhotos: string;
  startAlready: string;
  deliveryKept: string;
  /** The line under the Help page's intro: where the messages go. */
  supportNote: string;
  deleteConfirm: string;
  /** The flash after "Delete everything" finished. */
  deleted: string;
  /** The "book not found" flash on load. */
  lostBook(id: string): string;
  /** The picture service has no key. */
  missingKey: string;
  /** progress.ts: the two lines shown when the run stopped for a missing key. */
  stoppedMissingKey: string[];
}

const HOSTED_TEXT: WizardText = {
  freeNote: "Free for family and friends: no payment is taken.",
  startPhotos:
    'Your photos are saved privately to your account. To describe and draw each person, the photos are sent to Claude (Anthropic) and to the picture service, unless you choose "Draw from a description only" for that person. They are never published, and you can delete everything at the last step.',
  startAlready: "You already started a book.",
  deliveryKept: "Your book and photos are kept in your private account. Nothing is published.",
  supportNote: "Only you and the people who run this site can read your messages.",
  deleteConfirm:
    "This removes your photos, the pictures and the book. It cannot be undone. Backup copies are erased after 7 days.",
  deleted: "Everything was deleted: the photos, the pictures and the book. Backup copies are erased after 7 days.",
  lostBook: () => "The book you started could not be found. Start a new book.",
  missingKey: "The picture service is not available right now. Please try again later.",
  stoppedMissingKey: ["The picture service is not available right now.", "Please try again later."],
};

const LOCAL_TEXT: WizardText = import.meta.env.DEV
  ? {
      freeNote: HOSTED_TEXT.freeNote,
      startPhotos:
        'Your photos are saved on this computer, in a folder made for this book. To describe and draw each person, the photos are sent to Claude (Anthropic) and to the picture service, unless you choose "Draw from a description only" for that person. They are never published, and you can delete everything at the last step.',
      startAlready: "You already started a book on this computer.",
      deliveryKept: "Your book and your photos stay on this computer. Nothing was sent anywhere to be published.",
      supportNote: "On this computer, messages stay in the dev folder and nothing is emailed.",
      deleteConfirm: "This removes your photos, the pictures and the book from this computer. It cannot be undone.",
      deleted: "Everything was deleted: the photos, the pictures and the book.",
      lostBook: (id) =>
        `The book you started on this computer (${id}) could not be found: its folder family-test/${id} is missing or was moved. Start a new book, or put the folder back and reload this page.`,
      missingKey: "The picture service is not set up on this computer (its key is missing).",
      stoppedMissingKey: [
        "The book stopped because the keys in the .env file are missing.",
        "Add the keys to the .env file next to the project (see .env.example), then try again.",
      ],
    }
  : HOSTED_TEXT;

/** Every hosted/local string the wizard steps use. */
export function wizardText(hosted: boolean): WizardText {
  return hosted ? HOSTED_TEXT : LOCAL_TEXT;
}

export const FRIENDLY_SERVER_ERROR = "Something went wrong on our side. Please try again in a minute.";

/**
 * The message (and server problems) to show for an error. Hosted: a server (5xx) or network error becomes one
 * friendly sentence with no problems list; messages written for people (4xx) are kept. Local: unchanged.
 */
export function friendlyError(err: unknown, hosted: boolean): { message: string; problems: string[] } {
  const status =
    typeof err === "object" && err !== null && (err as { name?: unknown }).name === "ApiRequestError"
      ? Number((err as { status?: unknown }).status)
      : null;
  if (status !== null) {
    if (hosted && status >= 500) return { message: FRIENDLY_SERVER_ERROR, problems: [] };
    const e = err as { error?: unknown; problems?: unknown };
    return { message: String(e.error ?? ""), problems: Array.isArray(e.problems) ? e.problems.map(String) : [] };
  }
  if (hosted && !(err instanceof Error && err.name === "Error"))
    return { message: FRIENDLY_SERVER_ERROR, problems: [] };
  return { message: err instanceof Error ? err.message : "Something went wrong.", problems: [] };
}

/** The run's status in plain words; hosted never returns the raw status string. */
export function plainStatus(status: string, hosted: boolean): string {
  if (status === "stopped: missing key") return wizardText(hosted).missingKey;
  if (status === "stopped: spend cap")
    return "This book reached its spending limit, so we stopped before spending more.";
  if (status === "failed" || status === "validation failed" || status === "pdf failed")
    return "Something went wrong while we were working on your book.";
  if (hosted) return "The book did not finish this time.";
  return status || "The run did not finish.";
}

export const ALLOWANCE_USED_UP =
  "You have used your free allowance. Ask the person who sent you the link if you need more.";

export const NOTHING_LOST_KEPT = "Nothing is lost: the book made so far is kept.";

/** The lines shown, in order, when a hosted book stopped because the free allowance is used up. */
export const ALLOWANCE_USED_UP_LINES = [NOTHING_LOST_KEPT, ALLOWANCE_USED_UP];

/** True when less than a cent of the free allowance is left. */
export function allowanceUsedUp(allowanceLeftUsd: number | undefined): boolean {
  return typeof allowanceLeftUsd === "number" && allowanceLeftUsd < 0.01;
}
