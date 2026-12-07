import contextlib
import datetime as dt
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import Mock, patch

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT), str(ROOT/"engine")]
import deploy_pi
import direct
import history
import pi_seed
import pi_window
import server
import snapshot_integrity
import store


class PiWindow(unittest.TestCase):
    def test_shanghai_cutoff_and_disk_reserve_only_on_pi(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(store, "ROOT", Path(tmp)):
            now = dt.datetime(2026, 12, 7, 18)
            self.assertIsNone(pi_window.floor(now))
            with patch.object(pi_window.shutil, "disk_usage", return_value=Mock(free=0)):
                pi_window.check_space()
                marker = Path(tmp)/"state/pi-installation"
                marker.parent.mkdir()
                marker.touch()
                self.assertEqual(pi_window.floor(now), "20181207")
                self.assertEqual(pi_window.floor(now.replace(hour=16,minute=29)), "20181206")
                self.assertEqual(pi_window.floor(dt.datetime(2108, 2, 29, 19)), "21000228")
                with self.assertRaises(ValueError):
                    pi_window.check_space()
            with patch.object(pi_window.shutil, "disk_usage", return_value=Mock(free=pi_window.RESERVE)):
                pi_window.check_space()
                with self.assertRaises(ValueError):
                    pi_window.check_space(extra=1)

    def test_trim_keeps_boundary_and_retries_partial_work(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(store, "ROOT", Path(tmp)):
            with contextlib.closing(store.connect(Path(tmp)/"market.sqlite")) as market, history.writer(Path(tmp)/"stocks.sqlite") as stocks:
                code = "000001.SZ"
                days = ["20181206", "20181207", "20181210"]
                with stocks, market:
                    stocks.execute("insert into state(code,dirty) values(?,0)", (code,))
                    stocks.execute("insert into shares values(?,?,?)", (code,"20010101",1200))
                    for d in days:
                        for table in ("bar","turnover"):
                            market.execute(f"insert into {table}(code,day) values(?,?)",(code,d))
                        for table in ("series","candles"):
                            market.execute(f"insert into {table}(id,day) values('ALL',?)",(d,))
                        for table in ("availability","quote_coverage"):
                            market.execute(f"insert into {table}(day) values(?)",(d,))
                        for table in ("quote","metric"):
                            stocks.execute(f"insert into {table}(code,day) values(?,?)",(code,d))
                        for table in ("daily_sync","schedule"):
                            stocks.execute(f"insert into {table}(day) values(?)",(d,))
                with market:
                    market.execute("create trigger interrupted before delete on bar begin select raise(abort,'test interruption');end")
                with self.assertRaisesRegex(Exception, "test interruption"):
                    pi_window.trim(market,stocks,days[1])
                self.assertIsNone(store.meta(market,"trimmed_before"))
                self.assertTrue(store.meta(market,"snapshot_dirty"))
                with market:market.execute("drop trigger interrupted")
                for cutoff in (days[1],days[1],days[2]):
                    pi_window.trim(market, stocks, cutoff)
                    for db,tables in ((stocks,("quote","metric","daily_sync","schedule")),
                                      (market,("bar","turnover","series","candles","availability","quote_coverage"))):
                        for table in tables:
                            retained = [r[0] for r in db.execute(f"select day from {table} order by day")]
                            self.assertEqual(retained,[d for d in days if d>=cutoff],table)
                self.assertEqual(stocks.execute("select dirty from state").fetchone()[0],1)
                self.assertEqual(stocks.execute("select day from shares").fetchone()[0],"20010101")

    def test_full_and_individual_history_respect_calendar_floor(self):
        first="20181207"
        with tempfile.TemporaryDirectory() as tmp, patch.object(store, "ROOT", Path(tmp)), patch.object(pi_window,"floor",return_value=first):
            path=Path(tmp)
            real_writer=history.writer
            with patch.object(direct,"connect",side_effect=lambda:store.connect(path/"market.sqlite")), patch.object(history,"writer",side_effect=lambda:real_writer(path/"stocks.sqlite")), patch.object(direct,"reference"), patch.object(direct,"publish_pending"), patch.object(direct,"progress"), patch.object(direct.history_ranges,"fetch_days",return_value=[]), patch.object(direct,"trading_days",return_value=[first]) as calendar:
                with self.assertRaises(ValueError):
                    direct.run("full","20171231",provider=Mock())
                for action,batch in (("init",None),("full",20),("full",None)):
                    self.assertEqual(direct.run(action,first,start="19901219",batch=batch,provider=Mock()),[first])
                    self.assertEqual(calendar.call_args.args[1:],(first,first))
            provider=Mock()
            provider.fetch.return_value=[dict(cal_date=d,is_open=1) for d in ("19901219",first)]
            with real_writer(path/"stocks.sqlite") as c, patch.object(history,"master"), patch.object(history,"fetch_range",return_value=(1,0)) as fetch:
                with c:c.execute("insert into instrument values('000001.SZ','样本','19910101',null,'L')")
                history.sync_history(c,provider,first)
                self.assertEqual(fetch.call_args.args[-2:],(first,first))
                self.assertEqual(provider.fetch.call_args.kwargs["start_date"],first)
                self.assertEqual(c.execute("select min(day) from schedule").fetchone()[0],first)

    def test_previews_are_immutable_and_omit_old_chart_files(self):
        with tempfile.TemporaryDirectory() as tmp:
            data=Path(tmp)/"data"
            rev="20261204-12345678"
            source=data/"releases"/rev
            source.mkdir(parents=True)
            catalog=dict(version=rev,days=["20261204"],stocks=[["000001.SZ","样本",0]],
                         chartHistory=dict(days=["19901219"],pages={"ALL":{"1990":1}}))
            for name in ("ALL.js","L1.js","L2.js","L3.js","scanner.js","s0.js","s1.js"):
                (source/name).write_text(name)
            (source/"catalog.js").write_text("window.TCatalog="+json.dumps(catalog)+";")
            snapshot_integrity.record(source)
            pointer=data/"current.js"
            pointer.write_text("window.TRelease="+json.dumps(rev)+";")
            pi_seed.limit_active(data,"20181207")
            new=pi_seed.read_script(pointer)
            preview=source.parent/new
            self.assertNotEqual(new,rev)
            self.assertEqual(pi_seed.read_script(source/"catalog.js"),catalog)
            self.assertFalse((preview/"s1.js").exists())
            self.assertEqual(pi_seed.first_day(pi_seed.read_script(preview/"catalog.js")),"20261204")
            self.assertEqual(pi_seed.read_script(preview/"catalog.js")["historyFloor"],"20181207")
            self.assertTrue(snapshot_integrity.valid(preview, {p.name for p in preview.glob("*.js")}))
            self.assertIsNone(pi_seed.compact(source,data,"20270101"))
            (source/"s0.js").write_text("corrupt")
            with self.assertRaisesRegex(ValueError,"校验失败"):
                pi_seed.compact(source,data,"20181207")

    def test_snapshot_cleanup_preserves_viewed_and_legacy_versions(self):
        with tempfile.TemporaryDirectory() as tmp:
            releases=Path(tmp)
            folders=[releases/("20261204-%08x"%i) for i in range(5)]
            for i,folder in enumerate(folders):
                folder.mkdir()
                if i: (folder/pi_window.UNOPENED).touch()
            self.assertTrue(pi_window.observe(folders[1]))
            pi_window.prune_unopened(releases,folders[4].name,folders[3].name)
            self.assertEqual([p.exists() for p in folders],[True,True,False,True,True])
            self.assertFalse(pi_window.observe(folders[2]))

    def test_pi_port_conflict_has_no_fallback(self):
        http=Mock(side_effect=OSError(98,"port in use"))
        opener=Mock()
        opener.open.side_effect=OSError("different service")
        with patch.object(pi_window,"enabled",return_value=True), patch.object(server,"ThreadingHTTPServer",http), patch.object(server,"build_opener",return_value=opener), patch.object(server.lan,"addresses",return_value=[]), patch.object(sys,"argv",["server.py"]), patch.object(server,"LAN_URLS"), patch.object(server,"LAN_ENABLED"):
            with self.assertRaisesRegex(SystemExit,"8765"):
                server.main()
            http.assert_called_once_with(("0.0.0.0",8765),server.App)

    def test_mdns_routes_and_target_verification(self):
        address="192.168.1.60"
        remote=Mock(return_value=Mock(stdout=address+" fe80::1\n"))
        with patch.object(deploy_pi.socket,"getaddrinfo",return_value=[(None,None,None,None,(address,8765))]):
            deploy_pi.verify_lan_name(remote)
            remote.return_value.stdout="192.168.1.61\n"
            with self.assertRaisesRegex(RuntimeError,"不一致"):
                deploy_pi.verify_lan_name(remote)
        app=server.App.__new__(server.App)
        app.client_address=("192.168.1.30",30000)
        app.connection=Mock()
        app.connection.getsockname.return_value=(address,8765)
        app.headers={"Host":"raspberrypi.local:8765"}
        app.send_bytes=Mock()
        app.json_response=Mock()
        with patch.object(server,"LAN_ENABLED",True),patch.object(pi_window,"enabled",return_value=True):
            app.path="/"
            app.do_GET()
            self.assertEqual(app.send_bytes.call_args.args[0],200)
            app.path="/api/status"
            app.do_GET()
            self.assertTrue(app.json_response.call_args.args[0]["historyFloor"])
            app.path="/api/prepare"
            app.headers.update({"Origin":"http://raspberrypi.local:8765","X-Workbench":"eod"})
            app.do_POST()
            self.assertEqual(app.json_response.call_args.args[1],403)
            for host in ("raspberrypi.local","raspberrypi.local:3000","other.local:8765"):
                app.headers["Host"]=host
                self.assertFalse(app.host_ok())
            app.headers["Host"]="raspberrypi.local:8765"
            app.client_address=("203.0.113.1",30000)
            self.assertFalse(app.host_ok())
        app.client_address=("192.168.1.30",30000)
        with patch.object(server,"LAN_ENABLED",True),patch.object(pi_window,"enabled",return_value=False):
            self.assertFalse(app.host_ok())
