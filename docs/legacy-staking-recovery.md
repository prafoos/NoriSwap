# GIWA Season 2 staking recovery

Chain 91342, staking contract `0x091d0B15121DD466e67DBE080E62C30D05b93C27`.
The official deployment configuration and read interface were recovered. The deployed
Solidity source, complete ABI and build inputs are still missing. Observed hashes in
this record are comparison values only; a runtime match is not source verification or
a security audit.

## Step 6.6 live recheck (2026-12-06)

- Blockscout v2 returned HTTP 200 with `creation_status: success`, 10,698 bytes of
  creation bytecode, 9,271 bytes of runtime bytecode, `implementations: []` and
  `proxy_type: null`. The response contains no source, ABI, compiler/build fields
  or decoded constructor arguments.
- The legacy source endpoint returned HTTP 200/status 1 with only the address;
  the ABI endpoint returned HTTP 200/status 0 and
  `Contract source code not verified`.
- Sourcify returned HTTP 400 for chain 91342; its HTTP 200 chain registry does
  not list that chain. No match result is available.
- A fresh `eth_getCode` read returned 9,271 bytes with Keccak-256
  `0x1341f1be9e1f632beac5d5081e910d071e2dd677e015fe2914744ed4ff6daff4`.
  The CBOR trailer decodes to solc 0.8.28 and IPFS CID
  `QmcR7NhMiesMbDeQ11UR4vYKz8V5PopsipKViJkKT8z4GC`. IPFS.io and dweb.link
  returned HTTP 403, and cloudflare-ipfs.com did not resolve; no metadata or
  source bytes were recovered and no recompilation was possible.
- The current EIP-1967 implementation, beacon and admin slots are zero. This
  does not establish that the contract has no custom upgrade mechanism. The
  runtime/proxy observations below remain supporting evidence, not source
  authentication.

## Public verification records

