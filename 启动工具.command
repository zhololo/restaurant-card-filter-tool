#!/bin/zsh

set -euo pipefail
unsetopt BG_NICE

tool_dir="${0:A:h}"
tool_port="43127"
cd "${tool_dir}"

if [[ ! -f "${tool_dir}/dist/index.html" ]]; then
  echo "工具尚未完成构建，请联系维护人员运行 pnpm install 和 pnpm build。"
  echo "按回车键关闭窗口。"
  read -r
  exit 1
fi

if [[ ! -x "/usr/bin/python3" ]]; then
  echo "当前电脑缺少本地运行组件 /usr/bin/python3，请联系维护人员。"
  echo "按回车键关闭窗口。"
  read -r
  exit 1
fi

if /usr/sbin/lsof -nP -iTCP:"${tool_port}" -sTCP:LISTEN >/dev/null 2>&1; then
  echo "端口 ${tool_port} 已被其他程序占用，请先关闭占用程序后重试。"
  echo "按回车键关闭窗口。"
  read -r
  exit 1
fi

echo "正在启动“北区餐厅固定名单筛选”……"
echo "浏览器打开后即可使用；关闭本窗口会停止工具。"

/usr/bin/python3 "${tool_dir}/scripts/serve-local.py"
