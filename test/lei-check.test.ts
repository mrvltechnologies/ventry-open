import { afterEach, describe, expect, it, vi } from 'vitest'
import { compareJurisdiction, compareLegalName, compareRegistrationNumber, hasValidLeiChecksum, isValidLeiFormat } from '../src/compare.js'
import { GleifProvider, normaliseGleifRecord } from '../src/gleif-provider.js'
import { describeVerification, verifyIdentity } from '../src/verify.js'
import type { LocalIdentityFacts, ProviderLookup, SourceRelationship } from '../src/types.js'

// ---------------------------------------------------------------------------
// Fixtures follow the shape of live GLEIF JSON:API responses. The LEIs are real public
// identifiers; the record contents below are test data, not current GLEIF values.
// ---------------------------------------------------------------------------
const TESCO = '2138002P5RNKC5W2JZ46'
const GLEIF_SELF = '506700GE1G29325QX363'
const HSBC_BANK = 'MP6I5ZYZBEU3UXPYFY54'
const HSBC_HOLDINGS = 'MLU0ZO3ML4LN2LL2TL39'
const LAPSED = '743700NNVTCJHS9CMU09'
const RETIRED_INACTIVE = '9845008BE98P068BC331'
const DUPLICATE = '98450082B7D64888EE36'

function record(over: Record<string, unknown> = {}, entityOver: Record<string, unknown> = {}, regOver: Record<string, unknown> = {}) {
  return {
    data: {
      type: 'lei-records',
      id: TESCO,
      attributes: {
        lei: TESCO,
        entity: {
          legalName: { name: 'TESCO PLC', language: 'en' },
          otherNames: [],
          jurisdiction: 'GB',
          legalForm: { id: 'H0PO', other: null },
          status: 'ACTIVE',
          registeredAs: '00445790',
          registeredAt: { id: 'RA000585', other: null },
          ...entityOver,
        },
        registration: {
          status: 'ISSUED',
          lastUpdateDate: '2026-04-23T05:00:06Z',
          nextRenewalDate: '2027-03-15T00:00:00Z',
          managingLou: '213800WAVVOPS85N2205',
          corroborationLevel: 'FULLY_CORROBORATED',
          validatedAt: { id: 'RA000585', other: null },
          validatedAs: '00445790',
          ...regOver,
        },
        ...over,
      },
    },
  }
}

const LOCAL: LocalIdentityFacts = { legalName: 'Tesco PLC', registrationNumber: '00445790', jurisdiction: 'GB' }

function lookupFrom(body: unknown, relationships: SourceRelationship[] = []): ProviderLookup {
  const raw = JSON.stringify(body)
  const rec = normaliseGleifRecord(body as Record<string, unknown>, raw, relationships)
  return { provider: 'GLEIF_DIRECT', identifierType: 'LEI', identifierValue: TESCO, lookupStatus: 'FOUND', record: rec, durationMs: 12 }
}

/** Installs a fetch stub and returns the URLs it was called with. */
function stubFetch(handler: (url: string) => { status?: number; body?: unknown; text?: string; contentType?: string } | Promise<never>) {
  const calls: string[] = []
  vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
    const url = String(input)
    calls.push(url)
    const r = await handler(url)
    const text = r.text ?? JSON.stringify(r.body ?? {})
    return new Response(text, {
      status: r.status ?? 200,
      headers: { 'content-type': r.contentType ?? 'application/vnd.api+json' },
    })
  })
  return calls
}

afterEach(() => vi.unstubAllGlobals())

// ---------------------------------------------------------------------------
describe('LEI syntax and checksum', () => {
  it('accepts the ISO 17442 shape and rejects everything else', () => {
    expect(isValidLeiFormat(TESCO)).toBe(true)
    expect(isValidLeiFormat('2138002P5RNKC5W2JZ4')).toBe(false)     // 19 chars
    expect(isValidLeiFormat('2138002P5RNKC5W2JZAB')).toBe(false)    // check digits not numeric
    expect(isValidLeiFormat('not-an-lei')).toBe(false)
    expect(isValidLeiFormat('')).toBe(false)
  })
  it('validates ISO 7064 MOD 97-10 check digits on real LEIs', () => {
    for (const lei of [TESCO, GLEIF_SELF, HSBC_BANK, HSBC_HOLDINGS, LAPSED]) {
      expect(hasValidLeiChecksum(lei), lei).toBe(true)
    }
    expect(hasValidLeiChecksum('2138002P5RNKC5W2JZ47')).toBe(false)  // transposed check digit
  })
})

