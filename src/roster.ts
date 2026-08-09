import { APP_CONFIG } from "./config.ts";
import {
  isDesktopRuntime,
  loadDesktopRosterJson,
  saveDesktopRosterJson,
} from "./desktop.ts";
import type { RosterPerson } from "./types.ts";

export type RosterInput = {
  cardNumber: string;
  name: string;
  unit: string;
};

export type RosterValidationResult =
  | { ok: true; cardNumber: string; name: string; unit: string }
  | { ok: false; message: string };

export function normalizeCardNumber(value: unknown): string {
  if (value === null || value === undefined) {
    return "";
  }

  return String(value)
    .normalize("NFKC")
    .replace(/[\s\u3000]+/g, "")
    .toUpperCase();
}

export function normalizePersonName(value: unknown): string {
  if (value === null || value === undefined) {
    return "";
  }

  return String(value)
    .normalize("NFKC")
    .trim()
    .replace(/[\s\u3000]+/g, " ");
}

export function normalizeUnit(value: unknown): string {
  return normalizePersonName(value);
}

export function validateRosterInput(
  input: RosterInput,
  roster: RosterPerson[],
  editingId?: string,
): RosterValidationResult {
  const cardNumber = normalizeCardNumber(input.cardNumber);
  const name = normalizePersonName(input.name);
  const unit = normalizeUnit(input.unit);

  if (!cardNumber) {
    return { ok: false, message: "请输入卡号。" };
  }

  if (!name) {
    return { ok: false, message: "请输入姓名。" };
  }

  if (!unit) {
    return { ok: false, message: "请输入单位。" };
  }

  const duplicate = roster.some(
    (person) =>
      person.id !== editingId &&
      normalizeCardNumber(person.cardNumber) === cardNumber,
  );

  if (duplicate) {
    return {
      ok: false,
      message: `卡号 ${cardNumber} 已在固定名单中，不能重复添加。`,
    };
  }

  return { ok: true, cardNumber, name, unit };
}

function createRosterId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }

  return `person-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

export function createRosterPerson(
  cardNumber: string,
  name: string,
  unit: string,
): RosterPerson {
  return {
    id: createRosterId(),
    cardNumber: normalizeCardNumber(cardNumber),
    name: normalizePersonName(name),
    unit: normalizeUnit(unit),
    updatedAt: new Date().toISOString(),
  };
}

function sanitizeRoster(value: unknown): RosterPerson[] {
  if (!Array.isArray(value)) {
    throw new Error("固定名单文件格式不正确，应为人员数组。");
  }

  const uniqueCards = new Set<string>();
  const roster: RosterPerson[] = [];

  for (const item of value) {
    if (!item || typeof item !== "object") {
      throw new Error("固定名单文件中存在无效人员信息。");
    }

    const candidate = item as Partial<RosterPerson>;
    const cardNumber = normalizeCardNumber(candidate.cardNumber);
    const name = normalizePersonName(candidate.name);
    const unit = normalizeUnit(candidate.unit);

    if (!cardNumber || !name || !unit) {
      throw new Error("固定名单文件中存在空卡号、空姓名或空单位。");
    }

    if (uniqueCards.has(cardNumber)) {
      throw new Error(`固定名单文件中存在重复卡号：${cardNumber}`);
    }

    uniqueCards.add(cardNumber);
    roster.push({
      id:
        typeof candidate.id === "string" && candidate.id
          ? candidate.id
          : createRosterId(),
      cardNumber,
      name,
      unit,
      updatedAt:
        typeof candidate.updatedAt === "string" && candidate.updatedAt
          ? candidate.updatedAt
          : new Date().toISOString(),
    });
  }

  return roster;
}

function loadLegacyBrowserRoster(): RosterPerson[] {
  try {
    const stored = window.localStorage.getItem(APP_CONFIG.storageKey);
    if (!stored) {
      return [];
    }

    const parsed: unknown = JSON.parse(stored);
    return sanitizeRoster(parsed);
  } catch {
    return [];
  }
}

async function readResponseError(response: Response): Promise<string> {
  try {
    const message = (await response.text()).trim();
    return message || `HTTP ${response.status}`;
  } catch {
    return `HTTP ${response.status}`;
  }
}

export type RosterLoadResult = {
  roster: RosterPerson[];
  migratedFromBrowser: boolean;
};

export async function loadRosterFromDisk(): Promise<RosterLoadResult> {
  if (isDesktopRuntime()) {
    try {
      const roster = sanitizeRoster(JSON.parse(await loadDesktopRosterJson()));
      return { roster, migratedFromBrowser: false };
    } catch (error) {
      throw new Error(
        error instanceof Error
          ? `固定名单读取失败：${error.message}`
          : "固定名单读取失败，请重新打开应用。",
      );
    }
  }

  let response: Response;

  try {
    response = await fetch(APP_CONFIG.rosterApiPath, {
      method: "GET",
      cache: "no-store",
      headers: { Accept: "application/json" },
    });
  } catch {
    throw new Error("无法读取本地名单文件，请通过启动文件重新打开工具。");
  }

  if (!response.ok) {
    throw new Error(`固定名单读取失败：${await readResponseError(response)}`);
  }

  let diskRoster: RosterPerson[];
  try {
    diskRoster = sanitizeRoster(await response.json());
  } catch (error) {
    throw new Error(
      error instanceof Error
        ? `固定名单读取失败：${error.message}`
        : "固定名单读取失败。",
    );
  }

  const legacyRoster = loadLegacyBrowserRoster();
  let migratedFromBrowser = false;

  if (diskRoster.length === 0 && legacyRoster.length > 0) {
    await saveRosterToDisk(legacyRoster);
    diskRoster = legacyRoster;
    migratedFromBrowser = true;
  }

  // 服务器文件成功读取后清理旧缓存，避免用户以后清空名单时被旧数据重新覆盖。
  try {
    window.localStorage.removeItem(APP_CONFIG.storageKey);
  } catch {
    // 浏览器禁用本地存储不会影响新版名单文件。
  }

  return { roster: diskRoster, migratedFromBrowser };
}

export async function saveRosterToDisk(
  roster: RosterPerson[],
): Promise<void> {
  const validatedRoster = sanitizeRoster(roster);

  if (isDesktopRuntime()) {
    try {
      await saveDesktopRosterJson(JSON.stringify(validatedRoster));
      return;
    } catch (error) {
      throw new Error(
        error instanceof Error
          ? `固定名单保存失败：${error.message}`
          : "固定名单保存失败，请重新打开应用。",
      );
    }
  }

  let response: Response;

  try {
    response = await fetch(APP_CONFIG.rosterApiPath, {
      method: "PUT",
      headers: {
        "Content-Type": "application/json; charset=utf-8",
      },
      body: JSON.stringify(validatedRoster),
    });
  } catch {
    throw new Error("无法写入本地名单文件，请确认启动窗口仍在运行。");
  }

  if (!response.ok) {
    throw new Error(`固定名单保存失败：${await readResponseError(response)}`);
  }
}
