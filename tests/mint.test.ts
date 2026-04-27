import { describe, expect, test } from "bun:test";
// 直接 import 纯函数文件, 不触发 config.ts 的 env 校验副作用.
import { buildMintCalldata } from "../src/chain/calldata";

// 金标准: 来自 etherscan tx 0x0f881c8617974c05fc2816529c68bfe160657fa0f7cabf297cf511d13d1d65b5
// 解码后内容: data:,{"p":"edmt","op":"emt-mint","tick":"enat","blk":"17883328"}
const SAMPLE_BLK = 17883328;
const SAMPLE_HEX =
  "0x646174613a2c7b2270223a2265646d74222c226f70223a22656d742d6d696e74222c227469636b223a22656e6174222c22626c6b223a223137383833333238227d";

describe("buildMintCalldata", () => {
  test("匹配 etherscan 真实样例 (blk=17883328) 字节级", () => {
    const actual = buildMintCalldata(SAMPLE_BLK);
    expect(actual.toLowerCase()).toBe(SAMPLE_HEX.toLowerCase());
  });

  test("接受字符串 blk", () => {
    const actual = buildMintCalldata("17883328");
    expect(actual.toLowerCase()).toBe(SAMPLE_HEX.toLowerCase());
  });

  test("接受 bigint blk", () => {
    const actual = buildMintCalldata(17883328n);
    expect(actual.toLowerCase()).toBe(SAMPLE_HEX.toLowerCase());
  });

  test("data:, 前缀字节 = 0x646174613a2c", () => {
    const hex = buildMintCalldata(18399999);
    expect(hex.slice(0, 14).toLowerCase()).toBe("0x646174613a2c");
  });

  test("blk 必须带引号且字段顺序固定", () => {
    const hex = buildMintCalldata(18399999);
    const decoded = Buffer.from(hex.slice(2), "hex").toString("utf-8");
    expect(decoded).toBe(
      `data:,{"p":"edmt","op":"emt-mint","tick":"enat","blk":"18399999"}`,
    );
  });

  test("非法 blk 抛错", () => {
    expect(() => buildMintCalldata("abc")).toThrow();
    expect(() => buildMintCalldata("12.5")).toThrow();
    expect(() => buildMintCalldata("-1")).toThrow();
    expect(() => buildMintCalldata("")).toThrow();
  });
});
