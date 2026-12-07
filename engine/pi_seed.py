"""Build a portable recent-session preview from immutable, already-published files."""
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import tempfile

from snapshot_integrity import digest


def read_script(path):
    return json.loads(path.read_text(encoding="utf8").split("=",1)[1].strip().rstrip(";"))


def first_day(catalog):
    return ((catalog.get("chartHistory") or {}).get("days") or catalog["days"])[0]


def compact(source, data, cutoff):
    """Keep the packed recent sessions intact; native backfill supplies older years."""
    catalog=read_script(source/"catalog.js")
    if catalog["days"][0]<cutoff:
        return None
    hashes=json.loads((source/"checksums.json").read_text())
    if hashes.get("catalog.js")!=digest(source/"catalog.js"):
        raise ValueError("初始快照目录校验失败。")
    parts={s[2] for s in catalog["stocks"]}
    if catalog.get("nameHistoryPart") is not None:parts.add(catalog["nameHistoryPart"])
    files={"ALL.js","L1.js","L2.js","L3.js","scanner.js"}|{"s%d.js"%n for n in parts}
    key=hashlib.sha256(("pi-preview-v1/"+catalog["version"]+"/"+cutoff).encode()).hexdigest()[:8]
    version=catalog["days"][-1]+"-"+key
    releases=data/"releases";releases.mkdir(parents=True,exist_ok=True)
    dest=releases/version
    with tempfile.TemporaryDirectory(dir=releases) as tmp:
        stage=Path(tmp)/"release";stage.mkdir()
        for name in files:
            src=source/name
            if digest(src)!=hashes.get(name):raise ValueError("初始快照校验失败："+name)
            try:os.link(src,stage/name)
            except OSError:shutil.copyfile(src,stage/name)
        catalog.update(version=version,historyFloor=cutoff,chartHistory=None)
        (stage/"catalog.js").write_text("window.TCatalog="+json.dumps(catalog,ensure_ascii=False,separators=(",",":"))+";\n",encoding="utf8")
        manifest={n:hashes[n] for n in files};manifest["catalog.js"]=digest(stage/"catalog.js")
        (stage/"checksums.json").write_text(json.dumps(manifest,sort_keys=True),encoding="ascii")
        if dest.exists():
            if any(not (dest/n).is_file() or digest(dest/n)!=h for n,h in manifest.items()):
                raise ValueError("已存在的树莓派预览快照损坏。")
        else:os.rename(stage,dest)
        pointer=Path(tmp)/"current.js"
        pointer.write_text("window.TRelease="+json.dumps(version)+";\n",encoding="ascii")
        os.replace(pointer,data/"current.js")
    return version


def limit_active(data, cutoff):
    pointer=data/"current.js"
    if not pointer.is_file():return
    version=read_script(pointer)
    if not isinstance(version,str) or not re.fullmatch(r"[0-9]{8}-[0-9a-f]{8}",version):return
    source=data/"releases"/version
    catalog=read_script(source/"catalog.js")
    if first_day(catalog)>=cutoff or catalog.get("historyFloor"):return
    if not compact(source,data,cutoff):
        tmp=data/"current.pi.tmp"
        tmp.write_text("window.TRelease=null;\n",encoding="ascii")
        os.replace(tmp,pointer)
