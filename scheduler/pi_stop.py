"""Stop the selected Pi installation. Also runs over SSH stdin on older installations."""
import errno
import os
from pathlib import Path
import shlex
import shutil
import signal
import subprocess
import sys
import time

if __package__:
    from . import pi_host
else:
    # start.sh sets cwd to the selected project, including when reading SSH stdin.
    sys.path.insert(0, str(Path.cwd()/"scheduler"))
    import pi_host


def unit_state(name):
    result = subprocess.run(
        ["systemctl", "--user", "show", name, "--property=LoadState,ActiveState,UnitFileState"],
        capture_output=True, text=True,
    )
    fields = dict(line.split("=", 1) for line in result.stdout.splitlines() if "=" in line)
    if fields.get("LoadState") == "not-found":
        return None
    if result.returncode or not fields.get("ActiveState"):
        raise RuntimeError(f"无法核验 systemd 单元 {name}。{result.stderr.strip()}")
    return fields


def stop_units(label):
    config = Path(os.environ.get("XDG_CONFIG_HOME") or Path.home()/".config")/"systemd/user"
    names = (label+"-data.timer", label+".service", label+"-data.service")
    installed = any((config/name).is_file() for name in names)
    if not shutil.which("systemctl") or not pi_host.quiet(["systemctl", "--user", "show-environment"]):
        if installed:
            raise RuntimeError("已找到本项目的 systemd 单元，但无法连接用户服务管理器。")
        return
    for name in names:
        if unit_state(name) is None:
            continue
        if name.endswith("-data.service"):
            pi_host.run(["systemctl", "--user", "stop", name])
        else:
            pi_host.run(["systemctl", "--user", "disable", "--now", name])
        state = unit_state(name)
        if state and (state["ActiveState"] not in ("inactive", "failed")
                      or state.get("UnitFileState") not in ("disabled", "static", "masked", "masked-runtime")):
            raise RuntimeError(f"{name} 的停止状态未通过核验。")


def project_cron(line, label, root):
    if line.endswith(" # "+label):
        return True
    if not line.endswith("# local.zhixing.daily"):
        return False
    try:
        args = shlex.split(line.replace(r"\%", "%"), comments=True)
    except ValueError:
        return False
    return args[-2:] == [str(root/"jobs.py"), "scheduled"]


def stop_cron(label, root):
    if not shutil.which("crontab"):
        return
    before = pi_host.existing_cron()
    remaining = [line for line in before if not project_cron(line, label, root)]
    if remaining != before:
        pi_host.run(["crontab", "-"], input="".join(line+"\n" for line in remaining), text=True)
        if any(project_cron(line, label, root) for line in pi_host.existing_cron()):
            raise RuntimeError("本项目仍有 crontab 启动条目。")


def project_script(proc, root):
    if proc.stat().st_uid != os.getuid():
        return None
    args = [os.fsdecode(x) for x in (proc/"cmdline").read_bytes().split(b"\0") if x]
    if not args or not (proc/"exe").resolve(strict=True).name.startswith("python"):
        return None
    args = args[1:]
    while args:
        if args[:2] == ["-X", "utf8"]:
            args = args[2:]
        elif args[0] in ("-u", "-B"):
            args = args[1:]
        else:
            break
    if not args or Path(args[0]).name not in ("server.py", "jobs.py"):
        return None
    script = (proc/"cwd"/args[0]).resolve(strict=True)
    return script if script.parent == root else None


def workers(root):
    result = []
    for proc in Path("/proc").iterdir():
        if not proc.name.isdecimal():
            continue
        try:
            pid = int(proc.name)
            stamp = pi_host.start_stamp(pid)
            if project_script(proc, root) and stamp == pi_host.start_stamp(pid):
                result.append((pid, stamp))
        except (FileNotFoundError, PermissionError, ProcessLookupError):
            continue
    return result


def terminate(pid, stamp, root):
    proc = Path("/proc")/str(pid)
    try:
        # Pin the process identity where the Pi kernel supports pidfds.
        fd = None
        if hasattr(os, "pidfd_open") and hasattr(signal, "pidfd_send_signal"):
            try:
                fd = os.pidfd_open(pid)
            except OSError as exc:
                if exc.errno != errno.ENOSYS:
                    raise
        try:
            if pi_host.start_stamp(pid) != stamp or not project_script(proc, root):
                return
            if fd is None:
                os.kill(pid, signal.SIGTERM)
            else:
                signal.pidfd_send_signal(fd, signal.SIGTERM)
        finally:
            if fd is not None:
                os.close(fd)
    except (FileNotFoundError, ProcessLookupError):
        pass


def stop():
    root = pi_host.ROOT
    runtime = Path("/run/user")/str(os.getuid())
    if runtime.is_dir():
        os.environ.setdefault("XDG_RUNTIME_DIR", str(runtime))
    label = pi_host.named_job()
    errors = []
    for action in (lambda: stop_cron(label, root), lambda: stop_units(label)):
        try:
            action()
        except (OSError, RuntimeError, subprocess.CalledProcessError) as exc:
            errors.append(str(exc))
    # A prepare job can outlive its HTTP server. Check for both known entry points.
    signalled = set()
    deadline = time.monotonic()+20
    quiet_since = None
    while time.monotonic() < deadline:
        active = workers(root)
        if active:
            quiet_since = None
            for worker in active:
                if worker not in signalled:
                    terminate(*worker, root)
                    signalled.add(worker)
        elif quiet_since is None:
            quiet_since = time.monotonic()
        elif time.monotonic()-quiet_since >= 1:
            break
        time.sleep(.2)
    else:
        errors.append("仍检测到本项目的进程，停止未完成。")
    if pi_host.managed_status():
        errors.append("工作台 HTTP 服务仍在运行。")
    if errors:
        raise RuntimeError("\n".join(errors))
    print("已停止树莓派工作台和行情任务，已关闭本项目的开机启动与定时更新。", flush=True)


if __name__ == "__main__":
    try:
        stop()
    except (OSError, RuntimeError) as exc:
        sys.exit(str(exc))
