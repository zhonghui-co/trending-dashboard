"""Read-only, as-of stock views shared by the CLI and the local web endpoint."""
import csv
import sqlite3
from contextlib import closing
from pathlib import Path
from security_codes import canonical
import pi_window
import moving_averages
from history import HDB,PARAM_VERSION,PRICE_PARAMS,QFQ_COLUMNS,QFQ_SELECT,summary

PARAMS=PRICE_PARAMS+("k","d","j","brick","short","long","volume_ratio","flags")
MODES=("qfq","raw","legacy")
def read_db(path=None):
    path=Path(path or HDB)
    conn=sqlite3.connect(path.resolve().as_uri()+"?mode=ro",uri=True,timeout=10)
    conn.row_factory=sqlite3.Row
    return conn

def prices(c,code,asof,mode="qfq",limit=None,start=None):
    if mode not in MODES:raise ValueError("不支持的复权方式")
    floor=pi_window.floor()
    if floor:start=max(start or floor,floor)
    code=canonical(code)
    ins=c.execute("select * from instrument where code=?",(code,)).fetchone()
    if not ins:raise KeyError("证券未收录")
    anchor=c.execute("""select day,factor,case when c>0 and ac>0 then 1.0*c/ac end as archive_scale
        from quote where code=? and day between ? and ? order by day desc limit 1""",(code,floor or '',asof)).fetchone()
    if not anchor:return {"stock":dict(ins),"asof":asof,"mode":mode,"anchor":None,"rows":[]}
    base=anchor["factor"]
    sql="select q.*,m.basis,"+",".join("m."+v for v in PARAMS)
    if mode=="qfq":sql+=","+QFQ_SELECT
    sql+="""
        from quote q left join metric m on m.code=q.code and m.day=q.day
    """
    args=[]
    if mode=="qfq":
        sql+=" join quote a on a.code=q.code and a.day=?"
        args.append(anchor["day"])
    sql+=" where q.code=? and q.day<=?"
    args.extend((code,asof))
    if start:
        sql+=" and q.day>=?"
        args.append(start)
    sql+=" order by q.day desc"
    if limit:sql+=" limit ?";args.append(limit)
    price_basis="因子" if base and base>0 else "归档"
    rows=[]
    records=c.execute(sql,args).fetchall()
    averages=moving_averages.for_stock(c,code,records[-1]["day"],records[0]["day"]) if records else {}
    for r in reversed(records):
        f=r["factor"];raw=[r[k] for k in ("o","h","l","c")];old=[r[k] for k in ("ao","ah","al","ac")]
        if mode=="raw":ohl=raw
        elif mode=="legacy":ohl=old
        else:ohl=[r[name] for _,name in QFQ_COLUMNS]
        out=dict(zip(("o","h","l","c"),[round(v,5) if v is not None else None for v in ohl]))
        basis=r["basis"]
        source_basis={"qfq":price_basis,"legacy":"归档","raw":basis}[mode]
        compatible=ohl[3] is not None and basis==source_basis and basis in ("因子","归档")
        price_ratio=ohl[3]/r["c"] if ohl[3] is not None and r["c"] else None
        scale=None
        if compatible and price_ratio is not None and basis=="因子" and f and f>0:
            scale=price_ratio/f
        elif compatible and basis=="归档" and r["ac"] and r["ac"]>0:
            scale=ohl[3]/r["ac"]
        prev=r["prev"]*price_ratio if r["prev"] is not None and price_ratio is not None else None
        out.update(pct_chg=round((r["c"]/r["prev"]-1)*100,5) if r["prev"] else None,day=r["day"],raw_close=r["c"],factor=f,vol=r["vol"],amount=r["amount"],pre_close=round(prev,5) if prev is not None else None,raw_pre_close=r["prev"],cap=r["cap"],source=r["source"],basis=basis)
        for k in PARAMS:
            v=r[k]
            if k in PRICE_PARAMS: out[k]=round(v*scale,6) if compatible and v is not None and scale is not None else None
            else:out[k]=round(v,5) if compatible and v is not None else None
        ma_basis="因子" if f and f>0 else "归档"
        for n,v in zip(moving_averages.PERIODS,averages.get(r["day"],(None,)*4)):
            out["ma"+str(n)]=round(v*price_ratio,6) if v is not None and price_ratio is not None and (mode=="raw" or source_basis==ma_basis) else None
        rows.append(out)
    return {"stock":dict(ins),"asof":asof,"mode":mode,"anchor":dict(anchor),"rows":rows,"version":PARAM_VERSION}

def gaps(c):
    floor=pi_window.floor()
    for r in c.execute("""select i.code,i.name,i.listed,i.delisted,i.status,s.first_day,s.last_day,s.n,s.absolute,s.legacy,s.metrics,s.version,
        (s.n-s.absolute) as missing_absolute_factors,(s.n-s.metrics) as missing_indicator_rows,
        case when i.listed is null then '上市日未知' when i.listed<? then
            case when i.delisted<? then '已在窗口前退市' when s.first_day=(select min(day) from schedule where day>=?) then '窗口起点已覆盖' else '窗口初段待核对' end
            when s.first_day>i.listed then '上市初段待核对' else '起点已覆盖' end as listing_start,
        (select count(*) from checkpoint t where t.code=i.code and t.missing_factors=0) as verified_ranges,
        (select group_concat(reason,' / ') from issue where code=i.code) as outstanding
        from instrument i left join state s on s.code=i.code order by i.code""",(floor,floor,floor)):
        yield dict(r)
def export_rows(rows,stream):
    iterator=iter(rows);first=next(iterator,None)
    if not first:return
    writer=csv.DictWriter(stream,fieldnames=list(first));writer.writeheader();writer.writerow(first);writer.writerows(iterator)
