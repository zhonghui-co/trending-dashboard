"""Raspberry Pi's Beijing-time close and bounded same-day retries."""
import contextlib
import json
import os

import direct
import store
from sync import Provider,ProviderError

SLOTS=((16,30),(16,40),(16,50),(17,0),(17,15),(18,0))


def record(path,data):
    tmp=path.with_suffix(".tmp")
    tmp.write_text(json.dumps(data,ensure_ascii=False),encoding="utf8")
    os.replace(tmp,path)


def run(now):
    if (now.hour,now.minute)<SLOTS[0]:return
    day=now.strftime("%Y%m%d")
    path=store.STATE/"pi-close.json"
    try:last=json.loads(path.read_text(encoding="utf8"))
    except (OSError,ValueError):last={}
    if last.get("day")==day and last.get("status") in ("ready","closed"):return
    provider=Provider()
    schedule=provider.fetch("trade_cal","cal_date,is_open",exchange="SSE",start_date=day,end_date=day)
    if len(schedule)!=1 or schedule[0].get("cal_date")!=day:raise ProviderError("未取得今日交易日历，将重试。")
    if not int(schedule[0]["is_open"]):
        record(path,dict(day=day,status="closed"))
        return
    started=(last.get("started") if last.get("day")==day else None) or now.isoformat()
    record(path,dict(day=day,status="running",started=started,attempted=now.isoformat()))
    try:
        direct.run("daily",day,start=day,provider=provider,require_close=day)
        with contextlib.closing(store.connect()) as db:
            counts=db.execute("select count(*),count(factor),count(cap),count(free),count(flow),count(up),count(down) from bar where day=?",(day,)).fetchone()
            version=store.meta(db,"published_version")
            audit=db.execute("select status from quote_coverage where day=?",(day,)).fetchone()
        if (not counts[0] or not version or version[:8]!=day or version!=direct.publish.current_version()
            or not audit or audit[0]=="pending"):raise ProviderError("日线已取回，当日快照仍待核验。")
        missing={field:counts[0]-n for field,n in zip(("绝对因子","市值","流通股本","大单资金","涨停价","跌停价"),counts[1:]) if n!=counts[0]}
        state="partial" if missing else "ready"
        record(path,dict(day=day,version=version,status=state,missing=missing,started=started,attempted=now.isoformat(),finished=store.day_cn().isoformat()))
        print("盘后已发布",day,version,"待补字段",missing,flush=True)
    except Exception as exc:
        record(path,dict(day=day,status="retry",message=str(exc),started=started,attempted=now.isoformat(),checked=store.day_cn().isoformat()))
        raise
