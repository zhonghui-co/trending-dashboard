"""Deploy this working copy to the Raspberry Pi described in the local project.json."""
import argparse
import contextlib
import datetime
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import re
import shlex
import socket
import subprocess
import sys
import tarfile
import tempfile
import urllib.request
import webbrowser

import package_product
from pi_window import LAN_NAME, PORT, YEARS, rolling_floor
import pi_seed
import pi_transfer

ROOT=Path(__file__).resolve().parent
REV=package_product.REVISION
ASKPASS="""#!/bin/sh
case "$1" in
  *assword:*) printf '%s\n' "$PI_SSH_PASSWORD" ;;
  *yes/no*) printf '%s\n' "$1" >/dev/tty && IFS= read -r answer </dev/tty && printf '%s\n' "$answer" ;;
  *) exit 1 ;;
esac
"""

def config(require_token=True):
    c=json.loads((ROOT/"project.json").read_text(encoding="utf8"))
    ssh=c["ssh"]
    host=ssh["host"]
    if not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9.-]*",host):raise ValueError("SSH 主机名无效。")
    user=ssh["user"]
    port=int(ssh.get("port",22))
    if not re.fullmatch(r"[a-zA-Z_][a-zA-Z0-9_-]*",user) or not 1<=port<=65535:raise ValueError("SSH 用户或端口无效。")
    folder=PurePosixPath(c["remoteDir"])
    if not folder.is_absolute() or len(folder.parts)<3 or ".." in folder.parts or any(ord(x)<32 for x in str(folder)):
        raise ValueError("请为 remoteDir 填写独立的绝对项目目录。")
    token=c.get("tushareKey") if require_token else None
    if require_token and (not isinstance(token,str) or not 1<=len(token)<=256 or any(not 33<=ord(x)<=126 for x in token)):
        raise ValueError("TuShare 密钥格式无效。")
    return host,port,user,str(folder),ssh.get("password",""),token

@contextlib.contextmanager
def connection(host,port,user,password,tmp):
    helper=tmp/"askpass";helper.write_text(ASKPASS);helper.chmod(0o700)
    sock=str(tmp/"ssh")
    args=["ssh","-F","/dev/null","-S",sock,"-o","ForwardAgent=no","-o","ConnectTimeout=8",
          "-o","ServerAliveInterval=20","-o","ServerAliveCountMax=3","-o","StrictHostKeyChecking=ask",
          "-o","PreferredAuthentications=publickey,password","-o","NumberOfPasswordPrompts=1","-p",str(port),"-l",user]
    env=dict(os.environ,PI_SSH_PASSWORD=password,SSH_ASKPASS=str(helper),SSH_ASKPASS_REQUIRE="force",DISPLAY="local",LC_ALL="C")
    subprocess.run(args+["-M","-N","-f",host],stdin=subprocess.DEVNULL,env=env,check=True)
    def remote(command,**kwargs):
        return subprocess.run(args+["-o","BatchMode=yes",host,command],check=True,**kwargs)
    try:yield remote
    finally:subprocess.run(args+["-O","exit",host],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)

def verify_lan_name(remote):
    # SSH can use a numeric address. Check the Mac's mDNS answer against the
    # Pi's own interfaces before stopping an existing workbench for upgrade.
    try:
        records=socket.getaddrinfo(LAN_NAME,PORT,socket.AF_INET,socket.SOCK_STREAM)
    except socket.gaierror as exc:
        raise RuntimeError(f"Mac 无法解析 {LAN_NAME}，请确认已连接树莓派所在局域网。") from exc
    resolved={r[4][0] for r in records}
    addresses=set(remote("hostname -I",stdout=subprocess.PIPE,text=True).stdout.split())
    if not resolved or not resolved<=addresses:
        raise RuntimeError(f"{LAN_NAME} 的 IPv4 地址与当前 SSH 目标不一致，部署已停止。")


