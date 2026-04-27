import { getBlock } from "../api/edmt";
import { walletAddress } from "../chain/wallet";
import { config } from "../config";
import {
  listPendingMints,
  markMintConfirmed,
  markMintLost,
  upsertBlockCache,
} from "../db";
import type { MintHistoryRow } from "../db";
import { logger } from "../logger";

const log = logger("verifier");

interface StopSignal {
  readonly stopped: boolean;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * 验证一条 broadcast 记录: 查 edmt 看 minted_by 是否为本钱包.
 *
 * 三种结果:
 *   - mintedBy === walletAddress           → confirmed
 *   - mintedBy 是别人                       → lost
 *   - mintedBy 仍 null 但已超 15 分钟        → lost (大概率没打包进区块)
 *   - 否则不动 (留给下一轮)
 */
async function verifyOne(row: MintHistoryRow): Promise<void> {
  const ageMs = Date.now() - row.sentAt;
  let info;
  try {
    info = await getBlock(row.blk);
  } catch (e) {
    log.warn(`验证查询失败 blk=${row.blk}: ${String(e).slice(0, 120)}`);
    return;
  }
  if (!info) {
    if (ageMs > 30 * 60 * 1000) {
      markMintLost(row.id, "edmt 持续返回 404, 超 30 分钟");
      log.warn(`❌ blk=${row.blk} 标记为 lost (404)`);
    }
    return;
  }

  upsertBlockCache({
    blk: info.blk,
    burnGwei: info.burnGwei,
    isMintable: info.isMintable,
    mintedBy: info.mintedBy,
  });

  if (info.mintedBy && info.mintedBy.toLowerCase() === walletAddress.toLowerCase()) {
    markMintConfirmed(row.id);
    log.info(
      `✅ 确认 blk=${row.blk} tx=${row.txHash} 由本钱包持有 (mintBlock=${info.mintBlock})`,
    );
    return;
  }

  if (info.mintedBy && info.mintedBy.toLowerCase() !== walletAddress.toLowerCase()) {
    markMintLost(row.id, `被 ${info.mintedBy} 抢先 (tx=${info.mintTxHash})`);
    log.warn(`❌ blk=${row.blk} 被抢, 持有人=${info.mintedBy}`);
    return;
  }

  if (ageMs > 15 * 60 * 1000) {
    markMintLost(row.id, "广播 15 分钟仍无 minted_by");
    log.warn(`❌ blk=${row.blk} 标记为 lost (超 15 分钟仍 null)`);
  }
}

export async function runVerifier(stop: StopSignal): Promise<void> {
  log.info(
    `verifier 启动, 延迟 ${config.mintConfirmDelayMs / 1000}s 后开始查 broadcast 记录`,
  );

  while (!stop.stopped) {
    try {
      const pending = listPendingMints(config.mintConfirmDelayMs);
      if (pending.length > 0) {
        log.debug(`待验证 ${pending.length} 条`);
      }
      for (const row of pending) {
        if (stop.stopped) break;
        await verifyOne(row);
      }
    } catch (e) {
      log.error(`verifier 一轮异常: ${String(e).slice(0, 300)}`);
    }
    if (stop.stopped) break;
    await sleep(Math.max(5_000, Math.floor(config.mintConfirmDelayMs / 6)));
  }

  log.info("verifier 已停止");
}
