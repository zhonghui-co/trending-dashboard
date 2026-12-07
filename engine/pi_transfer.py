"""Create and install a verified eight-year transfer from this project's TuShare databases."""
import contextlib
import json
import os
from pathlib import Path
import re
import shutil
import sqlite3
import subprocess
import sys
import tempfile

import filelock
import pi_window
from snapshot_integrity import digest, valid
from store import ROOT, meta, put

REVISION = re.compile(r"[0-9]{8}-[0-9a-f]{8}")
TABLES = {
    "market": {"universe":"","stock":"","sector":"","member":"","meta":"",
               "bar":"day","turnover":"day","series":"day","candles":"day","availability":"day","quote_coverage":"day"},
    "stocks": {"instrument":"","shares":"","info":"","state":"","quote":"day","metric":"day",
               "daily_sync":"day","schedule":"day","checkpoint":"lo","issue":"lo"},
    "reviews": {"candidates":"day"},
    "benchmarks": {"price":"day","checked":"day"},
}


def read(path):
    return json.loads(path.read_text(encoding="utf8"))


def write(path, value):
    temp=path.with_suffix(".tmp")
    temp.write_text(json.dumps(value,ensure_ascii=False),encoding="utf8")
    os.replace(temp,path)


def pointer(data):
    path=data/"current.js"
    return json.loads(path.read_text().split("=",1)[1].strip().rstrip(";")) if path.is_file() else None


def copy_db(source, dest, kind, floor, last):
    # Build into new files. Read by the natural primary key; build the day indexes
    # once afterward instead of updating millions of index entries individually.
    with contextlib.closing(sqlite3.connect(dest)) as db:
        db.execute("pragma journal_mode=off")
        db.execute("pragma synchronous=off")
        db.execute("attach database ? as src",(source.resolve().as_uri()+"?mode=ro",))
        for table,field in TABLES[kind].items():
            schema=db.execute("select sql from src.sqlite_master where name=? and type='table'",(table,)).fetchone()
            if schema is None:raise ValueError(f"来源库缺少 {kind}.{table}")
            db.execute(schema[0])
            condition=f" where +{field} between ? and ?" if field else ""
            db.execute(f"insert into {table} select * from src.{table}"+condition,(floor,last) if field else ())
        for (ddl,) in db.execute("select sql from src.sqlite_master where type in ('index','view') and sql is not null and tbl_name in ("+
                                  ",".join("?" for _ in TABLES[kind])+")",tuple(TABLES[kind])).fetchall():
            db.execute(ddl)
        if kind=="stocks":
            # Metrics are copied with their true pre-window warmup. Recount the
            # physical rows exposed by the new installation without re-running indicators.
            db.execute("""create temp table counts as select code,min(day) first,max(day) last,count(*) n,
                        count(case when factor>0 then 1 end) absolute,
                        count(case when coalesce(factor,0)<=0 and min(ao,ah,al,ac)>0 then 1 end) legacy
                        from quote group by code""")
            db.execute("create unique index temp.count_code on counts(code)")
            db.execute("create temp table mc as select code,count(*) n from metric group by code")
            db.execute("create unique index temp.mc_code on mc(code)")
            db.execute("""update state set (first_day,last_day,n,absolute,legacy,metrics)=(select v.first,v.last,
                       coalesce(v.n,0),coalesce(v.absolute,0),coalesce(v.legacy,0),coalesce(m.n,0)
                       from (select state.code as code) k left join counts v using(code) left join mc m using(code))""")
        if kind=="market":
            first=db.execute("select min(day) from availability").fetchone()[0]
            if first is None:raise ValueError("八年窗口没有可导入的交易日。")
            put(db,"trimmed_before",floor)
            put(db,"window_first",first)
            put(db,"dirty_from",None)
            put(db,"snapshot_dirty",True)
        db.commit()


def manifest_files(bundle):
    doc=read(bundle/"manifest.json")
    version=doc["version"]
    if not isinstance(version,str) or not REVISION.fullmatch(version):raise ValueError("导入快照编号无效。")
    release=bundle/"data/releases"/version
    tables=doc["databases"]
    allowed={name+".sqlite" for name in TABLES}
    if not {"market.sqlite","stocks.sqlite"}<=set(tables)<=allowed:raise ValueError("导入库清单无效。")
    paths=[bundle/"manifest.json",bundle/"data/current.js",bundle/"tushare/verified.json"]
    paths.extend(bundle/"tushare"/name for name in tables)
    paths.extend(release/name for name in read(release/"checksums.json") if re.fullmatch(r"(?:catalog|scanner|ALL|L[123]|s[0-9]+)\.js",name))
    paths.append(release/"checksums.json")
    return paths