def payload(runtime,seed,preview_root=None):
    files=set(package_product.application_files())
    files.update(f for f in (ROOT/"assets/reading").glob("*") if re.fullmatch(r"[a-f0-9]{16}\.(pdf|txt)",f.name))
    if (ROOT/"assets/course.html").is_file():files.add(ROOT/"assets/course.html")
    if runtime:
        archive=ROOT/"runtime"/(runtime+".tar.gz")
        manifest=dict(line.split()[:2] for line in (ROOT/"runtime/manifest.tsv").read_text().splitlines())
        if not archive.is_file() or hashlib.sha256(archive.read_bytes()).hexdigest()!=manifest.get(runtime):
            raise ValueError("树莓派需要 Python 3.9+ 或对应的完整运行时。")
        files.add(archive)
    pointer=ROOT/"data/current.js"
    if seed and pointer.is_file():
        version=json.loads(pointer.read_text().split("=",1)[1].strip().rstrip(";"))
        if version:
            if not isinstance(version,str) or not REV.fullmatch(version):raise ValueError("本机当前快照编号无效。")
            folder=ROOT/"data/releases"/version
            cat=json.loads((folder/"catalog.js").read_text().split("=",1)[1].strip().rstrip(";"))
            if cat.get("version")!=version:raise ValueError("快照目录与版本不符。")
            if preview_root is not None and pi_seed.first_day(cat)<rolling_floor():
                data=preview_root/"data"
                preview=pi_seed.compact(folder,data,rolling_floor())
                if preview:
                    files.update((data/"releases"/preview).iterdir())
                    files.add(data/"current.js")
                return sorted(files)
            parts={s[2] for s in cat["stocks"]}
            if cat.get("nameHistoryPart") is not None:parts.add(cat["nameHistoryPart"])
            for years in (cat.get("chartHistory") or {}).get("pages",{}).values():parts.update(years.values())
            names={"ALL.js","L1.js","L2.js","L3.js","catalog.js","scanner.js"}|{"s%d.js"%n for n in parts}
            from snapshot_integrity import valid
            if not valid(folder,names):raise ValueError("本机快照未通过完整性校验。可用 --empty 在树莓派直接初始化。")
            files.update(folder/n for n in names|{"checksums.json"})
            files.add(pointer)
    return sorted(files)

PROBE="""set -eu
test "$(uname -s)" = Linux || { echo '目标系统需为 Linux' >&2; exit 1; }
cd "$1" 2>/dev/null && {
    if [ -n "$(ls -A)" ] && ! { [ -f server.py ] && [ -f assets/domain.js ] && [ -f jobs.py ]; }; then
        echo '目标目录含有其他内容，请为 remoteDir 选择独立目录。' >&2; exit 1
    fi
}
if python3 -c 'import ssl,sqlite3,sys;sys.exit(sys.version_info < (3,9))' >/dev/null 2>&1; then echo system
else
    case "$(uname -m):$(getconf LONG_BIT)" in
        aarch64:64|arm64:64) cpu=aarch64;; x86_64:64) cpu=x86_64;;
        *) echo '此系统需要可用的 Python 3.9+（含 sqlite3 和 ssl）。' >&2;exit 1;;
    esac
    abi=gnu; if ldd --version 2>&1 | grep -qi musl; then abi=musl; fi
    echo "$cpu-unknown-linux-$abi"
fi
if [ -s "$1/state/tushare/pi-import.json" ]; then echo seeded
elif [ -s "$1/state/tushare/market.sqlite" ] || grep -Eq '[0-9]{8}-[0-9a-f]{8}' "$1/data/current.js" 2>/dev/null; then echo existing; else echo fresh; fi
"""
UPLOAD="""set -eu
umask 077
mkdir -p "$1"
stage=$(mktemp -d "$1/.pi-deploy.XXXXXXXX")
trap 'rm -rf -- "$stage"' EXIT
trap 'exit 129' HUP
trap 'exit 143' TERM
echo '树莓派正在接收并解压部署包…' >&2
tar -xzf - -C "$stage"
echo '接收完毕，正在树莓派核验文件与现有行情日期…' >&2
sh "$stage/start.sh" scheduler/pi_host.py verify "$1"
if [ -f "$1/scheduler/pi_host.py" ]; then
    echo '核验通过，正在停止工作台和本项目的数据任务…' >&2
    sh "$1/start.sh" - <"$stage/scheduler/pi_stop.py"
fi
echo '正在安装程序并切换行情…' >&2
sh "$stage/start.sh" scheduler/pi_host.py install "$1"
"""
KEY="""set -eu
umask 077
tmp=$(mktemp "$1/.tushare.XXXXXXXX")
trap 'rm -f -- "$tmp"' EXIT
cat >"$tmp"
mv -f -- "$tmp" "$1/tushare.key"
"""

