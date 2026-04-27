import { stringToHex } from "viem";
import {
  EDMT_OP,
  EDMT_P,
  EDMT_PROTOCOL_PREFIX,
  EDMT_TICK,
} from "../constants";

/**
 * 构造 mint 交易的 calldata. 纯函数, 无 IO, 无 env 依赖.
 *
 * 必须严格对齐 etherscan 样例字节: blk 是字符串带引号, key 顺序固定 p/op/tick/blk.
 */
export function buildMintCalldata(blk: number | bigint | string): `0x${string}` {
  const blkStr = String(blk);
  if (!/^\d+$/.test(blkStr)) {
    throw new Error(`非法 blk: ${blkStr}`);
  }
  const json =
    `{"p":"${EDMT_P}","op":"${EDMT_OP}","tick":"${EDMT_TICK}","blk":"${blkStr}"}`;
  const text = `${EDMT_PROTOCOL_PREFIX}${json}`;
  return stringToHex(text);
}
