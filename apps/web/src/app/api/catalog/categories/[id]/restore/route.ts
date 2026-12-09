import { requireAuth } from '@/auth/context'
import { enforceWriteLimit, etag, ok, requireIfMatch, route } from '@/lib/api'
import { categoryService } from '@/lib/catalog-service'

type Params = { params: Promise<{ id: string }> }

// POST /api/catalog/categories/:id/restore - undoes a soft delete. Authorized
// `manage Category`, so ADMIN only: EXPORTER holds create/update on the
// catalogue since F3, and undelete is deliberately not part of that grant.
//
// If-Match is required for the same reason it is on the delete: the version
// proves the caller is acting on the record they last read, so a stale tab
// cannot resurrect something another administrator has since changed.
export function POST(req: Request, { params }: Params) {
  return route(req, async (requestId) => {
    const auth = await requireAuth()
    enforceWriteLimit(auth.user.id)
    const { id } = await params
    const version = requireIfMatch(req)
    const record = await categoryService.restore({ ...auth, requestId }, id, version)
    return ok(record, { requestId, etag: etag(record.version) })
  })
}
