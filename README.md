# lei-check

An open-source tool from Ventry, by MRVL Technologies.

Give it a Legal Entity Identifier (LEI) and what you hold about a company. It looks the LEI up
at [GLEIF](https://www.gleif.org/) and tells you **what matched, what differs and why**. It uses
fixed rules, with no AI or fuzzy scoring.

**Status: early (0.1.0). Not published to npm.** No runtime dependencies. Node 20 or newer.

## Try it

```bash
git clone https://github.com/mrvltechnologies/ventry-open.git
cd ventry-open
npm install
npm run example -- 2138002P5RNKC5W2JZ46 "Tesco PLC"
```

The example makes one live request to the public GLEIF API.

## Use it

```bash
npm install github:mrvltechnologies/ventry-open
```

```js
import { GleifProvider, verifyIdentity } from '@mrvltechnologies/lei-check'

const lookup = await new GleifProvider().lookup('LEI', '2138002P5RNKC5W2JZ46')
const result = verifyIdentity(lookup, {
  legalName: 'Tesco PLC',
  registrationNumber: '00445790',
  jurisdiction: 'GB',
})
```

`result.verificationStatus` is one of `VERIFIED`, `VERIFIED_WITH_DIFFERENCES`,
`PARTIALLY_VERIFIED`, `LAPSED_LEI`, `RETIRED_LEI`, `DUPLICATE_LEI`, `ENTITY_INACTIVE`,
`NOT_FOUND`, `SOURCE_UNAVAILABLE` or `INVALID_IDENTIFIER`.

`VERIFIED` needs the legal name or the registration number to match. A matching country alone is
`PARTIALLY_VERIFIED`.

Pass `{ includeRelationships: true }` to `lookup` to also get the direct and ultimate parents that
GLEIF publishes, or the reason none is reported.

A timeout, rate limit or server error is `SOURCE_UNAVAILABLE`, never `NOT_FOUND`.

## Limits

- LEIs only. Other identifier types return `INVALID_IDENTIFIER`.
- A mistyped LEI is caught by its check digits and never sent.
- Only GLEIF's primary legal name is compared. A trading name or former name counts as a difference.
- A match says your details agree with GLEIF's record. It does not say a company is safe,
  solvent or approved, and it is not compliance advice.
- Name matching ignores case, punctuation and a trailing legal form (for example `Ltd` or `PLC`).
  Anything beyond that counts as a difference.
- The tool does not limit your request rate. Be considerate to the GLEIF API and check its terms.
- GLEIF publishes its LEI data under CC0. This project is not affiliated with or endorsed by GLEIF.

## Test

```bash
npm test
```

The tests use a mocked network.

## Licence

Apache-2.0.
