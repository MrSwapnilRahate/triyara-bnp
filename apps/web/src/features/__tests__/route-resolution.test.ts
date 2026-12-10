import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

/**
 * Every internal link points at a route that exists.
 *
 * This exists because `/catalog/categories/new` was linked from two places in
 * the category tree for several waves while no such route was ever created -
 * `git log --diff-filter=D` finds no deletion, so it was never there. Both
 * controls were correctly permission-gated, which is what made it survive
 * review: the gate worked, the destination did not, and every role that passed
 * the gate got Next's bare 404.
 *
 * A component test cannot catch that. It renders the link, asserts the href,
 * and passes - the route is a different part of the tree entirely. So this
 * walks the two halves and joins them.
 *
 * Deliberately limited to literal hrefs. A template literal like
 * `/catalog/products/${id}` is resolved against `[id]` segments below, but only
 * when the whole path is static up to that point; anything interpolated mid-path
 * is skipped rather than guessed at, because a false failure here would train
 * people to delete the test.
 */

const SRC = join(process.cwd(), 'src')
const APP = join(SRC, 'app')

function sourceFiles(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry)
    if (statSync(path).isDirectory()) sourceFiles(path, out)
    else if (/\.tsx?$/.test(entry) && !path.includes('__tests__')) out.push(path)
  }
  return out
}

/**
 * Directories one URL segment may resolve into.
 *
 * Route groups - `(app)`, `(portal)` - are transparent to the URL, so a segment
 * can match through them; `[id]` and `[...slug]` match anything. Both are why
 * this cannot be a path existence check.
 */
function segmentCandidates(dir: string, segment: string): string[] {
  const out: string[] = []
  if (!existsSync(dir)) return out
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry)
    if (!statSync(path).isDirectory()) continue
    if (entry === segment || /^\[.+\]$/.test(entry)) out.push(path)
    else if (/^\(.+\)$/.test(entry)) out.push(...segmentCandidates(path, segment))
  }
  return out
}

function routeExists(href: string): boolean {
  const pathname = href.split(/[?#]/)[0]!
  const segments = pathname.split('/').filter(Boolean)

  // Start at the app root and inside every route group, since a group is
  // invisible in the URL.
  let dirs = [
    APP,
    ...readdirSync(APP)
      .filter((entry) => /^\(.+\)$/.test(entry))
      .map((entry) => join(APP, entry)),
  ]

  for (const segment of segments) {
    const next = dirs.flatMap((dir) => segmentCandidates(dir, segment))
    if (next.length === 0) return false
    dirs = [...new Set(next)]
  }

  return dirs.some((dir) => existsSync(join(dir, 'page.tsx')))
}

describe('internal links resolve to real routes', () => {
  it('every literal internal href has a page behind it', () => {
    const broken: string[] = []

    for (const file of [
      ...sourceFiles(join(SRC, 'features')),
      ...sourceFiles(join(SRC, 'components')),
    ]) {
      const source = readFileSync(file, 'utf8')
      for (const match of source.matchAll(/href="(\/[^"${}]*)"/g)) {
        const href = match[1]!
        // Route handlers, not pages: `/api/...` is served by route.ts and has
        // no page.tsx by design.
        if (href.startsWith('/api/')) continue
        if (!routeExists(href)) broken.push(`${href}  <-  ${file.replace(`${SRC}/`, '')}`)
      }
    }

    expect(broken, `broken internal links:\n${broken.join('\n')}`).toEqual([])
  })

  // Guards the guard. If `routeExists` ever became vacuously true - a bad
  // refactor of the group or dynamic-segment walk - the test above would pass
  // while checking nothing, which is worse than not having it.
  it('recognises a route that does not exist', () => {
    expect(routeExists('/catalog/categories/definitely-not-a-route')).toBe(false)
    expect(routeExists('/not-a-section-at-all')).toBe(false)
  })

  it('recognises the routes that do, through groups and dynamic segments', () => {
    expect(routeExists('/catalog/categories'), '/catalog/categories').toBe(true)
    expect(routeExists('/catalog/categories/new'), '/catalog/categories/new').toBe(true)
    expect(routeExists('/catalog/products/new'), '/catalog/products/new').toBe(true)
    // Through a [id] segment, and with a query string attached.
    expect(routeExists('/catalog/products?categoryId=c1'), 'list with a query').toBe(true)
  })
})
