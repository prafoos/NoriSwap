# NoriSwap

NoriSwap is a Next.js 15 App Router interface for swapping test tokens, staking tAMM, and finding faucets on GIWA Sepolia. It integrates Ammora testnet markets and uses the Ammora Protocol SDK for pool discovery and deployment checks. NoriSwap is for testnet use only. The application and its underlying contracts have had no independent security audit.

## Requirements

- Node.js 24 (used for local validation)
- npm
- A browser wallet such as MetaMask, Rabby, or Coinbase Wallet

## Run locally

```bash
npm ci
npm run dev
```

Open [http://localhost:3000](http://localhost:3000). Wallet connections use Wagmi's EIP-6963 discovery for installed browser wallets, including Rabby. GIWA Sepolia native ETH, WETH, and tAMM are bundled in `src/lib/tokens.ts`.

## Network and wallet

The app targets GIWA Sepolia (chain ID `91342`, RPC `https://sepolia-rpc.giwa.io`, explorer `https://sepolia-explorer.giwa.io`). Wagmi discovers EIP-6963 injected wallets independently, with a Rabby fallback for browsers exposing it only through `window.ethereum.providers`. The wallet dialog supports connect, disconnect, address copying, and network switching. Wagmi and viem supply account, wallet, and public clients to transaction components.

## Protocol integration

- Browser data requests use the same-origin `/api/ammora` route for pool activity. When the upstream indexer is unavailable, the app reports unavailable or stale data. Supported swap quotes use GIWA Sepolia RPC reads.
- Swap supports all six directions between GIWA ETH (native), WETH at `0x4200000000000000000000000000000000000006` (18 decimals), and tAMM at `0x10B3Cc2fc981277Ada576891CF649D0ABA768B06` (6 decimals).
- ETH/WETH conversions use the WETH contract directly. tAMM routes use a runtime-pinned Ammora pool and, where applicable, a runtime-pinned native helper. Transaction preparation checks contract identity and simulates the requested operation before wallet confirmation.
- Pool activity is indexed data. NoriSwap does not create pool contracts.
- Token amounts use `bigint` raw units and `viem` parsing/formatting helpers.
- Wallet native ETH and ERC-20 balances are read directly from the GIWA RPC and synchronized immediately after confirmed transactions. The wallet prompts the user to approve each transaction.

## Current integration status

The Ammora SDK is pinned to `@ammora-protocol/sdk@0.3.9`. Attestation for the wider SDK deployment remains incomplete. The supported direct-market and wrap/unwrap paths use their own runtime checks. [Historical integration findings](./docs/X-APPENDICES.md)

## Stake

Stake supports tAMM deposits, automatic reward refresh, Claim Rewards, withdrawal requests, and Claim Withdrawal. Pending withdrawals use the unlock time returned by the contract.

The legacy staking contract source remains unverified. Staking writes require a per-session acknowledgment, runtime and token checks, simulation, and separate wallet confirmation. Reward estimates are indicative. [Legacy staking limitations](./docs/legacy-staking-recovery.md)

## Verify and build

```bash
npm test
npm run typecheck
npm run lint
npm run build
```

Use `npm start` to serve the production build locally. See the [final security report](./docs/final-security-report.md) for the validation scope and remaining risks.

## Faucet

The Faucet tab adds GIWA Sepolia to a compatible wallet and links to the GIWA and Lambda256 ETH faucets and Ammora Season 2 rewards page. NoriSwap does not custody or mint official faucet assets.

`contracts/TestnetFaucet.sol` is an optional sample for a custom test ERC-20. It must only be deployed on a test network, and its deployer must separately grant the faucet contract the token's mint permission. The interface and ABI are provided in `src/lib/TestnetFaucetAbi.ts`; no faucet contract is deployed by this app.

## Configuration and support

No environment variables are required for local development. The public RPC, explorer, and chain ID are defined in `src/lib/chain.ts`. The Data API endpoint and timeout policy are in `src/app/api/ammora/route.ts`, and the reviewed SDK deployment is in `src/lib/ammora.ts`. Use only testnet assets with NoriSwap.
