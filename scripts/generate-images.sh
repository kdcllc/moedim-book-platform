#!/usr/bin/env bash
# Generates every picture and coloring page of the book with your Azure image model.
#
# It reads public/book/book.json. For each page it builds a prompt from:
#   imageStyle (or coloringStyle)  +  the "cast" descriptions the page lists  +  the page's scene
# so the art style and the characters stay the same from page to page.
#
# Setup (once): put AZURE_IMAGE_API_KEY and AZURE_IMAGE_ENDPOINT in .env (copy .env.example; .env is ignored by git),
#   or export AZURE_IMAGE_API_KEY="...your key..."     # never put the key in a file you commit
#
# Use:
#   ./scripts/generate-images.sh                 # everything that is still missing
#   ./scripts/generate-images.sh --dry-run       # print the prompts, call nothing
#   ./scripts/generate-images.sh --only pictures # or: --only coloring
#   ./scripts/generate-images.sh --pages 3,7     # just these page numbers
#   ./scripts/generate-images.sh --pages 7 --force   # make page 7 again (overwrites)
#   ./scripts/generate-images.sh --book <id>     # another catalog book (or BOOK_ID=<id>); default hanukkah
#
# Settings (environment variables):
#   AZURE_IMAGE_API_KEY    required (the key of your image resource)
#   AZURE_IMAGE_ENDPOINT   required, https://<your-resource>.cognitiveservices.azure.com (not needed for --dry-run)
#   AZURE_IMAGE_DEPLOYMENT default gpt-image-2.5-sunburst
#   AZURE_IMAGE_API_VERSION default 2024-02-01 (the general AZURE_API_VERSION is not used: other tools set it)
#   AZURE_AUTH             "bearer" (default, as in the Foundry sample) or "api-key"
#   IMAGE_SIZE             default 1024x1536 (portrait). Others: 1024x1024, 1536x1024
#   IMAGE_QUALITY          default medium. Others: low, high
#   REQUESTS_PER_MINUTE    default 10 (your deployment's limit)
#   BOOK                   default public/book/book.json (a path; overrides the book file)
#   BOOK_ID                the catalog book (default hanukkah); --book <id> wins over it
#
# Full-size pictures are written to art/<file> (art/books/<id>/<file> for another book; never deployed); scripts/art-copies.mjs then makes the
# reader copy (400 KB or less) in public/<file> (public/books/<id>/<file> for another book). It runs once before the first picture (a picture you
# dropped into public/ by hand becomes the full-size one first) and once after the batch.
#
# Needs: bash, curl, jq, base64, node.

set -u

# Settings can also live in a .env file in the project folder (KEY=value lines).
if [ -f .env ]; then set -a; . ./.env; set +a; fi

ENDPOINT="${AZURE_IMAGE_ENDPOINT:-}"
DEPLOYMENT="${AZURE_IMAGE_DEPLOYMENT:-gpt-image-2.5-sunburst}"
API_VERSION="${AZURE_IMAGE_API_VERSION:-2024-02-01}"
AUTH="${AZURE_AUTH:-bearer}"
SIZE="${IMAGE_SIZE:-1024x1536}"
QUALITY="${IMAGE_QUALITY:-medium}"
RPM="${REQUESTS_PER_MINUTE:-10}"
BOOK_FROM_ENV="${BOOK:-}"
BOOK="${BOOK:-public/book/book.json}"
MAX_TRIES=5

ONLY="all"; PAGES=""; FORCE=0; DRY=0; BOOK_ARG=""; BOOK_ARG_SET=0
while [ $# -gt 0 ]; do
  case "$1" in --only|--pages|--book) [ $# -ge 2 ] || { echo "$1 needs a value (try --help)" >&2; exit 2; } ;; esac
  case "$1" in
    --only)    ONLY="${2:-}"; shift 2 ;;
    --pages)   PAGES="${2:-}"; shift 2 ;;
    --force)   FORCE=1; shift ;;
    --dry-run) DRY=1; shift ;;
    --book)    BOOK_ARG="${2:-}"; BOOK_ARG_SET=1; shift 2 ;;
    -h|--help) sed -n '2,35p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "Unknown option: $1 (try --help)" >&2; exit 2 ;;
  esac
