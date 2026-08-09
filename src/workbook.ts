import * as XLSX from "xlsx";
import { APP_CONFIG } from "./config.ts";
import {
  isDesktopRuntime,
  saveDesktopWorkbook,
} from "./desktop.ts";
import { normalizeCardNumber, normalizeUnit } from "./roster.ts";
import type {
  CellValue,
  FilterResult,
  ParsedWorkbook,
  PosGroup,
  RosterPerson,
  SheetRow,
  UnitFilterResult,
} from "./types.ts";

const WORKBOOK_RULES = {
  cardHeaders: new Set(["学工号", "卡号"]),
  nameHeader: "姓名",
  customerDepartmentHeader: "客户部门",
  posLabel: "POS机名称",
  subtotalLabel: "小计",
  totalLabel: "总计",
  operationAmountColumn: 3,
} as const;

function normalizeLabel(value: unknown): string {
  if (value === null || value === undefined) {
    return "";
  }

  return String(value)
    .normalize("NFKC")
    .replace(/[\s\u3000]+/g, "");
}

function sanitizeCellValue(value: unknown): CellValue {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean" ||
    value instanceof Date
  ) {
    return value;
  }

  if (value === undefined) {
    return null;
  }

  return String(value);
}

function padRow(row: unknown[], columnCount: number): SheetRow {
  return Array.from({ length: columnCount }, (_, index) =>
    sanitizeCellValue(row[index]),
  );
}

function isBlankRow(row: SheetRow): boolean {
  return row.every(
    (value) => value === null || String(value).trim().length === 0,
  );
}

function isHeaderRow(row: SheetRow): boolean {
  const first = normalizeLabel(row[0]);
  const second = normalizeLabel(row[1]);
  return WORKBOOK_RULES.cardHeaders.has(first) && second === WORKBOOK_RULES.nameHeader;
}

function getUnitColumnIndex(headerRow: SheetRow): number {
  const customerDepartmentColumnIndex = headerRow.findIndex(
    (value) =>
      normalizeLabel(value) === WORKBOOK_RULES.customerDepartmentHeader,
  );

  if (customerDepartmentColumnIndex < 0) {
    throw new Error(
      "未找到“客户部门”列，无法确定“单位”列的插入位置。",
    );
  }

  return customerDepartmentColumnIndex + 1;
}

function insertCell(
  row: SheetRow,
  columnIndex: number,
  value: CellValue,
): SheetRow {
  return [
    ...row.slice(0, columnIndex),
    value,
    ...row.slice(columnIndex),
  ];
}

function toFiniteNumber(value: CellValue): number {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : 0;
  }

  const parsed = Number(String(value ?? "").replace(/,/g, ""));
  return Number.isFinite(parsed) ? parsed : 0;
}

function finalizeGroup(groups: PosGroup[], group: PosGroup | null): void {
  if (group) {
    groups.push(group);
  }
}

function parseRows(
  rows: SheetRow[],
  sourceFileName: string,
  sourceSheetName: string,
  columnCount: number,
): ParsedWorkbook {
  const headerIndex = rows.findIndex(isHeaderRow);
  if (headerIndex < 0) {
    throw new Error("未找到“学工号/卡号、姓名”表头。");
  }

  // 单位列的位置以“客户部门”为锚点，避免模板尾部存在打印信息时被追加到最右侧。
  getUnitColumnIndex(rows[headerIndex]);

  const groups: PosGroup[] = [];
  let currentGroup: PosGroup | null = null;
  let totalRow: SheetRow | null = null;

  for (let index = headerIndex + 1; index < rows.length; index += 1) {
    const row = rows[index];
    if (isBlankRow(row)) {
      continue;
    }

    const label = normalizeLabel(row[0]);

    if (label === WORKBOOK_RULES.posLabel) {
      finalizeGroup(groups, currentGroup);
      currentGroup = {
        posRow: row,
        detailRows: [],
        subtotalRow: null,
      };
      continue;
    }

    if (label === WORKBOOK_RULES.subtotalLabel) {
      if (currentGroup) {
        currentGroup.subtotalRow = row;
        finalizeGroup(groups, currentGroup);
        currentGroup = null;
      }
      continue;
    }

    if (label === WORKBOOK_RULES.totalLabel) {
      finalizeGroup(groups, currentGroup);
      currentGroup = null;
      totalRow = row;
      continue;
    }

    if (isHeaderRow(row)) {
      continue;
    }

    if (currentGroup && normalizeCardNumber(row[0])) {
      currentGroup.detailRows.push(row);
    }
  }

  finalizeGroup(groups, currentGroup);

  if (groups.length === 0) {
    throw new Error("未找到任何“POS机名称”分组。");
  }

  const sourceTransactionCount = groups.reduce(
    (total, group) => total + group.detailRows.length,
    0,
  );

  if (sourceTransactionCount === 0) {
    throw new Error("已识别 POS 分组，但没有找到刷卡明细。");
  }

  return {
    sourceFileName,
    sourceSheetName,
    headerRow: rows[headerIndex],
    groups,
    totalRow,
    columnCount,
    sourceTransactionCount,
  };
}

