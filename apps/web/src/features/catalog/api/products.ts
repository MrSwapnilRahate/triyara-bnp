'use client'

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { CreateProductDto, ListProductsQuery, UpdateProductDto } from '@triyara/validation'

import { api, type ApiMeta, queryString } from '@/lib/api-client'
import { STALE_TIME } from '@/lib/query-client'

import type { Product, ProductListItem } from '../types'
import { catalogKeys } from './keys'

/**
 * The ONLY place a catalog product URL appears (TRY-BNP-PORTAL-01 §1, §24).
 * Grep for '/api/catalog' and every hit is in this directory.
 */
const BASE = '/api/catalog/products'

export interface ProductListResult {
  items: ProductListItem[]
  meta: ApiMeta
}

/**
 * `enabled: false` holds the request rather than sending a narrower one.
 *
 * A caller that has nothing to search for - a typeahead below its minimum
 * length, say - has no query to express that with. `limit: 0` reads like
 * "fetch nothing" and is not: it is sent, and the API rejects it, because the
 * smallest page it will serve is one.
 */
export function useProducts(query: Partial<ListProductsQuery>, options?: { enabled?: boolean }) {
  return useQuery({
    queryKey: catalogKeys.productList(query),
    queryFn: async ({ signal }): Promise<ProductListResult> => {
      const result = await api.get<ProductListItem[]>(`${BASE}${queryString(query)}`, { signal })
      return { items: result.data ?? [], meta: result.meta }
    },
    enabled: options?.enabled ?? true,
    staleTime: STALE_TIME.list,
    placeholderData: (previous) => previous,
  })
}

export interface ProductDetail {
  product: Product
  /** From the ETag. Every mutation needs it for If-Match. */
  version: number
}

export function useProduct(id: string | undefined) {
  return useQuery({
    queryKey: catalogKeys.product(id ?? ''),
    enabled: Boolean(id),
    queryFn: async ({ signal }): Promise<ProductDetail> => {
      const result = await api.get<Product>(`${BASE}/${id}`, { signal })
      // Prefer the ETag, but fall back to the record's own version so a missing
      // header cannot silently produce a 428 on the next write.
      return { product: result.data, version: result.version ?? result.data.version }
    },
    // Detail is never served stale: the If-Match version comes from here, and a
    // stale one guarantees a 412 the user cannot explain (§17).
    staleTime: STALE_TIME.detail,
  })
}

export function useCreateProduct() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (dto: CreateProductDto) => {
      const result = await api.post<Product>(BASE, dto)
      return result.data
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: catalogKeys.products() })
    },
  })
}

export function useUpdateProduct(id: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({ dto, version }: { dto: UpdateProductDto; version: number }) => {
      const result = await api.patch<Product>(`${BASE}/${id}`, dto, version)
      return { product: result.data, version: result.version ?? result.data.version }
    },
    onSuccess: (next) => {
      queryClient.setQueryData(catalogKeys.product(id), next)
      // Status and name appear in list columns, so the list is stale too.
      void queryClient.invalidateQueries({ queryKey: catalogKeys.products() })
    },
  })
}

/**
 * Undoes a soft delete. `manage Product` - ADMIN only. An exporter holds
 * create/update on the catalogue since F3, so undelete is guarded by the
 * stricter ability rather than riding along with the edit permission.
 */
export function useRestoreProduct() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({ id, version }: { id: string; version: number }) => {
      const result = await api.post<Product>(`${BASE}/${id}/restore`, undefined, { version })
      return result.data
    },
    onSuccess: (product) => {
      void queryClient.invalidateQueries({ queryKey: catalogKeys.product(product.id) })
      void queryClient.invalidateQueries({ queryKey: catalogKeys.products() })
    },
  })
}

export function useDeleteProduct() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({ id, version }: { id: string; version: number }) => {
      await api.delete(`${BASE}/${id}`, version)
      return id
    },
    onSuccess: (id) => {
      queryClient.removeQueries({ queryKey: catalogKeys.product(id) })
      void queryClient.invalidateQueries({ queryKey: catalogKeys.products() })
    },
  })
}
