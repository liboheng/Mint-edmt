import { privateKeyToAccount } from "viem/accounts";
import type { PrivateKeyAccount } from "viem/accounts";
import { config } from "../config";
import { logger } from "../logger";
import { rpcPool } from "./rpc";

const log = logger("wallet");

export const walletAccount: PrivateKeyAccount = privateKeyToAccount(config.privateKey);
export const walletAddress = walletAccount.address;

if (config.walletAddress && config.walletAddress.toLowerCase() !== walletAddress.toLowerCase()) {
  throw new Error(
    `WALLET_ADDRESS=${config.walletAddress} 与 PRIVATE_KEY 派生出的 ${walletAddress} 不一致`,
  );
}

log.info(`钱包加载完成 ${walletAddress}`);

export async function getCurrentGasPriceWei(): Promise<bigint> {
  return rpcPool.withRpc(async (c) => {
    try {
      const fees = await c.estimateFeesPerGas();
      if (fees.maxFeePerGas) return fees.maxFeePerGas;
    } catch {
      // fall through to gasPrice
    }
    return c.getGasPrice();
  });
}

export async function getWalletBalanceWei(): Promise<bigint> {
  return rpcPool.withRpc((c) => c.getBalance({ address: walletAddress }));
}

export async function getNonce(): Promise<number> {
  return rpcPool.withRpc((c) =>
    c.getTransactionCount({ address: walletAddress, blockTag: "pending" }),
  );
}

export async function isGasOverLimit(): Promise<{ over: boolean; gasPriceWei: bigint }> {
  const gasPriceWei = await getCurrentGasPriceWei();
  return { over: gasPriceWei > config.maxGasPriceWei, gasPriceWei };
}

export async function isBalanceTooLow(): Promise<{ low: boolean; balanceWei: bigint }> {
  const balanceWei = await getWalletBalanceWei();
  return { low: balanceWei < config.minWalletBalanceWei, balanceWei };
}