describe('deterministic name comparison', () => {
  it('matches exactly, then by case, punctuation and legal form — recording the stage', () => {
    expect(compareLegalName('TESCO PLC', 'TESCO PLC')).toMatchObject({ outcome: 'MATCH', stage: 'EXACT' })
    expect(compareLegalName('Tesco PLC', 'TESCO PLC')).toMatchObject({ outcome: 'MATCH', stage: 'CASE_INSENSITIVE' })
    expect(compareLegalName('Tesco P.L.C.', 'TESCO PLC')).toMatchObject({ outcome: 'MATCH', stage: 'PUNCTUATION_NORMALISED' })
    expect(compareLegalName('Tesco', 'TESCO PLC')).toMatchObject({ outcome: 'MATCH', stage: 'SUFFIX_NORMALISED' })
    expect(compareLegalName('Acme Holdings Limited', 'Acme Holdings Ltd')).toMatchObject({ outcome: 'MATCH', stage: 'SUFFIX_NORMALISED' })
    // intra-word marks are deleted, separators become spaces — both must normalise
    expect(compareLegalName("O'Brien Systems Ltd", 'OBrien Systems Ltd')).toMatchObject({ outcome: 'MATCH', stage: 'PUNCTUATION_NORMALISED' })
    expect(compareLegalName('Smith-Jones Ltd', 'Smith Jones Ltd')).toMatchObject({ outcome: 'MATCH', stage: 'PUNCTUATION_NORMALISED' })
  })
  it('treats a materially different name as a difference, never a loose match', () => {
    expect(compareLegalName('Tesco Bank PLC', 'TESCO PLC')).toMatchObject({ outcome: 'DIFFERS', stage: 'NO_MATCH' })
    expect(compareLegalName('Northwind Traders Limited', 'TESCO PLC').outcome).toBe('DIFFERS')
  })
  it('never guesses when either side is absent', () => {
    expect(compareLegalName(null, 'TESCO PLC').outcome).toBe('NOT_COMPARABLE')
    expect(compareLegalName('Tesco PLC', null).outcome).toBe('NOT_COMPARABLE')
  })
})

describe('registration number and jurisdiction comparison', () => {
  it('matches Companies House numbers with and without zero padding', () => {
    expect(compareRegistrationNumber('00445790', '00445790').outcome).toBe('MATCH')
    expect(compareRegistrationNumber('445790', '00445790')).toMatchObject({ outcome: 'MATCH', reason: 'Match ignoring leading zeros' })
    expect(compareRegistrationNumber('0044-5790', '00445790').outcome).toBe('MATCH')
  })
  it('flags a genuinely different number', () => {
    expect(compareRegistrationNumber('12345678', '00445790').outcome).toBe('DIFFERS')
  })
  it('compares jurisdiction on the country part and never on a service country', () => {
    expect(compareJurisdiction('GB', 'GB').outcome).toBe('MATCH')
    expect(compareJurisdiction('US', 'US-DE')).toMatchObject({ outcome: 'MATCH' })
    expect(compareJurisdiction('IE', 'GB').outcome).toBe('DIFFERS')
    expect(compareJurisdiction(null, 'GB').outcome).toBe('NOT_COMPARABLE')
  })
})

