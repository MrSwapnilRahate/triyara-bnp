'use client'

import {
  Alert,
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Input,
  Label,
  PageHeader,
  Skeleton,
  useToast,
} from '@triyara/ui'
import { useState } from 'react'

import { InlineQueryError } from '@/components/data/query-boundary'
import { useAbility } from '@/lib/ability-context'
import { describeApiError } from '@/lib/api-error'

import {
  type ExchangeRate,
  type PaymentTerm,
  useCloseExchangeRate,
  useCreateExchangeRate,
  useCreatePaymentTerm,
  useExchangeRates,
  usePaymentTerms,
  useUpdatePaymentTerm,
} from '../api/reference-data'

/**
 * The commercial reference data every quotation is priced against.
 *
 * Both lists were seeded and had no screen, so changing either meant writing
 * SQL against production - and a currency pair with no rate cannot be quoted
 * at all.
 *
 * One page rather than two, because they are read together: the question an
 * operator arrives with is "can I quote this buyer in their currency, on our
 * usual terms", and that is answered by seeing both.
 */
export function ReferenceData() {
  const ability = useAbility()
  const canManage = ability.can('manage', 'Organization')

  return (
    <>
      <PageHeader
        title="Quotation reference data"
        description="The payment terms and exchange rates every quotation is priced against."
      />
      <div className="space-y-gutter p-gutter">
        {canManage ? null : (
          <Alert tone="info">
            You can see this configuration but not change it. Payment terms and exchange rates
            decide what every future quotation is worth, so editing them is an administrator&rsquo;s
            job.
          </Alert>
        )}
        <PaymentTermsCard canManage={canManage} />
        <ExchangeRatesCard canManage={canManage} />
      </div>
    </>
  )
}

