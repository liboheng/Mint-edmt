import { formatEther, formatGwei } from "viem";
import { config } from "./config";
import { initNonce } from "./chain/nonce";
import { rpcPool } from "./chain/rpc";
import {
  getCurrentGasPriceWei,
  getWalletBalanceWei,
  walletAddress,
} from "./chain/wallet";
import { HIGH_BURN_RANGES } from "./constants";
import { closeDb, initDb } from "./db";
import { logger } from "./logger";
import { runScanner } from "./workers/scanner";
import { runVerifier } from "./workers/verifier";

const log = logger("main");

const stop: { stopped: boolean } = { stopped: false };

async function printStartupBanner(): Promise<void> {
  const balance = await getWalletBalanceWei();
  const gasPrice = await getCurrentGasPriceWei();
  log.info("============================================================");
  log.info("Mint-edmt 启动");
  log.info(`钱包       : ${walletAddress}`);
  log.info(`余额       : ${formatEther(balance)} ETH`);
  log.info(`当前 gas   : ${formatGwei(gasPrice)} gwei`);
  log.info(`gas 上限   : ${formatGwei(config.maxGasPriceWei)} gwei`);
  log.info(`burn 倍数  : ${config.gasSafetyMultiplier}x`);
  log.info(`MIN_BURN   : ${config.minBurnGwei} gwei`);
  log.info(`MIN_BAL    : ${formatEther(config.minWalletBalanceWei)} ETH`);
  log.info(`日 gas 预算: ${formatEther(config.dailyGasBudgetWei)} ETH`);
  log.info(`RPC 池     : ${rpcPool.urls().join(", ")}`);
  log.info(`scan 并发  : ${config.scanConcurrency}`);
  log.info(`扫描范围   : ${HIGH_BURN_RANGES.length} 个`);
  for (const r of HIGH_BURN_RANGES) {
    log.info(`  - ${r.name}: [${r.start}, ${r.end}]`);
  }
  log.info(`db         : ${config.dbPath}`);
  log.info("============================================================");
}

function installSignalHandlers(): void {
  const onSig = (sig: string) => {
    if (stop.stopped) {
      log.warn(`再次收到 ${sig}, 强制退出`);
      process.exit(130);
    }
    log.warn(`收到 ${sig}, 优雅退出中... (再按一次强退)`);
    stop.stopped = true;
    const t = setTimeout(() => {
      log.error("超时未退出, 强制 exit");
      process.exit(124);
    }, 30_000);
    t.unref?.();
  };
  process.on("SIGINT", () => onSig("SIGINT"));
  process.on("SIGTERM", () => onSig("SIGTERM"));
}

async function main(): Promise<void> {
  initDb();
  await printStartupBanner();
  await initNonce();
  installSignalHandlers();

  await Promise.all([
    runScanner(stop).catch((e) =>
      log.error(`scanner 异常退出: ${String(e).slice(0, 300)}`),
    ),
    runVerifier(stop).catch((e) =>
      log.error(`verifier 异常退出: ${String(e).slice(0, 300)}`),
    ),
  ]);

  closeDb();
  log.info("已干净退出");
}

main().catch((e) => {
  console.error("启动失败:", e);
  process.exit(1);
});
