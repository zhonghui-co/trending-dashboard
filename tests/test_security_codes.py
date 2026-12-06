"""One quoted security across the 2025-02-17 Shenzhen code change."""
import sys
import unittest
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"engine"))
from security_codes import lookup,normalize

class Identity(unittest.TestCase):
    def test_complementary_fields(self):
        old,new="300114.SZ","302132.SZ"
        data={old:{"ts_code":old,"c":72.18,"flow":-.35},new:{"ts_code":new,"c":72.18,"factor":5.9757}}
        result=normalize(data,"20250214","示例")
        self.assertEqual(result,{new:{"ts_code":new,"c":72.18,"factor":5.9757,"flow":-.35}})
        self.assertEqual(lookup(old),new)
        self.assertEqual(lookup("中航电测"),new)
    def test_historical_renumbering(self):
        for old,new,factor in (("000022.SZ","001872.SZ",1.2672),("000043.SZ","001914.SZ",1.6657)):
            quotes={old:{"ts_code":old,"factor":None},new:{"ts_code":new,"factor":factor}}
            self.assertEqual(list(normalize(quotes,"20000721","adj_factor")), [new])
            self.assertEqual(quotes[new]["factor"],factor)
            self.assertEqual(lookup(old[:6]),new)
    def test_moneyflow_uses_one_contemporaneous_row(self):
        old,new="000043.SZ","001914.SZ"
        data={old:{"buy_lg_amount":5556.75,"sell_lg_amount":None},
              new:{"buy_lg_amount":6722.57,"sell_lg_amount":5273.8}}
        self.assertEqual(normalize(data,"20191108","moneyflow"),
                         {new:{"ts_code":new,"buy_lg_amount":5556.75,"sell_lg_amount":None}})
    def test_disagreement_and_post_change_code(self):
        old,new="300114.SZ","302132.SZ"
        with self.assertRaisesRegex(ValueError,"不一致"):
            normalize({old:{"c":10},new:{"c":11}},"20250214","示例")
        with self.assertRaisesRegex(ValueError,"生效后"):
            normalize({old:{"c":10}},"20250217","示例")
