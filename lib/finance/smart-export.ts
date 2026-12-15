/**
 * Finance Smart Center export — pure string builders + browser download.
 * CSV (UTF-8 BOM for Excel), TSV and Excel-compatible .xls (HTML table).
 * Print/PDF is handled by the UI via window.print() with print CSS.
 * Amounts stay integer minor units (TWD) so spreadsheets can sum them;
 * unknown values export as 資料不足， never as a fabricated 0.
 */
import { PAYMENT_METHOD_LABEL } from "@/lib/commerce/domain";
import {
  EXPENSE_CATEGORY_LABEL,
  EXPENSE_PAYMENT_METHOD_LABEL,
  FINANCE_INCOME_KIND_LABEL,
  type Expense,
} from "./domain";
import type {
  SmartDailyRow,
  SmartIncomeRow,
  SmartMonthlyRow,
} from "./smart-metrics";

export type SmartExportCell = string | number | null;
export type SmartExportTable = {
  title: string;
  headers: string[];
  rows: SmartExportCell[][];
  /** Basis / completeness notes printed above the table. */
  notes?: string[];
};

const UNKNOWN = "資料不足";

function cellText(cell: SmartExportCell): string {
  if (cell === null || cell === undefined) return UNKNOWN;
  return String(cell);
}

/** Neutralise spreadsheet formula injection in text cells. */
function guardFormula(text: string): string {
  return /^[=+\-@\t\r]/.test(text) && !/^-\d/.test(text) ? `'${text}` : text;
}