export function parseWorkbookData(
  data: ArrayBuffer,
  sourceFileName: string,
): ParsedWorkbook {
  let workbook: XLSX.WorkBook;

  try {
    workbook = XLSX.read(data, {
      type: "array",
      cellDates: true,
      dense: true,
    });
  } catch (error) {
    const detail = error instanceof Error ? `：${error.message}` : "";
    throw new Error(`Excel 文件读取失败${detail}`);
  }

  const errors: string[] = [];

  for (const sheetName of workbook.SheetNames) {
    const worksheet = workbook.Sheets[sheetName];
    if (!worksheet || !worksheet["!ref"]) {
      continue;
    }

    const range = XLSX.utils.decode_range(worksheet["!ref"]);
    const columnCount = Math.max(range.e.c + 1, 11);
    const rawRows = XLSX.utils.sheet_to_json<unknown[]>(worksheet, {
      header: 1,
      defval: null,
      raw: true,
      blankrows: true,
    });
    const rows = rawRows.map((row) => padRow(row, columnCount));

    try {
      return parseRows(rows, sourceFileName, sheetName, columnCount);
    } catch (error) {
      errors.push(
        `${sheetName}：${error instanceof Error ? error.message : "结构无法识别"}`,
      );
    }
  }

  const detail = errors.length > 0 ? `（${errors.join("；")}）` : "";
  throw new Error(`没有找到符合“北区餐厅”模板的工作表${detail}`);
}

function buildSubtotalRow(
  columnCount: number,
  amount: number,
  count: number,
): SheetRow {
  // 汇总行使用全新空行，避免把原模板中的单位、打印时间等附加信息带入结果。
  const row = Array<CellValue>(columnCount).fill(null);
  row[0] = "小   计";
  row[1] = "操作金额";
  row[2] = amount;
  row[3] = "元";
  row[4] = "操作次数";
  row[5] = count;
  row[6] = "次";
  return row;
}

function buildTotalRow(
  columnCount: number,
  amount: number,
  count: number,
): SheetRow {
  const row = Array<CellValue>(columnCount).fill(null);
  row[0] = "总    计";
  row[1] = "操作金额";
  row[2] = amount;
  row[3] = "元";
  row[4] = "操作次数";
  row[5] = count;
  row[6] = "次";
  return row;
}