done
case "$ONLY" in all|pictures|coloring) ;; *) echo "--only must be pictures or coloring" >&2; exit 2 ;; esac

# Which catalog book: --book wins over BOOK_ID; neither means Hanukkah's original paths (no lookup needed).
ART_DIR_OVERRIDE=""; BOOK_ID_SEL=""
if [ "$BOOK_ARG_SET" -eq 1 ]; then BOOK_ID_SEL="$BOOK_ARG"; else BOOK_ID_SEL="${BOOK_ID:-}"; fi
if [ "$BOOK_ARG_SET" -eq 1 ] || [ -n "${BOOK_ID:-}" ]; then
  command -v node >/dev/null 2>&1 || { echo "Missing tool: node. Please install it." >&2; exit 2; }
  if ! paths_out="$(node --input-type=module -e '
const { pathToFileURL } = await import("node:url");
const m = await import(pathToFileURL(process.argv[1]).href);
const p = m.bookPaths(process.argv[2], process.argv[3]);
console.log(p.bookFile); console.log(p.artDir); console.log(p.id === m.DEFAULT_BOOK_ID ? "default" : "other");
' "$(cd "$(dirname "$0")" && pwd)/book-paths.mjs" "$PWD" "$BOOK_ID_SEL" 2>/dev/null)"; then
    echo "bad book id: $BOOK_ID_SEL (use lowercase letters, digits and dashes, at most 40)" >&2; exit 2
  fi
  RESOLVED_BOOK="$(printf '%s\n' "$paths_out" | sed -n 1p)"
  RESOLVED_ART="$(printf '%s\n' "$paths_out" | sed -n 2p)"
  RESOLVED_KIND="$(printf '%s\n' "$paths_out" | sed -n 3p)"
  if [ "$RESOLVED_KIND" = "other" ]; then
    ART_DIR_OVERRIDE="$RESOLVED_ART"
    [ -z "$BOOK_FROM_ENV" ] || RESOLVED_BOOK="$BOOK_FROM_ENV"
    BOOK="$RESOLVED_BOOK"
  fi
fi

for tool in curl jq base64; do
  command -v "$tool" >/dev/null 2>&1 || { echo "Missing tool: $tool. Please install it." >&2; exit 2; }
done
[ -f "$BOOK" ] || { echo "Cannot find $BOOK. Run this from the project folder." >&2; exit 2; }
jq empty "$BOOK" 2>/dev/null || { echo "$BOOK is not valid JSON." >&2; exit 2; }
if [ "$DRY" -eq 0 ] && [ -z "${AZURE_IMAGE_API_KEY:-}" ]; then
  echo 'AZURE_IMAGE_API_KEY is not set (AZURE_API_KEY is no longer read: rename that line in .env to AZURE_IMAGE_API_KEY). Or run:  export AZURE_IMAGE_API_KEY="your key"' >&2; exit 2
fi
if [ "$DRY" -eq 0 ] && { [ -z "$ENDPOINT" ] || [ "${ENDPOINT#*<your-}" != "$ENDPOINT" ]; }; then
  echo 'AZURE_IMAGE_ENDPOINT is not set. Put it in .env (see .env.example) or run:  export AZURE_IMAGE_ENDPOINT="https://<your-resource>.cognitiveservices.azure.com"' >&2; exit 2
fi

if [ -n "$ART_DIR_OVERRIDE" ]; then
  ROOT_DIR="$PWD"                                     # the project folder
  ART_DIR="$ART_DIR_OVERRIDE"                         # art/books/<id>: full-size pictures
  ART_BOOK_ARGS=(--book "$BOOK_ID_SEL")
