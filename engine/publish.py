"""Freeze a self-contained snapshot. Only the last pointer is replaced after all assets exist."""
import base64
import collections
import hashlib
import json
from itertools import repeat
import os
import shutil
import re
import struct
import time
import uuid
from pathlib import Path
from chart_history import publish_prefix
import security_codes
import moving_averages
import pi_window
import job_progress
import snapshot_integrity
import stock_names
from rules import indicator_rows, RULE_VERSION
from store import ROOT,connect,meta,put
import sqlite3

MISS=-2147483648
PACK=struct.Struct("<29i")
def integer(v,scale=1):
    return MISS if v is None else max(MISS+1,min(2147483647,round(v*scale)))
def js(path,prefix,obj):
    path.write_text(prefix+json.dumps(obj,ensure_ascii=False,separators=(",",":"),allow_nan=False)+";\n",encoding="utf8")

def current_version():
    try:return json.loads((ROOT/"data/current.js").read_text().split("=",1)[1].strip().rstrip(";"))
    except (OSError,ValueError,IndexError):return None

def is_current(db,epoch):
    version=current_version()
    return bool(version and version==meta(db,"published_version") and epoch==meta(db,"history_epoch"))

def publish(db=None, *, history_path=None, activate=True):
    pi_window.check_space(extra=512*1024**2)
    c=db or connect()
    histfile=history_path or ROOT/"state"/"tushare"/"stocks.sqlite"
    hc=sqlite3.connect(histfile.resolve().as_uri()+"?mode=ro",uri=True) if histfile.is_file() else None
    if hc:hc.execute("BEGIN")
    c.execute("BEGIN")
    full=[r[0] for r in c.execute("select day from availability order by day")]
    if not full: raise ValueError("没有可发布的行情")
    days=full[-350:]; ix={d:i for i,d in enumerate(days)}; size=len(days)
    sectors={i:{"name":n,"level":l,"parent":p} for i,n,l,p in c.execute("select * from sector")}
    sectors["ALL"]={"name":"沪深全市场","level":"ALL","parent":None}
    measures={i:[[None,None,None,0,0,0,0.0,0] for _ in days] for i in sectors}
    for s,d,a,b in c.execute("select * from series where day>=?",(days[0],)):
        if s in measures and d in ix: measures[s][ix[d]][:2]=[a,b]
    for s,d,*ohl in c.execute("select * from candles where day>=?",(days[0],)):
        if s in measures and d in ix: measures[s][ix[d]].extend(ohl)
    bycode=collections.defaultdict(list)
    for code,s,b,e in c.execute("select * from member where end>? order by code,sector,begin",(days[0],)):
        if s in sectors: bycode[code].append([s,b,e])
    names=list(c.execute("select code,name from stock order by code"))
    rev=full[-1]+"-"+uuid.uuid4().hex[:8]; dest=ROOT/"data"/"releases"/rev
    pointer=ROOT/"data/current.js"
    dest.mkdir(parents=True); stocks=[]; chunk={}; scans=[[] for _ in days]
    epoch=hc.execute("select value from info where key='calculation_epoch'").fetchone() if hc else None
    listed=dict(hc.execute("select i.code,i.listed from instrument i where listed is not null and not exists(select 1 from quote q where q.code=i.code and q.day<i.listed)")) if hc else {}
    try:
        for idx,(code,name) in enumerate(names):
            if idx%100==0:job_progress.report("生成个股快照",completed=idx,expected=len(names),unit="只")
            memberships=bycode[code]; batch=idx//64
            stocks.append([code,name,batch,memberships,listed.get(code)])
            rows=list(c.execute("select day,o,h,l,c,vol,factor,prev,cap,free,flow,up,down from bar where code=? and day>=? order by day",(code,full[max(0,len(full)-550)])))
            official={}
            if hc:
                official={r[0]:r[1:] for r in hc.execute("""select q.day,q.prev,m.basis,q.factor,q.ao,q.ah,q.al,q.ac,m.flags,m.j,m.white,m.yellow,m.short,m.long,m.brick,m.volume_ratio
                    from quote q join state v on v.code=q.code and v.dirty=0 left join metric m on q.code=m.code and q.day=m.day
                    where q.code=? and q.day>=? order by q.day""",(code,days[0]))}
            averages=moving_averages.for_stock(hc,code,days[0],days[-1]) if hc else {}
            buf=bytearray()
            # Verified individual metrics take precedence for every packed day.
            # Only evaluate the historical fallback if a day actually needs it.
            fallback=indicator_rows(rows) if any(r[0] in ix and r[0] not in official for r in rows) else repeat((0,None,None,None,None,None,None,None))
            for row,ind in zip(rows,fallback):
                day,o,h,l,cl,vol,factor,prev,cap,free,flow,up,down=row
                if day not in ix: continue
                t=ix[day]; flag,j,w,y,short,long,brick,vr=ind
                chart_prices=(o,h,l);method=0
                if day in official:
                    raw_prev,basis,absolute,ao,ah,al,ac,canonical,j,w,y,short,long,brick,vr=official[day]
                    if raw_prev is not None: prev=raw_prev
                    flag=canonical or 0
                    if basis=="因子" and absolute:
                        w=w/absolute if w is not None else None;y=y/absolute if y is not None else None
                        method=1
                    elif basis=="归档" and ac and ac>0:
                        ratio=ac/cl
                        chart_prices=(ao/ratio,ah/ratio,al/ratio)
                        w=w/ratio if w is not None else None;y=y/ratio if y is not None else None
                        method=2
                change=(cl/prev-1)*100 if prev else None
                active={s for s,b,e in memberships if b<=day<e}
                for s in active|{"ALL"}:
                    box=measures[s][t]; box[3]+=1
                    if change is not None and listed.get(code)!=day:
                        box[4]+=int(change>0.00001);box[6]+=change;box[7]+=1
                    if flow is not None: box[2]=(box[2] or 0)+flow;box[5]+=1
                if flag&~128: scans[t].extend([idx,flag])
                vals=[t,integer(o,100),integer(h,100),integer(l,100),integer(cl,100),integer(vol),integer(change,100),integer(cap,100),integer(flow,10000),flag | (512 if w is not None and y is not None and w>y else 0),integer(j,100),integer(w,100),integer(y,100),integer(short,100),integer(long,100),integer(brick,100),integer(vr,1000),integer(up,100),integer(down,100),integer(absolute if day in official and method==1 else factor,100000),integer(prev,100),*[integer(x,10000) for x in chart_prices],method]
                vals.extend(integer(v,10000) for v in averages.get(day,(None,)*4))
                buf.extend(PACK.pack(*vals))
            chunk[str(idx)]=base64.b64encode(buf).decode("ascii")
            if idx%64==63 or idx==len(names)-1:
                js(dest/("s%d.js"%batch),"window.TradeChunk("+str(batch)+",",chunk)
                # close the function call, without reparsing the asset
                p=dest/("s%d.js"%batch)
                with p.open("rb+") as fp: fp.seek(-2,2);fp.write(b");\n")
                chunk={}
        for s,series in measures.items():
            for box in series:
                if box[2] is not None: box[2]=round(box[2],4)
                box[6]=round(box[6]/box[7],3) if box[7] else None
        # Sector/day arrays and stock histories load independently.
        for level in ("ALL","L1","L2","L3"):
            js(dest/(level+".js"),"Object.assign(window.TSeries,",{s:v for s,v in measures.items() if sectors[s]["level"]==level})
            p=dest/(level+".js")
            with p.open("rb+") as f: f.seek(-2,2);f.write(b");\n")
        for t,flat in enumerate(scans):
            scans[t]=base64.b64encode(struct.pack("<"+"H"*len(flat),*flat)).decode("ascii")
        js(dest/"scanner.js","window.TScans=",scans)
        job_progress.report("生成市场与行业历史快照")
        chart_history=publish_prefix(c,dest,days[0],sectors,(len(stocks)+63)//64)
        dated_names=stock_names.supplement(dest,days,names,meta(c,"security_names",{}))
        js(dest/"catalog.js","window.TCatalog=",{"historyFloor":max(pi_window.floor(),meta(c,"window_first") or "") if pi_window.enabled() else None,"historyEpoch":epoch[0] if epoch else None,"sampleRule":"close-to-close-v2","nameHistoryPart":stock_names.PART if dated_names else None,"identityVersion":meta(c,"code_identity"),"codeChanges":security_codes.CHANGES,"lineFlag":True,"source":meta(c,"source"),"chartHistory":chart_history,"stride":29,"days":days,"stocks":stocks,"sectors":sectors,"version":rev,"rule":RULE_VERSION,"membersDate":meta(c,"members_asof"),"seedEnd":meta(c,"seed_end"),"origin":dict(c.execute("select day,source from availability where day>=?",(days[0],))),"flowStatus":dict(c.execute("select day,flow_status from availability where day>=?",(days[0],)))})
        old=current_version()
        previous=dest.parent/old if isinstance(old,str) and re.fullmatch(r"[0-9]{8}-[0-9a-f]{8}",old) else None
        job_progress.report("校验新快照文件")
        snapshot_integrity.record(dest,previous)
        c.commit()
        if activate:
            if pi_window.enabled():(dest/pi_window.UNOPENED).touch()
            temp=ROOT/"data"/("."+rev+".js")
            js(temp,"window.TRelease=",rev)
            with c:
                # These writes are invisible until after the filesystem switch.
                put(c,"history_epoch",epoch[0] if epoch else None)
                put(c,"published_version",rev)
                put(c,"snapshot_dirty",False)
                os.replace(temp,pointer)
    except BaseException:
        c.rollback()
        (ROOT/"data"/("."+rev+".js")).unlink(missing_ok=True)
        if current_version()!=rev:
            shutil.rmtree(dest,ignore_errors=True)
        raise
    finally:
        if hc:hc.close()
    if activate and pi_window.enabled():
        try:pi_window.prune_unopened(dest.parent,rev,old)
        except OSError as error:print("待重试清理旧快照",error,flush=True)
    print("已发布",rev,len(stocks),"只证券",size,"个交易日",flush=True)
    return rev
if __name__=="__main__": publish()
