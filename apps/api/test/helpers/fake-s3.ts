/**
 * Server S3 finto in memoria, quanto basta a lib/s4.ts (client AWS SDK con
 * forcePathStyle) e ai test dei flussi di upload del portale:
 *   POST   /<bucket>/<key>?uploads                → CreateMultipartUpload
 *   PUT    /<bucket>/<key>?partNumber=N&uploadId= → UploadPart (anche da URL presigned)
 *   POST   /<bucket>/<key>?uploadId=              → CompleteMultipartUpload
 *   DELETE /<bucket>/<key>?uploadId=              → AbortMultipartUpload
 *   GET    /<bucket>/<key> (anche con Range)      → GetObject
 *   DELETE /<bucket>/<key>                        → DeleteObject
 * Le firme SigV4 non vengono verificate. Solo loopback, porta casuale.
 */

import { createServer, type IncomingMessage, type Server } from 'node:http';
import { createHash, randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';

export interface FakeS3 {
  endpoint: string;
  objects: Map<string, Buffer>;
  close(): Promise<void>;
}

function readBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

export async function startFakeS3(): Promise<FakeS3> {
  const objects = new Map<string, Buffer>();
  const uploads = new Map<string, Map<number, Buffer>>();

  const server: Server = createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const [, bucket, ...rest] = url.pathname.split('/');
      const key = decodeURIComponent(rest.join('/'));
      const objectId = `${bucket}/${key}`;
      const body = await readBody(req);
      const xml = (status: number, payload: string) => {
        res.writeHead(status, { 'content-type': 'application/xml' });
        res.end(`<?xml version="1.0" encoding="UTF-8"?>${payload}`);
      };

      if (req.method === 'POST' && url.searchParams.has('uploads')) {
        const uploadId = randomUUID();
        uploads.set(uploadId, new Map());
        return xml(200, `<InitiateMultipartUploadResult><Bucket>${bucket}</Bucket><Key>${key}</Key><UploadId>${uploadId}</UploadId></InitiateMultipartUploadResult>`);
      }
      const uploadId = url.searchParams.get('uploadId');
      if (req.method === 'PUT' && uploadId) {
        const parts = uploads.get(uploadId);
        if (!parts) return xml(404, '<Error><Code>NoSuchUpload</Code></Error>');
        parts.set(Number(url.searchParams.get('partNumber')), body);
        res.writeHead(200, { etag: `"${createHash('md5').update(body).digest('hex')}"` });
        return res.end();
      }
      if (req.method === 'POST' && uploadId) {
        const parts = uploads.get(uploadId);
        if (!parts) return xml(404, '<Error><Code>NoSuchUpload</Code></Error>');
        const ordered = [...parts.entries()].sort((a, b) => a[0] - b[0]).map(([, b]) => b);
        objects.set(objectId, Buffer.concat(ordered));
        uploads.delete(uploadId);
        return xml(200, `<CompleteMultipartUploadResult><Bucket>${bucket}</Bucket><Key>${key}</Key><ETag>"done"</ETag></CompleteMultipartUploadResult>`);
      }
      if (req.method === 'DELETE' && uploadId) {
        uploads.delete(uploadId);
        res.writeHead(204);
        return res.end();
      }
      if (req.method === 'GET') {
        const obj = objects.get(objectId);
        if (!obj) return xml(404, '<Error><Code>NoSuchKey</Code></Error>');
        const range = /bytes=(\d+)-(\d+)?/.exec(req.headers.range ?? '');
        if (range) {
          const start = Number(range[1]);
          const end = Math.min(range[2] ? Number(range[2]) : obj.length - 1, obj.length - 1);
          const slice = obj.subarray(start, end + 1);
          res.writeHead(206, { 'content-length': slice.length, 'content-range': `bytes ${start}-${end}/${obj.length}` });
          return res.end(slice);
        }
        res.writeHead(200, { 'content-length': obj.length });
        return res.end(obj);
      }
      if (req.method === 'DELETE') {
        objects.delete(objectId);
        res.writeHead(204);
        return res.end();
      }
      xml(400, '<Error><Code>NotImplemented</Code></Error>');
    })().catch((err) => {
      res.writeHead(500);
      res.end(String(err));
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    endpoint: `http://127.0.0.1:${port}`,
    objects,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