describe('verification semantics', () => {
  it('a current, corroborated record with matching facts is VERIFIED', () => {
    const v = verifyIdentity(lookupFrom(record()), LOCAL)
    expect(v.verificationStatus).toBe('VERIFIED')
    expect(v.lookupStatus).toBe('FOUND')
    expect(v.legalNameMatch).toBe('MATCH')
    expect(v.registrationNumberMatch).toBe('MATCH')
    expect(v.jurisdictionMatch).toBe('MATCH')
    expect(v.discrepancies).toEqual([])
    expect(v.identifierStatus).toBe('ISSUED')
    expect(v.entityStatus).toBe('ACTIVE')
    expect(v.validationSource).toBe('FULLY_CORROBORATED')
    expect(v.registrationAuthorityId).toBe('RA000585')
    expect(v.rawResponseSha256).toMatch(/^[0-9a-f]{64}$/)
  })
  it('a harmless formatting difference still verifies and records how it matched', () => {
    const v = verifyIdentity(lookupFrom(record()), { ...LOCAL, legalName: 'Tesco P.L.C.' })
    expect(v.verificationStatus).toBe('VERIFIED')
    expect(v.legalNameMatchStage).toBe('PUNCTUATION_NORMALISED')
    expect(v.discrepancies).toEqual([])
  })
  it('a material name difference is VERIFIED_WITH_DIFFERENCES and keeps both values', () => {
    const v = verifyIdentity(lookupFrom(record()), { ...LOCAL, legalName: 'Tesco Bank PLC' })
    expect(v.verificationStatus).toBe('VERIFIED_WITH_DIFFERENCES')
    const d = v.discrepancies.find((x) => x.type === 'LEGAL_NAME_DIFFERS')!
    expect(d).toMatchObject({ severity: 'material', expected: 'Tesco Bank PLC', observed: 'TESCO PLC' })
  })
  it('a registration-number mismatch is material and is not called fraud', () => {
    const v = verifyIdentity(lookupFrom(record()), { ...LOCAL, registrationNumber: '12345678' })
    expect(v.verificationStatus).toBe('VERIFIED_WITH_DIFFERENCES')
    const d = v.discrepancies.find((x) => x.type === 'REGISTRATION_NUMBER_DIFFERS')!
    expect(d.severity).toBe('material')
    expect(d.explanation).toMatch(/not by itself evidence of wrongdoing/)
  })
  it('a jurisdiction difference is a warning, because a head office may differ from the legal seat', () => {
    const v = verifyIdentity(lookupFrom(record()), { ...LOCAL, jurisdiction: 'IE' })
    expect(v.discrepancies.find((x) => x.type === 'JURISDICTION_DIFFERS')!.severity).toBe('warning')
  })
  it('nothing comparable locally yields PARTIALLY_VERIFIED, never VERIFIED', () => {
    const v = verifyIdentity(lookupFrom(record()), { legalName: null, registrationNumber: null, jurisdiction: null })
    expect(v.verificationStatus).toBe('PARTIALLY_VERIFIED')
    expect(v.legalNameMatchReason).toMatch(/No legal name in your records/)
  })
  it('a lapsed LEI is never VERIFIED, however well the name matches', () => {
    const v = verifyIdentity(lookupFrom(record({}, {}, { status: 'LAPSED' })), LOCAL)
    expect(v.verificationStatus).toBe('LAPSED_LEI')
    expect(v.legalNameMatch).toBe('MATCH')
    expect(v.discrepancies[0]).toMatchObject({ type: 'LEI_LAPSED', severity: 'warning' })
    expect(v.discrepancies[0]!.explanation).toMatch(/remains the entity’s identifier/)
  })
  it('retired, annulled, archival and merged all resolve to RETIRED_LEI', () => {
    for (const status of ['RETIRED', 'ANNULLED', 'PENDING_ARCHIVAL', 'MERGED']) {
      expect(verifyIdentity(lookupFrom(record({}, {}, { status })), LOCAL).verificationStatus).toBe('RETIRED_LEI')
    }
  })
  it('a duplicate record is called out explicitly', () => {
    const v = verifyIdentity(lookupFrom(record({}, {}, { status: 'DUPLICATE' })), LOCAL)
    expect(v.verificationStatus).toBe('DUPLICATE_LEI')
    expect(v.discrepancies[0]!.type).toBe('LEI_DUPLICATE')
  })
  it('an inactive legal entity is surfaced even when the LEI is current', () => {
    const v = verifyIdentity(lookupFrom(record({}, { status: 'INACTIVE' })), LOCAL)
    expect(v.verificationStatus).toBe('ENTITY_INACTIVE')
    expect(v.discrepancies[0]!.severity).toBe('material')
  })
  it('a pending transfer is still a maintained identifier', () => {
    expect(verifyIdentity(lookupFrom(record({}, {}, { status: 'PENDING_TRANSFER' })), LOCAL).verificationStatus).toBe('VERIFIED')
  })
  it('an unrecognised future lifecycle value refuses to claim VERIFIED', () => {
    const v = verifyIdentity(lookupFrom(record({}, {}, { status: 'SOMETHING_NEW' })), LOCAL)
    expect(v.identifierStatus).toBe('UNKNOWN')
    expect(v.verificationStatus).toBe('PARTIALLY_VERIFIED')
  })
})