export function filterParsedWorkbook(
  parsed: ParsedWorkbook,
  roster: RosterPerson[],
): FilterResult {
  const peopleWithoutUnit = roster.filter(
    (person) => !normalizeUnit(person.unit),
  );
  if (peopleWithoutUnit.length > 0) {
    throw new Error(
      `固定名单中有 ${peopleWithoutUnit.length} 人未填写单位，请补齐后再比对。`,
    );
  }

  const rosterByCard = new Map(
    roster
      .map((person) => [normalizeCardNumber(person.cardNumber), person] as const)
      .filter(([cardNumber]) => Boolean(cardNumber)),
  );
  const unitColumnIndex = getUnitColumnIndex(parsed.headerRow);
  const outputColumnCount = parsed.columnCount + 1;
  const matchedCards = new Set<string>();
  const rows: SheetRow[] = [
    insertCell(parsed.headerRow, unitColumnIndex, "单位"),
  ];
  const unitAccumulators = new Map<
    string,
    {
      unit: string;
      rows: SheetRow[];
      matchedCards: Set<string>;
      matchedTransactionCount: number;
      matchedPosCount: number;
      totalAmount: number;
    }
  >();
  let matchedTransactionCount = 0;
  let matchedPosCount = 0;
  let totalAmount = 0;

  for (const group of parsed.groups) {
    const matchedRows: SheetRow[] = [];
    const matchedRowsByUnit = new Map<
      string,
      { unit: string; rows: SheetRow[]; cards: string[] }
    >();

    for (const row of group.detailRows) {
      const cardNumber = normalizeCardNumber(row[0]);
      const person = rosterByCard.get(cardNumber);
      if (!person) {
        continue;
      }

      const unit = normalizeUnit(person.unit);
      const outputRow = insertCell(row, unitColumnIndex, unit);
      matchedCards.add(cardNumber);
      matchedRows.push(outputRow);

      let unitGroup = matchedRowsByUnit.get(unit);
      if (!unitGroup) {
        unitGroup = { unit, rows: [], cards: [] };
        matchedRowsByUnit.set(unit, unitGroup);
      }
      unitGroup.rows.push(outputRow);
      unitGroup.cards.push(cardNumber);
    }

    if (matchedRows.length === 0) {
      continue;
    }

    const groupAmount = matchedRows.reduce(
      (total, row) =>
        total + toFiniteNumber(row[WORKBOOK_RULES.operationAmountColumn]),
      0,
    );

    rows.push(insertCell(group.posRow, unitColumnIndex, null));
    rows.push(...matchedRows);
    rows.push(
      buildSubtotalRow(
        outputColumnCount,
        groupAmount,
        matchedRows.length,
      ),
    );

    matchedTransactionCount += matchedRows.length;
    matchedPosCount += 1;
    totalAmount += groupAmount;

    for (const unitGroup of matchedRowsByUnit.values()) {
      let accumulator = unitAccumulators.get(unitGroup.unit);
      if (!accumulator) {
        accumulator = {
          unit: unitGroup.unit,
          rows: [[...rows[0]]],
          matchedCards: new Set<string>(),
          matchedTransactionCount: 0,
          matchedPosCount: 0,
          totalAmount: 0,
        };
        unitAccumulators.set(unitGroup.unit, accumulator);
      }

      const unitGroupAmount = unitGroup.rows.reduce(
        (total, row) =>
          total + toFiniteNumber(row[WORKBOOK_RULES.operationAmountColumn]),
        0,
      );
      for (const cardNumber of unitGroup.cards) {
        accumulator.matchedCards.add(cardNumber);
      }
      accumulator.rows.push(
        insertCell(group.posRow, unitColumnIndex, null),
        ...unitGroup.rows,
        buildSubtotalRow(
          outputColumnCount,
          unitGroupAmount,
          unitGroup.rows.length,
        ),
      );
      accumulator.matchedTransactionCount += unitGroup.rows.length;
      accumulator.matchedPosCount += 1;
      accumulator.totalAmount += unitGroupAmount;
    }
  }

  if (matchedTransactionCount > 0) {
    rows.push(
      buildTotalRow(
        outputColumnCount,
        totalAmount,
        matchedTransactionCount,
      ),
    );
  }

  const unitResults: UnitFilterResult[] = Array.from(
    unitAccumulators.values(),
    (accumulator) => {
      accumulator.rows.push(
        buildTotalRow(
          outputColumnCount,
          accumulator.totalAmount,
          accumulator.matchedTransactionCount,
        ),
      );
      return {
        unit: accumulator.unit,
        rows: accumulator.rows,
        stats: {
          matchedCardCount: accumulator.matchedCards.size,
          matchedTransactionCount: accumulator.matchedTransactionCount,
          matchedPosCount: accumulator.matchedPosCount,
          totalAmount: accumulator.totalAmount,
        },
      };
    },
  );

  return {
    rows,
    stats: {
      matchedCardCount: matchedCards.size,
      matchedTransactionCount,
      matchedPosCount,
      totalAmount,
    },
    unitResults,
  };
}

