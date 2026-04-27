import { createPublicClient, http } from "viem";
import type { PublicClient } from "viem";
import { mainnet } from "viem/chains";
import { config } from "../config";
import { logger } from "../logger";

const log = logger("rpc");

/**
 * RPC 轮换池 (round-robin + failover).
 *
 * 每次 withRpc 调用:
 *   - 从下一个 idx 开始 (负载均衡, 防单点 rate-limit / IP 封禁)
 *   - 当前 RPC 失败 → 自动 fallback 到下一个 → 全失败抛错
 *   - currentIdx 每次调用都自增, 即使成功也换下一个
 */
export class RpcPool {
  private readonly clients: { url: string; client: PublicClient }[];
  private currentIdx = 0;

  constructor(urls: readonly string[]) {
    if (urls.length === 0) throw new Error("RpcPool 至少需要 1 个 URL");
    this.clients = urls.map((url) => ({
      url,
      client: createPublicClient({
        chain: mainnet,
        transport: http(url, {
          timeout: 8_000,
          retryCount: 0,
        }),
      }),
    }));
  }

  async withRpc<T>(fn: (client: PublicClient) => Promise<T>): Promise<T> {
    const n = this.clients.length;
    const startIdx = this.currentIdx;
    this.currentIdx = (this.currentIdx + 1) % n;

    let lastErr: unknown;
    for (let i = 0; i < n; i++) {
      const idx = (startIdx + i) % n;
      const entry = this.clients[idx]!;
      try {
        return await fn(entry.client);
      } catch (e) {
        lastErr = e;
        const msg = String(e).slice(0, 120);
        log.debug(`RPC 失败 ${redactUrl(entry.url)}: ${msg}`);
      }
    }
    throw new Error(
      `全部 ${n} 个 RPC 都失败. 最后错误: ${String(lastErr).slice(0, 200)}`,
    );
  }

  current(): { url: string; client: PublicClient } {
    return this.clients[this.currentIdx]!;
  }

  urls(): string[] {
    return this.clients.map((c) => redactUrl(c.url));
  }
}

/**
 * 隐藏 RPC URL 末尾的 API key (Alchemy / Infura 等). 防日志泄漏.
 */
function redactUrl(url: string): string {
  return url.replace(/\/v[23]\/[A-Za-z0-9_-]{10,}/g, "/v_/***");
}

export const rpcPool = new RpcPool(config.rpcUrls);
