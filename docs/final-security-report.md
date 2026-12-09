# NoriSwap final security report

## Scope and method

Reviewed the local Next.js application, wallet discovery, transaction preparation and receipt handling, staking and wallet reads, the Ammora indexer route, deployment configuration, and the npm lockfile. The review used OWASP ASVS 5.0 guidance for input validation, browser controls, resource protection, and configuration. It covered unsigned GIWA Sepolia reads and simulations plus controlled local tests. [OWASP ASVS](https://github.com/OWASP/ASVS)

## Findings and remediation

| Severity | Evidence | Remediation |
| --- | --- | --- |
| Critical, dev tooling | The npm tree included an affected `cross-spawn` on Windows. The app routes do not launch child processes. | Pinned the compatible 7.1.2 release in the lockfile. [Windows command injection advisory](https://github.com/advisories/GHSA-ghv9-86vm-4v8m) |
| High, dependencies | The original production audit flagged Viem's `ws` dependency and optional CDP, ABI, and Zod package paths. | Updated Viem to 2.58.10, resolved compatible dependency versions, and pruned unused optional entries when npm reconciled the lockfile. The production audit now reports zero findings. [ws advisory](https://github.com/advisories/GHSA-37g9-w4hg-h9qr) · [Zod advisory](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5) |
| High, transaction integrity | `SwapCard.tsx` accepted a successful hash without comparing the mined recipient, calldata, or value. Stake checked receipt sender and destination while leaving calldata and value unchecked. | Both flows now reconcile the mined transaction with the reviewed envelope and receipt block. Uncertain broadcasts and inconsistent RPC reads cannot silently create another wallet request. Replacement and timeout recovery retain transaction tracking. |
| Medium, contract identity | The direct market check searched for implementation bytes as a substring. The native helper check accepted any nonempty bytecode. | Compare exact runtime hashes for the observed helper, pool, factory, and implementations and validate both token identities and precisions. Keep the existing broader deployment and staking attestation rules. |
| Medium, wallet discovery | Wagmi processed raw wallet announcements before the modal validated them. Metadata could influence provider selection, and untrusted errors could be displayed as application messages. | Validate provider shape and metadata before constructing an explicit connector, bound discovery, disallow identity replacement, render external and SVG icons as the generic wallet icon, and show fixed error messages. A synchronous guard prevents duplicate connect requests. |
| Medium, indexer route | A fixed-origin request could follow redirects, upstream bodies were read without a size cap, and distinct cache misses could fan out without a load budget. | Allowlist exact routes on the fixed origin, refuse redirects, validate query keys and response envelopes, bound each response to 512 KiB, use fresh cached results, and coalesce identical in-flight work. Enforce a four-load concurrency ceiling and a per-process token bucket. |
| Medium, browser protection | The application did not set a CSP or dedicated framing policy. | Set a production per-document CSP nonce, restrict script and network sources, deny framing, and apply HSTS, MIME-sniffing, referrer, and permissions headers. Allow the existing Google Fonts origins and the GIWA HTTPS RPC. |

The review used the SDK examples and Viem simulation and write guidance when checking exact simulation payloads, receipts, approvals, and the distinct staking request and final-withdrawal actions. Connector behavior was checked against Wagmi. [Ammora examples](https://github.com/AmmoraLabs/ammora-examples) · [Viem simulation](https://viem.sh/docs/contract/simulateContract) · [Viem writes](https://viem.sh/docs/contract/writeContract) · [Wagmi](https://github.com/wevm/wagmi)

## Dependency and configuration checks

The opening npm audit reported 12 entries including one Critical and five High. The final all-dependency audit reported five Moderate entries through the ESLint 8 toolchain and no Critical or High findings. The development entries trace to the legacy file-cache and glob dependency chain; npm proposes upgrading to ESLint 10, which requires a separate lint integration migration. The advisory's CLI condition had no matching production path in the application. [glob advisory](https://github.com/advisories/GHSA-c6wh-w8c3-cv3g)

`npm ls --all` and a lockfile clean-install dry run were used to check the resolved tree. Installation used `--ignore-scripts`, and the lockfile remains in use. The Next.js and React versions were kept after reviewing the installed versions, npm findings, and current advisory records. [Next.js security advisories](https://github.com/vercel/next.js/security/advisories) · [Viem security advisories](https://github.com/wevm/viem/security) · [GitHub Advisory Database](https://github.com/advisories)

The scoped secret-pattern scan printed file names only and found no matching credentials in the application or inspected Git history. The scan of 24 production JavaScript assets found no matching secrets or browser-wallet fixture markers. Environment files and PEM files are ignored.

## Live GIWA verification

At block `0x2965abe`, the configured RPC reported chain **91342**. WETH and tAMM returned **18** and **6** decimals respectively. The pool returned tAMM as base, WETH as quote, the configured V5 factory in both factory getters, and an active flag. Bytecode hashes matched the existing WETH and legacy staking pins. The observed helper, pool, implementations, and factory were recorded in the direct-market pins. The legacy staking and helper EIP-1967 implementation, beacon, and admin slots read as zero. The tAMM and pool runtimes are observed minimal clones, with the implementation identities checked separately.

Unsigned calls through the configured public RPC passed for ETH wrapping, WETH unwrapping, ETH-to-tAMM through the native helper, WETH-to-tAMM through the direct pool, both exact approvals, Claim Rewards, and creating a withdrawal request. The reference account had zero tAMM allowance for the pool sale, and its unsigned sale reverted. Its pending final withdrawal also reverted at the checked block. An earlier read-only check reproduced the historical legacy withdrawal boundary. No blockchain writes were sent. [Legacy staking evidence](legacy-staking-recovery.md)

## Local validation

All **161 tests** passed, including the original 154 and seven focused cases for input boundaries, hostile metadata, upstream limits, runtime mismatches, and receipt integrity. The required sequence completed in order with `npm test`, `npm run typecheck`, `npm run lint`, `npm run build`, `git diff --check`, and `git status --short`.

| Production Edge mode | Verified at 1280 px and 390 px |
| --- | --- |
| `security` | Production CSP and distinct nonces, framing and other headers, hydration, invalid API parameters and method, wallet metadata and connect/disconnect, navigation, and Faucet links. |
| `transactions`, `balance-sync`, `conversions` | All six swap directions, approval continuation, HALF/MAX, wrap/unwrap, successful and failed receipts, same-hash retries, and independently reconciled balances. |
| `staking`, `reward-accrual`, `claim-balance-sync`, `withdrawal-claim` | Deposits and approvals, Claim Rewards, five-second accrual, claim-to-Swap balances, withdrawal requests, live countdown behavior under mocked block time, and final withdrawal claims. |

The browser tests used a local `next start` build with wallet and chain fixtures from `tests/amount-browser.mjs`. A qualifying test can be reproduced with `node tests/amount-browser.mjs http://localhost:3013 http://127.0.0.1:19434 security` against an isolated Edge debugging session. The staking modes accept the pinned runtime via `NORISWAP_STAKING_RUNTIME`. The separate live simulations above used the configured GIWA RPC.

## Remaining risks and deployment checklist

| Severity | Open item |
| --- | --- |
| High, protocol trust | The legacy staking source remains unverified. Runtime matching, observed clone identities, and simulations establish limited testnet evidence. Independent attestation of the wider Ammora deployment remains an external dependency. |
| Medium, tooling | Five Moderate development dependency entries remain in the legacy ESLint chain. Preserve the isolation of build inputs and review a compatible lint migration separately. |
| Medium, availability | Rate limits and coalescing operate per process. Hosts with multiple processes or instances need an aggregate request policy at their existing ingress. The Ammora indexer was unreachable from this environment, so the local production route's unavailable response and the direct on-chain swap path were verified. Healthy end-to-end indexer data still needs a check on the intended host. |
| Low, wallet trust | EIP-6963 metadata is self-asserted. A locally installed extension can still imitate a wallet name. Users authorize transfers through the provider they select. |
| Informational, session and finality | Announced wallet connectors require explicit selection in a new page session. In-app receipt recovery tracks the submitted hash. A full page reload can require checking wallet activity. Later chain reorganizations remain possible after one confirmation. |

- Serve the build through HTTPS on the intended origin. Check its nonce policy and first-party hydration through the actual ingress, and preserve security headers and the document's no-store policy.
- Check the deployed ingress request limits, trusted proxy configuration, API rate behavior, and connectivity to the fixed indexer. Monitor 429s and upstream failures.
- Install reproducibly from the committed lockfile and rerun the production audit and browser smoke tests on the intended host.
- Confirm the GIWA chain, supported addresses, runtime pins, and testnet disclosure before enabling public use. Recheck these values after upstream changes.

**GIWA Sepolia public testnet** passed local application verification. No unresolved Critical or High application-level finding was identified in this scope. Public rollout still depends on the host checklist, indexer connectivity, and acceptance of the documented protocol trust limits. **Mainnet or real funds** are outside the verified scope and are unsuitable under the current contract verification limits. The application and contracts have not received an independent security audit.
