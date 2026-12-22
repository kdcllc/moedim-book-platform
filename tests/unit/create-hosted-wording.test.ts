// The wording of the deployed wizard against the local dev wizard (src/create/hosted.ts). Pure functions, no DOM:
// the production-bundle check covers the DOM side. Vitest runs with import.meta.env.DEV true, so both texts exist.
import { describe, expect, it } from "vitest";
import { ApiRequestError } from "../../src/create/api";
import {
  ALLOWANCE_USED_UP,
  ALLOWANCE_USED_UP_LINES,
  allowanceUsedUp,
  FRIENDLY_SERVER_ERROR,
  friendlyError,
  plainStatus,
  wizardText,
} from "../../src/create/hosted";

/** Every string a WizardText holds, lostBook included. */
function allStrings(hosted: boolean): string[] {
  const t = wizardText(hosted);
  const out: string[] = [];
  for (const v of Object.values(t)) {
    if (typeof v === "string") out.push(v);
    else if (Array.isArray(v)) out.push(...v);
    else if (typeof v === "function") out.push(v("fam-00000000"));
  }
  return out;
}

describe("wizardText(true), the deployed wording", () => {
  it("has no developer text in any value", () => {
    const all = allStrings(true);
    expect(all.length).toBeGreaterThan(8);
    for (const s of all) {
      expect(s, s).not.toMatch(/this computer/i);
      expect(s, s).not.toMatch(/this is a test/i);
      expect(s, s).not.toMatch(/developer/i);
      expect(s, s).not.toMatch(/\.env|family-test/);
    }
  });

  it("says it is free for family and friends and takes no payment", () => {
    expect(wizardText(true).freeNote).toContain("Free for family and friends");
    expect(wizardText(true).freeNote).toContain("no payment is taken");
  });

  it("keeps the privacy promise in the start text", () => {
    expect(wizardText(true).startPhotos).toContain("never published");
    expect(wizardText(true).deliveryKept).toContain("private account");
  });

  it("tells the backup copies are erased after 7 days, in the confirm text and in the done text", () => {
    const sentence = "Backup copies are erased after 7 days.";
    expect(wizardText(true).deleteConfirm).toContain(sentence);
    expect(wizardText(true).deleted).toContain(sentence);
    expect(wizardText(true).deleted).toContain("Everything was deleted");
  });

  it("does not echo the folder name of a missing book", () => {
    expect(wizardText(true).lostBook("fam-1a2b3c4d")).not.toContain("fam-1a2b3c4d");
  });
});

describe("wizardText(false), the local dev wording", () => {
  it("keeps the local texts and differs from the hosted ones", () => {
    const local = wizardText(false);
    expect(local).not.toBe(wizardText(true));
    expect(local.startPhotos).toContain("saved on this computer");
    expect(local.startAlready).toContain("on this computer");
    expect(local.deliveryKept).toContain("stay on this computer");
    expect(local.deleteConfirm).toContain("from this computer");
    expect(local.missingKey).toContain("this computer");
    expect(local.lostBook("fam-1a2b3c4d")).toContain("family-test/fam-1a2b3c4d");
    expect(local.stoppedMissingKey.join(" ")).toContain(".env");
  });

  it("does not mention backup copies in the delete texts", () => {
    expect(wizardText(false).deleteConfirm).not.toContain("Backup copies are erased after 7 days.");
    expect(wizardText(false).deleted).not.toContain("Backup copies are erased after 7 days.");
    expect(wizardText(false).deleted).toContain("Everything was deleted");
  });

  it("still says the book is free", () => {
    expect(wizardText(false).freeNote).toContain("Free for family and friends");
  });
});

