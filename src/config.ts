export const APP_CONFIG = {
  storageKey: "restaurant-card-filter.roster.v1",
  rosterApiPath: "/api/roster",
  sessionOpenApiPath: "/api/session/open",
  sessionHeartbeatApiPath: "/api/session/heartbeat",
  sessionCloseApiPath: "/api/session/close",
  sessionHeartbeatIntervalMs: 15_000,
  maxWorkbookBytes: 50 * 1024 * 1024,
  supportedWorkbookExtensions: [".xls", ".xlsx"],
  previewRowLimit: 14,
  outputSheetName: "筛选结果",
  rosterOutputSheetName: "固定名单",
} as const;
