"""List or remove surplus frozen snapshots while the jobs writer lock is held."""
import json
import re
import shutil

import publish
from store import ROOT

VERSION=re.compile(r"[0-9]{8}-[0-9a-f]{8}")

def prune(keep,backups,apply=False):
    if keep<1 or (apply and not backups):raise ValueError("清理需要至少一份完整账本备份，且至少保留一份最近快照。")
    folder=ROOT/"data/releases"
    if not folder.is_dir():return []
    current=publish.current_version()
    if not isinstance(current,str) or not VERSION.fullmatch(current) or not (folder/current/"catalog.js").is_file():
        raise ValueError("当前快照指针无效，请先修复发布。")
    protected={current}
    opening=folder.parent/"history-start.json"
    if opening.is_file():protected.add(json.loads(opening.read_text(encoding="utf8"))["version"])
    def refs(value):
        if isinstance(value,str) and VERSION.fullmatch(value):protected.add(value)
        elif isinstance(value,dict):
            for item in value.values():refs(item)
        elif isinstance(value,list):
            for item in value:refs(item)
    for source in backups:
        book=json.loads(source.read_text(encoding="utf-8-sig"))
        if not isinstance(book,dict) or not all(isinstance(book.get(kind),dict) and isinstance(book[kind].get("plans"),list) for kind in ("personal","practice")):
            raise ValueError("请选择含个人与练习账本的完整备份。")
        refs(book)
    releases=sorted((p for p in folder.iterdir() if VERSION.fullmatch(p.name) and p.is_dir() and not p.is_symlink()),
                    key=lambda p:p.stat().st_mtime_ns,reverse=True)
    complete=[p for p in releases if (p/"catalog.js").is_file() and (p/"scanner.js").is_file()]
    protected.update(p.name for p in complete[:keep])
    stale=[p for p in releases if p.name not in protected]
    for p in stale:
        print("清理" if apply else "可清理",p.name)
        if apply:shutil.rmtree(p)
    return [p.name for p in stale]
