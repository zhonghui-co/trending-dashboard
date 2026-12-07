"""As-of membership, field coverage, selection freeze and future outcome isolation."""
import contextlib
import datetime as dt
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"engine"))
import history
import review
import store


class Review(unittest.TestCase):
    def setUp(self):
        temp=tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root=Path(temp.name)
        market=root/"market.sqlite"
        for name,value in (("DB",market),("STATE",root)):
            patcher=patch.object(review,name,value)
            patcher.start()
            self.addCleanup(patcher.stop)
        with contextlib.closing(history.db(root/"stocks.sqlite")):pass
        self.c=store.connect(market)
        self.addCleanup(self.c.close)
        self.c.execute("attach database ? as prices",(str(root/"stocks.sqlite"),))
        self.days=[(dt.date(2025,1,1)+dt.timedelta(days=i)).strftime("%Y%m%d") for i in range(125)]
        for i,day in enumerate(self.days):
            val=90 if 118<=i<120 else 100
            self.c.execute("insert into series values('ALL',?,?,?)",(day,val,val))
            self.c.execute("insert into availability values(?,'TuShare','已返回')",(day,))
        self.c.execute("insert into sector values('A','行业甲','L2',null)")
        self.c.execute("insert into sector values('B','行业乙','L2',null)")
        for stock in ("a","b","c"):
            self.c.execute("insert into stock values(?,?)",(stock,stock))
            for i in range(114,125):
                day=self.days[i]
                if stock=="c" and i==118:continue
                flag=2 if ((stock=="a" and i==115) or (stock=="b" and i==121)) else 0
                white=None if stock=="c" else 2
                self.c.execute("insert into prices.metric(code,day,white,yellow,flags) values(?,?,?,?,?)",(stock,day,white,1,flag))
                self.c.execute("insert into prices.quote(code,day,c,factor) values(?,?,?,?)",(stock,day,5 if i>=123 else 10,2.2 if i>=123 else 1))
                self.c.execute("insert into bar(code,day,c,prev,flow) values(?,?,10,9,?)",(stock,day,None if stock=="b" else 1))
        old,new=self.days[0],self.days[119]
        self.c.executemany("insert into member values(?,?,?,?)",
            [("a","A",old,"99999999"),("b","B",old,new),("b","A",new,"99999999"),("c","B",old,"99999999")])
        self.c.commit()

    def test_turn_excludes_future_b1_and_outcome(self):
        day=self.days[120]
        self.assertFalse(review.frozen_turn(day,0,self.days[122],None)["frozen"])
        self.assertFalse((review.STATE/"reviews.sqlite").exists())
        review.freeze_known()
        r=review.frozen_turn(day,0,self.days[122],None)
        self.assertTrue(r["frozen"])
        self.assertEqual(r["start"],self.days[118])
        self.assertEqual([row[0] for row in r["rows"]],["a","b"])
        self.assertEqual([row[-1] for row in r["rows"]],[self.days[115],None])
        self.assertIsNone(r["check"])
        self.c.execute("update prices.metric set flags=0,white=0 where code='a'")
        self.c.commit()
        later=review.frozen_turn(day,0,self.days[124],None)
        self.assertEqual(later["rows"],r["rows"])
        self.assertEqual(later["check"],self.days[123])
        self.assertEqual(later["follow"],{"a":10.0,"b":10.0})

    def test_breadth_asof_and_missing_data(self):
        self.c.execute("update bar set cap=241.5 where code='a' and day=?",(self.days[120],))
        self.c.execute("update bar set cap=500 where code='a' and day=?",(self.days[121],))
        r=review.breadth(self.c,"A",self.days[120])
        self.assertEqual((r["today"]["total"],r["today"]["valid"],r["today"]["above"],r["today"]["flow"]),(2,2,2,1))
        self.assertEqual(r["before"]["total"],1)
        self.assertEqual({row[0]:row[3] for row in r["members"]},{"a":241.5,"b":None})
        r=review.breadth(self.c,"B",self.days[120])
        self.assertEqual(r["today"]["valid"],0)
        self.assertIsNone(r["members"][0][2])

    def test_unpublished_sessions_do_not_complete_t_plus_three(self):
        self.c.execute("delete from series where day>=?",(self.days[123],))
        self.c.commit()
        r=review.frozen_turn(self.days[120],0,self.days[124],None)
        self.assertIsNone(r["check"])
