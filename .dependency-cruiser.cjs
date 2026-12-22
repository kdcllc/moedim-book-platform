/**
 * Architecture fitness rules (design/adr/0001-architecture.md).
 *
 * The software-design gate runs `depcruise src` (the Vite UI only). `npm run check:arch` runs the same
 * rules over src and api/src, so the hosted API is covered too; it is part of `npm run test:all`.
 *
 * API layers (design/layout.txt): core = application, adapters|email|workflow = infrastructure,
 * functions|auth = interfaces. Ports live in api/src/ports.ts (and auth/ports.ts, email/ports.ts).
 * Known violations are recorded in .dependency-cruiser-known-violations.json; only new ones fail.
 */
const CLOUD_SDK = "node_modules/(@azure/|durable-functions)";

module.exports = {
  forbidden: [
    {
      name: "no-circular",
      severity: "error",
      from: {},
      to: { circular: true },
    },
    {
      name: "core-is-sdk-free",
      severity: "error",
      comment: "Functions hosting: the core knows nothing of the cloud SDK; adapters translate.",
      from: { path: "^api/src/(core|auth)/" },
      to: { path: CLOUD_SDK },
    },
    {
      name: "cloud-sdk-only-in-adapters",
      severity: "error",
      comment: "Azure SDKs are imported only by adapters, email senders, the workflow and the triggers.",
      from: { path: "^api/src/", pathNot: "^api/src/(adapters|email|workflow|functions)/" },
      to: { path: CLOUD_SDK },
    },
    {
      name: "core-not-to-adapters",
      severity: "error",
      comment: "Application code (api/src/core) depends on ports, never on adapters or triggers.",
      from: { path: "^api/src/core/" },
      to: { path: "^api/src/(adapters|email|workflow|functions|auth)/", pathNot: "/ports\\.ts$" },
    },
    {
      name: "only-triggers-compose",
      severity: "error",
      comment: "Only the Functions triggers (composition root) wire concrete adapters together.",
      from: { path: "^api/src/", pathNot: "^api/src/(functions|adapters)/" },
      to: { path: "^api/src/adapters/" },
    },
    {
      name: "api-shares-only-the-contract",
      severity: "error",
      comment: "The API may import only the wire contract from the UI (src/create/api-types.ts).",
      from: { path: "^api/src/" },
      to: { path: "^src/", pathNot: "^src/create/api-types\\.ts$" },
    },
    {
      name: "ui-not-to-api",
      severity: "error",
      comment: "The browser bundle never imports server code.",
      from: { path: "^src/" },
      to: { path: "^(api|scripts)/" },
    },
  ],
  options: {
    doNotFollow: { path: "node_modules" },
    exclude: { path: "(^|/)(dist|build|node_modules)/" },
    tsPreCompilationDeps: true,
    tsConfig: { fileName: "tsconfig.json" },
  },
};
