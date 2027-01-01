// Usage: npm run example -- <LEI> "<legal name>"
import { describeVerification, GleifProvider, verifyIdentity } from '../dist/index.js'

const [lei = '2138002P5RNKC5W2JZ46', legalName = 'Tesco PLC'] = process.argv.slice(2)
const lookup = await new GleifProvider().lookup('LEI', lei)
const result = verifyIdentity(lookup, { legalName, registrationNumber: null, jurisdiction: null })

console.log(describeVerification(result))
console.log({
  status: result.verificationStatus,
  nameOnRecord: result.legalNameObserved,
  nameMatch: `${result.legalNameMatch} (${result.legalNameMatchReason})`,
})
