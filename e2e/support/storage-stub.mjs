/**
 * A minimal S3-compatible object store, for the duration of one test run.
 *
 * Document upload is a presigned PUT straight from the browser to the storage
 * host, and `documentService.create` then calls `stat` on the key before it
 * will write a row - "upload before confirming" is an invariant, not a
 * formality. So a suite with no reachable object store cannot test documents at
 * all: the PUT fails, the confirm throws NotFoundError, and every screen that
 * reads a document is empty.
 *
 * The obvious fix - let the filesystem provider run - is not available. These
 * tests run against `next start`, which is NODE_ENV=production, and the storage
 * factory deliberately refuses the local provider there because files written
 * to a container filesystem are lost on redeploy. That refusal is correct and
 * worth keeping, so the suite supplies an endpoint instead of weakening it.
 *
 * This replaces the MinIO container that used to serve the same purpose.
 * `minio/minio` stopped being anonymously pullable, from Docker Hub and from
 * quay.io alike, and the job failed at `docker run` on every pull request -
 * before a single test ran. An image we cannot pull is not a dependency a test
 * suite can keep. This has no registry, no daemon and no network, so it cannot
 * fail that way.
 *
 * What this means for coverage: the real `@triyara/storage` S3 adapter is still
 * the code under test. Presigning, the browser's cross-origin PUT, the
 * Content-Security-Policy that has to allow that PUT, `stat` before confirm,
 * and presigned download all execute exactly as they do against AWS. Only the
 * bytes land here instead of in a bucket.
 *
 * Deliberately not implemented: signature verification. This process holds
 * nothing of value, listens on loopback only, and exists for the lifetime of
 * one run - and a stub that validated SigV4 would be testing the AWS SDK's
 * signer rather than this application. Requests are served on the strength of
 * the method and path alone.
 */
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'

const port = Number(process.env.E2E_STORAGE_PORT ?? 9000)
const bucket = process.env.STORAGE_BUCKET ?? 'triyara-e2e'

/** key -> { body, contentType, etag }. One run's worth; never persisted. */
const objects = new Map()

/**
 * The object key from a path-style S3 request.
 *
 * The adapter sets `forcePathStyle` whenever an endpoint is configured, so
 * every request arrives as `/<bucket>/<key>` and the key itself contains
 * slashes (`<org>/<account>/<uuid>/<file>`). Splitting on the first segment
 * rather than on every slash is what keeps the key intact.
 */
function keyFrom(pathname) {
  const decoded = decodeURIComponent(pathname).replace(/^\/+/, '')
  if (!decoded.startsWith(`${bucket}/`)) return null
  const key = decoded.slice(bucket.length + 1)
  return key.length > 0 ? key : null
}

function readBody(request) {
  return new Promise((resolve, reject) => {
    const chunks = []
    request.on('data', (chunk) => chunks.push(chunk))
    request.on('end', () => resolve(Buffer.concat(chunks)))
    request.on('error', reject)
  })
}

const server = createServer(async (request, response) => {
  const url = new URL(request.url ?? '/', `http://127.0.0.1:${port}`)

  // Playwright's webServer waits on this before it starts the browser.
  if (url.pathname === '/__health' || url.pathname === '/minio/health/live') {
    response.writeHead(200, { 'content-type': 'text/plain' })
    response.end(`ok ${objects.size}`)
    return
  }

  const key = keyFrom(url.pathname)
  if (!key) {
    response.writeHead(400, { 'content-type': 'text/plain' })
    response.end('expected a path-style request: /<bucket>/<key>')
    return
  }

  // CORS, because the PUT is cross-origin from the application's own page.
  // The browser sends a preflight for a PUT carrying content-type, and a stub
  // that answered it with a 400 would look exactly like a CSP failure.
  if (request.method === 'OPTIONS') {
    response.writeHead(204, {
      'access-control-allow-origin': '*',
      'access-control-allow-methods': 'GET, PUT, HEAD, DELETE, OPTIONS',
      'access-control-allow-headers': '*',
      'access-control-max-age': '86400',
    })
    response.end()
    return
  }

  const cors = { 'access-control-allow-origin': '*', 'access-control-expose-headers': 'etag' }

  if (request.method === 'PUT') {
    const body = await readBody(request)
    // S3 reports an unencrypted single-part upload's ETag as the MD5 of the
    // body, and `stat` passes that through as the document's checksum.
    const etag = createHash('md5').update(body).digest('hex')
    objects.set(key, {
      body,
      contentType: request.headers['content-type'] ?? 'application/octet-stream',
      etag,
    })
    response.writeHead(200, { ...cors, etag: `"${etag}"` })
    response.end()
    return
  }

  const object = objects.get(key)

  // A 404 here is load-bearing: it is what makes `stat` return null, and so
  // what makes "upload before confirming" fail closed.
  if (!object) {
    response.writeHead(404, { ...cors, 'content-type': 'text/plain' })
    response.end('NoSuchKey')
    return
  }

  if (request.method === 'HEAD') {
    response.writeHead(200, {
      ...cors,
      'content-length': String(object.body.byteLength),
      'content-type': object.contentType,
      etag: `"${object.etag}"`,
    })
    response.end()
    return
  }

  if (request.method === 'GET') {
    // The presigned download URL carries the disposition the application asked
    // for, and a test that opens a document is entitled to see it honoured.
    const disposition = url.searchParams.get('response-content-disposition')
    response.writeHead(200, {
      ...cors,
      'content-length': String(object.body.byteLength),
      'content-type': url.searchParams.get('response-content-type') ?? object.contentType,
      etag: `"${object.etag}"`,
      ...(disposition ? { 'content-disposition': disposition } : {}),
    })
    response.end(object.body)
    return
  }

  if (request.method === 'DELETE') {
    objects.delete(key)
    response.writeHead(204, cors)
    response.end()
    return
  }

  response.writeHead(405, { ...cors, 'content-type': 'text/plain' })
  response.end('method not allowed')
})

server.listen(port, '127.0.0.1', () => {
  process.stdout.write(`e2e storage stub listening on http://127.0.0.1:${port} (${bucket})\n`)
})
