"""Build the entire portable dataset exclusively from TuShare, checkpointed by trading day."""
import calendar
import concurrent.futures
from functools import lru_cache
from itertools import islice
import contextlib
import datetime as dt
import math

import history
import pi_window
import job_progress
import history_ranges
import publish
import security_codes
import stock_names
from store import STATE, connect, day_cn, meta, put
from sync import Provider, ProviderError, aggregates, refresh_members

SOURCE = "TuShare"
FIRST_DAY = "19901219"
FIELDS = {
    "daily":"ts_code,trade_date,open,high,low,close,pre_close,vol,amount",
    "adj_factor":"ts_code,trade_date,adj_factor",
    "daily_basic":"ts_code,trade_date,total_mv,free_share,turnover_rate_f",
    "moneyflow":"ts_code,trade_date,buy_lg_amount,sell_lg_amount,buy_elg_amount,sell_elg_amount",
    "stk_limit":"ts_code,trade_date,up_limit,down_limit",
}

def progress(action,lo,end,total,completed,day):
    job_progress.report("核对日线",action=action,start=lo,end=end,expected=total,completed=completed,lastSaved=day,unit="交易日")


def get_day(provider, day):
    return next(history_ranges.fetch_days(provider,[day],FIELDS))[1]

def valid_price(q):
    values = [q.get(k) for k in ("open","high","low","close")]
    return (all(isinstance(v,(float,int)) and math.isfinite(v) and v>0 for v in values)
            and q["high"] >= max(values) and q["low"] <= min(values) and q["vol"] >= 0)

def suspension_lookup(provider, floor=""):
    @lru_cache(maxsize=2)
    def month(year,number):
        prefix=f"{year:04}{number:02}"
        rows=provider.fetch("suspend_d","ts_code,trade_date,suspend_type,suspend_timing",
            start_date=max("20000103",floor,prefix+"01"),end_date=prefix+str(calendar.monthrange(year,number)[1]),suspend_type="S")
        by_day={}
        for row in rows:
            if row["suspend_type"]=="S" and not (row.get("suspend_timing") or "").strip():
                by_day.setdefault(row["trade_date"],set()).add(security_codes.canonical(row["ts_code"]))
        return by_day
    return lambda day:month(int(day[:4]),int(day[4:6])).get(day,set())

def security_quote_lookup(provider, floor=""):
    @lru_cache(maxsize=256)
    def by_year(code,year):
        rows=provider.fetch("daily",FIELDS["daily"],ts_code=code,start_date=max(floor,year+"0101"),end_date=year+"1231")
        if any(r["ts_code"]!=code or not r["trade_date"].startswith(year) for r in rows):
            raise ProviderError("逐证券交叉取数返回了其他代码或年份。")
        result={r["trade_date"]:r for r in rows}
        if len(result)!=len(rows):raise ProviderError("逐证券交叉取数返回了重复交易日。")
        return result
    def quote(code,day):
        found=by_year(code,day[:4]).get(day)
        if found:return found
        for former,(current,effective,_) in security_codes.CHANGES.items():
            if current==code and day<effective:
                return by_year(former,day[:4]).get(day)
        return None
    return quote

