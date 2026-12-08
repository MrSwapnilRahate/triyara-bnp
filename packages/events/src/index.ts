// Webhook-ready domain events (TRY-BNP-API-01). V1 exposes no webhooks; every state
// change is emitted on this in-process bus, which later subscribers (Activity
// persistence, Inngest, webhooks) attach to without re-instrumentation.
export interface DomainEvent<T = unknown> {
  readonly id: string
  readonly type: string
  readonly occurredAt: string
  readonly organizationId: string
  readonly actor: { readonly type: 'user' | 'system'; readonly id: string | null }
  readonly data: T
}

export interface EventBus {
  emit<T>(event: DomainEvent<T>): Promise<void>
}

export interface EventInput<T> {
  type: string
  organizationId: string
  actorId: string | null
  data: T
}

/**
 * The prefix a non-human actor's id carries.
 *
 * Four of them exist - public supplier and buyer registration, website
 * enquiries and the scheduled expiry sweep - and none of them is a person. The
 * convention predates this function; what was missing was this function
 * honouring it.
 */
const SYSTEM_ACTOR_PREFIX = 'system:'

/**
 * Who, or what, an event is attributed to.
 *
 * A null id has always meant the system. An id beginning `system:` means it
 * too, and did not use to: every non-null id was classified as a user, so an
 * activity raised by the nightly expiry sweep - or by a stranger submitting a
 * public registration form - was rendered to staff as "a user" having done it.
 * That is an audit trail saying something untrue about who acted.
 *
 * The id is kept either way. Which sentinel acted is worth recording; it is
 * only the classification that was wrong.
 */
function actorFor(actorId: string | null): DomainEvent['actor'] {
  if (!actorId) return { type: 'system', id: null }
  if (actorId.startsWith(SYSTEM_ACTOR_PREFIX)) return { type: 'system', id: actorId }
  return { type: 'user', id: actorId }
}

export function makeEvent<T>(input: EventInput<T>): DomainEvent<T> {
  return {
    id: `evt_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`,
    type: input.type,
    occurredAt: new Date().toISOString(),
    organizationId: input.organizationId,
    actor: actorFor(input.actorId),
    data: input.data,
  }
}

export interface EventLogger {
  info(obj: Record<string, unknown>, msg: string): void
}

// Default V1 bus: structured-logs each event. Swap/extend with real subscribers later.
export function createLoggingEventBus(logger: EventLogger): EventBus {
  return {
    emit(event) {
      logger.info(
        { event: event.type, id: event.id, organizationId: event.organizationId, data: event.data },
        'domain.event',
      )
      return Promise.resolve()
    },
  }
}
