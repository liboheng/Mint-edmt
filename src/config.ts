import { isAddress, isHex, parseEther, parseGwei } from "viem";
import { DEFAULT_PUBLIC_RPCS } from "./constants";

type LogLevel = "debug" | "info" | "warn" | "error";

interface AppConfig {
  privateKey: `0x${string}`;
  walletAddress: `0x${string}` | undefined;

  gasSafetyMultiplier: number;
  minBurnGwei: bigint;
  maxGasPriceWei: bigint;
  minWalletBalanceWei: bigint;
  dailyGasBudgetWei: bigint;

  edmtApiBase: string;
  rpcUrls: string[];

  dbPath: string;

  scanConcurrency: number;
  scanLoopIntervalMs: number;
  mintLoopIntervalMs: number;
  mintConfirmDelayMs: number;

  logLevel: LogLevel;
}

function required(name: string): string {
  const v = process.env[name];
  if (!v || v.trim() === "") {
    throw new Error(`环境变量 ${name} 未设置或为空`);
  }
  return v.trim();
}

function optional(name: string, fallback: string): string {
  const v = process.env[name];
  return v && v.trim() !== "" ? v.trim() : fallback;
}

function num(name: string, fallback: number): number {
  const raw = optional(name, String(fallback));
  const n = Number(raw);
  if (!Number.isFinite(n)) {
    throw new Error(`环境变量 ${name}=${raw} 不是合法数字`);
  }
  return n;
}

function loadConfig(): AppConfig {
  const privateKey = required("PRIVATE_KEY");
  if (!isHex(privateKey) || privateKey.length !== 66) {
    throw new Error("PRIVATE_KEY 必须是 0x 开头 + 64 hex 字符");
  }
  if (privateKey === "0x" + "0".repeat(64)) {
    throw new Error("PRIVATE_KEY 是 .env.example 占位值,请填真实私钥");
  }

  const walletAddrRaw = process.env.WALLET_ADDRESS?.trim();
  let walletAddress: `0x${string}` | undefined;
  if (walletAddrRaw && walletAddrRaw !== "") {
    if (!isAddress(walletAddrRaw)) {
      throw new Error(`WALLET_ADDRESS=${walletAddrRaw} 不是合法地址`);
    }
    walletAddress = walletAddrRaw as `0x${string}`;
  }

  const gasSafetyMultiplier = num("GAS_SAFETY_MULTIPLIER", 5);
  if (gasSafetyMultiplier <= 0) {
    throw new Error("GAS_SAFETY_MULTIPLIER 必须 > 0");
  }

  const minBurnGwei = BigInt(optional("MIN_BURN_GWEI", "1000000000"));
  const maxGasPriceWei = parseGwei(optional("MAX_GAS_PRICE_GWEI", "50"));
  const minWalletBalanceWei = parseEther(optional("MIN_WALLET_BALANCE_ETH", "0.01"));
  const dailyGasBudgetWei = parseEther(optional("DAILY_GAS_BUDGET_ETH", "0.05"));

  const edmtApiBase = optional("EDMT_API_BASE", "https://api.edmt.io").replace(/\/+$/, "");

  const rpcRaw = optional("RPC_URLS", "");
  const rpcUrls = rpcRaw
    ? rpcRaw.split(",").map((s) => s.trim()).filter(Boolean)
    : [...DEFAULT_PUBLIC_RPCS];
  if (rpcUrls.length === 0) {
    throw new Error("RPC_URLS 解析为空且无默认值");
  }

  const dbPath = optional("DB_PATH", "./data/mint.db");

  const logLevelRaw = optional("LOG_LEVEL", "info");
  if (!["debug", "info", "warn", "error"].includes(logLevelRaw)) {
    throw new Error(`LOG_LEVEL=${logLevelRaw} 不合法`);
  }

  return Object.freeze({
    privateKey: privateKey as `0x${string}`,
    walletAddress,
    gasSafetyMultiplier,
    minBurnGwei,
    maxGasPriceWei,
    minWalletBalanceWei,
    dailyGasBudgetWei,
    edmtApiBase,
    rpcUrls,
    dbPath,
    scanConcurrency: Math.max(1, Math.floor(num("SCAN_CONCURRENCY", 8))),
    scanLoopIntervalMs: Math.max(1000, Math.floor(num("SCAN_LOOP_INTERVAL_SEC", 60) * 1000)),
    mintLoopIntervalMs: Math.max(50, Math.floor(num("MINT_LOOP_INTERVAL_MS", 500))),
    mintConfirmDelayMs: Math.max(1000, Math.floor(num("MINT_CONFIRM_DELAY_SEC", 60) * 1000)),
    logLevel: logLevelRaw as LogLevel,
  });
}

export const config: AppConfig = loadConfig();
export type { AppConfig, LogLevel };
