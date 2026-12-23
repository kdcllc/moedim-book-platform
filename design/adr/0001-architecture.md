# ADR 0001: Architecture style

- Status: proposed
- Date: 2026-12-22
- Hosting: functions (Azure Functions v4 API behind an Azure Static Web App for the reader and wizard)

## Context

- One owner, a free friends-and-family MVP, a single hosted environment to keep cost down.
- Three deployables already exist, in one repo: the Vite PWA (reader, family-book wizard, admin page) on
  Static Web Apps; the hosted API in `api/` (Azure Functions v4 with Durable Functions); and the Node
  pipeline scripts in `scripts/` (book build, pictures, family-book pipeline, print PDF) that run
  locally and that the hosted workflow also imports.
- The API holds the security-critical rules: sign-in, owner isolation, admin read-only access, spend
  caps, share links. They must stay testable without Azure (`api:test` runs on fakes and Azurite).
- There is no evidence for more services: no second team, no separate scaling need beyond what the
  Durable workflow already gives.

## Decision

Serverless with thin trigger adapters around an SDK-free core (the default for `functions` hosting),
inside one repo that is a modular monolith of the UI, the API and the pipeline.

- `api/src/functions/` holds the triggers: they parse input, compose adapters and call the core. They
  are the only composition root.
- `api/src/core/` holds the rules (handlers, limits, admin, support, order views). It talks to storage,
  email and the workflow only through ports (`api/src/ports.ts`, `auth/ports.ts`, `email/ports.ts`).
- `api/src/adapters/`, `api/src/email/` and `api/src/workflow/` implement the ports with the Azure SDKs
  (Cosmos DB, Blob Storage, Communication Services, Durable Functions) and with the local file system.
- The browser and the API share exactly one module, the wire contract `src/create/api-types.ts`
  (types and a few constants). Runtime values the API needs are duplicated and pinned equal by
  `tests/unit/create-contract.test.ts`.
- `api/src/pipeline.ts` is the single bridge from the API to the pipeline scripts
  (`scripts/family/*.mjs`, `scripts/engine/*.mjs`, `scripts/create-api/server.mjs`, `scripts/book-paths.mjs`, `scripts/book-utils.mjs`, `scripts/validate-book.mjs`), typed by `api/src/pipeline-modules.d.ts`.

Rejected: microservices (no team or scaling evidence); a full 4-layer split of the Vite UI (it is a
view layer over a static `book.json` and the API; layering it would add folders, not safety).
Revisit when a second team or a second hosted product appears, or when the pipeline needs to scale on
its own.

## Bounded contexts

| Context | Responsibility | Public API (the only thing others may use) |
| --- | --- | --- |
| Reader | Shows a book (`book.json`) as a PWA, read-aloud, coloring | `index.html`, `src/main.ts` |
| Wizard and admin UI | Collects one family's order, shows progress, admin settings | `create.html`, `admin.html`; talks to the API only over HTTP |
| Contract | Request and response shapes shared by UI and API | `src/create/api-types.ts` |
| Hosted API | Accounts, orders, owner isolation, caps, sharing, support | HTTP routes (`docs/family-book/ux-api.md`) |
| Pipeline | Builds family books, pictures and PDFs, and runs the book engine's text and picture steps | `scripts/family/book.mjs`, `scripts/engine/run.mjs`, `scripts/book-paths.mjs` and friends, through `api/src/pipeline.ts` |

## Allowed dependencies

- `api/src/functions` -> everything in `api/src`
- `api/src/adapters | email | workflow` -> `api/src/core`, ports, the Azure SDKs
- `api/src/core` -> ports and `api/src/pipeline.ts`; never adapters, triggers or a cloud SDK
- `api/src/**` -> `src/create/api-types.ts` only, from the UI
- `src/**` -> never `api/` or `scripts/`
- No import cycles anywhere

Known exceptions, recorded in `.dependency-cruiser-known-violations.json` and to be removed: `core`
imports `auth/routes.ts`, `auth/sessions.ts` and `email/support.ts` (5 edges). Fixing them means moving
the route-independent parts (session checks, the support notice) behind a port.

Everything not listed is forbidden.

## Fitness functions

| Rule | Tool | Config path |
| --- | --- | --- |
| Import direction, contract-only sharing, no cycles | dependency-cruiser (`npm run check:arch`, in `test:all`; `check:api` in pre-push and CI) | `.dependency-cruiser.cjs` |
| No cloud SDK in the core | dependency-cruiser rules `core-is-sdk-free`, `cloud-sdk-only-in-adapters` | `.dependency-cruiser.cjs` |
| Layer folders, kebab-case names, test locations | software-design layout unit | `design/layout.txt` |
| Lint, format, identifier naming | Biome (gate, ratcheted) | `biome.json`, `design/baseline/` |
| Types | `tsc` strict, `noUncheckedIndexedAccess` | `tsconfig.json`, `api/tsconfig.json` |
| Dead files and exports | knip (full gate, ratcheted) | `knip.json` |
| Contract values equal in every copy | Vitest | `tests/unit/create-contract.test.ts` |
| No secrets or identifiers in the repo | gitleaks, `check:identifiers` | `.gitleaks.toml`, `scripts/repo/check-identifiers.mjs` |

Critical surfaces (apply `.agents/skills/software-design/references/review-checklist.md` once per
change): `api/src/core/auth.ts`, `api/src/auth/`, `api/src/core/limits.ts`, `api/src/core/admin.ts`,
share routes in `api/src/core/handler.ts`, and the Terraform under `modules/` and `resources/`.

## Consequences

- The core stays testable on fakes; a new Azure service means a new adapter behind a port, not a change
  to the rules.
- The gate's TypeScript adapter only scans `src/` with the root `tsconfig.json`. `npm run check:api`
  (import rules over `src` and `api/src`, the API build and the API test types) covers the API; it runs in
  the lefthook `pre-push` hook next to the gate and in the `software-design-typescript` workflow. Biome
  and knip already cover `api/` from the repo root.
- The `.mjs` pipeline scripts are untyped; `api/src/pipeline-modules.d.ts` must follow their shapes.
- Follow-up: remove the 5 known `core` exceptions; consider `exactOptionalPropertyTypes` once the
  baseline is lower.
