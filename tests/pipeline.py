import contextlib
import io
import json
import os
import sqlite3
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

BASE=Path(__file__).resolve().parents[1]
sys.path[:0]=[str(BASE),str(BASE/"engine")]
import publish
import rules
import server
import store
import sync

import direct,history
class Fixture:
    def __init__(self):
        self.codes=["%06d.SZ"%n for n in range(1,1002)]
        self.days=["20261102","20261103"]
        self.funds=False

    def fetch(self,api,fields,**params):
        if api=="trade_cal": return [dict(cal_date=d,is_open=1) for d in self.days]
        if api=="stock_basic": return [dict(ts_code=c,name=c) for c in self.codes]
        if api=="daily": return [dict(ts_code=c,open=10,high=11,low=9,close=10,pre_close=9.9,vol=20000) for c in self.codes]
        if api=="daily_basic": return [dict(ts_code=c,total_mv=1000000,free_share=30000,turnover_rate_f=1) for c in self.codes]
        if api=="adj_factor": return [dict(ts_code=c,adj_factor=1) for c in self.codes]
        if api=="moneyflow" and self.funds:return [dict(ts_code=c,buy_lg_amount=100,sell_lg_amount=20,buy_elg_amount=30,sell_elg_amount=10) for c in self.codes]
        if api in ("moneyflow","stk_limit"):return []
        raise ValueError(api)

