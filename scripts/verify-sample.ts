import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import * as XLSX from "xlsx";
import {
  createOutputWorkbook,
  filterParsedWorkbook,
  parseWorkbookData,
} from "../src/workbook.ts";
import type { RosterPerson } from "../src/types.ts";

function asArrayBuffer(buffer: Buffer): ArrayBuffer {
  return buffer.buffer.slice(
    buffer.byteOffset,
    buffer.byteOffset + buffer.byteLength,
  ) as ArrayBuffer;
}

function person(cardNumber: string, name: string, unit: string): RosterPerson {
  return {
    id: cardNumber,
    cardNumber,
    name,
    unit,
    updatedAt: new Date().toISOString(),
  };
}

const samplePath = path.resolve(process.cwd(), "..", "北区餐厅.xls");
const sampleBytes = await readFile(samplePath);
const parsed = parseWorkbookData(asArrayBuffer(sampleBytes), "北区餐厅.xls");
const result = filterParsedWorkbook(parsed, [
  person("2015A190002", "孙承豪", "测试单位甲"),
  person("4072B060169", "赵思皓", "测试单位乙"),
]);

if (parsed.groups.length !== 6) {
  throw new Error(`样表 POS 分组数量异常：${parsed.groups.length}`);
}

if (parsed.sourceTransactionCount !== 861) {
  throw new Error(`样表刷卡记录数量异常：${parsed.sourceTransactionCount}`);
}

if (result.stats.matchedCardCount !== 2) {
  throw new Error(`样表匹配人数异常：${result.stats.matchedCardCount}`);
}

if (result.stats.matchedTransactionCount < 2) {
  throw new Error(
    `样表匹配刷卡记录数量异常：${result.stats.matchedTransactionCount}`,
  );
}

const totalRow = result.rows[result.rows.length - 1];
const customerDepartmentColumnIndex = result.rows[0].indexOf("客户部门");
const unitColumnIndex = customerDepartmentColumnIndex + 1;
if (
  customerDepartmentColumnIndex < 0 ||
  result.rows[0][unitColumnIndex] !== "单位"
) {
  throw new Error("筛选结果未在“客户部门”后一列生成“单位”。");
}
const detailUnits = result.rows
  .filter((row) => row[0] === "2015A190002" || row[0] === "4072B060169")
  .map((row) => row[unitColumnIndex]);
if (
  detailUnits.length < 2 ||
  detailUnits.some((unit) => unit !== "测试单位甲" && unit !== "测试单位乙")
) {
  throw new Error("刷卡明细未正确带出固定名单单位。");
}
if (totalRow.slice(7).some((value) => value !== null)) {
  throw new Error("总计行包含操作金额和操作次数以外的信息。");
}

const outputWorkbook = createOutputWorkbook(result);
const verificationOutputPath = process.env.VERIFY_OUTPUT_PATH;
if (verificationOutputPath) {
  const verificationBytes = XLSX.write(outputWorkbook, {
    type: "array",
    bookType: "xlsx",
    compression: true,
  });
  await writeFile(verificationOutputPath, new Uint8Array(verificationBytes));
}
const outputBytes = XLSX.write(outputWorkbook, {
  type: "array",
  bookType: "xlsx",
});
const reopened = XLSX.read(outputBytes, { type: "array" });

if (
  reopened.SheetNames.length !== 2 ||
  !reopened.SheetNames.includes("测试单位甲") ||
  !reopened.SheetNames.includes("测试单位乙")
) {
  throw new Error("导出结果未按单位拆分工作表。");
}

console.log(
  JSON.stringify(
    {
      source: {
        sheet: parsed.sourceSheetName,
        posGroups: parsed.groups.length,
        transactions: parsed.sourceTransactionCount,
      },
      filtered: result.stats,
      outputSheets: reopened.SheetNames,
    },
    null,
    2,
  ),
);
