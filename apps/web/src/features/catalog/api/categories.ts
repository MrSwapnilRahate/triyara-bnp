'use client'

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { CreateCategoryDto, ListCategoriesQuery, UpdateCategoryDto } from '@triyara/validation'

import { api, queryString } from '@/lib/api-client'
import { STALE_TIME } from '@/lib/query-client'

import type { Category } from '../types'
import { catalogKeys } from './keys'

/**
 * The ONLY place a category URL appears, matching products.ts
 * (TRY-BNP-PORTAL-01 §1, §24).
 *
 * These hooks lived in `reference.ts` while the tree was read-only and
 * categories were, in effect, reference data. They are not: a category is a
 * first-class catalogue record with its own `Category` subject, its own
 * optimistic-concurrency version, and - since F3 - its own set of writers.
 * `ReferenceData` is the subject that stayed ADMIN-only, so keeping category
 * hooks in a file named after it invited exactly the wrong conclusion.
 */
const BASE = '/api/catalog/categories'

/** The API's own ceiling on `limit`; asking for more is rejected. */
const CATEGORY_PAGE_SIZE = 100

/** Safety bound on the cursor walk below, not a product limit. */
const MAX_CATEGORY_PAGES = 100

/**
 * Cached for 30 minutes (§17). Categories change rarely and are read by nearly
 * every screen - refetching the list per product page would be pure waste.
 */
export function useCategories(query: Partial<ListCategoriesQuery> = {}) {
  return useQuery({
    queryKey: catalogKeys.categoryList(query),
    queryFn: async ({ signal }) => {
      // Every category, by following the cursor - not the first page of them.
      //
      // 100 is the API's hard cap on a page, and the old code requested that
      // and stopped, discarding `nextCursor` without reading it. Both consumers
      // need the whole set rather than a page: the tree assembles a hierarchy,
      // and a node whose parent is missing is promoted to a root, so a truncated
      // list silently redraws the shape of the catalogue. The form's parent
      // picker has the same need - a category it never fetched cannot be chosen
      // as a parent, and an existing one outside the page renders as the
      // placeholder.
      const items: Category[] = []
      let cursor: string | undefined

      // Bounded rather than `while (cursor)`: an API that returned a cursor
      // pointing at itself would otherwise hang the screen with no way out.
      // 10,000 categories is far past anything this UI can usefully render, so
      // reaching the bound means something is wrong upstream, not that a real
      // catalogue got truncated.
      for (let page = 0; page < MAX_CATEGORY_PAGES; page++) {
        const result = await api.get<Category[]>(
          `${BASE}${queryString({ limit: CATEGORY_PAGE_SIZE, ...query, ...(cursor ? { cursor } : {}) })}`,
          { signal },
        )
        items.push(...(result.data ?? []))

        const next = result.meta.pagination?.nextCursor
        if (!next) return { items, nextCursor: null }
        cursor = next
      }

      // Exhausted the bound with a cursor still outstanding. Returning it is
      // honest - the list is incomplete and says so - where `null` would claim
      // completeness this cannot vouch for.
      return { items, nextCursor: cursor ?? null }
    },
    staleTime: STALE_TIME.reference,
  })
}

export interface CategoryDetail {
  category: Category
  /** From the ETag. Every mutation needs it for If-Match. */
  version: number
}

/**
 * Never served stale, for the reason `useProduct` is not: the If-Match version
 * comes from here, and a stale one guarantees a 412 the user cannot explain.
 */
export function useCategory(id: string | undefined) {
  return useQuery({
    queryKey: catalogKeys.category(id ?? ''),
    enabled: Boolean(id),
    queryFn: async ({ signal }): Promise<CategoryDetail> => {
      const result = await api.get<Category>(`${BASE}/${id}`, { signal })
      // Prefer the ETag, but fall back to the record's own version so a missing
      // header cannot silently produce a 428 on the next write.
      return { category: result.data, version: result.version ?? result.data.version }
    },
    staleTime: STALE_TIME.detail,
  })
}

export function useCreateCategory() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (dto: CreateCategoryDto) => {
      const result = await api.post<Category>(BASE, dto)
      return result.data
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: catalogKeys.categories() })
    },
  })
}

/**
 * Invalidates the whole category collection rather than this one record.
 *
 * Renaming or re-parenting a category rewrites the materialised `path` and
 * `depth` of every descendant in the same transaction, so a cached sibling or
 * child is stale too - and the tree reads the list, not the detail. Products
 * carry a category name in their list columns, so those go as well.
 */
export function useUpdateCategory(id: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({ dto, version }: { dto: UpdateCategoryDto; version: number }) => {
      const result = await api.patch<Category>(`${BASE}/${id}`, dto, version)
      return { category: result.data, version: result.version ?? result.data.version }
    },
    onSuccess: (next) => {
      queryClient.setQueryData(catalogKeys.category(id), next)
      void queryClient.invalidateQueries({ queryKey: catalogKeys.categories() })
      void queryClient.invalidateQueries({ queryKey: catalogKeys.products() })
    },
  })
}

/**
 * Undoes a soft delete. `manage Category` - ADMIN only. An exporter holds
 * create/update on the catalogue since F3, so undelete is guarded by the
 * stricter ability rather than riding along with the edit permission.
 */
export function useRestoreCategory() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({ id, version }: { id: string; version: number }) => {
      const result = await api.post<Category>(`${BASE}/${id}/restore`, undefined, { version })
      return result.data
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: catalogKeys.categories() })
    },
  })
}
