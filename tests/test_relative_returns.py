import contextlib
from pathlib import Path
import tempfile
import sys
import unittest
from unittest.mock import patch
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"engine"))
import history
import relative_returns as rr
import review
import store

class Ranking(unittest.TestCase):
    def test_common_endpoints_membership_and_compounding(self):
        start,d1,end="20260105","20260106","20260107"
        with tempfile.TemporaryDirectory() as tmp,patch.object(review,"STATE",Path(tmp)),patch.object(review,"DB",Path(tmp)/"market.sqlite"):
            with contextlib.closing(store.connect(review.DB)) as c,c:
                c.executemany("insert into series values('ALL',?,10,10)",[(start,),(d1,),(end,)])
                c.executemany("insert into member values(?,?,?,?)",[("A","X",start,"99999999"),("B","Y",start,end),("B","X",end,"99999999")])
                c.executemany("insert into bar(code,day,c,prev) values(?,?,?,?)",[("A",d1,11,10),("B",d1,8,10),("A",end,6,5.5),("B",end,10,8)])
            with contextlib.closing(history.db(Path(tmp)/"stocks.sqlite")) as c,c:
                c.executemany("insert into quote(code,day,c,factor) values(?,?,?,?)",
                              [("A",start,10,1),("A",end,6,2),("B",start,10,1),("B",end,10,None),("C",end,1,1)])
            raw={start:{rr.MARKET:100},end:{rr.MARKET:105,"X":130}}
            rr.local_returns.cache_clear()
            with patch.object(rr,"index_closes",return_value=(raw,False,[])):
                data=rr.rankings("fixture",start,end)
                self.assertAlmostEqual(data["market"],5)
                self.assertAlmostEqual(data["stocks"]["A"],20)
                self.assertEqual(set(data["stocks"]),{"A"})
                self.assertNotIn("Y",data["sectors"])
                value,source=data["sectors"]["X"]
                self.assertEqual(source,"等权")
                self.assertAlmostEqual(value,100*(1.1*((6/5.5+10/8)/2)-1))
                # Official index closes always win when both endpoints exist.
                raw[start]["X"]=125
                data=rr.rankings("fixture",start,end)
                v,source=data["sectors"]["X"]
                self.assertEqual(source,"申万")
                self.assertAlmostEqual(v-data["market"],-1)
                self.assertAlmostEqual(data["stocks"]["A"]-v,16)
            rr.local_returns.cache_clear()
