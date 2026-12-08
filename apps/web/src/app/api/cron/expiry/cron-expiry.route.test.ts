// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The route is tested in isolation: the sweep and the lock are mocked, so
// these assert the HTTP contract - who is allowed in, what happens when
// another runner holds the lock, and that a failure is reported rather than
// swallowed. The sweep's own behaviour is covered in core.

const sweep = { run: vi.fn(async (_requestId: string) => report) }
const lock = { acquired: true as boolean }

const report = {
  organizations: 1,
  documentsExpired: 2,
  verificationsExpired: 1,
  quotationsExpired: 3,
  failed: 0,
  results: [],
}

vi.mock('@/lib/expiry-sweep-service', () => ({
  expirySweepService: { run: (...args: unknown[]) => sweep.run(...(args as [string])) },
}))

vi.mock('@triyara/db', () => ({
  withAdvisoryLock: vi.fn(async (_name: string, work: () => Promise<unknown>) =>
    lock.acquired ? { acquired: true, result: await work() } : { acquired: false },
  ),
}))

vi.mock('@triyara/lib', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() },
}))

vi.mock('@/lib/error-log', () => ({
  logServerError: vi.fn(),
  pathOf: (url: string) => new URL(url).pathname,
}))

const { GET } = await import('./route')

const SECRET = 'a-test-cron-secret'

function request(headers: Record<string, string> = {}) {
  return new Request('http://localhost/api/cron/expiry', { headers })
}

beforeEach(() => {
  process.env.CRON_SECRET = SECRET
  lock.acquired = true
  sweep.run.mockClear()
  sweep.run.mockResolvedValue(report)
})

afterEach(() => {
  delete process.env.CRON_SECRET
})

describe('GET /api/cron/expiry', () => {
  it('runs the sweep for the scheduler', async () => {
    const res = await GET(request({ authorization: `Bearer ${SECRET}` }))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.success).toBe(true)
    expect(body.data).toMatchObject({ documentsExpired: 2, quotationsExpired: 3 })
    expect(sweep.run).toHaveBeenCalledTimes(1)
  })

  it('refuses a request with no credential', async () => {
    const res = await GET(request())

    expect(res.status).toBe(401)
    expect(sweep.run).not.toHaveBeenCalled()
  })

  it('refuses a wrong credential', async () => {
    const res = await GET(request({ authorization: 'Bearer not-the-secret' }))

    expect(res.status).toBe(401)
    expect(sweep.run).not.toHaveBeenCalled()
  })

  it('refuses a credential of the right length but the wrong value', async () => {
    // The comparison is constant-time, which is only meaningful if it still
    // rejects same-length input.
    const res = await GET(request({ authorization: `Bearer ${'x'.repeat(SECRET.length)}` }))

    expect(res.status).toBe(401)
    expect(sweep.run).not.toHaveBeenCalled()
  })

  it('refuses everything when CRON_SECRET is not configured', async () => {
    // Closed when unconfigured. Open would mean a deployment that forgot the
    // variable exposes a job that writes to every tenant.
    delete process.env.CRON_SECRET

    const res = await GET(request({ authorization: 'Bearer anything' }))

    expect(res.status).toBe(401)
    expect(sweep.run).not.toHaveBeenCalled()
  })

  it('does not run a second time while another runner holds the lock', async () => {
    lock.acquired = false

    const res = await GET(request({ authorization: `Bearer ${SECRET}` }))
    const body = await res.json()

    // 200, because the work is already happening. A 5xx would make the
    // scheduler retry and worsen the contention it just avoided.
    expect(res.status).toBe(200)
    expect(body.data).toEqual({ status: 'already-running' })
  })

  it('reports a failed sweep as 500 rather than pretending it worked', async () => {
    sweep.run.mockRejectedValueOnce(new Error('boom'))

    const res = await GET(request({ authorization: `Bearer ${SECRET}` }))
    const body = await res.json()

    expect(res.status).toBe(500)
    expect(body.success).toBe(false)
    // The caller is a scheduler, not a person: no internals in the message.
    expect(JSON.stringify(body)).not.toContain('boom')
  })

  it('is never cached', async () => {
    const res = await GET(request({ authorization: `Bearer ${SECRET}` }))

    expect(res.headers.get('cache-control')).toBe('no-store')
  })
})
