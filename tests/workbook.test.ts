import assert from "node:assert/strict";
import test from "node:test";
import * as XLSX from "xlsx";
import {
  createOutputWorkbook,
  createRosterWorkbook,
  filterParsedWorkbook,
  parseWorkbookData,
} from "../src/workbook.ts";
import {
  normalizeCardNumber,
  validateRosterInput,
} from "../src/roster.ts";
import type { RosterPerson, SheetRow } from "../src/types.ts";

function toArrayBuffer(value: ArrayBuffer | Uint8Array): ArrayBuffer {
  if (value instanceof ArrayBuffer) {
    return value;
  }

  return value.buffer.slice(
    value.byteOffset,
    value.byteOffset + value.byteLength,
  ) as ArrayBuffer;
}

function createFixtureData(): ArrayBuffer {
  const rows: SheetRow[] = [
    [
      "学工号",
      "姓名",
      "操作日期",
      "操作金额",
      "管理费",
      "打折金额",
      "钱包类型",
      "交易类型",
      "身份",
      "支付方式",
      "客户部门",
      null,
      "打印标记",
    ],
    ["POS机名称", "北区餐厅包房机"],
    [
      "CARD001",
      "张三",
      new Date("2026-07-30T08:00:00+08:00"),
      15,
      0,
      0,
      "主钱包",
      "餐费支出",
      "在职工",
      "虚拟卡",
      "测试部门",
      null,
      "明细附加信息",
    ],
    [
      "CARD002",
      "李四",
      new Date("2026-07-30T08:05:00+08:00"),
      25,
      0,
      0,
      "主钱包",
      "餐费支出",
      "在职工",
      "卡余额",
      "测试部门",
      null,
      "明细附加信息",
    ],
    ["小   计", "操作金额", 40, "元", "操作次数", 2, "次"],
    ["POS机名称", "北区餐厅自助餐机3"],
    [
      "card001",
      "张三",
      new Date("2026-07-30T12:00:00+08:00"),
      18,
      0,
      0,
      "主钱包",
      "餐费支出",
      "在职工",
      "社保卡",
      "测试部门",
      null,
      "明细附加信息",
    ],
    ["小   计", "操作金额", 18, "元", "操作次数", 1, "次"],
    ["总    计", "操作金额", 58, "元", "操作次数", 3, "次"],
  ];

  const worksheet = XLSX.utils.aoa_to_sheet(rows, { cellDates: true });
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, "Sheet1");
  const output = XLSX.write(workbook, {
    type: "array",
    bookType: "xlsx",
    cellDates: true,
  });
  return toArrayBuffer(output);
}

function person(
  cardNumber: string,
  name: string,
  unit = "",
): RosterPerson {
  return {
    id: cardNumber,
    cardNumber,
    name,
    unit,
    updatedAt: "2026-07-30T00:00:00.000Z",
  };
}

test("卡号标准化会去除空格并统一大小写", () => {
  assert.equal(normalizeCardNumber("  card 001　"), "CARD001");
  assert.equal(normalizeCardNumber("２０２６ａ００１"), "2026A001");
});

test("固定名单会标准化单位中的首尾和连续空格", () => {
  const result = validateRosterInput(
    {
      cardNumber: "CARD003",
      name: "王五",
      unit: "  第一　测试   单位  ",
    },
    [],
  );

  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.unit, "第一 测试 单位");
  }
});

test("固定名单中的单位不能为空", () => {
  const result = validateRosterInput(
    { cardNumber: "CARD003", name: "王五", unit: "　 " },
    [],
  );

  assert.deepEqual(result, { ok: false, message: "请输入单位。" });
});

test("固定名单禁止重复卡号", () => {
  const roster = [person("CARD001", "张三")];
  const result = validateRosterInput(
    { cardNumber: " card001 ", name: "另一人", unit: "测试单位" },
    roster,
  );

  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.match(result.message, /不能重复添加/);
  }
});

test("筛选结果按 POS 分组保留名称行并重新计算小计和总计", () => {
  const parsed = parseWorkbookData(createFixtureData(), "测试明细.xlsx");
  const result = filterParsedWorkbook(parsed, [
    person("CARD001", "张三", "第一测试单位"),
  ]);

  assert.equal(parsed.groups.length, 2);
  assert.equal(parsed.sourceTransactionCount, 3);
  assert.deepEqual(result.stats, {
    matchedCardCount: 1,
    matchedTransactionCount: 2,
    matchedPosCount: 2,
    totalAmount: 33,
  });
  assert.equal(result.unitResults.length, 1);
  assert.equal(result.unitResults[0].unit, "第一测试单位");
  assert.deepEqual(result.unitResults[0].stats, result.stats);
  const customerDepartmentColumnIndex =
    result.rows[0].indexOf("客户部门");
  const unitColumnIndex = customerDepartmentColumnIndex + 1;
  assert.equal(result.rows.length, 8);
  assert.equal(result.rows[0][unitColumnIndex], "单位");
  assert.equal(result.rows[0][unitColumnIndex + 2], "打印标记");
  assert.equal(result.rows[1][0], "POS机名称");
  assert.equal(result.rows[1][unitColumnIndex], null);
  assert.equal(result.rows[2][0], "CARD001");
  assert.equal(result.rows[2][unitColumnIndex], "第一测试单位");
  assert.equal(
    result.rows[2][unitColumnIndex + 2],
    "明细附加信息",
  );
  assert.equal(result.rows[3][2], 15);
  assert.equal(result.rows[3][5], 1);
  assert.equal(result.rows[3].at(-1), null);
  assert.ok(result.rows[3].slice(7).every((value) => value === null));
  assert.equal(result.rows[4][0], "POS机名称");
  assert.equal(normalizeCardNumber(result.rows[5][0]), "CARD001");
  assert.equal(result.rows[5][unitColumnIndex], "第一测试单位");
  assert.equal(result.rows[6][2], 18);
  assert.equal(result.rows[6][5], 1);
  assert.equal(result.rows[7][2], 33);
  assert.equal(result.rows[7][5], 2);
  assert.equal(result.rows[7][unitColumnIndex], null);
  assert.ok(result.rows[7].slice(7).every((value) => value === null));
});

