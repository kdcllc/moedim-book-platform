# Content and third-party licences

This repository has three licence zones. The code is MIT (see [LICENSE](LICENSE)); the book content is
CC BY-NC-SA 4.0 (below); the agent skills from `kdcllc/skills` keep their upstream terms.

## Book content: CC BY-NC-SA 4.0

The story text, art and coloring pages are licensed under the
[Creative Commons Attribution-NonCommercial-ShareAlike 4.0 International](https://creativecommons.org/licenses/by-nc-sa/4.0/)
licence (CC BY-NC-SA 4.0). The full text is the
[legal code](https://creativecommons.org/licenses/by-nc-sa/4.0/legalcode).

In plain words (this summary is not the licence): you may share and adapt the content, if you

- give credit and say if you made changes (BY),
- do not use it for commercial purposes (NC), and
- share your changes under the same licence (SA).

Attribution line: "The Story of Hanukkah, moedim.dev"

AI-made pictures may not be copyrightable in some places. To the extent any rights exist in them, they are
offered under the same CC BY-NC-SA 4.0 terms.

## Path map

| Paths | Licence |
| --- | --- |
| `public/book/book.json` (story text, glossary, cast and picture prompts) | CC BY-NC-SA 4.0 |
| `art/**` | CC BY-NC-SA 4.0 |
| `public/images/**` | CC BY-NC-SA 4.0 |
| `public/coloring/**` | CC BY-NC-SA 4.0 |
| `.agents/skills/*` folders whose `skills-lock.json` source is `kdcllc/skills` (`agent-kit`, `orchestration-advisor`, `terraform-azure`, `terraform-azure-modules`, `terraform-azure-pipelines`, `terraform-azure-upgrade`) | Their upstream licence; see <https://github.com/kdcllc/skills> |
| Everything else | MIT ([LICENSE](LICENSE)) |

## Third-party skills not included

Five third-party agent skills listed in `skills-lock.json` are not included in this repository, because
their licence terms are not stated with the skill files:

- `browser-use` (source `browser-use/browser-use`)
- `pwa-development` (source `alinaqi/maggy`)
- `typescript-advanced-types` (source `wshobson/agents`)
- `ui-ux-pro-max` (source `nextlevelbuilder/ui-ux-pro-max-skill`)
- `web-design-guidelines` (source `vercel-labs/agent-skills`)

To reinstall them, install each skill again from the `source` and `skillPath` recorded for it in
`skills-lock.json`, and follow the licence of each source repository.
