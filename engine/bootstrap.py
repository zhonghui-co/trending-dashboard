"""Prepare and certify the local installation under the shared jobs.py writer lock."""
import contextlib
import json
import os

import data_audit
import direct
import history
import job_progress
import pi_window
import snapshot_integrity
import store
import security_codes
from security_codes import VERSION

def read_json(path, script=False):
    try:
        content=path.read_text(encoding="utf8")
        if script:content=content.split("=",1)[1].strip().rstrip(";")
        return json.loads(content)
    except (OSError,ValueError,IndexError):return None

def snapshot_files(cat):
    parts={row[2] for row in cat["stocks"]}
    if cat.get("nameHistoryPart") is not None:parts.add(cat["nameHistoryPart"])
    for years in (cat.get("chartHistory") or {}).get("pages",{}).values():parts.update(years.values())
    return {"catalog.js","ALL.js","L1.js","L2.js","L3.js","scanner.js"}|{"s%d.js"%i for i in parts}

def snapshot_days():
    root=store.ROOT/"data"
    version=read_json(root/"current.js",True)
    if not isinstance(version,str) or not version.replace("-","").isalnum():return []
    folder=root/"releases"/version
    cat=read_json(folder/"catalog.js",True) or {}
    try:
        if cat.get("version")!=version or cat.get("identityVersion")!=VERSION or cat.get("sampleRule")!="close-to-close-v2":return []
        pages=cat.get("chartHistory") or {}
        if snapshot_integrity.valid(folder,snapshot_files(cat)):
            return pages.get("days",[])+cat["days"]
    except (KeyError,IndexError,TypeError,AttributeError):pass
    return []

def run(end):
    job_progress.report("核验本地行情与快照")
    print("检查本地交易日、行情行数和快照文件…",flush=True)
    cached=snapshot_days()
    token=store.ROOT/"tushare.key"
    configured=bool(os.environ.get("TUSHARE_TOKEN") or (token.is_file() and token.stat().st_size))
    with contextlib.closing(store.connect()) as market, history.writer() as stocks:
        pi_window.trim(market,stocks,pi_window.floor())
        security_codes.migrate(market,stocks)
        bars=dict(market.execute("select day,count(*) from bar group by day"))
        quotes=dict(stocks.execute("select day,count(*) from quote group by day"))
        checkpoints={d:(n,f) for d,n,f in stocks.execute("select day,quotes,factors from daily_sync")}
        # Use the recorded number of factors on that date. Early upstream blanks
        # are valid, a factor that was present when the day was saved is recoverable.
        # Group only the sparse misses; a day-index scan would seek every full row.
        missing_market=dict(market.execute("select day,count(*) from bar where factor is null group by +day"))
        missing_stock=dict(stocks.execute("select day,count(*) from quote where factor is null group by +day"))
        availability={r[0] for r in market.execute("select day from availability")}
        retry={d for d in availability|set(checkpoints)|set(bars)|set(quotes)
               if d not in availability or not bars.get(d) or bars[d]!=quotes.get(d) or
               (bars[d],bars[d]-missing_market.get(d,0))!=checkpoints.get(d) or
               missing_market.get(d,0)!=missing_stock.get(d,0)}
        series={r[0] for r in market.execute("select day from series where id='ALL'")}
        candles={r[0] for r in market.execute("select day from candles where id='ALL'")}
        # Stored counts distinguish absent upstream factors from lost indicator rows.
        metric_counts=dict(stocks.execute("select code,count(*) from metric group by code"))
        dirty=[(code,) for code,count in stocks.execute("select code,metrics from state where dirty=0")
               if (count or 0)!=metric_counts.get(code,0)]
        with stocks:
            stocks.executemany("update state set dirty=1 where code=?",dirty)
            stocks.execute("""insert into state(code,dirty) select i.code,1 from instrument i
                where not exists(select 1 from state s where s.code=i.code)
                and exists(select 1 from quote q where q.code=i.code)""")
        needs_calc=stocks.execute("select 1 from state where dirty=1 or version is null or version<>? limit 1",(history.PARAM_VERSION,)).fetchone()
        if availability and (needs_calc or sorted(availability)!=cached):
            with market:store.put(market,"snapshot_dirty",True)
        repair_series=retry | (availability ^ series) | (availability ^ candles)
        if availability and repair_series:
            earliest=min(repair_series)
            with market:store.put(market,"dirty_from",min(earliest,store.meta(market,"dirty_from") or earliest))
        scheduled=[r[0] for r in stocks.execute("select day from schedule order by day")]
        certificate=read_json(store.STATE/"verified.json") or {}
        current=direct.publish.is_current(market,history.info(stocks,"calculation_epoch"))
        snapshot_dirty=store.meta(market,"snapshot_dirty")
        data_dirty=store.meta(market,"dirty_from")
        version=read_json(store.ROOT/"data/current.js",True)
        clean=(cached and cached==scheduled and current and not retry and not needs_calc
               and not data_dirty and not snapshot_dirty and certificate.get("through")==end
               and certificate.get("securityCoverage") and certificate.get("version")==version)
        if clean:
            print("已核对本地行情，共 %d 个交易日。"%len(cached),flush=True)
            return
        locally_ready=availability and availability==set(scheduled) and not retry
        if locally_ready and (snapshot_dirty or (not configured and (data_dirty or not current))):
            direct.publish_pending(market,stocks)
            cached=snapshot_days()
    if not configured:
        print("已有本地行情可离线使用，配置 TuShare 密钥后自动补齐。" if cached else "等待配置 TuShare 密钥。",flush=True)
        return
    print("对照 TuShare 交易日历，自动续接未完成日期…",flush=True)
    days=direct.run("full",end,repair_days=retry,refresh_recent=certificate.get("through")!=end)
    certify(end,days)

def certify(end,days):
    job_progress.report("逐日核验行情、复权参数和快照")
    print("逐日核验两个行情库、复权参数和发布日历…",flush=True)
    if not days:raise ValueError("未收到可核验的开市日。")
    result=data_audit.inspect(days[0],days[-1])
    totals=result["覆盖条数"]
    if (snapshot_days()!=days or result["开市日"]!=len(days) or result["按日两库及市场走势缺口"]
        or result["复权参数缺口日期"] or result["证券覆盖核验"]["pending"] or result["证券覆盖核验"]["unchecked"]):
        raise ValueError("交易日、快照或复权参数未通过完整性校验，将在下次启动时复查。")
    certificate={"through":end,"first":days[0],"last":days[-1],"days":len(days),
                 "version":read_json(store.ROOT/"data/current.js",True),"counts":totals,
                 "securityCoverage":result["证券覆盖核验"],"partialDays":len(result["部分字段缺数日期"])}
    dest=store.STATE/"verified.json";tmp=dest.with_suffix(".tmp")
    tmp.write_text(json.dumps(certificate,ensure_ascii=False),encoding="utf8")
    os.replace(tmp,dest)
    print("已核验 %d 个交易日、%d 条个股日线，缺源端复权因子 %d 条。"%(len(days),totals["个股原价"],totals["个股原价"]-totals["绝对因子"]),flush=True)
