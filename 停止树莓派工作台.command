#!/bin/sh
cd "$(dirname "$0")" || exit 1
sh start.sh deploy_pi.py --stop
result=$?
if [ "$result" -ne 0 ] && [ -t 0 ]; then
  printf '停止未完成。按回车退出。'
  read -r answer
fi
exit "$result"
