// Azure Blob Storage file store: one container per FileArea (`books` included), blob name <orderId>/<path>; for area `books` the first segment is the book id.

import type { TokenCredential } from "@azure/identity";
import { BlobServiceClient, type ContainerClient } from "@azure/storage-blob";
import type { FileArea, FileStore, StoredFile } from "../ports.js";
import { checkArea, checkOrderId, checkPath, checkPrefix, ORDER_AREAS } from "./paths.js";

function isStatus(e: unknown, code: number): boolean {
  return (e as { statusCode?: number })?.statusCode === code;
}

async function streamToBuffer(stream: NodeJS.ReadableStream | undefined): Promise<Buffer> {
  const chunks: Buffer[] = [];
  if (stream) for await (const c of stream) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c as string));
  return Buffer.concat(chunks);
}

export function createBlobFileStore(blobUrl: string, credential: TokenCredential): FileStore {
  const service = new BlobServiceClient(blobUrl, credential);
  const container = (area: FileArea): ContainerClient => service.getContainerClient(checkArea(area));
  const nameOf = (orderId: string, p: string) => `${checkOrderId(orderId)}/${checkPath(p).join("/")}`;

  return {
    async put(area, orderId, p, bytes, contentType) {
      const name = nameOf(orderId, p);
      const blob = container(area).getBlockBlobClient(name);
      await blob.uploadData(bytes, { blobHTTPHeaders: { blobContentType: contentType } });
      const props = await blob.getProperties();
      return {
        path: p,
        size: props.contentLength ?? bytes.byteLength,
        modifiedAt: (props.lastModified ?? new Date()).toISOString(),
        contentType,
      };
    },
    async get(area, orderId, p) {
      const blob = container(area).getBlockBlobClient(nameOf(orderId, p));
      try {
        const dl = await blob.download();
        const buf = await streamToBuffer(dl.readableStreamBody);
        return {
          file: {
            path: p,
            size: dl.contentLength ?? buf.byteLength,
            modifiedAt: (dl.lastModified ?? new Date()).toISOString(),
            contentType: dl.contentType ?? "application/octet-stream",
          },
          bytes: new Uint8Array(buf),
        };
      } catch (e) {
        if (isStatus(e, 404)) return null;
        throw e;
      }
    },
    async list(area, orderId, prefix) {
      const pre = checkPrefix(prefix);
      const base = `${checkOrderId(orderId)}/`;
      const out: StoredFile[] = [];
      try {
        for await (const b of container(area).listBlobsFlat({
          prefix: base + (pre.length ? pre.join("/") + (prefix?.endsWith("/") ? "/" : "") : ""),
        })) {
          out.push({
            path: b.name.slice(base.length),
            size: b.properties.contentLength ?? 0,
            modifiedAt: (b.properties.lastModified ?? new Date()).toISOString(),
            contentType: b.properties.contentType ?? "application/octet-stream",
          });
        }
      } catch (e) {
        // a container that does not exist yet (the books container before its Terraform apply) lists as empty
        if (area !== "books" || !isStatus(e, 404)) throw e;
      }
      return out;
    },
    async delete(area, orderId, p) {
      try {
        await container(area).getBlockBlobClient(nameOf(orderId, p)).delete();
      } catch (e) {
        if (!isStatus(e, 404)) throw e;
      }
    },
    async deleteOrder(orderId) {
      const prefix = `${checkOrderId(orderId)}/`;
      for (const area of ORDER_AREAS) {
        const c = container(area);
        for await (const b of c.listBlobsFlat({ prefix })) {
          try {
            await c.getBlockBlobClient(b.name).delete();
          } catch (e) {
            if (!isStatus(e, 404)) throw e;
          }
        }
      }
    },
  };
}
