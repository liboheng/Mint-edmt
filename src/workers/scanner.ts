import { formatEther } from "viem";
import { getBlock } from "../api/edmt";
import { fetchBlockBurnGwei } from "../chain/burn";
import { isBalanceTooLow, isGasOverLimit } from "../chain/wallet";
import { config } from "../config";
import { EIP1559_LONDON_BLOCK, HIGH_BURN_RANGES, MINT_GAS_LIMIT } from "../constants";
import {
  getScanProgress,
  hasActiveMintForBlk,
  setScanProgress,
  upsertBlockCache,
} from "../db";
import { logger } from "../logger";
import { attemptMint } from "./minter";

const log = logger("scanner");

interface StopSignal {
  readonly stopped: boolean;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function currentBurnThresholdGwei(): Promise<bigint | null> {
  const { over, gasPriceWei } = await isGasOverLimit();
  if (over) return null;
  const gasPriceGwei = gasPriceWei / 1_000_000_000n;
  const byGas =
    BigInt(Math.ceil(config.gasSafetyMultiplier)) * gasPriceGwei * MINT_GAS_LIMIT;
  return byGas > config.minBurnGwei ? byGas : config.minBurnGwei;
}

async function scanBatch(
  rangeId: string,
  start: bigint,
  cursor: bigint,
  threshold: bigint,
  stop: StopSignal,
): Promise<{ nextCursor: bigint; halted: string | null }> {
  const batchSize = BigInt(config.scanConcurrency);
  const lower = cursor - batchSize + 1n;
  const lowerClamped = lower > start ? lower : start;
  const blks: number[] = [];
  for (let b = cursor; b >= lowerClamped; b--) blks.push(Number(b));

  // Step 1: 本地 RPC 算 burn (快, 不耗 edmt.io 配额) 做预筛
  const burnsLocal = await Promise.allSettled(blks.map((b) => fetchBlockBurnGwei(b)));
  const candidates: { blk: number; burnGwei: bigint }[] = [];
  for (let i = 0; i < blks.length; i++) {
    const r = burnsLocal[i]!;
    if (r.status === "rejected") {
      log.debug(`RPC burn 计算失败 blk=${blks[i]}: ${String(r.reason).slice(0, 80)}`);
      continue;
    }
    const burn = r.value;
    if (burn === null) continue; // pre-EIP1559
    if (burn < threshold) continue;
    candidates.push({ blk: blks[i]!, burnGwei: burn });
  }

  if (candidates.length === 0) {
    return { nextCursor: lowerClamped - 1n, halted: null };
  }

  log.info(
    `本批 ${blks.length} 区块, ${candidates.length} 个 burn>=阈值, 查 edmt 验证`,
  );

  // Step 2: 对候选查 edmt.io 看是否已被 mint
  const infos = await Promise.allSettled(candidates.map((c) => getBlock(c.blk)));

  for (let i = 0; i < candidates.length; i++) {
    if (stop.stopped) return { nextCursor: cursor, halted: "stopped" };

    const { blk, burnGwei: localBurn } = candidates[i]!;
    const r = infos[i]!;
    if (r.status === "rejected") {
      log.warn(`查 edmt 失败 blk=${blk}: ${String(r.reason).slice(0, 80)}`);
      continue;
    }
    const info = r.value;
    if (!info) continue;

    upsertBlockCache({
      blk: info.blk,
      burnGwei: info.burnGwei,
      isMintable: info.isMintable,
      mintedBy: info.mintedBy,
    });

    if (!info.isMintable || info.mintedBy) continue;
    if (info.burnGwei < threshold) continue;
    if (hasActiveMintForBlk(blk)) continue;

    const burnEth = formatEther(info.burnGwei * 1_000_000_000n);
    const localEth = formatEther(localBurn * 1_000_000_000n);
    log.info(
      `候选 blk=${blk} burn=${burnEth} ETH (本地估 ${localEth}) range="${rangeId}"`,
    );

    const out = await attemptMint(blk, info.burnGwei);
    if (out.kind === "halted") {
      log.warn(`暂停: ${out.reason}`);
      return { nextCursor: cursor, halted: out.reason };
    }
    if (out.kind === "sent") {
      log.info(`✅ mint 已发出 blk=${blk} tx=${out.txHash}`);
    } else {
      log.debug(`跳过 blk=${blk}: ${out.reason}`);
    }
  }

  return { nextCursor: lowerClamped - 1n, halted: null };
}

async function runOnePass(stop: StopSignal): Promise<void> {
  const threshold = await currentBurnThresholdGwei();
  if (threshold === null) {
    log.warn("gas 高于上限, 本轮跳过");
    return;
  }

  for (const range of HIGH_BURN_RANGES) {
    if (stop.stopped) return;
    if (range.start < EIP1559_LONDON_BLOCK) {
      log.debug(`跳过 range "${range.name}" (低于 London 激活)`);
      continue;
    }
    const saved = getScanProgress(range.name);
    let cursor = saved !== null ? BigInt(saved) : range.end;
    if (cursor < range.start) {
      log.debug(`range "${range.name}" 已扫完`);
      continue;
    }

    const burnEthThreshold = formatEther(threshold * 1_000_000_000n);
    log.info(
      `进入 range "${range.name}" cursor=${cursor} → start=${range.start} (阈值 ${burnEthThreshold} ETH)`,
    );

    let lastProgressAt = Date.now();
    let scannedSinceProgress = 0;

    while (cursor >= range.start) {
      if (stop.stopped) return;

      const { nextCursor, halted } = await scanBatch(
        range.name,
        range.start,
        cursor,
        threshold,
        stop,
      );

      scannedSinceProgress += Number(cursor - nextCursor);

      const persisted = nextCursor < range.start ? range.start - 1n : nextCursor;
      setScanProgress(range.name, Number(persisted));

      if (halted) {
        log.warn(`range "${range.name}" 中断: ${halted}`);
        return;
      }
      cursor = nextCursor;

      if (Date.now() - lastProgressAt > 30_000) {
        const remaining = cursor >= range.start ? cursor - range.start + 1n : 0n;
        log.info(
          `... 扫描中 "${range.name}" cursor=${cursor} 本段已扫 ${scannedSinceProgress} 剩余 ${remaining}`,
        );
        lastProgressAt = Date.now();
        scannedSinceProgress = 0;
      }
    }

    log.info(`range "${range.name}" 已扫完`);
  }
}

export async function runScanner(stop: StopSignal): Promise<void> {
  log.info(
    `scanner 启动, ${HIGH_BURN_RANGES.length} 个 range, concurrency=${config.scanConcurrency}`,
  );

  while (!stop.stopped) {
    try {
      const bal = await isBalanceTooLow();
      if (bal.low) {
        log.warn(`余额过低, 暂停一轮: ${bal.balanceWei}`);
      } else {
        await runOnePass(stop);
      }
    } catch (e) {
      log.error(`scanner 一轮异常: ${String(e).slice(0, 300)}`);
    }
    if (stop.stopped) break;
    await sleep(config.scanLoopIntervalMs);
  }

  log.info("scanner 已停止");
}