else
  PUBLIC_DIR="$(cd "$(dirname "$BOOK")/.." && pwd)"   # public/
  ROOT_DIR="$(dirname "$PUBLIC_DIR")"                 # the project folder
  ART_DIR="$ROOT_DIR/art"                             # full-size pictures
  ART_BOOK_ARGS=()
fi
URL="$ENDPOINT/openai/deployments/$DEPLOYMENT/images/generations?api-version=$API_VERSION"
if [ "$AUTH" = "api-key" ]; then AUTH_HEADER="api-key: ${AZURE_IMAGE_API_KEY:-}"; else AUTH_HEADER="Authorization: Bearer ${AZURE_IMAGE_API_KEY:-}"; fi
PAUSE=$(( 60 / RPM + 1 ))
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT

made=0; skipped=0; failed=0; FAILED_LIST=""; first_call=1; art_failed=0

# wanted <page number> -> 0 when the page was asked for (or no --pages given)
wanted() {
  [ -z "$PAGES" ] && return 0
  case ",$PAGES," in *",$1,"*) return 0 ;; *) return 1 ;; esac
}

# build_prompt <page index> <pictures|coloring>
build_prompt() {
  jq -r --argjson i "$1" --arg kind "$2" '
    . as $b | .pages[$i] as $p
    | (if $kind == "coloring" then $b.coloringStyle else $b.imageStyle end) as $style
    | ([ ($p.image.cast // [])[] | $b.cast[.] // empty ] | join("\n")) as $cast
    | (if $kind == "coloring" then ($p.coloring.prompt // $p.image.prompt) else $p.image.prompt end) as $scene
    | "STYLE: \($style)\n\n\($cast)\n\nSCENE: \($scene)"
  ' "$BOOK"
}

# art_copies: scripts/art-copies.mjs makes the reader copies in public/ from the full-size pictures in art/.
# Prints its output; returns non-zero when it fails.
art_copies() {
  if ! art_out="$(node "$(dirname "$0")/art-copies.mjs" --root "$ROOT_DIR" ${ART_BOOK_ARGS[@]+"${ART_BOOK_ARGS[@]}"} 2>&1)"; then
    echo "$art_out" >&2
    echo "art-copies failed: the reader copies in public/ are not up to date. Fix the message above and run: npm run art:copies" >&2
    return 1
  fi
  [ -z "$art_out" ] || echo "$art_out"
}

# generate <label> <output file relative to art/> <prompt>
generate() {
  label="$1"; rel="$2"; prompt="$3"; out="$ART_DIR/$rel"

  if [ -s "$out" ] && [ "$FORCE" -eq 0 ]; then
    echo "skip  $label  ($rel already exists; use --force to redo)"; skipped=$((skipped + 1)); return
  fi
  if [ "$DRY" -eq 1 ]; then
    printf '\n===== %s -> %s =====\n%s\n' "$label" "$rel" "$prompt"; return
  fi

  case "$rel" in
    *.png)        format="png";  compression=100 ;;
    *.jpg|*.jpeg) format="jpeg"; compression=85 ;;
    *) echo "FAIL  $label  ($rel must end in .png or .jpg)"; failed=$((failed + 1)); FAILED_LIST="$FAILED_LIST $label"; return ;;
  esac

  body="$(jq -n --arg prompt "$prompt" --arg size "$SIZE" --arg quality "$QUALITY" \
                --arg format "$format" --argjson compression "$compression" \
    '{prompt: $prompt, size: $size, quality: $quality, background: "auto",
      output_compression: $compression, output_format: $format, n: 1}')"

  try=1
  while :; do
    [ "$first_call" -eq 1 ] || sleep "$PAUSE"      # stay under the requests-per-minute limit
    first_call=0
    printf 'make  %s ... ' "$label"
    status="$(curl -sS -X POST "$URL" \
      -H "Content-Type: application/json" \
      -H "$AUTH_HEADER" \
      -d "$body" -o "$TMP/response.json" -w '%{http_code}' --max-time 300 2>"$TMP/curl.err")" || status="000"

    if [ "$status" = "200" ] && jq -e '.data[0].b64_json' "$TMP/response.json" >/dev/null 2>&1; then
      mkdir -p "$(dirname "$out")"
      if jq -r '.data[0].b64_json' "$TMP/response.json" | base64 --decode > "$TMP/image" && [ -s "$TMP/image" ]; then
        mv "$TMP/image" "$out"
        echo "saved $rel ($(( $(wc -c < "$out") / 1024 )) KB)"; made=$((made + 1)); return
      fi
      message="could not decode the image data"
    else
      message="$(jq -r '.error.message // .error.code // empty' "$TMP/response.json" 2>/dev/null)"
      [ -n "$message" ] || message="$(cat "$TMP/curl.err" 2>/dev/null)"
      [ -n "$message" ] || message="no details"
    fi

    # Busy or temporary errors: wait and try again. Anything else (bad key, blocked prompt): move on.
    case "$status" in
      429|500|502|503|504|000)
        if [ "$try" -lt "$MAX_TRIES" ]; then
          wait=$(( try * 20 ))
          echo "busy (HTTP $status), waiting ${wait}s and trying again ($try/$MAX_TRIES)"
          sleep "$wait"; try=$((try + 1)); continue
        fi ;;
    esac
    echo "FAILED (HTTP $status): $message"
    failed=$((failed + 1)); FAILED_LIST="$FAILED_LIST $label"
    case "$status" in 401|403|404)
      echo "Stopping: check the key, endpoint and deployment name." >&2
      if [ "$made" -gt 0 ]; then art_copies || true; fi
      summary; exit 1 ;; esac
    return
  done
}

