/**
 * Deterministic identity comparison. No AI, no probabilistic matching, no fuzzy path to VERIFIED.
 *
 * Every function here is pure and returns the reason it reached its answer, because "why was this
 * called a match?" is a question an auditor is entitled to ask.
 */
import type { FieldComparison, NameMatchStage } from './types.js'

/** ISO 17442: 18 alphanumerics + 2 numeric check digits. */
export const LEI_PATTERN = /^[A-Z0-9]{18}[0-9]{2}$/

export function isValidLeiFormat(value: string): boolean {
  return LEI_PATTERN.test(value.trim().toUpperCase())
}

/**
 * ISO 17442 check digits (ISO 7064 MOD 97-10). A syntactically shaped LEI can still be a typo;
 * this catches most of them before a request is made. Reported, never used to fabricate a status.
 */
export function hasValidLeiChecksum(value: string): boolean {
  const lei = value.trim().toUpperCase()
  if (!LEI_PATTERN.test(lei)) return false
  let remainder = 0
  for (const ch of lei) {
    const code = ch.charCodeAt(0)
    // A-Z → 10..35, 0-9 → 0..9
    const part = code >= 65 ? String(code - 55) : ch
    for (const digit of part) remainder = (remainder * 10 + Number(digit)) % 97
  }
  return remainder === 1
}

const LEGAL_SUFFIXES = [
  'plc', 'public limited company', 'limited', 'ltd', 'llp', 'lp', 'llc', 'inc', 'incorporated',
  'corp', 'corporation', 'company', 'co', 'gmbh', 'mbh', 'ag', 'kg', 'ohg', 'sa', 'sas', 'sarl',
  'sl', 'srl', 'spa', 'nv', 'bv', 'cv', 'ab', 'as', 'asa', 'oy', 'oyj', 'aps', 'pty', 'pte',
  'pty ltd', 'pte ltd', 'kk', 'gk', 'dac', 'cic', 'ug', 'se', 'ee', 'sp z oo', 'zoo', 'doo', 'ad',
]

const collapse = (v: string) => v.replace(/\s+/g, ' ').trim()

/**
 * Strip punctuation treated as noise. Deliberately conservative — no word removal.
 * Intra-word marks are deleted so "P.L.C." collapses to "PLC"; separators become a space so
 * "Smith-Jones" still matches "Smith Jones".
 */
function stripPunctuation(v: string): string {
  return collapse(v.replace(/[.'"‘’“”]/g, '').replace(/[,()\-–—/&]/g, ' '))
}

function stripLegalSuffix(v: string): string {
  let out = collapse(v.toLowerCase())
  // Remove at most one trailing legal form, longest first, so "pty ltd" beats "ltd".
  for (const suffix of [...LEGAL_SUFFIXES].sort((a, b) => b.length - a.length)) {
    if (out === suffix) return out
    if (out.endsWith(` ${suffix}`)) return collapse(out.slice(0, -(suffix.length + 1)))
  }
  return out
}

export interface NameComparison extends FieldComparison {
  stage: NameMatchStage
}

/**
 * Escalating comparison. The stage that produced the match is recorded; anything past
 * SUFFIX_NORMALISED is a discrepancy rather than a looser match.
 */
export function compareLegalName(local: string | null, observed: string | null): NameComparison {
  const expected = local?.trim() || null
  const found = observed?.trim() || null
  if (!expected || !found) {
    return {
      outcome: 'NOT_COMPARABLE', expected, observed: found, stage: 'NOT_COMPARABLE',
      reason: !expected ? 'No legal name in your records to compare against' : 'Source published no legal name',
    }
  }
  if (expected === found) return { outcome: 'MATCH', expected, observed: found, stage: 'EXACT', reason: 'Exact match' }
  if (expected.toLowerCase() === found.toLowerCase()) {
    return { outcome: 'MATCH', expected, observed: found, stage: 'CASE_INSENSITIVE', reason: 'Match ignoring case' }
  }
  const pl = stripPunctuation(expected).toLowerCase()
  const pf = stripPunctuation(found).toLowerCase()
  if (pl === pf) {
    return { outcome: 'MATCH', expected, observed: found, stage: 'PUNCTUATION_NORMALISED', reason: 'Match ignoring punctuation and spacing' }
  }
  const sl = stripLegalSuffix(pl)
  const sf = stripLegalSuffix(pf)
  if (sl === sf && sl.length > 0) {
    return { outcome: 'MATCH', expected, observed: found, stage: 'SUFFIX_NORMALISED', reason: 'Match after normalising the trailing legal form' }
  }
  return { outcome: 'DIFFERS', expected, observed: found, stage: 'NO_MATCH', reason: 'Names differ beyond punctuation and legal form' }
}

/**
 * Registration number against the source's local registry number.
 * Companies House numbers are zero-padded to 8 digits and are routinely typed without the padding,
 * so numeric-only values are compared leading-zero-insensitively.
 */
export function compareRegistrationNumber(local: string | null, observed: string | null): FieldComparison {
  const expected = local?.trim() || null
  const found = observed?.trim() || null
  if (!expected || !found) {
    return {
      outcome: 'NOT_COMPARABLE', expected, observed: found,
      reason: !expected ? 'No registration number in your records' : 'Source published no local registration number',
    }
  }
  const norm = (v: string) => v.replace(/[\s-]/g, '').toUpperCase()
  const a = norm(expected)
  const b = norm(found)
  if (a === b) return { outcome: 'MATCH', expected, observed: found, reason: 'Exact match on the local registry number' }
  if (/^\d+$/.test(a) && /^\d+$/.test(b) && a.replace(/^0+/, '') === b.replace(/^0+/, '')) {
    return { outcome: 'MATCH', expected, observed: found, reason: 'Match ignoring leading zeros' }
  }
  return { outcome: 'DIFFERS', expected, observed: found, reason: 'Registration numbers differ' }
}

/**
 * Legal-entity jurisdiction only. Do not pass the country where a service is delivered.
 * Subdivision codes such as US-DE compare on the country part.
 */
export function compareJurisdiction(local: string | null, observed: string | null): FieldComparison {
  const expected = local?.trim().toUpperCase() || null
  const found = observed?.trim().toUpperCase() || null
  if (!expected || !found) {
    return {
      outcome: 'NOT_COMPARABLE', expected, observed: found,
      reason: !expected ? 'No legal jurisdiction in your records' : 'Source published no jurisdiction',
    }
  }
  const country = (v: string) => v.split('-')[0]!
  if (expected === found) return { outcome: 'MATCH', expected, observed: found, reason: 'Exact match' }
  if (country(expected) === country(found)) {
    return { outcome: 'MATCH', expected, observed: found, reason: 'Match on country; the source records a subdivision' }
  }
  return { outcome: 'DIFFERS', expected, observed: found, reason: 'Jurisdictions differ' }
}
