## The story

The story is written in a normal document in `story/` (LibreOffice `.odt` or Word `.docx`). The app
reads `public/book/book.json`, which `npm run book` builds from that document.

```bash
npm run book -- --dry-run     # see what would change; writes nothing
npm run book                  # rebuild public/book/book.json and write scenes for new pages
npm run images                # make pictures for new pages only
```

`npm run book` uses the one `.odt` or `.docx` in `story/`, or a file you name:
`npm run book -- ~/Documents/story.odt`.

#### How pages are made

- Each paragraph starts a new page. A long paragraph is split at sentence ends into pages of about the
  same length, at most about 90 words (change with `--max-words 80`).
- To decide the pages yourself, put manual page breaks in the document (Ctrl+Enter in LibreOffice or
  Word), or a line containing only `---`. Once the document has any page break, the script splits
  only at your breaks.
- A heading starts a new page and becomes its title. A line `Q&A:` starts the questions page.
- The words are copied exactly as written. Only extra spaces are removed.

#### What is kept

The script keeps everything you set up in `book.json`: the title, the art style, the characters, the
glossary and the links. Each new page is matched to the old page with the most similar words, and keeps
that page's title, picture scene, references and picture files. The report marks every page
`unchanged`, `EDITED` (some words changed) or `NEW`. It also lists picture files that no page uses any
more, and glossary words that are no longer in the story. It never deletes anything.

### Picture scenes written by Claude

After rebuilding `book.json`, `npm run book` asks Claude on your Microsoft Foundry resource to write the
picture scenes (`scripts/write-prompts.mjs`, using `@anthropic-ai/foundry-sdk`):

- **NEW pages** get a title, a scene (`image.prompt`), a one-sentence description (`image.alt`) and the
  list of characters and places in the picture (`image.cast`).
- **EDITED pages**: the model checks whether the old scene still fits the new words. If it does, nothing
  changes and the old picture stays. If not, it writes a new scene and gives the page new picture file
  names, so `npm run images` makes a new picture and the old one is never shown with the wrong words.
- Unchanged pages are left alone. Each scene remembers which words it was written for
  (`image.forText`), so the scripts can tell when the words change later.

The model sees the whole story, the page's words, the scenes on the pages around it, the `cast` list and
the rules in `promptRules` in `book.json` (historical accuracy, gentle pictures for children, Yeshua
never shown face-on, no writing in pictures…). Edit `promptRules` to change how scenes are written.
The script checks every answer (known characters, sensible length, no words that image models refuse)
and asks again once if something is wrong.

Always read the new scenes before making pictures: the model can still misjudge.

```bash
npm run prompts                    # write or check scenes that need it (npm run book does this for you)
npm run prompts -- --dry-run       # list which pages need it, call nothing
npm run prompts -- --review        # ask the model to check EVERY page's scene against its words
npm run prompts -- --pages 4,13    # write new scenes for these pages anyway
npm run book -- --no-prompts       # rebuild book.json without calling the model
```

Settings go in `.env` (copy `.env.example`):

| Setting | What it is |
| --- | --- |
| `AZURE_IMAGE_API_KEY` | Your Foundry resource key (used for pictures, and for Claude unless the next one is set) |
| `ANTHROPIC_FOUNDRY_API_KEY` | Optional: a separate key for Claude |
| `AZURE_CHAT_DEPLOYMENT` | Your Claude deployment name. Default `claude-opus-5-5-fast` (fast mode is its own deployment in Foundry; no other setting needed) |
| `ANTHROPIC_FOUNDRY_RESOURCE` | Required: your Foundry resource name, `<your-resource>`. The script calls `https://<your-resource>.services.ai.azure.com/anthropic/` |
| `ANTHROPIC_FOUNDRY_BASE_URL` | Optional: the full base URL instead of the resource name |
| `AZURE_CHAT_FALLBACK_DEPLOYMENT` | Optional: a second Claude deployment (for example `claude-opus-4-8`), tried when the first declines a page or stays busy |

The answer comes back as JSON that must match a fixed schema (structured outputs), so it is never
malformed. A 401 means the key does not belong to that resource; a 404 means the deployment name is wrong.

If no key is set, `npm run book` still rebuilds `book.json` and tells you which pages need scenes.

### Page titles and links

- `title` / `subtitle`: the book's name on the cover and top bar.
- Each page's `title` shows in the contents list and above the text. Set `"showPageTitles": false` to
  hide it above the text.
- `glossary`: words that get a dotted underline; tapping one shows its meaning. The story text is not changed.
- `references`: the "Read it yourself" links under each page (1 and 2 Maccabees, Daniel, John).
