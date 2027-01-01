/**
 * Provider-agnostic contract.
 *
 * Nothing outside a provider sees its wire format. A provider returns `ProviderLookup`;
 * `verifyIdentity` turns that plus your own recorded facts into a `VerificationResult`.
 */
/** Stable, distinguishable record of which path produced a verification. Never conflated. */
export type VerificationProviderId = 'GLEIF_DIRECT'

export type IdentifierType = 'LEI' | 'EUID' | 'CRN' | 'VAT' | 'PNR' | 'NIN'

/** What the source did. A timeout is never turned into NOT_FOUND. */
export type LookupStatus = 'FOUND' | 'NOT_FOUND' | 'SOURCE_UNAVAILABLE' | 'INVALID_IDENTIFIER'

/** The conclusion reached about one identifier. */
export type VerificationStatus =
  | 'VERIFIED'
  | 'VERIFIED_WITH_DIFFERENCES'
  | 'PARTIALLY_VERIFIED'
  | 'LAPSED_LEI'
  | 'RETIRED_LEI'
  | 'DUPLICATE_LEI'
  | 'ENTITY_INACTIVE'
  | 'NOT_FOUND'
  | 'SOURCE_UNAVAILABLE'
  | 'INVALID_IDENTIFIER'

/** Projection-only: a subject that has never been checked. Never stored on a verification row. */
export type VerificationStateOrUnchecked = VerificationStatus | 'NOT_CHECKED'

/** Registration lifecycle as published by the source, verbatim. */
export type SourceRegistrationStatus =
  | 'ISSUED' | 'LAPSED' | 'RETIRED' | 'ANNULLED' | 'MERGED' | 'DUPLICATE'
  | 'PENDING_TRANSFER' | 'PENDING_ARCHIVAL' | 'PENDING_VALIDATION' | 'UNKNOWN'

export type SourceEntityStatus = 'ACTIVE' | 'INACTIVE' | 'NULL' | 'UNKNOWN'

/** An accounting-consolidation relationship. NEVER a subcontracting relationship. */
export interface SourceRelationship {
  kind: 'DIRECT_PARENT' | 'ULTIMATE_PARENT'
  /** Present when a parent is published. */
  lei: string | null
  legalName: string | null
  jurisdiction: string | null
  relationshipType: string | null
  relationshipStatus: string | null
  /** Present instead of a parent when the entity declares why it does not report one. */
  exceptionCategory: string | null
  exceptionReason: string | null
}

/** Normalised facts a provider observed. Provider wire shapes never leak past this type. */
export interface SourceEntityRecord {
  sourceRecordId: string
  identifierType: IdentifierType
  identifierValue: string
  legalName: string | null
  legalNameLanguage: string | null
  otherNames: string[]
  jurisdiction: string | null
  legalFormCode: string | null
  entityStatus: SourceEntityStatus
  registrationStatus: SourceRegistrationStatus
  /** Which registry issued the local number, e.g. GLEIF RA code RA000585 = Companies House. */
  registrationAuthorityId: string | null
  /** The local registry number as held by the source (GLEIF `entity.registeredAs`). */
  registrationNumber: string | null
  /** GLEIF corroborationLevel — the source's own grading of its evidence. */
  validationSource: string | null
  validatedAuthorityId: string | null
  validatedAs: string | null
  sourceLastUpdatedAt: string | null
  sourceNextRenewalAt: string | null
  managingLou: string | null
  relationships: SourceRelationship[]
  /** SHA-256 over the canonical raw response. Integrity anchor; the payload is not persisted. */
  rawResponseSha256: string
}

export interface ProviderLookup {
  provider: VerificationProviderId
  identifierType: IdentifierType
  identifierValue: string
  lookupStatus: LookupStatus
  record: SourceEntityRecord | null
  /** Operator-facing reason for a non-FOUND lookup. Never rendered raw to a browser. */
  failureReason?: string
  /** True when the failure class is worth retrying (timeout, 5xx, 429). */
  retryable?: boolean
  durationMs: number
}

export interface ProviderLookupOptions {
  /** Fetch accounting-consolidation parents. Off by default to keep call volume honest. */
  includeRelationships?: boolean
  timeoutMs?: number
  signal?: AbortSignal
}

