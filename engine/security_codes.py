"""Exchange-confirmed code changes. Aggregates count one economic security per day."""
import math

VERSION = "SZ-code-change-3"
# 深交所上市公司公告 2025-028 (2025-02-15). Same shareholders and share count.
CHANGES = {
    "000022.SZ": ("001872.SZ", "20181226", "深赤湾A"),
    "000043.SZ": ("001914.SZ", "20191216", "中航善达"),
    "300114.SZ": ("302132.SZ", "20250217", "中航电测"),
}
SOURCE = "https://disc.static.szse.cn/disc/disk03/finalpage/2025-02-15/cedb693a-f5ee-4463-9682-ea33d406b569.PDF"


def canonical(code):
    return CHANGES[code][0] if code in CHANGES else code


def lookup(term):
    for former,(current,_,former_name) in CHANGES.items():
        if term.upper() in (former,former[:6]) or term==former_name:
            return current
    return term


def combine(a,b,context):
    if a is None:return b
    if b is None or a==b:return a
    if isinstance(a,(float,int)) and isinstance(b,(float,int)) and math.isclose(a,b,rel_tol=1e-9,abs_tol=1e-8):
        return a
    raise ValueError(context+" 新旧证券代码返回的同一字段不一致。")


def normalize(records,day,api):
    for former,(code,effective,_) in CHANGES.items():
        old=records.get(former)
        if old is None:continue
        if day>=effective:raise ValueError(former+" 在变更生效后返回了旧代码，请核对。")
        if api=="moneyflow":
            # Restated aliases can use different trade-size classifications. Keep the
            # complete observation for the ticker actually traded on that day.
            records[code]={**old,"ts_code":code}
            del records[former]
            continue
        new=records.get(code,{})
        result={k:combine(new.get(k),v,api+" "+day+" "+k) for k,v in old.items() if k!="ts_code"}
        records[code]={**new,**result,"ts_code":code}
        del records[former]
    return records


def merge_stored(c,table,former,code,effective):
    fields=[r[1] for r in c.execute("pragma table_info("+table+")") if r[1] not in ("code","day")]
    cols=",".join(fields)
    old_rows=c.execute("select day,"+cols+" from "+table+" where code=? order by day",(former,)).fetchall()
    for day,*old in old_rows:
        if day>=effective:raise ValueError("本地旧代码超出有效区间："+former+" "+day)
        new=c.execute("select "+cols+" from "+table+" where code=? and day=?",(code,day)).fetchone()
        values=old if new is None else [combine(a,b,table+" "+day+" "+k) for a,b,k in zip(new,old,fields)]
        c.execute("insert or replace into "+table+"(code,day,"+cols+") values("+",".join("?" for _ in range(len(fields)+2))+")",(code,day,*values))
    if old_rows:c.execute("delete from "+table+" where code=?",(former,))
    return [r[0] for r in old_rows]


def migrate(market,stocks):
    from store import meta,put
    if meta(market,"code_identity")==VERSION:return
    for former,(code,effective,_) in CHANGES.items():
        # Stock migration commits before the market marker, so an interruption is replayable.
        with stocks:
            dates=merge_stored(stocks,"quote",former,code,effective)
            share_dates=merge_stored(stocks,"shares",former,code,effective)
            if dates or share_dates:
                stocks.execute("insert into state(code,dirty) values(?,1) on conflict(code) do update set dirty=1",(code,))
                stocks.execute("delete from metric where code=?",(former,))
            for table in ("state","instrument","checkpoint","issue"):
                stocks.execute("delete from "+table+" where code=?",(former,))
        with market:
            dates=merge_stored(market,"bar",former,code,effective)
            merge_stored(market,"turnover",former,code,effective)
            for day in dates:
                count,absolute=stocks.execute("select count(*),count(factor) from quote where day=?",(day,)).fetchone()
                stocks.execute("update daily_sync set quotes=?,factors=? where day=?",(count,absolute,day))
            stocks.commit()
            market.execute("insert or ignore into member select ?,sector,begin,end from member where code=?",(code,former))
            for table in ("member","stock","universe"):
                market.execute("delete from "+table+" where code=?",(former,))
            if dates or share_dates:
                first=min(dates+share_dates)
                put(market,"dirty_from",min(first,meta(market,"dirty_from") or first))
            if dates:
                market.executemany("""update availability set flow_status=case when
                    (select count(*)=count(flow) from bar where day=?) then '已返回' when day<'20100101' then '接口起始日前' else '资金待更新' end where day=?""",[(d,d) for d in dates])
    with market:
        put(market,"code_identity",VERSION)
        put(market,"snapshot_dirty",True)
