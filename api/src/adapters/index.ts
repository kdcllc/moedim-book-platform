// createStores: STORE=fs (default) for local runs and tests, STORE=azure for Blob + Cosmos.
import path from "node:path";
import { DefaultAzureCredential } from "@azure/identity";
import type { Stores } from "../ports.js";
import { createFsStores } from "./fs.js";
import { createBlobFileStore } from "./blob.js";
import { createCosmosStores } from "./cosmos.js";

export { createFsStores } from "./fs.js";

function need(env: Record<string, string | undefined>, name: string): string {
  const v = env[name];
  if (!v) throw new Error(`missing setting ${name}`);
  return v;
}

export interface AzureStoreSettings {
  blobUrl: string;
  cosmosEndpoint: string;
  cosmosDatabase: string;
  credential: DefaultAzureCredential;
}

export function createAzureStores(s: AzureStoreSettings): Stores {
  const cosmos = createCosmosStores(s.cosmosEndpoint, s.cosmosDatabase, s.credential);
  return { ...cosmos, files: createBlobFileStore(s.blobUrl, s.credential) };
}

export function createStores(env: Record<string, string | undefined>): Stores {
  const kind = env.STORE || "fs";
  if (kind === "fs") return createFsStores(path.resolve(process.cwd(), env.STORE_FS_ROOT || ".api-data"));
  if (kind === "azure") {
    return createAzureStores({
      blobUrl: need(env, "STORAGE_BLOB_URL"),
      cosmosEndpoint: need(env, "COSMOS_ENDPOINT"),
      cosmosDatabase: env.COSMOS_DATABASE || "familybook",
      credential: new DefaultAzureCredential({ managedIdentityClientId: env.AZURE_CLIENT_ID }),
    });
  }
  throw new Error("bad setting STORE");
}