function applyOutputFormats(worksheet: XLSX.WorkSheet, rows: SheetRow[]): void {
  const sourceColumnWidths = [
    { wch: 16 },
    { wch: 14 },
    { wch: 21 },
    { wch: 12 },
    { wch: 10 },
    { wch: 12 },
    { wch: 12 },
    { wch: 14 },
    { wch: 12 },
    { wch: 12 },
    { wch: 26 },
  ];
  const columnCount = Math.max(0, ...rows.map((row) => row.length));
  const unitColumnIndex =
    rows.length > 0
      ? rows[0].findIndex((value) => normalizeLabel(value) === "单位")
      : -1;
  worksheet["!cols"] = Array.from({ length: columnCount }, (_, index) => {
    if (index === unitColumnIndex) {
      return { wch: 20 };
    }
    return sourceColumnWidths[index] ?? { wch: 12 };
  });

  for (let rowIndex = 0; rowIndex < rows.length; rowIndex += 1) {
    const firstValue = normalizeLabel(rows[rowIndex][0]);
    const dateCell = worksheet[XLSX.utils.encode_cell({ r: rowIndex, c: 2 })];
    if (
      dateCell &&
      firstValue !== WORKBOOK_RULES.subtotalLabel &&
      firstValue !== WORKBOOK_RULES.totalLabel
    ) {
      dateCell.z = "yyyy-mm-dd hh:mm:ss";
    }

    if (firstValue === WORKBOOK_RULES.subtotalLabel || firstValue === WORKBOOK_RULES.totalLabel) {
      const amountCell = worksheet[XLSX.utils.encode_cell({ r: rowIndex, c: 2 })];
      if (amountCell) {
        amountCell.z = "0.00";
      }
      continue;
    }

    const operationAmountCell =
      worksheet[XLSX.utils.encode_cell({ r: rowIndex, c: 3 })];
    if (operationAmountCell && typeof operationAmountCell.v === "number") {
      operationAmountCell.z = "0.00";
    }
  }
}

export function createOutputWorkbook(result: FilterResult): XLSX.WorkBook {
  const workbook = XLSX.utils.book_new();
  const usedSheetNames = new Set<string>();

  for (const unitResult of result.unitResults) {
    const worksheet = XLSX.utils.aoa_to_sheet(unitResult.rows, {
      cellDates: true,
      dateNF: "yyyy-mm-dd hh:mm:ss",
    });
    applyOutputFormats(worksheet, unitResult.rows);
    XLSX.utils.book_append_sheet(
      workbook,
      worksheet,
      createUniqueSheetName(unitResult.unit, usedSheetNames),
    );
  }

  // createOutputWorkbook 也用于测试；无匹配结果时保留一个仅含表头的兜底工作表。
  if (result.unitResults.length === 0) {
    const worksheet = XLSX.utils.aoa_to_sheet(result.rows, {
      cellDates: true,
      dateNF: "yyyy-mm-dd hh:mm:ss",
    });
    applyOutputFormats(worksheet, result.rows);
    XLSX.utils.book_append_sheet(
      workbook,
      worksheet,
      APP_CONFIG.outputSheetName,
    );
  }

  workbook.Props = {
    Title: "北区餐厅固定名单刷卡筛选结果",
    Subject: "按固定名单卡号筛选并按单位分表的刷卡明细",
    CreatedDate: new Date(),
  };
  return workbook;
}

