#!/bin/sh
set -eu
cd "$(dirname "$0")"
export PYTHONUTF8=1
launch() {
  python_bin=$1; shift
  if [ "$#" -eq 0 ]; then set -- server.py --open; fi
  exec "$python_bin" -X utf8 "$@"
}
if command -v python3 >/dev/null 2>&1 && python3 -c 'import sqlite3,ssl,sys;sys.exit(sys.version_info < (3,9))' >/dev/null 2>&1; then
  launch python3 "$@"
fi
case "$(uname -m)" in arm64|aarch64) cpu=aarch64;; x86_64|amd64) cpu=x86_64;; *) echo "此架构请安装 Python 3.9+，然后重新打开。"; exit 1;; esac
case "$(uname -s)" in
  Darwin) target="$cpu-apple-darwin";;
  Linux) target="$cpu-unknown-linux-gnu"; if ldd --version 2>&1 | grep -qi musl; then target="$cpu-unknown-linux-musl"; fi;;
  *) exit 1;;
esac
folder="runtime/local-$target"
if [ ! -x "$folder/python/bin/python3" ]; then
  file="runtime/$target.tar.gz"
  sum=$(awk -v t="$target" '$1==t {print $2}' runtime/manifest.tsv)
  test -f "$file" && test -n "$sum" || { echo "当前架构需 Python 3.9+ 或完整运行包。"; exit 1; }
  if command -v sha256sum >/dev/null; then actual=$(sha256sum "$file"); else actual=$(shasum -a 256 "$file"); fi
  test "${actual%% *}" = "$sum" || { echo "运行组件校验失败。"; exit 1; }
  temp=$(mktemp -d "runtime/unpack.XXXXXX")
  trap 'rm -rf "$temp"' EXIT
  tar -xzf "$file" -C "$temp"
  if ! [ -d "$folder" ]; then mv "$temp" "$folder"; fi
fi
launch "$folder/python/bin/python3" "$@"
