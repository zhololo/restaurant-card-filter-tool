export type CellValue = string | number | boolean | Date | null;
export type SheetRow = CellValue[];

export type RosterPerson = {
  id: string;
  cardNumber: string;
  name: string;
  unit: string;
  updatedAt: string;
};

export type PosGroup = {
  posRow: SheetRow;
  detailRows: SheetRow[];
  subtotalRow: SheetRow | null;
};

export type ParsedWorkbook = {
  sourceFileName: string;
  sourceSheetName: string;
  headerRow: SheetRow;
  groups: PosGroup[];
  totalRow: SheetRow | null;
  columnCount: number;
  sourceTransactionCount: number;
};

export type FilterStats = {
  matchedCardCount: number;
  matchedTransactionCount: number;
  matchedPosCount: number;
  totalAmount: number;
};

export type UnitFilterResult = {
  unit: string;
  rows: SheetRow[];
  stats: FilterStats;
};

export type FilterResult = {
  rows: SheetRow[];
  stats: FilterStats;
  unitResults: UnitFilterResult[];
};

export type CompareState =
  | { status: "idle" }
  | { status: "ready"; result: FilterResult }
  | { status: "error"; message: string };