function PaymentTermsCard({ canManage }: { canManage: boolean }) {
  const terms = usePaymentTerms()
  const create = useCreatePaymentTerm()
  const update = useUpdatePaymentTerm()
  const toast = useToast()

  const [code, setCode] = useState('')
  const [name, setName] = useState('')
  const [netDays, setNetDays] = useState('')

  async function add() {
    try {
      await create.mutateAsync({
        code: code.trim().toUpperCase(),
        name: name.trim(),
        ...(netDays.trim() === '' ? {} : { netDays: Number(netDays) }),
      })
      setCode('')
      setName('')
      setNetDays('')
      toast.success('Payment term added')
    } catch (error) {
      const described = describeApiError(error)
      toast.error(described.title, {
        ...(described.description ? { description: described.description } : {}),
        ...(described.requestId ? { requestId: described.requestId } : {}),
      })
    }
  }

  async function setActive(term: PaymentTerm, isActive: boolean) {
    try {
      await update.mutateAsync({ id: term.id, version: term.version, isActive })
      toast.success(isActive ? 'Term back in use' : 'Term withdrawn from new quotations')
    } catch (error) {
      const described = describeApiError(error)
      toast.error(described.title, {
        ...(described.description ? { description: described.description } : {}),
        ...(described.requestId ? { requestId: described.requestId } : {}),
      })
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Payment terms</CardTitle>
      </CardHeader>
      <CardContent className="space-y-gutter">
        {terms.isError ? (
          <InlineQueryError error={terms.error} onRetry={() => void terms.refetch()} />
        ) : terms.isPending ? (
          <Skeleton className="h-24 w-full" />
        ) : terms.data.length === 0 ? (
          <p className="text-sm text-content-muted">
            No payment terms yet. A quotation can still be raised without one.
          </p>
        ) : (
          <ul aria-label="Payment terms" className="divide-y divide-line">
            {terms.data.map((term) => (
              <li
                key={term.id}
                className="flex flex-wrap items-center justify-between gap-gap py-2"
              >
                <div className="min-w-0">
                  <p className="text-sm text-content">
                    <span className="font-mono">{term.code}</span> — {term.name}
                    {term.netDays === null ? null : (
                      <span className="text-content-muted"> · net {term.netDays} days</span>
                    )}
                  </p>
                </div>
                <div className="flex items-center gap-gap">
                  <Badge tone={term.isActive ? 'success' : 'neutral'} size="sm">
                    {term.isActive ? 'In use' : 'Withdrawn'}
                  </Badge>
                  {canManage ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={update.isPending}
                      onClick={() => void setActive(term, !term.isActive)}
                    >
                      {term.isActive ? 'Withdraw' : 'Restore'}
                    </Button>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        )}

        {canManage ? (
          <div className="grid gap-gap sm:grid-cols-4">
            <div>
              <Label htmlFor="term-code">Code</Label>
              <Input
                id="term-code"
                value={code}
                placeholder="NET30"
                onChange={(e) => setCode(e.target.value)}
              />
            </div>
            <div className="sm:col-span-2">
              <Label htmlFor="term-name">Name</Label>
              <Input
                id="term-name"
                value={name}
                placeholder="Net 30 days from invoice"
                onChange={(e) => setName(e.target.value)}
              />
            </div>
            <div>
              <Label htmlFor="term-net">Net days</Label>
              <Input
                id="term-net"
                inputMode="numeric"
                value={netDays}
                placeholder="30"
                onChange={(e) => setNetDays(e.target.value)}
              />
            </div>
            <div className="sm:col-span-4">
              <Button
                type="button"
                disabled={create.isPending || code.trim() === '' || name.trim() === ''}
                onClick={() => void add()}
              >
                Add payment term
              </Button>
            </div>
          </div>
        ) : null}
      </CardContent>
    </Card>
  )
}

function ExchangeRatesCard({ canManage }: { canManage: boolean }) {
  const rates = useExchangeRates()
  const create = useCreateExchangeRate()
  const close = useCloseExchangeRate()
  const toast = useToast()

  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [rate, setRate] = useState('')
  const [effectiveFrom, setEffectiveFrom] = useState('')
  /** Which rate's close date is being chosen, and the date chosen. */
  const [closing, setClosing] = useState<{ id: string; on: string } | null>(null)

  async function add() {
    try {
      await create.mutateAsync({
        fromCurrency: from.trim().toUpperCase(),
        toCurrency: to.trim().toUpperCase(),
        rate: Number(rate),
        effectiveFrom: new Date(effectiveFrom).toISOString(),
      })
      setFrom('')
      setTo('')
      setRate('')
      setEffectiveFrom('')
      toast.success('Exchange rate added')
    } catch (error) {
      const described = describeApiError(error)
      toast.error(described.title, {
        ...(described.description ? { description: described.description } : {}),
        ...(described.requestId ? { requestId: described.requestId } : {}),
      })
    }
  }

  /**
   * Ends a rate on a date the operator chooses, not simply now.
   *
   * Closing at the current moment is the wrong default when the replacement
   * starts later: between the two there is no rate covering the pair, and
   * `findRateOn` returns nothing - so a quotation in that pair cannot be
   * priced at all until the new rate begins. Choosing the date lets the close
   * meet the replacement exactly, leaving no gap.
   */
  async function closeRate(row: ExchangeRate, on: string) {
    try {
      // Parsed as a plain date, then sent as an instant. The API refuses a
      // close at or before the rate opened, and refuses a rate that is already
      // closed; this only stops the obvious mistakes before the round trip.
      await close.mutateAsync({ id: row.id, effectiveTo: new Date(on).toISOString() })
      setClosing(null)
      toast.success('Rate closed. Quotations already priced are unchanged.')
    } catch (error) {
      const described = describeApiError(error)
      toast.error(described.title, {
        ...(described.description ? { description: described.description } : {}),
        ...(described.requestId ? { requestId: described.requestId } : {}),
      })
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Exchange rates</CardTitle>
      </CardHeader>
      <CardContent className="space-y-gutter">
        <p className="text-xs text-content-muted">
          A quotation converts at the rate whose window covers the day it was priced. Correcting a
          rate therefore means closing the current one and adding its replacement — editing the
          figure in place would restate offers already sent. Closing is once and for all: a closed
          rate cannot be reopened or moved. Choose a close date that meets the replacement&rsquo;s
          start, or the pair has no rate in between and cannot be quoted.
        </p>

        {rates.isError ? (
          <InlineQueryError error={rates.error} onRetry={() => void rates.refetch()} />
        ) : rates.isPending ? (
          <Skeleton className="h-24 w-full" />
        ) : rates.data.length === 0 ? (
          <p className="text-sm text-content-muted">
            No exchange rates yet. A quotation in a pair with no rate cannot be priced.
          </p>
        ) : (
          <ul aria-label="Exchange rates" className="divide-y divide-line">
            {rates.data.map((row) => {
              const open = row.effectiveTo === null
              return (
                <li
                  key={row.id}
                  className="flex flex-wrap items-center justify-between gap-gap py-2"
                >
                  <p className="text-sm text-content">
                    <span className="font-mono">
                      {row.fromCurrency}/{row.toCurrency}
                    </span>{' '}
                    {row.rate}
                    <span className="text-content-muted">
                      {' '}
                      · from {new Date(row.effectiveFrom).toLocaleDateString()}
                      {open ? '' : ` to ${new Date(row.effectiveTo!).toLocaleDateString()}`}
                    </span>
                  </p>
                  <div className="flex items-center gap-gap">
                    <Badge tone={open ? 'success' : 'neutral'} size="sm">
                      {open ? 'Current' : 'Closed'}
                    </Badge>
                    {canManage && open ? (
                      closing?.id === row.id ? (
                        <span className="flex items-center gap-gap-xs">
                          <Label htmlFor={`close-on-${row.id}`} className="sr-only">
                            Close this rate on
                          </Label>
                          <Input
                            id={`close-on-${row.id}`}
                            type="date"
                            value={closing.on}
                            onChange={(e) => setClosing({ id: row.id, on: e.target.value })}
                          />
                          <Button
                            type="button"
                            size="sm"
                            disabled={
                              close.isPending ||
                              closing.on === '' ||
                              // The API refuses this too; stopping it here
                              // saves a round trip and names the problem.
                              new Date(closing.on) <= new Date(row.effectiveFrom)
                            }
                            onClick={() => void closeRate(row, closing.on)}
                          >
                            Confirm
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            onClick={() => setClosing(null)}
                          >
                            Cancel
                          </Button>
                        </span>
                      ) : (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          disabled={close.isPending}
                          onClick={() =>
                            setClosing({ id: row.id, on: new Date().toISOString().slice(0, 10) })
                          }
                        >
                          Close
                        </Button>
                      )
                    ) : null}
                  </div>
                </li>
              )
            })}
          </ul>
        )}

        {canManage ? (
          <div className="grid gap-gap sm:grid-cols-4">
            <div>
              <Label htmlFor="rate-from">From</Label>
              <Input
                id="rate-from"
                value={from}
                placeholder="USD"
                maxLength={3}
                onChange={(e) => setFrom(e.target.value)}
              />
            </div>
            <div>
              <Label htmlFor="rate-to">To</Label>
              <Input
                id="rate-to"
                value={to}
                placeholder="INR"
                maxLength={3}
                onChange={(e) => setTo(e.target.value)}
              />
            </div>
            <div>
              <Label htmlFor="rate-value">Rate</Label>
              <Input
                id="rate-value"
                inputMode="decimal"
                value={rate}
                placeholder="83.25"
                onChange={(e) => setRate(e.target.value)}
              />
            </div>
            <div>
              <Label htmlFor="rate-from-date">Effective from</Label>
              <Input
                id="rate-from-date"
                type="date"
                value={effectiveFrom}
                onChange={(e) => setEffectiveFrom(e.target.value)}
              />
            </div>
            <div className="sm:col-span-4">
              <Button
                type="button"
                disabled={
                  create.isPending ||
                  from.trim().length !== 3 ||
                  to.trim().length !== 3 ||
                  rate.trim() === '' ||
                  effectiveFrom === ''
                }
                onClick={() => void add()}
              >
                Add exchange rate
              </Button>
            </div>
          </div>
        ) : null}
      </CardContent>
    </Card>
  )
}
