import { Database } from "bun:sqlite";
import { dirname } from "node:path";
import { mkdirSync } from "node:fs";
import { config } from "./config";
import { logger } from "./logger";

const log = logger("db");

export type MintStatus = "pending" | "broadcast" | "confirmed" | "failed" | "lost";

export interface BlockCacheRow {
  blk: number;
  burnGwei: bigint;
  isMintable: boolean;
  mintedBy: `0x${string}` | null;
  lastCheckedAt: number;
}

export interface MintHistoryRow {
  id: number;
  blk: number;
  txHash: `0x${string}` | null;
  status: MintStatus;
  gasPriceWei: bigint;
  burnGwei: bigint;
  sentAt: number;
  confirmedAt: number | null;
  error: string | null;
}

let db: Database | null = null;

export function initDb(): void {
  if (db) return;
  mkdirSync(dirname(config.dbPath), { recursive: true });
  db = new Database(config.dbPath, { create: true });
  db.exec("PRAGMA journal_mode = WAL");
  db.exec("PRAGMA synchronous = NORMAL");
  db.exec("PRAGMA foreign_keys = ON");
  db.exec(`
    CREATE TABLE IF NOT EXISTS blocks_cache (
      blk             INTEGER PRIMARY KEY,
      burn_gwei       TEXT NOT NULL,
      is_mintable     INTEGER NOT NULL,
      minted_by       TEXT,
      last_checked_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_blocks_mintable
      ON blocks_cache (is_mintable, minted_by);

    CREATE TABLE IF NOT EXISTS mint_history (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      blk           INTEGER NOT NULL,
      tx_hash       TEXT,
      status        TEXT NOT NULL,
      gas_price_wei TEXT NOT NULL,
      burn_gwei     TEXT NOT NULL,
      sent_at       INTEGER NOT NULL,
      confirmed_at  INTEGER,
      error         TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_mint_status ON mint_history (status, sent_at);
    CREATE INDEX IF NOT EXISTS idx_mint_blk ON mint_history (blk);

    CREATE TABLE IF NOT EXISTS scan_progress (
      range_id   TEXT PRIMARY KEY,
      next_blk   INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
  `);
  log.info("SQLite 初始化完成", { path: config.dbPath });
}

function get(): Database {
  if (!db) throw new Error("DB 未初始化, 先调用 initDb()");
  return db;
}

export function closeDb(): void {
  if (db) {
    db.close();
    db = null;
  }
}

// ---------- blocks_cache ----------

export function upsertBlockCache(row: {
  blk: number;
  burnGwei: bigint;
  isMintable: boolean;
  mintedBy: string | null;
}): void {
  get()
    .prepare(
      `INSERT INTO blocks_cache (blk, burn_gwei, is_mintable, minted_by, last_checked_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(blk) DO UPDATE SET
         burn_gwei = excluded.burn_gwei,
         is_mintable = excluded.is_mintable,
         minted_by = excluded.minted_by,
         last_checked_at = excluded.last_checked_at`,
    )
    .run(
      row.blk,
      row.burnGwei.toString(),
      row.isMintable ? 1 : 0,
      row.mintedBy,
      Date.now(),
    );
}

export function getBlockCache(blk: number): BlockCacheRow | null {
  const r = get()
    .prepare(
      `SELECT blk, burn_gwei, is_mintable, minted_by, last_checked_at
       FROM blocks_cache WHERE blk = ?`,
    )
    .get(blk) as
    | {
        blk: number;
        burn_gwei: string;
        is_mintable: number;
        minted_by: string | null;
        last_checked_at: number;
      }
    | undefined;
  if (!r) return null;
  return {
    blk: r.blk,
    burnGwei: BigInt(r.burn_gwei),
    isMintable: r.is_mintable === 1,
    mintedBy: (r.minted_by as `0x${string}` | null) ?? null,
    lastCheckedAt: r.last_checked_at,
  };
}

// ---------- mint_history ----------

export function recordMintAttempt(args: {
  blk: number;
  gasPriceWei: bigint;
  burnGwei: bigint;
}): number {
  const r = get()
    .prepare(
      `INSERT INTO mint_history (blk, tx_hash, status, gas_price_wei, burn_gwei, sent_at)
       VALUES (?, NULL, 'pending', ?, ?, ?)`,
    )
    .run(args.blk, args.gasPriceWei.toString(), args.burnGwei.toString(), Date.now());
  return Number(r.lastInsertRowid);
}

