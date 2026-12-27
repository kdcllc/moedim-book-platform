## Making the images

```bash
./scripts/generate-images.sh                  # everything still missing
./scripts/generate-images.sh --dry-run        # print every prompt, call nothing
./scripts/generate-images.sh --only pictures  # or: --only coloring
./scripts/generate-images.sh --pages 7 --force    # redo page 7
```

The script calls your Azure deployment with `curl`, the same request as the Foundry sample. For each page
it builds the prompt from three parts of `book.json`:

1. `imageStyle` (or `coloringStyle` for coloring pages): the look of the whole book.
2. `cast`: fixed descriptions of the people and places (Judah, Mattathias, King Antiochus, the Temple…).
   Each page lists which ones appear in `image.cast`. Repeating the same description on every page is
   what keeps the characters looking alike.
3. `image.prompt`: the scene on that page.

Each page's files are named in `book.json` (`image.file` and `coloring.file`): for example
`public/images/p07.jpg` and `public/coloring/p07.png`, or `p07-3fa2c1.jpg` for pages that `npm run book`
or `npm run prompts` gave a new scene.
The script writes each new full-size picture to `art/images/` or `art/coloring/` (git-ignored, never deployed),
then runs `npm run art:copies` (before the first picture, and after a batch that made one), which makes the
reader copy of 400 KB or less in `public/images/` or `public/coloring/`. `art/reader-copies.json` records
the copies. `npm run art:copies` (`npm run art:copies -- --dry-run` writes nothing; `-- --root <dir>` works on another folder) moves a full-size picture found
in `public/` into `art/` and writes its reader copy; a picture a page uses that is not made yet is listed
and skipped; a file you dropped into `public/` by hand becomes the new full-size picture; files no page
uses are never touched. `npm run validate` fails a used picture over 400 KB.
Pages that already have a file in `art/` are skipped, so you can stop and re-run at any time. To redraw a
picture use `--force`; if you delete an `art/` file while its public copy stays, `npm run art:copies`
fails and the script will not start.
Pages without a scene (`image.prompt`) are skipped too.
`npm run art:lampstand` checks the pictures and coloring pages whose prompt names the menorah (a vision call counts its branches; one redraw for a wrong count). `-- --dry-run` calls nothing and needs no key; other flags: `--pages`, `--only pictures|coloring`, `--no-redo`, `--book`. The spend cap is `LAMPSTAND_SPEND_CAP` (default 5, in USD); the exit code is 0, 1 or 2 (see the script header).
The script waits 7 seconds between requests to stay under 10 requests per minute, and waits longer and
retries if Azure says it is busy.

To change a picture: edit that page's `image.prompt` (or a `cast` description), then run with
`--pages N --force`. To change the look of the whole book: edit `imageStyle` and run with `--force`.

Settings (environment variables, or a `.env` file in the project folder):

| Variable | Default |
| --- | --- |
| `AZURE_IMAGE_API_KEY` | (required; can live in `.env`) |
| `AZURE_IMAGE_ENDPOINT` | (required) `https://<your-resource>.cognitiveservices.azure.com` |
| `AZURE_IMAGE_DEPLOYMENT` | `gpt-image-2.5-sunburst` |
| `AZURE_IMAGE_API_VERSION` | `2024-02-01` |
| `AZURE_AUTH` | `bearer`; set to `api-key` if you get HTTP 401 |
| `IMAGE_SIZE` | `1024x1536` (portrait) |
| `IMAGE_QUALITY` | `medium` (`low` is cheaper for drafts, `high` for the final book) |
| `REQUESTS_PER_MINUTE` | `10` |

Needs `bash`, `curl`, `jq`, `base64` and `node` (on Windows use WSL or Git Bash).
