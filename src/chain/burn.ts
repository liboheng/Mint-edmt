import { rpcPool } from "./rpc";

/**
 * 从 ETH RPC 直接计算区块 burn (gwei).
 * 远快于查 edmt.io API, 用于扫描时的低 burn 快速预筛.
 *
 * 公式 (来自 edmt.io 协议规范):
 *   burn(gwei) = floor(baseFeePerGas_wei × gasUsed / 1e9)
 *
 * 返回 null 表示该区块在 EIP-1559 之前 (无 baseFeePerGas).
 */
export async function fetchBlockBurnGwei(blk: number): Promise<bigint | null> {
  return rpcPool.withRpc(async (c) => {
    const block = await c.getBlock({
      blockNumber: BigInt(blk),
      includeTransactions: false,
    });
    if (!block.baseFeePerGas) return null;
    return (block.baseFeePerGas * block.gasUsed) / 1_000_000_000n;
  });
}
