# VoxClone Subscriptions, Entitlements & Usage Metering (M19)

**Status:** VERIFIED (live acceptance against real engines, 2026-09-16 — see
[Live acceptance evidence](#live-acceptance-evidence))
**Scope:** commercial authorization/accounting layer only. **M19 processes no
payments.** Card checkout, billing providers, invoices, taxes, and settlement
belong to M20 and do not exist in this codebase.

M19 answers, server-side: what plan does this user have, what features and
limits does it include, how much allowance remains, can this operation
proceed, how much does it reserve, how much is actually charged, what happens
on failure, and can the whole decision be audited afterward.

---

## 1. Plan catalogue

One canonical server-side source: `src/lib/plans.ts`. Nothing in routes,
services, or components branches on a plan id. Display values below are the
exact Section A catalogue values the pricing page and `/api/subscription/plans`
serve (pinned by `tests/unit-m19-display.test.ts` and
`tests/integration/m19-ui.test.ts`).

| Plan | Price/month | Displayed minutes | Base credits | Voices | Storage quota | Notes |
|---|---|---|---|---|---|---|
| FREE | $0 | 10 | 600 | 1 | 1 GiB | Pocket TTS (sole engine) |
| CREATOR | $9.99 | 60 | 3,600 | 5 | 2 GiB | MP3 + standard mastering |
| PRO | $19.99 | 180 | 10,800 | 15 | 5 GiB | **Recommended** (priority 1); advanced mastering, course workflow |
| STUDIO | $39.99 | 500 | 30,000 | 50 | 10 GiB | Batch narration entitlement |
| BUSINESS | $79.99 | 1,200 | 72,000 | 100 | 20 GiB | Largest included allowance |

- `annualPriceUsd` is `null` for every plan and no annual price is displayed
  anywhere (annual billing is roadmap-only copy on the pricing page).
- Every plan carries `providerPriceIds: { monthly: null, annual: null }` —
  the M20 hook. These IDs never leave the server (`publicPlan()` strips them).
- Users see minutes; the server accounts in credits (§3).

## 2. Entitlement matrix

Centralized resolution lives in `src/lib/entitlements.ts`
(`checkFeature`, `checkEngine`, `checkVoiceLimit`, `minimumPlanFor`,
`publicPlan`/`publicPlans`). Routes and UI never re-derive decisions.

Feature flags per plan (`features` in the catalogue):

| Feature | FREE | CREATOR | PRO | STUDIO | BUSINESS |
|---|---|---|---|---|---|
| Pocket engine | ✓ | ✓ | ✓ | ✓ | ✓ |
| Preview | ✓ | ✓ | ✓ | ✓ | ✓ |
| Studio / Director / Editor | ✓ | ✓ | ✓ | ✓ | ✓ |
| Standard mastering | — | ✓ | ✓ | ✓ | ✓ |
| Advanced mastering | — | — | ✓ | ✓ | ✓ |
| MP3 export | — | ✓ | ✓ | ✓ | ✓ |
| Course workflow | — | — | ✓ | ✓ | ✓ |
| Batch narration | — | — | — | ✓ | ✓ |
| API access / Team workspaces | FUTURE | FUTURE | FUTURE | FUTURE | FUTURE |

Engine entitlements: `pocket: true` on every plan — Pocket TTS is the sole
voice engine (v1.2.0 consolidation). Legacy engines `chatterbox` and `obi`
were removed from the runtime and no longer appear in the catalogue or the
generate schema; they can be neither granted nor selected. A request that
somehow reaches the entitlement layer with a legacy engine id denies with
`ENGINE_NOT_INCLUDED` (fail-closed).

**Mock-engine dev allowance (honest note):** the built-in `mock` provider is
development infrastructure, not a commercial engine. `checkEngine` explicitly
allows it regardless of plan (documented in code) so seeded demo profiles and
the hermetic test suite keep working. It is unreachable by client steering:
the generate schema only accepts `pocket`, voice profiles have
no client-writable provider fields, and
`tests/integration/m19-surfaces.test.ts` pins all three layers.

**Caching truth:** the Studio generation path synthesizes every request —
there is no row-level Studio cache in this repository. The M18-verified
caching layer is the **Director fingerprint cache**
(`segmentFingerprint` over text/voice/speed/exaggeration/cfgWeight/engine,
keyed to `users/{uid}/director-segments/{fp}.wav`). Cache-aware accounting
(§4) therefore lives on the Director path, and identical Director segments
settle at zero. No accounting code pretends a Studio cache exists.

Denial reasons (machine-readable, served as the `code` on the standard API
error envelope): `PLAN_REQUIRED`, `FEATURE_NOT_INCLUDED`,
`VOICE_LIMIT_REACHED`, `STORAGE_LIMIT_REACHED`, `INSUFFICIENT_CREDITS`,
`SUBSCRIPTION_INACTIVE`, `SUBSCRIPTION_EXPIRED`, `USAGE_PERIOD_EXPIRED`,
`ENGINE_NOT_INCLUDED`. HTTP semantics: `INSUFFICIENT_CREDITS` → 402 (with
`details.balance`), everything else → 403 (with `requiredPlan`/`currentPlan`
or `used`/`limit` context where applicable).

## 3. Credit system

`src/lib/credits.ts` — **1 base credit = 1 second of standard synthesis.**
Included allowances are the displayed minutes × 60 (table above).

Initial development multipliers (centralized, never priced at call sites;
CHANGE-CONTROL note in code ties the table to its unit test):

| Operation | Multiplier | Rationale |
|---|---|---|
| `generation` (Studio final) | 1.0 | base rate |
| `preview` (Pocket-forced) | 0.2 | cheap draft |
| `director_generation` | 1.0 | per synthesized segment |
| `mastering` | 0 | **zero until a real benchmark exists** — the mission forbids faking a cost; the architecture permits future pricing |
| `adjustment` / `refund` / `admin_credit` | 0 | valued explicitly per event |

Estimation before synthesis uses the measured calibration throughput
(~14 characters/second): `estimate = ceil(max(1, ceil(chars / 14)) × multiplier)`.
Settlement charges `max(1, round(measuredSeconds × multiplier))` — except the
explicit zero-charge path below. The multiplier applied is always recorded on
the ledger row. Low-balance UI thresholds are 50/20/10/0% (server behavior
never depends on them; at zero the reservation gate blocks billable work).

## 4. Accounting lifecycle

`src/lib/subscription.ts` + the append-only `UsageLedger` (Prisma).

- **Reserve → generate → settle.** Before synthesis the service reserves the
  estimate; after synthesis it settles the actual seconds × multiplier and
  releases the unused reservation in one atomic operation. Ledger fields
  record `estimatedCredits`, `reservedCredits`, `settledCredits`,
  `releasedCredits`, `durationSeconds`, `multiplier`, engine,
  `generationId`/`jobId`, and a unique `idempotencyKey`.
- **Failure → release.** Provider failure, voice-registration failure, or
  deletion-while-queued releases the reservation (`status: released`,
  `settled: 0`); no synthesis is charged when no usable output exists.
- **Cache hit → zero.** A Director segment whose fingerprint already exists in
  storage returns before any reservation — no new ledger row, no charge.
- **Idempotency.** Reservations are keyed (`studio-gen:{generationId}`,
  `director-seg:{voiceId}:{fingerprint}` [+`:force`]); a replayed key returns
  the original reservation instead of double-charging. Retries of one failed
  segment never re-charge cached siblings.
- **Concurrency.** The only gate is a single conditional `UPDATE`
  (`creditsUsed <= allowance − estimate`) on the subscription row — one
  winner per credit. Verified by racing 80+80 against 100 (exactly one
  succeeds, the loser receives the refreshed balance) and a 12-way swarm
  reserving exactly 600/600 with no negative balance
  (`tests/integration/subscription.test.ts`). SQLite-compatible, PostgreSQL-ready.
- **Usage periods.** UTC, 30 days, persisted `currentPeriodStart/End`;
  `renewPeriodIfLapsed` rolls the period on first touch after expiry and
  resets `creditsUsed` (admin adjustments persist; unused allowance does NOT
  roll over; historical ledger rows are never deleted). Free subscriptions
  use defined periods too. Wording in the UI is "usage resets", never
  "renews", for Free.

## 5. Enforcement surfaces (server-side)

All checks resolve through `src/lib/enforcement.ts` → the centralized
services. No route inspects a plan id. Hiding UI buttons is not authorization.

| Surface | Enforcement |
|---|---|
| `POST /api/voices/[id]/generate` (final + preview) | `studio` feature + engine entitlement; reservation before synthesis; settle actuals; release on failure; previews forced to Pocket server-side |
| `POST /api/director/generate-segment` | engine gate; cache-aware per-segment reserve/settle/release |
| `POST /api/director/generate-narration` | per-segment accounting with `jobId` ledger linkage |
| `POST /api/director/master` | mastering entitlement (standard → CREATOR, custom/advanced → PRO) + auditable zero-cost ledger row |
| `POST /api/voices` | plan voice limit → structured `VOICE_LIMIT_REACHED` (403); downgrades never delete voices |

Administrators are exempt from commercial gating so operators can run their
own platform; the exemption is applied inside the services, not per-route.

## 6. Read surfaces & admin controls

- `GET /api/subscription` — plan, status, period, truthful feature matrix
  (`publicPlan` projection: API/team appear under `futureFeatures`, never as
  features), allowance/usage/balance in credits and minutes, voice and
  storage meters, recent ledger entries. Derived from the same
  `getUsageSummary` enforcement uses, so it cannot drift from the gates.
- `GET /api/subscription/plans` — public sanitized catalogue (pricing page
  data source). Provider price IDs never leave the server.
- `GET /api/subscription/usage/history` — the user's own ledger
  (`?operation=` filter, limit 1–100).
- `GET/POST /api/admin/users/{id}/subscription` — Section U controls inside
  the existing admin architecture (`requireAdminUser`/`requireAdmin`, standard
  `ApiError` channel, revoked-account guard): inspect, `change_plan`,
  `grant_credits`. Every mutation writes a usage-ledger event
  (`adjustment` with `kind/from/to/byAdmin`, `admin_credit`) **and** an
  audit-event row (`admin.subscription_plan_changed`,
  `admin.subscription_credits_granted`). Ordinary users cannot change plans,
  grant credits, or settle ledger rows — pinned by security tests.

## 7. UI surfaces

- **`/pricing`** — five tiers rendered from `publicPlans()` via the display
  layer; exact display values; Pro visibly recommended; future capabilities
  only as "On the roadmap"; annual billing roadmap-only; every CTA navigates
  to registration — no checkout exists and none is simulated.
- **Dashboard card** (`components/subscription-usage-card.tsx`) — plan,
  generation `used / included` + remaining, voices `used / limit`, reset
  date, non-blocking low-balance notice, View Plans.
- **Settings plan/usage card** (`components/subscription-plan-card.tsx`) —
  plan + status, three meters (generation/voices/storage), period, recent
  auditable ledger entries.
- **Structured denial UX** (`components/denial-card.tsx` + `lib/display.ts`)
  — Studio (preview/final), voice creation, Director narration/segment retry,
  and mastering render enforcement denials from the server's structured
  `code`/`details`: insufficient credits shows used/allowance minutes and
  remaining; voice limit shows `used of limit`; plan/engine denials show
  current vs required plan; quota denials offer View Plans. Unknown codes
  keep the raw reason visible — nothing is silently swallowed.
- `src/lib/display.ts` is the single owner of the credit↔minute conversion,
  low-balance thresholds, and denial copy; no component does credit math and
  no pricing constant is duplicated client-side.

## 8. Live acceptance evidence

`tests/e2e-m19-live-acceptance.test.ts` — seven gates against the real
Pocket (:8010) and Chatterbox (:8001) servers, all passing (2026-09-16);
ledger dumps are written to `tmp/m19-live-evidence.md` (40 gate sections;
also rendered as `tmp/m19-live-evidence.html`).

| Gate | Evidence |
|---|---|
| A — Pocket | real WAV (24 kHz mono) served via signed URL; ledger settled `max(1, round(actualSeconds))` × 1.0, released = reserved − settled, balance reconciled |
| B — Chatterbox | reserved 8 → settled 6 → released 2 for measured audio; balance 0 → 6 |
| C — Failure/release | Pocket stopped via listener PID → generation failed → row `released/settled 0`, balance restored, only `pocket` rows exist (no OBI/F5), Chatterbox health unaffected → engine restarted in `finally` → retry settled |
| D — Cache hit | three Director segments regenerated identically: same audio keys, `generationTimeMs = 0`, zero new ledger rows, balance unchanged |
| E — Director per-segment | 3 misses charged per measured segment (→ 10); one `exaggeration` change re-charged exactly that segment (→ 14); forced retry charged once via `:force` key (→ 17) |
| F — Preview | preview ran on Pocket at ×0.2 (`operation: preview`) with the selected Chatterbox engine untouched; final ran on Chatterbox at ×1.0 (`operation: generation`) |
| G — Free plan | FREE/active provisioning; permitted generation consumed exactly its settled credits; second voice → 403 `VOICE_LIMIT_REACHED {used:1, limit:1}`; OBI → 403 `ENGINE_NOT_INCLUDED`; read surface mirrored everything truthfully |
| H — Plan change | admin FREE→PRO: target user immediately created a second voice; PRO→FREE: both voices survived, third denied `{used:2, limit:1}`; two ledger `adjustment` rows + two audit events |

Supporting runs: pre-existing multi-engine live suite 5/5
(`tests/e2e-multi-engine.test.ts`); hermetic suite 755 passed / 0 failed
(49 files, the 672-test M18 baseline included); Playwright happy path 1/1;
`tsc --noEmit` clean. Browser walkthrough (Dashboard, Pricing, Settings,
Studio + Director, Voices, History) verified live, including a real
voice-limit denial rendering the structured card and the dashboard meter
flipping to `1 / 1` at 100%.

## 9. M20 integration boundary

M19 is structurally ready for a card-only billing provider (M20 policy) and
nothing more: nullable `provider`, `providerCustomerId`,
`providerSubscriptionId` columns; per-plan `providerPriceIds` hooks
(currently null, never serialized to clients); `SUBSCRIPTION_INACTIVE` /
`PAST_DUE`-style statuses already modeled; webhook idempotency explicitly
out of scope until M20. No checkout, payment, or pricing-change logic exists.

## 10. Known limitations

- No self-serve plan changes: upgrades/downgrades are admin operations
  (M20 will define billing/proration timing).
- Mastering costs zero by policy until a real benchmark exists.
- Multipliers and allowances are initial development values chosen for
  deterministic testing — re-benchmark before real money (M20).
- The Studio path has no generation cache; caching lives in the Director
  fingerprint cache (§2). Studio cache-aware accounting would be new work.
- Storage enforcement remains the M8 quota system; plan storage quotas are
  catalogue metadata surfaced in the UI (single-tenant dev quotas still come
  from environment configuration).
- `checkDiskSpace` (M8) and the course-namespace `SAFE_KEY` question remain
  deferred, unchanged, per the M19 mission's out-of-scope list.