def verify_files(doc, database_dir, release):
    rev=doc["version"]
    cert=read(database_dir/"verified.json")
    catalog=json.loads((release/"catalog.js").read_text(encoding="utf8").split("=",1)[1].strip().rstrip(";"))
    if not (rev==cert["version"]==catalog["version"]
            and cert["first"]>=doc["floor"] and cert["last"]==doc["last"] and cert["days"]==doc["days"]
            and catalog["historyFloor"]==cert["first"] and cert["securityCoverage"]["pending"]==0):
        raise ValueError("导入的快照、八年窗口和核验记录不一致。")
    if digest(database_dir/"verified.json")!=doc["certificateHash"]:raise ValueError("核验记录损坏。")
    for name,h in doc["databases"].items():
        if digest(database_dir/name)!=h:raise ValueError("导入文件校验失败 "+name)
    from bootstrap import snapshot_files
    if not valid(release,snapshot_files(catalog)):raise ValueError("导入快照分片不完整。")


def verify(bundle):
    doc=read(bundle/"manifest.json")
    manifest_files(bundle)
    if pointer(bundle/"data")!=doc["version"]:raise ValueError("导入快照指针与版本不符。")
    verify_files(doc,bundle/"tushare",bundle/"data/releases"/doc["version"])
    return doc


def build_cache(root=ROOT):
    source=root/"state/tushare"
    cache=root/"state/pi-export";cache.mkdir(parents=True,exist_ok=True)
    ready=cache/"ready"
    floor=pi_window.rolling_floor()
    if not (source/"market.sqlite").is_file():raise ValueError("请先完成 Mac 行情初始化。")
    with (cache/"export.lock").open("a") as export_lock:
        filelock.flock(export_lock,filelock.LOCK_EX)
        with tempfile.TemporaryDirectory(dir=cache) as tmp:
            work=Path(tmp)/"work"; bundle=Path(tmp)/"bundle"
            dst=work/"state/tushare";dst.mkdir(parents=True)
            print("等待 Mac 行情任务完成，读取同一版已核验的两份数据库…",flush=True)
            with (source/"job.lock").open("a") as lock:
                filelock.flock(lock,filelock.LOCK_SH)
                cert=read(source/"verified.json")
                version=pointer(root/"data")
                with contextlib.closing(sqlite3.connect((source/"market.sqlite").resolve().as_uri()+"?mode=ro",uri=True)) as m:
                    latest=m.execute("select max(day) from availability").fetchone()[0]
                    if (not version or version!=cert["version"] or latest!=cert["last"] or not cert.get("securityCoverage")
                        or meta(m,"dirty_from") or meta(m,"snapshot_dirty") or meta(m,"published_version")!=version):
                        raise ValueError("Mac 行情尚未完成核验。请先从工作台完成同步再导入。")
                if (ready/"manifest.json").is_file():
                    old=read(ready/"manifest.json")
                    if old.get("sourceVersion")==version and old.get("floor")==floor:
                        print("找到同一版八年行情，正在核对缓存文件摘要…",flush=True)
                        verify(ready)
                        return ready
                for kind in TABLES:
                    f=source/(kind+".sqlite")
                    if not f.is_file() and kind in ("reviews","benchmarks"):continue
                    print("导出八年 "+f.name,flush=True)
                    copy_db(f,dst/f.name,kind,floor,latest)
            shutil.copytree(root/"engine",work/"engine",ignore=shutil.ignore_patterns("__pycache__"))
            (work/"state/pi-installation").write_text("rolling-8y\n")
            subprocess.run([sys.executable,"-u",str(work/"engine/pi_transfer.py"),"finalize",cert["through"]],cwd=work,check=True)
            bundle.mkdir()
            os.rename(work/"data",bundle/"data")
            os.rename(dst,bundle/"tushare")
            new=read(bundle/"tushare/verified.json")
            hashes={f.name:digest(f) for f in (bundle/"tushare").glob("*.sqlite")}
            write(bundle/"manifest.json",dict(sourceVersion=version,version=new["version"],first=new["first"],last=new["last"],
                  days=new["days"],floor=floor,databases=hashes,certificateHash=digest(bundle/"tushare/verified.json")))
            verify(bundle)
            if ready.exists():os.rename(ready,Path(tmp)/"previous-export")
            os.rename(bundle,ready)
            return ready


def finalize(end):
    import bootstrap,history,publish,store
    with contextlib.closing(history.db()) as stocks:
        dirty=stocks.execute("select count(*) from state where dirty<>0").fetchone()[0]
        if dirty:raise ValueError("来源库仍有待计算的个股。")
        days=[r[0] for r in stocks.execute("select day from schedule order by day")]
    with contextlib.closing(store.connect()) as market:
        publish.publish(market)
    bootstrap.certify(end,days)
    for name in TABLES:
        f=store.STATE/(name+".sqlite")
        if f.is_file():
            with contextlib.closing(sqlite3.connect(f)) as db:
                db.execute("pragma wal_checkpoint(truncate)")
                db.execute("pragma journal_mode=delete")


def check_target(root, doc):
    latest=pointer(root/"data")
    if isinstance(latest,str) and REVISION.fullmatch(latest) and latest[:8]>doc["last"]:
        raise ValueError("树莓派已有更新的快照，已保留原数据。请先同步 Mac。")
    market=root/"state/tushare/market.sqlite"
    if market.is_file():
        with contextlib.closing(sqlite3.connect(market.resolve().as_uri()+"?mode=ro",uri=True)) as db:
            last=db.execute("select max(day) from availability").fetchone()[0]
            if last and last>doc["last"]:raise ValueError("树莓派收到的行情晚于导入包，请先更新 Mac。")


