// The stores the book tools use: the files of area `books` and the catalog. STORE=fs (default) works under
// STORE_FS_ROOT (default .api-data) with the same layout as the API's filesystem adapter; STORE=azure uses
// Blob (STORAGE_BLOB_URL) and Cosmos (COSMOS_ENDPOINT) with the Azure SDKs of api/node_modules.
import { randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { checkBookId } from "../book-paths.mjs";

export class StoreProblem extends Error {}

const SEGMENT = /^[A-Za-z0-9._-]+$/;

/** The segments of a stored path; throws on an unsafe one. */
function segmentsOf(path) {
  const segs = String(path).split("/");
  if (!segs.every((s) => SEGMENT.test(s) && s !== "." && s !== "..")) throw new StoreProblem("bad stored path");
  return segs;
}

function storeKind(env) {
  const kind = env.STORE || "fs";
  if (kind !== "fs" && kind !== "azure") throw new StoreProblem("STORE must be fs or azure");
  return kind;
}

function loadAzure(...names) {
  const apiRequire = createRequire(join(dirname(fileURLToPath(import.meta.url)), "..", "..", "api", "package.json"));
  try {
    return names.map((n) => apiRequire(n));
  } catch {
    throw new StoreProblem("the api/ packages are missing; run npm run api:install");
  }
}

function writeAtomic(file, data) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, data);
  renameSync(tmp, file);
}

const fsRoot = (env) => resolve(process.cwd(), env.STORE_FS_ROOT || ".api-data");

/** The catalog: get(id) -> record | null, put(record) creates or replaces. */
export async function openCatalogStore(env = process.env) {
  if (storeKind(env) === "fs") {
    const dir = join(fsRoot(env), "catalog");
    const file = (id) => join(dir, `${checkBookId(id)}.json`);
    return {
      async get(id) {
        try {
          return JSON.parse(readFileSync(file(id), "utf8"));
        } catch (e) {
          if (e?.code === "ENOENT") return null;
          throw e;
        }
      },
      async put(r) {
        writeAtomic(file(r.id), JSON.stringify({ ...r, etag: randomUUID() }));
      },
    };
  }
  const endpoint = env.COSMOS_ENDPOINT;
  if (!endpoint) throw new StoreProblem("COSMOS_ENDPOINT is not set");
  const [{ CosmosClient }, { DefaultAzureCredential }] = loadAzure("@azure/cosmos", "@azure/identity");
  const db = new CosmosClient({ endpoint, aadCredentials: new DefaultAzureCredential() }).database(
    env.COSMOS_DATABASE || "familybook",
  );
  const container = db.container("catalog");
  try {
    await container.read();
  } catch (e) {
    if (e?.code === 404) throw new StoreProblem('the Cosmos container "catalog" does not exist');
    throw new StoreProblem("cannot reach the Cosmos catalog container");
  }
  return {
    async get(id) {
      const { resource } = await container.item(checkBookId(id), id).read();
      if (!resource) return null;
      const { _rid, _self, _attachments, _ts, _etag, ...rest } = resource;
      return rest;
    },
    async put(r) {
      await container.items.upsert(r);
    },
  };
}

/**
 * The files of area `books`: put(bookId, path, bytes, contentType), get(bookId, path) -> Buffer | null,
 * list(bookId, prefix) -> paths (relative to the book). A missing book lists as empty.
 */
export async function openBookFiles(env = process.env) {
  if (storeKind(env) === "fs") {
    const base = (id) => join(fsRoot(env), "files", "books", checkBookId(id));
    const full = (id, path) => join(base(id), ...segmentsOf(path));
    function walk(dir, rel, out) {
      let entries;
      try {
        entries = readdirSync(dir, { withFileTypes: true });
      } catch (e) {
        if (e?.code === "ENOENT") return;
        throw e;
      }
      for (const d of entries) {
        if (d.name.startsWith("~") || d.name.endsWith(".tmp")) continue;
        if (d.isDirectory()) walk(join(dir, d.name), `${rel}${d.name}/`, out);
        else out.push(`${rel}${d.name}`);
      }
    }
    return {
      async put(id, path, bytes, contentType) {
        const f = full(id, path);
        writeAtomic(f, bytes);
        writeAtomic(join(dirname(f), `~${segmentsOf(path).at(-1)}.ctype`), contentType);
      },
      async get(id, path) {
        try {
          return readFileSync(full(id, path));
        } catch (e) {
          if (e?.code === "ENOENT") return null;
          throw e;
        }
      },
      async list(id, prefix = "") {
        const out = [];
        walk(base(id), "", out);
        return out.filter((p) => p.startsWith(prefix)).sort();
      },
    };
  }
  const url = env.STORAGE_BLOB_URL;
  if (!url) throw new StoreProblem("STORAGE_BLOB_URL is not set");
  const [{ BlobServiceClient }, { DefaultAzureCredential }] = loadAzure("@azure/storage-blob", "@azure/identity");
  const container = new BlobServiceClient(url, new DefaultAzureCredential()).getContainerClient("books");
  const name = (id, path) => `${checkBookId(id)}/${segmentsOf(path).join("/")}`;
  return {
    async put(id, path, bytes, contentType) {
      const blob = container.getBlockBlobClient(name(id, path));
      // biome-ignore lint/style/useNamingConvention: the SDK's option name
      await blob.uploadData(bytes, { blobHTTPHeaders: { blobContentType: contentType } });
    },
    async get(id, path) {
      try {
        return await container.getBlockBlobClient(name(id, path)).downloadToBuffer();
      } catch (e) {
        if (e?.statusCode === 404) return null;
        throw e;
      }
    },
    async list(id, prefix = "") {
      const base = `${checkBookId(id)}/`;
      const out = [];
      try {
        for await (const b of container.listBlobsFlat({ prefix: base + prefix })) out.push(b.name.slice(base.length));
      } catch (e) {
        if (e?.statusCode !== 404) throw e;
      }
      return out.sort();
    },
  };
}

/** Where a book's local folders map to in storage; the picture folders are filled by name, the record is one file. */
export function poolLayout(paths) {
  return {
    folders: [
      { dir: paths.imagesDir, prefix: "pool/images/", group: "images" },
      { dir: paths.coloringDir, prefix: "pool/coloring/", group: "coloring" },
      { dir: paths.artImagesDir, prefix: "pool/art/images/", group: "art" },
      { dir: paths.artColoringDir, prefix: "pool/art/coloring/", group: "art" },
    ],
    record: { file: paths.readerCopiesFile, key: "pool/reader-copies.json" },
  };
}

export const BOOK_PICTURE_NAME = /^[a-z0-9][a-z0-9-]{0,63}\.(jpg|png)$/;
export const VERSION = /^\d+\.\d+\.\d+$/;
