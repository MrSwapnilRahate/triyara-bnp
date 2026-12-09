---
id: TRY-BNP-KNOWN-01
title: Known Issues & Engineering Backlog
status: Living
version: v1.0
---

# TRY-BNP-KNOWN-01 — Known Issues & Engineering Backlog

Defects found but not yet fixed, with enough detail to pick one up cold.

An entry earns its place here by being **reproducible and understood** — the mechanism is
established, not suspected. Something merely suspicious belongs in a review comment until
somebody has confirmed it. Each entry states the user-visible symptom first, because that is
what makes the case for fixing it; the mechanism follows.

This is documentation. Nothing here grants permission or changes behaviour.

| ID                                                                              | Area         | Severity | Status |
| ------------------------------------------------------------------------------- | ------------ | -------- | ------ |
| [KI-001](#ki-001--admin-user-detail-reports-not-found-past-the-first-100-users) | Admin portal | Medium   | Open   |

---

## KI-001 — Admin user detail reports "not found" past the first 100 users

**Status.** Open. Found 2026-12-09 while investigating the stale-version defect fixed in
[#183](https://github.com/MrSwapnilRahate/triyara-bnp/pull/183); deliberately excluded from that
PR, which is scoped to optimistic concurrency in the four edit forms.

**Symptom.** Open the detail screen for a user who is not among the first 100 the list endpoint
returns, and the portal reports the user does not exist. The user does exist. Every control on
the screen — roles, scopes, status — is unreachable for that account, so the only workaround is
to make the account appear in the first page by filtering or sorting the list until it does.

**Severity: medium.** It is a hard wall rather than a wrong answer, and it does not corrupt
anything or cross a tenant boundary. But it is invisible until an organization passes 100 users,
and then it looks like data loss to whoever hits it. It gets worse with growth and nothing warns
of it in advance.

**Mechanism.** `useAdminUser` in
[`apps/web/src/features/admin/api/users.ts`](../../apps/web/src/features/admin/api/users.ts)
fetches one page of the list endpoint and searches it client-side:

```ts
const result = await api.get<AdminUser[]>(`${BASE}/admin/users${queryString({ limit: 100 })}`, {
  signal,
})
return result.data.find((u) => u.id === id) ?? null
```

`limit: 100` is the API's own ceiling, so raising it is not available. When the requested user is
not in that page, `.find()` returns `undefined`, the `?? null` turns it into a clean "no such
user", and the screen renders its empty state. Nothing errors, which is why this is quiet.

The hook is honest about its shape — its docblock says there is no `GET /admin/users/:id` and
that it deliberately does not invent one. The gap is the endpoint, not the hook's intent.

**Why pagination is the wrong fix.** Walking the cursor would make the screen correct and make
every visit fetch the entire user table to display one row. That is the right fix in
`useCategories`, where the data is a bounded reference set the tree needs in full, and the wrong
one here, where a single record is wanted.

**Proposed fix.** Add a real `GET /api/admin/users/:id`, authorized exactly as the list endpoint
is, scoped to the caller's organization, returning the one record. Then `useAdminUser` requests
it directly. The sibling routes under `/admin/users/:id/roles` already establish the path shape,
so this adds a sibling rather than a convention.

Worth confirming while implementing: whether the detail screen needs any field the list does not
carry. If it does, the new endpoint is the place to add it, and that strengthens the case for a
dedicated route over any client-side workaround.

**Tests the fix should carry.**

- Service and route tests for the new endpoint: found, not found, and **a record belonging to
  another organization, which must be indistinguishable from not found** — a 404, never a 403,
  since a 403 confirms the record exists to someone who may not know it.
- A regression test that fails on today's code: a user at position 101 or beyond resolves on the
  detail screen. Position is the whole defect, so the test has to place the record past the page
  boundary rather than assert on a short list.
- Authorization parity with the list endpoint, so the detail route cannot become the laxer of the
  two later.
