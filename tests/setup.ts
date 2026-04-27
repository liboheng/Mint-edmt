// Bun test preload (由 bunfig.toml 配置). 在任何被测模块 import 之前
// 注入测试占位 env, 让 src/config.ts 能通过校验.
process.env.PRIVATE_KEY ??=
  "0x1111111111111111111111111111111111111111111111111111111111111111";
process.env.LOG_LEVEL ??= "error";
