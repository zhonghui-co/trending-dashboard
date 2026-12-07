"""Coverage, corporate-action history and failure windows on isolated fixtures."""
import contextlib
import json
from pathlib import Path
import tempfile
import time
import sys
import unittest
from unittest.mock import Mock,patch

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/"engine"))
import direct,history,publish,relative_returns,release_retention,security_codes,store

class ReviewFixes(unittest.TestCase):
    def setUp(self):
        stack=contextlib.ExitStack()
        self.addCleanup(stack.close)
        self.root=Path(stack.enter_context(tempfile.TemporaryDirectory()))
        self.m=stack.enter_context(contextlib.closing(store.connect(self.root/"market.sqlite")))
        self.s=stack.enter_context(contextlib.closing(history.db(self.root/"stocks.sqlite")))
        stack.enter_context(patch.object(publish,"ROOT",self.root))

    def test_daily_coverage_including_suspensions(self):
        codes=[f"{i:06d}.SZ" for i in range(1,2002)]
        with self.s:self.s.executemany("insert into instrument(code,listed) values(?,'20000101')",[(c,) for c in codes])
        day="20261204"
        feed=Mock()
        feed.fetch.return_value=[dict(ts_code=c,trade_date=day,suspend_type="S",suspend_timing=timing)
            for c,timing in ((codes[-2],None),(codes[-1],"09:30-10:30"))]
        lookup=direct.suspension_lookup(feed)
        with self.assertRaisesRegex(direct.ProviderError,"缺日线"):
            direct.save_day(self.m,self.s,day,{"daily":dict.fromkeys(codes[:1100])},lookup)
        row=self.m.execute("select expected,quoted,suspended,missing,status from quote_coverage").fetchone()
        self.assertEqual(row,(2001,1100,1,900,"pending"))
        self.assertIsNone(self.m.execute("select day from availability").fetchone())
        self.assertEqual(direct.check_coverage(self.s,day,set(codes)-{codes[-2]},lookup)[5],"verified")
        feed.fetch.assert_called_once()

    def test_individual_quotes_distinguish_recoverable_bars_from_source_gaps(self):
        day="20261204"
        with self.s:self.s.executemany("insert into instrument(code,listed) values(?,'20190101')",
                                      [(c,) for c in ("A","B","C")])
        row={"ts_code":"B","trade_date":day,"close":12}
        lookup=lambda code,d:row if code=="B" else None
        self.assertEqual(direct.check_coverage(self.s,day,{"A"},lambda d:set(),lookup)[5],"pending")
        restored={}
        result=direct.check_coverage(self.s,day,{"A"},lambda d:set(),lookup,restored)
        self.assertEqual((result[2],result[4],result[5],result[6]),(2,1,"limited","C"))
        self.assertEqual(restored,{"B":row})

    def test_wide_early_gaps_require_successful_individual_queries(self):
        day="19950209"
        codes=[f"{i:06}.SZ" for i in range(1,31)]
        control="600001.SH"
        with self.s:
            self.s.executemany("insert into instrument(code,listed) values(?,'19920101')",[(c,) for c in [control,*codes]])
        def quote(code,d):
            if code in (control,codes[-1]):return {"ts_code":code,"trade_date":d}
        rows={}
        lookup=Mock(side_effect=quote)
        audit=direct.check_coverage(self.s,day,{control},None,lookup,rows)
        self.assertEqual(audit[2:6],(2,0,29,"limited"))
        self.assertEqual(set(rows),{codes[-1]})
        self.assertEqual({call.args[0] for call in lookup.call_args_list},set(codes)|{control})
        self.assertEqual(direct.check_coverage(self.s,day,{control},None,lambda c,d:None,{})[5],"pending")
        def unreliable(code,d):
            if code==codes[5]:raise direct.ProviderError("timeout")
            return quote(code,d)
        with self.assertRaisesRegex(direct.ProviderError,"timeout"):
            direct.check_coverage(self.s,day,{control},None,unreliable,{})
        lookup.reset_mock()
        self.assertEqual(direct.check_coverage(self.s,"20261207",{control},None,lookup,{})[5],"pending")
        lookup.assert_not_called()

    def test_daily_revisits_historical_days_that_hold_up_publication(self):
        old="19930917"
        recent="20261204"
        with self.m:
            self.m.execute("insert into availability values(?,'TuShare','已返回')",(recent,))
            for d in (old,recent):
                self.m.execute("insert into quote_coverage(day,status) values(?,?)",(d,"pending" if d==old else "verified"))
        with self.s:self.s.execute("insert into daily_sync(day) values(?)",(recent,))
        fetched=[]
        def stream(provider,days,fields):
            for d in days:
                fetched.append(d)
                yield d,{}
        with patch.object(direct,"connect",return_value=store.connect(self.root/"market.sqlite")), patch.object(history,"writer",return_value=contextlib.nullcontext(self.s)), patch.object(direct.security_codes,"migrate"), patch.object(direct,"reference"), patch.object(direct,"trading_days",return_value=[recent]), patch.object(direct.history_ranges,"fetch_days",stream), patch.object(direct,"save_day"), patch.object(direct,"publish_pending"):
            result=direct.run("daily",recent,provider=Mock())
        self.assertEqual(result,[recent])
        self.assertCountEqual(fetched,[old,recent])

    def test_share_only_migration(self):
        with self.s:self.s.execute("insert into shares values('300114.SZ','20250214',12345)")
        security_codes.migrate(self.m,self.s)
        self.assertEqual(self.s.execute("select * from shares").fetchall(),[("302132.SZ","20250214",12345)])
        self.assertEqual(self.s.execute("select dirty from state where code='302132.SZ'").fetchone(),(1,))
        security_codes.migrate(self.m,self.s)
        self.assertEqual(self.s.execute("select count(*) from shares").fetchone(),(1,))

    def test_switch_failure_and_historical_protection(self):
        with self.m:self.m.execute("insert into availability values('20261204','TuShare','已返回')")
        with self.s:history.setinfo(self.s,"calculation_epoch","fixture")
        def save():return publish.publish(self.m,history_path=self.root/"stocks.sqlite")
        old=save()
        replace=publish.os.replace
        def interrupt(src,dest):
            if dest.name=="current.js":raise OSError("injected pointer failure")
            replace(src,dest)
        with patch.object(publish.os,"replace",side_effect=interrupt),self.assertRaises(OSError):save()
        self.assertTrue(publish.is_current(self.m,"fixture"))
        self.assertEqual(publish.current_version(),old)
        def after(src,dest):
            replace(src,dest)
            if dest.name=="current.js":raise OSError("injected after switch")
        with patch.object(publish.os,"replace",side_effect=after),self.assertRaises(OSError):save()
        switched=publish.current_version()
        self.assertNotEqual(switched,old)
        self.assertTrue((self.root/"data/releases"/switched/"catalog.js").exists())
        self.assertFalse(publish.is_current(self.m,"fixture"))
        current=save()
        backup=self.root/"books.json"
        backup.write_text(json.dumps({"practice":{"plans":[]},"personal":{"plans":[{"release":old}]}}))
        with patch.object(release_retention,"ROOT",self.root):
            self.assertEqual(release_retention.prune(1,[backup]),[switched])
            release_retention.prune(1,[backup],True)
        for v in (old,current):self.assertTrue((self.root/"data/releases"/v/"ALL.js").exists())

    def test_ipo_excluded_from_publication_and_raw_quote_retained(self):
        day="20240703"
        with self.m:
            self.m.execute("insert into availability values(?,'TuShare','已返回')",(day,))
            for code,prev,close in (("603350.SH",20.56,41.19),("600000.SH",10,10.1)):
                self.m.execute("insert into stock values(?,?)",(code,code))
                self.m.execute("insert into bar(code,day,o,h,l,c,prev,vol) values(?,?,?,?,?,?,?,100)",(code,day,close,close,close,close,prev))
        with self.s:self.s.execute("insert into instrument(code,listed) values('603350.SH',?)",(day,))
        v=publish.publish(self.m,history_path=self.root/"stocks.sqlite")
        path=self.root/"data/releases"/v
        box=json.loads((path/"ALL.js").read_text().split(",",1)[1].strip().rstrip(";")[:-1])["ALL"][0]
        self.assertEqual((box[3],box[4],box[6],box[7]),(2,1,1,1))
        self.assertEqual(self.m.execute("select prev,c from bar where code='603350.SH'").fetchone(),(20.56,41.19))

    def test_partial_industry_cache_can_retry_and_get_is_read_only(self):
        rr=relative_returns
        with patch.object(store,"STATE",self.root):
            self.assertEqual(rr.index_closes("a","b",{"X.SI"},False)[0],{"a":{},"b":{}})
            self.assertFalse((self.root/"benchmarks.sqlite").exists())
            with rr.cache() as c,c:
                for day in ("a","b"):
                    c.execute("insert into checked values('sw_daily',?,?)",(day,time.time()-90000))
                    c.execute("insert into price values(?, 'X.SI', 100)",(day,))
                    c.execute("insert into checked values('index_daily',?,?)",(day,time.time()))
            with patch.object(rr.threading,"Thread") as thread,patch.object(rr,"pending",set()):
                rr.index_closes("a","b",{"X.SI","Y.SI"},True)
                self.assertEqual(thread.call_count,2)
