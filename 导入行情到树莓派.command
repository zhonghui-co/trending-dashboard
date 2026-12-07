#!/bin/bash
cd "$(dirname "$0")" || exit 1
umask 077
mkdir -p state || exit 1
log="$PWD/state/pi-import.log"
touch "$log" || exit 1
set -o pipefail
{
  printf '\n%s 开始导入树莓派行情\n' "$(date '+%F %T %z')"
  sh start.sh -u deploy_pi.py --import-data --open
} 2>&1 | tee -a "$log"
result=$?
if [ "$result" -ne 0 ]; then
  printf '导入未完成（退出码 %s）。日志保存于 %s\n' "$result" "$log" | tee -a "$log"
  if [ -t 0 ]; then
    printf '按回车退出。'
    read -r answer
  fi
fi
exit "$result"
