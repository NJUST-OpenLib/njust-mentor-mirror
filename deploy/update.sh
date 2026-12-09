#!/bin/sh
# 定时执行抓取、生成、发布。cron 与 systemd timer 都调用这一份。
# 时区固定为 Asia/Shanghai：产物里的时间戳是本地时间、不带时区，
# 机器本身用 UTC 也不会让页面上的时间差八小时。
set -eu

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TARGET="${PUBLISH_TARGET:-/srv/mentor-mirror/public}"
LOG="$ROOT/logs/update.log"

export TZ=Asia/Shanghai

mkdir -p "$ROOT/logs"
cd "$ROOT"

step() {
  printf '[%s] %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$1" >>"$LOG"
  shift
  if ! "$@" >>"$LOG" 2>&1; then
    printf '[%s] 失败：%s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*" >>"$LOG"
    exit 1
  fi
}

step "开始" date '+%Y-%m-%d %H:%M:%S'
step "抓取 node fetch.js" node fetch.js --out .
step "生成 node src/gen.js" node src/gen.js --in raw --out data
step "发布 $TARGET" ./deploy/publish.sh "$TARGET"
# 产物只保留站点目录那一份。构建输出（data、assets 与两个生成页）发布完就没用了，
# 留在程序目录等于同一份 200 MB 存两遍。browse.html 是源文件（gen 从程序目录复制到
# 站点），不能删。发布失败时脚本已在上一步退出，不会走到这里。
step "清理构建输出" rm -rf "$ROOT/data" "$ROOT/assets" "$ROOT/index.html" "$ROOT/api.html"
step "结束" date '+%Y-%m-%d %H:%M:%S'
