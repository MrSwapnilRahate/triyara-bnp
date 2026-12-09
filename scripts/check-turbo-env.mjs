#!/usr/bin/env node
//
// Fails when the application reads an environment variable that turbo.json does
// not declare.
//
// WHY THIS CHECK EXISTS
//
// Turborepo 2.x runs tasks in **strict environment mode** by default. Strict
// mode does not pass the ambient environment to a task: it hands the task only
// the variables named in `globalEnv`, a task's `env`, `globalPassThroughEnv` or
// a task's `passThroughEnv`, plus a short built-in list of OS variables and the
// framework-inferred public prefixes. Anything else is filtered out, and the
// task sees `undefined`.
//
// That failure is silent and it is shaped exactly like a production incident.
// `next build` succeeds, every test passes, the app boots - and one code path
// that asked for a variable gets nothing. It was found the slow way: Vercel
// warned that `CRON_SECRET` was set on the project but missing from turbo.json,
// and the same investigation turned up `PUBLIC_INTAKE_ALLOWED_ORIGINS` with the
// same gap. Nobody would have noticed either one from a green pipeline.
//
// So the contract is checked mechanically instead of remembered. Adding a
// `process.env.SOMETHING` read without declaring it now fails here, in a few
// milliseconds, with the name of the file that reads it.
//
// WHICH KEY TO USE WHEN THIS FAILS
//
//   globalEnv            The variable CHANGES THE BUILD OUTPUT - it is inlined,
//                        or it is read while `next build` runs (a header, a
//                        redirect, a Content-Security-Policy). It must be part
//                        of the cache key, or Turborepo will serve a cached
//                        build that was produced with a different value.
//
//   globalPassThroughEnv The variable is read AT RUNTIME, per request, inside a
//                        function body. It never reaches the build output, so it
//                        must NOT contribute to the cache key - otherwise
//                        rotating a secret or editing an origin list throws away
//                        every cached build for no reason. This is also the
//                        right key for secrets: a value in the cache key is a
//                        value recorded in hashes.
//
// The distinction is checkable rather than a matter of taste. Build the app
// without the variable set and grep the output: if `process.env.NAME` survives
// in `.next/server/**`, the read happens at runtime and belongs in
// `globalPassThroughEnv`. If the value was baked in, it belongs in `globalEnv`.
//
// WHAT THIS CHECK DOES NOT DO
//
// It is deliberately one-directional. A variable declared in turbo.json but not
// read anywhere in this repository is not an error: `AUTH_TRUST_HOST` is read by
// next-auth inside node_modules, and a dependency's reads are invisible to a
// grep of our own source. Flagging those would make the check nag about correct
// configuration, which is how a check gets switched off.

import { readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..')

/** Where application code lives. Nothing outside these trees is scanned. */
const ROOTS = ['apps', 'packages']

/** Directories that are generated, vendored, or otherwise not source. */
const SKIP_DIRS = new Set([
  'node_modules',
  '.next',
  '.turbo',
  'dist',
  'coverage',
  'generated',
  '__tests__',
])

const SOURCE_EXT = /\.(ts|tsx|mjs|js|cjs)$/

/**
 * Tests are excluded on purpose. A test that assigns `process.env.CRON_SECRET`
 * to exercise the unauthorized path is not a deployment requirement, and
 * treating it as one would force every test fixture variable into turbo.json.
 */
const SKIP_FILE = /(\.test\.|\.spec\.|^vitest\.|^playwright\.|\.d\.ts$)/

/**
 * Prefixes Turborepo adds to a package's allowlist on its own, from the
 * detected framework. Declaring these would be redundant, so a read of one is
 * not a finding.
 */
const INFERRED_PREFIXES = ['NEXT_PUBLIC_']

function* walk(dir) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) {
      if (SKIP_DIRS.has(entry)) continue
      yield* walk(full)
      continue
    }
    if (!SOURCE_EXT.test(entry) || SKIP_FILE.test(entry)) continue
    yield full
  }
}

/** Every `process.env.NAME` read in application source, with where it was found. */
function collectReads() {
  const reads = new Map()
  for (const root of ROOTS) {
    const abs = join(repoRoot, root)
    for (const file of walk(abs)) {
      const text = readFileSync(file, 'utf8')
      for (const m of text.matchAll(/process\.env\.([A-Z_][A-Z0-9_]*)/g)) {
        const name = m[1]
        if (!reads.has(name)) reads.set(name, new Set())
        reads.get(name).add(relative(repoRoot, file))
      }
    }
  }
  return reads
}

/** Everything turbo.json accounts for, by whichever key it was declared under. */
function collectDeclarations(turbo) {
  const declared = new Map()
  const add = (name, key) => {
    if (!declared.has(name)) declared.set(name, new Set())
    declared.get(name).add(key)
  }

  for (const name of turbo.globalEnv ?? []) add(name, 'globalEnv')
  for (const name of turbo.globalPassThroughEnv ?? []) add(name, 'globalPassThroughEnv')
  for (const [task, config] of Object.entries(turbo.tasks ?? {})) {
    for (const name of config.env ?? []) add(name, `tasks.${task}.env`)
    for (const name of config.passThroughEnv ?? []) add(name, `tasks.${task}.passThroughEnv`)
  }
  return declared
}

const turbo = JSON.parse(readFileSync(join(repoRoot, 'turbo.json'), 'utf8'))
const declared = collectDeclarations(turbo)
const reads = collectReads()

const problems = []

// 1. Read but never declared. Strict mode filters these out of the build.
for (const [name, files] of [...reads].sort()) {
  if (declared.has(name)) continue
  if (INFERRED_PREFIXES.some((p) => name.startsWith(p))) continue
  problems.push(
    `${name} is read but not declared in turbo.json\n` +
      [...files]
        .sort()
        .map((f) => `      read in ${f}`)
        .join('\n'),
  )
}

// 2. Declared twice, under keys that mean opposite things. One of them is wrong
//    and which one wins is not worth discovering during an incident.
for (const [name, keys] of [...declared].sort()) {
  if (keys.size > 1) {
    problems.push(`${name} is declared under more than one key: ${[...keys].sort().join(', ')}`)
  }
}

// 3. Strict mode is the whole premise of this check. `loose` would pass the
//    ambient environment to every task and make the contract above vacuous.
if (turbo.envMode && turbo.envMode !== 'strict') {
  problems.push(
    `turbo.json sets envMode to "${turbo.envMode}". This check assumes strict mode,\n` +
      `      which is the Turborepo 2.x default and the reason the declarations matter.`,
  )
}

if (problems.length > 0) {
  console.error('\nturbo.json environment contract FAILED\n')
  for (const problem of problems) console.error(`  ✗ ${problem}\n`)
  console.error(
    'Declare each variable in turbo.json. Use globalEnv when the value changes the\n' +
      'build output, globalPassThroughEnv when it is only read at runtime or is a\n' +
      'secret. See the comment at the top of scripts/check-turbo-env.mjs.\n',
  )
  process.exit(1)
}

process.stdout.write(
  `turbo.json environment contract OK — ${reads.size} variables read, all accounted for\n`,
)
