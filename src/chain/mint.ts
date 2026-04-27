import { formatEther, formatGwei } from "viem";
import { config } from "../config";
import { MINT_GAS_LIMIT } from "../constants";
import { logger } from "../logger";
import { buildMintCalldata } from "./calldata";
import { nextNonce, resyncNonce, rollbackNonce } from "./nonce";
import { rpcPool } from "./rpc";
import { walletAccount, walletAddress } from "./wallet";

export { buildMintCalldata } from "./calldata";

const log = logger("mint");

const MIN_PRIORITY_FEE_WEI = 1_000_000_000n; // 1 gwei
const MAX_PRIORITY_FEE_WEI = 2_000_000_000n; // 2 gwei

export interface SendMintArgs {
  blk: number;
  burnGwei: bigint;
}

export interface SendMintResult {
  txHash: `0x${string}`;
  calldata: `0x${string}`;
  gasPriceWei: bigint;
  nonce: number;
}

/**
 * 构造并广播 mint 交易. 失败抛错; 调用方负责状态记录与重试.
 *
 * 关键改动:
 *  - nonce 用本地 nextNonce() (公共 RPC mempool 不同步, 查 RPC 会拿到旧值)
 *  - priority fee 最低 1 gwei (RPC 估值常返回 0, 0 priority 容易被堵)
 */
export async function sendMintTransaction(args: SendMintArgs): Promise<SendMintResult> {
  const calldata = buildMintCalldata(args.blk);

  const { current, fees } = await rpcPool.withRpc(async (c) => {
    const [feeData, gp] = await Promise.all([
      c.estimateFeesPerGas().catch(() => null),
      c.getGasPrice(),
    ]);
    return { current: gp, fees: feeData };
  });

  const baseHint = fees?.maxFeePerGas ?? current;
  const cap = config.maxGasPriceWei;

  // priority fee: 至少 MIN_PRIORITY_FEE_WEI, 最多 MAX_PRIORITY_FEE_WEI 与 cap/10 中较小者
  let priorityFee = fees?.maxPriorityFeePerGas ?? MIN_PRIORITY_FEE_WEI;
  if (priorityFee < MIN_PRIORITY_FEE_WEI) priorityFee = MIN_PRIORITY_FEE_WEI;
  if (priorityFee > MAX_PRIORITY_FEE_WEI) priorityFee = MAX_PRIORITY_FEE_WEI;
  if (priorityFee > cap / 10n) priorityFee = cap / 10n;

  let maxFee = (baseHint * 15n) / 10n;
  if (maxFee > cap) maxFee = cap;
  if (maxFee < priorityFee) maxFee = priorityFee;

  if (maxFee > config.maxGasPriceWei) {
    throw new Error(
      `当前 gas 高于上限: maxFee=${formatGwei(maxFee)} > ${formatGwei(config.maxGasPriceWei)} gwei`,
    );
  }

  // 取本地 nonce 自增. 出错回滚.
  const nonce = await nextNonce();

  let signed: `0x${string}`;
  try {
    signed = await walletAccount.signTransaction({
      chainId: 1,
      type: "eip1559",
      nonce,
      to: walletAddress,
      value: 0n,
      data: calldata,
      gas: MINT_GAS_LIMIT,
      maxFeePerGas: maxFee,
      maxPriorityFeePerGas: priorityFee,
    });
  } catch (e) {
    await rollbackNonce(nonce);
    throw e;
  }

  let txHash: `0x${string}`;
  try {
    txHash = await rpcPool.withRpc((c) =>
      c.sendRawTransaction({ serializedTransaction: signed }),
    );
  } catch (e) {
    const msg = String(e);
    if (/nonce too low|already known|known transaction/i.test(msg)) {
      await resyncNonce(`广播错误: ${msg.slice(0, 80)}`);
    } else {
      await rollbackNonce(nonce);
    }
    throw e;
  }

  const burnEth = formatEther(args.burnGwei * 1_000_000_000n);
  log.info(`mint 已广播 blk=${args.blk} nonce=${nonce}`, {
    txHash,
    burnEth,
    burnGwei: args.burnGwei.toString(),
    maxFeeGwei: formatGwei(maxFee),
    priorityGwei: formatGwei(priorityFee),
  });

  return {
    txHash,
    calldata,
    gasPriceWei: maxFee,
    nonce,
  };
}
