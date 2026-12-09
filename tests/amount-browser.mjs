// Run against a local NoriSwap server and an isolated Chromium debugging port.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
const origin = process.argv[2] ?? "http://localhost:3013";
const debug = process.argv[3] ?? "http://127.0.0.1:19434";
const target = await (await fetch(debug + "/json/new?about:blank", {method:"PUT"})).json();
const socket = new WebSocket(target.webSocketDebuggerUrl);
await new Promise(resolve => { socket.onopen = resolve; });
let id = 0;
function send(method, params = {}) {
  const request = ++id;
  return new Promise((resolve, reject) => {
    function receive(event) {
      const message = JSON.parse(event.data);
      if (message.id !== request) return;
      socket.removeEventListener("message", receive);
      if (message.error) reject(Error(message.error.message)); else resolve(message.result);
    }
    socket.addEventListener("message", receive);
    socket.send(JSON.stringify({id:request, method, params}));
  });
}
async function evaluate(expression) {
  const result = await send("Runtime.evaluate", {expression, returnByValue:true});
  if (result.exceptionDetails) throw Error(result.exceptionDetails.text);
  return result.result.value;
}
async function wait(expression) {
  for (let i = 0; i < 120; i++) {
    if (await evaluate("Boolean("+expression+")")) return;
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  throw Error("Timed out waiting for " + expression + "; " + (await evaluate("document.body.innerText")).slice(-500));
}
async function click(expression) {
  const point = await evaluate(`(()=>{const element=${expression};if(!element)throw Error("Missing clickable element");
    element.scrollIntoView({block:"nearest",inline:"nearest"});
    const rect=element.getBoundingClientRect();return{x:rect.left+rect.width/2,y:rect.top+rect.height/2}})()`);
  await send("Input.dispatchMouseEvent",{type:"mousePressed",x:point.x,y:point.y,button:"left",clickCount:1});
  await send("Input.dispatchMouseEvent",{type:"mouseReleased",x:point.x,y:point.y,button:"left",clickCount:1});
}
async function replaceInput(expression, value) {
  await evaluate(`${expression}.focus();${expression}.setSelectionRange(0,${expression}.value.length)`);
  await send("Input.insertText",{text:value});
}
function units(value, decimals) {
  const [whole, fraction = ""] = value.split(".");
  return BigInt(whole || "0") * 10n ** BigInt(decimals) +
    BigInt((fraction + "0".repeat(decimals)).slice(0, decimals) || "0");
}
function observeLiveRewards() {
  const account = "0xe627f012c94f304ebe83a3ec476a3ea33cc7b716";
  const provider = {isRabby:true, on(){}, removeListener(){}, async request({method}) {
    if (method === "eth_chainId") return "0x164ce";
    if (method === "eth_accounts" || method === "eth_requestAccounts") return [account];
    if (method === "wallet_requestPermissions" || method === "wallet_getPermissions") {
      return [{parentCapability:"eth_accounts",caveats:[{type:"restrictReturnedAccounts",value:[account]}]}];
    }
    throw Error("Read-only verification wallet refused "+method);
  }};
  Object.defineProperty(window,"ethereum",{get:()=>provider});
  window.addEventListener("eip6963:requestProvider",() => window.dispatchEvent(new CustomEvent("eip6963:announceProvider",{detail:{
    info:{uuid:"39e89784-5f29-4bc5-a4e8-52d49c212ea4",name:"Browser Test Wallet",rdns:"org.example.readonly",
      icon:"data:image/png;base64,iVBORw0KGgo="},provider,
  }})));
  window.__liveRequests = [];
  window.__liveRendered = [];
  const nativeFetch = window.fetch.bind(window);
  window.fetch = async (resource, options) => {
    if (new URL(resource.url ?? resource,location.href).origin !== "https://sepolia-rpc.giwa.io") {
      return nativeFetch(resource, options);
    }
    const sent = new Date().toISOString();
    const phase = window.__livePhase;
    const body = options?.body ?? await resource.clone().text();
    const request = JSON.parse(body);
    const records = (Array.isArray(request) ? request : [request]).map(r => ({sent,phase,request:r}));
    window.__liveRequests.push(...records);
    try {
      const response = await nativeFetch(resource, options);
      void response.clone().json().then(data => {
        for (const r of records) {
          const reply = Array.isArray(data) ? data.find(reply=>reply.id===r.request.id) : data;
          r.received = new Date().toISOString();
          r.result = reply?.result;
          r.error = reply?.error;
          if (r.request.params?.[0]?.data?.startsWith("0x402914f5") && r.result) {
            r.block = Number(r.request.params[1]);
            r.claimableRaw = BigInt(r.result).toString();
            setTimeout(() => {
              r.rendered = document.querySelector(".stake-rewards .module-amount")?.textContent.trim();
            },100);
          }
        }
      }).catch(error => { for (const r of records) r.error=String(error); });
      return response;
    } catch (error) {
      for (const r of records) r.error = String(error);
      throw error;
    }
  };
}

function mockWallet(stakingRuntime, wethRuntime, conversionsOnly, balanceSync, rewardAccrual, marketRuntime) {
  const initialAccount = "0xe627f012c94f304ebe83a3ec476a3ea33cc7b716";
  const poolAddress = "0x1ef92a6a9bb4bbed2b385dd5e688f88e7965bcf8";
  const wethAddress = "0x4200000000000000000000000000000000000006";
  const tammAddress = "0x10b3cc2fc981277ada576891cf649d0aba768b06";
  const stakingAddress = "0x091d0b15121dd466e67dbe080e62c30d05b93c27";
  const word = value => "0x" + BigInt(value).toString(16).padStart(64, "0");
  const hex = value => "0x" + value.toString(16);
  window.__mockAccount = initialAccount;
  window.__mockChain = "0x164ce";
  window.__writes = [];
  window.__allowances = {};
  window.__receiptReads = [];
  window.__heldRefresh = [];
  window.__head = 100;
  window.__ethBalanceWei = 1_000_000_000_000_000_000n;
  window.__wethBalanceWei = 1_000_000_000_000_000_000n;
  window.__tammBalanceWei = 20_000_000n;
  window.__balanceBlocks = {};
  window.__rewardReads = [];
  window.__rewardBlocks = {};
  window.__stake = stakingRuntime ? { balance: 1_234_567, active: 5_000_000, rewards: 10_000,
    timestamp: 1_733_297_028, requests: [], nextId: 0 } : null;
  window.__settle = (index, status = "0x1", wethReceived = 0) => {
    const tx = window.__writes[index];
    const blockNumber = hex(++window.__head);
    const blockHash = word(window.__head);
    const selector = tx.data.slice(0,10);
    const tracked = balanceSync && status === "0x1" && !["0x095ea7b3","0x9ee679e8"].includes(selector);
    const tammFunds = () => BigInt(window.__stake?.balance ?? window.__tammBalanceWei);
    const prior = {native: window.__ethBalanceWei, [wethAddress]: window.__wethBalanceWei, [tammAddress]: tammFunds()};
    if (tracked) {
      window.__balanceBlocks[window.__head - 1] = prior;
      window.__ethBalanceWei -= 30_000_000_000_000n;
      if (tx.data.startsWith("0xd0e30db0")) {
        window.__ethBalanceWei -= BigInt(tx.value);
        window.__wethBalanceWei += BigInt(tx.value);
      } else if (selector === "0x2e1a7d4d" && tx.to.toLowerCase() === wethAddress) {
        const amount = BigInt("0x" + tx.data.slice(10));
        window.__wethBalanceWei -= amount;
        window.__ethBalanceWei += amount;
      } else if (tx.data.startsWith("0xdb73c039")) {
        window.__ethBalanceWei -= BigInt(tx.value);
        window.__tammBalanceWei += 1_234_567n;
      } else if (tx.data.startsWith("0xa277b285")) {
        const amount = BigInt("0x" + tx.data.slice(74,138));
        if (tx.data.slice(34,74).toLowerCase() === wethAddress.slice(2)) {
          window.__wethBalanceWei -= amount;
          window.__tammBalanceWei += 1_234_567n;
        } else {
          window.__tammBalanceWei -= amount;
          window.__wethBalanceWei += BigInt(wethReceived || 500_000_000_000_000);
        }
      }
    }
    if (conversionsOnly && status === "0x1") {
      const delta = tx.data === "0xd0e30db0" ? BigInt(tx.value) : -BigInt("0x" + tx.data.slice(10));
      window.__wethBalanceWei += delta;
      window.__ethBalanceWei -= delta + 30_000_000_000_000n;
    }
    if (status === "0x1" && tx.data.startsWith("0x095ea7b3")) {
      window.__allowances[tx.to.toLowerCase()] = { block: window.__head, amount: "0x" + tx.data.slice(-64) };
    }
    if (status === "0x1" && tx.data.startsWith("0xa277b285")) {
      const token = "0x" + tx.data.slice(34,74).toLowerCase();
      const spent = BigInt("0x" + tx.data.slice(74,138));
      window.__allowances[token] = { block: window.__head, amount: hex(BigInt(window.__allowances[token].amount) - spent) };
    }
    const logs = !wethReceived ? [] : [{
      address: wethAddress, blockNumber, blockHash, data: word(wethReceived), logIndex: "0x0", transactionIndex: "0x0", transactionHash: tx.hash,
      topics: ["0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef", word(poolAddress), word(tx.from)],
    }];
    if (window.__stake && status === "0x1") {
      const stake = window.__stake;
      const value = tx.data.length > 10 ? Number(BigInt("0x" + tx.data.slice(-64))) : 0;
      if (selector === "0x095ea7b3") logs.push({
        address: tammAddress, blockNumber, blockHash, data: word(value), logIndex: "0x0", transactionIndex: "0x0", transactionHash: tx.hash,
        topics: ["0x8c5be1e5ebec7d5bd14f71427d1e84f3dd0314c0f7b2291e5b200ac8c7c3b925", word(tx.from), word(stakingAddress)],
      });
      else if (selector === "0x4e71d92d") {
        stake.balance += window.__claimPayout ?? stake.rewards;
        stake.rewards = 0;
        if (rewardAccrual) window.__rewardBlocks[window.__head] = stake.rewards;
      }
      else if (selector === "0xb6b55f25") {
        stake.balance -= value;
        stake.active += value;
        window.__allowances[tammAddress] = { block: window.__head, amount: "0x0" };
      } else if (selector === "0x9ee679e8") {
        stake.active -= value;
        stake.requests.push({ id: stake.nextId++, amount: value, unlockAt: stake.timestamp+86_400 });
      } else if (selector === "0x2e1a7d4d") {
        const request = stake.requests.find(request => request.id === value);
        if (!request || request.unlockAt > stake.timestamp) throw Error("Invalid mocked withdrawal");
        stake.balance += request.amount;
        stake.requests = stake.requests.filter(item => item.id !== value);
      }
    }
    if (tracked) {
      window.__balanceBlocks[window.__head] = {native:window.__ethBalanceWei, [wethAddress]:window.__wethBalanceWei, [tammAddress]:tammFunds()};
      window.__balanceObservation = { hash:tx.hash, block:window.__head, requests:[], prior };
    }
    tx.receipt = { status, blockNumber, blockHash, logs, transactionHash: tx.hash, transactionIndex: "0x0",
      from: tx.from, to: tx.to, type: "0x2", gasUsed: "0x7530", cumulativeGasUsed: "0x7530",
      effectiveGasPrice: "0x3b9aca00", logsBloom: "0x" + "0".repeat(512), contractAddress: null };
  };
  const timer = window.setTimeout.bind(window);
  window.setTimeout = (fn, delay, ...args) => timer(fn,
    window.__transactionTests && delay === 4_000 ? 75
      : window.__fastReceiptTimeout && [60_000,120_000].includes(delay) ? 700
      : window.__fastWalletTimeout && delay === 12_000 ? 200 : delay, ...args);
  window.__walletMethods = [];
  const walletListeners = new Map();
  window.__changeWalletAccount = account => {
    window.__mockAccount = account;
    for (const listener of walletListeners.get("accountsChanged") ?? []) listener([account]);
  };
  const provider = {isRabby:true, on(event, callback) {
    if (!walletListeners.has(event)) walletListeners.set(event,new Set());
    walletListeners.get(event).add(callback);
  }, removeListener(event, callback) {
    walletListeners.get(event)?.delete(callback);
  }, async request({method, params}) {
    window.__walletMethods.push(method);
    if (method === "eth_chainId") return window.__mockChain;
    if (method === "wallet_requestPermissions" || method === "wallet_getPermissions") return [{parentCapability:"eth_accounts",caveats:[{type:"restrictReturnedAccounts",value:[window.__mockAccount]}]}];
    if (method === "eth_accounts" || method === "eth_requestAccounts") return [window.__mockAccount];
    if (window.__transactionTests && ["eth_sendTransaction", "wallet_sendTransaction"].includes(method)) {
      return new Promise((resolve, reject) => {
        const hash = word(window.__writes.length + 1);
        const tx = { ...params[0], hash, accept: () => { tx.broadcast = true; resolve(hash); },
          reject: () => reject(Object.assign(Error("User rejected the request"), {code:4001})) };
        window.__writes.push(tx);
      });
    }
    throw Error("Unsupported mock wallet request");
  }};
  Object.defineProperty(window, "ethereum", {get:()=>provider, configurable:false});
  window.addEventListener("eip6963:requestProvider", () => window.dispatchEvent(new CustomEvent("eip6963:announceProvider", {detail:{
    info:{uuid:"2ccddad5-18ec-4810-a553-aa8219eb452b",name:"Browser Test Wallet",rdns:"org.example.mock",icon:"data:image/png;base64,iVBORw0KGgo="}, provider
  }})));
  const original = window.fetch.bind(window);
  window.__rpcMethods = [];
  window.__heldEstimates = [];
  window.__heldQuotes = [];
  window.fetch = async (url, options) => {
    const resource = String(url.url ?? url);
    if (conversionsOnly && resource.includes("/api/ammora")) return Response.json({}, {status:503});
    if (!resource.includes("sepolia-rpc.giwa.io")) return original(url, options);
    const body = JSON.parse(options?.body ?? await url.text());
    const response = req => {
      const {method, params} = req;
      const call = params?.[0];
      const record = {method, data: call?.data, value: call?.value, to: call?.to?.toLowerCase(), block: params?.[1],
        amount: document.querySelector('[aria-label="You pay amount"]')?.value};
      window.__rpcMethods.push(record);
      if (record.to === stakingAddress && call?.data?.startsWith("0x402914f5")) {
        window.__rewardReads.push({block:Number(record.block),owner:"0x"+call.data.slice(-40),time:performance.now()});
        if (window.__rewardFailures > 0) {
          window.__rewardFailures--;
          return {jsonrpc:"2.0",id:req.id,error:{code:-32602,message:"Mock claimable unavailable"}};
        }
        if (window.__holdNextReward) {
          window.__holdNextReward = false;
          const saved = reply(req);
          return new Promise((resolve,reject) => {
            const signal = options?.signal ?? url.signal;
            const held = {release:()=>resolve(saved),aborted:false};
            window.__heldReward = held;
            signal?.addEventListener("abort",() => {
              held.aborted = true;
              reject(signal.reason);
            },{once:true});
          });
        }
      }
      const token = method === "eth_getBalance" ? "native" : call?.data?.startsWith("0x70a08231") ? record.to : undefined;
      const run = window.__balanceObservation;
      if (token === tammAddress && window.__holdOldTamm && !window.__releaseOldTamm) {
        const saved = reply(req);
        return new Promise(resolve => { window.__releaseOldTamm = () => resolve(saved); });
      }
      if (balanceSync && token && run?.start !== undefined) {
        run.requests.push({token, block:record.block, time:performance.now()});
        if (record.block !== "latest" && record.block && Number(record.block) >= run.block &&
            (window.__balanceBlockUntil > performance.now() || token === window.__failedBalanceToken)) {
          return {jsonrpc:"2.0", id:req.id, error:{code:-32602,message:"Mock balance block unavailable"}};
        }
        if (window.__holdClaimTamm && token === tammAddress) {
          const saved = reply(req);
          return new Promise(resolve => (run.held ??= []).push(() => resolve(saved)));
        }
        if (window.__balanceHoldToken === token && !window.__releaseBalance) {
          const saved = reply(req);
          return new Promise(resolve => { window.__releaseBalance = () => resolve(saved); });
        }
      }
      if (window.__holdStakingSnapshot && run?.start !== undefined && method === "eth_getBlockByNumber") {
        return new Promise(resolve => {
          const held = (window.__heldStakingSnapshots ??= []);
          held.push(() => resolve(reply(req)));
          window.__releaseStakingSnapshot = () => held.splice(0).forEach(release => release());
        });
      }
      if (conversionsOnly && (call?.to?.toLowerCase() === poolAddress || method === "eth_getLogs")) {
        return {jsonrpc:"2.0", id:req.id, error:{code:-32602, message:"Mock pool RPC unavailable"}};
      }
      if (window.__holdRefresh && (method === "eth_getBalance" || call?.data?.startsWith("0x70a08231"))) {
        return new Promise(resolve => window.__heldRefresh.push(() => resolve(reply(req))));
      }
      if (window.__failOptional && call?.data?.startsWith("0xb3a33288")) {
        return {jsonrpc:"2.0", id:req.id, error:{code:-32602, message:"Optional getter unavailable"}};
      }
      if (window.__delayQuote && call?.data?.startsWith("0xfc521e91")) {
        return new Promise(resolve => setTimeout(() => resolve(reply(req)), 10_000));
      }
      if (window.__holdQuotes && call?.data?.startsWith("0xfc521e91")) {
        return new Promise(resolve => window.__heldQuotes.push(() => resolve(reply(req))));
      }
      if (method === "eth_estimateGas" && window.__holdGas) {
        return new Promise(resolve => window.__heldEstimates.push({ ...record, release: () => resolve(reply(req)) }));
      }
      return reply(req);
    };
    const reply = req => {
      const call = req.params?.[0] ?? {};
      const to = String(req.method === "eth_getCode" ? req.params?.[0] ?? "" : call.to ?? "").toLowerCase();
      const data = (call.data ?? "").toLowerCase();
      const balances = window.__balanceBlocks[Number(req.params?.[1])] ??
        (req.params?.[1] === "latest" && window.__mockLatestStale ? window.__balanceObservation?.prior : undefined);
      let result = "0x1";
      if (req.method === "eth_chainId") result = "0x164ce";
      else if (req.method === "eth_getBalance") result = hex(balances?.native ?? window.__ethBalanceWei);
      else if (req.method === "eth_getBlockNumber" || req.method === "eth_blockNumber") {
        result = hex(window.__balanceBlockUntil > performance.now() ? window.__head - 1 :
          window.__lagReads > 0 ? (--window.__lagReads, window.__head - 1) : window.__head);
      }
      else if (req.method === "eth_getTransactionReceipt") {
        window.__receiptReads.push(call);
        const tx = window.__writes.find(tx => tx.hash === call);
        result = tx?.receipt ?? null;
        if (result && window.__balanceObservation?.hash === call && window.__balanceObservation.start === undefined) {
          window.__balanceObservation.start = performance.now();
          if (window.__simulateBalanceLag) window.__balanceBlockUntil = performance.now() + 320;
        }
        if (result && window.__lagAfterReceipt) {
          window.__lagReads = window.__lagAfterReceipt;
          window.__lagAfterReceipt = 0;
        }
      }
      else if (req.method === "eth_getTransactionByHash") {
        const tx = window.__writes.find(tx => tx.hash === call && tx.broadcast);
        result = !tx ? null : { hash: tx.hash, input: tx.data, from: tx.from, to: tx.to, value: tx.value ?? "0x0",
          blockNumber: tx.receipt?.blockNumber ?? null, blockHash: tx.receipt?.blockHash ?? null, transactionIndex: tx.receipt ? "0x0" : null,
          nonce: hex(window.__writes.indexOf(tx)), type: "0x2", chainId: "0x164ce", gas: "0x7530", gasPrice: "0x3b9aca00",
          maxFeePerGas: "0x3b9aca00", maxPriorityFeePerGas: "0x1", r: word(1), s: word(1), v: "0x0" };
      }
      else if (req.method === "eth_estimateGas") result = window.__highGas && BigInt(call.value ?? 0) > 900000000000000000n ? "0x61a80" : "0x7530";
      else if (req.method === "eth_gasPrice") result = "0x3b9aca00";
      else if (req.method === "eth_feeHistory") result = {
        oldestBlock: "0x64",
        reward: [["0x3b9aca00"]],
        baseFeePerGas: ["0x3b9aca00", "0x3b9aca00"],
        gasUsedRatio: [0.5],
      };
      else if (req.method === "eth_getBlockByNumber") result = {
        number: call === "latest" ? hex(window.__head) : call, hash: "0x" + "1".repeat(64), parentHash: "0x" + "2".repeat(64),
        nonce: "0x0000000000000000", sha3Uncles: "0x" + "3".repeat(64),
        logsBloom: "0x" + "0".repeat(512), transactions: [], stateRoot: "0x" + "4".repeat(64),
        receiptsRoot: "0x" + "5".repeat(64), miner: "0x" + "0".repeat(40),
        difficulty: "0x0", totalDifficulty: "0x0", extraData: "0x", size: "0x1",
        gasLimit: "0x1c9c380", gasUsed: "0x0", timestamp: hex(window.__stake?.timestamp ?? 1_733_296_128),
        transactionsRoot: "0x" + "6".repeat(64), mixHash: "0x" + "7".repeat(64),
        baseFeePerGas: "0x3b9aca00",
      };
      else if (req.method === "eth_getCode") {
        result = to === wethAddress ? wethRuntime : to === stakingAddress && stakingRuntime ? stakingRuntime
          : marketRuntime[to] ?? "0x6000";
      }
      else if (req.method === "eth_getStorageAt") result = "0x" + "0".repeat(64);
      else if (req.method === "eth_call") {
        const tamm = to === "0x10b3cc2fc981277ada576891cf649d0aba768b06";
        const pool = to === "0x1ef92a6a9bb4bbed2b385dd5e688f88e7965bcf8";
        if (data.startsWith("0x313ce567")) result = word(tamm ? 6 : 18);
        else if (data.startsWith("0x70a08231")) result = word(balances?.[to] ??
          (tamm ? window.__stake?.balance ?? (balanceSync ? window.__tammBalanceWei : 1234567n) : window.__wethBalanceWei));
        else if (data.startsWith("0xdd62ed3e")) {
          const allowance = window.__allowances[to];
          result = word(allowance && (req.params[1] === "latest" || BigInt(req.params[1]) >= allowance.block) ? allowance.amount : 0);
        }
        else if (data.startsWith("0x095ea7b3")) result = word(1);
        else if (data.startsWith("0xc55dae63")) result = word("0x10b3cc2fc981277ada576891cf649d0aba768b06");
        else if (data.startsWith("0x217a4b70")) result = word("0x4200000000000000000000000000000000000006");
        else if (data.startsWith("0xc45a0155") || data.startsWith("0x0852f9f3")) {
          result = word("0xc0fc168ded39da53c11d5082d9303216c3c37375");
        } else if (data.startsWith("0x22f3e2d4")) result = word(1);
        else if (data.startsWith("0xfc521e91")) result = word(window.__quoteOut ??
          (window.__transactionTests && data.slice(10,74) === word(tammAddress).slice(2) ? "500000000000000" : 1234567));
        else if (data.startsWith("0xfc0c546a")) result = word("0x10b3cc2fc981277ada576891cf649d0aba768b06");
        else if (data.startsWith("0x5e5c06e2")) {
          result = word(window.__stake?.active ?? 5000000n) + "0".repeat(64 * 5);
        }
        else if (data.startsWith("0xb3a33288")) {
          const ids = window.__stake?.requests.map(request => request.id) ?? [];
          result = word(32) + [ids.length,...ids].map(id => word(id).slice(2)).join("");
        }
        else if (data.startsWith("0x422b1077")) {
          const request = window.__stake?.requests.find(request => request.id === Number(BigInt("0x" + data.slice(-64))));
          result = word(request?.amount ?? 0) + word(request?.unlockAt ?? 0).slice(2);
        }
        else if (data.startsWith("0x402914f5")) {
          result = word(window.__rewardByOwner?.["0x"+data.slice(-40)] ??
            window.__rewardBlocks[Number(req.params?.[1])] ?? window.__stake?.rewards ?? 0);
        }
        else if (data.startsWith("0x9ee679e8")) result = word(window.__stake?.nextId ?? 0);
        else if (data.startsWith("0x60da3e83")) result = word(0);
        else if (data.startsWith("0x13ce19e3")) result = "0x";
        else if (pool || to === "0x4fc91b90087288520a7bb4aa7ab5441bb4e9c496") result = word(1);
        else result = "0x";
      }
      return { jsonrpc: "2.0", id: req.id, result };
    };
    const values = await Promise.all((Array.isArray(body) ? body : [body]).map(response));
    return Response.json(Array.isArray(body) ? values : values[0]);
  };
}

async function testPendingWithdrawalLayout() {
  const banner = "document.querySelector('.pending-withdrawals')";
  const refresh = `document.querySelector('.stake-position button[aria-label="Refresh staking data"]')`;
  await click(`Array.from(document.querySelectorAll('[role="tab"]')).find(el=>el.textContent.trim()==="Stake")`);

  for (const {width,height} of [
    {width:1920,height:1080}, {width:1366,height:768}, {width:1280,height:720},
    {width:390,height:844}, {width:360,height:800},
  ]) {
    const mobile = width < 768;
    await send("Emulation.setDeviceMetricsOverride",{width,height,deviceScaleFactor:1,mobile});
    let cardWidths;
    for (const count of [0,1,3]) {
      await evaluate(`window.__stake.requests = Array.from({length:${count}}, (_,id) => ({id,amount:100000,unlockAt:window.__stake.timestamp+86400})); window.__head++; void 0`);
      await wait(refresh);
      await click(refresh);
      const label = count === 0 ? "No pending withdrawals." : `${count} pending ${count === 1 ? "request" : "requests"}`;
      await wait(`${banner}?.querySelector('p')?.textContent.trim() === ${JSON.stringify(label)}`);
      await wait(refresh);

      const layout = await evaluate(`(() => {
        const banner = ${banner};
        const bounds = el => {
          const {left,right,top,bottom,width,height} = el.getBoundingClientRect();
          return {left,right,top,bottom,width,height};
        };
        const textBounds = el => {
          const range = document.createRange();
          range.selectNodeContents(el);
          return Array.from(range.getClientRects(), ({left,right,top,bottom,width}) => ({left,right,top,bottom,width}));
        };
        const innerWidth = el => parseFloat(getComputedStyle(el).paddingRight) + parseFloat(getComputedStyle(el).borderRightWidth);
        const button = banner.querySelector('button');
        return {
          viewport: [window.innerWidth,window.innerHeight],
          scrollWidth: document.documentElement.scrollWidth,
          scrollHeight: document.documentElement.scrollHeight,
          clientWidth: document.documentElement.clientWidth,
          banner: bounds(banner), bannerScrollWidth: banner.scrollWidth, bannerClientWidth: banner.clientWidth,
          bannerRightInset: innerWidth(banner), heading: bounds(banner.querySelector('h2')),
          count: bounds(banner.querySelector('p')), countLines: textBounds(banner.querySelector('p')),
          button: button && bounds(button), buttonText: button && textBounds(button),
          buttonInsets: button && innerWidth(button)+parseFloat(getComputedStyle(button).paddingLeft)+parseFloat(getComputedStyle(button).borderLeftWidth),
          entry: bounds(document.querySelector('.stake-entry')),
          position: bounds(document.querySelector('.stake-position')),
          rewards: bounds(document.querySelector('.stake-rewards')),
        };
      })()`);

      const scenario = `${width}×${height}, ${count} pending`;
      const near = (actual, expected, description) => assert.ok(Math.abs(actual-expected) <= 1,
        `${scenario} ${description}: ${actual} vs ${expected}`);
      assert.deepEqual(layout.viewport,[width,height],scenario);
      near(layout.banner.left,layout.entry.left,"banner starts at the entry card");
      near(layout.banner.right,layout.position.right,"banner ends at the position card");
      near(layout.banner.right,layout.rewards.right,"banner ends at the rewards card");
      if (count === 0) cardWidths = [layout.entry.width,layout.position.width,layout.rewards.width];
      else [layout.entry.width,layout.position.width,layout.rewards.width].forEach((value,index) =>
        near(value,cardWidths[index],"card width remains stable"));
      assert.ok(layout.scrollWidth <= layout.clientWidth+1,`${scenario} page overflows horizontally`);
      assert.ok(layout.bannerScrollWidth <= layout.bannerClientWidth+1,`${scenario} banner contents overflow`);
      assert.ok(layout.countLines.every(line => line.left >= layout.banner.left && line.right <= layout.banner.right),scenario);
      assert.equal(Boolean(layout.button),count > 0,scenario);
      if (layout.button) {
        assert.equal(layout.buttonText.length,1,`${scenario} button label wraps`);
        near(layout.button.width,layout.buttonText[0].width+layout.buttonInsets,"button fits its label and padding");
        near(layout.button.right,layout.banner.right-layout.bannerRightInset,"button stays right aligned");
      }
      if (!mobile) {
        assert.ok(layout.scrollHeight <= height+1,`${scenario} page scrolls vertically`);
        assert.equal(layout.countLines.length,1,`${scenario} count wraps`);
        assert.ok(layout.count.left >= layout.heading.right,`${scenario} count should sit beside the heading`);
        const center = rect => rect.top+rect.height/2;
        near(center(layout.count),center(layout.heading),"count shares the heading row");
        if (layout.button) near(center(layout.button),center(layout.heading),"button shares the heading row");
      }
    }
    console.log(`Rendered pending withdrawals layout passed at ${width}×${height} with zero, one and three requests`);
  }

  await click(`${banner}.querySelector('button')`);
  await wait(`document.querySelector('dialog[open][aria-labelledby="withdrawals-dialog-title"]')?.innerText.includes('Request #2')`);
  assert.equal(await evaluate("window.__writes.length"),0);
}

async function testStakingTransactions() {
  const dialog = `document.querySelector('dialog[open][aria-labelledby="staking-review-title"]')`;
  const withdrawals = `document.querySelector('dialog[open][aria-labelledby="withdrawals-dialog-title"]')`;
  const exact = (label, scope = "document") => `Array.from(${scope}?.querySelectorAll('button') ?? []).find(b=>b.textContent.trim()===${JSON.stringify(label)})`;
  const confirm = label => exact(label,dialog);
  const enabled = element => `${element} && !${element}.disabled`;
  const writes = () => evaluate("window.__writes.length");
  const accept = i => evaluate(`window.__writes[${i}].accept()`);
  const reject = i => evaluate(`window.__writes[${i}].reject()`);
  const settle = (i, status = "0x1") => evaluate(`window.__settle(${i},"${status}")`);
  const reward = 'document.querySelector(".stake-rewards .module-amount").textContent';
  const balance = 'document.querySelector(".stake-amount-field .numeric").textContent';
  const refresh = `document.querySelector('.stake-position button[aria-label="Refresh staking data"]')`;
  const stakeAmount = `document.querySelector('input[aria-label="tAMM staking amount"]')`;
  const close = async () => {
    await click(confirm("Cancel review"));
    await wait(`!${dialog}`);
  };
  const receiptSuccess = async (text) => {
    await wait(`!${dialog}`);
    await wait(`document.body.innerText.includes(${JSON.stringify(text)})`);
  };
  const waitForSharedRefresh = index => wait(
    `window.__balanceObservation?.hash === window.__writes[${index}].hash &&
      window.__balanceObservation.requests.some(read => read.token === '0x4200000000000000000000000000000000000006' &&
        Number(read.block) === window.__balanceObservation.block)`,
  );
  async function startClaim(rewards = 10_000) {
    await evaluate(`window.__stake.rewards = ${rewards}; window.__head++`);
    await wait(enabled(refresh));
    await click(refresh);
    await wait(enabled(exact("Claim Rewards")));
    await click(exact("Claim Rewards"));
    await wait(dialog);
    assert.equal(await evaluate(`${dialog}.querySelector('h2').textContent`),"Claim Rewards");
    assert.equal(await evaluate(`${dialog}.innerText.includes('Testnet contract · Source unverified')`),true);
    assert.equal(await evaluate("Boolean(document.querySelector('.staking-security-dialog'))"),false);
  }
  async function expectWrite(index, selector) {
    await wait(`window.__writes.length > ${index}`);
    assert.equal(await writes(),index+1);
    assert.equal(await evaluate(`window.__writes[${index}].data.slice(0,10)`),selector);
    assert.equal(await evaluate(`Boolean(${dialog})`),true);
  }
  async function submit(label, selector) {
    const index = await writes();
    await wait(enabled(confirm(label)));
    await click(confirm(label));
    await expectWrite(index,selector);
    return index;
  }

  await evaluate("window.__transactionTests = true");
  await click('Array.from(document.querySelectorAll(\'[role="tab"]\')).find(el=>el.textContent.trim()==="Stake")');
  for (const width of [1280,390]) {
    await send("Emulation.setDeviceMetricsOverride",{width,height:850,deviceScaleFactor:1,mobile:width<500});
    await startClaim();
    const index = await writes();
    await evaluate(`${confirm("Confirm claim")}.click(); ${confirm("Confirm claim")}.click()`);
    await expectWrite(index,"0x4e71d92d");
    await wait(confirm("Confirm in wallet…"));
    await accept(index);
    await wait(confirm("Claiming…"));
    assert.equal(await evaluate(`${dialog}.open`),true);
    await evaluate("window.__holdRefresh = true; window.__lagAfterReceipt = 2; window.__failOptional = true");
    await settle(index);
    await receiptSuccess("Rewards claimed successfully");
    await wait("window.__heldRefresh.length > 0");
    assert.equal(await writes(),index+1);
    await evaluate("window.__holdRefresh = false; window.__heldRefresh.splice(0).forEach(resolve => resolve())");
    await wait(`${reward}.trim() === '0 tAMM'`);
    await wait(`${balance}.includes('${width === 1280 ? "1.244567" : "1.254567"}')`);
    await wait("document.body.innerText.includes('Some staking data is still syncing')");
    await evaluate("window.__failOptional = false");
    await wait("!document.body.innerText.includes('Rewards claimed successfully')");
    console.log(`Rendered claim and independent partial reconciliation at ${width}px`);
  }

  await send("Emulation.setDeviceMetricsOverride",{width:1280,height:850,deviceScaleFactor:1,mobile:false});
  await evaluate("window.__fastWalletTimeout = true");
  await startClaim();
  let index = await submit("Confirm claim","0x4e71d92d");
  await wait(`${dialog}.innerText.includes('Check your wallet for the pending confirmation')`);
  assert.equal(await evaluate(`${confirm("Check wallet")}.disabled`),true);
  await evaluate(`${confirm("Check wallet")}.click()`);
  assert.equal(await writes(),index+1);
  await reject(index);
  await wait(enabled(confirm("Confirm claim")));
  await evaluate("window.__fastWalletTimeout = false");
  index = await submit("Confirm claim","0x4e71d92d");
  await accept(index);
  await settle(index,"0x0");
  await wait(enabled(confirm("Confirm claim")));
  assert.equal(await evaluate("document.body.innerText.includes('Rewards claimed successfully')"),false);
  await evaluate("window.__fastReceiptTimeout = true");
  index = await submit("Confirm claim","0x4e71d92d");
  await accept(index);
  await wait(enabled(confirm("Resume confirmation")));
  const hash = await evaluate(`window.__writes[${index}].hash`);
  await evaluate("window.__fastReceiptTimeout = false; window.__receiptReads = []");
  await click(confirm("Resume confirmation"));
  await wait(`window.__receiptReads.includes(${JSON.stringify(hash)})`);
  await settle(index);
  await receiptSuccess("Rewards claimed successfully");
  assert.equal(await writes(),index+1);

  for (const name of ["__mockAccount","__mockChain"]) {
    await startClaim();
    const previous = await evaluate(`window.${name}`);
    const index = await writes();
    await evaluate(`window.${name} = ${JSON.stringify(name === "__mockChain" ? "0x1" : "0x0000000000000000000000000000000000000001")}`);
    await click(confirm("Confirm claim"));
    await wait(enabled(confirm("Review again")));
    assert.equal(await writes(),index);
    await evaluate(`window.${name} = ${JSON.stringify(previous)}`);
    await close();
  }

  await replaceInput(stakeAmount,"0.5");
  await wait(enabled(exact("Deposit tAMM")));
  await click(exact("Deposit tAMM"));
  index = await submit("Confirm deposit","0x095ea7b3");
  await accept(index);
  await wait(confirm("Waiting for approval…"));
  await evaluate("window.__lagAfterReceipt = 3");
  await settle(index);
  await expectWrite(index+1,"0xb6b55f25");
  await accept(index+1);
  await settle(index+1);
  await receiptSuccess("Deposit successful");
  await waitForSharedRefresh(index+1);
  assert.equal(await writes(),index+2);

  await click(exact("Withdraw"));
  await replaceInput(stakeAmount,"0.1");
  await wait(enabled(exact("Request Withdrawal")));
  await click(exact("Request Withdrawal"));
  index = await submit("Request withdrawal","0x9ee679e8");
  await accept(index);
  await settle(index);
  await receiptSuccess("Withdrawal requested");
  await wait(enabled(exact("View details")));
  await click(exact("View details"));
  await wait(`${withdrawals}?.innerText.includes('Unlocks in')`);
  assert.equal(await evaluate(`Boolean(${exact("Claim Withdrawal",withdrawals)})`),false);
  assert.equal(await writes(),index+1);
  await click(`${withdrawals}.querySelector('[aria-label="Close pending withdrawals"]')`);
  await wait(`!${withdrawals}`);
  await evaluate("window.__stake.timestamp += 86400; window.__head++");
  await wait(enabled(refresh));
  await click(refresh);
  await wait(enabled(refresh));
  await click(exact("View details"));
  await wait(enabled(exact("Claim Withdrawal",withdrawals)));
  await evaluate(`${exact("Claim Withdrawal",withdrawals)}.click()`);
  index = await submit("Confirm withdrawal","0x2e1a7d4d");
  await accept(index);
  await settle(index);
  await receiptSuccess("Withdrawal claimed successfully");
  await waitForSharedRefresh(index);
  console.log("Rendered staking rejection, receipt retry, wallet invalidation, automatic deposit and cooldown passed");
}

async function testWithdrawalClaim() {
  const tab = label => `Array.from(document.querySelectorAll('[role="tab"]')).find(el=>el.textContent.trim()===${JSON.stringify(label)})`;
  const details = `document.querySelector('dialog[open][aria-labelledby="withdrawals-dialog-title"]')`;
  const review = `document.querySelector('dialog[open][aria-labelledby="staking-review-title"]')`;
  const button = (label,scope = "document") => `Array.from(${scope}?.querySelectorAll('button') ?? []).find(el=>el.textContent.trim()===${JSON.stringify(label)})`;
  const row = id => `Array.from(${details}?.querySelectorAll('.withdrawal-request') ?? []).find(el=>el.querySelector('.module-label')?.textContent.trim()==='Request #${id}')`;
  const ready = element => `(${element} && !${element}.disabled)`;
  const claim = id => button("Claim Withdrawal",row(id));
  const confirm = button("Confirm withdrawal",review);
  const count = () => evaluate("window.__writes.length");
  const toast = message => wait(`document.body.innerText.includes(${JSON.stringify(message)})`);
  const swapTamm = String.raw`document.querySelectorAll('[aria-label="Swap"] .token-field .mono')[1]?.textContent.match(/^Bal\. [\d.]+/)?.[0]`;
  async function openDetails() {
    await wait(ready(button("View details")));
    await evaluate(`${button("View details")}.click()`);
    await wait(details);
  }
  async function reviewClaim() {
    await wait(ready(claim(7)));
    await evaluate(`${claim(7)}.click(); ${claim(7)}?.click()`);
    await wait(review);
    assert.equal(await evaluate(`${review}.querySelector('h2').textContent`),"Claim withdrawal #7");
    assert.equal(await evaluate(`${review}.querySelector('dd').textContent.trim()`),"1.000007 tAMM");
    assert.ok(await evaluate(`${review}.textContent.includes('Source unverified')`));
  }
  async function submit() {
    const index = await count();
    await wait(ready(confirm));
    await evaluate(`${confirm}.click(); ${confirm}?.click()`);
    await wait(`window.__writes.length === ${index+1}`);
    const write = await evaluate(`(({data,to})=>({data,to}))(window.__writes[${index}])`);
    assert.equal(write.data,"0x2e1a7d4d"+"7".padStart(64,"0"));
    assert.equal(write.to.toLowerCase(),"0x091d0b15121dd466e67dbe080e62c30d05b93c27");
    return index;
  }

  for (const width of [1280,390]) {
    await send("Emulation.setDeviceMetricsOverride",{width,height:850,deviceScaleFactor:1,mobile:width<500});
    const before = await evaluate(`window.__transactionTests = true; window.__failOptional = false; window.__head++;
      window.__stake.requests = [{id:7,amount:1000007,unlockAt:window.__stake.timestamp+3},
        {id:11,amount:2000000,unlockAt:window.__stake.timestamp+60}];
      ${tab("Stake")}.click(); window.__stake.balance`);
    await openDetails();
    await wait(`${row(7)}?.textContent.includes('Unlocks in') && ${row(11)}?.textContent.includes('Unlocks in')`);
    assert.equal(await evaluate(`Boolean(${claim(7)}) || Boolean(${claim(11)})`),false);
    await wait(`${row(7)}?.textContent.includes('Unlocks in 0s')`);
    assert.equal(await evaluate(`Boolean(${claim(7)})`),false,"A local countdown reaching zero must not enable claiming");
    await evaluate("window.__failOptional = true; window.__stake.timestamp += 3; window.__head++");
    await wait("window.__rpcMethods.some(call=>call.data?.startsWith('0xb3a33288') && Number(call.block)===window.__head)");
    assert.equal(await evaluate(`Boolean(${claim(7)})`),false);
    await evaluate("window.__failOptional = false");
    await wait(ready(claim(7)));
    assert.ok(await evaluate(`${row(7)}.textContent.includes('Ready to claim') && ${row(11)}.textContent.includes('Unlocks in')`));
    assert.ok(await evaluate(`(() => {const rect=${details}.getBoundingClientRect(); return rect.left >= 0 && rect.right <= innerWidth;})()`));
    await reviewClaim();

    if (width === 1280) {
      for (const [field, next] of [["__mockAccount","0x0000000000000000000000000000000000000011"],["__mockChain","0x1"]]) {
        const original = await evaluate(`window.${field}`);
        const writes = await count();
        await evaluate(`window.${field}=${JSON.stringify(next)}; ${confirm}.click()`);
        await wait(ready(button("Review again",review)));
        assert.equal(await count(),writes);
        await evaluate(`window.${field}=${JSON.stringify(original)}; ${button("Cancel review",review)}.click()`);
        await wait(`!${review}`);
        await openDetails();
        await reviewClaim();
      }
      const rejected = await submit();
      await evaluate(`window.__writes[${rejected}].reject()`);
      await toast("Wallet request rejected");
      assert.equal(await evaluate("window.__stake.balance"),before);
      const reverted = await submit();
      await evaluate(`window.__writes[${reverted}].accept(); window.__settle(${reverted},'0x0')`);
      await toast("Transaction failed.");
      assert.equal(await evaluate("window.__stake.balance"),before);
    }

    const index = await submit();
    if (width === 1280) {
      await evaluate(`window.__fastReceiptTimeout = true; window.__writes[${index}].accept()`);
      await wait(ready(button("Resume confirmation",review)));
      assert.equal(await count(),index+1);
      await evaluate(`window.__fastReceiptTimeout = false; ${button("Resume confirmation",review)}.click()`);
      assert.equal(await count(),index+1);
    } else await evaluate(`window.__writes[${index}].accept()`);
    await evaluate(`window.__failOptional = true; window.__settle(${index})`);
    await wait(`!${review}`);
    await toast("Withdrawal claimed successfully");
    await openDetails();
    assert.equal(await evaluate(`Boolean(${row(7)}) && Boolean(${row(11)})`),true);
    assert.equal(await evaluate(`Boolean(${claim(7)}) && ${claim(7)}.disabled`),true);
    await evaluate("window.__failOptional = false");
    await wait(`!${row(7)} && Boolean(${row(11)})`);
    const requests = await evaluate("window.__balanceObservation.requests.slice(0,3)");
    const receiptBlock = await evaluate(`Number(window.__writes[${index}].receipt.blockNumber)`);
    assert.equal(new Set(requests.map(req=>req.token)).size,3);
    assert.ok(requests.every(req=>Number(req.block) === receiptBlock));
    await evaluate(`document.querySelector('[aria-label="Close pending withdrawals"]').click()`);
    await wait(`!${details}`);
    await evaluate(`${tab("Swap")}.click()`);
    const expected = "Bal. "+((before+1000007)/1e6).toFixed(6).replace(/0+$/,"").replace(/\.$/,"");
    await wait(`${swapTamm} === ${JSON.stringify(expected)}`);
    assert.equal(await count(),index+1);
    console.log(`Withdrawal #7 claimed at ${width}px, request #11 retained, and Swap tAMM updated`);
  }
}

async function testClaimBalanceSync({ button, input, select, shortcut }) {
  const tamm = "0x10B3Cc2fc981277Ada576891CF649D0ABA768B06";
  const weth = "0x4200000000000000000000000000000000000006";
  const dialog = `document.querySelector('dialog[open][aria-labelledby="staking-review-title"]')`;
  const tab = label => `Array.from(document.querySelectorAll('[role="tab"]')).find(el=>el.textContent.trim()===${JSON.stringify(label)})`;
  const reward = `document.querySelector('.stake-rewards .module-amount')?.textContent.trim()`;
  const stakeBalance = `document.querySelector('.stake-amount-field .numeric')?.textContent.trim()`;
  const balance = side => String.raw`document.querySelectorAll('[aria-label="Swap"] .token-field .mono')[${side}]?.textContent.match(/^Bal\. [\d.]+/)?.[0]`;
  const ready = element => `(${element} && !${element}.disabled)`;
  const stats = [];

  async function startClaim() {
    await evaluate(`window.__stake.rewards = 10000; window.__claimPayout = 12345;
      window.__transactionTests = true; ${tab("Stake")}.click()`);
    await wait(ready(button("Claim Rewards")));
    await click(button("Claim Rewards"));
    await wait(dialog);
    const index = await evaluate("window.__writes.length");
    await click(button("Confirm claim"));
    await wait(`window.__writes.length === ${index+1}`);
    assert.equal(await evaluate(`window.__writes[${index}].data`),"0x4e71d92d");
    return index;
  }

  async function showClaimInSwap({ width, lag = false, holdPosition = false }) {
    await send("Emulation.setDeviceMetricsOverride",{width,height:850,deviceScaleFactor:1,mobile:width<500});
    const prior = await evaluate("window.__stake.balance");
    const expected = ((prior+12345)/1e6).toFixed(6).replace(/0+$/,"").replace(/\.$/,"");
    const index = await startClaim();
    assert.equal(await evaluate(`Boolean(${input})`),false);
    await evaluate(`window.__writes[${index}].accept()`);
    await wait(`window.__receiptReads.includes(window.__writes[${index}].hash)`);
    await evaluate(`(() => {
      window.__simulateBalanceLag = ${lag};
      window.__mockLatestStale = true;
      window.__holdStakingSnapshot = ${holdPosition};
      window.__settle(${index});
      const run = window.__balanceObservation;
      const expectedEth = 'Bal. '+(Number(window.__ethBalanceWei)/1e18).toFixed(6).replace(/0+$/,'').replace(/\\.$/,'');
      const observer = new MutationObserver(() => {
        if (run.start === undefined) return;
        if (!${dialog} && run.navigated === undefined) {
          run.navigated = performance.now();
          run.toastShown = document.body.innerText.includes('Rewards claimed successfully');
          ${tab("Swap")}.click();
        }
        if (${balance(1)} === ${JSON.stringify("Bal. "+expected)} && ${balance(0)} === expectedEth) {
          run.updated = performance.now();
          observer.disconnect();
        }
      });
      observer.observe(document.body,{subtree:true,childList:true,characterData:true,attributes:true});
    })()`);
    await wait("window.__balanceObservation.updated !== undefined");
    const observed = await evaluate(`(() => {
      const run = window.__balanceObservation;
      return { start:run.start, first:run.requests[0].time, navigated:run.navigated, updated:run.updated,
        block:run.block, requests:run.requests, toastShown:run.toastShown };
    })()`);
    assert.ok(observed.toastShown);
    assert.ok(observed.first-observed.start < 1000);
    assert.ok(observed.navigated-observed.start < 1000);
    assert.ok(observed.first <= observed.navigated,"Expected shared refresh to start in Stake");
    assert.deepEqual(new Set(observed.requests.slice(0,3).map(read=>read.token)),new Set(["native",weth,tamm.toLowerCase()]));
    assert.ok(observed.requests.slice(0,3).every(read=>Number(read.block)===observed.block));
    assert.ok(observed.requests.every(read=>Number(read.block)>=observed.block));
    assert.ok(observed.updated-observed.start < (lag ? 2000 : 1000));
    stats.push({width, lag, firstMs:Math.round(observed.first-observed.start),
      navigationMs:Math.round(observed.navigated-observed.start), displayMs:Math.round(observed.updated-observed.start)});

    await evaluate(`window.__holdStakingSnapshot = false; window.__releaseStakingSnapshot?.();
      window.__holdOldTamm = false; window.__releaseOldTamm?.()`);
    await select("You pay",tamm);
    await select("You receive",weth);
    await wait(`${balance(0)} === ${JSON.stringify("Bal. "+expected)}`);
    for (const [label,value] of [["HALF",Math.floor((prior+12345)/2)],["MAX",prior+12345]]) {
      await wait(ready(shortcut(label)));
      await click(shortcut(label));
      assert.equal(units(await evaluate(`${input}.value`),6),BigInt(value));
    }
    await wait(ready(button("Review swap")));
    await replaceInput(input,((prior+12346)/1e6).toFixed(6));
    await wait(button("Insufficient balance"));
    assert.equal(await evaluate(`window.__ethBalanceWei === window.__balanceObservation.prior.native -
      BigInt(window.__writes[${index}].receipt.gasUsed) * BigInt(window.__writes[${index}].receipt.effectiveGasPrice)`),true);
  }

  await wait(`${balance(1)} === 'Bal. 1.234567'`);
  await evaluate("window.__holdOldTamm = true; window.dispatchEvent(new Event('visibilitychange'))");
  await wait("window.__releaseOldTamm");
  await showClaimInSwap({width:1280,holdPosition:true});
  await showClaimInSwap({width:390});
  await showClaimInSwap({width:390,lag:true});

  const prior = await evaluate("window.__stake.balance");
  const index = await startClaim();
  await evaluate(`window.__holdClaimTamm = true; window.__simulateBalanceLag = false;
    window.__writes[${index}].accept(); window.__settle(${index})`);
  await wait(`!${dialog} && window.__balanceObservation.held?.length > 1`);
  await wait(`${reward} === '0 tAMM'`);
  assert.equal(units((await evaluate(stakeBalance)).split(" ")[0],6),BigInt(prior));
  await evaluate("window.__holdClaimTamm = false; window.__balanceObservation.held.forEach(resolve=>resolve())");
  await wait(`${stakeBalance} === ${JSON.stringify(((prior+12345)/1e6).toFixed(6)+" tAMM")}`);

  for (const [status, message] of [["rejected","Wallet request rejected"],["0x0","Transaction failed"]]) {
    await evaluate(`${tab("Swap")}.click()`);
    const index = await startClaim();
    const before = await evaluate("window.__stake.balance");
    await evaluate(status === "rejected" ? `window.__writes[${index}].reject()` :
      `window.__writes[${index}].accept(); window.__settle(${index},'0x0')`);
    await wait(`document.body.innerText.includes(${JSON.stringify(message)})`);
    assert.equal(await evaluate("window.__stake.balance"),before);
    assert.equal(await evaluate(`window.__balanceObservation.hash === window.__writes[${index}].hash`),false);
    await click(button("Cancel review"));
    await evaluate(`${tab("Swap")}.click()`);
    await wait(`${balance(1)} === ${JSON.stringify("Bal. "+(before/1e6).toFixed(6))}`);
  }
  console.table(stats);
  console.log("Claim refresh, fee balance, shortcuts, stale response, staking independence, rejection, and revert passed");
}

async function testStakingRewardsAccrual() {
  const tab = label => `Array.from(document.querySelectorAll('[role="tab"]')).find(el=>el.textContent.trim()===${JSON.stringify(label)})`;
  const button = label => `Array.from(document.querySelectorAll('button')).find(el=>el.textContent.trim()===${JSON.stringify(label)})`;
  const reward = `document.querySelector('.stake-rewards .module-amount')?.textContent.trim()`;
  const review = `document.querySelector('dialog[open][aria-labelledby="staking-review-title"]')`;
  const claim = button("Claim Rewards");
  const notifyVisibility = "document.dispatchEvent(new Event('visibilitychange',{bubbles:true}))";
  const hide = `Object.defineProperty(document,'visibilityState',{configurable:true,value:'hidden'}); ${notifyVisibility}`;
  const focus = `delete document.visibilityState; ${notifyVisibility}`;
  const refocus = `${hide}; ${focus}`;
  const manualRefresh = "document.querySelector('button[aria-label=\"Refresh staking data\"]')";
  const waitReward = value => wait(`${reward} === ${JSON.stringify(value+" tAMM")}`);
  const count = () => evaluate("window.__rewardReads.length");
  const accrue = amount => evaluate(`window.__stake.rewards = ${amount}; ++window.__head;`);

  await waitReward("0.01");
  await accrue(10001);
  await waitReward("0.010001");
  await evaluate(`window.__transactionTests = true; ${tab("Stake")}.click()`);
  await wait("document.querySelector('[aria-label=\"tAMM staking amount\"]')");
  const results = [];
  for (const [width,amount] of [[1280,54321],[390,65432]]) {
    await send("Emulation.setDeviceMetricsOverride",{width,height:850,deviceScaleFactor:1,mobile:width<500});
    await wait(`${claim} && !${claim}.disabled`);
    if (width === 1280) {
      const before = await count();
      await evaluate(`window.__holdNextReward = true; ${refocus}`);
      await wait("window.__heldReward");
      await evaluate(`${focus}; ${focus}`);
      await wait(manualRefresh);
      await click(manualRefresh);
      await new Promise(resolve=>setTimeout(resolve,5200));
      assert.equal(await count(),before+1,"Manual refresh, focus, and polling must share an in-flight read");
    }
    await click(claim);
    await wait(review);
    const index = await evaluate("window.__writes.length");
    await wait(button("Confirm claim"));
    await click(button("Confirm claim"));
    await wait(`window.__writes.length === ${index+1}`);
    await evaluate(`window.__writes[${index}].accept(); window.__settle(${index})`);
    await wait(`!${review} && document.body.innerText.includes('Rewards claimed successfully')`);
    await waitReward("0");
    assert.ok(await evaluate(`${claim}.disabled`));
    assert.ok(await evaluate(`window.__rewardReads.some(read=>read.block === Number(window.__writes[${index}].receipt.blockNumber))`));
    if (width === 1280) {
      await wait("window.__heldReward.aborted");
      await evaluate("window.__heldReward.release()");
      assert.equal(await evaluate(reward),"0 tAMM");
    }
    const beforeZeroPoll = await count();
    await wait(`window.__rewardReads.length > ${beforeZeroPoll}`);
    await waitReward("0");
    assert.ok(await evaluate(`${claim}.disabled`));
    const fromRpc = await evaluate("window.__rpcMethods.length");
    const head = await accrue(amount);
    const started = performance.now();
    await waitReward("0."+amount.toString().padStart(6,"0"));
    await wait(`!${claim}.disabled`);
    assert.ok(await evaluate(`window.__rewardReads.at(-1).block === ${head}`));
    assert.equal(await evaluate(`window.__rpcMethods.slice(${fromRpc}).some(call=>
      call.method==='eth_getBalance' || /^0x(5e5c06e2|b3a33288|70a08231)/.test(call.data ?? ''))`),false);
    results.push({ width, automaticUpdateMs:Math.round(performance.now()-started) });
  }

  await evaluate(`window.__rewardFailures = 3; ${refocus}`);
  await wait("window.__rewardFailures === 0");
  await wait(`${claim}.disabled`);
  assert.equal(await evaluate(reward),"0.065432 tAMM");
  await accrue(76543);
  await waitReward("0.076543");
  await wait(`!${claim}.disabled`);

  await evaluate(hide);
  const hidden = await count();
  await accrue(87654);
  await new Promise(resolve=>setTimeout(resolve,5250));
  assert.equal(await count(),hidden);
  const focused = performance.now();
  await evaluate(focus);
  await waitReward("0.087654");
  assert.ok(performance.now()-focused < 1500,"Focus should refresh before the next interval");

  const nextAccount = "0x00000000000000000000000000000000000000ab";
  await evaluate(`window.__heldReward = undefined; window.__holdNextReward = true; ${refocus}`);
  await wait("window.__heldReward");
  await evaluate(`window.__rewardByOwner = { ${JSON.stringify(nextAccount)}: 98876 };
    window.__changeWalletAccount(${JSON.stringify(nextAccount)});`);
  await waitReward("0.098876");
  await wait("window.__heldReward.aborted");
  await evaluate("window.__heldReward.release()");
  assert.equal(await evaluate(reward),"0.098876 tAMM");

  await evaluate(`${tab("Faucet")}.click()`);
  await wait(`!${claim}`);
  const left = await count();
  await new Promise(resolve=>setTimeout(resolve,5250));
  assert.equal(await count(),left);
  await evaluate(`${tab("Stake")}.click()`);
  await waitReward("0.098876");
  await wait(`window.__rewardReads.length > ${left}`);
  console.table(results);
  console.log("Automatic rewards, receipt reconciliation, recovery, focus, account changes, and polling cleanup passed");
}

async function testLiveRewards(baseline) {
  const tab = label => `Array.from(document.querySelectorAll('[role="tab"]')).find(tab=>tab.textContent.trim()===${JSON.stringify(label)})`;
  const card = "document.querySelector('.stake-rewards .module-amount')";
  const refresh = "document.querySelector('button[aria-label=\"Refresh staking data\"]')";
  const record = label => evaluate(`window.__livePhase=${JSON.stringify(label)}; void 0`);
  const readTrace = () => evaluate(`({requests:window.__liveRequests,rendered:window.__liveRendered})`);
  const rewardCalls = trace => trace.requests.filter(({request}) =>
    request.method === "eth_call" && request.params[0]?.data?.startsWith("0x402914f5"));
  await evaluate(`(() => {
    let previous;
    new MutationObserver(() => {
      const rendered = ${card}?.textContent.trim();
      if (rendered && rendered !== previous) {
        previous = rendered;
        window.__liveRendered.push({time:new Date().toISOString(),phase:window.__livePhase,rendered});
      }
    }).observe(document.body,{childList:true,subtree:true,characterData:true});
  })()`);
  try {
    await record("overview-entry");
    await wait(`${card}?.textContent.match(/\\d/)`);
    await record("overview-automatic");
    await new Promise(resolve=>setTimeout(resolve,baseline ? 11_000 : 5500));
    const overviewReads = rewardCalls(await readTrace()).filter(entry=>entry.phase === "overview-automatic" && entry.result);
    if (!baseline) assert.ok(overviewReads.length > 0,"Expected automatic live reads on the Swap staking overview");
    await record("stake-entry");
    await click(tab("Stake"));
    await wait(`document.querySelector('[aria-label="tAMM staking amount"]') && ${card}?.textContent.match(/\\d/)`);
    await record("automatic");
    const started = new Date().toISOString();
    await new Promise(resolve=>setTimeout(resolve,baseline ? 11_000 : 62_000));
    const ended = new Date().toISOString();
    const displayed = await evaluate(`${card}.textContent.trim()`);
    await record("manual");
    await wait(refresh);
    await click(refresh);
    await wait("window.__liveRequests.some(entry=>entry.phase==='manual' && entry.claimableRaw && entry.rendered)");
    const manualDisplayed = await evaluate(`${card}.textContent.trim()`);
    const trace = await readTrace();
    console.log(JSON.stringify({started,ended,displayed,manualDisplayed,overviewReads:overviewReads.length,...trace},null,2));
    const reads = rewardCalls(trace).filter(entry=>entry.phase === "automatic" && entry.result);
    if (!baseline) {
      assert.ok(reads.length >= 10,"Expected at least ten successful automatic live reads in 62 seconds");
      const published = reads.filter(read=>read.rendered);
      assert.ok(published.length >= 10);
      for (const read of published) assert.equal(units(read.rendered.split(" ")[0],6),BigInt(read.claimableRaw));
      const manual = rewardCalls(trace).find(entry=>entry.phase === "manual" && entry.rendered);
      assert.equal(units(manualDisplayed.split(" ")[0],6),BigInt(manual.claimableRaw));
    }
  } catch (error) {
    console.log(JSON.stringify(await readTrace(),null,2));
    throw error;
  }
}

async function testProductionSecurity({ button }) {
  const headers = await evaluate(`window.__headerProbe || null`);
  assert.equal(headers,null);
  await send("Runtime.evaluate",{awaitPromise:true,expression:`(async()=>{
    const a=await fetch(location.pathname,{cache:"no-store"});
    const b=await fetch(location.pathname,{cache:"no-store"});
    window.__headerProbe={ a:a.headers.get("content-security-policy"),b:b.headers.get("content-security-policy"),
      content:a.headers.get("x-content-type-options"),frame:a.headers.get("x-frame-options"),
      referrer:a.headers.get("referrer-policy"),permissions:a.headers.get("permissions-policy"),
      hsts:a.headers.get("strict-transport-security") };
  })()`});
  const policy = await evaluate("window.__headerProbe");
  assert.match(policy.a,/frame-ancestors 'none'/);
  assert.match(policy.a,/script-src 'self' 'nonce-[^']+'/);
  assert.ok(!policy.a.split(";").find(part=>part.trim().startsWith("script-src ")).includes("unsafe-inline"));
  assert.notEqual(policy.a,policy.b,"Each production document requires a new nonce");
  assert.equal(policy.content,"nosniff");
  assert.equal(policy.frame,"DENY");
  assert.equal(policy.referrer,"strict-origin-when-cross-origin");
  assert.match(policy.permissions,/camera=\(\)/);
  assert.match(policy.hsts,/max-age=/);
  for (const [query,method,status] of [["?url=http://127.0.0.1","GET",400],["?scope=all&scope=positions","GET",400],
    ["?scope=activity&pool=private","GET",400],["","POST",405]]) {
    const result = await send("Runtime.evaluate",{awaitPromise:true,returnByValue:true,expression:`fetch("/api/ammora"+${JSON.stringify(query)},
      {method:${JSON.stringify(method)}}).then(r=>r.status)`});
    assert.equal(result.result.value,status);
  }
  const tab = label => `Array.from(document.querySelectorAll('[role="tab"]')).find(x=>x.textContent.trim()===${JSON.stringify(label)})`;
  for (const width of [1280,390]) {
    await send("Emulation.setDeviceMetricsOverride",{width,height:850,deviceScaleFactor:1,mobile:width<500});
    await evaluate(`${tab("Faucet")}.click()`);
    await wait(`document.querySelector('[aria-label="Faucet"]')`);
    const links = await evaluate(`Array.from(document.querySelectorAll('[aria-label="Faucet"] a')).map(a=>[a.href,a.target,a.rel])`);
    assert.deepEqual(links,[
      ["https://faucet.giwa.io/","_blank","noopener noreferrer"],
      ["https://faucet.lambda256.io/giwa-sepolia","_blank","noopener noreferrer"],
      ["https://ammora.org/waitlist","_blank","noopener noreferrer"],
    ]);
    await evaluate(`${tab("Swap")}.click()`);
    await wait(`document.querySelector('[aria-label="Swap"]')`);
    await click(button("Disconnect"));
    await wait(button("Connect Wallet"));
    await click(button("Connect Wallet"));
    await wait(button("Browser Test Wallet"));
    await evaluate(`(() => {
      const announce = (info,provider) => window.dispatchEvent(new CustomEvent("eip6963:announceProvider",{detail:{info,provider}}));
      const good = {uuid:"2aa780bc-ee5a-45bf-a5f1-1359ae969700",name:"<strong>Literal wallet</strong>",icon:"https://example.invalid/wallet.png"};
      const provider = {request:()=>Promise.resolve([]),on(){},removeListener(){}};
      announce(good,provider);
      announce({...good,name:"Duplicate wallet uuid"}, { ...provider });
      announce({...good,uuid:"3aa780bc-ee5a-45bf-a5f1-1359ae969700",name:"Invalid injected wallet"},{request(){}});
    })()`);
    await wait(button("<strong>Literal wallet</strong>"));
    assert.equal(await evaluate(`${button("<strong>Literal wallet</strong>")}.querySelector('strong, img') === null`),true);
    assert.equal(await evaluate(`Boolean(${button("Duplicate wallet uuid")}) || Boolean(${button("Invalid injected wallet")})`),false);
    await click(button("Browser Test Wallet"));
    await wait(button("Disconnect"));
  }
  const unexpected = await evaluate(`window.__securityViolations.filter(violation=>violation.directive.startsWith("script") ||
    violation.directive === "connect-src" || violation.directive === "style-src-elem")`);
  assert.deepEqual(unexpected,[]);
  assert.ok(await evaluate(`document.querySelector('script[nonce]')?.nonce.length > 0`));
  assert.equal(await evaluate("window.__writes.length"),0);
  console.log("Production headers, nonce, API validation, wallet metadata, connection, and Faucet passed at 1280px and 390px");
}

async function testSwapBalanceSync({ button, input, select, shortcut, baseline }) {
  const weth = "0x4200000000000000000000000000000000000006";
  const tamm = "0x10B3Cc2fc981277Ada576891CF649D0ABA768B06";
  const dialog = `document.querySelector('dialog[open][aria-labelledby="swap-review-title"]')`;
  const confirm = `${dialog}?.querySelector('.primary-button')`;
  const ready = (element) => `(${element} && !${element}.disabled)`;
  const stats = [];
  const balance = side => String.raw`document.querySelectorAll('[aria-label="Swap"] .token-field .mono')[${side}]?.textContent.match(/^Bal\. [\d.]+/)?.[0]`;
  await evaluate(`window.__transactionTests = true;
    window.__allowances[${JSON.stringify(weth)}] = { block:100, amount:'0xffffffffffffffffff' };
    window.__allowances[${JSON.stringify(tamm.toLowerCase())}] = { block:100, amount:'0xffffffffffffffffff' }; void 0`);

  async function open(from,to,amount,action) {
    await select("You pay",from);
    await select("You receive",to);
    await replaceInput(input,amount);
    await wait(ready(button(action)));
    await click(button(action));
    await wait(ready(confirm));
  }
  async function submit(selector) {
    const index = await evaluate("window.__writes.length");
    await click(confirm);
    await wait(`window.__writes.length === ${index+1}`);
    assert.equal(await evaluate(`window.__writes[${index}].data.slice(0,10)`),selector);
    await evaluate(`window.__writes[${index}].accept()`);
    await wait(`${confirm}.textContent.trim() === 'Swapping...'`);
    return index;
  }
  async function settle(index, from, to, { intermediate = false, lag = false, staleLatest = false, partial = false, route = "" } = {}) {
    await evaluate(`window.__mockLatestStale = ${staleLatest}; window.__simulateBalanceLag = ${lag};
      window.__failedBalanceToken = ${partial ? JSON.stringify(from.toLowerCase()) : "undefined"};
      window.__balanceBlockUntil = 0; window.__settle(${index},'0x1',${intermediate ? 500_000_000_000_000 : 0});
      (() => {
        const run = window.__balanceObservation;
        const format = (amount, token) => {
          const scale = token === ${JSON.stringify(tamm)} ? 1000000n : 1000000000000000000n;
          const fraction = (amount % scale).toString().padStart(scale.toString().length-1,'0').slice(0,6).replace(/0+$/,'');
          return 'Bal. '+amount / scale+(fraction ? '.'+fraction : '');
        };
        const snapshot = window.__balanceBlocks[run.block];
        const from = ${JSON.stringify(from)}, to = ${JSON.stringify(to)};
        const label = token => format(snapshot[token.toLowerCase()], token);
        run.expected = [label(from),label(to)];
        function observe() {
          if (window.__balanceObservation !== run) return;
          if (run.start !== undefined &&
              document.querySelector('[aria-label="You pay token"]')?.value.toLowerCase() === from.toLowerCase() &&
              document.querySelector('[aria-label="You receive token"]')?.value.toLowerCase() === to.toLowerCase()) {
            const labels = [${balance(0)}, ${balance(1)}];
            if (run.payUpdated === undefined && labels[0] === run.expected[0]) run.payUpdated = performance.now();
            if (run.receiveUpdated === undefined && labels[1] === run.expected[1]) run.receiveUpdated = performance.now();
            if (run.payUpdated !== undefined && run.receiveUpdated !== undefined) {
              run.updated = Math.max(run.payUpdated,run.receiveUpdated);
              return;
            }
          }
          setTimeout(observe, 8);
        }
        observe();
      })()`);
    const successLink = "Array.from(document.querySelectorAll('a')).some(link=>link.href.endsWith('/tx/'+window.__balanceObservation.hash) && link.textContent.trim()==='View transaction')";
    if (intermediate) {
      await wait(`${dialog}?.innerText.includes('Pool swap confirmed')`);
      assert.equal(await evaluate(`Boolean(${dialog})`),true);
      assert.equal(await evaluate(successLink), false);
    } else {
      await wait(`!${dialog}`);
      assert.equal(await evaluate(`${input}.value`), "");
      await wait(`document.body.innerText.includes('Swap successful') && ${successLink}`);
    }
    await wait("window.__balanceObservation.requests.length > 0");
    if (baseline && staleLatest) {
      await new Promise(resolve => setTimeout(resolve,2100));
      const observation = await evaluate(`({first:window.__balanceObservation.requests[0].time-window.__balanceObservation.start,
        elapsed:performance.now()-window.__balanceObservation.start, updated:window.__balanceObservation.updated})`);
      assert.equal(observation.updated,undefined);
      console.log("Baseline with stale latest reads",observation);
      return;
    }
    if (partial) {
      await wait("window.__balanceObservation.receiveUpdated !== undefined");
      assert.equal(await evaluate("window.__balanceObservation.payUpdated"),undefined);
      assert.equal(await evaluate(`${shortcut("MAX")}.disabled`),true);
      await evaluate("window.__failedBalanceToken = undefined");
    }
    try {
      await wait("window.__balanceObservation.updated !== undefined");
    } catch (error) {
      console.log(await evaluate(`({elapsed:performance.now()-window.__balanceObservation.start,
        expected:window.__balanceObservation.expected, displayed:[${balance(0)},${balance(1)}],
        reads:window.__balanceObservation.requests.map(read=>[read.token,read.block])})`));
      throw error;
    }
    const result = await evaluate(`(() => {
      const run=window.__balanceObservation;
      return {first:Math.round(run.requests[0].time-run.start), displayed:Math.round(run.updated-run.start),
        requests:run.requests, receipt:run.block};
    })()`);
    stats.push({width:await evaluate("innerWidth"), route, lag, partial, firstMs:result.first, displayedMs:result.displayed});
    if (baseline) return;
    assert.ok(result.first < 1000,"Balance refresh did not start promptly");
    if (!lag && !partial) assert.ok(result.displayed < 1000,"Healthy RPC display sync exceeded one second");
    assert.equal(new Set(result.requests.slice(0,3).map(read=>read.token)).size,3);
    assert.ok(result.requests[2].time - result.requests[0].time < 100, "Expected the three receipt reads to start together");
    assert.ok(result.requests.slice(0,3).every(read=>Number(read.block) === result.receipt));
    assert.ok(result.requests.every(read=>Number(read.block) >= result.receipt));
  }

  if (baseline) {
    await open("native",weth,"0.045","Review wrap");
    await settle(await submit("0xd0e30db0"),"native",weth,{ route:"ETH to WETH" });
    await open(weth,"native","0.035","Review unwrap");
    await settle(await submit("0x2e1a7d4d"),weth,"native",{ staleLatest:true });
    console.table(stats);
    return;
  }

  for (const width of [1280,390]) {
    await send("Emulation.setDeviceMetricsOverride",{width,height:850,deviceScaleFactor:1,mobile:width<500});
    for (const [from,to,action,selector,route] of [
      ["native",tamm,"Review swap","0xdb73c039","ETH to tAMM"], [tamm,"native","Review swap","0xa277b285","tAMM to ETH"],
      [weth,tamm,"Review swap","0xa277b285","WETH to tAMM"], [tamm,weth,"Review swap","0xa277b285","tAMM to WETH"],
      ["native",weth,"Review wrap","0xd0e30db0","ETH to WETH"], [weth,"native","Review unwrap","0x2e1a7d4d","WETH to ETH"],
    ]) {
      await open(from,to,"0.011",action);
      const index = await submit(selector);
      if (from === tamm && to === "native") {
        await settle(index,weth,"native",{ intermediate:true, staleLatest:true, route:route+" pool receipt" });
        await settle(await submit("0x2e1a7d4d"),weth,"native",{ staleLatest:true, route:route+" unwrap receipt" });
      } else {
        await settle(index,from,to,{ staleLatest:true, route });
      }
    }
  }
  await send("Emulation.setDeviceMetricsOverride",{width:1280,height:850,deviceScaleFactor:1,mobile:false});
  await open("native",weth,"0.011","Review wrap");
  await settle(await submit("0xd0e30db0"),"native",weth,{ staleLatest:true, lag:true, route:"ETH to WETH with lag" });
  await open(tamm,weth,"0.011","Review swap");
  await settle(await submit("0xa277b285"),tamm,weth,{ staleLatest:true, partial:true, route:"tAMM read fails initially" });

  await select("You pay",weth);
  await select("You receive","native");
  const amount = BigInt(await evaluate("String(window.__wethBalanceWei)"));
  for (const [label, expected] of [["HALF",amount/2n],["MAX",amount]]) {
    await wait(ready(shortcut(label)));
    await click(shortcut(label));
    assert.equal(units(await evaluate(`${input}.value`),18),expected);
  }
  await replaceInput(input,`${amount/10n**18n}.${String((amount%10n**18n)+1n).padStart(18,"0")}`);
  await wait(button("Insufficient balance"));
  await open("native",tamm,"0.011","Review swap");
  const index = await submit("0xdb73c039");
  await evaluate(`window.__balanceHoldToken = ${JSON.stringify(tamm.toLowerCase())};
    window.__mockLatestStale = false; window.__settle(${index});`);
  await wait("window.__releaseBalance && !"+dialog);
  await evaluate(`window.__holdStakingSnapshot = true;
    document.querySelector('[role="tablist"] [role="tab"]:nth-child(2)').click()`);
  await wait("document.querySelector('[aria-label=\"tAMM staking amount\"]') && window.__releaseStakingSnapshot");
  await evaluate("window.__releaseBalance()");
  const renderedStake = await evaluate(`(Number(window.__tammBalanceWei)/1e6).toFixed(6).replace(/0+$/,'').replace(/\\.$/,'') + ' tAMM'`);
  await wait(`document.querySelector('.stake-amount-field').textContent.includes(${JSON.stringify(renderedStake)})`);
  await evaluate("window.__holdStakingSnapshot = false; window.__releaseStakingSnapshot()");
  await evaluate(`document.querySelector('[role="tablist"] [role="tab"]:nth-child(1)').click()`);
  await wait(input);
  await select("You receive",tamm);
  await wait(`${balance(1)} === ${JSON.stringify("Bal. "+renderedStake.split(" ")[0])}`);
  console.log("Refreshed HALF, MAX, insufficient balance, and Swap to Stake navigation passed");
  console.table(stats);
}

async function testWethConversions({ button, input, select, shortcut }) {
  const weth = "0x4200000000000000000000000000000000000006";
  const dialog = `document.querySelector('dialog[open][aria-labelledby="swap-review-title"]')`;
  const control = label => `Array.from(document.querySelectorAll('dialog[open] button')).find(b=>b.textContent.trim()===${JSON.stringify(label)})`;
  const ready = element => `(${element} && !${element}.disabled)`;
  const count = () => evaluate("window.__writes.length");
  const accept = index => evaluate(`window.__writes[${index}].accept()`);
  const confirm = control("Confirm & submit");
  async function selectConversion(kind, amount) {
    await select("You pay",kind === "wrap" ? "native" : weth);
    await select("You receive",kind === "wrap" ? weth : "native");
    await replaceInput(input,amount);
  }
  async function openReview(kind, amount) {
    await selectConversion(kind,amount);
    await wait(ready(button(`Review ${kind}`)));
    await click(button(`Review ${kind}`));
    await wait(ready(confirm));
    assert.deepEqual(await evaluate(`Array.from(${dialog}.querySelectorAll('dd')).slice(0,2).map(el=>el.textContent)`),
      kind === "wrap" ? [`${amount} ETH`,`${amount} WETH`] : [`${amount} WETH`,`${amount} ETH`]);
  }
  async function submit(kind, amount) {
    const index = await count();
    await evaluate("window.__rpcMethods = []");
    await evaluate(`${confirm}.click(); ${confirm}.click()`);
    await wait(`window.__writes.length > ${index}`);
    assert.equal(await count(),index+1);
    const tx = await evaluate(`(({to,from,chainId,data,value,hash})=>({to,from,chainId,data,value,hash}))(window.__writes[${index}])`);
    const amountIn = units(amount,18);
    const data = kind === "wrap" ? "0xd0e30db0" : "0x2e1a7d4d" + amountIn.toString(16).padStart(64,"0");
    const value = kind === "wrap" ? amountIn : 0n;
    assert.equal(tx.to.toLowerCase(),weth);
    assert.equal(tx.from.toLowerCase(),await evaluate("window.__mockAccount"));
    assert.equal(tx.chainId,"0x164ce");
    assert.equal(tx.data,data);
    assert.equal(BigInt(tx.value),value);
    const calls = await evaluate("window.__rpcMethods");
    assert.ok(!calls.some(call => call.data?.startsWith("0xfc521e91")),"WETH conversion asked for a pool quote");
    for (const method of ["eth_call","eth_estimateGas"]) {
      assert.ok(calls.some(call => call.method === method && call.to === weth && call.data === data &&
        BigInt(call.value ?? "0x0") === value),`${kind} did not ${method} the exact wallet payload`);
    }
    assert.ok(await evaluate(`Boolean(${dialog})`));
    return {index,hash:tx.hash};
  }
  async function settle({index,hash}) {
    await evaluate("window.__rpcMethods = []");
    await evaluate(`window.__settle(${index})`);
    await wait(`!${dialog}`);
    await wait(`document.body.innerText.includes('Swap successful') && Boolean(document.querySelector('a[href$="${hash}"]'))`);
    assert.equal(await evaluate(`${input}.value`),"");
    await wait(`window.__rpcMethods.some(call=>call.method==='eth_getBalance') &&
      window.__rpcMethods.some(call=>call.data?.startsWith('0x70a08231') && call.to==='${weth}')`);
    assert.equal(await count(),index+1);
  }

  await evaluate("window.__transactionTests = true");
  await click(`document.querySelector('[aria-label="Slippage settings"]')`);
  await replaceInput(`document.querySelector('[aria-label="Custom slippage percentage"]')`,"99");
  await click(`document.querySelector('[aria-label="Slippage settings"]')`);
  for (const width of [1280,390]) {
    await send("Emulation.setDeviceMetricsOverride",{width,height:850,deviceScaleFactor:1,mobile:width<500});
    for (const kind of ["wrap","unwrap"]) {
      const amount = width === 1280 ? "0.031" : "0.042";
      if (width === 1280) {
        await selectConversion(kind,amount);
        await wait(ready(shortcut("HALF")));
        await click(shortcut("HALF"));
        await wait(`${input}.value!==${JSON.stringify(amount)}`);
        const halfText = await evaluate(`${input}.value`);
        const half = units(halfText,18);
        await click(shortcut("MAX"));
        await wait(`${input}.value!==${JSON.stringify(halfText)}`);
        const max = units(await evaluate(`${input}.value`),18);
        assert.ok(max === half*2n || max === half*2n+1n);
        if (kind === "wrap") assert.ok(max < BigInt(await evaluate("String(window.__ethBalanceWei)")));
        else assert.equal(max,BigInt(await evaluate("String(window.__wethBalanceWei)")));
      }
      await openReview(kind,amount);
      if (width === 1280 && kind === "wrap") {
        await evaluate(`document.addEventListener('click', () => {
          const now = Date.now;
          Date.now = () => now() + 60_000;
          setTimeout(() => { Date.now = now; }, 0);
        }, {capture:true, once:true})`);
      }
      const sent = await submit(kind,amount);
      await accept(sent.index);
      await wait(control("Swapping..."));
      assert.ok(await evaluate(`Boolean(${dialog})`));
      await settle(sent);
    }
    console.log(`Rendered wrap and unwrap verified at ${width}px with invalid slippage and Ammora unavailable`);
  }

  await send("Emulation.setDeviceMetricsOverride",{width:1280,height:850,deviceScaleFactor:1,mobile:false});
  for (const kind of ["wrap","unwrap"]) {
    await selectConversion(kind,"2");
    await wait(button("Insufficient balance"));
  }
  await evaluate("window.__ethBalanceWei = 1n; window.dispatchEvent(new Event('visibilitychange'))");
  await selectConversion("unwrap","0.013");
  await wait(button("Insufficient ETH for gas"));
  await evaluate("window.__ethBalanceWei = 1000000000000000000n; window.dispatchEvent(new Event('visibilitychange'))");

  await openReview("wrap","0.021");
  const rejected = await submit("wrap","0.021");
  await evaluate(`window.__writes[${rejected.index}].reject()`);
  await wait(ready(confirm));
  assert.ok(await evaluate(`Boolean(${dialog})`));
  const reverted = await submit("wrap","0.021");
  await accept(reverted.index);
  await evaluate(`window.__settle(${reverted.index},"0x0")`);
  await wait(ready(confirm));
  assert.ok(await evaluate(`Boolean(${dialog})`));
  await click(`${dialog}.querySelector('[aria-label="Close swap review"]')`);
  await wait(`!${dialog}`);

  await openReview("unwrap","0.022");
  await evaluate("window.__fastReceiptTimeout = true");
  const pending = await submit("unwrap","0.022");
  await accept(pending.index);
  await wait(ready(control("Resume confirmation")));
  await evaluate("window.__fastReceiptTimeout = false; window.__receiptReads = []");
  await click(control("Resume confirmation"));
  await wait(`window.__receiptReads.includes(${JSON.stringify(pending.hash)})`);
  await settle(pending);
  for (const field of ["__mockAccount","__mockChain"]) {
    await openReview("unwrap","0.023");
    const original = await evaluate(`window.${field}`);
    const writes = await count();
    await evaluate(`window.${field} = ${JSON.stringify(field === "__mockChain" ? "0x1" : "0x0000000000000000000000000000000000000001")}`);
    await click(confirm);
    await wait(control("Review again"));
    assert.equal(await count(),writes);
    await evaluate(`window.${field} = ${JSON.stringify(original)}`);
    await click(control("Review again"));
    await wait(`!${dialog}`);
  }
  assert.equal(await evaluate("window.__writes.some(tx=>tx.data.startsWith('0x095ea7b3') || tx.data.startsWith('0xa277b285'))"),false);
  console.log("Rendered WETH balances, fees, rejection, revert, duplicate-click protection and same-hash receipt retry passed");
}

async function testSwapTransactions({ button, input, select }) {
  const weth = "0x4200000000000000000000000000000000000006";
  const tamm = "0x10B3Cc2fc981277Ada576891CF649D0ABA768B06";
  const pool = "0x1ef92a6a9bb4bbed2b385dd5e688f88e7965bcf8";
  const dialog = 'document.querySelector("dialog[open]")';
  const control = label => `Array.from(document.querySelectorAll('dialog[open] button')).find(b=>b.textContent.trim()===${JSON.stringify(label)})`;
  const ready = element => `(${element} && !${element}.disabled)`;
  const sameDialog = () => evaluate(`${dialog} === window.__reviewDialog`);
  const count = () => evaluate("window.__writes.length");
  const accept = index => evaluate(`window.__writes[${index}].accept()`);
  const reject = index => evaluate(`window.__writes[${index}].reject()`);
  const complete = (index, status = "0x1", received = 0) => evaluate(`window.__settle(${index},${JSON.stringify(status)},${received})`);
  const finish = async (index, status, received) => { await accept(index); await complete(index,status,received); };
  const selectors = { approval: "0x095ea7b3", swap: "0xa277b285", wrap: "0xd0e30db0", unwrap: "0x2e1a7d4d", native: "0xdb73c039" };
  async function prepare(from, to, value, action = "Review swap") {
    await select("You pay",from);
    await select("You receive",to);
    await replaceInput(input,value);
    await wait(ready(button(action)));
    await click(button(action));
    await wait(ready(control("Confirm & submit")));
    await evaluate(`window.__reviewDialog = ${dialog};
      window.__reviewClosures = 0;
      window.__reviewObserver?.disconnect();
      window.__reviewObserver = new MutationObserver(records => {
        window.__reviewClosures += records.filter(record => record.oldValue !== null).length;
      });
      window.__reviewObserver.observe(window.__reviewDialog, {attributeFilter:['open'], attributeOldValue:true});`);
  }
  async function expectWrite(index, kind) {
    await wait(`window.__writes.length > ${index}`);
    assert.equal(await count(),index+1);
    assert.equal(await evaluate(`window.__writes[${index}].data.slice(0,10)`),selectors[kind]);
    assert.equal(await sameDialog(),true,"Review dialog was closed or replaced");
    return index;
  }
  async function submit(kind) {
    const index = await count();
    await click(control("Confirm & submit"));
    return expectWrite(index,kind);
  }
  async function close() {
    await click(`${dialog}.querySelector('[aria-label="Close swap review"]')`);
    await wait(`!${dialog}`);
  }
  async function verifySuccess() {
    await wait(`!${dialog}`);
    await wait("document.body.innerText.includes('Swap successful')");
    assert.equal(await evaluate(`${input}.value`),"");
  }

  await evaluate("window.__transactionTests = true");
  for (const width of [1280,390]) {
    await send("Emulation.setDeviceMetricsOverride",{width,height:850,deviceScaleFactor:1,mobile:width<500});
    await evaluate("window.__allowances = {}; window.__quoteOut = '1234567'; window.__rpcMethods = []");
    await prepare(weth,tamm,width === 1280 ? "0.101" : "0.102");
    const index = await count();
    await evaluate(`${control("Confirm & submit")}.click(); ${control("Confirm & submit")}.click()`);
    await expectWrite(index,"approval");
    const approvalData = await evaluate(`window.__writes[${index}].data`);
    assert.equal("0x"+approvalData.slice(34,74),pool);
    assert.equal(BigInt("0x"+approvalData.slice(74)),units(width===1280?"0.101":"0.102",18));
    await accept(index);
    await wait(control("Waiting for approval..."));
    // The refreshed output still meets the reviewed floor despite a lower slippage-adjusted minimum.
    await evaluate("window.__quoteOut = '1230000'; window.__lagAfterReceipt = 3");
    await complete(index);
    await expectWrite(index+1,"swap");
    assert.equal(await evaluate("window.__lagReads"),0);
    const data = await evaluate(`window.__writes[${index+1}].data`);
    assert.equal(BigInt("0x"+data.slice(138,202)),1_228_394n);
    await accept(index+1);
    await wait(control("Swapping..."));
    assert.equal(await sameDialog(),true);
    assert.equal(await evaluate("window.__reviewClosures"),0);
    assert.equal(await evaluate("document.body.innerText.includes('Swap successful')"),false);
    await evaluate("window.__holdRefresh = true");
    await complete(index+1);
    await verifySuccess();
    await wait("window.__heldRefresh.length > 0");
    assert.equal(await evaluate("window.__reviewClosures"),1);
    assert.equal(await count(),index+2);
    await evaluate("window.__holdRefresh = false; window.__heldRefresh.splice(0).forEach(resolve => resolve())");
    await wait("!document.body.innerText.includes('Swap successful')");
    console.log(`Rendered approval, lag recovery, one automatic swap, and receipt-only closure at ${width}px`);
  }

  await send("Emulation.setDeviceMetricsOverride",{width:1280,height:850,deviceScaleFactor:1,mobile:false});
  await evaluate("window.__allowances = {}; window.__quoteOut = undefined");
  await prepare(weth,tamm,"0.123");
  let index = await submit("approval");
  await reject(index);
  await wait(ready(control("Confirm & submit")));
  assert.equal(await sameDialog(),true);
  assert.equal(await count(),index+1);
  index = await submit("approval");
  await finish(index);
  await expectWrite(index+1,"swap");
  await reject(index+1);
  await wait(ready(control("Confirm & submit")));
  assert.equal(await sameDialog(),true);
  index = await submit("swap");
  await finish(index,"0x0");
  await wait(ready(control("Confirm & submit")));
  assert.equal(await sameDialog(),true);
  assert.equal(await evaluate("document.body.innerText.includes('Swap successful')"),false);

  // A receipt timeout retains the hash and retries only the receipt check.
  await evaluate("window.__fastReceiptTimeout = true");
  index = await submit("swap");
  await accept(index);
  await wait(ready(control("Resume confirmation")));
  assert.equal(await sameDialog(),true);
  const hash = await evaluate(`window.__writes[${index}].hash`);
  assert.ok(await evaluate(`window.__receiptReads.includes(${JSON.stringify(hash)})`));
  await evaluate("window.__fastReceiptTimeout = false");
  await click(control("Resume confirmation"));
  await wait(control("Confirming swap..."));
  await complete(index);
  await verifySuccess();
  assert.equal(await count(),index+1);

  for (const change of ["price","account","network"]) {
    await evaluate("window.__allowances = {}; window.__quoteOut = '1234567'");
    await prepare(weth,tamm,{price:"0.131",account:"0.132",network:"0.133"}[change]);
    index = await submit("approval");
    const originalAccount = await evaluate("window.__mockAccount");
    if (change === "price") await evaluate("window.__quoteOut = '1000000'");
    else if (change === "account") await evaluate("window.__mockAccount = '0x00000000000000000000000000000000000000ab'");
    else await evaluate("window.__mockChain = '0x1'");
    await finish(index);
    await wait(control("Review again"));
    assert.equal(await count(),index+1);
    assert.equal(await sameDialog(),true);
    await evaluate(`window.__mockAccount = ${JSON.stringify(originalAccount)}; window.__mockChain = '0x164ce'`);
    await click(control("Review again"));
    await wait(`!${dialog}`);
  }

  // Explicitly closing during post-approval preparation stops the next write.
  await evaluate("window.__allowances = {}; window.__quoteOut = undefined");
  await prepare(weth,tamm,"0.134");
  index = await submit("approval");
  await accept(index);
  await evaluate("window.__holdQuotes = true");
  await complete(index);
  await wait("window.__heldQuotes.length > 0");
  await close();
  await evaluate("window.__holdQuotes = false; window.__heldQuotes.splice(0).forEach(resolve => resolve())");
  await wait(ready(button("Review swap")));
  assert.equal(await count(),index+1);

  await evaluate("window.__allowances = {}; window.__quoteOut = undefined");
  await prepare(tamm,"native","0.25");
  index = await submit("approval");
  await finish(index);
  await expectWrite(index+1,"swap");
  await finish(index+1,"0x1",500_000_000_000_000);
  await wait(`${dialog}.innerText.includes('Pool swap confirmed')`);
  assert.equal(await sameDialog(),true);
  assert.equal(await evaluate("document.body.innerText.includes('Swap successful')"),false);
  index = await submit("unwrap");
  await reject(index);
  await wait(ready(control("Confirm & submit")));
  assert.equal(await sameDialog(),true);
  index = await submit("unwrap");
  await finish(index);
  await verifySuccess();

  for (const [from,to,kind,action] of [
    ["native",tamm,"native","Review swap"], ["native",weth,"wrap","Review wrap"],
    [weth,"native","unwrap","Review unwrap"],
  ]) {
    await prepare(from,to,"0.01",action);
    index = await submit(kind);
    await finish(index);
    await wait(`!${dialog}`);
    assert.equal(await evaluate(`${input}.value`),"");
  }
  await prepare(tamm,weth,"0.01");
  index = await submit("approval");
  await finish(index);
  await expectWrite(index+1,"swap");
  await finish(index+1);
  await verifySuccess();
  console.log("Rendered rejection, retry, failed receipts, timeout, changed intent, and all six directions passed");
}

async function testAmountShortcuts({ button, input, select, shortcut, labels }) {
  const timings = [];
  const clickShortcut = async (label, expected) => {
    await wait(`${shortcut(label)} && !${shortcut(label)}.disabled`);
    const previous = await evaluate(input+".value");
    const changed = expected === null ? input+".value!=="+JSON.stringify(previous) : input+".value==="+JSON.stringify(expected);
    await evaluate(`window.__shortcutSample = null;
      document.addEventListener('click', () => {
        const start = performance.now();
        const sample = () => {
          if (${changed}) window.__shortcutSample = {ms: performance.now() - start, labels: ${labels}};
          else if (performance.now() - start < 1500) requestAnimationFrame(sample);
        };
        requestAnimationFrame(sample);
      }, {capture:true, once:true})`);
    await click(shortcut(label));
    await wait("window.__shortcutSample");
    const {ms, labels: visible} = await evaluate("window.__shortcutSample");
    assert.ok(ms < 100, `${label} took ${ms.toFixed(1)} ms`);
    assert.ok(visible, "Shortcut labels changed during the click");
    const asset = await evaluate(`document.querySelector('[aria-label="You pay token"]').selectedOptions[0].text`);
    timings.push({asset, label, ms: +ms.toFixed(1)});
  };
  for (const width of [1280,390]) {
    await send("Emulation.setDeviceMetricsOverride",{width,height:850,deviceScaleFactor:1,mobile:width<500});
    for (const [asset,half,max] of [
      ["0x4200000000000000000000000000000000000006","0.5","1"],
      ["0x10B3Cc2fc981277Ada576891CF649D0ABA768B06","0.617283","1.234567"],
      ["native",null,null],
    ]) {
      await select("You pay",asset);
      if(asset==="native") await select("You receive","0x4200000000000000000000000000000000000006");
      if(asset==="0x10B3Cc2fc981277Ada576891CF649D0ABA768B06") {
        await select("You receive","0x4200000000000000000000000000000000000006");
      }
      await clickShortcut("HALF",half);
      if(asset==="native") {
        await wait(button("Review wrap"));
        const halfRaw=units(await evaluate(input+".value"),18);
        await clickShortcut("MAX",null);
        const maxValue=await evaluate(input+".value");
        const maxRaw=units(maxValue,18);
        assert.ok(maxRaw<10n**18n && maxRaw>9n*10n**17n,"Native MAX must leave gas in the wallet");
        assert.equal(halfRaw*2n,maxRaw,"Native HALF must be half of the gas-adjusted spendable balance");
        await wait(button("Review wrap"));
      } else {
        await wait(button("Review swap"));
        await clickShortcut("MAX",max);
        await wait(button("Review swap"));
      }
      await replaceInput(input,"2");
      await wait(button("Insufficient balance"));
      await clickShortcut("MAX",asset==="0x4200000000000000000000000000000000000006"?"1":asset==="0x10B3Cc2fc981277Ada576891CF649D0ABA768B06"?"1.234567":null);
      if(asset==="native") await wait(button("Review wrap"));
      else await wait(button("Review swap"));
      const selected=await evaluate(input+".value");
      await replaceInput(input,"1e5");
      assert.equal(await evaluate(input+".value"),selected,"Swap accepted scientific notation");
      await replaceInput(input,"-1");
      assert.equal(await evaluate(input+".value"),selected,"Swap accepted a negative amount");
      await replaceInput(input,"1.2.3");
      assert.equal(await evaluate(input+".value"),selected,"Swap accepted multiple decimal points");
      await replaceInput(input,asset==="0x10B3Cc2fc981277Ada576891CF649D0ABA768B06"?"1.0000001":"1.0000000000000000001");
      assert.equal(await evaluate(input+".value"),selected,"Swap accepted excess decimal precision");
      await evaluate(input+".focus();"+input+".setSelectionRange(0,"+input+".value.length)");
      await send("Input.dispatchKeyEvent",{type:"rawKeyDown",key:"Backspace",code:"Backspace",windowsVirtualKeyCode:8,nativeVirtualKeyCode:8});
      await send("Input.dispatchKeyEvent",{type:"keyUp",key:"Backspace",code:"Backspace"});
      await wait(input+".value===\"\"");
      await replaceInput(input,"0.001");
      await wait(input+".value===\"0.001\"");
      if(asset==="native") await wait(button("Review wrap"));
      else await wait(button("Review swap"));
    }
    console.log("Rendered HALF/MAX, gas reserve, precision, invalid input, and quote refresh passed at width",width);
  }

  await select("You pay","native");
  await select("You receive","0x10B3Cc2fc981277Ada576891CF649D0ABA768B06");
  await clickShortcut("HALF",null);
  await wait(button("Review swap"));
  const nativeHalf=units(await evaluate(input+".value"),18);
  await clickShortcut("MAX",null);
  await wait(button("Review swap"));
  const nativeMax=units(await evaluate(input+".value"),18);
  assert.ok(nativeMax<10n**18n && nativeMax>9n*10n**17n,"Native ETH/tAMM MAX did not reserve network fees");
  assert.equal(nativeHalf*2n,nativeMax,"Native ETH/tAMM HALF is not half the spendable balance");

  await send("Emulation.setDeviceMetricsOverride",{width:1280,height:850,deviceScaleFactor:1,mobile:false});
  const weth = "0x4200000000000000000000000000000000000006";
  const tamm = "0x10B3Cc2fc981277Ada576891CF649D0ABA768B06";
  const readyReview = label => button(label)+ " && !" + button(label) + ".disabled";
  const slippage = async value => {
    if (!await evaluate("Boolean(document.querySelector('[aria-label=\"Custom slippage percentage\"]'))")) {
      await click("document.querySelector('[aria-label=\"Slippage settings\"]')");
    }
    await click(button(value));
  };

  // Prepare the native reserve before holding its amount-specific quote for 10 seconds.
  await slippage("1.0%");
  await wait(readyReview("Review swap"));
  await replaceInput(input,"0.42");
  await wait(readyReview("Review swap"));
  await evaluate("window.__rpcMethods = []; window.__delayQuote = true");
  await clickShortcut("HALF",null);
  const slowSelection = await evaluate(input+".value");
  await wait(button("Getting quote"));
  await wait("window.__rpcMethods.some(r=>r.data?.startsWith('0xfc521e91'))");
  assert.equal(await evaluate("window.__rpcMethods.find(r=>r.data?.startsWith('0xfc521e91')).amount"),slowSelection);
  assert.equal(await evaluate(labels),true);
  assert.equal(await evaluate("Boolean("+readyReview("Review swap")+")"),false);
  await new Promise(resolve=>setTimeout(resolve,1000));
  assert.equal(await evaluate("Boolean("+button("Getting quote")+")"),true);
  assert.equal(await evaluate(labels),true);
  await evaluate("window.__delayQuote = false");
  await wait(readyReview("Review swap"));
  assert.equal(await evaluate(labels),true);
  console.log("ETH/tAMM selected during a 10-second mocked quote and waited for validation");

  await replaceInput(input,"0.42");
  await evaluate("window.__ethBalanceWei = 990000000000000000n; window.dispatchEvent(new Event('visibilitychange'))");
  await wait(`document.querySelector('[aria-label="Swap"] .token-field').innerText.includes('Bal. 0.99')`);
  await select("You receive",weth);
  await wait(readyReview("Review wrap"));
  await evaluate("window.__rpcMethods = []; window.__heldEstimates = []; window.__holdGas = true; window.__highGas = true");
  await clickShortcut("HALF",null);
  await clickShortcut("MAX",null);
  const firstMax = await evaluate(input+".value");
  await clickShortcut("HALF",null);
  await clickShortcut("MAX",null);
  await wait("window.__heldEstimates.length === 2");
  assert.equal(await evaluate("window.__rpcMethods.filter(r=>r.method==='eth_estimateGas').length"),2);
  assert.equal(await evaluate(labels),true);
  assert.equal(await evaluate("Boolean("+readyReview("Review wrap")+")"),false);

  // The first exact MAX estimate needs more gas. Keep the corrected estimate pending too.
  await evaluate("window.__heldEstimates.find(r=>BigInt(r.value)>900000000000000000n).release()");
  await wait(input+".value!=="+JSON.stringify(firstMax));
  const corrected = await evaluate(input+".value");
  assert.ok(units(corrected,18)<units(firstMax,18),"Unsafe MAX was not reduced");
  await wait("window.__heldEstimates.length === 3");
  assert.equal(await evaluate("Boolean("+readyReview("Review wrap")+")"),false);
  await evaluate("window.__holdGas = false; window.__heldEstimates[2].release()");
  await wait(readyReview("Review wrap"));

  // Expire the preview, then hold the fresh estimate. Closing during preflight must stop the write.
  await click(button("Review wrap"));
  await wait("document.querySelector('dialog[open]')");
  await evaluate(`document.addEventListener('click', () => {
    const now = Date.now;
    Date.now = () => now() + 60_000;
    setTimeout(() => { Date.now = now; }, 0);
  }, {capture:true, once:true}); window.__holdGas = true`);
  await click(button("Confirm & submit"));
  await wait("window.__heldEstimates.length === 4");
  assert.equal(await evaluate("Boolean(document.querySelector('dialog[open]'))"),true);
  assert.deepEqual(await evaluate("window.__walletMethods.filter(m=>m.endsWith('_sendTransaction'))"),[]);
  await click(`document.querySelector('dialog[open] [aria-label="Close swap review"]')`);
  await wait("!document.querySelector('dialog[open]')");
  await evaluate("window.__holdGas = false; window.__heldEstimates[3].release()");

  // The still-pending original HALF cannot overwrite the next pair or its quote.
  await select("You pay",tamm);
  await replaceInput(input,"0.42");
  await wait(readyReview("Review swap"));
  await evaluate("window.__heldEstimates[0].release()");
  await new Promise(resolve=>setTimeout(resolve,200));
  assert.equal(await evaluate(input+".value"),"0.42");
  assert.equal(await evaluate("Boolean("+readyReview("Review swap")+")"),true);
  assert.deepEqual(await evaluate("window.__walletMethods.filter(m=>m.endsWith('_sendTransaction'))"),[]);
  console.log("Rapid clicks shared estimates, unsafe MAX required revalidation, and an expired preview required fresh preflight");

  // A stale pool quote must leave the newer WETH/ETH unwrap quote intact.
  await evaluate("window.__holdQuotes = true");
  await replaceInput(input,"0.41");
  await wait("window.__heldQuotes.length === 1");
  await evaluate("window.__holdQuotes = false");
  await select("You pay",weth);
  await select("You receive","native");
  await replaceInput(input,"0.42");
  await wait(readyReview("Review unwrap"));
  await evaluate("window.__heldQuotes[0]()");
  await new Promise(resolve=>setTimeout(resolve,200));
  assert.equal(await evaluate(input+".value"),"0.42");
  assert.equal(await evaluate("Boolean("+readyReview("Review unwrap")+")"),true);
  await select("You pay",tamm);
  await wait(readyReview("Review swap"));
  console.log("Stale quote and estimate responses left the newer selections intact");
  console.table(timings);

  await send("Browser.grantPermissions",{origin:new URL(origin).origin,permissions:["clipboardReadWrite","clipboardSanitizedWrite"]});
  await evaluate("navigator.clipboard.writeText('1..2')");
  await evaluate(input+".focus();"+input+".setSelectionRange(0,"+input+".value.length)");
  await send("Input.dispatchKeyEvent",{type:"keyDown",key:"Control",code:"ControlLeft",modifiers:2});
  await send("Input.dispatchKeyEvent",{type:"keyDown",key:"v",code:"KeyV",modifiers:2});
  await send("Input.dispatchKeyEvent",{type:"keyUp",key:"v",code:"KeyV",modifiers:2});
  await send("Input.dispatchKeyEvent",{type:"keyUp",key:"Control",code:"ControlLeft"});
  await new Promise(resolve=>setTimeout(resolve,200));
  assert.equal(await evaluate(input+".value"),"0.42","Pasted invalid Swap text was accepted");

  await click(`Array.from(document.querySelectorAll('[role="tab"]')).find(el=>el.textContent.trim()==="Stake")`);
  const stakeInput=`document.querySelector('input[aria-label="tAMM staking amount"]')`;
  await wait(stakeInput);
  await replaceInput(stakeInput,"1.234567");
  assert.equal(await evaluate(stakeInput+".value"),"1.234567");
  for(const invalid of ["letters","-1","1e5","1.2.3","1.0000001"]) {
    await replaceInput(stakeInput,invalid);
    assert.equal(await evaluate(stakeInput+".value"),"1.234567","Stake accepted invalid decimal input: "+invalid);
  }
  await replaceInput(stakeInput,"");
  assert.equal(await evaluate(stakeInput+".value"),"","Stake rejected empty editing input");
  await evaluate("navigator.clipboard.writeText('1..2')");
  await evaluate(stakeInput+".focus();"+stakeInput+".setSelectionRange(0,"+stakeInput+".value.length)");
  await send("Input.dispatchKeyEvent",{type:"keyDown",key:"Control",code:"ControlLeft",modifiers:2});
  await send("Input.dispatchKeyEvent",{type:"keyDown",key:"v",code:"KeyV",modifiers:2});
  await send("Input.dispatchKeyEvent",{type:"keyUp",key:"v",code:"KeyV",modifiers:2});
  await send("Input.dispatchKeyEvent",{type:"keyUp",key:"Control",code:"ControlLeft"});
  await new Promise(resolve=>setTimeout(resolve,200));
  assert.equal(await evaluate(stakeInput+".value"),"","Stake accepted invalid pasted text");
  await replaceInput(stakeInput,"1.234567");
  await evaluate(stakeInput+".focus();"+stakeInput+".setSelectionRange(0,"+stakeInput+".value.length)");
  await send("Input.dispatchKeyEvent",{type:"rawKeyDown",key:"Backspace",code:"Backspace",windowsVirtualKeyCode:8,nativeVirtualKeyCode:8});
  await send("Input.dispatchKeyEvent",{type:"keyUp",key:"Backspace",code:"Backspace"});
  await wait(stakeInput+".value===\"\"");
  await replaceInput(stakeInput,"0.001");
  assert.equal(await evaluate(stakeInput+".value"),"0.001","Stake valid amount was not editable");
  await wait("!"+button("25%")+".disabled");
  for(const [label,value] of [["25%","0.308641"],["50%","0.617283"],["75%","0.925925"],["MAX","1.234567"]]) {
    await click(button(label));
    await wait(stakeInput+".value==="+JSON.stringify(value));
  }
  await click(button("Withdraw"));
  for(const [label,value] of [["25%","1.25"],["50%","2.5"],["75%","3.75"],["MAX","5"]]) {
    await click(button(label));
    await wait(stakeInput+".value==="+JSON.stringify(value));
  }
  await replaceInput(stakeInput,"6");
  await wait(button("Insufficient balance"));
  console.log("Rendered Stake input validation and editing checks passed");
}

try {
  await send("Page.enable");
  const mode = process.argv[4];
  if (mode === "security") {
    await send("Page.addScriptToEvaluateOnNewDocument",{source:`window.__securityViolations = [];
      window.addEventListener("securitypolicyviolation",e=>window.__securityViolations.push({directive:e.effectiveDirective,uri:e.blockedURI}));`});
  }
  let runtime = null;
  if (mode === "staking" || mode === "withdrawal-layout" || mode === "claim-balance-sync" || mode === "reward-accrual" || mode === "withdrawal-claim") {
    const runtimeFile = process.env.NORISWAP_STAKING_RUNTIME;
    if (runtimeFile) runtime = (await readFile(runtimeFile,"utf8")).trim();
    else {
      const response = await fetch("https://sepolia-rpc.giwa.io", {
        method:"POST", headers:{"content-type":"application/json"}, signal:AbortSignal.timeout(12_000),
        body:JSON.stringify({jsonrpc:"2.0",id:1,method:"eth_getCode",params:["0x091d0B15121DD466e67DBE080E62C30D05b93C27","latest"]}),
      });
      runtime = (await response.json()).result;
      assert.ok(typeof runtime === "string" && runtime.length === 18544,"Pinned staking bytecode unavailable");
    }
  }
  const wethRuntime = (await readFile(new URL("fixtures/giwa-weth-runtime.hex",import.meta.url),"utf8")).trim();
  const marketRuntime = JSON.parse(await readFile(new URL("fixtures/giwa-swap-runtime.json",import.meta.url),"utf8"));
  const trackBalances = mode?.startsWith("balance-sync") || mode === "claim-balance-sync" || mode === "staking" || mode === "withdrawal-claim";
  const liveRewards = mode?.startsWith("reward-live");
  await send("Page.addScriptToEvaluateOnNewDocument",{source:liveRewards ? `(${observeLiveRewards})()` :
    `(${mockWallet})(${JSON.stringify(runtime)},${JSON.stringify(wethRuntime)},${mode === "conversions"},${Boolean(trackBalances)},${mode === "reward-accrual"},${JSON.stringify(marketRuntime)})`});
  await send("Page.navigate",{url:origin});
  const button = label => `Array.from(document.querySelectorAll('button')).find(b=>b.textContent.trim().toLowerCase().includes(${JSON.stringify(label.toLowerCase())}))`;
  const shortcut = label => `Array.from(document.querySelectorAll('[aria-label="Swap"] button')).find(b=>b.textContent.trim()===${JSON.stringify(label)})`;
  const labels = `Boolean(${shortcut("HALF")}) && Boolean(${shortcut("MAX")})`;
  const input = "document.querySelector('input[aria-label=\"You pay amount\"]')";
  await wait(input);
  await wait("Object.keys("+input+").some(key=>key.startsWith('__reactProps'))");
  await evaluate(input+".focus()");
  await send("Input.insertText",{text:"0.123"});
  assert.equal(await evaluate(input+".value"),"0.123");
  await replaceInput(input,"abc");
  assert.equal(await evaluate(input+".value"),"0.123","Swap accepted alphabetic input");
  await wait("Boolean("+button("Disconnect")+") || Boolean("+button("Connect Wallet")+")");
  if (await evaluate("Boolean("+button("Connect Wallet")+")")) {
    await click(button("Connect Wallet"));
    await wait(button("Browser Test Wallet"));
    await click(button("Browser Test Wallet"));
  }
  await wait("Boolean("+button("Disconnect")+")");
  console.log("Rendered Swap amount input rejected alphabetic input");
  const select = (label,value) => evaluate(`(()=>{const s=document.querySelector('select[aria-label="${label} token"]');s.value='${value}';s.dispatchEvent(new Event('change',{bubbles:true}));})()`);
  if (liveRewards) {
    await testLiveRewards(mode === "reward-live-before");
  } else if (mode === "security") {
    await testProductionSecurity({button});
  } else if (mode === "withdrawal-layout") {
    await testPendingWithdrawalLayout();
  } else if (mode === "staking") {
    await testStakingTransactions();
  } else if (mode === "withdrawal-claim") {
    await testWithdrawalClaim();
  } else if (mode === "claim-balance-sync") {
    await testClaimBalanceSync({button,input,select,shortcut});
  } else if (mode === "reward-accrual") {
    await testStakingRewardsAccrual();
  } else if (mode?.startsWith("balance-sync")) {
    await testSwapBalanceSync({ button, input, select, shortcut, baseline: mode === "balance-sync-before" });
  } else if (mode === "conversions") {
    await testWethConversions({ button, input, select, shortcut });
  } else if (mode === "transactions") {
    await testSwapTransactions({ button, input, select });
  } else {
    await testAmountShortcuts({ button, input, select, shortcut, labels });
  }
} finally {
  socket.close();
  await fetch(debug+"/json/close/"+target.id);
}
