"""Corporate actions, daily revision and resume tests on an isolated market database."""
import contextlib
import io
from pathlib import Path
import sqlite3
import sys
import tempfile
import unittest
from argparse import Namespace
ROOT=Path(__file__).resolve().parents[1]
sys.path[:0]=[str(ROOT),str(ROOT/"engine")]
import history
import history_access as api
import jobs
import direct
import store
import archive_fields
import factor_repair
from unittest.mock import Mock, patch

class Provider:
    close=10.
    def fetch(self,api_name,fields,**p):
        day=p.get("trade_date")
        if api_name=="trade_cal":return [{"cal_date":"20261103","is_open":1}]
        codes=["%06d.SZ"%i for i in range(1,1002)] if day else [p["ts_code"]]
        day=day or p["end_date"]
        if api_name=="daily":return [dict(ts_code=k,trade_date=day,open=10.,high=12.,low=9.,close=self.close,pre_close=10.,vol=100.,amount=105.) for k in codes]
        if api_name=="adj_factor":return [dict(ts_code=k,trade_date=day,adj_factor=2.) for k in codes]
        if api_name=="daily_basic":return [dict(ts_code=k,trade_date=day,total_mv=102000.) for k in codes]
        raise ValueError(api_name)
class Check(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.addCleanup(self.tmp.cleanup)
        self.path=Path(self.tmp.name)/"history.sqlite";self.c=history.db(self.path);self.addCleanup(self.c.close)
        self.code="000001.SZ";self.c.execute("insert into instrument values(?,'示例','19910101',null,'L')",(self.code,))
        self.c.execute("insert into state(code) values(?)",(self.code,));self.c.commit()
    def test_asof_split(self):
        rows=[("20261030",20.,2.,None),("20261102",10.,4.,None),("20261103",9.,None,8.4)]
        for day,close,f,legacy in rows:
            self.c.execute("insert into quote(code,day,o,h,l,c,vol,factor,ao,ah,al,ac,source) values(?,?,?,?,?,?,?,?,?,?,?,?,?)",(self.code,day,close,close,close,close,100.,f,legacy,legacy,legacy,legacy,"测试"))
        history.calculate_stock(self.c,self.code)
        with contextlib.closing(api.read_db(self.path)) as r:
            view=lambda d,mode:api.prices(r,self.code,d,mode)["rows"]
            limited=api.prices(r,self.code,"20261102","qfq",start="20261102")["rows"]
            self.assertEqual(limited,view("20261102","qfq")[-1:])

            self.assertEqual([q["c"] for q in view("20261102","qfq")],[10,10])
            self.assertEqual([q["c"] for q in view("20261030","qfq")],[20])
            with self.assertRaises(ValueError):view("20261102","hfq")
            self.assertEqual(view("20261102","qfq")[-1]["white"],10)
            archived=view("20261103","qfq")
            self.assertEqual([q["c"] for q in archived],[None,None,9])
            self.assertEqual(archived[-1]["white"],9)
            self.assertTrue(all(q["j"] is None and q["flags"] is None for q in archived[:-1]))
            self.assertEqual(view("20261103","legacy")[-1]["c"],8.4)
            self.assertIsNone(view("20261103","legacy")[-1]["yellow"])

    def test_adjusted_view_upgrade_and_previous_close(self):
        with self.c:
            self.c.execute("drop view adjusted_daily")
            self.c.execute("create view adjusted_daily as select code,day,c*factor as hfq_close from quote")
            self.c.executemany("insert into quote(code,day,o,h,l,c,prev,vol,factor) values(?,?,?,?,?,?,?,?,?)",[
                (self.code,"20261030",19,22,18,20,18,123,2),
                (self.code,"20261102",10,12,9,11,10,456,4),
                ("000002.SZ","20261103",30,31,28,29,29,100,7)])
        with contextlib.closing(history.db(self.path)) as db:
            rows=db.execute("select day,o,h,l,c,pre_close,raw_pre_close,vol,anchor_day from adjusted_daily where code=? order by day",(self.code,)).fetchall()
            self.assertEqual(rows,[("20261030",9.5,11,9,10,9,18,123,"20261102"),("20261102",10,12,9,11,10,10,456,"20261102")])
            self.assertNotIn("hfq_close",[r[1] for r in db.execute("pragma table_info(adjusted_daily)")])
        with contextlib.closing(api.read_db(self.path)) as db:
            rows=api.prices(db,self.code,"20261105")["rows"]
            self.assertEqual([(r["pre_close"],r["raw_pre_close"]) for r in rows],[(9,18),(10,10)])
            self.assertAlmostEqual(rows[0]["pct_chg"],(10/9-1)*100,places=5)
            self.assertEqual(api.prices(db,self.code,"20261030")["rows"][0]["pre_close"],18)
            with self.c:
                self.c.execute("update quote set factor=null where code=? and day='20261102'",(self.code,))
            self.assertTrue(all(r["c"] is None and r["pre_close"] is None for r in api.prices(db,self.code,"20261105")["rows"]))
    def test_four_moving_averages_warm_edge_and_split(self):
        import datetime
        dates=[(datetime.date(2000,1,1)+datetime.timedelta(days=i*2)).strftime("%Y%m%d") for i in range(85)]
        rows=[]
        for i,d in enumerate(dates):
            factor=1 if i<50 else 2
            close=(i+10)/factor
            rows.append((self.code,d,close,close,close,close,100.,factor,"测试"))
        self.c.executemany("insert into quote(code,day,o,h,l,c,vol,factor,source) values(?,?,?,?,?,?,?,?,?)",rows)
        history.calculate_stock(self.c,self.code)
        with contextlib.closing(api.read_db(self.path)) as db:
            def view(start,end):
                return api.prices(db,self.code,dates[end],"qfq",start=dates[start])["rows"]
            for n in (10,20,40,60):
                field="ma"+str(n)
                self.assertAlmostEqual(view(60,72)[0][field],(70-(n-1)/2)/2)
                self.assertIsNone(view(0,72)[n-2][field])
                self.assertAlmostEqual(view(0,72)[n-1][field],(10+(n-1)/2)/2)
            with self.c:self.c.execute("update quote set factor=null where day=?",(dates[61],))
            self.assertIsNone(view(63,65)[0]["ma10"])

    def save_direct(self,p):
        with contextlib.closing(store.connect(Path(self.tmp.name)/"market.sqlite")) as m:
            data={}
            for api_name in direct.FIELDS:
                rows=[] if api_name in ("stk_limit","moneyflow") else p.fetch(api_name,direct.FIELDS[api_name],trade_date="20261103")
                data[api_name]={r["ts_code"]:r for r in rows}
            direct.save_day(m,self.c,"20261103",data)

    def test_increment_and_revision(self):
        p=Provider()
        with contextlib.redirect_stdout(io.StringIO()):
            self.save_direct(p)
            self.c.execute("update state set dirty=0");self.c.commit()
            self.save_direct(p)
            self.assertEqual(self.c.execute("select sum(dirty) from state").fetchone()[0],0)
            p.close=11.;self.save_direct(p)
        self.assertEqual(self.c.execute("select count(*),sum(c) from quote").fetchone(),(1001,11011.))
        self.assertEqual(self.c.execute("select sum(dirty) from state").fetchone()[0],1001)
        self.assertEqual(history.fetch_range(self.c,p,self.code,"20261103","20261103"),(1,0))
        self.assertEqual(history.fetch_range(self.c,p,self.code,"20261103","20261103"),(1,0))
        self.assertEqual(self.c.execute("select count(*) from checkpoint").fetchone()[0],1)
    def test_legacy_never_absolute(self):
        self.c.execute("insert into quote(code,day,o,h,l,c,vol,ao,ah,al,ac,source) values(?,'20261102',11,12,10,11,31,8,9,7,8,'归档')",(self.code,))
        history.calculate_stock(self.c,self.code)
        record=self.c.execute("select n,absolute,legacy,metrics from state").fetchone()
        self.assertEqual(record,(1,0,1,1))

    def test_repair_preserves_existing_prices_and_retries_partial_results(self):
        days=["20261027","20261028","20261030","20261102"]
        self.c.executemany("""insert into quote(code,day,o,h,l,c,vol,factor,source)
            values(?,?,10,10,10,10,100,?,'本地归档')""",
            [(self.code,day,1 if day==days[1] else None) for day in days])
        history.calculate_stock(self.c,self.code)
        p=Mock()
        def row(day,factor):
            return dict(ts_code=self.code,trade_date=day,adj_factor=factor)
        p.fetch.return_value=[row(days[0],2),row(days[1],4),row("20261029",5)]
        self.assertEqual(factor_repair.repair(self.c,p,days[-1]),(1,1))
        self.assertEqual(self.c.execute("select count(*),sum(factor) from quote").fetchone(),(4,3))
        self.assertEqual(self.c.execute("select dirty from state").fetchone(),(1,))
        self.assertEqual(factor_repair.repair(self.c,p,days[-1]),(0,0))
        p.fetch.return_value=[row(days[2],3),row(days[3],0)]
        with self.assertRaises(history.ProviderError):
            factor_repair.repair(self.c,p,days[-1],force=True)
        self.assertEqual(self.c.execute("select count(factor) from quote").fetchone()[0],2)
        p.fetch.return_value=[row(days[2],3),row(days[3],4)]
        self.assertEqual(factor_repair.repair(self.c,p,days[-1],force=True),(1,2))
        self.assertEqual(self.c.execute("select count(*) from factor_retry").fetchone()[0],0)
        history.calculate(self.c)
        self.assertEqual(factor_repair.repair(self.c,p,days[-1]),(0,0))
        self.assertEqual(self.c.execute("select ac,source from quote where day=?",(days[0],)).fetchone(),
                         (None,"本地归档＋TuShare因子"))
        self.assertEqual(self.c.execute("select absolute,metrics from state").fetchone(),(4,4))

    def test_reconcile_archive_fields(self):
        folder=Path(self.tmp.name)
        dates=["20261021","20261022","20261023","20261026","20261027","20261028","20261029","20261030"]
        self.c.executemany("""insert into quote(code,day,o,h,l,c,vol,source)
            values(?,?,10,12,9,11,100,'本地归档')""",[(self.code,d) for d in dates])
        self.c.execute("update quote set prev=9.75,amount=101 where day=?",(dates[4],))
        self.c.execute("update quote set c=11.1 where day in (?,?)",dates[6:])
        self.c.execute("update state set imported=1,dirty=0")
        self.c.commit()
        with contextlib.closing(sqlite3.connect(folder/"pool.db")) as src,src:
            for table in ("daily","daily_qfq_all"):
                src.execute("create table "+table+"(ts_code,trade_date,close,pre_close,pct_chg,vol,amount)")
            src.executemany("insert into daily_qfq_all values(?,?,?,?,?,?,?)",[
                (self.code,d,7,10,pct,vol,amt) for d,pct,vol,amt in
                zip(dates,[10,10,4,10,10,10],[100,200,100,100,100,100],[110,110,110,600,110,110])])
            src.executemany("insert into daily values(?,?,11,10,10,100,?)",
                            [(self.code,dates[0],110),(self.code,dates[5],111)])
            src.executemany("insert into daily values(?,?,11.1,11,0.91,100,110)",
                            [(self.code,d) for d in dates[6:]])
        self.assertEqual(archive_fields.reconcile(self.c,folder),(4,2,1))
        self.assertEqual(archive_fields.reconcile(self.c,folder),(4,2,1))
        self.assertEqual(self.c.execute("select prev,amount from quote order by day").fetchall(),
                         [(10,110),(None,None),(None,None),(10,None),(9.75,101),(10,None),(11,110),(None,None)])
        self.assertEqual(self.c.execute("select count(factor),round(sum(c),1) from quote").fetchone(),(0,88.2))
        self.assertEqual(self.c.execute("select dirty from state").fetchone(),(1,))
        with contextlib.closing(api.read_db(self.path)) as r:
            self.assertEqual(api.prices(r,self.code,dates[-1],"raw")["rows"][0]["pct_chg"],10)

    def test_independent_retries_preserve_success(self):
        args=Mock(code=self.code,force=False)
        with patch.object(factor_repair,"repair",side_effect=history.ProviderError("因子尚缺")), \
             patch.object(history,"sync_history") as full,patch.object(history,"calculate") as calc:
            with self.assertRaisesRegex(history.ProviderError,"因子尚缺"):
                jobs.maintain_backlog(self.c,Provider(),"20261103",args,1)
            full.assert_called_once()
            calc.assert_called_once_with(self.c)

    def test_sparse_upstream_revision_preserves_fields(self):
        p=Provider()
        history.fetch_range(self.c,p,self.code,"20261103","20261103")
        def sparse(api_name,fields,**params):
            rows=p.fetch(api_name,fields,**params)
            if api_name=="daily":
                for r in rows:r.update(pre_close=None,amount=None)
            return rows
        revised=Mock()
        revised.fetch.side_effect=sparse
        history.fetch_range(self.c,revised,self.code,"20261103","20261103")
        with contextlib.redirect_stdout(io.StringIO()):
            self.save_direct(revised)
        actual=self.c.execute("select prev,amount from quote where code=?",(self.code,)).fetchone()
        self.assertEqual(actual,(10,105))

    def test_scheduled_resume(self):
        root=Path(self.tmp.name)
        (root/"state").mkdir()
        cutoff="20261103"
        def options():
            return Namespace(action="scheduled",end=cutoff,code=None,batch=None,force=False)
        with patch.object(jobs,"STATE",root/"state"),patch.object(jobs,"day_cn",return_value=jobs.dt.datetime(2026,11,3,20)), \
             patch.object(direct,"run") as execute,patch.object(jobs,"refresh_coverage"):
            settings=options();settings.start=None
            jobs.run(settings)
            self.assertEqual((root/"state"/"schedule-success.txt").read_text(),cutoff)
            jobs.run(settings)
            self.assertEqual([call.args[0] for call in execute.call_args_list],["daily","full"])
if __name__=="__main__":unittest.main(verbosity=2)
