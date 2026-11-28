# NoriSwap — External Blocker Appendices

## X Appendix 01 — Ammora Deployment Attestation

**Status: BLOCKED**

- Network: GIWA Sepolia
- Chain ID: `91342`
- Installed SDK: `@ammora-protocol/sdk@0.3.9`
- Isolated SDK tested: `@ammora-protocol/sdk@0.4.1`
- Exact SDK error: `MISSING_RUNTIME_HASH`
- Affected contract: `0x35353a2Dab7426EcCAeC6f5FB267702a542ab68fA`
- Affected contract role: Ammora V4 launch factory
- SDK role: `active.launch.factory`, `recognized.launchFactories`
- Previously verified SDK-pinned expected runtime hash:
  `0xf4bdf481252fb37bae95df148ba66e788ff59f22205d4e9c2f4df2c55c4fa173`
- A live read-only comparison found that the expected runtime hash matched the
  actual runtime hash exactly.

### Evidence limitations

The official verification manifest is
`https://ammora-docs.vercel.app/deployments/giwa-sepolia-v4/verification-manifest.json`.
It declares GIWA Sepolia chain `91342`, deployment
`ammora-v4-shared-core`, schema version `1`, and source commit
`bde6a1e15916333d371c0afe5c90a061e8aa5709`. Its 24 contracts do not cover the
active auto-route launch factory or the complete route, DAMM, ALMM, router, and
position-manager dependency set used by NoriSwap.

The SDK's `giwaSepoliaAtomicLaunchDeployment` profile contains the matching
launch-factory runtime hash, but the SDK marks it as custom provenance and
documents it as narrow launch scope. It does not establish complete
deployment attestation for all existing NoriSwap transaction paths.

Both SDK 0.3.9 and an isolated SDK 0.4.1 probe reproduced
`MISSING_RUNTIME_HASH`.

### Affected operations

All Ammora protocol writes remain blocked:

- Exact-input swaps
- Native-asset swap routing
- DAMM concentrated liquidity
- DAMM compounding liquidity
- ALMM liquidity operations
- Position management
- Liquidity removal
- Fee claims

Independent ETH/WETH wrapping and unwrapping remain outside Ammora attestation.

### Existing protection

NoriSwap retains a fail-closed guard immediately before Ammora transaction
preparation and submission. Deployment status, network changes, expiration,
unverified transaction targets, and unverified approval spenders block
affected operations.

### Required evidence and support request

An authoritative, runtime-pinned Ammora release manifest is required for the
active GIWA auto-route deployment. It must cover the chain, release identity,
source commit, launch factory, DAMM and compounding factories, ALMM factory,
position managers, routers, execution registry, adapters, approval spenders,
and required proxy implementation identities with independently reviewed
runtime code hashes.

The technical support request prepared during Step 4.3.1 remains ready for
Ammora Protocol. It has not been sent.

### Resolution criteria

1. Ammora publishes complete authoritative deployment evidence.
2. Required dependency coverage is verified.
3. SDK attestation succeeds for the active deployment.
4. Transaction targets and approval spenders remain validated.
5. Affected operations receive separate live read-only and approved transaction verification.

---

## X Appendix 02 — Ammora Data API Unavailability

**Status: EXTERNAL LIMITATION**

- Official endpoint:
  `https://ammora-giwa-sepolia-data.fly.dev`
- Previous behavior: 4-second per-request timeout and 12-second overall deadline.
- DNS: both IPv4 and IPv6 records resolved in prior checks.
- Current live check: HTTP no response before a 15-second curl timeout.
- Local `/api/ammora` route: HTTP 200 is retained for application resilience,
  but the response reports `availability: "unavailable"` and does not represent
  upstream success.

### Existing protection

- Bounded retries with backoff and jitter
- Cancellation support
- Overall request deadline
- Independent pool, position, activity, and launch-source failures
- Fresh, stale, and expired cache states
- Owner-specific position cache isolation
- No upstream success is inferred from an empty array

RPC discovery continues independently and uses reviewed SDK factory and pool
discovery interfaces. Pool discovery is currently recent-only, not a complete
historical index.

### Unsupported indexed functionality

RPC fallback does not restore:

- Historical indexed pool volume
- Indexed activity
- Indexed wallet position history
- APR, TVL, or metrics produced only by the Data API
- Server-side successful-empty position knowledge

### Resolution criteria

1. The official upstream API becomes reliably available.
2. Supported SDK endpoints return valid typed responses.
3. Indexed pool and position data are verified.
4. The frontend accurately distinguishes recovered, stale, partial, and unavailable data.
