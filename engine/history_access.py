"""Read-only, as-of stock views shared by the CLI and the local web endpoint."""
import csv
import sqlite3
from contextlib import closing
from pathlib import Path
from security_codes import canonical
import moving_averages
from history import HDB,PARAM_VERSION,summary

PRICE_PARAMS=("ma5","ma10","ma20","ma60","ema12","ema26","dif","dea","hist","white","yellow")
PARAMS=PRICE_PARAMS+("k","d","j","brick","short","long","volume_ratio","flags")
MODES=("raw","qfq","hfq","legacy")
def read_db(path=None):
    path=Path(path or HDB)
    conn=sqlite3.connect(path.resolve().as_uri()+"?mode=ro",uri=True,timeout=10)
    conn.row_factory=sqlite3.Row
    return conn

def prices(c,code,asof,mode="qfq",limit=None,start=None):
    if mode not in MODES:raise ValueError("不支持的复权方式")
    code=canonical(code)
    ins=c.execute("select * from instrument where code=?",(code,)).fetchone()
    if not ins:raise KeyError("证券未收录")
    anchor=c.execute("select day,factor from quote where code=? and day<=? order by day desc limit 1",(code,asof)).fetchone()
    if not anchor:return {"stock":dict(ins),"asof":asof,"mode":mode,"anchor":None,"rows":[]}
    base=anchor["factor"]
    sql="""select q.*,m.basis,"""+",".join("m."+v for v in PARAMS)+"""
        from quote q left join metric m on m.code=q.code and m.day=q.day
        where q.code=? and q.day<=?"""
    args=[code,asof]
    if start:
        sql+=" and q.day>=?"
        args.append(start)
    sql+=" order by q.day desc"
    if limit:sql+=" limit ?";args.append(limit)
    rows=[]
    records=c.execute(sql,args).fetchall()
    averages=moving_averages.for_stock(c,code,records[-1]["day"],records[0]["day"]) if records else {}
    for r in reversed(records):
        f=r["factor"];raw=[r[k] for k in ("o","h","l","c")];old=[r[k] for k in ("ao","ah","al","ac")]
        if mode=="raw":ohl=raw
        elif mode=="legacy":ohl=old
        else:
            mult=(f/base if f and base else None) if mode=="qfq" else f
            ohl=[v*mult if mult and v is not None else None for v in raw]
        out=dict(zip(("o","h","l","c"),[round(v,5) if v is not None else None for v in ohl]))
        basis=r["basis"]
        compatible=ohl[3] is not None and ((basis=="因子" and mode in ("hfq","qfq","raw")) or (basis=="归档" and mode in ("legacy","raw")))
        if basis=="因子":
            scale=1 if mode=="hfq" else 1/base if mode=="qfq" and base else 1/f if mode=="raw" and f else None
        elif basis=="归档":
            scale=1 if mode=="legacy" else r["c"]/r["ac"] if mode=="raw" and r["ac"] else None
        else:scale=None
        out.update(pct_chg=round((r["c"]/r["prev"]-1)*100,5) if r["prev"] else None,day=r["day"],raw_close=r["c"],factor=f,vol=r["vol"],amount=r["amount"],pre_close=r["prev"],cap=r["cap"],source=r["source"],basis=basis)
        for k in PARAMS:
            v=r[k]
            if k in PRICE_PARAMS: out[k]=round(v*scale,6) if compatible and v is not None and scale is not None else None
            else:out[k]=round(v,5) if compatible and v is not None else None
        for n,v in zip(moving_averages.PERIODS,averages.get(r["day"],(None,)*4)):
            out["ma"+str(n)]=round(v*ohl[3]/r["c"],6) if v is not None and ohl[3] is not None and r["c"] and (mode!="legacy" or not f) else None
        rows.append(out)
    return {"stock":dict(ins),"asof":asof,"mode":mode,"anchor":dict(anchor),"rows":rows,"version":PARAM_VERSION}

def gaps(c):
    for r in c.execute("""select i.code,i.name,i.listed,i.delisted,i.status,s.first_day,s.last_day,s.n,s.absolute,s.legacy,s.metrics,s.version,
        (s.n-s.absolute) as missing_absolute_factors,(s.n-s.metrics) as missing_indicator_rows,
        case when i.listed is null then '上市日未知' when s.first_day>i.listed then '上市初段待核对' else '起点已覆盖' end as listing_start,
        (select count(*) from checkpoint t where t.code=i.code and t.missing_factors=0) as verified_ranges,
        (select group_concat(reason,' / ') from issue where code=i.code) as outstanding
        from instrument i left join state s on s.code=i.code order by i.code"""):
        yield dict(r)
def export_rows(rows,stream):
    iterator=iter(rows);first=next(iterator,None)
    if not first:return
    writer=csv.DictWriter(stream,fieldnames=list(first));writer.writeheader();writer.writerow(first);writer.writerows(iterator)
