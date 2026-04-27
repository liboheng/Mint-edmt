# Mint-edmt

eDMT / eNAT 自动化扫历史区块 + mint 机器人,TypeScript + Bun + viem 实现。

## 这是什么

[edmt.io](https://www.edmt.io) 是基于 ETH 主网 calldata 的"协议级铭文"——每个区块的 EIP-1559 burn 量被铸造成一张 NFT (eNAT),谁的 mint 交易在该区块第一个被打包(或对历史区块第一个发起),谁就拥有那个区块的 eNAT。

本项目自动化扫描 ETH 主网历史区块,挑出 burn 满足阈值且未被 mint 的区块,自动构造交易抢 mint。

> ⚠️ **这是真金白银的链上交易工具,涉及私钥与 ETH 资产。在跑之前请务必读完整个 README,特别是"风险与边界"一节。**

## 工作原理

```
┌─────────────────────────────────────────────────────────────┐
│ Scanner (常驻 loop)                                         │
│  按 HIGH_BURN_RANGES 倒序扫每个 range, 每个 batch:          │
│    1. 32 并发 RPC 算 burn (本地 baseFee × gasUsed / 1e9)    │
│    2. 低于阈值的静默跳过 (绝大多数)                         │
│    3. 高于阈值的查 edmt.io 验证 isMintable + 未被 mint      │
│    4. 通过 → await attemptMint(blk, burn)                  │
└────────────────────────────┬────────────────────────────────┘
                             ↓ 串行 (单 in-flight 防 nonce 冲突)
┌─────────────────────────────────────────────────────────────┐
│ Minter                                                      │
│  全局保护检查 → 价值阈值 → 复查 edmt → 本地 nonce 自增      │
│  → EIP-1559 自签 → 多 RPC 轮换广播 → 异步触发 build/mint    │
└────────────────────────────┬────────────────────────────────┘
                             ↓ 异步 (1 分钟后查)
┌─────────────────────────────────────────────────────────────┐
│ Verifier (常驻 loop)                                        │
│  从 mint_history 取 status=broadcast 的记录, 查 edmt:       │
│    minted_by == 我钱包 → confirmed                         │
│    minted_by 是别人    → lost (被抢)                       │
│    超 15 分钟仍 null    → lost (大概率被同 nonce 替换)      │
└─────────────────────────────────────────────────────────────┘
```

## 安装

需要 [Bun](https://bun.sh) ≥ 1.1。

```bash
git clone https://github.com/liboheng/Mint-edmt.git
cd Mint-edmt
bun install
```

## 配置

```bash
cp .env.example .env
```

编辑 `.env`:

| 字段 | 默认 | 说明 |
|---|---|---|
| `PRIVATE_KEY` | (必填) | 钱包私钥, `0x` + 64 hex 字符 |
| `WALLET_ADDRESS` | 可选 | 启动时校验是否与私钥派生一致 |
| `MIN_BURN_GWEI` | `1000000000` | burn 至少要这么多 gwei (1e9 gwei = 1 ETH) |
| `GAS_SAFETY_MULTIPLIER` | `5` | burn 必须 ≥ multiplier × gasPrice × 35000 |
| `MAX_GAS_PRICE_GWEI` | `50` | 当前 gas > 此值整体停 |
| `MIN_WALLET_BALANCE_ETH` | `0.01` | 钱包余额 < 此值停 |
| `DAILY_GAS_BUDGET_ETH` | `0.05` | 每日 (UTC 0:00) gas 预算上限 |
| `RPC_URLS` | (内置 6 个公共 RPC) | 逗号分隔 RPC 列表, 推荐自己注册 Alchemy/Infura key |
| `SCAN_CONCURRENCY` | `8` | RPC 预筛并发数, 自有 RPC 可拉到 32+ |
| `EDMT_API_BASE` | `https://api.edmt.io` | 一般不用改 |
| `LOG_LEVEL` | `info` | `debug` / `info` / `warn` / `error` |

> 私钥放 `.env` (已被 `.gitignore` 排除), **永远不要提交**。

## 运行

```bash
bun run start          # 启动常驻
# Ctrl-C 一次优雅退出 (等当前广播确认), 二次强退
```

启动横幅会显示钱包地址、余额、当前 gas、阈值、RPC 列表(API key 自动打码)、扫描范围。

## 测试

```bash
bun test               # 字节级 calldata 测试 (与 etherscan 真实样例对齐)
bun run typecheck      # tsc --noEmit
```

## 数据库

SQLite 文件默认在 `./data/mint.db`,3 张表:

| 表 | 用途 |
|---|---|
| `blocks_cache` | 已查过的 edmt.io 区块状态缓存 |
| `mint_history` | 所有 mint 尝试 (pending / broadcast / confirmed / failed / lost) |
| `scan_progress` | 每个 range 的扫描断点, 重启续扫 |

### 常用查询

```bash
# 看各状态分布
sqlite3 data/mint.db "SELECT status, COUNT(*) FROM mint_history GROUP BY status;"

# confirmed 的 burn 分布
sqlite3 data/mint.db "
  SELECT
    CASE
      WHEN CAST(burn_gwei AS REAL) >= 5e9 THEN '5+ ETH'
      WHEN CAST(burn_gwei AS REAL) >= 3e9 THEN '3-5 ETH'
      WHEN CAST(burn_gwei AS REAL) >= 2e9 THEN '2-3 ETH'
      WHEN CAST(burn_gwei AS REAL) >= 1e9 THEN '1-2 ETH'
      ELSE '<1 ETH'
    END AS bucket,
    COUNT(*),
    printf('%.4f', SUM(CAST(burn_gwei AS REAL))/1e9) AS total_burn_eth
  FROM mint_history WHERE status='confirmed'
  GROUP BY bucket
  ORDER BY MIN(CAST(burn_gwei AS REAL)) DESC;
"

# 跳过某个 range (例如已扫完不想再跑)
sqlite3 data/mint.db "
  UPDATE scan_progress
  SET next_blk = 12989999, updated_at = strftime('%s','now') * 1000
  WHERE range_id = '2021-08 NFT 牛市起';
"

# 看今日 broadcast/confirmed 累计 gas
sqlite3 data/mint.db "
  SELECT printf('%.4f', SUM(CAST(gas_price_wei AS REAL) * 35000) / 1e18) AS today_eth
  FROM mint_history
  WHERE sent_at >= strftime('%s', 'now', 'start of day') * 1000
    AND status IN ('broadcast', 'confirmed');
"
```

## 风险与边界

**强烈建议先做这件事**: 第一次跑前把 `.env` 里 `MIN_BURN_GWEI` 设到极高(例如 `999999999999`),让所有候选都被静默跳过,**先看 5-10 分钟日志**确认扫描 / RPC / DB 写入都正常,再降到生产值。

### 已知风险

1. **二级流动性差** —— 真实市场价大约是 burn 的 **0.04%-0.1%**,不是按 burn 等价。市场成交集中在 **2 ETH 以上**;低于这个的可能挂出去也卖不掉。
2. **公共 RPC 不稳定** —— 单 RPC 高频会被 IP 封禁,本项目内置 round-robin 多 RPC 池,但 free tier 仍有上限。建议至少配 1 个自有 Alchemy/Infura key。
3. **historical mint 已被扫光大半** —— 项目方数据显示已 mint 区块占比约 9%,剩下大部分是 burn 太低不值得 mint 的。本项目的策略空间是**找 cost model 漏算的高 burn 区块**。
4. **wrap 层单 EOA 托管** —— eNAT 的 wrap 资产 (wENAT/bENAT) 由项目方单 EOA 持有,有 rug 风险。本项目只生产协议层 eNAT,不涉及 wrap。

### 不做的事

- 不抢未来区块(那需要 Flashbots bundle + builder 直连,完全不同的工程)
- 不二级市场套利
- 不自动出货

### 安全提醒

- 私钥永远不入代码 / commit
- 部署到 VPS 时严格限权 (`chmod 600 .env`)
- 跑前确认 `MAX_GAS_PRICE_GWEI` 和 `DAILY_GAS_BUDGET_ETH` 都是你能承受的值
- 看链上 nonce 是否严格递增 (本项目本地维护 nonce, 但仍建议验证)

## License

不指定,自用工具。Fork 自负风险。
