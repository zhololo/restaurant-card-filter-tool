import {
  type ChangeEvent,
  type DragEvent,
  type FormEvent,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { APP_CONFIG } from "./config.ts";
import {
  createRosterPerson,
  loadRosterFromDisk,
  saveRosterToDisk,
  validateRosterInput,
} from "./roster.ts";
import type {
  CompareState,
  ParsedWorkbook,
  RosterPerson,
  SheetRow,
} from "./types.ts";
import {
  downloadFilterResult,
  downloadRoster,
  filterParsedWorkbook,
  parseWorkbookData,
} from "./workbook.ts";

type WorkbookSelection = {
  file: File;
  parsed: ParsedWorkbook;
};

type Notice = {
  tone: "success" | "error" | "info";
  message: string;
} | null;

function formatFileSize(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }

  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }

  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function formatCurrency(value: number): string {
  return new Intl.NumberFormat("zh-CN", {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  }).format(value);
}

function formatCell(value: SheetRow[number]): string {
  if (value === null) {
    return "";
  }

  if (value instanceof Date) {
    return new Intl.DateTimeFormat("zh-CN", {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    }).format(value);
  }

  return String(value);
}

function compactLabel(value: SheetRow[number]): string {
  return formatCell(value).replace(/\s/g, "");
}