def recover(root):
    state=root/"state"
    journal=state/"pi-import-pending.json"
    if not journal.is_file():return
    rev=read(journal)["version"]
    if not REVISION.fullmatch(rev):raise ValueError("导入恢复记录无效。")
    live=state/"tushare"
    incoming=state/(".pi-incoming-"+rev)
    previous=state/("pi-before-"+rev)
    if incoming.is_dir():
        if live.exists():
            if previous.exists():raise ValueError("导入回退目录已经存在，保留两份数据。")
            os.rename(live,previous)
        os.rename(incoming,live)
    if not (live/"pi-import.json").is_file() or read(live/"pi-import.json")["version"]!=rev:
        if not live.exists() and previous.exists():os.rename(previous,live)
        raise ValueError("导入未切换，新库未就绪。")
    tmp=root/"data/current-import.tmp"
    tmp.write_text("window.TRelease="+json.dumps(rev)+";\n",encoding="ascii")
    os.replace(tmp,root/"data/current.js")
    journal.unlink()


def resume_install(root,ticket,activate=False):
    """Verify surviving bytes before stopping the service or creating a missing switch journal."""
    doc=ticket["manifest"]
    rev=doc["version"]
    if not REVISION.fullmatch(rev):raise ValueError("导入恢复版本无效。")
    state=root/"state"
    incoming=state/(".pi-incoming-"+rev)
    live=state/"tushare"
    journal=state/"pi-import-pending.json"
    if journal.exists() and read(journal).get("version")!=rev:
        raise ValueError("树莓派有另一版本的导入尚未切换。")
    database_dir=incoming if incoming.is_dir() else live
    if read(database_dir/"pi-import.json")!=doc:
        raise ValueError("树莓派暂存的行情与本次导入清单不一致。")
    check_target(root,doc)
    if incoming.is_dir() and live.exists() and (state/("pi-before-"+rev)).exists():
        raise ValueError("已有同版本的回退目录，保留现场供检查。")
    if not activate:
        release=root/"data/releases"/rev
        if digest(release/"checksums.json")!=ticket["releaseHash"]:raise ValueError("树莓派暂存的行情快照清单与 Mac 不一致。")
        verify_files(doc,database_dir,release)
        return
    if not journal.exists():
        write(journal,{"version":rev})
    recover(root)


def consume_first_start(root,now):
    # The deployment verified every DB and browser chunk before switching them.
    # Reuse that check once for the same session; normal subsequent starts audit.
    state=root/"state/tushare"
    flag=state/"pi-first-start.json"
    if not flag.is_file():return False
    try:
        version=read(flag)["version"]
        cert=read(state/"verified.json")
        today=pi_window.session_date(now,True).strftime("%Y%m%d")
        return bool(version==cert.get("version")==pointer(root/"data") and cert.get("through")==today
                    and cert.get("securityCoverage") and (state/"market.sqlite").is_file() and (state/"stocks.sqlite").is_file())
    finally:
        flag.unlink(missing_ok=True)


def install(bundle,root):
    recover(root)
    doc=read(bundle/"manifest.json")
    rev=doc["version"]
    if not REVISION.fullmatch(rev):raise ValueError("导入快照编号无效。")
    check_target(root,doc)
    state=root/"state"
    prior=state/"tushare/pi-import.json"
    if prior.is_file() and read(prior).get("version")==rev and pointer(root/"data")==rev:return
    release_root=root/"data/releases";release_root.mkdir(parents=True,exist_ok=True)
    dest=release_root/rev
    release=bundle/"data/releases"/rev
    if dest.exists():
        if not valid(dest,set(read(release/"checksums.json"))) or digest(dest/"checksums.json")!=digest(release/"checksums.json"):
            raise ValueError("同编号的目标快照与导入包不一致。")
    else:os.rename(release,dest)
    contents=bundle/"tushare"
    write(contents/"pi-import.json",doc)
    write(contents/"pi-first-start.json",{"version":rev})
    incoming=state/(".pi-incoming-"+rev)
    # The staged directory has already passed all checks before the service stopped.
    # The journal must survive cleanup of the SSH upload directory.
    if incoming.exists():
        marker=incoming/"pi-import.json"
        if not marker.is_file() or read(marker)!=doc:
            raise ValueError("已有不同内容的导入暂存目录。")
        # A prior upload stopped after moving its checked files, before logging
        # the switch. Keep the orphan for inspection, and install this upload.
        os.rename(incoming,bundle/"interrupted-import")
    if (state/("pi-before-"+rev)).exists():raise ValueError("已有同版本的回退目录。")
    os.rename(contents,incoming)
    try:write(state/"pi-import-pending.json",{"version":rev})
    except BaseException:
        os.rename(incoming,contents)
        raise
    recover(root)

if __name__=="__main__" and sys.argv[1:2]==["finalize"]:
    finalize(sys.argv[2])