export function markMintBroadcast(id: number, txHash: `0x${string}`): void {
  get()
    .prepare(
      `UPDATE mint_history SET tx_hash = ?, status = 'broadcast' WHERE id = ?`,
    )
    .run(txHash, id);
}

export function markMintConfirmed(id: number): void {
  get()
    .prepare(
      `UPDATE mint_history SET status = 'confirmed', confirmed_at = ? WHERE id = ?`,
    )
    .run(Date.now(), id);
}

export function markMintFailed(id: number, error: string): void {
  get()
    .prepare(
      `UPDATE mint_history SET status = 'failed', error = ?, confirmed_at = ? WHERE id = ?`,
    )
    .run(error, Date.now(), id);
}

export function markMintLost(id: number, error: string): void {
  get()
    .prepare(
      `UPDATE mint_history SET status = 'lost', error = ?, confirmed_at = ? WHERE id = ?`,
    )
    .run(error, Date.now(), id);
}

export function listPendingMints(maxAgeMs: number): MintHistoryRow[] {
  const cutoff = Date.now() - maxAgeMs;
  const rows = get()
    .prepare(
      `SELECT id, blk, tx_hash, status, gas_price_wei, burn_gwei, sent_at, confirmed_at, error
       FROM mint_history
       WHERE status = 'broadcast' AND sent_at <= ?
       ORDER BY sent_at ASC
       LIMIT 100`,
    )
    .all(cutoff) as Array<{
    id: number;
    blk: number;
    tx_hash: string | null;
    status: MintStatus;
    gas_price_wei: string;
    burn_gwei: string;
    sent_at: number;
    confirmed_at: number | null;
    error: string | null;
  }>;
  return rows.map((r) => ({
    id: r.id,
    blk: r.blk,
    txHash: (r.tx_hash as `0x${string}` | null) ?? null,
    status: r.status,
    gasPriceWei: BigInt(r.gas_price_wei),
    burnGwei: BigInt(r.burn_gwei),
    sentAt: r.sent_at,
    confirmedAt: r.confirmed_at,
    error: r.error,
  }));
}

/**
 * 累加今日 (UTC 0:00 起) 已实际消耗 gas 的 mint 预估总成本 (wei).
 *
 * 状态过滤:
 *   - 'broadcast' 计入 (广播了, 假定会被打包)
 *   - 'confirmed' 计入 (已上链, 真实消耗)
 *   - 'pending'   不计 (尚未广播)
 *   - 'failed'    不计 (广播阶段就失败, 链上不存在)
 *   - 'lost'      不计 (大概率被同 nonce 替换, 链上不存在; 若实际上链
 *                       但没拿到 mint, 算少量误差可接受)
 *
 * 使用 maxFeePerGas × gasLimit 作上限估算 (保守, 实际花费 ≤ 此值).
 */
export function sumTodayGasSpentWei(gasLimit: bigint): bigint {
  const dayStart = new Date();
  dayStart.setUTCHours(0, 0, 0, 0);
  const cutoff = dayStart.getTime();

  const rows = get()
    .prepare(
      `SELECT gas_price_wei FROM mint_history
       WHERE sent_at >= ? AND status IN ('broadcast', 'confirmed')`,
    )
    .all(cutoff) as Array<{ gas_price_wei: string }>;

  let sum = 0n;
  for (const r of rows) sum += BigInt(r.gas_price_wei) * gasLimit;
  return sum;
}

export function hasActiveMintForBlk(blk: number): boolean {
  const r = get()
    .prepare(
      `SELECT 1 FROM mint_history
       WHERE blk = ? AND status IN ('pending', 'broadcast', 'confirmed')
       LIMIT 1`,
    )
    .get(blk);
  return !!r;
}

// ---------- scan_progress ----------

export function getScanProgress(rangeId: string): number | null {
  const r = get()
    .prepare(`SELECT next_blk FROM scan_progress WHERE range_id = ?`)
    .get(rangeId) as { next_blk: number } | undefined;
  return r?.next_blk ?? null;
}

export function setScanProgress(rangeId: string, nextBlk: number): void {
  get()
    .prepare(
      `INSERT INTO scan_progress (range_id, next_blk, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(range_id) DO UPDATE SET
         next_blk = excluded.next_blk,
         updated_at = excluded.updated_at`,
    )
    .run(rangeId, nextBlk, Date.now());
}
