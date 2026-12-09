// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { z } from 'zod'

import { DEFAULT_MAX_BODY_BYTES, parseBody, PUBLIC_MAX_BODY_BYTES } from './api'

// The request-body ceiling in parseBody.
//
// A schema's own `.max()` does not bound what a parse costs: zod 3 validates
// every element of an array before the length refinement fires and keeps an
// issue object per failure, so the work scales with what the caller sent
// (GHSA-mrhx-c7xc-m3w5). These assert the byte ceiling that does bound it, and
// that it is enforced on the wire size rather than on the schema.

const schema = z.object({ items: z.array(z.string()).max(10).default([]) })

const post = (body: string, headers: Record<string, string> = {}) =>
  new Request('http://t.test/x', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body,
  })

/** A JSON array of `n` numbers - every element invalid against `z.string()`. */
const oversizedArray = (n: number) =>
  JSON.stringify({ items: Array.from({ length: n }, (_, i) => i) })

describe('parseBody: the request-body ceiling', () => {
  it('parses a body inside the ceiling as before', async () => {
    await expect(parseBody(post(JSON.stringify({ items: ['a', 'b'] })), schema)).resolves.toEqual({
      items: ['a', 'b'],
    })
  })

  it('refuses a body over the ceiling with 413, before the schema sees it', async () => {
    // Comfortably past PUBLIC_MAX_BODY_BYTES, and an array the schema would
    // otherwise walk element by element.
    const raw = oversizedArray(60_000)
    expect(raw.length).toBeGreaterThan(PUBLIC_MAX_BODY_BYTES)

    await expect(
      parseBody(post(raw), schema, { maxBytes: PUBLIC_MAX_BODY_BYTES }),
    ).rejects.toMatchObject({ code: 'PAYLOAD_TOO_LARGE', httpStatus: 413 })
  })

  it('counts bytes, not characters, so a multi-byte body cannot slip past', async () => {
    // Each '€' is one UTF-16 unit but three UTF-8 bytes: a body that looks
    // half the size by length is over the ceiling on the wire.
    const maxBytes = 3_000
    const raw = JSON.stringify({ items: ['€'.repeat(1_500)] })
    expect(raw.length).toBeLessThan(maxBytes)
    expect(new TextEncoder().encode(raw).byteLength).toBeGreaterThan(maxBytes)

    await expect(parseBody(post(raw), schema, { maxBytes })).rejects.toMatchObject({
      httpStatus: 413,
    })
  })

  it('refuses on a declared Content-Length alone, without reading the body', async () => {
    const req = post(JSON.stringify({ items: [] }), {
      'content-length': String(DEFAULT_MAX_BODY_BYTES * 4),
    })
    // The header is the cheap gate; if the runtime recomputed it this would
    // fall through to the byte check and pass, so assert the header we rely on.
    expect(Number(req.headers.get('content-length'))).toBeGreaterThan(DEFAULT_MAX_BODY_BYTES)

    await expect(parseBody(req, schema)).rejects.toMatchObject({ httpStatus: 413 })
    // Nothing was consumed: the body is still there to read.
    expect(req.bodyUsed).toBe(false)
  })

  it('still treats malformed JSON as a validation failure, not a 413', async () => {
    const strict = z.object({ items: z.array(z.string()) })
    await expect(parseBody(post('{"items": ['), strict)).rejects.toBeInstanceOf(z.ZodError)
  })

  it('leaves the public ceiling well clear of the widest legitimate submission', () => {
    // Buyer registration is the widest unauthenticated form: 50 products, 30
    // documents, 200 ISO-2 codes and 5 KB of notes. It cannot reach 110 KB.
    expect(PUBLIC_MAX_BODY_BYTES).toBeGreaterThan(110 * 1024 * 2)
    expect(PUBLIC_MAX_BODY_BYTES).toBeLessThan(DEFAULT_MAX_BODY_BYTES)
  })
})
