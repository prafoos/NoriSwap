# NoriSwap

NoriSwap is a Next.js 15 App Router interface for the GIWA Sepolia testnet. It uses the Ammora Protocol SDK for pool discovery, quote planning, exact-input swap execution, and supported position actions.

## Requirements

- Node.js 20.9 or later
- npm
- A browser wallet such as MetaMask, Rabby, or Coinbase Wallet

## Run locally

```bash
npm install
npm run dev
```

Open [http://localhost:3000](http://localhost:3000). Wallet connections use Wagmi's EIP-6963 discovery for installed browser wallets, including Rabby. GIWA Sepolia native ETH, WETH, and tAMM are bundled in `src/lib/tokens.ts`.

## Verify and build

```bash
npx tsc --noEmit
npm run build
```

Use `npm start` to serve the production build.

## Network and wallet

The app targets GIWA Sepolia (chain ID `91342`, RPC `https://sepolia-rpc.giwa.io`, explorer `https://sepolia-explorer.giwa.io`). Wagmi discovers EIP-6963 injected wallets independently, with a Rabby fallback for browsers exposing it only through `window.ethereum.providers`. The wallet dialog supports connect, disconnect, address copying, and network switching. Wagmi and viem supply account, wallet, and public clients to transaction components.

## Protocol integration

- Browser data requests use the same-origin `/api/ammora` route for pool activity and LP position indexing. Swap route discovery and quote preparation use SDK-reviewed GIWA Sepolia deployments and on-chain RPC reads; neither requires the Ammora indexer or Blockscout.
- The Swap selector contains only GIWA ETH (native), WETH at `0x4200000000000000000000000000000000000006`, and tAMM at `0x10B3Cc2fc981277Ada576891CF649D0ABA768B06` (6 decimals). Native ETH/WETH conversions use the verified WETH contract directly.
- Swap quotes and execution plans use the reviewed GIWA Sepolia deployment catalog in SDK `@ammora-protocol/sdk@0.3.9`. The SDK checks pool provenance, builds exact approvals, simulates and executes the quote; pools with unsupported types are not offered for swapping.
- Pool activity and wallet LP positions are indexed data. Indexed positions are revalidated on-chain. If a pool is absent from the indexer, users can enter its address: DAMM pools are checked against reviewed SDK profiles, and ALMM pools against the reviewed GIWA factory before NoriSwap reads state or prepares an action. New position IDs are decoded from confirmed receipts. NoriSwap does not create pool contracts.
- Token amounts use `bigint` raw units and `viem` parsing/formatting helpers.
- Wallet native ETH and ERC-20 balances are read directly from the GIWA RPC, independently of the Data API, and refreshed after successful swaps and liquidity changes. Transaction prompts and receipts remain under the wallet's control.
- Liquidity reads manually entered pool state directly from GIWA Sepolia and can find discovered pools by token pair, including custom ERC-20 addresses, before creating DAMM or ALMM positions without waiting for the indexer. Wallet position enumeration remains indexer-backed.

## Faucet

The Faucet tab adds GIWA Sepolia to a compatible wallet and links to the GIWA and Lambda256 ETH faucets and Ammora Season 2 rewards page. NoriSwap does not custody or mint official faucet assets.

`contracts/TestnetFaucet.sol` is an optional sample for a custom test ERC-20. It must only be deployed on a test network, and its deployer must separately grant the faucet contract the token's mint permission. The interface and ABI are provided in `src/lib/TestnetFaucetAbi.ts`; no faucet contract is deployed by this app.

## Configuration and support

The public RPC, explorer, and chain ID are defined in `src/lib/chain.ts`; the Data API endpoint and timeout policy are in `src/app/api/ammora/route.ts`; the reviewed SDK deployment is in `src/lib/ammora.ts`. Never use testnet addresses or faucet tokens as production assets. Review the Ammora SDK release and each deployment before extending this application to another chain.