function csvCell(cell: SmartExportCell): string {
  const text = guardFormula(cellText(cell));
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function buildSmartCsv(table: SmartExportTable): string {
  const lines: string[] = [];
  lines.push(csvCell(table.title));
  for (const note of table.notes ?? []) lines.push(csvCell(note));
  lines.push(table.headers.map(csvCell).join(","));
  for (const row of table.rows) lines.push(row.map(csvCell).join(","));
  return `﻿${lines.join("\r\n")}\r\n`;
}

function tsvCell(cell: SmartExportCell): string {
  return guardFormula(cellText(cell)).replace(/[\t\r\n]+/g, " ");
}

export function buildSmartTsv(table: SmartExportTable): string {
  const lines: string[] = [tsvCell(table.title)];
  for (const note of table.notes ?? []) lines.push(tsvCell(note));
  lines.push(table.headers.map(tsvCell).join("\t"));
  for (const row of table.rows) lines.push(row.map(tsvCell).join("\t"));
  return `﻿${lines.join("\r\n")}\r\n`;
}

function htmlEscape(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** Excel-compatible .xls (HTML table workbook Excel opens natively). */
export function buildSmartExcelHtml(table: SmartExportTable): string {
  const notes = (table.notes ?? [])
    .map((note) => `<tr><td colspan="${table.headers.length}">${htmlEscape(note)}</td></tr>`)
    .join("");
  const head = table.headers.map((h) => `<th>${htmlEscape(h)}</th>`).join("");
  const body = table.rows
    .map(
      (row) =>
        `<tr>${row
          .map((cell) =>
            typeof cell === "number"
              ? `<td style="mso-number-format:'0'">${cell}</td>`
              : `<td>${htmlEscape(guardFormula(cellText(cell)))}</td>`,
          )
          .join("")}</tr>`,
    )
    .join("");
  return [
    `<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel">`,
    `<head><meta charset="utf-8"><title>${htmlEscape(table.title)}</title></head><body>`,
    `<table border="1"><tr><td colspan="${table.headers.length}"><b>${htmlEscape(table.title)}</b></td></tr>`,
    notes,
    `<tr>${head}</tr>${body}</table></body></html>`,
  ].join("");
}

export function smartExportFilename(title: string, ext: "csv" | "tsv" | "xls"): string {
  const safe = title.replace(/[\\/:*?"<>|\s]+/g, "-").replace(/^-+|-+$/g, "") || "finance";
  return `${safe}.${ext}`;
}

/** Browser-only download; no-op (returns false) outside the browser. */
export function downloadSmartExport(
  table: SmartExportTable,
  format: "csv" | "tsv" | "xls",
): boolean {
  if (typeof window === "undefined" || typeof document === "undefined") return false;
  const content =
    format === "csv"
      ? buildSmartCsv(table)
      : format === "tsv"
        ? buildSmartTsv(table)
        : buildSmartExcelHtml(table);
  const type =
    format === "xls"
      ? "application/vnd.ms-excel;charset=utf-8"
      : "text/plain;charset=utf-8";
  const url = URL.createObjectURL(new Blob([content], { type }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = smartExportFilename(table.title, format);
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
  return true;
}

export function printSmartPage(): boolean {
  if (typeof window === "undefined") return false;
  window.print();
  return true;
}

/* ------------------------------------------------------------------ */
/* Table builders                                                      */
/* ------------------------------------------------------------------ */

export function incomeExportTable(
  rows: SmartIncomeRow[],
  rangeLabel: string,
  notes: string[] = [],
): SmartExportTable {
  return {
    title: `收入明細 ${rangeLabel}`,
    notes: [
      "金額單位：新台幣元（整數）。實際收款為外部付款（現金/刷卡/轉帳/其他），儲值/套票抵用不計收款。",
      ...notes,
    ],
    headers: [
      "日期",
      "交易編號",
      "狀態",
      "客戶",
      "內容",
      "收入類型",
      "服務價值",
      "折扣",
      "套票抵用",
      "儲值抵用",
      "實際收款",
      "付款方式",
      "經手人",
    ],
    rows: rows.map((row) => [
      row.ymd,
      row.transaction.transactionNumber,
      row.transaction.status === "COMPLETED" ? "已完成" : "已作廢",
      row.customerName,
      row.content,
      FINANCE_INCOME_KIND_LABEL[row.incomeKind],
      row.serviceValueMinor,
      row.discountMinor,
      row.packageOffsetMinor,
      row.storedValueOffsetMinor,
      row.collectedMinor,
      row.paymentMethods.map((m) => PAYMENT_METHOD_LABEL[m]).join("、") || "無需付款",
      row.staffName,
    ]),
  };
}

export function expenseExportTable(
  rows: Expense[],
  rangeLabel: string,
  notes: string[] = [],
): SmartExportTable {
  return {
    title: `支出明細 ${rangeLabel}`,
    notes: ["金額單位：新台幣元（整數）。日期為支出日期（expense_date）。", ...notes],
    headers: ["日期", "分類", "項目", "金額", "付款方式", "廠商/供應商", "備註", "憑證連結", "建立人"],
    rows: rows.map((row) => [
      row.expenseDate,
      EXPENSE_CATEGORY_LABEL[row.category],
      row.name,
      row.amountMinor,
      row.paymentMethod ? EXPENSE_PAYMENT_METHOD_LABEL[row.paymentMethod] : "未設定",
      row.vendor || "",
      row.note || "",
      row.receiptUrl ?? "",
      row.createdByStaffId,
    ]),
  };
}

export function dailyExportTable(
  rows: SmartDailyRow[],
  rangeLabel: string,
  notes: string[] = [],
): SmartExportTable {
  return {
    title: `逐日收支 ${rangeLabel}`,
    notes: [
      "淨實收 = 毛收款 − 當日退款扣減；營運現金差額 = 淨實收 − 當日支出（非淨利）。",
      ...notes,
    ],
    headers: ["日期", "毛收款", "退款扣減", "淨實收", "支出", "營運現金差額", "交易筆數"],
    rows: rows.map((row) => [
      row.ymd,
      row.grossMinor,
      row.refundMinor,
      row.netMinor,
      row.expenseMinor,
      row.cashDeltaMinor,
      row.transactionCount,
    ]),
  };
}

export function monthlyExportTable(
  rows: SmartMonthlyRow[],
  year: number,
  notes: string[] = [],
): SmartExportTable {
  return {
    title: `${year} 年度月報彙總`,
    notes: [
      "由已載入交易即時計算；封存快照以財務設定封存紀錄為準。未知段落顯示資料不足，不以 0 代替。",
      ...notes,
    ],
    headers: ["月份", "毛收款", "退款扣減", "淨實收", "支出", "營運現金差額", "已實現收入", "交易筆數"],
    rows: rows.map((row) => [
      row.label,
      row.grossMinor,
      row.refundMinor,
      row.netMinor,
      row.expenseMinor,
      row.cashDeltaMinor,
      row.realizedMinor,
      row.transactionCount,
    ]),
  };
}

export function summaryExportTable(
  title: string,
  entries: Array<{ label: string; valueMinor: number | null; note?: string }>,
  notes: string[] = [],
): SmartExportTable {
  return {
    title,
    notes,
    headers: ["項目", "金額（NT$）", "口徑說明"],
    rows: entries.map((row) => [row.label, row.valueMinor, row.note ?? ""]),
  };
}
