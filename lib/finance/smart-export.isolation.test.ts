import { describe, expect, it } from "vitest";
import {
  buildSmartCsv,
  buildSmartExcelHtml,
  buildSmartTsv,
  dailyExportTable,
  smartExportFilename,
  type SmartExportTable,
} from "./smart-export";

const table: SmartExportTable = {
  title: "收入明細 2026-12",
  notes: ["口徑說明"],
  headers: ["日期", "客戶", "金額"],
  rows: [
    ["2026-12-10", '王"小,明', 2000],
    ["2026-12-11", "=SUM(A1:A2)", null],
    ["2026-12-12", "負數退款", -500],
  ],
};

describe("smart export", () => {
  it("CSV has BOM, quoting, formula guard and 資料不足 for null", () => {
    const csv = buildSmartCsv(table);
    expect(csv.startsWith("﻿")).toBe(true);
    expect(csv).toContain('"王""小,明"');
    expect(csv).toContain("'=SUM(A1:A2)");
    expect(csv).toContain("資料不足");
    expect(csv).toContain("-500");
  });

  it("TSV is Excel-paste compatible without tabs inside cells", () => {
    const tsv = buildSmartTsv({
      title: "t",
      headers: ["a", "b"],
      rows: [["x\ty", 1]],
    });
    expect(tsv).toContain("x y\t1");
  });

  it("Excel HTML escapes markup and keeps numbers numeric", () => {
    const html = buildSmartExcelHtml({
      title: "<script>",
      headers: ["金額"],
      rows: [[1234], ["<b>"]],
    });
    expect(html).toContain("&lt;script&gt;");
    expect(html).toContain(">1234</td>");
    expect(html).toContain("&lt;b&gt;");
  });

  it("daily table keeps unknown segments as null cells", () => {
    const daily = dailyExportTable(
      [
        {
          ymd: "2026-12-10",
          grossMinor: 2000,
          refundMinor: null,
          netMinor: null,
          expenseMinor: null,
          cashDeltaMinor: null,
          transactionCount: 1,
        },
      ],
      "2026-12",
    );
    expect(daily.rows[0]).toEqual(["2026-12-10", 2000, null, null, null, null, 1]);
    expect(buildSmartCsv(daily)).toContain("資料不足");
  });

  it("filename is filesystem-safe", () => {
    expect(smartExportFilename("收入 明細/2026", "csv")).toBe("收入-明細-2026.csv");
  });
});
