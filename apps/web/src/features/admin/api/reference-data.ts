'use client'

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { api, queryString } from '@/lib/api-client'
import { STALE_TIME } from '@/lib/query-client'

import { adminKeys } from './keys'

// Commercial reference data: the payment terms and FX rates every quotation is
// priced against. Both were seeded and had no endpoint, so a deployment could
// not add a currency pair without writing SQL - and a quotation in a pair with
// no rate cannot be priced at all.

const BASE = '/api/v1'

export interface PaymentTerm {
  id: string
  code: string
  name: string
  description: string | null
  netDays: number | null
  advancePercent: string | null
  isActive: boolean
  sortOrder: number
  version: number
}

export interface ExchangeRate {
  id: string
  fromCurrency: string
  toCurrency: string
  rate: string
  effectiveFrom: string
  effectiveTo: string | null
  source: string
}

// ---- Payment terms ----

export function usePaymentTerms(query: { isActive?: string; limit?: string } = {}) {
  return useQuery({
    queryKey: adminKeys.paymentTerms(query),
    queryFn: async ({ signal }) => {
      const result = await api.get<PaymentTerm[]>(
        `${BASE}/payment-terms${queryString({ limit: '100', ...query })}`,
        { signal },
      )
      return result.data ?? []
    },
    staleTime: STALE_TIME.list,
  })
}

export interface NewPaymentTerm {
  code: string
  name: string
  description?: string
  netDays?: number
  advancePercent?: number
}

export function useCreatePaymentTerm() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (body: NewPaymentTerm) =>
      (await api.post<PaymentTerm>(`${BASE}/payment-terms`, body)).data,
    onSuccess: () => qc.invalidateQueries({ queryKey: [...adminKeys.all, 'payment-terms'] }),
  })
}

/**
 * Edits a term, including taking it out of use.
 *
 * `version` goes out as If-Match: two administrators editing the same term
 * must not silently overwrite each other, and the API refuses a stale one.
 */
export function useUpdatePaymentTerm() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({
      id,
      version,
      ...body
    }: Partial<NewPaymentTerm> & { id: string; version: number; isActive?: boolean }) =>
      (await api.patch<PaymentTerm>(`${BASE}/payment-terms/${id}`, body, version)).data,
    onSuccess: () => qc.invalidateQueries({ queryKey: [...adminKeys.all, 'payment-terms'] }),
  })
}

// ---- Exchange rates ----

export function useExchangeRates(query: { fromCurrency?: string; toCurrency?: string } = {}) {
  return useQuery({
    queryKey: adminKeys.exchangeRates(query),
    queryFn: async ({ signal }) => {
      const result = await api.get<ExchangeRate[]>(
        `${BASE}/exchange-rates${queryString({ limit: '100', ...query })}`,
        { signal },
      )
      return result.data ?? []
    },
    staleTime: STALE_TIME.list,
  })
}

export interface NewExchangeRate {
  fromCurrency: string
  toCurrency: string
  rate: number
  effectiveFrom: string
  effectiveTo?: string
}

export function useCreateExchangeRate() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (body: NewExchangeRate) =>
      (await api.post<ExchangeRate>(`${BASE}/exchange-rates`, body)).data,
    onSuccess: () => qc.invalidateQueries({ queryKey: [...adminKeys.all, 'exchange-rates'] }),
  })
}

/**
 * Ends a rate's validity. There is deliberately no "edit rate".
 *
 * A quotation resolves its rate by the date it was priced on, so overwriting a
 * figure would restate conversions already sent to a buyer. Closing the window
 * leaves every historical lookup answering exactly as it did.
 */
export function useCloseExchangeRate() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({ id, effectiveTo }: { id: string; effectiveTo: string }) =>
      (await api.patch<ExchangeRate>(`${BASE}/exchange-rates/${id}`, { effectiveTo })).data,
    onSuccess: () => qc.invalidateQueries({ queryKey: [...adminKeys.all, 'exchange-rates'] }),
  })
}
