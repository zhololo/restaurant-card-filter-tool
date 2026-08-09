import { invoke, isTauri } from "@tauri-apps/api/core";
import { save } from "@tauri-apps/plugin-dialog";
import { writeFile } from "@tauri-apps/plugin-fs";

export function isDesktopRuntime(): boolean {
  return isTauri();
}

export async function loadDesktopRosterJson(): Promise<string> {
  return invoke<string>("load_roster");
}

export async function saveDesktopRosterJson(json: string): Promise<void> {
  await invoke("save_roster", { json });
}

/**
 * 桌面版通过系统“另存为”窗口保存 Excel。用户取消选择不是错误，因此返回 false。
 */
export async function saveDesktopWorkbook(
  defaultFileName: string,
  bytes: Uint8Array,
): Promise<boolean> {
  const selectedPath = await save({
    title: "保存 Excel 文件",
    defaultPath: defaultFileName,
    filters: [{ name: "Excel 工作簿", extensions: ["xlsx"] }],
  });

  if (!selectedPath) {
    return false;
  }

  await writeFile(selectedPath, bytes);
  return true;
}
