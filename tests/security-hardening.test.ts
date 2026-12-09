import assert from "node:assert/strict";
import test from "node:test";
import { type Address, type Hex, type PublicClient } from "viem";
import { AMMORA_DATA_ORIGIN, fetchAmmoraResponse, parseAmmoraQuery, parseAmmoraUpstreamJson, readLimitedAmmoraBody } from "../src/lib/ammoraApiSecurity.ts";
import { validateWalletAnnouncement, walletErrorMessage } from "../src/lib/wallet.ts";
import { assertConfirmedTransaction, ConfirmedTransactionMismatch } from "../src/lib/transactionIntegrity.ts";
import { validDecimalInput } from "../src/components/swapQuoteState.ts";
import {
  TAMM_ADDRESS, TAMM_NATIVE_FACTORY, TAMM_NATIVE_HELPER, TAMM_NATIVE_POOL, WETH_ADDRESS,
  verifyTammDirectMarket, verifyTammNativeMarket,
} from "../src/lib/ammoraNativeSwap.ts";
import marketRuntime from "./fixtures/giwa-swap-runtime.json" with { type: "json" };
import { readFile } from "node:fs/promises";

const owner = "0x1111111111111111111111111111111111111111";
const destination = "0x2222222222222222222222222222222222222222";
const uuid = "2ccddad5-18ec-4810-a553-aa8219eb452b";
const provider = { request: async () => [], on() {}, removeListener() {} };

test("injected metadata is bounded and external and SVG images are discarded", () => {
  assert.equal(validateWalletAnnouncement({ info: { name: "Wallet", uuid }, provider: { request() {} } }), null);
  assert.equal(validateWalletAnnouncement({ info: { name: "x".repeat(81), uuid }, provider }), null);
  assert.equal(validateWalletAnnouncement({ info: { name: "Wallet", uuid: "wallet" }, provider }), null);
  const result = validateWalletAnnouncement({ info: { name: " Wallet\u202e ", uuid, icon: "https://example.invalid/icon.png" }, provider });
  assert.equal(result?.provider, provider);
  assert.deepEqual(result?.info, { name: "Wallet", uuid, icon: undefined });
  const svg = btoa('<svg xmlns="http://www.w3.org/2000/svg"><rect width="1" height="1"/></svg>');
  assert.equal(validateWalletAnnouncement({ info: { name: "Wallet", uuid, icon: "data:image/svg+xml;base64,"+svg }, provider })?.info.icon, undefined);
  assert.equal(walletErrorMessage({ message: "Untrusted provider text" }), "The wallet request could not be completed.");
  assert.equal(walletErrorMessage({ code: "4001" }), "Wallet request rejected.");
});

test("Ammora query parsing rejects unknown, duplicate and incompatible parameters", () => {
  const request = (query: string) => parseAmmoraQuery(new URL("http://localhost/api/ammora"+query));
  assert.deepEqual(request("?scope=positions&owner="+owner), { scope:"positions", ownerValue:owner, poolValue:null });
  for (const query of ["?url=http://127.0.0.1", "?scope=all&scope=positions", "?owner=", "?pool=none",
    "?scope=activity&pool="+destination+"&owner="+owner, "?owner="+"a".repeat(260)]) {
    assert.equal(request(query), null);
  }
});

test("fixed Ammora upstream refuses private destinations and redirects before returning data", async t => {
  const fetchMock = t.mock.method(globalThis, "fetch", async (_url: URL, init: RequestInit) => {
    assert.equal(init.redirect, "error");
    return new Response(null, { status: 302, headers: { location: "http://127.0.0.1/" } });
  });
  for (const target of ["http://127.0.0.1/v1/pools/search", "http://10.0.0.1/", "https://example.invalid/v1/pools/search",
    AMMORA_DATA_ORIGIN+"/other", AMMORA_DATA_ORIGIN+"/v1/pools/1/"+destination+"/swaps"]) {
    await assert.rejects(fetchAmmoraResponse(target), /Unexpected Ammora upstream request/);
  }
  assert.equal(fetchMock.mock.callCount(), 0);
  await assert.rejects(fetchAmmoraResponse(AMMORA_DATA_ORIGIN+"/v1/pools/search"), /redirect/);
  assert.equal(fetchMock.mock.callCount(), 1);
});

