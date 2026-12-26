// The ids of the sign-in records that belong to one email: core, so the account erase can name them.
import { createHash } from "node:crypto";

const sha256 = (s: string): string => createHash("sha256").update(s).digest("hex");

/** The code record id of an email: "c-" + hex SHA-256 of the lower-cased email. */
export const codeIdOf = (email: string): string => `c-${sha256(email.toLowerCase())}`;
/** Send window of one email. */
export const emailRateIdOf = (email: string): string => `r-email-${sha256(email.toLowerCase())}`;