summary() {
  echo
  echo "Done: $made made, $skipped skipped, $failed failed."
  if [ "$failed" -gt 0 ]; then
    echo "Failed:$FAILED_LIST"
    echo "A blocked prompt usually means the scene needs gentler wording in book.json. Fix it and run again;"
    echo "pages that are already made are skipped."
  fi
}

[ "$DRY" -eq 0 ] || printf 'Book file: %s\nOutput folder: %s\n' "$BOOK" "$ART_DIR"
[ "$DRY" -eq 1 ] || echo "Endpoint: $ENDPOINT   api-version: $API_VERSION"
[ "$DRY" -eq 1 ] || echo "Model: $DEPLOYMENT   size: $SIZE   quality: $QUALITY   pause: ${PAUSE}s between requests"
if [ "$DRY" -eq 0 ]; then art_copies || exit 1; fi    # a picture dropped into public/ by hand becomes the full-size one first

count="$(jq '.pages | length' "$BOOK")"
i=0
while [ "$i" -lt "$count" ]; do
  number="$(jq -r --argjson i "$i" '.pages[$i].number' "$BOOK")"
  if wanted "$number"; then
    scene="$(jq -r --argjson i "$i" '.pages[$i].image.prompt // empty' "$BOOK")"
    if [ -z "$scene" ]; then
      echo "skip  page $number  (no scene written yet: add image.prompt in book.json)"
      skipped=$((skipped + 1)); i=$((i + 1)); continue
    fi
    picture="$(jq -r --argjson i "$i" '.pages[$i].image.file // empty' "$BOOK")"
    coloring="$(jq -r --argjson i "$i" '.pages[$i].coloring.file // empty' "$BOOK")"
    if [ "$ONLY" != "coloring" ] && [ -n "$picture" ]; then
      generate "page $number picture" "$picture" "$(build_prompt "$i" pictures)"
    fi
    if [ "$ONLY" != "pictures" ] && [ -n "$coloring" ]; then
      generate "page $number coloring" "$coloring" "$(build_prompt "$i" coloring)"
    fi
  fi
  i=$((i + 1))
done

[ "$DRY" -eq 1 ] && exit 0
if [ "$made" -gt 0 ]; then art_copies || art_failed=1; fi
summary
[ "$failed" -eq 0 ] && [ "$art_failed" -eq 0 ]
