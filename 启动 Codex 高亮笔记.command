#!/bin/zsh
set -e

SCRIPT_DIR="${0:A:h}"
CDP_PORT="${CODEX_NOTES_CDP_PORT:-9333}"
RUNTIME_DIR="$SCRIPT_DIR/.runtime"
DAEMON_SCRIPT="$SCRIPT_DIR/runtime/daemon.mjs"
PID_FILE="$RUNTIME_DIR/daemon.pid"
LOG_FILE="$RUNTIME_DIR/daemon.log"

MODE="${1:-interactive}" # interactive | --restart | --silent

find_codex_app() {
  for candidate in \
    "/Applications/ChatGPT.app" \
    "/Applications/Codex.app" \
    "$HOME/Applications/ChatGPT.app" \
    "$HOME/Applications/Codex.app"; do
    if [[ -d "$candidate" ]]; then
      echo "$candidate"
      return 0
    fi
  done
  return 1
}

APP_PATH="$(find_codex_app || true)"
if [[ -z "$APP_PATH" ]]; then
  osascript -e 'display alert "未找到 Codex / ChatGPT 客户端" message "请确认已安装 macOS 版 Codex (ChatGPT.app)。" as critical' 2>/dev/null || true
  exit 1
fi

APP_EXEC_NAME="$(basename "$APP_PATH" .app)"

find_node() {
  local bundled="$APP_PATH/Contents/Resources/node"
  if [[ -x "$bundled" ]]; then
    echo "$bundled"
    return 0
  fi
  for candidate in "$(command -v node 2>/dev/null || true)" "/opt/homebrew/bin/node" "/usr/local/bin/node"; do
    if [[ -n "$candidate" && -x "$candidate" ]]; then
      echo "$candidate"
      return 0
    fi
  done
  return 1
}

NODE_BIN="$(find_node || true)"
if [[ -z "$NODE_BIN" ]]; then
  osascript -e 'display alert "未找到 Node 运行环境" message "请安装 Node.js >= 22 或确认客户端内置 Node 完整。" as critical' 2>/dev/null || true
  exit 1
fi

mkdir -p "$RUNTIME_DIR" "$SCRIPT_DIR/data"

is_cdp_ready() {
  curl -sS --max-time 1 "http://127.0.0.1:${CDP_PORT}/json/version" >/dev/null 2>&1
}

is_codex_running() {
  pgrep -f "${APP_PATH}/Contents/MacOS/" >/dev/null 2>&1
}

stop_existing_daemon() {
  if [[ -f "$PID_FILE" ]]; then
    local old_pid
    old_pid="$(cat "$PID_FILE" 2>/dev/null || true)"
    if [[ -n "$old_pid" ]] && kill -0 "$old_pid" 2>/dev/null; then
      kill "$old_pid" 2>/dev/null || true
      sleep 0.3
    fi
    rm -f "$PID_FILE"
  fi
}

start_daemon() {
  stop_existing_daemon
  CODEX_NOTES_CDP_PORT="$CDP_PORT" nohup "$NODE_BIN" "$DAEMON_SCRIPT" >>"$LOG_FILE" 2>&1 &
}

# 1. Check if Codex is already listening on CDP_PORT
if is_cdp_ready; then
  start_daemon
  if [[ "$MODE" != "--silent" ]]; then
    open -a "$APP_PATH"
    echo "✅ Codex 高亮与笔记插件已连接并激活（端口 $CDP_PORT）。"
    osascript -e 'display notification "划词点颜色即可一键高亮，点击高亮文字可补充想法（⌘+Shift+L 打开抽屉）" with title "Codex 高亮与笔记已启用"' 2>/dev/null || true
  fi
  exit 0
fi

# 2. If Codex is running WITHOUT CDP port, ask (or auto-restart if --restart)
if is_codex_running; then
  if [[ "$MODE" != "--restart" ]]; then
    CHOICE="$(osascript -e 'button returned of (display dialog "检测到 Codex 当前已打开，但未开启本地插件注入端口。\n\n是否自动重启 Codex 以启用「高亮与笔记」插件？\n（已有对话记录不会丢失）" buttons {"取消", "立即重启并启用"} default button "立即重启并启用" with title "Codex 高亮与笔记")' 2>/dev/null || echo "取消")"
    if [[ "$CHOICE" != "立即重启并启用" ]]; then
      echo "已取消重启。"
      exit 0
    fi
  fi

  echo "正在平滑退出当前 Codex 实例..."
  osascript -e "tell application \"$APP_PATH\" to quit" 2>/dev/null || pkill -x "$APP_EXEC_NAME" 2>/dev/null || true

  for i in {1..25}; do
    if ! is_codex_running; then
      break
    fi
    sleep 0.25
  done

  if is_codex_running; then
    pkill -f "${APP_PATH}/Contents/MacOS/" 2>/dev/null || true
    sleep 0.6
  fi
fi

# 3. Launch Codex with local CDP port & start daemon
echo "正在启动带高亮笔记增强的 Codex..."
open -a "$APP_PATH" --args --remote-debugging-port="$CDP_PORT"
start_daemon

for i in {1..30}; do
  if is_cdp_ready; then
    break
  fi
  sleep 0.25
done

if is_cdp_ready; then
  echo "✅ 启动成功！在 Codex 中选中任意文字即可高亮或添加笔记（⌘+Shift+L 打开时间轴笔记面板）。"
  if [[ "$MODE" != "--silent" ]]; then
    osascript -e 'display notification "划词点颜色即可一键高亮，点击高亮文字可补充想法（⌘+Shift+L 打开抽屉）" with title "Codex 高亮与笔记已启用"' 2>/dev/null || true
  fi
else
  echo "⚠️ Codex 已启动，守护进程正在后台等待页面加载..."
fi