test("streamed indexer responses are limited before parsing and successful bodies must be JSON", async () => {
  await assert.rejects(readLimitedAmmoraBody(new Response("<html/>")), /content type/);
  const stream = new ReadableStream({ start(controller) {
    controller.enqueue(new Uint8Array(9));
    controller.enqueue(new Uint8Array(9));
    controller.close();
  } });
  await assert.rejects(readLimitedAmmoraBody(new Response(stream, { headers: { "content-type": "application/json" } }), 16), /size limit/);
  assert.equal(await readLimitedAmmoraBody(Response.json({ items: [] })), '{"items":[]}');
  const url = AMMORA_DATA_ORIGIN+"/v1/pools/search";
  assert.throws(() => parseAmmoraUpstreamJson(url, '{"items":[{"metrics":null}]}', true), /schema/);
  assert.deepEqual(parseAmmoraUpstreamJson(url, '{"items":[]}', true), { items: [] });
});

test("receipt reconciliation checks the exact transaction and its mined block", async () => {
  const hash = `0x${"a".repeat(64)}` as Hex;
  const blockHash = `0x${"b".repeat(64)}` as Hex;
  const expected = { from: owner, to: destination, data: "0x1234", value: 1n } as const;
  const mined = { hash, blockHash, blockNumber: 5n, from: owner, to: destination, input: "0x1234", value: 1n };
  const receipt = { transactionHash: hash, blockHash, blockNumber: 5n, from: owner, to: destination } as const;
  const client = (transaction: object) => ({ getTransaction: async () => transaction } as Pick<PublicClient, "getTransaction">);
  await assertConfirmedTransaction(client(mined), receipt, expected);
  for (const mismatch of [{ from: destination }, { to: owner }, { input: "0x1235" }, { value: 2n }]) {
    await assert.rejects(assertConfirmedTransaction(client({ ...mined, ...mismatch }), receipt, expected), ConfirmedTransactionMismatch);
  }
  await assert.rejects(assertConfirmedTransaction(client({ ...mined, blockNumber: 6n }), receipt, expected), /has not reconciled/);
});

test("amount input cannot exceed the contract uint256 boundary", () => {
  const maximum = (1n << 256n) - 1n;
  assert.equal(validDecimalInput(maximum.toString(), 0), true);
  assert.equal(validDecimalInput((maximum+1n).toString(), 0), false);
  assert.equal(validDecimalInput("1".repeat(5000), 18), false);
});

test("market rejects modified runtime, wrong-chain reads and unexpected token identity", async () => {
  const weth = (await readFile(new URL("fixtures/giwa-weth-runtime.hex", import.meta.url), "utf8")).trim();
  const codes: Record<string, string> = { ...marketRuntime, [WETH_ADDRESS.toLowerCase()]: weth };
  const create = (modified?: Address, chainId = 91_342, decimals = 6) => ({
    getChainId: async () => chainId,
    getBlockNumber: async ({ cacheTime }: { cacheTime: number }) => {
      assert.equal(cacheTime, 0);
      return 100n;
    },
    getBytecode: async ({ address }: { address: Address }) =>
      address === modified ? "0x6000" : codes[address.toLowerCase()],
    readContract: async ({ functionName, address }: { functionName: string; address: Address }) => {
      switch (functionName) {
        case "baseToken": return TAMM_ADDRESS;
        case "quoteToken": return WETH_ADDRESS;
        case "factory": case "authorizedFactory": return TAMM_NATIVE_FACTORY;
        case "isActive": return true;
        case "decimals": return address === TAMM_ADDRESS ? decimals : 18;
        default: throw new Error("Unexpected market read.");
      }
    },
  } as unknown as PublicClient);
  await verifyTammNativeMarket(create());
  await assert.rejects(verifyTammDirectMarket(create(TAMM_NATIVE_POOL)), /implementation could not be verified/);
  await assert.rejects(verifyTammNativeMarket(create(TAMM_NATIVE_HELPER)), /native execution contract/);
  await assert.rejects(verifyTammDirectMarket(create(undefined, 1)), /GIWA Sepolia/);
  await assert.rejects(verifyTammDirectMarket(create(undefined, 91_342, 18)), /implementation could not be verified/);
});