test("没有匹配记录时只返回表头且不生成未匹配名单", () => {
  const parsed = parseWorkbookData(createFixtureData(), "测试明细.xlsx");
  const result = filterParsedWorkbook(parsed, [
    person("NOTFOUND", "王五", "未匹配测试单位"),
  ]);

  assert.equal(result.stats.matchedTransactionCount, 0);
  assert.equal(result.rows.length, 1);
  assert.deepEqual(result.unitResults, []);
  const customerDepartmentColumnIndex =
    result.rows[0].indexOf("客户部门");
  assert.equal(
    result.rows[0][customerDepartmentColumnIndex + 1],
    "单位",
  );
});

test("导出工作簿按单位拆分工作表并分别重新计算汇总", () => {
  const parsed = parseWorkbookData(createFixtureData(), "测试明细.xlsx");
  const result = filterParsedWorkbook(parsed, [
    person("CARD001", "张三", "第一测试单位"),
    person("CARD002", "李四", "第二测试单位"),
  ]);
  const output = createOutputWorkbook(result);
  const bytes = XLSX.write(output, { type: "array", bookType: "xlsx" });
  const reopened = XLSX.read(toArrayBuffer(bytes), { type: "array" });

  assert.deepEqual(reopened.SheetNames, ["第一测试单位", "第二测试单位"]);
  const firstUnitRows = XLSX.utils.sheet_to_json<unknown[]>(
    reopened.Sheets["第一测试单位"],
    { header: 1, defval: null, raw: true },
  );
  const secondUnitRows = XLSX.utils.sheet_to_json<unknown[]>(
    reopened.Sheets["第二测试单位"],
    { header: 1, defval: null, raw: true },
  );
  const firstUnitTotalRow = firstUnitRows[firstUnitRows.length - 1];
  const secondUnitTotalRow = secondUnitRows[secondUnitRows.length - 1];
  const customerDepartmentColumnIndex =
    firstUnitRows[0].indexOf("客户部门");
  const unitColumnIndex = customerDepartmentColumnIndex + 1;
  assert.equal(firstUnitRows[0][unitColumnIndex], "单位");
  assert.equal(firstUnitRows[2][unitColumnIndex], "第一测试单位");
  assert.equal(
    firstUnitRows[2][unitColumnIndex + 2],
    "明细附加信息",
  );
  assert.equal(firstUnitTotalRow[0], "总    计");
  assert.equal(firstUnitTotalRow[2], 33);
  assert.equal(firstUnitTotalRow[5], 2);
  assert.ok(firstUnitTotalRow.slice(7).every((value) => value === null));

  assert.equal(secondUnitRows[2][unitColumnIndex], "第二测试单位");
  assert.equal(secondUnitTotalRow[0], "总    计");
  assert.equal(secondUnitTotalRow[2], 25);
  assert.equal(secondUnitTotalRow[5], 1);
});

test("单位名称包含 Excel 非法字符或清理后重名时会生成安全 Sheet 名", () => {
  const parsed = parseWorkbookData(createFixtureData(), "测试明细.xlsx");
  const result = filterParsedWorkbook(parsed, [
    person("CARD001", "张三", "同名/单位"),
    person("CARD002", "李四", "同名:单位"),
  ]);
  const output = createOutputWorkbook(result);

  assert.deepEqual(output.SheetNames, ["同名_单位", "同名_单位 (2)"]);
  assert.ok(output.SheetNames.every((name) => name.length <= 31));
});

test("固定名单可导出卡号、姓名和单位", () => {
  const output = createRosterWorkbook([
    person("CARD001", "张三", "第一测试单位"),
    person("CARD002", "李四", "第二测试单位"),
  ]);
  const bytes = XLSX.write(output, { type: "array", bookType: "xlsx" });
  const reopened = XLSX.read(toArrayBuffer(bytes), { type: "array" });
  const rows = XLSX.utils.sheet_to_json<unknown[]>(
    reopened.Sheets["固定名单"],
    { header: 1, defval: null, raw: true },
  );

  assert.deepEqual(reopened.SheetNames, ["固定名单"]);
  assert.deepEqual(rows, [
    ["卡号", "姓名", "单位"],
    ["CARD001", "张三", "第一测试单位"],
    ["CARD002", "李四", "第二测试单位"],
  ]);
});

test("固定名单存在空单位时禁止导出和比对", () => {
  const incompleteRoster = [person("CARD001", "张三")];
  assert.throws(
    () => createRosterWorkbook(incompleteRoster),
    /1 人未填写单位/,
  );

  const parsed = parseWorkbookData(createFixtureData(), "测试明细.xlsx");
  assert.throws(
    () => filterParsedWorkbook(parsed, incompleteRoster),
    /1 人未填写单位/,
  );
});