def shell(script,folder):
    return shlex.join(["sh","-c",script,"pi-deploy",folder])

def import_state(remote,folder,doc):
    script='''set -eu
if [ ! -d "$1" ]; then echo upload; exit 0; fi
cd "$1" || exit 1
if [ -f "state/.pi-incoming-$2/pi-import.json" ]; then echo resume
elif [ -f state/pi-import-pending.json ]; then echo journal; cat state/pi-import-pending.json
elif [ -s state/tushare/market.sqlite ] && [ -s state/tushare/stocks.sqlite ] && [ -s state/tushare/verified.json ] && [ -s state/tushare/pi-import.json ] && grep -Fxq "window.TRelease=\\"$2\\";" data/current.js; then
    echo active; cat state/tushare/pi-import.json
else echo upload
fi'''
    command=shlex.join(["sh","-c",script,"pi-import",folder,doc["version"]])
    mode,_,details=remote(command,stdout=subprocess.PIPE,text=True).stdout.partition("\n")
    if mode=="journal" and json.loads(details).get("version")==doc["version"]:return "resume"
    if mode=="active" and json.loads(details)==doc:return "active"
    return "resume" if mode=="resume" else "upload"

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--open",action="store_true",help="成功后打开浏览器")
    p.add_argument("--empty",action="store_true",help="首次只传应用，由树莓派拉取行情")
    p.add_argument("--import-data",action="store_true",help="从 Mac 导入核验过的滚动八年数据库、指标和快照")
    p.add_argument("--prepare-data",action="store_true",help="仅在 Mac 生成可复用的八年行情导入包")
    p.add_argument("--stop",action="store_true",help="停止已部署的工作台和行情任务，关闭自动启动")
    args=p.parse_args()
    if sum((args.empty,args.stop,args.import_data,args.prepare_data))>1 or (args.stop or args.prepare_data) and args.open:
        p.error("请选择一种部署模式。")
    if args.prepare_data:
        print("已准备八年行情",pi_transfer.build_cache())
        return
    host,port,user,folder,password,token=config(require_token=not args.stop)
    print(f"连接 {user}@{host}:{port} → {folder}",flush=True)
    with tempfile.TemporaryDirectory(prefix="pi-",dir="/tmp") as path:
        tmp=Path(path)
        with connection(host,port,user,password,tmp) as remote:
            if args.stop:
                with (ROOT/"scheduler/pi_stop.py").open("rb") as source:
                    remote(shlex.join(["sh",folder+"/start.sh","-"]),stdin=source)
                return
            verify_lan_name(remote)
            runtime,state=remote(shell(PROBE,folder),stdout=subprocess.PIPE,text=True).stdout.strip().splitlines()
            preview_root=tmp/"preview"
            include_data=args.import_data or (state!="seeded" and not args.empty and (ROOT/"state/tushare/verified.json").is_file())
            bundle=pi_transfer.build_cache() if include_data else None
            requested_version=None
            resume=None
            if bundle:
                manifest=pi_transfer.read(bundle/"manifest.json")
                requested_version=manifest["version"]
                print("八年行情",manifest["first"],"至",manifest["last"],manifest["days"],"个交易日。",flush=True)
                mode=import_state(remote,folder,manifest)
                if mode=="resume":
                    print("发现上次导入已落盘的行情，将在树莓派重新校验并继续切换。",flush=True)
                    resume=tmp/"pi-resume.json"
                    pi_transfer.write(resume,dict(manifest=manifest,releaseHash=pi_transfer.digest(bundle/"data/releases"/requested_version/"checksums.json")))
                    bundle=None
                elif mode=="active":
                    print("树莓派已有这一版行情，继续更新程序和定时任务。",flush=True)
                    bundle=None
            files=payload(None if runtime=="system" else runtime,not requested_version and state=="fresh" and not args.empty,preview_root)
            if bundle:files.extend(pi_transfer.manifest_files(bundle))
            size=sum(f.stat().st_size for f in files)
            if bundle:
                disk=remote(shell('p=$1; while [ ! -d "$p" ]; do p=$(dirname "$p"); done; df -Pk "$p" | tail -1',folder),stdout=subprocess.PIPE,text=True)
                available=int(disk.stdout.split()[3])*1024
                print(f"树莓派可用 {available/1024**3:.2f} GiB，本次导入需 {size/1024**3+1.5:.2f} GiB（含预留空间）。",flush=True)
                if available<size+1536*1024**2:raise ValueError(f"需要 {size/1024**3:.2f} GiB 导入空间另加 1.5 GiB 余量，当前可用 {available/1024**3:.2f} GiB。")
            print(f"正在 Mac 打包 {size/1024**2:.0f} MiB 文件…",flush=True)
            archive=tmp/"app.tar.gz"
            with tarfile.open(archive,"w:gz",compresslevel=1) as tar:
                for f in files:
                    base=preview_root if preview_root in f.parents else ROOT
                    arcname=Path("pi-data")/f.relative_to(bundle) if bundle and bundle in f.parents else f.relative_to(base)
                    tar.add(f,arcname=arcname,recursive=False)
                if resume:tar.add(resume,arcname=resume.name,recursive=False)
            print(f"开始通过 SSH 上传压缩包（{archive.stat().st_size/1024**2:.0f} MiB）…",flush=True)
            with archive.open("rb") as stream:remote(shell(UPLOAD,folder),stdin=stream)
            print("安装完成，正在配置服务并检查北京时间 16:30 的更新任务…",flush=True)
            remote(shell(KEY,folder),input=(token+"\n").encode())
            launch=shlex.join(["sh",folder+"/start.sh","scheduler/pi_host.py","start"])
            result=json.loads(remote(launch,stdout=subprocess.PIPE,text=True).stdout)
            if result["port"]!=PORT:raise RuntimeError("树莓派没有在 8765 端口就绪。")
            schedule=result.get("schedule",{})
            if not (schedule.get("registered") and schedule.get("thisFolder") and schedule.get("beijingClose")=="16:30"):
                raise RuntimeError("工作台已启动，树莓派 16:30 定时任务尚未启用。")
            url=f"http://{LAN_NAME}:{PORT}/"
            print("树莓派本机健康检查通过。",url,flush=True)
            client=urllib.request.build_opener(urllib.request.ProxyHandler({}))
            with client.open(url+"api/status",timeout=10) as response:public=json.load(response)
            with client.open(url,timeout=10) as response:page=response.read()
            if public.get("app")!="zhixing-eod" or not public.get("lanEnabled") or not public.get("historyFloor") or b"assets/app.js" not in page:
                raise RuntimeError("Mac 局域网访问核验失败。")
            if (public.get("piClose") or {}).get("time")!="16:30":raise RuntimeError("局域网服务的盘后时间尚未更新。")
            if requested_version and public.get("version")!=requested_version:
                raise RuntimeError("局域网首页的行情版本与导入包不符。")
            print("局域网访问已核验",url,"\n行情版本",public.get("version") or "首次初始化中",
                  "\n服务管理",result["mode"],"\n盘后任务：北京时间 16:30（已启用）","\n行情范围：滚动八年，自 "+public["historyFloor"]+" 起","\n可用磁盘 %.1f GiB"%result["freeGiB"],flush=True)
            receipt=ROOT/"state/pi-deployment.json"
            receipt.parent.mkdir(exist_ok=True)
            record=dict(url=url,schedule=schedule,importedVersion=requested_version,historyYears=YEARS,historyFloor=public["historyFloor"],mode=result["mode"],version=public.get("version"),freeGiB=result["freeGiB"],
                        checkedAt=datetime.datetime.now(datetime.timezone.utc).isoformat())
            with tempfile.NamedTemporaryFile(mode="w",encoding="utf8",dir=receipt.parent,delete=False) as f:
                json.dump(record,f,ensure_ascii=False)
            os.replace(f.name,receipt)
            if args.open:webbrowser.open(url)

if __name__=="__main__":
    try:main()
    except subprocess.CalledProcessError as exc:sys.exit("SSH 或树莓派操作失败，退出码 "+str(exc.returncode)+"。请查看上方信息。")
    except (OSError,ValueError,KeyError,RuntimeError) as exc:sys.exit(str(exc))
