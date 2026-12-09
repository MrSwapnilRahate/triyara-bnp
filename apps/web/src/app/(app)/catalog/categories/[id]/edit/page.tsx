'use client'

import { Skeleton } from '@triyara/ui'
import { use } from 'react'

import { InlineQueryError } from '@/components/data/query-boundary'
import { useCategory } from '@/features/catalog/api/categories'
import { CategoryForm } from '@/features/catalog/components/category-form'

/**
 * A client page: the form needs both the record and the ETag version, and the
 * version must come from a freshly-validated query. Prefetching this on the
 * server and hydrating a stale version would guarantee a 412 (§17).
 */
export default function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params)
  const query = useCategory(id)

  if (query.isPending)
    return (
      <div className="p-gutter">
        <Skeleton className="mx-auto h-96 max-w-3xl" />
      </div>
    )
  if (query.isError)
    return (
      <div className="p-gutter">
        <InlineQueryError error={query.error} onRetry={() => void query.refetch()} />
      </div>
    )

  return <CategoryForm category={query.data.category} version={query.data.version} />
}
