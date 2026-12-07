import contextlib
import io
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import Mock, call, patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import deploy_pi
from scheduler import pi_stop


class PiStop(unittest.TestCase):
    def test_installed_pi_needs_only_ssh_and_receives_stop_script(self):
        with tempfile.TemporaryDirectory() as tmp:
            local = Path(tmp)
            (local/"scheduler").mkdir()
            source = (ROOT/"scheduler/pi_stop.py").read_bytes()
            (local/"scheduler/pi_stop.py").write_bytes(source)
            (local/"project.json").write_text(json.dumps({
                "ssh":{"host":"pi.local","user":"pi","port":22},
                "remoteDir":"/home/pi/trading app"
            }))
            def received(command, stdin):
                self.assertEqual(command, "sh '/home/pi/trading app/start.sh' -")
                self.assertEqual(stdin.read(), source)
            remote = Mock(side_effect=received)
            with patch.object(deploy_pi, "ROOT", local), patch.object(sys, "argv", ["deploy_pi.py","--stop"]), \
                    patch.object(deploy_pi,"connection",return_value=contextlib.nullcontext(remote)), \
                    patch.object(deploy_pi,"payload",side_effect=AssertionError("unexpected deployment")), \
                    contextlib.redirect_stdout(io.StringIO()):
                deploy_pi.main()
            remote.assert_called_once()

    def test_systemd_stop_and_repeat(self):
        label="trending-trade-fixture"
        states={label+suffix:dict(ActiveState="active",UnitFileState=state)
                for suffix,state in (("-data.timer","enabled"),(".service","enabled"),("-data.service","static"))}
        def apply(command):
            unit=states[command[-1]]
            unit["ActiveState"]="inactive"
            if "disable" in command:unit["UnitFileState"]="disabled"
        with patch.object(pi_stop.shutil,"which",return_value="/bin/systemctl"), \
                patch.object(pi_stop.pi_host,"quiet",return_value=True), \
                patch.object(pi_stop,"unit_state",side_effect=states.get), \
                patch.object(pi_stop.pi_host,"run",side_effect=apply) as run:
            for _ in range(2):pi_stop.stop_units(label)
        expected=[call(["systemctl","--user","disable","--now",label+"-data.timer"]),
                  call(["systemctl","--user","disable","--now",label+".service"]),
                  call(["systemctl","--user","stop",label+"-data.service"])]
        self.assertEqual(run.call_args_list,expected*2)

    def test_unconfirmed_service_is_an_error(self):
        with patch.object(pi_stop.shutil,"which",return_value="/bin/systemctl"), \
                patch.object(pi_stop.pi_host,"quiet",return_value=True), patch.object(pi_stop.pi_host,"run"), \
                patch.object(pi_stop,"unit_state",return_value={"ActiveState":"active","UnitFileState":"enabled"}):
            with self.assertRaisesRegex(RuntimeError,"停止状态"):pi_stop.stop_units("fixture")

    def test_cron_keeps_other_work(self):
        root=Path("/home/pi/trading app");label="trending-trade-fixture"
        other="15 * * * * python '/mnt/home/pi/trading app/jobs.py' scheduled # local.zhixing.daily"
        lines=["MAILTO=me",other,"@reboot sh '/home/pi/trading app/start.sh' server.py # "+label,
               "15 * * * * python -u '/home/pi/trading app/jobs.py' scheduled # local.zhixing.daily"]
        with patch.object(pi_stop.shutil,"which",return_value="/bin/crontab"), \
                patch.object(pi_stop.pi_host,"existing_cron",side_effect=[lines,lines[:2],lines[:2]]), \
                patch.object(pi_stop.pi_host,"run") as run:
            pi_stop.stop_cron(label,root)
            pi_stop.stop_cron(label,root)
        run.assert_called_once_with(["crontab","-"],input="MAILTO=me\n"+other+"\n",text=True)

    def test_process_must_be_running_this_projects_entry_point(self):
        with tempfile.TemporaryDirectory() as tmp:
            parent=Path(tmp).resolve()
            root=parent/"trade";root.mkdir()
            proc=parent/"123";proc.mkdir()
            (proc/"cwd").symlink_to(root)
            python=parent/"python3";python.touch();(proc/"exe").symlink_to(python)
            foreign=parent/"jobs.py";foreign.touch()
            job=root/"jobs.py";job.touch()
            for args,expected in [(["python3","-X","utf8","-u","jobs.py","prepare"],job),
                                  (["python3","-u",str(foreign),"prepare"],None),
                                  (["python3","-c","print(1)",str(job)],None)]:
                (proc/"cmdline").write_bytes(b"\0".join(s.encode() for s in args)+b"\0")
                self.assertEqual(pi_stop.project_script(proc,root),expected)