describe("friendlyError, hosted", () => {
  it("a server error (5xx) becomes one friendly sentence with no problems", () => {
    for (const status of [500, 502, 503, 599]) {
      const e = new ApiRequestError(status, "TypeError at /srv/app/handler.js:12 key=abc", [
        "step 1 failed",
        "step 2 failed",
      ]);
      expect(friendlyError(e, true), String(status)).toEqual({ message: FRIENDLY_SERVER_ERROR, problems: [] });
    }
  });

  it("a network error (TypeError) becomes the friendly sentence", () => {
    expect(friendlyError(new TypeError("Failed to fetch"), true)).toEqual({
      message: FRIENDLY_SERVER_ERROR,
      problems: [],
    });
  });

  it("other errors that are not messages for people become the friendly sentence", () => {
    expect(friendlyError(new SyntaxError("Unexpected token < in JSON"), true).message).toBe(FRIENDLY_SERVER_ERROR);
    for (const v of ["boom", null, undefined, 42, {}])
      expect(friendlyError(v, true), String(v)).toEqual({ message: FRIENDLY_SERVER_ERROR, problems: [] });
  });

  it("a plain Error written for people keeps its message", () => {
    expect(friendlyError(new Error("Add at least one photo for Dana."), true)).toEqual({
      message: "Add at least one photo for Dana.",
      problems: [],
    });
  });

  it("402 and 409 keep the server's plain-language message", () => {
    const used = "You have used your free allowance of $20.00. Ask the person who sent you the link if you need more.";
    expect(friendlyError(new ApiRequestError(402, used), true)).toEqual({ message: used, problems: [] });
    const busy = "You already have a book being made. Wait for it to finish, then try again.";
    expect(friendlyError(new ApiRequestError(409, busy), true)).toEqual({ message: busy, problems: [] });
  });

  it("other 4xx errors keep the message and the problems list; 499 is the last kept status", () => {
    const e = new ApiRequestError(400, "the family is not valid", ["Dana needs a role"]);
    expect(friendlyError(e, true)).toEqual({ message: "the family is not valid", problems: ["Dana needs a role"] });
    expect(friendlyError(new ApiRequestError(499, "closed"), true).message).toBe("closed");
  });
});

describe("friendlyError, local", () => {
  it("keeps the server text and problems for a 500", () => {
    const e = new ApiRequestError(500, "the pipeline crashed", ["problem a", "problem b"]);
    expect(friendlyError(e, false)).toEqual({ message: "the pipeline crashed", problems: ["problem a", "problem b"] });
  });

  it("keeps an ordinary Error's message and falls back for other values", () => {
    expect(friendlyError(new TypeError("Failed to fetch"), false)).toEqual({
      message: "Failed to fetch",
      problems: [],
    });
    expect(friendlyError("boom", false)).toEqual({ message: "Something went wrong.", problems: [] });
  });
});

describe("plainStatus", () => {
  it("hosted never returns the raw status string", () => {
    expect(plainStatus("stopped: weird internal thing", true)).toBe("The book did not finish this time.");
    expect(plainStatus("", true)).toBe("The book did not finish this time.");
    expect(plainStatus("stopped: missing key", true)).toBe(wizardText(true).missingKey);
    expect(plainStatus("stopped: spend cap", true)).toContain("spending limit");
    for (const s of ["failed", "validation failed", "pdf failed"])
      expect(plainStatus(s, true)).toBe("Something went wrong while we were working on your book.");
  });

  it("local keeps the status text", () => {
    expect(plainStatus("stopped: weird internal thing", false)).toBe("stopped: weird internal thing");
    expect(plainStatus("", false)).toBe("The run did not finish.");
    expect(plainStatus("stopped: missing key", false)).toBe(wizardText(false).missingKey);
  });
});

describe("allowanceUsedUp", () => {
  it("is true below one cent and false from one cent; unknown is not used up", () => {
    expect(allowanceUsedUp(0)).toBe(true);
    expect(allowanceUsedUp(0.009)).toBe(true);
    expect(allowanceUsedUp(0.01)).toBe(false);
    expect(allowanceUsedUp(12.5)).toBe(false);
    expect(allowanceUsedUp(undefined)).toBe(false);
  });

  it("the used-up message is plain language with no developer words", () => {
    expect(ALLOWANCE_USED_UP).toContain("free allowance");
    expect(ALLOWANCE_USED_UP).not.toMatch(/developer|this computer/i);
  });

  it("the used-up lines reassure first, then say the allowance is used up", () => {
    const i = ALLOWANCE_USED_UP_LINES.indexOf("Nothing is lost: the book made so far is kept.");
    expect(i).toBeGreaterThanOrEqual(0);
    expect(i).toBeLessThan(ALLOWANCE_USED_UP_LINES.indexOf(ALLOWANCE_USED_UP));
  });
});
