# Staging Cross-User Isolation Verification

This procedure implements the verification boundary for
[`bastiegag/dwmc-api#14`](https://github.com/bastiegag/dwmc-api/issues/14).
It is deliberately non-destructive and uses two disposable synthetic
identities. It does not certify production or replace the broader deployment
controls tracked in [issue #2](https://github.com/bastiegag/dwmc-api/issues/2).

## Resource and operation inventory

All routes below require a Supabase bearer token. The local profile is resolved
from the verified token identity; clients cannot supply a profile ID as
authority.

| Resource             | Owner operations                                    | Related identifiers to substitute    |
| -------------------- | --------------------------------------------------- | ------------------------------------ |
| Sections             | list, create, detail, update, delete                | category `sectionId`                 |
| Categories           | list, create, detail, update, delete                | budget/transaction `categoryId`      |
| Accounts             | list, create, detail, update, delete                | transaction account and transfer IDs |
| Transactions         | list, create, detail, update, delete                | account and category IDs             |
| Transaction overview | monthly aggregate read                              | account and category filters         |
| Monthly summary      | monthly aggregate read                              | authenticated profile only           |
| Budget sections      | month-scoped list, create, update, delete           | budget `budgetSectionId`             |
| Budgets              | month/category list, create, detail, update, delete | category and budget-section IDs      |
| Profile              | current-user read and update                        | no client-supplied owner identifier  |
| Auth profile         | current-user read/create-through-`/auth/me`         | verified Supabase identity           |

The HTTP integration regression test covers owner list/detail access for every
resource with those operations, cross-user detail reads, list filtering,
cross-user updates/deletes, and rejected category, budget, and transaction
links. It verifies that rejected mutations leave the owner snapshots unchanged.

## Local deterministic regression test

The test uses real PostgreSQL persistence but replaces Supabase token lookup
with two deterministic tokens:

| Synthetic identity          | Token fixture           |
| --------------------------- | ----------------------- |
| `integration-http-user-one` | `integration-token-one` |
| `integration-http-user-two` | `integration-token-two` |

No real Supabase requests, credentials, accounts, or financial data are used.
The guarded runner must target only the local database named
`dwmc_api_test`:

```bash
NODE_ENV=test \
DWMC_INTEGRATION_TEST=1 \
DATABASE_URL=postgresql://postgres:postgres@localhost:5432/dwmc_api_test?schema=public \
npm run test:integration
```

The integration suite clears only that explicitly selected database before
each test and after the suite. It creates one section, category, account,
budget section, budget, and expense transaction for each synthetic identity.
The test does not enumerate arbitrary IDs or contact a deployed service.

Expected behavior:

- Owner list, detail, and profile requests return `200`.
- Cross-user identifier reads return `404` with `NOT_FOUND`.
- Cross-user lists return `200` without the other identity's fixture IDs or
  data.
- Cross-user updates and deletes return `404` with no persisted change.
- Cross-user category, budget, and transaction relationships are rejected with
  `404` and do not create records or alter balances.

## Staging procedure

Perform this section only with authorized access to the intended staging API
and two dedicated disposable staging identities. Never use production
credentials or real financial records.

1. Record the staging API origin, deployed commit, and the two synthetic
   account identifiers without recording passwords or bearer tokens.
2. Create one disposable fixture set per identity using the resources in the
   inventory. Use recognizable synthetic names and minimal monetary values.
3. With identity A, verify owner list/detail reads and one valid update for
   each mutable resource. Verify the transaction overview and monthly summary
   contain only A's fixture activity.
4. With identity B, request A's detail URLs for sections, categories, accounts,
   transactions, budget sections, and budgets. Expect the documented `404`
   `NOT_FOUND` response, not a successful response or a verbose ownership
   error.
5. With identity B, attempt update and delete requests against each of A's
   resource URLs. Repeat with substituted A/B account, category, section, and
   budget-section IDs in create/link payloads. Expect `404` and verify through
   identity A that values, balances, related records, and list counts are
   unchanged.
6. With identity B, verify list, overview, and summary responses do not contain
   A's fixture identifiers, names, merchants, or amounts. Do not perform broad
   ID enumeration.
7. Repeat owner reads and state checks for identity A after all rejected
   requests.
8. Delete only the disposable fixtures using their owning identity, respecting
   resource dependencies, and verify both staging lists are clean. If cleanup
   fails, stop and record the exact fixture IDs for an authorized operator;
   never delete an unrecognized record.

Capture only status codes, documented error codes, sanitized endpoint paths,
deployment commit, and before/after assertions. Do not capture authorization
headers, passwords, response tokens, or unrelated user data.

## Validation record

**Recorded:** 2026-12-22  
**Local source:** current `test/14-staging-cross-user-isolation` worktree  
**Staging:** not yet verified; no authorized staging endpoint or synthetic
accounts were available in this run.

The local HTTP integration test and the existing resource-specific mocked HTTP
tests are the repeatable automated evidence. The staging procedure above
remains outstanding and is a release blocker for issue #14. Do not close the
issue until a staging operator records the deployed results.
