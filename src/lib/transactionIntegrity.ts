import type { Address, Hex, PublicClient, TransactionReceipt } from "viem";

export type ReviewedTransaction = {
  from: Address;
  to: Address;
  data: Hex;
  value: bigint;
};

export class ConfirmedTransactionMismatch extends Error {}

export async function assertConfirmedTransaction(
  client: Pick<PublicClient, "getTransaction">,
  receipt: Pick<TransactionReceipt, "transactionHash" | "blockHash" | "blockNumber" | "from" | "to">,
  expected: ReviewedTransaction,
) {
  const transaction = await client.getTransaction({ hash: receipt.transactionHash });
  if (transaction.hash.toLowerCase() !== receipt.transactionHash.toLowerCase() ||
      transaction.blockHash?.toLowerCase() !== receipt.blockHash.toLowerCase() ||
      transaction.blockNumber !== receipt.blockNumber) {
    throw new Error("The RPC has not reconciled the submitted transaction and its receipt.");
  }
  const from = expected.from.toLowerCase();
  const to = expected.to.toLowerCase();
  if (transaction.from.toLowerCase() !== from || receipt.from.toLowerCase() !== from ||
      transaction.to?.toLowerCase() !== to || receipt.to?.toLowerCase() !== to ||
      transaction.input.toLowerCase() !== expected.data.toLowerCase() || transaction.value !== expected.value) {
    throw new ConfirmedTransactionMismatch("The mined transaction differs from the reviewed request.");
  }
}