| Source | Result |
| --- | --- |
| [Blockscout v2 contract](https://sepolia-explorer.giwa.io/api/v2/smart-contracts/0x091d0B15121DD466e67DBE080E62C30D05b93C27) | HTTP 200. Successful creation, 10,698 bytes of creation input and 9,271 runtime bytes. Empty implementations list and null proxy type. No source, ABI, compiler settings, decoded constructor arguments or libraries. |
| [Blockscout v2 address](https://sepolia-explorer.giwa.io/api/v2/addresses/0x091d0B15121DD466e67DBE080E62C30D05b93C27) | HTTP 200, `is_verified: false` and no contract name. |
| [Legacy getsourcecode](https://sepolia-explorer.giwa.io/api?module=contract&action=getsourcecode&address=0x091d0B15121DD466e67DBE080E62C30D05b93C27) | HTTP 200, status 1, result contained only the address. |
| [Legacy getabi](https://sepolia-explorer.giwa.io/api?module=contract&action=getabi&address=0x091d0B15121DD466e67DBE080E62C30D05b93C27) | HTTP 200, status 0, null result, “Contract source code not verified”. |
| [Sourcify contract lookup](https://sourcify.dev/server/v2/contract/91342/0x091d0B15121DD466e67DBE080E62C30D05b93C27?fields=all) | HTTP 400, `unsupported_chain`. The [chain list](https://sourcify.dev/server/chains) returned HTTP 200 and omitted 91342. Neither runtime nor creation match was assessed. |

## Creation, runtime and metadata

The [creation transaction](https://sepolia-explorer.giwa.io/tx/0x7ea91eba5e11fb2824918443ec9b34651f4f354d213f04260e0fbda0bc6be96a)
from `0x13cD27a6E337097dB858C9C4FA472FbAd2F2c637` successfully created the exact address at block 41393755.
Its input matched Blockscout byte for byte (Keccak-256 `0x7ff7a9010336c65fceea8bfed7f311373b0bbff28b80cca7206325e5102152c6`).
RPC runtime bytes at the creation block and at 43186994 (block hash `0x39c7993b34b66192907f7526c0c82ed43160512da001d212ec960f84b3ee7541`) matched each other and Blockscout.
Runtime Keccak-256 was `0x1341f1be9e1f632beac5d5081e910d071e2dd677e015fe2914744ed4ff6daff4`.

The final two bytes `0033` delimit a 51-byte CBOR map. Its `solc` bytes
`00081c` encode 0.8.28. Its `ipfs` value
`1220d128173f193bf206e46dc0c536037ab478fa6d3816cbc9596c59ca31e756ea75`
encodes CIDv0 `QmcR7NhMiesMbDeQ11UR4vYKz8V5PopsipKViJkKT8z4GC`.
The delegated routing lookup returned HTTP 200 and an empty provider list.
IPFS.io and dweb.link returned HTTP 429. Pinata and Filebase timed out.
Further gateways returned an HTML page or an error. No metadata bytes or
content-addressed sources were recovered for verification or recompilation.

At block 43186994 the EIP-1967 implementation, beacon and admin slots were zero.
The runtime is longer than the standard EIP-1167 clone and the executable prefix
has no DELEGATECALL or CALLCODE opcodes when PUSH operands are skipped.
The apparent byte `f2` at offset 9168 lies inside the OwnershipTransferred event
topic constant after the INVALID delimiter. These observations support a direct
implementation. The `owner()` getter returned the deployer. The owner's powers
and other administrative or upgrade controls require source review.

## Official interface and observed behavior

An unauthenticated browser load of the [official staking page](https://ammora.org/waitlist#staking)
received HTTP 200 from its public Season 2 configuration endpoint.
The returned `contracts.staking` and `contracts.token` matched the address above
and `0x10B3Cc2fc981277Ada576891CF649D0ABA768B06`. The
[page bundle](https://ammora.org/_next/static/chunks/6836-17c057eb590c8fe2.js)
selects chain 91342 and supplies the staking ABI fragment. Direct RPC confirmed
the token getter and six decimals. The [examples repository](https://github.com/AmmoraLabs/ammora-examples/tree/aa62e63151b5f2a98f26e5f299d8d41018501292)
and [SDK documentation](https://docs.ammora.org/) did not supply a reviewed build
for this exact address.

- The application calls `deposit(amount)`, `claim()`, `requestWithdrawal(amount)` and `withdraw(requestId)`. The fragment declares a uint256 return from the request.
- The application enumerates `pendingWithdrawalIds(account)` and reads `withdrawals(account,id)` for amount and unlock timestamp. At block 43012588 the [request](https://sepolia-explorer.giwa.io/tx/0xf40941c88e19cd19be878968cf7047130b4080a2dad9e196b91cb043b8242a46) from `0xd62321f0cda8f42cd66711272805cd4a564239f8` had ID 0, amount 1000000 raw, block time 1796357704 and unlock time 1796444104. For that account an unsigned `withdraw(0)` reverted with `0x9488aaa6` at block 43098987 (unlock minus one second) and succeeded at 43098988 (exact unlock). No state overrides or sends.
- `accounts(account)` returns six words. For a current-position estimate the preview input is the full active stake. The app's ABI supplies the result fields and units. NoriSwap uses the returned effective APR in bps × 10¹⁸ and daily reward in raw tAMM × 10¹⁸. The private accounting formula was not reconstructed.
- At block 43186994, `0xe627f012c94f304ebe83a3ec476a3ea33cc7b716` had 102830000 raw active, 921 raw claimable, no pending IDs and deposits open. The preview yielded `516512690848974033893` APR units and `14551506849315068467200` daily units. The UI truncates to 5.1651% and 0.014551 tAMM/day at that block.

To authenticate writes, obtain the exact CID's metadata and referenced sources
or a verifiable Standard JSON build with the exact compiler, settings, library
links, immutable and constructor data for this creation transaction. Compare the
recompiled output and review each operation's authorization and accounting.

## Step 6.7 testnet integration

The staking UI now permits deposit, claim, withdrawal request and final withdrawal
on GIWA Sepolia only after a per-session, unchecked-by-default acknowledgment that
the source is unverified. This is a deliberately limited testnet execution policy,
not independent authentication of contract behavior. Before wallet confirmation it
checks the pinned runtime hash and byte length, token identity and precision, and
the EIP-1967 implementation, beacon and admin slots. The acknowledgement is not
persistent; the app never signs or broadcasts without a separate user action in
their wallet.

Each operation is simulated before review and again before submission. Deposits
request only the exact shortfall allowance to the pinned staking spender, and
approval and deposit have separate wallet confirmations. Confirmed receipts must
match the transaction hash and successful status; tAMM transfer logs and relevant
post-transaction account state are reconciled before the UI reports success.
Account and chain changes invalidate the execution context. Final withdrawals use
the request ID and `unlockAt` returned by the public getters; the UI does not
calculate a local cooldown or infer a request timestamp.

The UI labels tier and daily/annual earnings figures as indicative estimates from
the published marginal caps. The contract's reward accounting and those published
caps have not been independently reconciled, so these figures are not an
authenticated APR, guarantee or APY. The `preview` getter's observed output remains
recorded above as chain evidence, not used as a verified earnings promise.
