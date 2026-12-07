"""Install a staged application and supervise it on a Raspberry Pi."""
import hashlib
import json
import os
import re
from pathlib import Path
import shlex
import shutil
import signal
import subprocess
import sys
import tempfile
import time
import urllib.request

ROOT=Path(__file__).resolve().parents[1]

def install(stage,dest):
    stage=stage.resolve()
    dest=dest.resolve()
    if stage.parent!=dest or not stage.name.startswith(".pi-deploy."):
        raise ValueError("部署暂存目录与项目目录不匹配。")
    for name in ("index.html","server.py","jobs.py","assets/domain.js","scheduler/pi_host.py"):
        if not (stage/name).is_file():raise ValueError("部署包缺少 "+name)
    for directory,children,files in os.walk(stage):
        base=Path(directory)
        if base==stage:
            children[:]=[name for name in children if name in ("engine","assets","scheduler","runtime","tests")]
        if base==stage/"runtime":children[:]=[]  # start.sh may have unpacked its staging interpreter.
        children[:]=[name for name in children if name!="__pycache__"]
        for name in files:
            rel=(base/name).relative_to(stage)
            if rel.parts[0].startswith(".") or name in ("project.json","tushare.key","pi-resume.json") or name.endswith(".pyc"):continue
            target=dest/rel
            target.parent.mkdir(parents=True,exist_ok=True)
            os.replace(base/name,target)
    atomic_text(dest/"state/pi-installation","rolling-8y\n")
    if (stage/"pi-resume.json").is_file():
        sys.path.insert(0,str(dest/"engine"))
        import pi_transfer
        pi_transfer.resume_install(dest,pi_transfer.read(stage/"pi-resume.json"),activate=True)
        return
    if (stage/"pi-data/manifest.json").is_file():
        sys.path.insert(0,str(dest/"engine"))
        import pi_transfer
        pi_transfer.install(stage/"pi-data",dest)
        return
    pointer=stage/"data/current.js"
    if pointer.is_file():
        active=dest/"data/current.js"
        old=active.read_text() if active.is_file() else ""
        if (dest/"state/tushare/market.sqlite").is_file() or ("window.TRelease=" in old and "null" not in old):return
        rev=json.loads(pointer.read_text().split("=",1)[1].strip().rstrip(";"))
        if not isinstance(rev,str) or not re.fullmatch(r"[0-9]{8}-[0-9a-f]{8}",rev):raise ValueError("快照编号无效。")
        releases=dest/"data/releases";releases.mkdir(parents=True,exist_ok=True)
        if not (releases/rev).exists():os.rename(stage/"data/releases"/rev,releases/rev)
        else:
            sys.path.insert(0,str(dest/"engine"))
            import snapshot_integrity
            manifest=json.loads((stage/"data/releases"/rev/"checksums.json").read_text())
            if not snapshot_integrity.valid(releases/rev,set(manifest)):raise ValueError("目标目录已有同编号残缺快照。")
        os.replace(pointer,active)

def run(argv,**kwargs):
    return subprocess.run(argv,check=True,**kwargs)

def quiet(argv):
    return subprocess.run(argv,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL).returncode==0

def atomic_text(path,text):
    path.parent.mkdir(parents=True,exist_ok=True)
    with tempfile.NamedTemporaryFile(mode="w",encoding="utf8",dir=path.parent,delete=False) as f:
        f.write(text)
    os.replace(f.name,path)

def managed_status():
    client=urllib.request.build_opener(urllib.request.ProxyHandler({}))
    identity=hashlib.sha256(os.fsencode(str(ROOT))).hexdigest()[:24]
    ports=(8765,) if (ROOT/"state/pi-installation").is_file() else range(8765,8773)
    for port in ports:
        try:
            with client.open(f"http://127.0.0.1:{port}/api/status",timeout=.8) as f:state=json.load(f)
            if state.get("instance")==identity and state.get("app")=="zhixing-eod" and state.get("lanEnabled"):
                return port
        except (OSError,ValueError):pass
    return None

def unit_arg(value):
    return '"'+str(value).replace('\\','\\\\').replace('"','\\"').replace('%','%%').replace('$','$$')+'"'

def named_job():
    return "trending-trade-"+hashlib.sha256(os.fsencode(str(ROOT))).hexdigest()[:10]

def existing_cron():
    p=subprocess.run(["crontab","-l"],capture_output=True,text=True,env=dict(os.environ,LC_ALL="C"))
    if p.returncode and "no crontab" not in p.stderr.lower():raise RuntimeError("无法读取当前用户的 crontab。")
    return p.stdout.splitlines()

