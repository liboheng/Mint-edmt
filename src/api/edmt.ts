import { config } from "../config";
import { logger } from "../logger";

const log = logger("edmt");

export interface BlockInfo {
  blk: number;
  burnGwei: bigint;
  blockHash: `0x${string}`;
  blockTime: string;
  isMintable: boolean;
  mintedBy: `0x${string}` | null;
  mintTxHash: `0x${string}` | null;
  mintBlock: number | null;
  finalized: boolean;
  mintedAtTs: number | null;
}

interface RawBlockResp {
  data: {
    blk: number;
    burn: number | string;
    block_hash: string;
    block_time: string;
    is_mintable: boolean;
    minted_by: string | null;
    mint_tx_hash: string | null;
    mint_block: number | null;
    finalized: boolean;
    mintedAtTs: number | null;
  };
  as_of_block: number;
  as_of_finalized: number;
}

const COMMON_HEADERS: Record<string, string> = {
  accept: "application/json",
  "accept-language": "zh,zh-CN;q=0.9",
  origin: "https://www.edmt.io",
  referer: "https://www.edmt.io/",
  "user-agent":
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 " +
    "(KHTML, like Gecko) Chrome/147.0.0.0 Safari/537.36",
};

class HttpError extends Error {
  constructor(
    public readonly status: number,
    public readonly url: string,
    public readonly body: string,
  ) {
    super(`HTTP ${status} ${url}: ${body.slice(0, 200)}`);
  }
}

async function fetchJson<T>(
  url: string,
  init: RequestInit,
  retries = 3,
): Promise<T> {
  let lastErr: unknown;
  for (let i = 0; i < retries; i++) {
    try {
      const res = await fetch(url, init);
      if (!res.ok) {
        const body = await res.text().catch(() => "");
        throw new HttpError(res.status, url, body);
      }
      return (await res.json()) as T;
    } catch (e) {
      lastErr = e;
      if (e instanceof HttpError && e.status >= 400 && e.status < 500 && e.status !== 429) {
        throw e;
      }
      const backoff = Math.min(8000, 500 * Math.pow(2, i));
      log.debug(`fetch 失败重试 ${i + 1}/${retries}, ${backoff}ms 后再试`, {
        url,
        err: String(e).slice(0, 200),
      });
      await new Promise((r) => setTimeout(r, backoff));
    }
  }
  throw lastErr;
}

/**
 * GET /api/v1/blocks/{blk}
 */
export async function getBlock(blk: number | bigint): Promise<BlockInfo | null> {
  const url = `${config.edmtApiBase}/api/v1/blocks/${String(blk)}`;
  try {
    const raw = await fetchJson<RawBlockResp>(url, {
      method: "GET",
      headers: COMMON_HEADERS,
    });
    const d = raw.data;
    return {
      blk: d.blk,
      burnGwei: BigInt(d.burn),
      blockHash: d.block_hash as `0x${string}`,
      blockTime: d.block_time,
      isMintable: d.is_mintable,
      mintedBy: (d.minted_by as `0x${string}` | null) ?? null,
      mintTxHash: (d.mint_tx_hash as `0x${string}` | null) ?? null,
      mintBlock: d.mint_block,
      finalized: d.finalized,
      mintedAtTs: d.mintedAtTs,
    };
  } catch (e) {
    if (e instanceof HttpError && e.status === 404) {
      return null;
    }
    throw e;
  }
}

/**
 * POST /api/v1/build/mint  body={tick, blk}
 *
 * 我们当前理解: 此接口用于通知 indexer 立即扫该区块, 加速 minted_by 字段更新.
 * 失败不应阻塞 mint 主流程 — 即使不调, indexer 自己最终也会扫到.
 */
export async function triggerMintBuild(blk: number | bigint): Promise<void> {
  const url = `${config.edmtApiBase}/api/v1/build/mint`;
  await fetchJson<unknown>(
    url,
    {
      method: "POST",
      headers: {
        ...COMMON_HEADERS,
        "content-type": "application/json",
      },
      body: JSON.stringify({ tick: "enat", blk: Number(blk) }),
    },
    2,
  );
}
