import { inflateRawSync } from "node:zlib";

import { describe, expect, it } from "vitest";

import { buildXlsx, crc32, rupeesNum, sheetName } from "@/lib/xlsx";

/** Reads a stored (uncompressed) zip into name -> text. */
function unzip(bytes: Uint8Array): Map<string, string> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out = new Map<string, string>();
  let at = 0;
  while (view.getUint32(at, true) === 0x04034b50) {
    const method = view.getUint16(at + 8, true);
    const size = view.getUint32(at + 18, true);
    const nameLen = view.getUint16(at + 26, true);
    const extra = view.getUint16(at + 28, true);
    const name = new TextDecoder().decode(bytes.subarray(at + 30, at + 30 + nameLen));
    const start = at + 30 + nameLen + extra;
    const data = bytes.subarray(start, start + size);
    out.set(name, new TextDecoder().decode(method === 8 ? inflateRawSync(data) : data));
    at = start + size;
  }
  return out;
}

describe("xlsx writer", () => {
  it("computes the standard CRC-32", () => {
    expect(crc32(new TextEncoder().encode("123456789"))).toBe(0xcbf43926);
  });

  it("writes a workbook with one part per sheet and the core parts", () => {
    const files = unzip(
      buildXlsx([
        { name: "Summary", header: ["A", "B"], rows: [["x", 1]] },
        { name: "Second", rows: [[2.5, null, "y"]] },
      ]),
    );
    expect([...files.keys()]).toEqual(
      expect.arrayContaining([
        "[Content_Types].xml",
        "_rels/.rels",
        "xl/workbook.xml",
        "xl/_rels/workbook.xml.rels",
        "xl/styles.xml",
        "xl/worksheets/sheet1.xml",
        "xl/worksheets/sheet2.xml",
      ]),
    );
    expect(files.get("xl/workbook.xml")).toContain('name="Summary"');
    const s1 = files.get("xl/worksheets/sheet1.xml")!;
    expect(s1).toContain('<c r="A1" t="inlineStr" s="1">');
    expect(s1).toContain('<c r="B2"><v>1</v></c>');
    expect(s1).toContain('state="frozen"');
    const s2 = files.get("xl/worksheets/sheet2.xml")!;
    expect(s2).toContain('<c r="A1"><v>2.5</v></c>');
    expect(s2).toContain('<c r="C1" t="inlineStr">');
  });

  it("escapes XML and never writes a formula", () => {
    const s = unzip(buildXlsx([{ name: "S", rows: [["=HYPERLINK(\"x\")", "<b>&"]] }])).get("xl/worksheets/sheet1.xml")!;
    expect(s).not.toContain("<f>");
    expect(s).toContain("=HYPERLINK(&quot;x&quot;)");
    expect(s).toContain("&lt;b&gt;&amp;");
  });

  it("cleans and de-duplicates sheet names", () => {
    const taken = new Set<string>();
    expect(sheetName("Sales/Refunds: [all]", taken)).toBe("Sales Refunds all");
    expect(sheetName("Sales Refunds all", taken)).toBe("Sales Refunds all (2)");
    expect(sheetName("x".repeat(40), taken)).toHaveLength(31);
  });

  it("turns paise into rupees", () => {
    expect(rupeesNum(129900)).toBe(1299);
    expect(rupeesNum(5)).toBe(0.05);
  });
});