def systemd(label):
    folder=Path(os.environ.get("XDG_CONFIG_HOME") or Path.home()/".config")/"systemd/user"
    start="/bin/sh "+unit_arg(ROOT/"start.sh")
    svc=label+".service";job=label+"-data"
    atomic_text(folder/svc,"[Unit]\nDescription=Trending Trade LAN dashboard\n[Service]\nExecStart="+start+
                " server.py\nRestart=on-failure\nRestartSec=5\n[Install]\nWantedBy=default.target\n")
    atomic_text(folder/(job+".service"),"[Unit]\nDescription=Trending Trade daily data\n[Service]\nType=oneshot\nExecStart="+
                start+" jobs.py scheduled\nSuccessExitStatus=75\n")
    atomic_text(folder/(job+".timer"),"[Unit]\nDescription=Beijing market close and late data checks\n[Timer]\n"+
                "OnCalendar=*-*-* 16:30,40,50:00 Asia/Shanghai\nOnCalendar=*-*-* 17:00,15:00 Asia/Shanghai\n"+
                "OnCalendar=*-*-* 18:00:00 Asia/Shanghai\nAccuracySec=1s\nPersistent=true\n[Install]\nWantedBy=timers.target\n")
    ctl=["systemctl","--user"]
    run(ctl+["daemon-reload"]);run(ctl+["enable",svc]);run(ctl+["restart",svc])
    run(ctl+["enable","--now",job+".timer"])
    run(ctl+["restart",job+".timer"])
    return "systemd 用户服务（开机启动）"

def tick_line(label):
    command=shlex.join(["/bin/sh",str(ROOT/"start.sh")])
    log=shlex.quote(str(ROOT/"state/tushare/pi-daily.log"))
    return ("*/5 * * * * "+command+" scheduler/pi_host.py tick >> "+log+" 2>&1").replace("%","\\%")+" # "+label


def timer_status():
    label=named_job()
    unit=label+"-data.timer"
    config=Path(os.environ.get("XDG_CONFIG_HOME") or Path.home()/".config")/"systemd/user"
    if (config/unit).is_file() and shutil.which("systemctl"):
        enabled=quiet(["systemctl","--user","is-enabled",unit])
        active=quiet(["systemctl","--user","is-active",unit])
        return dict(available=True,registered=enabled and active,thisFolder=enabled and active,tool="systemd",beijingClose="16:30")
    has_cron=bool(shutil.which("crontab"))
    active=has_cron and tick_line(label) in existing_cron()
    return dict(available=has_cron,registered=active,thisFolder=active,tool="crontab",beijingClose="16:30")


def set_timer(install):
    label=named_job()
    status=timer_status()
    if status["tool"]=="systemd":
        run(["systemctl","--user","enable" if install else "disable","--now",label+"-data.timer"])
    elif status["available"]:
        tick=tick_line(label)
        lines=[l for l in existing_cron() if l!=tick and not has_daily([l])]
        if install:lines.append(tick)
        run(["crontab","-"],input="".join(l+"\n" for l in lines),text=True)
    else:raise RuntimeError("未找到可用的树莓派定时任务服务。")


def cron_start(label):
    lines=existing_cron()
    marker=" # "+label
    lines=[line for line in lines if not line.endswith(marker) and not has_daily([line])]
    command=shlex.join(["/bin/sh",str(ROOT/"start.sh")])
    state=ROOT/"state/tushare";state.mkdir(parents=True,exist_ok=True)
    log=shlex.quote(str(state/"pi-web.log"))
    lines.append(("@reboot "+command+" scheduler/pi_host.py detached >> "+log+" 2>&1").replace("%","\\%")+marker)
    lines.append(tick_line(label))
    run(["crontab","-"],input="\n".join(lines)+"\n",text=True)
    start_detached()
    return "用户 crontab（@reboot 启动）"

def start_stamp(pid):
    # Field 22 of /proc/PID/stat distinguishes PID reuse after a server exit.
    return Path(f"/proc/{pid}/stat").read_text().rsplit(")",1)[1].split()[19]