describe('a verdict needs identity evidence', () => {
  it('a matching country alone is only PARTIALLY_VERIFIED', () => {
    const v = verifyIdentity(lookupFrom(record()), { legalName: null, registrationNumber: null, jurisdiction: 'GB' })
    expect(v.jurisdictionMatch).toBe('MATCH')
    expect(v.verificationStatus).toBe('PARTIALLY_VERIFIED')
  })
  it('a registration number alone is enough', () => {
    const v = verifyIdentity(lookupFrom(record()), { legalName: null, registrationNumber: '00445790', jurisdiction: null })
    expect(v.verificationStatus).toBe('VERIFIED')
  })
  it('a mistyped check digit is rejected without a request', async () => {
    const calls = stubFetch(() => ({ body: {} }))
    const r = await new GleifProvider().lookup('LEI', '2138002P5RNKC5W2JZ47')
    expect(r.lookupStatus).toBe('INVALID_IDENTIFIER')
    expect(calls).toHaveLength(0)
  })
})

describe('non-FOUND lookups', () => {
  const empty: LocalIdentityFacts = { legalName: 'Tesco PLC', registrationNumber: null, jurisdiction: null }
  it('NOT_FOUND is a real answer about the identifier', () => {
    const v = verifyIdentity({ provider: 'GLEIF_DIRECT', identifierType: 'LEI', identifierValue: TESCO, lookupStatus: 'NOT_FOUND', record: null, durationMs: 5, failureReason: 'Source has no record for that identifier' }, empty)
    expect(v.verificationStatus).toBe('NOT_FOUND')
    expect(v.rawResponseSha256).toBeNull()
  })
  it('a timeout is SOURCE_UNAVAILABLE and is never reported as NOT_FOUND', () => {
    const v = verifyIdentity({ provider: 'GLEIF_DIRECT', identifierType: 'LEI', identifierValue: TESCO, lookupStatus: 'SOURCE_UNAVAILABLE', record: null, durationMs: 8000, failureReason: 'Source did not respond within 8000 ms', retryable: true }, empty)
    expect(v.verificationStatus).toBe('SOURCE_UNAVAILABLE')
    expect(v.failureReason).toMatch(/did not respond/)
  })
  it('an invalid identifier never reaches the network', () => {
    const v = verifyIdentity({ provider: 'GLEIF_DIRECT', identifierType: 'LEI', identifierValue: 'NOPE', lookupStatus: 'INVALID_IDENTIFIER', record: null, durationMs: 0 }, empty)
    expect(v.verificationStatus).toBe('INVALID_IDENTIFIER')
  })
})

