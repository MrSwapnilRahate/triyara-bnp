import { Button, EmptyState } from '@triyara/ui'
import { Compass } from 'lucide-react'
import Link from 'next/link'

/**
 * 404 inside the authenticated shell (TRY-BNP-PORTAL-01 §20).
 *
 * Reached when a route in this group calls `notFound()` - a detail page whose
 * record is gone, say - and it renders inside `(app)/layout.tsx`, so the
 * navigation, sidebar and organization all survive and the user is one click
 * from anywhere.
 *
 * It is NOT what an unmatched URL reaches. Next resolves those against the root
 * `app/not-found.tsx`, which is why that file exists too; the two are not
 * redundant. Nothing calls `notFound()` yet, so this is the destination for the
 * first route that does rather than a page in use today - which is the honest
 * description of it, and the reason the copy is shared with the root variant
 * rather than invented twice.
 */
export default function NotFound() {
  return (
    <div className="p-gutter">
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
    </div>
  )
}
