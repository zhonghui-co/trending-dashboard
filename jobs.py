#!/usr/bin/env python3
"""Stable, headless scheduler entry point. Exit 0 on success; 1 on failures; 75 if already running."""
import argparse
import contextlib
import datetime as dt
import json
import os
import sys
from pathlib import Path

ROOT=Path(__file__).resolve().parent
sys.path.insert(0,str(ROOT/"engine"))
import history
import pi_window
import security_codes
import history_access as access
import factor_repair
import sync
from store import STATE,ashare,day_cn
import direct
import job_progress
from security_codes import canonical

import filelock as fcntl

def refresh_coverage():
    path=STATE/"个股覆盖清单.csv"
    tmp=path.with_suffix(".tmp")
    with contextlib.closing(access.read_db()) as c,tmp.open("w",encoding="utf-8-sig",newline="") as stream:
        access.export_rows(access.gaps(c),stream)
    os.replace(tmp,path)

def publish_if_changed():
    if not (STATE/"market.sqlite").is_file():return
    with (STATE/"sync.lock").open("a") as lock:
        fcntl.flock(lock,fcntl.LOCK_EX)
        with history.writer() as stocks,contextlib.closing(sync.connect()) as market:
            security_codes.migrate(market,stocks)
            direct.publish_pending(market,stocks)

def maintain_backlog(c,provider,end,options,batch):
    errors=[]
    try:
        try:
            factor_repair.repair(c,provider,end,options.code,batch,options.force)
        except sync.ProviderError as exc:
            errors.append(str(exc))
        try:
            history.sync_history(c,provider,end,options.force,options.code,batch)
        except sync.ProviderError as exc:
            errors.append(str(exc))
    finally:
        history.calculate(c)
    if errors:
        raise sync.ProviderError("；".join(errors))

def run(a):
    limit=day_cn();end=pi_window.session_date(limit,pi_window.enabled()).strftime("%Y%m%d")
    if a.end:
        dt.datetime.strptime(a.end,"%Y%m%d");end=min(end,a.end)
    if a.action=="snapshots":
        import release_retention
        release_retention.prune(a.keep,a.account_backup,a.apply)
        return
    complete_full=a.action=="full" and not (a.start or a.end or a.batch or a.force)
    if a.action=="prepare" or complete_full:
        if complete_full:sync.Provider()  # An explicit full download requires credentials.
        import bootstrap
        bootstrap.run(end)
        refresh_coverage()
        return
    if a.action=="audit":
        import data_audit as audit_coverage
        print(json.dumps(audit_coverage.inspect(a.start,end if a.end else None),ensure_ascii=False,indent=2))
        return
    if a.action in ("status","gaps","export"):
        with contextlib.closing(access.read_db()) as c:
            if a.action=="status":print(json.dumps(history.summary(c),ensure_ascii=False,indent=2))
            elif a.action=="gaps":access.export_rows(access.gaps(c),sys.stdout)
            else:
                if not a.code or not ashare(a.code):raise ValueError("请指定 --code 000001.SZ 形式的沪深股票。")
                result=access.prices(c,a.code,end,a.basis)
                for r in result["rows"]:r.update(code=a.code,mode=a.basis,anchor_day=(result["anchor"] or {}).get("day"),anchor_factor=(result["anchor"] or {}).get("factor"))
                access.export_rows(result["rows"],sys.stdout)
        return
    if a.action in ("init","full","daily","scheduled"):
        action=a.action
        if action=="scheduled" and pi_window.enabled():
            import pi_close
            pi_close.run(limit)
            return
        if action=="scheduled":
            marker=STATE/"schedule-success.txt"
            if marker.exists() and marker.read_text().strip()==end:
                direct.run("full",end,batch=a.batch or 20)
                refresh_coverage()
                return
            action="daily"
        direct.run(action,end,a.start,a.batch,a.force)
        refresh_coverage()
        if a.action=="scheduled":
            tmp=marker.with_suffix(".tmp");tmp.write_text(end);os.replace(tmp,marker)
        return
    try:
        with history.writer() as c:
            cutoff=pi_window.floor()
            if cutoff:
                with contextlib.closing(sync.connect()) as market:pi_window.trim(market,c,cutoff)
                pi_window.check_space()
            if a.action=="calculate":history.calculate(c,a.code)
            elif a.action=="factors":
                try:factor_repair.repair(c,sync.Provider(),end,a.code,a.batch,a.force)
                finally:history.calculate(c)
            elif a.action=="backfill":maintain_backlog(c,sync.Provider(),end,a,a.batch)
    finally:
        refresh_coverage()
        publish_if_changed()

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("action",choices=["prepare","scheduled","daily","backfill","factors","calculate","init","full","export","gaps","status","audit","snapshots"])
    p.add_argument("--end",help="YYYYMMDD，收盘基准");p.add_argument("--code");p.add_argument("--basis",choices=("qfq",),default="qfq",help="个股日线按截至日向前复权")
    p.add_argument("--batch",type=int,help="每批最多核对的因子证券数、历史证券年度数");p.add_argument("--start",help="起始交易日期 YYYYMMDD")
    p.add_argument("--force",action="store_true",help="重拉指定范围，核对历史更正")
    p.add_argument("--keep",type=int,default=3,help="清理时保留最近几份快照")
    p.add_argument("--account-backup",type=Path,action="append",default=[],help="保护该浏览器个人与练习预案引用的版本，可重复")
    p.add_argument("--apply",action="store_true",help="执行快照清理，默认仅列出")
    a=p.parse_args()
    if a.batch is not None and a.batch<1:p.error("--batch must be positive")
    if a.start:dt.datetime.strptime(a.start,"%Y%m%d")
    if a.code:a.code=canonical(a.code)
    if a.code and not ashare(a.code):p.error("invalid SH/SZ code")
    if a.action in ("status","export","gaps","audit"):run(a);return 0
    STATE.mkdir(parents=True,exist_ok=True)
    with (STATE/"job.lock").open("a") as lock:
        try:fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        except BlockingIOError:print("任务重叠，保留正在运行的作业。",file=sys.stderr);return 75
        marker=STATE/"job-owner.json"
        tmp=marker.with_suffix(".tmp");tmp.write_text(json.dumps({"pid":os.getpid()}));os.replace(tmp,marker)
        report={"started":day_cn().isoformat(),"action":a.action}
        try:
            job_progress.path=STATE/"progress.json"
            job_progress.report("检查任务",action=a.action)
            run(a);report["ok"]=True;return 0
        except sync.TransientProviderError as e:
            report.update(ok=False,error=str(e),retryable=True);print(str(e),file=sys.stderr);return 69
        except Exception as e:
            report.update(ok=False,error=str(e));print(str(e),file=sys.stderr);return 1
        finally:
            report["finished"]=day_cn().isoformat()
            tmp=STATE/"job-result.tmp";tmp.write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding="utf8")
            os.replace(tmp,STATE/"job-result.json")
            job_progress.path=None
            marker.unlink(missing_ok=True)
if __name__=="__main__":sys.exit(main())
