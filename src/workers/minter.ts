import { formatEther, formatGwei } from "viem";
import { triggerMintBuild, getBlock } from "../api/edmt";
import { sendMintTransaction } from "../chain/mint";
import { isBalanceTooLow, isGasOverLimit } from "../chain/wallet";
import { config } from "../config";
import { MINT_GAS_LIMIT } from "../constants";
import {
  hasActiveMintForBlk,
  markMintBroadcast,
  markMintFailed,
  recordMintAttempt,
  sumTodayGasSpentWei,
  upsertBlockCache,
} from "../db";
import { logger } from "../logger";

const log = logger("minter");

export type MintOutcome =
  | { kind: "sent"; txHash: `0x${string}`; mintId: number }
  | { kind: "skipped"; reason: string }
  | { kind: "halted"; reason: string };

let inFlight: Promise<unknown> = Promise.resolve();

/**
 * 串行入口: 同时只允许一笔 mint 在 broadcast (避免 nonce 冲突).
 *
 * 流程:
 *  1. 检查 db 是否已有该 blk 的活跃记录
 *  2. 检查 gas/余额全局开关
 *  3. 算 5x 阈值, 不满足跳过
 *  4. 复查 edmt 防扫到后被别人抢了
 *  5. 记 db pending → 发交易 → 记 broadcast
 *  6. 异步触发 build/mint (不阻塞)
 */
export async function attemptMint(blk: number, burnGwei: bigint): Promise<MintOutcome> {
  const next = inFlight.then(() => doAttempt(blk, burnGwei));
  inFlight = next.catch(() => undefined);
  return next;
}

async function doAttempt(blk: number, burnGwei: bigint): Promise<MintOutcome> {
  if (hasActiveMintForBlk(blk)) {
    return { kind: "skipped", reason: "已有活跃 mint 记录" };
  }

  const gasCheck = await isGasOverLimit();
  if (gasCheck.over) {
    return {
      kind: "halted",
      reason: `当前 gas ${formatGwei(gasCheck.gasPriceWei)} > 上限 ${formatGwei(config.maxGasPriceWei)}`,
    };
  }
  const balCheck = await isBalanceTooLow();
  if (balCheck.low) {
    return {
      kind: "halted",
      reason: `钱包余额 ${formatEther(balCheck.balanceWei)} < 最低 ${formatEther(config.minWalletBalanceWei)} ETH`,
    };
  }

  // 每日 gas 预算检查 (UTC 0:00 起)
  const todaySpent = sumTodayGasSpentWei(MINT_GAS_LIMIT);
  const projected = todaySpent + gasCheck.gasPriceWei * MINT_GAS_LIMIT;
  if (projected > config.dailyGasBudgetWei) {
    return {
      kind: "halted",
      reason: `今日 gas 累计 ${formatEther(todaySpent)} + 本笔预估 ${formatEther(
        gasCheck.gasPriceWei * MINT_GAS_LIMIT,
      )} 将超预算 ${formatEther(config.dailyGasBudgetWei)} ETH`,
    };
  }

  // 价值阈值: burn(gwei) >= multiplier × gas_price_gwei × gas_limit
  const gasPriceGwei = gasCheck.gasPriceWei / 1_000_000_000n;
  const minBurnByGas =
    BigInt(Math.ceil(config.gasSafetyMultiplier)) * gasPriceGwei * MINT_GAS_LIMIT;
  const threshold = minBurnByGas > config.minBurnGwei ? minBurnByGas : config.minBurnGwei;
  if (burnGwei < threshold) {
    return {
      kind: "skipped",
      reason: `burn=${burnGwei} < 阈值=${threshold} (gas=${formatGwei(gasCheck.gasPriceWei)})`,
    };
  }

  // 复查 edmt: 防扫到后已经被别人抢了
  let fresh;
  try {
    fresh = await getBlock(blk);
  } catch (e) {
    return { kind: "skipped", reason: `复查 edmt 失败: ${String(e).slice(0, 120)}` };
  }
  if (!fresh) {
    return { kind: "skipped", reason: "复查返回 404" };
  }
  upsertBlockCache({
    blk: fresh.blk,
    burnGwei: fresh.burnGwei,
    isMintable: fresh.isMintable,
    mintedBy: fresh.mintedBy,
  });
  if (!fresh.isMintable || fresh.mintedBy) {
    return {
      kind: "skipped",
      reason: `复查后已不可 mint (mintedBy=${fresh.mintedBy ?? "null"})`,
    };
  }

  const mintId = recordMintAttempt({
    blk,
    gasPriceWei: gasCheck.gasPriceWei,
    burnGwei,
  });

  let result;
  try {
    result = await sendMintTransaction({ blk, burnGwei });
  } catch (e) {
    const err = String(e).slice(0, 300);
    log.error(`mint 发送失败 blk=${blk}`, err);
    markMintFailed(mintId, err);
    return { kind: "skipped", reason: `广播失败: ${err}` };
  }

  markMintBroadcast(mintId, result.txHash);

  // 异步触发 build/mint, 失败不阻塞
  triggerMintBuild(blk).catch((e) => {
    log.warn(`build/mint 触发失败 (非致命) blk=${blk}: ${String(e).slice(0, 120)}`);
  });

  return { kind: "sent", txHash: result.txHash, mintId };
}