describe('GLEIF provider (mocked transport — the unit suite never calls the live API)', () => {
  const provider = new GleifProvider()

  it('refuses a malformed LEI without making a request', async () => {
    const calls = stubFetch(() => ({ body: {} }))
    const r = await provider.lookup('LEI', 'not-an-lei')
    expect(r.lookupStatus).toBe('INVALID_IDENTIFIER')
    expect(calls).toHaveLength(0)
  })
  it('refuses a non-LEI identifier type without making a request', async () => {
    const calls = stubFetch(() => ({ body: {} }))
    const r = await provider.lookup('CRN', '00445790')
    expect(r.lookupStatus).toBe('INVALID_IDENTIFIER')
    expect(r.failureReason).toMatch(/verifies LEIs/)
    expect(calls).toHaveLength(0)
  })
  it('normalises a found record and sends only the identifier', async () => {
    const calls = stubFetch(() => ({ body: record() }))
    const r = await provider.lookup('LEI', TESCO)
    expect(r.lookupStatus).toBe('FOUND')
    expect(r.record).toMatchObject({
      identifierValue: TESCO, legalName: 'TESCO PLC', jurisdiction: 'GB',
      registrationNumber: '00445790', registrationAuthorityId: 'RA000585',
      entityStatus: 'ACTIVE', registrationStatus: 'ISSUED', validationSource: 'FULLY_CORROBORATED',
    })
    expect(calls).toEqual([`https://api.gleif.org/api/v1/lei-records/${TESCO}`])
    // the request carries the identifier and nothing else — no query string, nothing from local records
    const url = new URL(calls[0]!)
    expect(url.search).toBe('')
    expect(url.pathname).toBe(`/api/v1/lei-records/${TESCO}`)
  })
  it('treats the HTML 404 that GLEIF returns for an unknown LEI as NOT_FOUND', async () => {
    stubFetch(() => ({ status: 404, text: '<!DOCTYPE html><html><title>Not Found</title></html>', contentType: 'text/html' }))
    const r = await provider.lookup('LEI', TESCO)
    expect(r.lookupStatus).toBe('NOT_FOUND')
  })
  it('treats 429 as retryable SOURCE_UNAVAILABLE, never as NOT_FOUND', async () => {
    stubFetch(() => ({ status: 429, body: {} }))
    const r = await provider.lookup('LEI', TESCO)
    expect(r.lookupStatus).toBe('SOURCE_UNAVAILABLE')
    expect(r.retryable).toBe(true)
  })
  it('treats 5xx as retryable and 4xx as not', async () => {
    stubFetch(() => ({ status: 503, body: {} }))
    expect(await provider.lookup('LEI', TESCO).then((r) => r.retryable)).toBe(true)
    stubFetch(() => ({ status: 400, body: {} }))
    expect(await provider.lookup('LEI', TESCO).then((r) => r.retryable)).toBe(false)
  })
  it('treats a malformed JSON body as unavailable, not as evidence of absence', async () => {
    stubFetch(() => ({ text: '{"data": ' }))
    const r = await provider.lookup('LEI', TESCO)
    expect(r.lookupStatus).toBe('SOURCE_UNAVAILABLE')
    expect(r.failureReason).toMatch(/malformed/)
  })
  it('rejects a non-JSON 200 rather than parsing whatever arrived', async () => {
    stubFetch(() => ({ text: '<html>hello</html>', contentType: 'text/html' }))
    expect((await provider.lookup('LEI', TESCO)).lookupStatus).toBe('SOURCE_UNAVAILABLE')
  })
  it('reports a network failure as unavailable and retryable', async () => {
    vi.stubGlobal('fetch', async () => { throw new Error('ECONNRESET') })
    const r = await provider.lookup('LEI', TESCO)
    expect(r.lookupStatus).toBe('SOURCE_UNAVAILABLE')
    expect(r.retryable).toBe(true)
  })
  it('honours a timeout via AbortError without hanging', async () => {
    vi.stubGlobal('fetch', async () => { const e = new Error('aborted'); e.name = 'AbortError'; throw e })
    const r = await provider.lookup('LEI', TESCO, { timeoutMs: 25 })
    expect(r.lookupStatus).toBe('SOURCE_UNAVAILABLE')
    expect(r.failureReason).toMatch(/did not respond within 25 ms/)
  })
  it('rejects an oversized response', async () => {
    stubFetch(() => ({ text: 'x'.repeat(1_000_001) }))
    expect((await provider.lookup('LEI', TESCO)).lookupStatus).toBe('SOURCE_UNAVAILABLE')
  })
  it('a record without an identifier is unusable, not "found"', async () => {
    stubFetch(() => ({ body: { data: { attributes: {} } } }))
    expect((await provider.lookup('LEI', TESCO)).lookupStatus).toBe('SOURCE_UNAVAILABLE')
  })
})