export interface EntityVerificationProvider {
  readonly id: VerificationProviderId
  /** Cheap local syntax check; a false result must never cause a network call. */
  supports(identifierType: IdentifierType, value: string): boolean
  lookup(identifierType: IdentifierType, value: string, options?: ProviderLookupOptions): Promise<ProviderLookup>
}

// ---------------------------------------------------------------------------
// Comparison + result
// ---------------------------------------------------------------------------
export type MatchOutcome = 'MATCH' | 'DIFFERS' | 'NOT_COMPARABLE'

export type NameMatchStage =
  | 'EXACT' | 'CASE_INSENSITIVE' | 'PUNCTUATION_NORMALISED' | 'SUFFIX_NORMALISED'
  | 'NO_MATCH' | 'NOT_COMPARABLE'

export interface FieldComparison {
  outcome: MatchOutcome
  expected: string | null
  observed: string | null
  /** How the match was reached, or why it could not be. Recorded for defensibility. */
  reason: string
}

export type DiscrepancySeverity = 'info' | 'warning' | 'material'

export type DiscrepancyType =
  | 'LEGAL_NAME_DIFFERS'
  | 'JURISDICTION_DIFFERS'
  | 'REGISTRATION_NUMBER_DIFFERS'
  | 'REGISTRATION_AUTHORITY_UNEXPECTED'
  | 'LEI_LAPSED'
  | 'LEI_RETIRED'
  | 'LEI_DUPLICATE'
  | 'ENTITY_INACTIVE'

export interface Discrepancy {
  type: DiscrepancyType
  severity: DiscrepancySeverity
  expected: string | null
  observed: string | null
  explanation: string
}

/** The complete, storable outcome of one verification of one identifier for one subject. */
export interface VerificationResult {
  provider: VerificationProviderId
  sourceRecordId: string | null
  checkedAt: string
  identifierType: IdentifierType
  identifierValue: string
  lookupStatus: LookupStatus
  verificationStatus: VerificationStatus
  legalNameObserved: string | null
  legalNameMatch: MatchOutcome
  legalNameMatchStage: NameMatchStage
  legalNameMatchReason: string
  entityStatus: SourceEntityStatus | null
  identifierStatus: SourceRegistrationStatus | null
  jurisdictionObserved: string | null
  jurisdictionMatch: MatchOutcome
  registrationAuthorityId: string | null
  registrationNumberObserved: string | null
  registrationNumberMatch: MatchOutcome
  validationSource: string | null
  sourceLastUpdatedAt: string | null
  sourceNextRenewalAt: string | null
  relationships: SourceRelationship[]
  discrepancies: Discrepancy[]
  rawResponseSha256: string | null
  /** Operator-facing; never returned to the browser verbatim. */
  failureReason: string | null
  durationMs: number
}

/** Your own facts a verification is compared against. */
export interface LocalIdentityFacts {
  legalName: string | null
  registrationNumber: string | null
  jurisdiction: string | null
}

/** True when the status means the identifier resolved to a current, usable record. */
export function isCurrentlyVerified(status: VerificationStateOrUnchecked): boolean {
  return status === 'VERIFIED' || status === 'VERIFIED_WITH_DIFFERENCES' || status === 'PARTIALLY_VERIFIED'
}

/** Short, non-alarming label for UI and manifests. Never claims GLEIF endorses the entity. */
export const VERIFICATION_LABEL: Record<VerificationStateOrUnchecked, string> = {
  VERIFIED: 'Verified — current',
  VERIFIED_WITH_DIFFERENCES: 'Verified with differences',
  PARTIALLY_VERIFIED: 'Partially verified',
  LAPSED_LEI: 'Found — LEI lapsed',
  RETIRED_LEI: 'Found — LEI retired',
  DUPLICATE_LEI: 'Found — duplicate LEI',
  ENTITY_INACTIVE: 'Found — entity inactive',
  NOT_FOUND: 'Not found at source',
  SOURCE_UNAVAILABLE: 'Source unavailable',
  INVALID_IDENTIFIER: 'Not a valid identifier',
  NOT_CHECKED: 'Not checked',
}
