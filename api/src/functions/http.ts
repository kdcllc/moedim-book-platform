// The Azure Functions v4 HTTP trigger: maps requests onto the core handler and its answer back.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { app, type HttpRequest, type HttpResponseInit, type InvocationContext } from "@azure/functions";
import * as df from "durable-functions";
import { createStores } from "../adapters/index.js";
import type { EmailSender } from "../email/ports.js";
import { supportEmailSender } from "../email/support.js";
import { selectPrincipalReader } from "../core/auth.js";
import { createCoreHandler } from "../core/handler.js";
import type { CoreRequest } from "../ports.js";
import { createWorkflow } from "../workflow/client.js";
import { handleOtpSend } from "./otp-send.js";

// public/book/book.json, resolved from this module (api/src/functions or api/dist/functions: three levels below the repo root).
let foundationCache: unknown;
function foundation(): unknown {
  if (foundationCache === undefined) {
    foundationCache = JSON.parse(readFileSync(fileURLToPath(new URL("../../../public/book/book.json", import.meta.url)), "utf8"));
  }
  return foundationCache;
}

/** Behind the Static Web App the caller is the first hop of x-forwarded-for; in dev mode there is no proxy. */
function remoteHostOf(headers: Record<string, string>, env: Record<string, string | undefined>): string {
  if (env.AUTH_MODE === "dev") {
    // A local run: the host header names the machine the request came to ("localhost:7071").
    const host = headers["host"] ?? "";
    const v6 = /^\[(.*)\](?::\d+)?$/.exec(host);
    return v6 ? v6[1] : host.replace(/:\d+$/, "");
  }
  return (headers["x-forwarded-for"] ?? "").split(",")[0].trim().replace(/:\d+$/, "");
}

// Stores hold clients and connections: one set per process (the env does not change while the host runs).
let storesCache: ReturnType<typeof createStores> | undefined;
const stores = (env: Record<string, string | undefined>) => (storesCache ??= createStores(env));

// The support-notice sender is built once per process too (undefined when the email settings are off or incomplete).
let emailCache: { sender: EmailSender | undefined } | undefined;
function emailSender(env: Record<string, string | undefined>, context: InvocationContext): EmailSender | undefined {
  if (!emailCache) {
    try {
      emailCache = { sender: supportEmailSender(env) };
    } catch {
      context.error("support email sender could not be created"); // fixed message: no settings values
      emailCache = { sender: undefined };
    }
  }
  return emailCache.sender;
}

export async function handleHttp(request: HttpRequest, context: InvocationContext): Promise<HttpResponseInit> {
  // The Functions host picks routes by function-name order, so a separate app.http for this route would be
  // shadowed by this catch-all ({*path}); dispatch it here, before headers, body or principal are read.
  if (request.method === "POST" && new URL(request.url).pathname === "/api/auth/otp-send") {
    return handleOtpSend(request, context);
  }
  try {
    const env = process.env;
    const headers: Record<string, string> = {};
    request.headers.forEach((value, key) => {
      headers[key.toLowerCase()] = value;
    });
    const query: Record<string, string> = {};
    request.query.forEach((value, key) => {
      query[key] = value;
    });
    const body = request.body ? new Uint8Array(await request.arrayBuffer()) : null;
    const core: CoreRequest = {
      method: request.method,
      path: new URL(request.url).pathname,
      query,
      headers,
      body: body && body.length ? body : null,
      remoteHost: remoteHostOf(headers, env),
    };
    const handler = createCoreHandler({
      stores: stores(env),
      workflow: createWorkflow(df.getClient(context)),
      readPrincipal: selectPrincipalReader(env, stores(env)),
      env,
      foundation: foundation(),
      onError: e => context.error("unexpected error in the API core", e),
      email: emailSender(env, context),
    });
    const res = await handler(core);
    return { status: res.status, headers: res.headers, body: res.body === null ? undefined : res.body };
  } catch (e) {
    context.error("unexpected error in the API trigger", e);
    return {
      status: 500,
      headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
      body: JSON.stringify({ error: "something went wrong" }),
    };
  }
}

app.http("api", {
  route: "{*path}",
  methods: ["GET", "POST", "PUT", "DELETE"],
  authLevel: "anonymous",
  extraInputs: [df.input.durableClient()],
  handler: handleHttp,
});
