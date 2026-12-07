"""Package this copy's code, bundled interpreters and consistent TuShare-only SQLite snapshots."""
import argparse
import contextlib
import hashlib
import json
import os
from pathlib import Path
import re
import sqlite3
import sys
import tempfile
import zipfile

ROOT=Path(__file__).resolve().parent
sys.path.insert(0,str(ROOT/"engine"))
import filelock
from security_codes import VERSION as IDENTITY_VERSION
PRODUCT="知行盘后工作台"
REVISION=re.compile(r"[0-9]{8}-[0-9a-f]{8}")

def application_files():
    names=["LICENSE","README.md","index.html","jobs.py","server.py","package_product.py","start.sh","start.cmd",
           "启动工作台.command","deploy_pi.py","部署到树莓派.command","导入行情到树莓派.command","停止树莓派工作台.command","启用盘后定时任务.command","补齐全部个股历史.command"]
    files=[ROOT/n for n in names]
    for pattern in ("assets/*.js","assets/*.css","engine/*.py","scheduler/*.py","tests/*.py","tests/*.cjs","runtime/manifest.tsv"):
        files.extend(sorted(ROOT.glob(pattern)))
    return files

def releases():
    pointer=ROOT/"data"/"current.js"
    value=json.loads(pointer.read_text(encoding="utf8").split("=",1)[1].strip().rstrip(";")) if pointer.exists() else None
    if not value or not REVISION.fullmatch(value):return []
    items=[]
    for directory in sorted((ROOT/"data/releases").iterdir()):
        if not REVISION.fullmatch(directory.name):continue
        f=directory/"catalog.js"
        if not f.is_file():continue
        catalog=json.loads(f.read_text(encoding="utf8").split("=",1)[1].strip().rstrip(";"))
        if catalog.get("source")!="TuShare" or catalog.get("identityVersion") not in ("SZ-code-change-1","SZ-code-change-2",IDENTITY_VERSION):continue
        parts={row[2] for row in catalog["stocks"]}
        if catalog.get("nameHistoryPart"):parts.add(catalog["nameHistoryPart"])
        for years in (catalog.get("chartHistory") or {}).get("pages",{}).values():
            parts.update(years.values())
        required={"ALL.js","L1.js","L2.js","L3.js","scanner.js","catalog.js"}
        required.update("s%d.js"%part for part in parts)
        missing=required-{f.name for f in directory.glob("*.js") if f.stat().st_size}
        if missing:
            if directory.name==value:raise ValueError(directory.name+" 缺少快照文件 "+", ".join(sorted(missing)))
            continue
        items.append(directory)
    if not any(f.name==value for f in items):raise ValueError("当前快照尚未由 TuShare 自建库发布。")
    return items

def backup(source,dest):
    with contextlib.closing(sqlite3.connect(source.resolve().as_uri()+"?mode=ro",uri=True)) as src,contextlib.closing(sqlite3.connect(dest)) as dst:
        src.backup(dst,pages=8192)
        dst.execute("pragma journal_mode=delete")

def build(output,empty=True,source=False):
    state=ROOT/"state/tushare"
    state.mkdir(parents=True,exist_ok=True)
    prefix="trending-trade" if source else PRODUCT
    output=Path(output).resolve();output.parent.mkdir(parents=True,exist_ok=True)
    with tempfile.TemporaryDirectory(dir=output.parent) as temp:
        temp=Path(temp)
        with zipfile.ZipFile(temp/"package.zip","w",zipfile.ZIP_DEFLATED,compresslevel=1) as z:
            def add(path,name=None,stored=False):
                z.write(path,prefix+"/"+(name or path.relative_to(ROOT).as_posix()),
                        compress_type=zipfile.ZIP_STORED if stored else zipfile.ZIP_DEFLATED)
            for file in application_files():add(file)
            if not source:
                for target,digest,_ in (line.split() for line in (ROOT/"runtime/manifest.tsv").read_text().splitlines()):
                    f=ROOT/"runtime"/(target+".tar.gz")
                    if hashlib.sha256(f.read_bytes()).hexdigest()!=digest:raise ValueError("运行时校验失败 "+target)
                    add(f,stored=True)
                add(ROOT/"assets/course.html")
                for f in (ROOT/"assets/reading").iterdir():
                    if re.fullmatch(r"[a-f0-9]{16}\.(txt|pdf)",f.name):add(f)
            if empty or source:
                z.writestr(prefix+"/data/current.js","window.TRelease=null;\n")
            else:
                with (state/"job.lock").open("a") as lock:
                    try:filelock.flock(lock,filelock.LOCK_EX|filelock.LOCK_NB)
                    except BlockingIOError:raise SystemExit("行情任务正在写入，请待本批结束后打包。")
                    snapshots=releases()
                    if not snapshots:raise ValueError("尚无快照，请先初始化，或使用 --empty。")
                    for name in ("market.sqlite","stocks.sqlite","reviews.sqlite","benchmarks.sqlite"):
                        f=state/name
                        if name in ("reviews.sqlite","benchmarks.sqlite") and not f.exists():continue
                        backup(f,temp/name)
                    for f in snapshots:
                        for asset in f.glob("*.js"):add(asset)
                        if (f/"checksums.json").is_file():add(f/"checksums.json")
                    add(ROOT/"data/current.js")
                    opening=ROOT/"data/history-start.json"
                    if opening.exists():add(opening)
                    cover=state/"个股覆盖清单.csv"
                    if cover.exists():add(cover)
                    if (state/"verified.json").is_file():add(state/"verified.json")
                for f in temp.glob("*.sqlite"):add(f,"state/tushare/"+f.name)
        os.replace(temp/"package.zip",output)
    return output

if __name__=="__main__":
    p=argparse.ArgumentParser(description=__doc__)
    m=p.add_mutually_exclusive_group();m.add_argument("--source",action="store_true");m.add_argument("--empty",action="store_true");m.add_argument("--with-data",action="store_true",help="个人迁移备份，含行情库和冻结快照");p.add_argument("--output",type=Path)
    a=p.parse_args()
    print(build(a.output or ROOT.parent/(PRODUCT+("源码" if a.source else "个人迁移备份" if a.with_data else "空库版")+".zip"),not a.with_data,a.source))
