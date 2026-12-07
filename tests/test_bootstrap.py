"""Run the real first-start pipeline in an empty installation, then damage its local outputs."""
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest

ROOT=Path(__file__).resolve().parents[1]

class StartUp(unittest.TestCase):
    def test_empty_resume_and_repair(self):
        self.check_installation(False)

    def test_pi_empty_resume_and_repair(self):
        self.check_installation(True)

    def check_installation(self, pi):
        with tempfile.TemporaryDirectory() as tmp:
            folder=Path(tmp)
            shutil.copytree(ROOT/"engine",folder/"engine",ignore=shutil.ignore_patterns("__pycache__"))
            shutil.copy2(ROOT/"jobs.py",folder)
            if pi:
                (folder/"state").mkdir()
                (folder/"state/pi-installation").touch()
            result=subprocess.run([sys.executable,"-c",FIXTURE],cwd=folder,
                env=dict(os.environ,TUSHARE_TOKEN="test-fixture"),capture_output=True,text=True,timeout=60)
            self.assertEqual(result.returncode,0,result.stdout+result.stderr)

FIXTURE="""
import datetime as dt
import json,os,sys
from pathlib import Path
import jobs
import direct,store,history,bootstrap
from unittest.mock import patch

pi=Path("state/pi-installation").exists()
if pi:
    store.day_cn=lambda:dt.datetime(2026,12,7,20)
days=['20181207','20181210','20181211'] if pi else ['19901219','19901220','19901221']
requests=[]
class Provider:
    def fetch(self,api,fields,**p):
        if api=='trade_cal':
            if pi:assert p['start_date']>=days[0]
            return [dict(cal_date=d,is_open=1) for d in days]
        if api in ('moneyflow','stk_limit'):return []
        lo=p.get('trade_date',p.get('start_date'))
        hi=p.get('trade_date',p.get('end_date'))
        selected=[d for d in days if lo<=d<=hi]
        if api=='daily':requests.extend(selected)
        data={'daily':dict(open=11,high=13,low=10,close=12,pre_close=11,vol=120,amount=1440),
              'daily_basic':dict(total_mv=23700,free_share=1200,turnover_rate_f=2),
              'adj_factor':dict(adj_factor=1)}
        return [dict(ts_code='600601.SH',trade_date=d,**data[api]) for d in selected]

def reference(m,s,p,end):
    with m:store.put(m,'source','TuShare')
    with s:s.execute("insert or ignore into instrument values('600601.SH','历史样本','19901219',null,'L')")

sys.argv=['jobs.py','prepare','--end',days[-1]]
stamp=Path('state/tushare/verified.json')
with patch.object(direct,'Provider',return_value=Provider()),patch.object(direct,'reference',reference):
    assert jobs.main()==0
    assert requests==days and bootstrap.snapshot_days()==days
    if pi:
        folder=Path('data/releases')/json.loads(stamp.read_text())['version']
        assert bootstrap.read_json(folder/'catalog.js',True)['historyFloor']==days[0]
        assert not Path('data/history-start.json').exists()
    assert json.loads(stamp.read_text())['counts']['技术参数记录']==3
    requests.clear()
    with patch.object(direct,'trading_days',side_effect=AssertionError('已核验日重复下载')):
        assert jobs.main()==0
    assert not requests
    with history.writer() as db,db:db.execute('delete from quote where day=?',(days[1],))
    release=Path('data/releases')/json.loads(stamp.read_text())['version']
    (release/'scanner.js').unlink()
    assert not bootstrap.snapshot_days()
    assert jobs.main()==0 and requests==[days[1]]
    assert bootstrap.snapshot_days()==days
    requests.clear()
    release=Path('data/releases')/json.loads(stamp.read_text())['version']
    with history.writer() as db,db:db.execute('update quote set factor=null where day=?',(days[0],))
    assert jobs.main()==0 and requests==days[:1]
    requests.clear()
    release=Path('data/releases')/json.loads(stamp.read_text())['version']
    (release/'ALL.js').write_bytes(b'incorrect non-empty contents')
    with history.writer() as db,db:db.execute('delete from metric where day=?',(days[0],))
    assert jobs.main()==0 and not requests
    assert json.loads(stamp.read_text())['counts']['技术参数记录']==3 and bootstrap.snapshot_days()==days
    release=Path('data/releases')/json.loads(stamp.read_text())['version']
    (release/'L2.js').unlink()
    with patch.dict(os.environ,{'TUSHARE_TOKEN':''}),patch.object(direct,'run',side_effect=AssertionError('离线联网')):
        assert jobs.main()==0 and bootstrap.snapshot_days()==days
"""
