#!/usr/bin/env bash
set -euo pipefail

case "${1:-}:$#" in
  start:1|restart:1|stop:1) action=$1 ;;
  *) echo "用法：$0 {start|restart|stop}" >&2; exit 2 ;;
esac

umask 077
root=$(dirname -- "$(dirname -- "$(realpath -- "$0")")")
cd -- "$root"
state=$root/.gameui-run
mkdir -p -- "$state"
exec 9>"$state/lock"
flock -x 9

pid=''
token=''
if [[ -f $state/pid ]]; then read -r pid token < "$state/pid" || true; fi

running() {
  [[ $pid =~ ^[1-9][0-9]*$ && $token =~ ^[0-9a-f-]{36}$ ]] &&
    grep -Fzxq -- "GAMEUI_INSTANCE_ID=$token" "/proc/$pid/environ" 2>/dev/null
}

stop() {
  if running; then
    kill -TERM "$pid" || ! running
    for ((i=0; i<150; i++)); do
      running || break
      sleep 0.1
    done
    if running; then
      echo "PID $pid 仍在处理请求，请稍后再次停止。" >&2
      return 1
    fi
    echo "GameUI 已停止（PID $pid）。"
  else
    echo 'GameUI 已停止。'
  fi
  rm -f -- "$state/pid" "$state/ready"
}

if [[ $action == stop ]]; then stop; exit; fi
if [[ $action == start ]] && running; then
  echo "GameUI 已在运行（PID $pid）。"
  exit 0
fi

if ! command -v node >/dev/null || ! node -e 'process.exit(process.platform === "linux" && parseInt(process.versions.node) >= 24 ? 0 : 1)'; then
  echo '请安装 Linux 版 Node.js 24 LTS 或更高版本及其 npm。' >&2
  exit 1
fi
if [[ $action == restart && -f $state/config ]]; then
  # NUL-delimited values preserve spaces and are never evaluated as shell code.
  mapfile -d '' -t config < "$state/config"
  if [[ ${#config[@]} != 5 ]]; then echo '实例配置损坏，请用 stop 后重新 start。' >&2; exit 1; fi
  GAMEUI_HOST=${config[0]} GAMEUI_PORT=${config[1]} GAMEUI_DATA=${config[2]}
  GAMEUI_LOG=${config[3]} GAMEUI_HTTPS=${config[4]}
fi
if [[ $action == restart ]]; then stop; fi
export GAMEUI_HOST=${GAMEUI_HOST:-127.0.0.1} GAMEUI_PORT=${GAMEUI_PORT:-3211}
export GAMEUI_DATA=${GAMEUI_DATA:-$root/data} GAMEUI_HTTPS=${GAMEUI_HTTPS:-0}
log=${GAMEUI_LOG:-$state/gameui.log}
mkdir -p -- "$(dirname -- "$log")"
touch -- "$log"
if [[ ! -f node_modules/.package-lock.json ]]; then
  npm ci --omit=dev --include=optional --no-audit --no-fund
fi

read -r token < /proc/sys/kernel/random/uuid
rm -f -- "$state/ready"
GAMEUI_INSTANCE_ID=$token GAMEUI_READY_FILE=$state/ready \
  nohup node server/main.js </dev/null >>"$log" 2>&1 9>&- &
pid=$!
printf '%s %s\n' "$pid" "$token" > "$state/pid.tmp"
mv -- "$state/pid.tmp" "$state/pid"
for ((i=0; i<150; i++)); do
  if [[ -s $state/ready ]] && running; then
    read -r port < "$state/ready"
    printf '%s\0' "$GAMEUI_HOST" "$port" "$GAMEUI_DATA" "$log" "$GAMEUI_HTTPS" > "$state/config.tmp"
    mv -- "$state/config.tmp" "$state/config"
    echo "GameUI 已启动（PID $pid，监听 $GAMEUI_HOST，端口 $port）。日志：$log"
    exit 0
  fi
  kill -0 "$pid" 2>/dev/null || break
  sleep 0.1
done
echo "GameUI 未就绪，请检查日志：$log" >&2
stop >&2
exit 1
