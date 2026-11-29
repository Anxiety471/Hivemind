import { describe, expect, it } from "vitest";
import { detectLanguageDrift, measureCjkShare, visibleProse } from "./language-drift.js";

const drifted =
  "已核实——重命名已生效，v22 现在是最终版本。\n\n**文件夹**\n- `1mTxTH5Ypmj` 现在是名为 “Progress Report” 的文件夹";

describe("visibleProse", () => {
  it("drops fenced code, inline code, URLs and link targets", () => {
    const prose = visibleProse(
      "See [总结](https://example.com/报告) and `文件.md`.\n```ts\nconst 名字 = 1;\n```\nhttps://example.com/路径 done",
    );
    expect(prose).not.toContain("名字");
    expect(prose).not.toContain("文件.md");
    expect(prose).not.toContain("example.com");
    expect(prose).toContain("总结");
  });
});

describe("measureCjkShare", () => {
  it("counts a mostly Chinese reply as drift-sized", () => {
    expect(measureCjkShare(drifted).cjkShare).toBeGreaterThan(0.5);
  });

  it("ignores CJK that sits only in code and links", () => {
    expect(
      measureCjkShare("Use `名字配置` in https://example.com/报告 for the report.").cjkUnits,
    ).toBe(0);
  });
});

describe("detectLanguageDrift", () => {
  const english = "Please rename the folder and confirm the final version.";

  it("flags a mostly Chinese reply to an English message", () => {
    expect(detectLanguageDrift(drifted, english)).toMatchObject({ cjkUnits: expect.any(Number) });
  });

  it("allows an English reply that names a Chinese person or quotes a Chinese term", () => {
    const reply = "The report is by 张伟 and is stored in the 项目 folder; the file is ready.";
    expect(detectLanguageDrift(reply, english)).toBeUndefined();
  });

  it("allows a Chinese term inside backticks or a code fence in an English reply", () => {
    const reply =
      'Renamed the file to `最终版本.md` and the config key is:\n```json\n{ "名称": "报告", "状态": "完成" }\n```\nAll done, the folder is now final.';
    expect(detectLanguageDrift(reply, english)).toBeUndefined();
  });

  it("allows a Chinese reply when the user wrote Chinese", () => {
    expect(detectLanguageDrift(drifted, "文件夹的名字改成最终版本了吗？")).toBeUndefined();
  });

  it("allows a reply in Japanese or Korean when the user wrote in that language", () => {
    const japanese = "これは最終版です。フォルダ名を変更しました。確認をお願いします。";
    expect(detectLanguageDrift(japanese, "フォルダの名前を変えましたか？")).toBeUndefined();
    expect(detectLanguageDrift(japanese, "Did you rename the folder?")).toBeDefined();
    expect(detectLanguageDrift(drifted, "폴더 이름을 바꿨나요?")).toBeUndefined();
  });

  it("treats an unknown user language as no drift", () => {
    expect(detectLanguageDrift(drifted, undefined)).toBeUndefined();
    expect(detectLanguageDrift(drifted, "  👍 123 ")).toBeUndefined();
  });

  it("does not flag a short Chinese term in an English reply", () => {
    expect(detectLanguageDrift("Done. The folder is 最终版本 now.", english)).toBeUndefined();
  });
});
