import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT))
import deploy_pi
from scheduler import pi_host

class PiDeploy(unittest.TestCase):
    def test_package_keeps_local_accounts_private(self):
        files={p.relative_to(ROOT).as_posix() for p in deploy_pi.payload(None,False)}
        self.assertIn("scheduler/pi_host.py",files)
        self.assertIn("engine/direct.py",files)
        self.assertFalse(any(p.startswith(("data/","state/",".git/")) or p.endswith((".key",".sqlite")) for p in files))
        self.assertNotIn("project.json",files)

    def test_first_install_then_upgrade_preserves_database_and_active_pointer(self):
        with tempfile.TemporaryDirectory() as tmp:
            target=Path(tmp)
            rev="20261204-1234abcd"
            def stage():
                folder=Path(tempfile.mkdtemp(dir=target,prefix=".pi-deploy."))
                for name in ("index.html","server.py","jobs.py","assets/domain.js","scheduler/pi_host.py"):
                    p=folder/name;p.parent.mkdir(exist_ok=True,parents=True);p.write_text("new")
                data=folder/"data/releases"/rev;data.mkdir(parents=True)
                (data/"catalog.js").write_text("fixture")
                (folder/"data/current.js").write_text("window.TRelease="+json.dumps(rev)+";")
                return folder
            pi_host.install(stage(),target)
            self.assertTrue((target/"data/releases"/rev/"catalog.js").exists())
            state=target/"state/tushare";state.mkdir(parents=True)
            db=state/"market.sqlite";db.write_bytes(b"existing database")
            pointer=target/"data/current.js";pointer.write_text("window.TRelease=\"existing\";")
            pi_host.install(stage(),target)
            self.assertEqual(db.read_bytes(),b"existing database")
            self.assertIn("existing",pointer.read_text())

    def test_systemd_units_and_duplicate_schedule(self):
        with tempfile.TemporaryDirectory() as tmp,patch.dict("os.environ",XDG_CONFIG_HOME=tmp),patch.object(pi_host,"run") as run:
            pi_host.systemd("trade-test",False)
            folder=Path(tmp)/"systemd/user"
            self.assertIn("server.py",(folder/"trade-test.service").read_text())
            self.assertIn("jobs.py scheduled",(folder/"trade-test-data.service").read_text())
            self.assertIn("OnCalendar=hourly",(folder/"trade-test-data.timer").read_text())
            run.assert_any_call(["systemctl","--user","enable","--now","trade-test-data.timer"])
            pi_host.systemd("trade-test",True)
            run.assert_any_call(["systemctl","--user","disable","--now","trade-test-data.timer"])

    def test_existing_folder_and_python_probe(self):
        import subprocess
        with tempfile.TemporaryDirectory() as tmp:
            target=Path(tmp)/"target directory";target.mkdir()
            (target/"unrelated").touch()
            # The system check is independent of the ownership check under test.
            script=deploy_pi.PROBE[deploy_pi.PROBE.index('cd "$1"'):]
            args=["sh","-c",script,"test",str(target)]
            self.assertNotEqual(subprocess.run(args,capture_output=True).returncode,0)
            (target/"unrelated").unlink()
            self.assertEqual(subprocess.check_output(args,text=True).splitlines(),["system","fresh"])