function createUniqueSheetName(
  unit: string,
  usedNames: Set<string>,
): string {
  const sanitized = unit
    .replace(/[\\/?*[\]:]/g, "_")
    .replace(/[\u0000-\u001f\u007f]/g, "_")
    .replace(/^'+|'+$/g, "")
    .trim();
  const truncatedName = (sanitized || "单位")
    .slice(0, 31)
    .replace(/^'+|'+$/g, "")
    .trim();
  const baseName = truncatedName || "单位";
  let candidate = baseName;
  let duplicateIndex = 2;

  while (usedNames.has(candidate.toLocaleLowerCase("zh-CN"))) {
    const suffix = ` (${duplicateIndex})`;
    candidate = `${baseName.slice(0, 31 - suffix.length)}${suffix}`;
    duplicateIndex += 1;
  }

  usedNames.add(candidate.toLocaleLowerCase("zh-CN"));
  return candidate;
}

export function createRosterWorkbook(roster: RosterPerson[]): XLSX.WorkBook {
  if (roster.length === 0) {
    throw new Error("固定名单为空，无法导出。");
  }

  const peopleWithoutUnit = roster.filter(
    (person) => !normalizeUnit(person.unit),
  );
  if (peopleWithoutUnit.length > 0) {
    throw new Error(
      `固定名单中有 ${peopleWithoutUnit.length} 人未填写单位，请补齐后再导出。`,
    );
  }

  const rows: SheetRow[] = [
    ["卡号", "姓名", "单位"],
    ...roster.map((person) => [
      normalizeCardNumber(person.cardNumber),
      person.name,
      normalizeUnit(person.unit),
    ]),
  ];
  const worksheet = XLSX.utils.aoa_to_sheet(rows);
  worksheet["!cols"] = [{ wch: 18 }, { wch: 14 }, { wch: 24 }];
  worksheet["!autofilter"] = {
    ref: `A1:C${rows.length}`,
  };

  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    workbook,
    worksheet,
    APP_CONFIG.rosterOutputSheetName,
  );
  workbook.Props = {
    Title: "北区餐厅固定名单",
    Subject: "固定名单卡号、姓名和单位",
    CreatedDate: new Date(),
  };
  return workbook;
}

function createOutputFileName(sourceFileName: string): string {
  const sourceBaseName =
    sourceFileName.replace(/\.(xlsx|xls)$/i, "").trim() || "刷卡明细";
  const date = new Intl.DateTimeFormat("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  })
    .format(new Date())
    .replace(/\//g, "");
  const safeBaseName = sourceBaseName.replace(/[\\/:*?"<>|]/g, "_");
  return `${safeBaseName}_固定名单筛选_${date}.xlsx`;
}

function createRosterFileName(): string {
  const date = new Intl.DateTimeFormat("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  })
    .format(new Date())
    .replace(/\//g, "");
  return `北区餐厅固定名单_${date}.xlsx`;
}

function serializeWorkbook(workbook: XLSX.WorkBook): Uint8Array {
  const output = XLSX.write(workbook, {
    type: "array",
    bookType: "xlsx",
    compression: true,
    cellDates: true,
  });
  return output instanceof Uint8Array ? output : new Uint8Array(output);
}

async function saveWorkbook(
  workbook: XLSX.WorkBook,
  fileName: string,
): Promise<boolean> {
  if (isDesktopRuntime()) {
    return saveDesktopWorkbook(fileName, serializeWorkbook(workbook));
  }

  // 保留浏览器模式，便于本地开发和自动化测试；正式 Windows 版本使用桌面保存窗口。
  XLSX.writeFileXLSX(workbook, fileName, { compression: true });
  return true;
}

export async function downloadRoster(
  roster: RosterPerson[],
): Promise<boolean> {
  const workbook = createRosterWorkbook(roster);
  return saveWorkbook(workbook, createRosterFileName());
}

export async function downloadFilterResult(
  result: FilterResult,
  sourceFileName: string,
): Promise<boolean> {
  if (result.stats.matchedTransactionCount === 0) {
    throw new Error("没有匹配到刷卡记录，无法导出。");
  }

  const workbook = createOutputWorkbook(result);
  return saveWorkbook(workbook, createOutputFileName(sourceFileName));
}
