import { logger } from "../logger";
import { rpcPool } from "./rpc";
import { walletAddress } from "./wallet";

const log = logger("nonce");

let cachedNonce: number | null = null;
let inFlight: Promise<void> = Promise.resolve();

/**
 * 启动时从 RPC 拉一次 pending nonce.
 *
 * 之后我们本地维护, 不再每笔交易都查 RPC — 公共 RPC 池里 mempool 不同步,
 * 连续查会拿到同一个旧值, 导致同 nonce 冲突.
 */
export async function initNonce(): Promise<void> {
  const n = await rpcPool.withRpc((c) =>
    c.getTransactionCount({ address: walletAddress, blockTag: "pending" }),
  );
  cachedNonce = n;
  log.info(`nonce 初始化 = ${n}`);
}

/**
 * 取下一个 nonce 并自增. 必须先 initNonce. 串行化防并发.
 */
export async function nextNonce(): Promise<number> {
  let captured = -1;
  inFlight = inFlight.then(async () => {
    if (cachedNonce === null) {
      throw new Error("nonce 未初始化, 先调用 initNonce()");
    }
    captured = cachedNonce;
    cachedNonce += 1;
  });
  await inFlight;
  return captured;
}

/**
 * 从 RPC 重新同步 nonce (在 nonce too low / replacement underpriced 等错误后调).
 */
export async function resyncNonce(reason: string): Promise<void> {
  inFlight = inFlight.then(async () => {
    const n = await rpcPool.withRpc((c) =>
      c.getTransactionCount({ address: walletAddress, blockTag: "pending" }),
    );
    cachedNonce = n;
    log.warn(`nonce 重新同步 = ${n} (原因: ${reason})`);
  });
  await inFlight;
}

/**
 * 某笔交易广播失败要把"已自增"的 nonce 让回去.
 * 仅在确定网络层未接收时调.
 */
export async function rollbackNonce(n: number): Promise<void> {
  inFlight = inFlight.then(async () => {
    if (cachedNonce !== null && cachedNonce === n + 1) {
      cachedNonce = n;
      log.warn(`nonce 回滚 → ${n}`);
    }
  });
  await inFlight;
}
