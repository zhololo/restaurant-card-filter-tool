import { APP_CONFIG } from "./config.ts";

function createSessionId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }

  // 兼容不支持 randomUUID 的旧浏览器，并保持服务端可校验的 UUID 格式。
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (value) => {
    const random = Math.floor(Math.random() * 16);
    const digit = value === "x" ? random : (random & 0x3) | 0x8;
    return digit.toString(16);
  });
}

async function sendSessionSignal(
  path: string,
  sessionId: string,
): Promise<void> {
  const response = await fetch(path, {
    method: "POST",
    cache: "no-store",
    keepalive: true,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
    },
    body: sessionId,
  });

  if (!response.ok) {
    throw new Error(`Session signal failed: HTTP ${response.status}`);
  }
}

export function startBrowserSession(): () => void {
  const sessionId = createSessionId();
  let closed = false;
  let registered = false;
  let heartbeatTimer: number | undefined;

  const closeSession = () => {
    if (closed) {
      return;
    }

    closed = true;
    if (heartbeatTimer !== undefined) {
      window.clearInterval(heartbeatTimer);
    }
    if (!registered) {
      return;
    }

    const payload = new Blob([sessionId], {
      type: "text/plain; charset=utf-8",
    });

    if (!navigator.sendBeacon(APP_CONFIG.sessionCloseApiPath, payload)) {
      void sendSessionSignal(APP_CONFIG.sessionCloseApiPath, sessionId).catch(
        () => undefined,
      );
    }
  };

  void sendSessionSignal(APP_CONFIG.sessionOpenApiPath, sessionId)
    .then(() => {
      registered = true;
      if (closed) {
        // 页面在注册请求完成前就被关闭时，补发退出通知，避免遗留后台进程。
        closed = false;
        closeSession();
        return;
      }

      heartbeatTimer = window.setInterval(() => {
        // 心跳失败不打断用户操作；名单读写接口会给出更明确的连接错误。
        void sendSessionSignal(
          APP_CONFIG.sessionHeartbeatApiPath,
          sessionId,
        ).catch(() => undefined);
      }, APP_CONFIG.sessionHeartbeatIntervalMs);
    })
    .catch(() => undefined);

  window.addEventListener("pagehide", closeSession, { once: true });

  return () => {
    window.removeEventListener("pagehide", closeSession);
    closeSession();
  };
}
