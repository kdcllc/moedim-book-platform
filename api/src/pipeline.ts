// Typed bridge to the existing pipeline (.mjs modules under scripts/). Nothing there is changed or copied.
// The specifiers are relative and resolve from api/src/ and from compiled api/dist/ alike (both are two levels deep).

export { bookPaths, DEFAULT_BOOK_ID } from "../../scripts/book-paths.mjs";
export { textHash } from "../../scripts/book-utils.mjs";
export { MAX_PAGE_REDOS, MAX_PHOTO_BYTES, MAX_SHEET_REDOS } from "../../scripts/create-api/server.mjs";
export { ManuscriptError, manuscriptToPages } from "../../scripts/engine/manuscript.mjs";
export { runBookStage } from "../../scripts/engine/run.mjs";
export { estimateRun, parseRedo, runFamilyBook } from "../../scripts/family/book.mjs";
export { estimateClaudeCost, estimateImageCost, loadConfig } from "../../scripts/family/lib.mjs";
export {
  isChildAge,
  MAX_MEMBERS,
  orderPaths,
  personalizedPages,
  readerFileName,
  validateFamily,
} from "../../scripts/family/order.mjs";
export { validateBook } from "../../scripts/validate-book.mjs";
