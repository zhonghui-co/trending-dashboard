import datetime as dt
import json
from pathlib import Path
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import Mock,patch

ROOT=Path(__file__).resolve().parents[1]
sys.path[:0]=[str(ROOT),str(ROOT/"engine")]
import deploy_pi,pi_transfer,pi_window,pi_close,store
from scheduler import pi_host

FIXTURE="""
import datetime as dt,sys
from pathlib import Path
sys.path.insert(0,'engine')
import bootstrap,history,pi_window,publish,security_codes,store,sync
code='000001.SZ'
now=store.day_cn().date()
days=['19940104',(now-dt.timedelta(days=1)).strftime('%Y%m%d'),now.strftime('%Y%m%d')]
with history.writer() as s:
    s.execute("insert into instrument values(?,?,?,?,?)",(code,'样本','19910101',None,'L'))
    s.execute("insert into state(code,dirty) values(?,1)",(code,))
    s.execute("insert into shares values(?,?,?)",(code,'19930101',100))
    for d in days:
        s.execute("insert into quote(code,day,o,h,l,c,vol,prev,factor) values(?,?,10,11,9,10,20,10,1)",(code,d))
        s.execute("insert into daily_sync(day,quotes,factors) values(?,1,1)",(d,))
        s.execute("insert into schedule values(?)",(d,))
    s.commit()
    history.calculate(s)
m=store.connect()
with m:
    for d in days:
        m.execute("insert into availability values(?,'TuShare','已返回')",(d,))
        m.execute("insert into quote_coverage(day,expected,quoted,missing,status) values(?,1,1,0,'verified')",(d,))
        m.execute("insert into bar(code,day,o,h,l,c,vol,prev,factor) values(?,?,10,11,9,10,20,10,1)",(code,d))
    m.execute("insert into stock values(?,?)",(code,'样本'))
    store.put(m,'code_identity',security_codes.VERSION)
    store.put(m,'source','TuShare')
    sync.aggregates(m,days[0])
publish.publish(m)
m.close()
bootstrap.certify(days[-1],days)
"""

