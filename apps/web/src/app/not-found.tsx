import { Button, EmptyState } from '@triyara/ui'
import { Compass } from 'lucide-react'
import Link from 'next/link'

/**
 * The 404 an unmatched URL actually reaches (TRY-BNP-PORTAL-01 §20).
 *
 * This file, not the one in `(app)`, is what Next serves for a URL that matches
 * no route: the group's copy is only reached by a `notFound()` call from inside
 * that group's segments. Without this the app fell back to Next's built-in page
 * - "404: This page could not be found." on a bare white background, outside
 * every layout - which reads as a crash rather than as one wrong URL.
 *
 * It cannot carry the authenticated shell. `(app)/layout.tsx` resolves the
 * session and organization server-side, and Next renders the root not-found
 * outside it; a 404 that forced an auth round trip to render would be worse
 * than one without navigation. So it gets the root layout - fonts, theme,
 * design system - plus one way back, and the in-shell variant handles the cases
 * a route raises deliberately.
 */
export default function NotFound() {
  return (
    <main className="grid min-h-dvh place-items-center p-gutter">
      <EmptyState
        icon={<Compass />}
        title="This page does not exist"
        description="The link may be out of date, or the record may have been removed. Nothing has been changed."
        action={
          <Button asChild variant="secondary">
            <Link href="/dashboard">Back to dashboard</Link>
          </Button>
        }
      />
    </main>
  )
}
