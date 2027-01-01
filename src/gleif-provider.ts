import { createHash } from 'node:crypto'
import { hasValidLeiChecksum } from './compare.js'
import type {
  EntityVerificationProvider, IdentifierType, ProviderLookup, ProviderLookupOptions,
  SourceEntityRecord, SourceEntityStatus, SourceRegistrationStatus, SourceRelationship,
} from './types.js'

/**
 * Direct GLEIF provider.
 *
 * GLEIF API behaviour this client is written against, observed 2026-09-10:
 *  - JSON:API at https://api.gleif.org/api/v1/, no authentication, CC0 licensed data.
 *  - `GET /lei-records/{lei}` answers an unknown OR malformed LEI with an **HTML** 404 page, while
 *    the Level 2 relationship endpoints answer with a JSON:API error body. Parsing is therefore
 *    guarded by status and content-type, and a parse failure is never reported as "not found".
 *  - No rate-limit headers are published, so callers self-throttle rather than relying on 429s.
 *
 * Only the identifier under verification is transmitted. Your own records are never sent.
 */
const BASE_URL = 'https://api.gleif.org/api/v1'
const DEFAULT_TIMEOUT_MS = 8_000
/** Defensive cap: a single LEI record is a few KB. Anything larger is treated as unusable. */
const MAX_RESPONSE_BYTES = 1_000_000

const REGISTRATION_STATUSES: SourceRegistrationStatus[] = [
  'ISSUED', 'LAPSED', 'RETIRED', 'ANNULLED', 'MERGED', 'DUPLICATE',
  'PENDING_TRANSFER', 'PENDING_ARCHIVAL', 'PENDING_VALIDATION',
]
const ENTITY_STATUSES: SourceEntityStatus[] = ['ACTIVE', 'INACTIVE', 'NULL']

const asRegistrationStatus = (v: unknown): SourceRegistrationStatus =>
  typeof v === 'string' && (REGISTRATION_STATUSES as string[]).includes(v) ? (v as SourceRegistrationStatus) : 'UNKNOWN'
const asEntityStatus = (v: unknown): SourceEntityStatus =>
  typeof v === 'string' && (ENTITY_STATUSES as string[]).includes(v) ? (v as SourceEntityStatus) : 'UNKNOWN'
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null)

type Json = Record<string, unknown>
const obj = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {})

interface FetchOutcome {
  kind: 'ok' | 'not_found' | 'unavailable'
  body?: Json
  rawText?: string
  reason?: string
  retryable?: boolean
}

/** One guarded request. Never throws; every failure class is represented in the return value. */
async function request(url: string, timeoutMs: number, outerSignal?: AbortSignal): Promise<FetchOutcome> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  const onAbort = () => controller.abort()
  outerSignal?.addEventListener('abort', onAbort)
  try {
    const res = await fetch(url, {
      method: 'GET',
      headers: {
        Accept: 'application/vnd.api+json, application/json',
        // Browsers set their own, and GLEIF's preflight does not allow a custom one.
        ...('window' in globalThis ? {} : { 'User-Agent': 'ventry-lei-check/0.1 (+https://github.com/mrvltechnologies/ventry-open)' }),
      },
      signal: controller.signal,
      cache: 'no-store',
    })

    if (res.status === 404) {
      // Level 1 answers HTML here; Level 2 answers JSON:API. Either way it means "no such resource".
      return { kind: 'not_found', reason: 'Source has no record for that identifier' }
    }
    if (res.status === 429) return { kind: 'unavailable', reason: 'Source rate-limited the request', retryable: true }
    if (res.status >= 500) return { kind: 'unavailable', reason: `Source returned ${res.status}`, retryable: true }
    if (!res.ok) return { kind: 'unavailable', reason: `Source returned ${res.status}`, retryable: false }

    const declared = Number(res.headers.get('content-length') ?? '0')
    if (declared > MAX_RESPONSE_BYTES) return { kind: 'unavailable', reason: 'Source response exceeded the size limit', retryable: false }

    const text = await res.text()
    if (text.length > MAX_RESPONSE_BYTES) return { kind: 'unavailable', reason: 'Source response exceeded the size limit', retryable: false }

    const contentType = res.headers.get('content-type') ?? ''
    if (!/json/i.test(contentType)) {
      return { kind: 'unavailable', reason: `Source returned ${contentType || 'an unknown content type'} instead of JSON`, retryable: false }
    }
    try {
      return { kind: 'ok', body: obj(JSON.parse(text)), rawText: text }
    } catch {
      // Malformed JSON is a source problem, never evidence that the entity does not exist.
      return { kind: 'unavailable', reason: 'Source returned a malformed JSON body', retryable: false }
    }
  } catch (e) {
    const aborted = e instanceof Error && e.name === 'AbortError'
    return {
      kind: 'unavailable',
      reason: aborted ? `Source did not respond within ${timeoutMs} ms` : 'Could not reach the source',
      retryable: true,
    }
  } finally {
    clearTimeout(timer)
    outerSignal?.removeEventListener('abort', onAbort)
  }
}