class PiTransfer(unittest.TestCase):
    def test_verified_eight_year_import_and_recovery(self):
        with tempfile.TemporaryDirectory() as tmp:
            source=Path(tmp)/"mac";source.mkdir()
            shutil.copytree(ROOT/"engine",source/"engine",ignore=shutil.ignore_patterns("__pycache__"))
            setup=subprocess.run([sys.executable,"-c",FIXTURE],cwd=source,capture_output=True,text=True)
            self.assertEqual(setup.returncode,0,setup.stdout+setup.stderr)
            cached=pi_transfer.build_cache(source)
            doc=pi_transfer.verify(cached)
            rev=doc["version"]
            ticket=dict(manifest=doc,releaseHash=pi_transfer.digest(cached/"data/releases"/rev/"checksums.json"))
            self.assertEqual(doc["days"],2)
            self.assertEqual(pi_transfer.build_cache(source),cached)
            self.assertNotIn("19940104",pi_transfer.read(cached/"tushare/verified.json").values())
            with sqlite3.connect(cached/"tushare/stocks.sqlite") as db:
                self.assertEqual(db.execute("select count(*) from metric").fetchone(),(2,))
                self.assertEqual(db.execute("select n,metrics,dirty from state").fetchone(),(2,2,0))
                self.assertEqual(db.execute("select count(*) from shares").fetchone(),(1,))
            root=Path(tmp)/"pi";state=root/"state/tushare";state.mkdir(parents=True)
            def mode(root):
                def local(command,**kwargs):
                    return subprocess.run(["sh","-c",command],check=True,**kwargs)
                return deploy_pi.import_state(local,str(root),doc)
            self.assertEqual(mode(root),"upload")
            marker=state/"previous-log";marker.write_text("keep")
            with patch.object(pi_transfer,"recover",side_effect=[None,RuntimeError("电源中断")]):
                with self.assertRaisesRegex(RuntimeError,"电源中断"):pi_transfer.install(cached,root)
            self.assertTrue(marker.is_file())
            self.assertEqual(mode(root),"resume")
            # Lose power on either side of the journal and live-directory renames.
            # Only the original uploaded files remain; no second copy is available.
            journal=state.parent/"pi-import-pending.json"
            journal.unlink()
            self.assertEqual(mode(root),"resume")
            pi_transfer.resume_install(root,ticket)
            for phase in ("before-record","between-renames","before-pointer"):
                with self.subTest(phase=phase):
                    retry=Path(tmp)/phase
                    shutil.copytree(root,retry)
                    live=retry/"state/tushare"
                    incoming=live.parent/(".pi-incoming-"+rev)
                    backup=live.parent/("pi-before-"+rev)
                    if phase!="before-record":
                        pi_transfer.write(live.parent/"pi-import-pending.json",{"version":rev})
                        live.rename(backup)
                    if phase=="before-pointer":incoming.rename(live)
                    self.assertEqual(mode(retry),"resume")
                    pi_transfer.resume_install(retry,ticket)
                    pi_transfer.resume_install(retry,ticket,activate=True)
                    self.assertEqual(mode(retry),"active")
                    self.assertTrue((backup/"previous-log").is_file())
            market=state.parent/(".pi-incoming-"+rev)/"market.sqlite"
            with market.open("ab") as f:f.write(b"corrupt")
            with self.assertRaisesRegex(ValueError,"market.sqlite"):pi_transfer.resume_install(root,ticket)
            self.assertTrue(marker.is_file())
            with market.open("r+b") as f:f.truncate(market.stat().st_size-7)
            pi_transfer.resume_install(root,ticket)
            pi_transfer.resume_install(root,ticket,activate=True)
            self.assertTrue((state/"stocks.sqlite").is_file())
            self.assertEqual(pi_transfer.pointer(root/"data"),doc["version"])
            self.assertTrue((state.parent/("pi-before-"+doc["version"])/"previous-log").is_file())
            now=dt.datetime.strptime(doc["last"]+" 18:00","%Y%m%d %H:%M")
            self.assertTrue(pi_transfer.consume_first_start(root,now))
            self.assertFalse(pi_transfer.consume_first_start(root,now))

    def test_late_moneyflow_is_rechecked_until_current_snapshot_is_ready(self):
        now=dt.datetime(2026,12,7,16,30)
        day="20261207";rev=day+"-aaaaaaaa"
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);db_path=root/"market.sqlite"
            conn=store.connect(db_path)
            with conn:
                conn.execute("insert into bar(code,day,factor,cap,free,up,down) values('600000.SH',?,1,2,3,4,5)",(day,))
                conn.execute("insert into quote_coverage(day,status) values(?,'verified')",(day,))
                store.put(conn,"published_version",rev)
            conn.close()
            factory=store.connect
            with patch.object(store,"STATE",root),patch.object(store,"connect",side_effect=lambda:factory(db_path)),patch.object(pi_close.direct.publish,"current_version",return_value=rev),patch.object(pi_close,"Provider") as provider,patch.object(pi_close.direct,"run") as update:
                provider.return_value.fetch.return_value=[{"cal_date":day,"is_open":1}]
                pi_close.run(now)
                result=json.loads((root/"pi-close.json").read_text())
                self.assertEqual((result["status"],result["missing"]),("partial",{"大单资金":1}))
                with sqlite3.connect(db_path) as db:db.execute("update bar set flow=0")
                pi_close.run(now.replace(minute=40))
                self.assertEqual(json.loads((root/"pi-close.json").read_text())["status"],"ready")
                pi_close.run(now.replace(minute=50))
                self.assertEqual(update.call_count,2)

    def test_close_slots_and_late_retry(self):
        before=dt.datetime(2026,12,7,16,29)
        self.assertEqual(pi_window.session_date(before,True),dt.date(2026,12,6))
        self.assertEqual(pi_window.session_date(before.replace(minute=30),True),dt.date(2026,12,7))
        self.assertEqual(pi_window.session_date(before.replace(minute=30),False),dt.date(2026,12,6))
        with tempfile.TemporaryDirectory() as tmp,patch.object(pi_close.store,"STATE",Path(tmp)),patch.object(pi_close,"Provider") as provider,patch.object(pi_close.direct,"run") as update:
            provider.return_value.fetch.return_value=[{"cal_date":"20261207","is_open":1}]
            update.side_effect=pi_close.ProviderError("字段暂缺")
            pi_close.run(before)
            provider.assert_not_called()
            with self.assertRaises(pi_close.ProviderError):pi_close.run(before.replace(minute=30))
            self.assertEqual(json.loads((Path(tmp)/"pi-close.json").read_text())["status"],"retry")
            provider.return_value.fetch.return_value=[{"cal_date":"20261207","is_open":0}]
            pi_close.run(before.replace(minute=40))
            self.assertEqual(json.loads((Path(tmp)/"pi-close.json").read_text())["status"],"closed")
            pi_close.run(before.replace(minute=50))
            self.assertEqual(provider.call_count,2)