def stop_previous_detached():
    marker=ROOT/"state/tushare/pi-web.pid"
    if not marker.is_file():return
    try:
        pid,stamp=marker.read_text().split()
        pid=int(pid)
        if pid>1 and start_stamp(pid)==stamp and Path(f"/proc/{pid}/cwd").resolve()==ROOT:
            os.kill(pid,signal.SIGTERM)
            for _ in range(30):
                if not managed_status():break
                time.sleep(.2)
    except (FileNotFoundError,ProcessLookupError,ValueError):pass
    marker.unlink(missing_ok=True)

def start_detached():
    if managed_status():return
    state=ROOT/"state/tushare";state.mkdir(parents=True,exist_ok=True)
    with (state/"pi-web.log").open("ab") as out:
        proc=subprocess.Popen(["/bin/sh",str(ROOT/"start.sh"),"server.py"],cwd=ROOT,
            stdin=subprocess.DEVNULL,stdout=out,stderr=out,start_new_session=True)
    atomic_text(state/"pi-web.pid",f"{proc.pid} {start_stamp(proc.pid)}")

def has_daily(lines):
    for line in lines:
        if line.endswith("# local.zhixing.daily"):
            try:args=shlex.split(line.replace(r"\%","%"),comments=True)
            except ValueError:continue
            if args[-2:]==[str(ROOT/"jobs.py"),"scheduled"]:return True
    return False

def supervise():
    sys.path.insert(0,str(ROOT/"engine"))
    import pi_window, pi_seed, pi_transfer
    pi_transfer.recover(ROOT)
    pi_seed.limit_active(ROOT/"data",pi_window.rolling_floor())
    uid=str(os.getuid())
    if Path("/run/user/"+uid).is_dir():os.environ.setdefault("XDG_RUNTIME_DIR","/run/user/"+uid)
    label=named_job()
    system=shutil.which("systemctl") and shutil.which("loginctl")
    if system:
        import pwd
        login=pwd.getpwuid(os.getuid()).pw_name
        def linger():
            p=subprocess.run(["loginctl","show-user",login,"-p","Linger","--value"],capture_output=True,text=True)
            return p.returncode==0 and p.stdout.strip()=="yes"
        if not linger() and not quiet(["loginctl","--no-ask-password","enable-linger",login]) and shutil.which("sudo"):
            quiet(["sudo","-n","loginctl","enable-linger",login])
        system=linger() and quiet(["systemctl","--user","show-environment"])
    stop_previous_detached()
    if system:
        try:
            lines=existing_cron() if shutil.which("crontab") else []
        except (OSError,RuntimeError):
            print("现有 crontab 无法读取，保留原表并使用 systemd 数据任务。",file=sys.stderr)
            lines=[]
        mode=systemd(label)
        retained=[l for l in lines if not l.endswith(" # "+label) and not has_daily([l])]
        if retained!=lines:run(["crontab","-"],input="".join(l+"\n" for l in retained),text=True)
    elif shutil.which("crontab"):
        mode=cron_start(label)
    else:
        start_detached()
        mode="后台运行；本机缺少可用的开机服务和定时任务"
    for _ in range(45):
        port=managed_status()
        if port:
            print(json.dumps(dict(port=port,mode=mode,schedule=timer_status(),freeGiB=shutil.disk_usage(ROOT).free/1024**3),ensure_ascii=False))
            return
        time.sleep(1)
    raise RuntimeError("服务已启动但健康检查超时，请检查用户服务日志或 state/tushare/pi-web.log。")

if __name__=="__main__":
    if sys.argv[1:2]==["verify"] and len(sys.argv)==3:
        sys.path.insert(0,str(ROOT/"engine"))
        import pi_transfer
        if (ROOT/"pi-data/manifest.json").exists():
            doc=pi_transfer.verify(ROOT/"pi-data")
            pi_transfer.check_target(Path(sys.argv[2]),doc)
        elif (ROOT/"pi-resume.json").is_file():
            pi_transfer.resume_install(Path(sys.argv[2]),pi_transfer.read(ROOT/"pi-resume.json"))
    elif sys.argv[1:2]==["install"] and len(sys.argv)==3:install(ROOT,Path(sys.argv[2]))
    elif sys.argv[1:]==["start"]:supervise()
    elif sys.argv[1:]==["tick"]:
        sys.path.insert(0,str(ROOT/"engine"))
        import pi_close,store
        now=store.day_cn()
        if (now.hour,now.minute) in pi_close.SLOTS:
            os.execv(sys.executable,[sys.executable,str(ROOT/"jobs.py"),"scheduled"])
    elif sys.argv[1:]==["detached"]:start_detached()
    else:raise SystemExit("用法：pi_host.py install 目标目录 | start")
