"""End-of-day TuShare ingestion, local market database only."""
import collections
import concurrent.futures
import json
import os
import time
import urllib.error
import urllib.request
from security_codes import canonical
from store import ROOT,ashare,meta,put


class ProviderError(Exception): pass
class TransientProviderError(ProviderError): pass
class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,*args): return None

class Provider:
    def __init__(self):
        key=ROOT/"tushare.key"
        self.token=os.environ.get("TUSHARE_TOKEN") or (key.read_text().strip() if key.is_file() else "")
        if not self.token: raise ProviderError("请在项目的 tushare.key 中填写密钥。")
        self.client=urllib.request.build_opener(NoRedirect)
    def fetch(self,api,fields,**params):
        rows=[]
        page_size = 5500 if api in ("daily","daily_basic","moneyflow","stk_limit","adj_factor") else 1500
        for offset in range(0,200000,page_size):
            req=urllib.request.Request("https://api.tushare.pro",data=json.dumps({"api_name":api,"token":self.token,"params":dict(params,offset=offset,limit=page_size),"fields":fields}).encode(),headers={"Content-Type":"application/json"})
            for attempt in range(3):
                try:
                    with self.client.open(req,timeout=20) as response: env=json.load(response)
                    if env.get("code")!=0:
                        if any(s in str(env.get("msg")) for s in ("频率","分钟","每秒")):
                            if attempt==2:raise TransientProviderError(api+" 请求受限，将在稍后续传。")
                            time.sleep(25)
                            continue
                        raise ProviderError(api+" 未获有效响应，请检查积分、权限与请求频率。")
                    data=env.get("data")
                    if not isinstance(data,dict) or not isinstance(data.get("fields"),list) or not isinstance(data.get("items"),list):
                        raise TransientProviderError(api+" 返回的数据结构不完整，稍后重试。")
                    fields_out=data["fields"]
                    if any(not isinstance(row,list) or len(row)!=len(fields_out) for row in data["items"]):
                        raise TransientProviderError(api+" 返回了不完整的数据行，稍后重试。")
                    part=[dict(zip(fields_out,row)) for row in data["items"]]
                    break
                except (OSError,ValueError) as exc:
                    if attempt==2: raise TransientProviderError(api+" 网络连接失败，请检查本机到 TuShare 的连接。") from None
                    time.sleep(2+attempt)
            if part and offset and part[0]==rows[0]: raise ProviderError(api+" 分页未生效，已停止发布。")
            rows+=part
            if len(part)<page_size: return rows
        raise ProviderError(api+" 返回超出安全分页上限。")

def optional(provider,api,fields,**params):
    try: return provider.fetch(api,fields,**params)
    except ProviderError as exc: print(str(exc),flush=True);return []

def refresh_members(c,p,end):
    sectors=[]
    for lvl in ("L1","L2","L3"):
        rows=p.fetch("index_classify","index_code,industry_name,level,industry_code,parent_code",level=lvl,src="SW2021")
        if not rows: raise ProviderError("申万行业分类为空。")
        sectors+=rows
    parents={s["industry_code"]:s["index_code"] for s in sectors}
    members=set()
    def fetch_group(task):
        sector,kind=task
        return p.fetch("index_member_all","ts_code,l1_code,l2_code,l3_code,in_date,out_date",l1_code=sector,is_new=kind)
    tasks=[(s["index_code"],kind) for s in sectors if s["level"]=="L1" for kind in ("Y","N")]
    with concurrent.futures.ThreadPoolExecutor(max_workers=4) as workers:
        for records in workers.map(fetch_group,tasks):
            for r in records:
                if ashare(r["ts_code"]):
                    for k in ("l1_code","l2_code","l3_code"):
                        if r.get(k): members.add((canonical(r["ts_code"]),r[k],r["in_date"] or "00000000",r["out_date"] or "99999999"))
    if len({r[0] for r in members})<3500: raise ProviderError("行业成员覆盖不足，已保留原件。")
    c.executemany("insert or replace into sector values(?,?,?,?)",[(s["index_code"],s["industry_name"],s["level"],parents.get(s["parent_code"])) for s in sectors])
    c.executemany("insert or ignore into universe values(?)",[(r[0],) for r in members])
    previous=set(c.execute("select code,sector,begin,end from member"))
    changed_dates=[begin for _,_,begin,_ in members.symmetric_difference(previous)]
    bounds=c.execute("select min(day),max(day) from availability").fetchone()
    if bounds[0] and changed_dates and min(changed_dates)<=bounds[1]:
        first=max(bounds[0],min(changed_dates))
        put(c,"dirty_from",min(first,meta(c,"dirty_from") or first))
    c.execute("delete from member")
    c.executemany("insert or replace into member values(?,?,?,?)",sorted(members))
    put(c,"members_asof",end)

def aggregates(c,start):
    """Replay EMAs in date order, buffering at most one day's sector totals."""
    from itertools import groupby
    c.execute("delete from series where day>=?",(start,))
    c.execute("delete from candles where day>=?",(start,))
    membership=collections.defaultdict(list)
    for code,sector,begin,end in c.execute("select * from member where end>?",(start,)):
        membership[code].append((sector,begin,end))
    ema={}
    daily=c.execute("""select b.day,b.code,b.o,b.h,b.l,b.c,b.vol,b.free,t.rate
        from bar b left join turnover t using(code,day) order by b.day,b.code""")
    for day,rows in groupby(daily,lambda r:r[0]):
        boxes=collections.defaultdict(lambda:[0.,0.,0.,0.,0.,0.,0.,0.,0])
        for _,code,o,h,l,price,vol,free,rate in rows:
            ev,er,n,warm=ema.get(code,(vol,None,0,0.0))
            ev+=(vol-ev)*2/11
            has_turnover=free is not None and free>0 and vol is not None
            if has_turnover:
                tr=min(1,max(0,(rate if rate is not None else vol/free)/100))
                n+=1
                if n<=30:
                    warm+=tr
                    if n==30:er=warm/30
                else:er+=(tr-er)*2/31
            ema[code]=(ev,er,n,warm)
            if day<start:continue
            aw=ev/1000000
            bw=er*free/10000 if has_turnover and er is not None else None
            for sector in {s for s,begin,end in membership[code] if begin<=day<end}|{"ALL"}:
                box=boxes[sector]
                for j,px in enumerate((price,o,h,l)):box[j]+=aw*px
                if bw is not None:
                    for j,px in enumerate((price,o,h,l)):box[4+j]+=bw*px
                    box[8]+=1
        if boxes:
            c.executemany("insert into series values(?,?,?,?)",
                ((s,day,round(v[0],8),round(v[4],8) if v[8] else None) for s,v in boxes.items()))
            c.executemany("insert into candles values(?,?,?,?,?,?,?,?)",
                ((s,day,*(round(x,8) for x in v[1:4]),*(round(x,8) if v[8] else None for x in v[5:8])) for s,v in boxes.items()))

if __name__=="__main__":
    import subprocess,sys
    sys.exit(subprocess.call([sys.executable,str(ROOT/"jobs.py"),"daily",*sys.argv[1:]]))