/** Level 2 is best-effort: a relationship failure never downgrades a successful Level 1 lookup. */
async function fetchRelationships(lei: string, timeoutMs: number, signal?: AbortSignal): Promise<SourceRelationship[]> {
  const out: SourceRelationship[] = []
  for (const kind of ['DIRECT_PARENT', 'ULTIMATE_PARENT'] as const) {
    const slug = kind === 'DIRECT_PARENT' ? 'direct-parent' : 'ultimate-parent'
    const parent = await request(`${BASE_URL}/lei-records/${encodeURIComponent(lei)}/${slug}`, timeoutMs, signal)
    if (parent.kind === 'ok') {
      const a = obj(obj(parent.body?.data).attributes)
      const entity = obj(a.entity)
      out.push({
        kind,
        lei: str(a.lei),
        legalName: str(obj(entity.legalName).name),
        jurisdiction: str(entity.jurisdiction),
        relationshipType: null,
        relationshipStatus: null,
        exceptionCategory: null,
        exceptionReason: null,
      })
      continue
    }
    if (parent.kind !== 'not_found') continue
    // No parent published — the entity may instead declare why it does not report one.
    const ex = await request(`${BASE_URL}/lei-records/${encodeURIComponent(lei)}/${slug}-reporting-exception`, timeoutMs, signal)
    if (ex.kind === 'ok') {
      const a = obj(obj(ex.body?.data).attributes)
      const category = str(a.category)
      const reason = str(a.reason)
      if (category || reason) {
        out.push({
          kind, lei: null, legalName: null, jurisdiction: null,
          relationshipType: null, relationshipStatus: null,
          exceptionCategory: category, exceptionReason: reason,
        })
      }
    }
  }
  return out
}

/** Deterministic hash over the raw response — the payload itself is never persisted. */
function hashRecord(rawText: string): string {
  return createHash('sha256').update(rawText).digest('hex')
}

export function normaliseGleifRecord(body: Json, rawText: string, relationships: SourceRelationship[]): SourceEntityRecord | null {
  const data = obj(body.data)
  const a = obj(data.attributes)
  const lei = str(a.lei)
  if (!lei) return null
  const entity = obj(a.entity)
  const registration = obj(a.registration)
  const legalName = obj(entity.legalName)
  const otherNames = Array.isArray(entity.otherNames)
    ? entity.otherNames.map((n) => str(obj(n).name)).filter((n): n is string => Boolean(n))
    : []
  return {
    sourceRecordId: lei,
    identifierType: 'LEI',
    identifierValue: lei,
    legalName: str(legalName.name),
    legalNameLanguage: str(legalName.language),
    otherNames,
    jurisdiction: str(entity.jurisdiction),
    legalFormCode: str(obj(entity.legalForm).id),
    entityStatus: asEntityStatus(entity.status),
    registrationStatus: asRegistrationStatus(registration.status),
    registrationAuthorityId: str(obj(entity.registeredAt).id),
    registrationNumber: str(entity.registeredAs),
    validationSource: str(registration.corroborationLevel),
    validatedAuthorityId: str(obj(registration.validatedAt).id),
    validatedAs: str(registration.validatedAs),
    sourceLastUpdatedAt: str(registration.lastUpdateDate),
    sourceNextRenewalAt: str(registration.nextRenewalDate),
    managingLou: str(registration.managingLou),
    relationships,
    rawResponseSha256: hashRecord(rawText),
  }
}

export class GleifProvider implements EntityVerificationProvider {
  readonly id = 'GLEIF_DIRECT' as const

  supports(identifierType: IdentifierType, value: string): boolean {
    return identifierType === 'LEI' && hasValidLeiChecksum(value)
  }

  async lookup(identifierType: IdentifierType, value: string, options: ProviderLookupOptions = {}): Promise<ProviderLookup> {
    const started = Date.now()
    const identifierValue = value.trim().toUpperCase()
    const base = { provider: this.id, identifierType, identifierValue }

    if (!this.supports(identifierType, identifierValue)) {
      return {
        ...base, lookupStatus: 'INVALID_IDENTIFIER', record: null, durationMs: Date.now() - started,
        failureReason: identifierType === 'LEI' ? 'Not a valid LEI (wrong shape or check digits); no request was made' : `GLEIF verifies LEIs, not ${identifierType}`,
      }
    }

    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
    const res = await request(`${BASE_URL}/lei-records/${encodeURIComponent(identifierValue)}`, timeoutMs, options.signal)

    if (res.kind === 'not_found') {
      return { ...base, lookupStatus: 'NOT_FOUND', record: null, durationMs: Date.now() - started, failureReason: res.reason }
    }
    if (res.kind === 'unavailable') {
      return { ...base, lookupStatus: 'SOURCE_UNAVAILABLE', record: null, durationMs: Date.now() - started, failureReason: res.reason, retryable: res.retryable }
    }

    const relationships = options.includeRelationships
      ? await fetchRelationships(identifierValue, timeoutMs, options.signal)
      : []
    const record = normaliseGleifRecord(res.body ?? {}, res.rawText ?? '', relationships)
    if (!record) {
      return { ...base, lookupStatus: 'SOURCE_UNAVAILABLE', record: null, durationMs: Date.now() - started, failureReason: 'Source returned a record without an identifier', retryable: false }
    }
    return { ...base, lookupStatus: 'FOUND', record, durationMs: Date.now() - started }
  }
}
