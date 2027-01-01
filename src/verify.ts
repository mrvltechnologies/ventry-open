/**
 * Domain verification: provider observation + your own recorded facts → a storable result.
 *
 * Pure and synchronous. An HTTP 200 never by itself produces VERIFIED — the conclusion is computed
 * from the record's own lifecycle fields and from what could actually be compared, and the result
 * always states which facts were compared and how.
 */
import { compareJurisdiction, compareLegalName, compareRegistrationNumber } from './compare.js'
import type {
  Discrepancy, LocalIdentityFacts, ProviderLookup, VerificationResult, VerificationStatus,
} from './types.js'

/** Lifecycle states in which the identifier is still actively maintained. */
const CURRENT_REGISTRATION = new Set(['ISSUED', 'PENDING_TRANSFER', 'PENDING_VALIDATION'])
/** Lifecycle states that end the identifier's active life. */
const ENDED_REGISTRATION = new Set(['RETIRED', 'ANNULLED', 'MERGED', 'PENDING_ARCHIVAL'])

export function verifyIdentity(lookup: ProviderLookup, local: LocalIdentityFacts, checkedAt = new Date().toISOString()): VerificationResult {
  const base = {
    provider: lookup.provider,
    checkedAt,
    identifierType: lookup.identifierType,
    identifierValue: lookup.identifierValue,
    lookupStatus: lookup.lookupStatus,
    durationMs: lookup.durationMs,
    failureReason: lookup.failureReason ?? null,
    relationships: [],
    discrepancies: [],
    rawResponseSha256: null,
    sourceRecordId: null,
    legalNameObserved: null,
    legalNameMatch: 'NOT_COMPARABLE' as const,
    legalNameMatchStage: 'NOT_COMPARABLE' as const,
    legalNameMatchReason: 'No source record was returned',
    entityStatus: null,
    identifierStatus: null,
    jurisdictionObserved: null,
    jurisdictionMatch: 'NOT_COMPARABLE' as const,
    registrationAuthorityId: null,
    registrationNumberObserved: null,
    registrationNumberMatch: 'NOT_COMPARABLE' as const,
    validationSource: null,
    sourceLastUpdatedAt: null,
    sourceNextRenewalAt: null,
  }

  if (lookup.lookupStatus !== 'FOUND' || !lookup.record) {
    const status: VerificationStatus =
      lookup.lookupStatus === 'NOT_FOUND' ? 'NOT_FOUND'
        : lookup.lookupStatus === 'INVALID_IDENTIFIER' ? 'INVALID_IDENTIFIER'
          : 'SOURCE_UNAVAILABLE'
    return { ...base, verificationStatus: status }
  }

  const r = lookup.record
  const name = compareLegalName(local.legalName, r.legalName)
  const regNo = compareRegistrationNumber(local.registrationNumber, r.registrationNumber)
  const jurisdiction = compareJurisdiction(local.jurisdiction, r.jurisdiction)
  const discrepancies: Discrepancy[] = []

  // Lifecycle first: an identifier that is no longer maintained cannot be "verified — current",
  // however well the names match.
  let status: VerificationStatus
  if (r.registrationStatus === 'LAPSED') {
    status = 'LAPSED_LEI'
    discrepancies.push({
      type: 'LEI_LAPSED', severity: 'warning',
      expected: 'ISSUED', observed: 'LAPSED',
      explanation: 'The LEI exists but its registration has not been renewed, so its reference data is no longer being maintained. It remains the entity’s identifier.',
    })
  } else if (r.registrationStatus === 'DUPLICATE') {
    status = 'DUPLICATE_LEI'
    discrepancies.push({
      type: 'LEI_DUPLICATE', severity: 'material',
      expected: 'ISSUED', observed: 'DUPLICATE',
      explanation: 'The source has marked this LEI as a duplicate of another record for the same entity. Confirm which LEI the entity now uses.',
    })
  } else if (ENDED_REGISTRATION.has(r.registrationStatus)) {
    status = 'RETIRED_LEI'
    discrepancies.push({
      type: 'LEI_RETIRED', severity: 'material',
      expected: 'ISSUED', observed: r.registrationStatus,
      explanation: 'The LEI registration has ended at the source. Confirm whether the entity has a current LEI.',
    })
  } else if (r.entityStatus === 'INACTIVE') {
    status = 'ENTITY_INACTIVE'
    discrepancies.push({
      type: 'ENTITY_INACTIVE', severity: 'material',
      expected: 'ACTIVE', observed: 'INACTIVE',
      explanation: 'The source records the legal entity itself as inactive, which usually follows a dissolution or a merger.',
    })
  } else {
    const comparisons = [name.outcome, regNo.outcome, jurisdiction.outcome]
    const anyDiffers = comparisons.includes('DIFFERS')
    // A shared country says nothing about which company this is, so it cannot verify on its own.
    const identityMatched = name.outcome === 'MATCH' || regNo.outcome === 'MATCH'
    status = anyDiffers ? 'VERIFIED_WITH_DIFFERENCES' : identityMatched ? 'VERIFIED' : 'PARTIALLY_VERIFIED'
    if (!CURRENT_REGISTRATION.has(r.registrationStatus) && status === 'VERIFIED') {
      // Unknown future lifecycle value: refuse to overstate.
      status = 'PARTIALLY_VERIFIED'
    }
  }

  if (name.outcome === 'DIFFERS') {
    discrepancies.push({
      type: 'LEGAL_NAME_DIFFERS', severity: 'material',
      expected: name.expected, observed: name.observed,
      explanation: 'The legal name in your records differs from the name published for this identifier beyond punctuation and legal form.',
    })
  }
  if (regNo.outcome === 'DIFFERS') {
    discrepancies.push({
      type: 'REGISTRATION_NUMBER_DIFFERS', severity: 'material',
      expected: regNo.expected, observed: regNo.observed,
      explanation: 'The company registration number in your records differs from the local registry number published against this identifier. This needs review; it is not by itself evidence of wrongdoing.',
    })
  }
  if (jurisdiction.outcome === 'DIFFERS') {
    discrepancies.push({
      type: 'JURISDICTION_DIFFERS', severity: 'warning',
      expected: jurisdiction.expected, observed: jurisdiction.observed,
      explanation: 'The country in your records differs from the jurisdiction of incorporation. A head-office country can legitimately differ from the legal seat.',
    })
  }

  return {
    provider: lookup.provider,
    sourceRecordId: r.sourceRecordId,
    checkedAt,
    identifierType: lookup.identifierType,
    identifierValue: lookup.identifierValue,
    lookupStatus: lookup.lookupStatus,
    verificationStatus: status,
    legalNameObserved: r.legalName,
    legalNameMatch: name.outcome,
    legalNameMatchStage: name.stage,
    legalNameMatchReason: name.reason,
    entityStatus: r.entityStatus,
    identifierStatus: r.registrationStatus,
    jurisdictionObserved: r.jurisdiction,
    jurisdictionMatch: jurisdiction.outcome,
    registrationAuthorityId: r.registrationAuthorityId,
    registrationNumberObserved: r.registrationNumber,
    registrationNumberMatch: regNo.outcome,
    validationSource: r.validationSource,
    sourceLastUpdatedAt: r.sourceLastUpdatedAt,
    sourceNextRenewalAt: r.sourceNextRenewalAt,
    relationships: r.relationships,
    discrepancies,
    rawResponseSha256: r.rawResponseSha256,
    failureReason: null,
    durationMs: lookup.durationMs,
  }
}

