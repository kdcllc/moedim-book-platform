# Local Foundry mock

A tiny HTTP server that answers both Foundry endpoints the family-book pipeline calls, so a whole order (describe,
characters, book, PDF) runs with no key and no spend. Plain Node, no dependencies; it listens on `127.0.0.1` only.

```
node api/mock-foundry/server.mjs          # or: npm run api:mock-foundry
MOCK_FOUNDRY_PORT=7199                    # default
```

It logs one line per call (method, route, status), never a body, a header or a key.

## Routes

| Call                                                                             | Route                                                                                                                                                   |
| -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Claude messages                                                                  | `POST /v1/messages`                                                                                                                                     |
| Image generation, "deployments" style (character sheets in described mode)       | `POST /openai/deployments/<deployment>/images/generations?api-version=<v>`, for example `/openai/deployments/gpt-image-2.5-sunburst/images/generations` |
| Image edit, "v1" style (sheets in reference mode, page pictures, coloring pages) | `POST /openai/v1/images/edits`                                                                                                                          |
| Also answered                                                                    | `POST /openai/deployments/<deployment>/images/edits`, `POST /openai/v1/images/generations`                                                              |

The paths are the ones `imageUrl` in `scripts/family/lib.mjs` builds. Check by hand:

```
curl -s -o /dev/null -w '%{http_code}' -X POST http://127.0.0.1:7199/openai/deployments/gpt-image-2.5-sunburst/images/generations
curl -s -o /dev/null -w '%{http_code}' -X POST http://127.0.0.1:7199/openai/v1/images/edits
```

Both print `200`.

## What it answers

- Claude: JSON that satisfies the stage's schema, recognised by its required keys (photo check `usable`, description
  `hair`, quality check `peopleCount`, scene `members`+`alt`, member plan `pages`). The plan gives every child to every
  page, the scene keeps the book's own scene text for the planned members, and the quality check passes with a
  `mouseSpot` and `lampstand {present: true, branches: 7}`; a schema with `present` and `branches` (the lampstand check) is answered
  `{present: true, branches: 7}`. The book engine's stages are answered too (outline, page text with references, setup with style, cast and a family profile, page scene, picture check), so an admin can make a book with no key and no spend. Token counts in `usage` are made up from the request size.
- Images: a small valid PNG (a quarter of the requested size) in `data[0].b64_json`. The request body is not
  stored. Page pictures that ask for `output_format: jpeg` get PNG bytes, so the files are PNG data with a `.jpg` name;
  the reader copies and the PDF read them by content, so this is harmless in a mock.

## Settings that point the pipeline at it

Set these in the process environment (not only in `.env`: a value already in the environment wins over `.env`, and an
empty value counts as set). Values:

| Setting                      | Value                                                                                                                              |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `ANTHROPIC_FOUNDRY_BASE_URL` | `http://127.0.0.1:7199`                                                                                                            |
| `ANTHROPIC_FOUNDRY_API_KEY`  | `mock-key`                                                                                                                         |
| `AZURE_IMAGE_ENDPOINT`       | `http://127.0.0.1:7199`                                                                                                            |
| `AZURE_IMAGE_API_KEY`        | `mock-key`                                                                                                                         |
| `AZURE_AUTH`                 | `api-key`                                                                                                                          |
| `REQUESTS_PER_MINUTE`        | `600` (as in `api/local.settings.example.json`; any high value; the pipeline paces calls to this many a minute; the default is 10) |

`AZURE_CHAT_DEPLOYMENT`, `AZURE_IMAGE_DEPLOYMENT` and `AZURE_IMAGE_API_VERSION` may be left unset or empty (`""` works: the
pipeline's `loadConfig` uses `||` and falls back to its defaults), as in `api/local.settings.example.json`, or set to any name.
In `api/local.settings.json` (copied from `api/local.settings.example.json`) the key
settings are empty on purpose: set `ANTHROPIC_FOUNDRY_API_KEY` and `AZURE_IMAGE_API_KEY` to the literal `mock-key`,
and keep `REQUESTS_PER_MINUTE` at the example's `600`. An empty key makes the pipeline stop at its first AI call with "missing key".