export function App() {
  const [roster, setRoster] = useState<RosterPerson[]>([]);
  const [isRosterLoading, setIsRosterLoading] = useState(true);
  const [isRosterSaving, setIsRosterSaving] = useState(false);
  const [cardNumber, setCardNumber] = useState("");
  const [personName, setPersonName] = useState("");
  const [personUnit, setPersonUnit] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [searchTerm, setSearchTerm] = useState("");
  const [workbookSelection, setWorkbookSelection] =
    useState<WorkbookSelection | null>(null);
  const [isReadingWorkbook, setIsReadingWorkbook] = useState(false);
  const [isDraggingFile, setIsDraggingFile] = useState(false);
  const [compareState, setCompareState] = useState<CompareState>({
    status: "idle",
  });
  const [notice, setNotice] = useState<Notice>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let active = true;

    async function initializeRoster() {
      try {
        const result = await loadRosterFromDisk();
        if (!active) {
          return;
        }

        setRoster(result.roster);
        if (result.migratedFromBrowser) {
          setNotice({
            tone: "success",
            message: "原浏览器名单已迁移到本地名单文件。",
          });
        }
      } catch (error) {
        if (active) {
          setNotice({
            tone: "error",
            message:
              error instanceof Error ? error.message : "固定名单读取失败。",
          });
        }
      } finally {
        if (active) {
          setIsRosterLoading(false);
        }
      }
    }

    void initializeRoster();
    return () => {
      active = false;
    };
  }, []);

  const visibleRoster = useMemo(() => {
    const keyword = searchTerm.trim().toLocaleLowerCase("zh-CN");
    if (!keyword) {
      return roster;
    }

    return roster.filter(
      (person) =>
        person.cardNumber.toLocaleLowerCase("zh-CN").includes(keyword) ||
        person.name.toLocaleLowerCase("zh-CN").includes(keyword) ||
        person.unit.toLocaleLowerCase("zh-CN").includes(keyword),
    );
  }, [roster, searchTerm]);

  function resetCompareResult() {
    setCompareState({ status: "idle" });
  }

  async function persistRoster(nextRoster: RosterPerson[]): Promise<boolean> {
    setIsRosterSaving(true);
    try {
      await saveRosterToDisk(nextRoster);
      setRoster(nextRoster);
      resetCompareResult();
      return true;
    } catch (error) {
      setNotice({
        tone: "error",
        message:
          error instanceof Error ? error.message : "固定名单保存失败。",
      });
      return false;
    } finally {
      setIsRosterSaving(false);
    }
  }

  function resetRosterForm() {
    setCardNumber("");
    setPersonName("");
    setPersonUnit("");
    setEditingId(null);
  }

  async function handleRosterSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setNotice(null);

    const validation = validateRosterInput(
      { cardNumber, name: personName, unit: personUnit },
      roster,
      editingId ?? undefined,
    );

    if (!validation.ok) {
      setNotice({ tone: "error", message: validation.message });
      return;
    }

    if (editingId) {
      const nextRoster = roster.map((person) =>
        person.id === editingId
          ? {
              ...person,
              cardNumber: validation.cardNumber,
              name: validation.name,
              unit: validation.unit,
              updatedAt: new Date().toISOString(),
            }
          : person,
      );

      if (await persistRoster(nextRoster)) {
        resetRosterForm();
        setNotice({ tone: "success", message: "名单信息已更新。" });
      }
      return;
    }

    const nextRoster = [
      ...roster,
      createRosterPerson(
        validation.cardNumber,
        validation.name,
        validation.unit,
      ),
    ];
    if (await persistRoster(nextRoster)) {
      resetRosterForm();
      setNotice({ tone: "success", message: "已加入固定名单。" });
    }
  }

  function startEditing(person: RosterPerson) {
    setEditingId(person.id);
    setCardNumber(person.cardNumber);
    setPersonName(person.name);
    setPersonUnit(person.unit);
    setNotice({ tone: "info", message: `正在修改 ${person.name} 的信息。` });
  }

  async function deletePerson(person: RosterPerson) {
    const confirmed = window.confirm(
      `确定从固定名单中删除“${person.name}（${person.cardNumber}）”吗？`,
    );
    if (!confirmed) {
      return;
    }

    const nextRoster = roster.filter((item) => item.id !== person.id);
    if (await persistRoster(nextRoster)) {
      if (editingId === person.id) {
        resetRosterForm();
      }
      setNotice({ tone: "success", message: "已从固定名单中删除。" });
    }
  }

  async function handleRosterDownload() {
    setNotice(null);
    try {
      const saved = await downloadRoster(roster);
      if (saved) {
        setNotice({
          tone: "success",
          message: `固定名单已保存，共 ${roster.length} 人。`,
        });
      }
    } catch (error) {
      setNotice({
        tone: "error",
        message: error instanceof Error ? error.message : "固定名单导出失败。",
      });
    }
  }

  async function readWorkbookFile(file: File) {
    setNotice(null);
    resetCompareResult();

    const extension = file.name
      .slice(file.name.lastIndexOf("."))
      .toLocaleLowerCase("zh-CN");
    if (
      !APP_CONFIG.supportedWorkbookExtensions.some(
        (supported) => supported === extension,
      )
    ) {
      setWorkbookSelection(null);
      setNotice({
        tone: "error",
        message: "请选择 .xls 或 .xlsx 格式的刷卡明细表。",
      });
      return;
    }

    if (file.size === 0) {
      setWorkbookSelection(null);
      setNotice({ tone: "error", message: "所选文件为空，请重新选择。" });
      return;
    }

    if (file.size > APP_CONFIG.maxWorkbookBytes) {
      setWorkbookSelection(null);
      setNotice({
        tone: "error",
        message: "文件超过 50 MB，请先拆分后再进行筛选。",
      });
      return;
    }

    setIsReadingWorkbook(true);
    try {
      const data = await file.arrayBuffer();
      const parsed = parseWorkbookData(data, file.name);
      setWorkbookSelection({ file, parsed });
      setNotice({
        tone: "success",
        message: `已识别 ${parsed.groups.length} 个 POS 分组、${parsed.sourceTransactionCount} 条刷卡记录。`,
      });
    } catch (error) {
      setWorkbookSelection(null);
      setNotice({
        tone: "error",
        message:
          error instanceof Error ? error.message : "刷卡明细读取失败。",
      });
    } finally {
      setIsReadingWorkbook(false);
    }
  }

  function handleFileChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (file) {
      void readWorkbookFile(file);
    }
  }

  function handleFileDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setIsDraggingFile(false);
    const file = event.dataTransfer.files?.[0];
    if (file) {
      void readWorkbookFile(file);
    }
  }

  function handleCompare() {
    setNotice(null);

    if (roster.length === 0) {
      setCompareState({
        status: "error",
        message: "固定名单为空，请先添加人员。",
      });
      return;
    }

    const missingUnitCount = roster.filter(
      (person) => !person.unit.trim(),
    ).length;
    if (missingUnitCount > 0) {
      setCompareState({
        status: "error",
        message: `固定名单中有 ${missingUnitCount} 人未填写单位，请补齐后再比对。`,
      });
      return;
    }

    if (!workbookSelection) {
      setCompareState({
        status: "error",
        message: "请先选择刷卡明细表。",
      });
      return;
    }

    try {
      const result = filterParsedWorkbook(workbookSelection.parsed, roster);
      setCompareState({ status: "ready", result });
      if (result.stats.matchedTransactionCount === 0) {
        setNotice({
          tone: "info",
          message: "固定名单中没有人员出现在这份刷卡明细中。",
        });
      } else {
        setNotice({
          tone: "success",
          message: `比对完成，共筛选出 ${result.stats.matchedTransactionCount} 条刷卡记录，涉及 ${result.unitResults.length} 个单位。`,
        });
      }
    } catch (error) {
      setCompareState({
        status: "error",
        message: error instanceof Error ? error.message : "比对筛选失败。",
      });
    }
  }

  async function handleDownload() {
    if (compareState.status !== "ready" || !workbookSelection) {
      return;
    }

    try {
      const saved = await downloadFilterResult(
        compareState.result,
        workbookSelection.file.name,
      );
      if (saved) {
        setNotice({ tone: "success", message: "筛选结果已保存。" });
      }
    } catch (error) {
      setNotice({
        tone: "error",
        message: error instanceof Error ? error.message : "结果导出失败。",
      });
    }
  }

  const missingUnitCount = roster.filter(
    (person) => !person.unit.trim(),
  ).length;
  const canCompare =
    roster.length > 0 &&
    missingUnitCount === 0 &&
    workbookSelection !== null &&
    !isReadingWorkbook &&
    !isRosterLoading &&
    !isRosterSaving;
  const previewRows =
    compareState.status === "ready"
      ? compareState.result.rows.slice(1, APP_CONFIG.previewRowLimit + 1)
      : [];
  const previewColumnCount =
    compareState.status === "ready"
      ? compareState.result.rows[0]?.length ?? 0
      : 0;

  return (
    <main className="app-shell">
      <header className="masthead">
        <div className="masthead__inner">
          <div className="brand">
            <span className="brand__seal" aria-hidden="true">
              北
            </span>
            <div>
              <p className="eyebrow">本地刷卡明细工具</p>
              <h1>固定名单筛选</h1>
            </div>
          </div>
          <div className="privacy-note">
            <span className="privacy-note__dot" aria-hidden="true" />
            数据只在本机处理，不会上传
          </div>
        </div>
        <div className="process-rail" aria-label="使用流程">
          <span className="process-rail__item is-active">
            <b>1</b>维护名单
          </span>
          <span className="process-rail__line" aria-hidden="true" />
          <span className="process-rail__item">
            <b>2</b>选择明细
          </span>
          <span className="process-rail__line" aria-hidden="true" />
          <span className="process-rail__item">
            <b>3</b>筛选导出
          </span>
        </div>
      </header>

      <div className="workspace">
        {notice && (
          <div
            className={`notice notice--${notice.tone}`}
            role={notice.tone === "error" ? "alert" : "status"}
          >
            <span aria-hidden="true">
              {notice.tone === "success"
                ? "✓"
                : notice.tone === "error"
                  ? "!"
                  : "i"}
            </span>
            <p>{notice.message}</p>
            <button
              type="button"
              aria-label="关闭提示"
              onClick={() => setNotice(null)}
            >
              ×
            </button>
          </div>
        )}

        <section className="section roster-section" aria-labelledby="roster-title">
          <div className="section__heading">
            <div>
              <p className="section__index">01 · 固定名单</p>
              <h2 id="roster-title">维护需要筛选的人员</h2>
              <p>卡号唯一；单位会写入筛选结果中“客户部门”的后一列。</p>
            </div>
            <div
              className="count-stamp"
              aria-label={
                isRosterLoading
                  ? "正在读取固定名单"
                  : `固定名单共 ${roster.length} 人`
              }
            >
              <strong>{isRosterLoading ? "…" : roster.length}</strong>
              <span>人</span>
            </div>
          </div>

          <form className="roster-form" onSubmit={handleRosterSubmit}>
            <label>
              <span>卡号</span>
              <input
                type="text"
                value={cardNumber}
                onChange={(event) => setCardNumber(event.target.value)}
                placeholder="例如：2015A190002"
                autoComplete="off"
                spellCheck={false}
                disabled={isRosterLoading || isRosterSaving}
              />
            </label>
            <label>
              <span>姓名</span>
              <input
                type="text"
                value={personName}
                onChange={(event) => setPersonName(event.target.value)}
                placeholder="请输入姓名"
                autoComplete="off"
                disabled={isRosterLoading || isRosterSaving}
              />
            </label>
            <label>
              <span>单位</span>
              <input
                type="text"
                value={personUnit}
                onChange={(event) => setPersonUnit(event.target.value)}
                placeholder="请输入单位"
                autoComplete="organization"
                required
                disabled={isRosterLoading || isRosterSaving}
              />
            </label>
            <div className="roster-form__actions">
              <button
                className="button button--primary"
                type="submit"
                disabled={isRosterLoading || isRosterSaving}
              >
                {isRosterSaving
                  ? "正在保存…"
                  : editingId
                    ? "保存修改"
                    : "添加到名单"}
              </button>
              {editingId && (
                <button
                  className="button button--quiet"
                  type="button"
                  onClick={resetRosterForm}
                  disabled={isRosterSaving}
                >
                  取消
                </button>
              )}
            </div>
          </form>

          <div className="roster-toolbar">
            <div className="roster-toolbar__search">
              <label className="search-field">
                <span className="visually-hidden">搜索固定名单</span>
                <span aria-hidden="true">⌕</span>
                <input
                  type="search"
                  value={searchTerm}
                  onChange={(event) => setSearchTerm(event.target.value)}
                  placeholder="搜索卡号、姓名或单位"
                  disabled={isRosterLoading}
                />
              </label>
              {searchTerm && (
                <span className="search-result">
                  找到 {visibleRoster.length} 人
                </span>
              )}
            </div>
            <button
              className="button button--secondary roster-export-button"
              type="button"
              onClick={handleRosterDownload}
              disabled={isRosterLoading || isRosterSaving || roster.length === 0}
            >
              导出名单
            </button>
          </div>

          <div className="table-frame roster-table-frame">
            <table>
              <thead>
                <tr>
                  <th scope="col">卡号</th>
                  <th scope="col">姓名</th>
                  <th scope="col">单位</th>
                  <th scope="col" className="action-column">
                    操作
                  </th>
                </tr>
              </thead>
              <tbody>
                {visibleRoster.length === 0 ? (
                  <tr>
                    <td className="empty-cell" colSpan={4}>
                      {isRosterLoading
                        ? "正在读取本地名单文件…"
                        : roster.length === 0
                          ? "名单还是空的，请在上方添加第一位人员。"
                          : "没有找到符合条件的人员。"}
                    </td>
                  </tr>
                ) : (
                  visibleRoster.map((person) => (
                    <tr
                      key={person.id}
                      className={editingId === person.id ? "is-editing" : ""}
                    >
                      <td className="card-number">{person.cardNumber}</td>
                      <td>{person.name}</td>
                      <td className={person.unit ? "" : "unit-empty"}>
                        {person.unit || "未填写"}
                      </td>
                      <td className="row-actions">
                        <button
                          type="button"
                          onClick={() => startEditing(person)}
                          disabled={isRosterSaving}
                        >
                          修改
                        </button>
                        <button
                          type="button"
                          className="danger-action"
                          onClick={() => {
                            void deletePerson(person);
                          }}
                          disabled={isRosterSaving}
                        >
                          删除
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>

        <section className="section" aria-labelledby="file-title">
          <div className="section__heading section__heading--compact">
            <div>
              <p className="section__index">02 · 刷卡明细</p>
              <h2 id="file-title">选择北区餐厅明细表</h2>
              <p>支持旧版 .xls 和新版 .xlsx，原文件不会被修改。</p>
            </div>
          </div>

          <input
            ref={fileInputRef}
            className="visually-hidden"
            type="file"
            accept=".xls,.xlsx,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            onClick={(event) => {
              event.currentTarget.value = "";
            }}
            onChange={handleFileChange}
          />

          <div
            className={`file-dropzone ${isDraggingFile ? "is-dragging" : ""} ${
              workbookSelection ? "has-file" : ""
            }`}
            onDragEnter={(event) => {
              event.preventDefault();
              setIsDraggingFile(true);
            }}
            onDragOver={(event) => event.preventDefault()}
            onDragLeave={(event) => {
              if (event.currentTarget === event.target) {
                setIsDraggingFile(false);
              }
            }}
            onDrop={handleFileDrop}
          >
            <div className="file-dropzone__mark" aria-hidden="true">
              {workbookSelection ? "XLS" : "＋"}
            </div>
            {workbookSelection ? (
              <div className="file-summary">
                <strong title={workbookSelection.file.name}>
                  {workbookSelection.file.name}
                </strong>
                <span>
                  {formatFileSize(workbookSelection.file.size)} · 工作表：
                  {workbookSelection.parsed.sourceSheetName}
                </span>
                <span>
                  {workbookSelection.parsed.groups.length} 个 POS 分组 ·{" "}
                  {workbookSelection.parsed.sourceTransactionCount} 条记录
                </span>
              </div>
            ) : (
              <div>
                <strong>把刷卡明细拖到这里</strong>
                <span>或点击右侧按钮选择文件</span>
              </div>
            )}
            <button
              className="button button--secondary"
              type="button"
              disabled={isReadingWorkbook}
              onClick={() => fileInputRef.current?.click()}
            >
              {isReadingWorkbook
                ? "正在读取…"
                : workbookSelection
                  ? "重新选择"
                  : "选择明细表"}
            </button>
          </div>
        </section>

        <section className="section compare-section" aria-labelledby="compare-title">
          <div className="section__heading section__heading--compact">
            <div>
              <p className="section__index">03 · 比对与导出</p>
              <h2 id="compare-title">筛出名单人员的刷卡记录</h2>
              <p>有匹配记录的 POS 名称会保留，导出时每个单位生成一个工作表。</p>
            </div>
            <button
              className="button button--accent"
              type="button"
              disabled={!canCompare}
              onClick={handleCompare}
            >
              比对筛选
            </button>
          </div>

          {!canCompare && compareState.status === "idle" && (
            <div className="compare-placeholder">
              <span aria-hidden="true">⇣</span>
              <p>
                {roster.length === 0
                  ? "先添加固定名单，再选择刷卡明细表。"
                  : missingUnitCount > 0
                    ? `请先补齐 ${missingUnitCount} 人的单位信息。`
                  : "选择刷卡明细表后即可开始比对。"}
              </p>
            </div>
          )}

          {compareState.status === "error" && (
            <div className="inline-error" role="alert">
              {compareState.message}
            </div>
          )}

          {compareState.status === "ready" && (
            <div className="result-area">
              <div className="result-strip" aria-label="筛选结果汇总">
                <div>
                  <span>匹配人员</span>
                  <strong>{compareState.result.stats.matchedCardCount}</strong>
                  <small>人</small>
                </div>
                <div>
                  <span>刷卡记录</span>
                  <strong>
                    {compareState.result.stats.matchedTransactionCount}
                  </strong>
                  <small>条</small>
                </div>
                <div>
                  <span>涉及 POS</span>
                  <strong>{compareState.result.stats.matchedPosCount}</strong>
                  <small>台</small>
                </div>
                <div>
                  <span>操作金额</span>
                  <strong>
                    {formatCurrency(compareState.result.stats.totalAmount)}
                  </strong>
                  <small>元</small>
                </div>
              </div>

              {compareState.result.stats.matchedTransactionCount > 0 ? (
                <>
                  <div className="preview-heading">
                    <div>
                      <strong>结果预览</strong>
                      <span>
                        显示前 {Math.min(previewRows.length, APP_CONFIG.previewRowLimit)}{" "}
                        行
                      </span>
                    </div>
                    <button
                      className="button button--download"
                      type="button"
                      onClick={handleDownload}
                    >
                      下载分单位结果
                    </button>
                  </div>

                  <div className="table-frame result-table-frame">
                    <table>
                      <thead>
                        <tr>
                          {compareState.result.rows[0]
                            .map((value, index) => (
                              <th key={`${formatCell(value)}-${index}`} scope="col">
                                {formatCell(value)}
                              </th>
                            ))}
                        </tr>
                      </thead>
                      <tbody>
                        {previewRows.map((row, rowIndex) => {
                          const label = compactLabel(row[0]);
                          const isPos = label === "POS机名称";
                          const isSummary = label === "小计" || label === "总计";

                          if (isPos) {
                            return (
                              <tr className="pos-row" key={`preview-${rowIndex}`}>
                                <td colSpan={previewColumnCount}>
                                  <span>POS</span>
                                  {formatCell(row[1])}
                                </td>
                              </tr>
                            );
                          }

                          return (
                            <tr
                              className={isSummary ? "summary-row" : ""}
                              key={`preview-${rowIndex}`}
                            >
                              {row.map((value, cellIndex) => (
                                <td
                                  className={cellIndex === 0 ? "card-number" : ""}
                                  key={`preview-${rowIndex}-${cellIndex}`}
                                >
                                  {formatCell(value)}
                                </td>
                              ))}
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </>
              ) : (
                <div className="no-match">
                  <strong>没有匹配到刷卡记录</strong>
                  <p>可以更换明细表或检查固定名单中的卡号。</p>
                </div>
              )}
            </div>
          )}
        </section>
      </div>

      <footer className="footer">
        <p>北区餐厅 · 固定名单筛选</p>
        <span>名单保存为本地文件，明细只在当前设备处理</span>
      </footer>
    </main>
  );
}
