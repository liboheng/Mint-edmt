/**
 * 公用 ETH 主网 RPC 列表 (轮换 + 失败 fallback).
 *
 * 注意: 这些是公共端点, 都有 rate limit, 都不保证稳定. 如需更高 SLA
 * 请把自有 endpoint 写进 .env 的 RPC_URLS.
 */
export const DEFAULT_PUBLIC_RPCS: readonly string[] = Object.freeze([
  "https://eth.llamarpc.com",
  "https://cloudflare-eth.com",
  "https://rpc.ankr.com/eth",
  "https://ethereum-rpc.publicnode.com",
  "https://1rpc.io/eth",
  "https://eth.drpc.org",
]);

/**
 * EIP-1559 (London) 激活区块. < 此值的区块不烧 ETH, 不可 mint.
 */
export const EIP1559_LONDON_BLOCK = 12_965_000n;

/**
 * 已知历史高 burn 区块时段 (B1 优先扫描策略).
 *
 * ⚠️ 这些区块号边界是基于"主网 12s/block + 已知事件日期"的粗略估算,
 *    不保证精确, 真跑起来后会按实际 burn 数据自动迭代缩窄.
 *
 * 排序: 数组顺序就是 Scanner 的扫描优先级 (越靠前越先扫).
 * 倒序的意思是每个 range 内部从 end → start 扫.
 */
export const HIGH_BURN_RANGES: readonly {
  name: string;
  start: bigint;
  end: bigint;
}[] = Object.freeze([
  // 2021-08-30 BAYC mint + ape NFT 高峰
  { name: "2021-08 NFT 牛市起", start: 12_990_000n, end: 13_300_000n },
  // 2021-09 ~ 12 NFT 牛市持续, 各种 PFP mint
  { name: "2021-Q4 NFT 牛市", start: 13_300_000n, end: 13_900_000n },
  // 2022-05 LUNA / UST 崩盘
  { name: "2022-05 LUNA 崩盘", start: 14_700_000n, end: 14_850_000n },
  // 2022-06 Celsius / 3AC
  { name: "2022-06 Celsius 3AC", start: 14_900_000n, end: 15_100_000n },
  // 2022-09-15 The Merge, gas 大波动
  { name: "2022-09 The Merge", start: 15_500_000n, end: 15_600_000n },
  // 2022-11-08~14 FTX 崩盘
  { name: "2022-11 FTX 崩盘", start: 15_950_000n, end: 16_050_000n },
  // 2023-03-10~13 SVB / USDC 脱锚
  { name: "2023-03 SVB USDC 脱锚", start: 16_800_000n, end: 16_900_000n },
  // 2023-04-12 Shanghai 升级 + 后续 memecoin 季 (PEPE)
  { name: "2023-04 Shanghai + memecoin", start: 17_000_000n, end: 17_500_000n },
  // 2023-10 ~ 11 BTC ETF 预期 + 各类 inscription 热潮
  { name: "2023-10~11 ETF 预期", start: 18_300_000n, end: 18_700_000n },
  // 2024-03 现货 ETF 通过后高活跃
  { name: "2024-03 ETF 通过后", start: 19_300_000n, end: 19_700_000n },
] as const);

/**
 * mint 交易 gas limit. 样例实测 23,600, 留 buffer 设 35,000.
 */
export const MINT_GAS_LIMIT = 35_000n;

/**
 * eDMT 协议常量. 不要乱改 — 必须和样例 calldata 字节级一致.
 *
 * 样例 calldata (hex):
 *   0x646174613a2c7b2270223a2265646d74222c226f70223a22656d742d6d696e74222c227469636b223a22656e6174222c22626c6b223a223137383833333238227d
 * 解码:
 *   data:,{"p":"edmt","op":"emt-mint","tick":"enat","blk":"17883328"}
 */
export const EDMT_PROTOCOL_PREFIX = "data:,";
export const EDMT_P = "edmt";
export const EDMT_OP = "emt-mint";
export const EDMT_TICK = "enat";