/**
 * Plain-language summary for a user interface or report. Deliberately says what was checked and when —
 * never "this company is safe", never that the source endorses the entity.
 */
export function describeVerification(v: Pick<VerificationResult, 'verificationStatus' | 'checkedAt' | 'identifierValue' | 'discrepancies'>): string {
  const source = 'GLEIF'
  const when = v.checkedAt.slice(0, 10)
  switch (v.verificationStatus) {
    case 'VERIFIED':
      return `Legal identity corroborated against ${source} — LEI current as of ${when}.`
    case 'VERIFIED_WITH_DIFFERENCES':
      return `LEI current at ${source} as of ${when}, with ${v.discrepancies.length} identity difference${v.discrepancies.length === 1 ? '' : 's'} to review.`
    case 'PARTIALLY_VERIFIED':
      return `LEI found and current at ${source} as of ${when}, but your records held too little identity detail to corroborate it.`
    case 'LAPSED_LEI':
      return `LEI found at ${source} but lapsed — its reference data is no longer maintained (checked ${when}).`
    case 'RETIRED_LEI':
      return `LEI found at ${source} but its registration has ended (checked ${when}).`
    case 'DUPLICATE_LEI':
      return `${source} marks this LEI as a duplicate record (checked ${when}).`
    case 'ENTITY_INACTIVE':
      return `${source} records this legal entity as inactive (checked ${when}).`
    case 'NOT_FOUND':
      return `${source} holds no record for this LEI (checked ${when}).`
    case 'SOURCE_UNAVAILABLE':
      return `${source} could not be reached on ${when}.`
    case 'INVALID_IDENTIFIER':
      return 'Not a valid LEI, so no lookup was attempted.'
  }
}