class Checks(unittest.TestCase):
    def handler(self,address="127.0.0.1",peer="127.0.0.1"):
        app=server.App.__new__(server.App)
        app.connection=Mock()
        app.connection.getsockname.return_value=(address,server.PORT)
        app.client_address=(peer,50000)
        app.headers={"Host":f"{address}:{server.PORT}"}
        return app

    def test_lan_dashboard_access(self):
        with patch.object(server,"LAN_ENABLED",True):
            app=self.handler("192.168.11.2","192.168.11.4")
            app.send_bytes=Mock()
            app.path="/index.html"
            app.do_GET()
            self.assertEqual(app.send_bytes.call_args.args[0],200)
            app.json_response=Mock()
            app.path="/api/status"
            app.do_GET()
            status=app.json_response.call_args.args[0]
            self.assertTrue(status["lanEnabled"])
            self.assertNotIn("lastJob",status)
            self.assertNotIn("instance",status)
            app.path="/api/schedule"
            app.do_GET()
            self.assertEqual(app.json_response.call_args.args[1],403)
            app.path="/api/prepare"
            app.headers.update({"Origin":server.ORIGIN,"X-Workbench":"eod"})
            with patch.object(server,"start_update") as update:
                app.do_POST()
                self.assertEqual(app.json_response.call_args.args[1],403)
                update.assert_not_called()
            app.headers["Host"]=f"{server.HOST}:{server.PORT}"
            self.assertFalse(app.host_ok())
            self.assertFalse(self.handler("192.168.11.2","203.0.113.2").host_ok())
        with patch.object(server,"LAN_ENABLED",False):
            self.assertFalse(self.handler("192.168.11.2","192.168.11.4").host_ok())
            self.assertTrue(self.handler().host_ok())
    def test_invalid_api_payload_is_not_an_empty_history(self):
        provider=sync.Provider.__new__(sync.Provider)
        provider.token="test"
        provider.client=Mock()
        for data in (None,{"fields":["ts_code"]},{"fields":["ts_code"],"items":[[]]}):
            provider.client.open.return_value=io.BytesIO(json.dumps({"code":0,"data":data}).encode())
            with self.assertRaises(sync.TransientProviderError):
                provider.fetch("daily","ts_code",ts_code="000001.SZ")
        provider.client.open.return_value=io.BytesIO(b'{"code":0,"data":{"fields":["ts_code"],"items":[]}}')
        self.assertEqual(provider.fetch("daily","ts_code",ts_code="000001.SZ"),[])

    def test_transient_errors_resume_without_committing_missing_fields(self):
        import history_ranges
        from unittest.mock import Mock,patch
        from sync import TransientProviderError
        provider=Mock()
        provider.fetch.side_effect=TransientProviderError("网络中断")
        for api in ["moneyflow","stk_limit","daily"]:
            with self.assertRaises(TransientProviderError):
                history_ranges.read_field(provider,api,"ts_code",["20261204"])
        with patch.object(server,"run_worker",side_effect=[(69,"断网")]*4+[(0,"覆盖已核验")]) as worker,patch.object(server.time,"sleep") as pause:
            server.update("prepare")
            self.assertEqual(worker.call_count,5)
            self.assertEqual([a.args[0] for a in pause.call_args_list],[30,60,90,120])
        self.assertFalse(server.status["running"])

    def test_local_provider_configuration(self):
        h=self.handler()
        responses=[]
        h.json_response=lambda payload,code=200:responses.append((code,payload))
        h.path="/api/provider"
        body=json.dumps({"token":"example-test-token"}).encode()
        h.headers={"Host":"127.0.0.1:8765","Content-Type":"application/json","Content-Length":str(len(body))}
        with tempfile.TemporaryDirectory() as td,patch.object(server,"start_update") as auto,patch.object(server,"ROOT",Path(td)),patch.dict(os.environ,{"TUSHARE_TOKEN":""}):
            h.rfile=io.BytesIO(body)
            h.do_POST()
            self.assertEqual(responses[-1][0],403)
            self.assertFalse((Path(td)/"tushare.key").exists())
            h.headers.update({"Origin":server.ORIGIN,"X-Workbench":"eod"})
            h.rfile=io.BytesIO(body)
            h.do_POST()
            self.assertEqual(responses[-1],(200,{"saved":True}))
            auto.assert_called_once_with("prepare",queue=True)
            key=Path(td)/"tushare.key"
            if os.name!="nt":self.assertEqual(key.stat().st_mode & 0o777,0o600)
            self.assertEqual(key.read_text().strip(),"example-test-token")
            self.assertTrue(server.standard_status()["providerConfigured"])
            self.assertNotIn("example-test-token",str(server.standard_status()))
            h.rfile=io.BytesIO(b'{}')
            h.headers["Content-Length"]="2"
            h.do_POST()
            self.assertEqual(responses[-1][0],400)
            self.assertEqual(key.read_text().strip(),"example-test-token")

    def test_three_year_backfill_endpoint(self):
        app=self.handler()
        app.headers={"Host":f"{server.HOST}:{server.PORT}","Origin":server.ORIGIN,"X-Workbench":"eod"}
        app.path="/api/chart/older"
        replies=[]
        app.json_response=lambda data,code=200:replies.append((code,data))
        with tempfile.TemporaryDirectory() as td,patch.object(server,"ROOT",Path(td)),patch.object(server,"current",return_value="test"),patch.object(server,"standard_status",return_value={"running":False}),patch.object(server,"start_update") as start:
            f=Path(td)/"data/releases/test/catalog.js"
            f.parent.mkdir(parents=True)
            def request(first):
                f.write_text("window.TCatalog="+json.dumps({"days":["20251201"],"chartHistory":{"days":[first]}})+";")
                app.do_POST()
            request("20240229")
            start.assert_called_once_with("init",("--start","20210228","--end","20240229"))
            self.assertEqual(replies[-1][0],202)
            start.reset_mock()
            request("19920106")
            start.assert_called_once_with("init",("--start","19901219","--end","19920106"))
            start.reset_mock()
            request("19901219")
            start.assert_not_called()
            self.assertEqual(replies[-1][0],200)

    def test_gets_do_not_take_writer_lock_or_fetch_prices(self):
        with tempfile.TemporaryDirectory() as tmp,patch.object(server,"ROOT",Path(tmp)):
            state=Path(tmp)/"state/tushare";state.mkdir(parents=True)
            (state/"job-owner.json").write_text(json.dumps({"pid":os.getpid()}))
            self.assertTrue(server.standard_status()["running"])
            self.assertFalse((state/"job.lock").exists())
        local=self.handler()
        local.json_response=Mock()
        local.path="/api/review/ranking?version=20261204-12345678&day=20261204&start=20261203"
        with patch.object(server,"current",return_value="20261204-12345678"),patch.object(server.relative_returns,"rankings") as rankings:
            local.do_GET()
            self.assertFalse(rankings.call_args.kwargs["refresh"])
            local.headers.update({"Origin":server.ORIGIN,"X-Workbench":"eod"})
            local.do_POST()
            self.assertTrue(rankings.call_args.kwargs["refresh"])

    def test_status_shows_only_the_current_workers_phase(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(server,"ROOT",Path(tmp)), patch.dict(server.status,{"running":False}):
            state=Path(tmp)/"state/tushare"
            state.mkdir(parents=True)
            (state/"job-owner.json").write_text(json.dumps({"pid":os.getpid()}))
            progress={"stage":"计算个股复权与指标","completed":5,"expected":10,"unit":"只","pid":os.getpid()+1}
            (state/"progress.json").write_text(json.dumps(progress))
            self.assertNotIn("progress",server.standard_status())
            progress["pid"]=os.getpid()
            (state/"progress.json").write_text(json.dumps(progress))
            result=server.standard_status()
            self.assertEqual(result["message"],"计算个股复权与指标 5/10 只")

    def test_boundaries(self):
        self.assertEqual(rules.b1_flags(14,[True]*10,22,20,110),rules.WIDE|rules.STRICT)
        self.assertEqual(rules.b1_flags(15,[True]*10,22,20,110),0)
        self.assertFalse(rules.first_brick(17,10,20));self.assertTrue(rules.first_brick(17.01,10,20))
        self.assertEqual(rules.needles(18,65),rules.DISPLAY_NEEDLE)
        self.assertTrue(rules.needles(18,70)&rules.NEEDLE)
    def test_routes(self):
        h=self.handler();out=[]
        h.send_bytes=lambda status,data,typ,head=False:out.append((status,len(data)))
        for path,status in [("/index.html",200),("/data/current.js",200),("/tushare.key",404),("/state/market.sqlite",404),("/api/status",200),("/api/account",404)]:
            h.path=path;h.do_GET();self.assertEqual(out[-1][0],status)
        h.path="/api/sync";h.do_POST();self.assertEqual(out[-1][0],403)
    def test_late_moneyflow_retry_and_publication(self):
        with tempfile.TemporaryDirectory() as td:
            root=Path(td);db=root/"market.sqlite";fixture=Fixture()
            with store.connect(db) as c:
                store.put(c,"members_asof",fixture.days[-1])
                c.execute("insert into sector values('sec','测试行业','L2',null)")
                c.executemany("insert into universe values(?)",[(s,) for s in fixture.codes])
                c.executemany("insert into member values(?,'sec','20000101','99999999')",[(s,) for s in fixture.codes])
            with contextlib.closing(store.connect(db)) as c, contextlib.closing(history.db(root/"state/tushare/stocks.sqlite")) as h, patch.object(publish,"ROOT",root),contextlib.redirect_stdout(io.StringIO()):
                def save(d):
                    bag={}
                    for api in direct.FIELDS:
                        rows=fixture.fetch(api,direct.FIELDS[api],trade_date=d)
                        bag[api]={r["ts_code"]:dict(r,trade_date=d) for r in rows}
                    direct.save_day(c,h,d,bag)
                for d in fixture.days:save(d)
                self.assertEqual(c.execute("select count(flow) from bar").fetchone()[0],0)
                with c:sync.aggregates(c,fixture.days[0])
                rev1=publish.publish(c)
                fixture.funds=True
                for d in fixture.days:save(d)
                with c:sync.aggregates(c,fixture.days[0])
                rev2=publish.publish(c)
                pointer=(root/"data/current.js").read_bytes()
                with patch.object(publish,"put",side_effect=RuntimeError("metadata write failed")):
                    with self.assertRaises(RuntimeError):
                        publish.publish(c)
                self.assertEqual((root/"data/current.js").read_bytes(),pointer)
                self.assertNotEqual(rev1,rev2)
                self.assertTrue((root/"data"/"releases"/rev1/"catalog.js").exists())
                self.assertEqual(c.execute("select count(*),count(flow) from bar").fetchone(),(2002,2002))
                self.assertAlmostEqual(c.execute("select sum(flow) from bar where day='20261103'").fetchone()[0],10.01,places=5)
                self.assertEqual(c.execute("select a from series where id='ALL' and day='20261103'").fetchone()[0],200.2)
if __name__=="__main__":unittest.main(verbosity=2)
