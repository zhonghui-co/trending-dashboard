"""Close-to-close price performance for both levels of the review ranking."""
import contextlib
from functools import lru_cache
import math
import sqlite3
import threading
import time

import review
import store
from sync import Provider, ProviderError

MARKET="000300.SH"
FIELDS="ts_code,trade_date,close"
lock=threading.Lock()
pending=set()
cooldown={}

@contextlib.contextmanager
def cache():
    store.STATE.mkdir(parents=True,exist_ok=True)
    with contextlib.closing(sqlite3.connect(store.STATE/"benchmarks.sqlite",timeout=10)) as c:
        c.executescript("""
        create table if not exists price(day text,code text,close real not null,primary key(day,code));
        create table if not exists checked(api text,day text,seen real,primary key(api,day));
        """)
        yield c

def fetch_date(api,day):
    try:
        params=dict(ts_code=MARKET,start_date=day,end_date=day) if api=="index_daily" else dict(trade_date=day)
        rows=Provider().fetch(api,FIELDS,**params)
        prices=[]
        for r in rows:
            code=r["ts_code"]
            if r["trade_date"]!=day or (code!=MARKET if api=="index_daily" else not code.endswith(".SI")):
                raise ValueError("指数代码或日期与请求不符")
            close=r.get("close")
            if close is not None and math.isfinite(close) and close>0:prices.append((day,code,close))
        with cache() as c,c:
            c.executemany("insert or replace into price values(?,?,?)",prices)
            c.execute("insert or replace into checked values(?,?,?)",(api,day,time.time()))
    except (ProviderError,OSError,ValueError,KeyError,sqlite3.Error) as exc:
        with lock:cooldown[api]=(time.monotonic()+180,str(exc))
    finally:
        with lock:pending.discard((api,day))

def index_closes(start,end,sectors=(),refresh=True):
    days=(start,end)
    path=store.STATE/"benchmarks.sqlite"
    by_day={d:{} for d in days}
    checked=set()
    if path.exists():
        with contextlib.closing(sqlite3.connect(path.resolve().as_uri()+"?mode=ro",uri=True)) as c:
            if c.execute("select count(*) from sqlite_master where name in ('price','checked')").fetchone()[0]==2:
                by_day={d:dict(c.execute("select code,close from price where day=?",(d,))) for d in days}
                for api,d,seen in c.execute("select api,day,seen from checked where day in (?,?)",days):
                    complete=MARKET in by_day[d] if api=="index_daily" else bool(sectors) and set(sectors)<=by_day[d].keys()
                    if complete or time.time()-seen<86400:checked.add((api,d))
    if not refresh:return by_day,False,[]
    with lock:
        tasks={(api,d) for api in ("index_daily","sw_daily") for d in days if (api,d) not in checked}
        for api,d in tasks-pending:
            if cooldown.get(api,(0,''))[0]>time.monotonic():continue
            pending.add((api,d))
            threading.Thread(target=fetch_date,args=(api,d),daemon=True).start()
        waiting=bool(tasks & pending)
        errors=[api+" "+cooldown[api][1] for api in sorted({api for api,_ in tasks}) if cooldown.get(api,(0,''))[0]>time.monotonic()]
    return by_day,waiting,errors

@lru_cache(maxsize=24)
def local_returns(version,start,end):
    # version keys the cache to the immutable published calendar and its underlying bars.
    with review.reader() as c:
        count,lo,hi=c.execute("select count(*),min(day),max(day) from series where id='ALL' and day between ? and ?",(start,end)).fetchone()
        if count<2 or lo!=start or hi!=end:raise ValueError("本地缺少区间端点日线")
        stocks={code:100*(last/first-1) for code,first,last in c.execute("""
            select a.code,a.c*a.factor,b.c*b.factor from prices.quote a join prices.quote b on b.code=a.code and b.day=?
            where a.day=? and a.c>0 and b.c>0 and a.factor>0 and b.factor>0""",(end,start))}
        rows=c.execute("""
            select sector,day,avg(ratio) from (
                select distinct m.sector,b.day,b.code,b.c/b.prev as ratio
                from bar b indexed by bar_day cross join member m
                where b.day>? and b.day<=? and b.c>0 and b.prev>0
                and not exists(select 1 from prices.instrument i where i.code=b.code and i.listed=b.day
                    and not exists(select 1 from prices.quote q where q.code=b.code and q.day<b.day))
                and m.code=b.code and m.begin<=b.day and m.end>b.day)
            group by sector,day order by sector,day""",(start,end))
        chain={}
        for sector,day,ratio in rows:
            size,value=chain.get(sector,(0,1.))
            chain[sector]=(size+1,value*ratio)
        equal={s:100*(v-1) for s,(n,v) in chain.items() if n==count-1}
        return stocks,equal

def rankings(version,start,end,refresh=False):
    stocks,equal=local_returns(version,start,end)
    prices,waiting,errors=index_closes(start,end,equal.keys(),refresh)
    first,last=prices[start],prices[end]
    official={k:100*(last[k]/v-1) for k,v in first.items() if k in last}
    market=official.pop(MARKET,None)
    sectors={k:[v,"等权"] for k,v in equal.items()}
    sectors.update({k:[v,"申万"] for k,v in official.items()})
    return dict(start=start,day=end,market=market,sectors=sectors,stocks=stocks,pending=waiting,errors=errors)
