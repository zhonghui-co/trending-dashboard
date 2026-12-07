"""Install the hourly user task on the machine that will run this copy."""
import argparse
import os
from pathlib import Path
import plistlib
import shlex
import subprocess
import sys
import shutil
import xml.etree.ElementTree as ET

if __package__:
    from . import pi_host
else:
    import pi_host

ROOT=Path(__file__).resolve().parents[1]
LABEL="local.zhixing.daily"


def mac_schedule_error(root):
    logs=root/"state"/"tushare"
    errors=logs/"schedule-errors.log"
    output=logs/"schedule.log"
    try:
        if output.is_file() and output.stat().st_mtime_ns>errors.stat().st_mtime_ns:
            return None
        with errors.open("rb") as stream:
            stream.seek(max(0,errors.stat().st_size-4096))
            lines=stream.read().decode("utf8",errors="replace").splitlines()
    except OSError:
        return None
    if lines and str(root/"jobs.py") in lines[-1] and "Operation not permitted" in lines[-1]:
        return "最近一次后台错误记录显示，macOS 拒绝定时任务读取项目里的 jobs.py。打开项目启动器可在前台更新。如需后台运行，可将整个项目移到主目录下的普通文件夹，再启用该目录的定时更新。"
    return None


def status():
    if (ROOT/"state/pi-installation").is_file():return pi_host.timer_status()
    if sys.platform=="darwin":
        tool="launchctl"
        command=[tool,"print","gui/"+str(os.getuid())+"/"+LABEL]
    elif sys.platform=="win32":
        tool="schtasks"
        command=[tool,"/Query","/TN",LABEL,"/XML"]
    else:
        tool="crontab"
        command=[tool,"-l"]
    if not shutil.which(tool):return {"available":False,"registered":False,"thisFolder":False,"tool":tool}
    result=subprocess.run(command,capture_output=True,timeout=8)
    raw=result.stdout
    if raw.startswith((b"\xff\xfe",b"\xfe\xff")):out=raw.decode("utf-16",errors="replace")
    elif raw.count(b"\x00")>8:out=raw.decode("utf-16-le",errors="replace")
    else:out=raw.decode("utf8",errors="replace")
    if tool=="schtasks" and result.returncode==0:
        try:out=" ".join(ET.fromstring(out).itertext())
        except ET.ParseError:pass
    active=result.returncode==0 and (tool!="crontab" or any(l.endswith("# "+LABEL) for l in out.splitlines()))
    return {"lastError":mac_schedule_error(ROOT) if sys.platform=="darwin" else None,"available":True,"registered":active,"thisFolder":active and (str(ROOT/"jobs.py") in out or shlex.quote(str(ROOT/"jobs.py")).replace("%","\\%") in out),"tool":tool}

def main():
    p=argparse.ArgumentParser()
    p.add_argument("--install",action="store_true")
    p.add_argument("--remove",action="store_true")
    a=p.parse_args()
    if a.install and a.remove:p.error("请选择安装或移除")
    if (ROOT/"state/pi-installation").is_file():
        if a.install or a.remove:pi_host.set_timer(a.install)
        else:print("北京时间 16:30 开始盘后检查。")
        return
    args=[sys.executable,"-X","utf8","-u",str(ROOT/"jobs.py"),"scheduled"]
    if not (a.install or a.remove):
        print("每小时执行",subprocess.list2cmdline(args));return
    if sys.platform=="win32":
        cmd=(["schtasks","/Delete","/TN",LABEL,"/F"] if a.remove else
             ["schtasks","/Create","/TN",LABEL,"/TR",subprocess.list2cmdline(args),"/SC","HOURLY","/F"])
        subprocess.run(cmd,check=True)
    elif sys.platform=="darwin":
        f=Path.home()/"Library"/"LaunchAgents"/(LABEL+".plist")
        domain="gui/"+str(os.getuid())
        subprocess.run(["launchctl","bootout",domain+"/"+LABEL],capture_output=True)
        if a.remove:
            f.unlink(missing_ok=True);return
        f.parent.mkdir(parents=True,exist_ok=True)
        state=ROOT/"state"/"tushare";state.mkdir(parents=True,exist_ok=True)
        with f.open("wb") as out:
            plistlib.dump(dict(Label=LABEL,ProgramArguments=args,StartInterval=3600,RunAtLoad=True,
                               StandardOutPath=str(state/"schedule.log"),StandardErrorPath=str(state/"schedule-errors.log")),out)
        subprocess.run(["launchctl","bootstrap",domain,str(f)],check=True)
    else:
        result=subprocess.run(["crontab","-l"],capture_output=True,text=True,env={**os.environ,"LC_ALL":"C"})
        if result.returncode and "no crontab" not in result.stderr.lower() and result.stderr.strip():
            raise SystemExit(result.stderr)
        lines=[l for l in result.stdout.splitlines() if not l.endswith("# "+LABEL)]
        if a.install:
            lines.append("15 * * * * "+shlex.join(args).replace("%","\\%")+" # "+LABEL)
        subprocess.run(["crontab","-"],input="\n".join(lines)+"\n",text=True,check=True)
    print("定时任务已"+("安装" if a.install else "移除"))
if __name__=="__main__":main()
