import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const windowsServerScript = await readFile(
  new URL("../scripts/serve-windows.ps1", import.meta.url),
  "utf8",
);
const windowsLauncherScript = await readFile(
  new URL("../启动工具_Windows.vbs", import.meta.url),
  "utf8",
);

test("Windows 后台服务不会因浏览器关闭或连接中断而自动退出", () => {
  assert.doesNotMatch(
    windowsServerScript,
    /SessionCloseGraceSeconds|NoSessionsSince|HasSeenBrowserSession/,
  );
  assert.match(
    windowsServerScript,
    /function Test-IsClientDisconnectError/,
  );
  assert.match(
    windowsServerScript,
    /if \(Test-IsClientDisconnectError \$_\.Exception\)/,
  );
  assert.match(
    windowsServerScript,
    /while \(-not \$ShouldStop\)[\s\S]*AcceptTcpClient\(\)/,
  );
});

test("Windows 重复启动会先检查并复用现有服务", () => {
  assert.match(windowsServerScript, /function Test-ExistingTool/);
  assert.match(
    windowsServerScript,
    /if \(Test-ExistingTool \$ToolUrl\)[\s\S]*exit 0/,
  );

  const healthCheckIndex = windowsLauncherScript.indexOf(
    "If IsToolRunning(toolUrl) Then",
  );
  const startProcessIndex = windowsLauncherScript.indexOf(
    "shell.Run command, 0, False",
  );
  assert.ok(healthCheckIndex >= 0);
  assert.ok(startProcessIndex > healthCheckIndex);
});