describe('Level 2 relationships (accounting consolidation only)', () => {
  const provider = new GleifProvider()

  it('captures direct and ultimate parents when asked', async () => {
    stubFetch((url) => {
      if (url.endsWith('/direct-parent') || url.endsWith('/ultimate-parent')) {
        return { body: { data: { attributes: { lei: HSBC_HOLDINGS, entity: { legalName: { name: 'HSBC HOLDINGS PLC' }, jurisdiction: 'GB' } } } } }
      }
      return { body: record() }
    })
    const r = await provider.lookup('LEI', HSBC_BANK, { includeRelationships: true })
    expect(r.record!.relationships).toHaveLength(2)
    expect(r.record!.relationships.map((x) => x.kind).sort()).toEqual(['DIRECT_PARENT', 'ULTIMATE_PARENT'])
    expect(r.record!.relationships[0]).toMatchObject({ lei: HSBC_HOLDINGS, legalName: 'HSBC HOLDINGS PLC', jurisdiction: 'GB' })
  })
  it('records a reporting exception when no parent is published', async () => {
    stubFetch((url) => {
      if (url.includes('reporting-exception')) {
        return { body: { data: { attributes: { category: 'DIRECT_ACCOUNTING_CONSOLIDATION_PARENT', reason: 'NON_CONSOLIDATING' } } } }
      }
      if (url.endsWith('/direct-parent') || url.endsWith('/ultimate-parent')) return { status: 404, body: { errors: [{ status: '404' }] } }
      return { body: record() }
    })
    const r = await provider.lookup('LEI', TESCO, { includeRelationships: true })
    expect(r.record!.relationships).toHaveLength(2)
    expect(r.record!.relationships[0]).toMatchObject({ lei: null, exceptionCategory: 'DIRECT_ACCOUNTING_CONSOLIDATION_PARENT', exceptionReason: 'NON_CONSOLIDATING' })
  })
  it('does not fetch relationships unless asked', async () => {
    const calls = stubFetch(() => ({ body: record() }))
    await provider.lookup('LEI', TESCO)
    expect(calls.filter((c) => c.includes('parent'))).toHaveLength(0)
  })
  it('a relationship failure never downgrades a good Level 1 lookup', async () => {
    stubFetch((url) => (url.includes('parent') ? { status: 500, body: {} } : { body: record() }))
    const r = await provider.lookup('LEI', TESCO, { includeRelationships: true })
    expect(r.lookupStatus).toBe('FOUND')
    expect(r.record!.relationships).toEqual([])
  })
  it('a consolidation parent is never expressed as a supply-chain link', () => {
    const v = verifyIdentity(lookupFrom(record(), [{ kind: 'ULTIMATE_PARENT', lei: HSBC_HOLDINGS, legalName: 'HSBC HOLDINGS PLC', jurisdiction: 'GB', relationshipType: 'IS_ULTIMATELY_CONSOLIDATED_BY', relationshipStatus: 'ACTIVE', exceptionCategory: null, exceptionReason: null }]), LOCAL)
    expect(v.relationships[0]!.relationshipType).toBe('IS_ULTIMATELY_CONSOLIDATED_BY')
    expect(JSON.stringify(v)).not.toMatch(/supply_chain|subcontract/i)
  })
})

describe('product language', () => {
  it('describes what was checked and when, and never claims safety or endorsement', () => {
    const base = { provider: 'GLEIF_DIRECT' as const, checkedAt: '2026-09-10T10:00:00.000Z', identifierValue: TESCO, discrepancies: [] }
    expect(describeVerification({ ...base, verificationStatus: 'VERIFIED' })).toBe('Legal identity corroborated against GLEIF — LEI current as of 2026-09-10.')
    expect(describeVerification({ ...base, verificationStatus: 'LAPSED_LEI' })).toMatch(/lapsed/)
    for (const status of ['VERIFIED', 'VERIFIED_WITH_DIFFERENCES', 'LAPSED_LEI', 'NOT_FOUND', 'SOURCE_UNAVAILABLE'] as const) {
      const text = describeVerification({ ...base, verificationStatus: status })
      expect(text).not.toMatch(/guarantee|safe|approved|endorse/i)
    }
  })
})

describe('fixture identifiers', () => {
  it('are all well-formed LEIs with correct check digits', () => {
    for (const lei of [TESCO, GLEIF_SELF, HSBC_BANK, HSBC_HOLDINGS, LAPSED, RETIRED_INACTIVE, DUPLICATE]) {
      expect(hasValidLeiChecksum(lei), lei).toBe(true)
    }
  })
})
