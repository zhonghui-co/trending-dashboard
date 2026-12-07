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
import subprocess
import sys
import tarfile
import tempfile
import urllib.request
import webbrowser

import package_product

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

def payload(runtime,seed):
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
if [ -s "$1/state/tushare/market.sqlite" ] || grep -Eq '[0-9]{8}-[0-9a-f]{8}' "$1/data/current.js" 2>/dev/null; then echo existing; else echo fresh; fi
"""
UPLOAD="""set -eu
umask 077
mkdir -p "$1"
stage=$(mktemp -d "$1/.pi-deploy.XXXXXXXX")
trap 'rm -rf -- "$stage"' EXIT
tar -xzf - -C "$stage"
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

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--open",action="store_true",help="成功后打开浏览器")
    p.add_argument("--empty",action="store_true",help="首次只传应用，由树莓派拉取行情")
    p.add_argument("--stop",action="store_true",help="停止已部署的工作台和行情任务，关闭自动启动")
    args=p.parse_args()
    if args.stop and (args.open or args.empty):p.error("--stop 须单独使用")
    host,port,user,folder,password,token=config(require_token=not args.stop)
    print(f"连接 {user}@{host}:{port} → {folder}",flush=True)
    with tempfile.TemporaryDirectory(prefix="pi-",dir="/tmp") as path:
        tmp=Path(path)
        with connection(host,port,user,password,tmp) as remote:
            if args.stop:
                with (ROOT/"scheduler/pi_stop.py").open("rb") as source:
                    remote(shlex.join(["sh",folder+"/start.sh","-"]),stdin=source)
                return
            runtime,state=remote(shell(PROBE,folder),stdout=subprocess.PIPE,text=True).stdout.strip().splitlines()
            files=payload(None if runtime=="system" else runtime,state=="fresh" and not args.empty)
            size=sum(f.stat().st_size for f in files)
            print(f"正在准备并上传 {size/1024**2:.0f} MiB 文件。",flush=True)
            archive=tmp/"app.tar.gz"
            with tarfile.open(archive,"w:gz",compresslevel=1) as tar:
                for f in files:tar.add(f,arcname=f.relative_to(ROOT),recursive=False)
            with archive.open("rb") as stream:remote(shell(UPLOAD,folder),stdin=stream)
            remote(shell(KEY,folder),input=(token+"\n").encode())
            launch=shlex.join(["sh",folder+"/start.sh","scheduler/pi_host.py","start"])
            result=json.loads(remote(launch,stdout=subprocess.PIPE,text=True).stdout)
            url=f"http://{host}:{result['port']}/"
            print("树莓派本机健康检查通过。",url,flush=True)
            client=urllib.request.build_opener(urllib.request.ProxyHandler({}))
            with client.open(url+"api/status",timeout=10) as response:public=json.load(response)
            with client.open(url,timeout=10) as response:page=response.read()
            if public.get("app")!="zhixing-eod" or not public.get("lanEnabled") or b"assets/app.js" not in page:
                raise RuntimeError("Mac 局域网访问核验失败。")
            print("局域网访问已核验",url,"\n行情版本",public.get("version") or "首次初始化中",
                  "\n服务管理",result["mode"],"\n可用磁盘 %.1f GiB"%result["freeGiB"],flush=True)
            receipt=ROOT/"state/pi-deployment.json"
            receipt.parent.mkdir(exist_ok=True)
            record=dict(url=url,mode=result["mode"],version=public.get("version"),freeGiB=result["freeGiB"],
                        checkedAt=datetime.datetime.now(datetime.timezone.utc).isoformat())
            with tempfile.NamedTemporaryFile(mode="w",encoding="utf8",dir=receipt.parent,delete=False) as f:
                json.dump(record,f,ensure_ascii=False)
            os.replace(f.name,receipt)
            if args.open:webbrowser.open(url)

if __name__=="__main__":
    try:main()
    except subprocess.CalledProcessError as exc:sys.exit("SSH 或树莓派操作失败，退出码 "+str(exc.returncode)+"。请查看上方信息。")
    except (OSError,ValueError,KeyError,RuntimeError) as exc:sys.exit(str(exc))
