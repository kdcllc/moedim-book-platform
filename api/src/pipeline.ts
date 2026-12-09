// Typed bridge to the existing pipeline (.mjs modules under scripts/). Nothing there is changed or copied.
// The specifiers are relative and resolve from api/src/ and from compiled api/dist/ alike (both are two levels deep).
export { runFamilyBook, estimateRun, parseRedo } from "../../scripts/family/book.mjs";
export {
  validateFamily,
  orderPaths,
  readerFileName,
  personalizedPages,
  MAX_MEMBERS,
  isChildAge,
} from "../../scripts/family/order.mjs";
export { loadConfig, estimateClaudeCost, estimateImageCost } from "../../scripts/family/lib.mjs";
export { MAX_SHEET_REDOS, MAX_PAGE_REDOS, MAX_PHOTO_BYTES } from "../../scripts/create-api/server.mjs";
