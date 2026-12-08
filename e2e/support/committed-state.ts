import type { Page } from '@playwright/test'

/**
 * Loads the current URL again, so the next step reads committed state.
 *
 * THIS IS A WORKAROUND FOR AN APPLICATION DEFECT and should be deleted with it.
 *
 * The staff screens answer a successful mutation by setting a confirmation
 * message and calling `router.refresh()`, and that refresh is intermittently
 * dropped. When it is, the row is written - the API reports the new state and
 * loading the page again displays it - but the screen goes on rendering the
 * previous data indefinitely, underneath the message saying it was saved.
 *
 * Measured on Next 15.5.22 / React 19.2.8 against an idle, freshly seeded
 * database: of sixteen verification transitions, eleven re-rendered within
 * 1-6ms and five had still not re-rendered twenty seconds later. Immediately or
 * never, which is what a dropped update looks like rather than a slow one - so
 * waiting longer is not a fix, and a test that waits is simply a test that
 * fails a third of the time.
 *
 * A step that goes through here therefore asserts two things in sequence: the
 * confirmation, which proves the API accepted the request and fails loudly if
 * it refused, and then the persisted state once the page has been fetched
 * again. Reloading also hands the next step a current `version`, which is what
 * its `If-Match` header is built from - so it removes the stale-version race in
 * the same move.
 *
 * A fresh GET rather than `page.reload()`: reload repeats the request that
 * produced the current page, and after a server action that is a POST, which
 * replays the mutation.
 */
export async function reloadForCommittedState(page: Page): Promise<void> {
  await page.goto(page.url())
}