def check_coverage(stocks,day,codes,suspensions,stock_quote=None,restore=None):
    expected={code for code, in stocks.execute("""select code from instrument
        where listed<=? and (nullif(delisted,'') is null or delisted>?)""",(day,day))}
    absent=expected-set(codes)
    suspended=absent & suspensions(day) if absent and day>="20000103" and suspensions else set()
    missing=absent-suspended
    status="pending" if missing else "verified"
    broad=len(missing)>max(24,len(expected)//10)
    if missing and codes and stock_quote and (not broad or day<"20000103"):
        # Before the suspension archive, a whole exchange can lack daily bars.
        # Check a known quote first, then query EVERY missing security separately.
        # Transport failures propagate and never count as negative observations.
        symbols=sorted(missing)
        def account(code,row):
            if row is None:
                absent_at_source.add(code)
            elif restore is not None:
                restore[code]={**row,"ts_code":code}
        absent_at_source=set()
        if broad:
            controls={code[-3:]:code for code in sorted(codes)}
            if any(stock_quote(code,day) is None for code in controls.values()):
                return day,len(expected),len(codes),len(suspended),len(missing),"pending",", ".join(symbols[:8])
            with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
                for code,row in zip(symbols,pool.map(stock_quote,symbols,[day]*len(symbols))):
                    account(code,row)
        else:
            for code in symbols:account(code,stock_quote(code,day))
        missing-=set(restore or {})
        if not missing:status="verified"
        elif missing==absent_at_source:status="limited"
    if not expected or (not stock_quote and missing and not broad and day<"20000103"):status="limited"
    return day,len(expected),len(codes)+len(restore or {}),len(suspended),len(missing),status,", ".join(sorted(missing)[:8])

class CoverageGap(ProviderError):
    pass

def record_coverage(market,row):
    market.execute("insert or replace into quote_coverage values(?,?,?,?,?,?,?,?)",(*row,day_cn().date().isoformat()))

def save_day(market, stocks, day, tables, suspensions=None, stock_quote=None):
    bars, quotes, rates = [], [], []
    raw = tables["daily"]
    restored={}
    audit=check_coverage(stocks,day,raw,suspensions,stock_quote,restored)
    raw={**raw,**restored} if restored else raw
    if audit[5]=="pending":
        with market:record_coverage(market,audit)
        raise CoverageGap(day+" 在籍、未确认全天停牌的证券缺日线："+audit[6]+"；保留原行情并重试。")
    if not raw or (audit[5]=="limited" and day >= "20100101" and len(raw)<1000):
        raise ProviderError(day+" 全市场日线为空或明显不全，该日将重试。")
    basics=tables["daily_basic"]
    if day>="20100101" and basics and len(raw.keys() & basics.keys()) < .97 * len(basics):
        raise ProviderError(day+" 日线与每日指标的交易证券覆盖不匹配，保留断点。")
    old_bars={r[0]:r[1:] for r in market.execute(
        "select code,o,h,l,c,vol,factor,prev,cap,free,flow,up,down from bar where day=?", (day,))}
    old_rates=dict(market.execute("select b.code,t.rate from bar b join turnover t using(code,day) where b.day=?",(day,))) if old_bars else {}
    if any(code not in raw for code in old_bars):
        raise ProviderError(day+" 返回的证券集合比已保存日线少，保留旧数据。")
    for code, q in raw.items():
        if not valid_price(q):
            raise ProviderError(day+" "+code+" 日线范围异常。")
        basic = tables["daily_basic"].get(code,{})
        factor = tables["adj_factor"].get(code,{}).get("adj_factor")
        if factor is not None and (not math.isfinite(factor) or factor<=0):
            raise ProviderError(day+" "+code+" 复权因子无效。")
        flow = tables["moneyflow"].get(code,{})
        amounts = [flow.get(k) for k in ("buy_lg_amount","sell_lg_amount","buy_elg_amount","sell_elg_amount")]
        net = (amounts[0]-amounts[1]+amounts[2]-amounts[3])/10000 if None not in amounts else None
        lim = tables["stk_limit"].get(code,{})
        cap = basic.get("total_mv")
        cap = cap/10000 if cap is not None else None
        price = (code,day,q["open"],q["high"],q["low"],q["close"],q["vol"])
        bars.append((*price,factor,q.get("pre_close"),cap,basic.get("free_share"),net,lim.get("up_limit"),lim.get("down_limit")))
        quotes.append((*price,q.get("amount"),q.get("pre_close"),factor,cap,SOURCE))
        if basic.get("turnover_rate_f") is not None:
            rates.append((code,day,basic["turnover_rate_f"]))
    flags = [(q[0],) for q in quotes]
    # Market availability is the final checkpoint. Replaying a partial pair of commits is idempotent.
    with stocks:
        stocks.executemany("insert or ignore into instrument(code,name,status) values(?,?,'待名录')",[(c,c) for c, in flags])
        # Mark only quotes whose canonical OHLC, factor or auxiliary inputs changed.
        old_quotes=dict((r[0],tuple(r[1:])) for r in stocks.execute("""
            select code,o,h,l,c,vol,amount,prev,factor,cap from quote where day=?""",(day,)))
        changed=[]
        for q in quotes:
            code=q[0];old=old_quotes.get(code)
            current=q[2:-1]
            if old is None or any(v!=old[i] for i,v in enumerate(current) if v is not None):
                changed.append((code,))
        stocks.executemany("""insert into state(code,dirty) values(?,1) on conflict(code) do update set dirty=1""",changed)
        stocks.executemany("""insert into quote(code,day,o,h,l,c,vol,amount,prev,factor,cap,source)
            values(?,?,?,?,?,?,?,?,?,?,?,?) on conflict(code,day) do update set
            o=excluded.o,h=excluded.h,l=excluded.l,c=excluded.c,vol=excluded.vol,amount=coalesce(excluded.amount,quote.amount),
            prev=coalesce(excluded.prev,quote.prev),factor=coalesce(excluded.factor,quote.factor),cap=coalesce(excluded.cap,quote.cap),source=excluded.source""",quotes)
        saved_factors=sum(q[9] is not None or (q[0] in old_quotes and old_quotes[q[0]][7] is not None) for q in quotes)
        stocks.execute("insert or replace into daily_sync values(?,?,?,?)",(day,len(raw),saved_factors,day_cn().isoformat()))
        stocks.execute("insert or ignore into schedule values(?)",(day,))
    with market:
        record_coverage(market,audit)
        market.executemany("insert or ignore into universe values(?)",flags)
        market.executemany("insert or ignore into stock values(?,?)",[(c,c) for c, in flags])
        market.executemany("""insert into bar values(?,?,?,?,?,?,?,?,?,?,?,?,?,?) on conflict(code,day) do update set
            o=excluded.o,h=excluded.h,l=excluded.l,c=excluded.c,vol=excluded.vol,factor=coalesce(excluded.factor,bar.factor),
            prev=coalesce(excluded.prev,bar.prev),cap=coalesce(excluded.cap,bar.cap),free=coalesce(excluded.free,bar.free),
            flow=coalesce(excluded.flow,bar.flow),up=coalesce(excluded.up,bar.up),down=coalesce(excluded.down,bar.down)""",bars)
        market.executemany("insert or replace into turnover values(?,?,?)",rates)
        nflow = market.execute("select count(flow) from bar where day=?", (day,)).fetchone()[0]
        status = "已返回" if nflow==len(raw) else ("接口起始日前" if day<"20100101" else "资金待更新")
        market.execute("insert or replace into availability values(?,?,?)",(day,SOURCE+" 盘后",status))
        revised = bool(changed) or any(
            r[0] not in old_bars or any(v!=old for v,old in zip(r[2:],old_bars[r[0]]) if v is not None)
            for r in bars)
        # Late moneyflow or price limits affect the published review, but do not
        # change the price/volume/float inputs of either market index.
        affects_series=any(r[0] not in old_bars or any(r[i+2] is not None and r[i+2]!=old_bars[r[0]][i]
                           for i in (0,1,2,3,4,8)) for r in bars)
        if affects_series or any(old_rates.get(code)!=rate for code,_,rate in rates):
            put(market,"dirty_from",min(meta(market,"dirty_from") or day,day))
        elif revised:put(market,"snapshot_dirty",True)

def trading_days(provider, start, end):
    days = set()
    def calendar(year):
        lo,hi=max(start,str(year)+"0101"),min(end,str(year)+"1231")
        rows=provider.fetch("trade_cal","cal_date,is_open",exchange="SSE",start_date=lo,end_date=hi)
        if not rows:raise ProviderError("没有收到交易日历 "+lo+"~"+hi)
        return {r["cal_date"] for r in rows if lo<=r["cal_date"]<=hi and int(r["is_open"])}
    years=range(int(start[:4]),int(end[:4])+1)
    with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
        for part in pool.map(calendar,years):days.update(part)
    return sorted(days)

def reference(market, stocks, provider, end):
    checked=day_cn().strftime("%Y%m%d")
    stock_names.refresh(market,provider,checked)
    if meta(market,"members_asof") != checked:
        print("从 TuShare 更新申万三级分类与历史成员…",flush=True)
        with market:
            refresh_members(market,provider,checked)
    if history.info(stocks,"master_verified") != checked:
        history.master(stocks,provider)
    with market:
        market.executemany("insert or replace into stock values(?,?)",stocks.execute("select code,name from instrument"))
        put(market,"source",SOURCE)

def publish_pending(market, stocks):
    dirty = meta(market,"dirty_from")
    if not dirty and not meta(market,"snapshot_dirty") and publish.is_current(market,history.info(stocks,"calculation_epoch")):return
    done={d for d, in market.execute("select day from availability")}
    if not done:return
    expected={d for d, in stocks.execute("select day from schedule where day between ? and ?",(min(done),max(done)))}
    pending={d for d, in market.execute("select day from quote_coverage where status='pending'")}
    gaps=(expected-done)|pending
    if gaps:
        print("已有快照继续可用，待补连续区间",len(gaps),"日。",flush=True)
        return
    print("计算复权、黄白线与定式参数…",flush=True)
    history.calculate(stocks)
    job_progress.report("计算市场与行业日 K")
    print("计算市场与行业日 K 并发布…",flush=True)
    if dirty or not market.execute("select 1 from series limit 1").fetchone():
        with market:aggregates(market,dirty or min(done))
    import review
    job_progress.report("核对历史转折与选股记录")
    review.freeze_known()
    rev = publish.publish(market)
    with market: put(market,"dirty_from",None)
    return rev

def run(action, end, start=None, batch=None, force=False, provider=None, repair_days=(), refresh_recent=False, require_close=None):
    floor=pi_window.floor()
    if floor and end==day_cn().strftime("%Y%m%d"):require_close=end
    if floor and end<floor:raise ValueError("请求的截止日早于树莓派八年窗口。")
    pi_window.check_space()
    p=provider or Provider()
    suspensions=suspension_lookup(p,floor or "")
    stock_quote=security_quote_lookup(p,floor or "")
    # UTC+8 cutoff is supplied by jobs.py, including when the host is abroad.
    end_date=dt.datetime.strptime(end,"%Y%m%d").date()
    recent=(end_date-dt.timedelta(days=3*365+1)).strftime("%Y%m%d")
    lo=max(floor or FIRST_DAY,start or (FIRST_DAY if action=="full" else recent))
    if lo>end: raise ValueError("起始日不能晚于截止日。")
    with contextlib.closing(connect()) as market, history.writer() as stocks:
        if meta(market,"source") not in (None,SOURCE):
            raise ValueError("库来源不符，停止写入。")
        pi_window.trim(market,stocks,floor)
        security_codes.migrate(market,stocks)
        job_progress.report("核对证券名录和交易日历")
        reference(market,stocks,p,end)
        bounds=market.execute("select min(day),max(day) from availability").fetchone()
        if bounds[1] and end<bounds[0]:end=bounds[0]
        if bounds[1] and lo>bounds[1]:lo=bounds[1]
        days=trading_days(p,lo,end)
        if floor and days and lo==floor:
            with market:put(market,"window_first",days[0])
        if not days: raise ProviderError("所选区间没有交易日。")
        with stocks:
            stocks.executemany("insert or ignore into schedule values(?)",[(day,) for day in days])
        covered={r[0] for r in market.execute("select day from availability")}
        completed={r[0] for r in stocks.execute("select day from daily_sync")}
        audits=dict(market.execute("select day,status from quote_coverage"))
        stored=set(days)&covered&completed
        unchecked=[d for d in reversed(days) if d in stored and d not in audits]
        # Confirm all previously unaudited days. Revisit older source limitations
        # in rotation without delaying today's quotes behind thousands of repeats.
        due=(day_cn().date()-dt.timedelta(days=30)).isoformat()
        stale=(d for d, in market.execute("""select day from quote_coverage where status='limited'
                    and (checked_on is null or checked_on<=?) order by checked_on,day""",(due,)) if d in stored)
        unchecked.extend(islice(stale,max(0,batch-len(unchecked)) if batch else 20))
        job_progress.report("核对历史证券覆盖")
        for d in (unchecked[:batch] if batch else unchecked):
            codes={code for code, in market.execute("select code from bar where day=?",(d,))}
            audit=check_coverage(stocks,d,codes,suspensions,stock_quote)
            with market:record_coverage(market,audit)
            audits[d]=audit[5]
        repair_days=set(repair_days)|{d for d,status in audits.items() if status=="pending"}
        missing=[day for day in days if force or day in repair_days or day not in covered or day not in completed]
        # A past audit outside the daily refresh range can still block publication.
        # Write today's data first and revisit those outstanding audits in this job.
        backlog=sorted(d for d in repair_days if action=="daily" and not start
                       and (floor or FIRST_DAY)<=d<lo)
        target=set(days)|set(backlog)
        first_target=min(target)
        already=(target&covered&completed)-set(missing)-set(backlog)
        progress(action,first_target,end,len(target),len(already),None)
        retry=[]
        if (action=="daily" or refresh_recent) and not force:
            retry=[d for d in days[-5:] if d in covered and (d==days[-1] or market.execute(
                "select 1 from bar where day=? and (factor is null or free is null or flow is null or up is null or down is null) limit 1",(d,)).fetchone())]
        # Advance from the existing right edge first. For older history, each completed
        # slice touches the published range, including when a scheduled batch is small.
        phases=[]
        if action=="full" and batch is None:
            older=[]
            widths=[]
            history_days=missing
            if not covered:
                first=missing[-5:]
                recent=missing[-130:-5]
                if first:phases.append((first,True))
                if recent:phases.append((recent,True))
                history_days=missing[:-130]
            if history_days:phases.append((history_days,False))
        elif covered:
            earliest=min(covered)
            forward=[d for d in missing if d>=earliest]
            if forward:phases.append((forward,False))
            older=[d for d in missing if d<earliest]
            widths=[]
        else:
            older=missing
            widths=[5,125]
        stop=len(older)
        while stop:
            width=widths.pop(0) if widths else 730
            first=max(0,stop-width)
            phases.append((older[first:stop],True))
            stop=first
        if backlog:phases.append((backlog,False))
        if retry:phases.append((sorted(set(retry)-set(missing)),False))
        budget=batch
        print("目标区间",lo,end,"开市",len(days),"日，待取",len(missing),"日，区间外历史待核验",len(backlog),"日",flush=True)
        opening_pending=False
        unresolved=[]
        if action=="full" and not floor:
            import history_start
            opening_pending=not history_start.build() and not covered.issuperset(days)
        for group,backward in phases:
            if budget is not None:
                if budget<=0:break
                group=group[-budget:] if backward else group[:budget]
                budget-=len(group)
            if not group:continue
            for d,tables in history_ranges.fetch_days(p,group,FIELDS):
                pi_window.check_space()
                if d==require_close:
                    raw=tables["daily"]
                    if not raw or any(not tables["adj_factor"].get(c,{}).get("adj_factor") or not tables["daily_basic"].get(c,{}).get("total_mv") for c in raw):
                        raise ProviderError(d+" 日线、绝对因子或市值尚未到齐，保留已发布行情，等待下一次盘后检查。")
                try:save_day(market,stocks,d,tables,suspensions,stock_quote)
                except CoverageGap as error:
                    unresolved.append(d);print(error,flush=True);already.discard(d);continue
                already.add(d)
                if opening_pending and "19911231"<=d<="19920110":
                    history_start.build()
                    opening_pending=False
                progress(action,first_target,end,len(target),len(already),d)
                print("已保存",d,flush=True)
            publish_pending(market,stocks)
        publish_pending(market,stocks)
        if unresolved:raise CoverageGap("以下交易日证券覆盖仍不全，将继续重试："+", ".join(unresolved[:16])+"（共 "+str(len(unresolved))+" 日）。")
        print("本地数据目录",STATE,"范围",lo,end,"未完成交易日",len(set(days)-{d for d, in market.execute("select day from availability")}),flush=True)
        return days
