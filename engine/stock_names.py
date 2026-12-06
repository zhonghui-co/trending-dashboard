"""Effective security names used by the dated stock screen."""
from collections import defaultdict
import json
import os
from pathlib import Path
import re
import tempfile

from security_codes import canonical
from store import ashare, meta, put
from sync import ProviderError

# A reserved snapshot part can also be served by older, allowlisted local launchers.
PART = 2147483647
FILENAME = f"s{PART}.js"
RISK = re.compile(r"^(?:(?:XD|XR|DR|G))?S?\*?ST",re.I)

def organize(rows):
    result=defaultdict(set)
    for row in rows:
        code=canonical(row["ts_code"])
        if not ashare(code):continue
        name=(row["name"] or "").strip()
        start=row["start_date"];end=row["end_date"] or "99991231"
        if name and start and start<=end:
            result[code].add((start,end,name))
    return {code:sorted(history) for code,history in result.items()}

def refresh(db,provider,checked):
    if meta(db,"names_checked")==checked:return
    try:
        data=organize(provider.fetch("namechange","ts_code,name,start_date,end_date"))
        if not data:raise ProviderError("更名记录为空")
    except ProviderError as exc:
        print("证券曾用名暂未更新",str(exc),flush=True)
        return
    with db:
        put(db,"security_names",data)
        put(db,"names_checked",checked)

def supplement(folder,days,names,history):
    if not history:return False
    # Most stocks have never carried a risk flag. Only their catalogue name is needed.
    data={}
    for code,current in names:
        entries=history.get(code,())
        if RISK.match(current.upper().replace(" ","")) or any(RISK.match(n.upper().replace(" ","")) for _,_,n in entries):
            subset=[(a,b,n) for a,b,n in entries if a<=days[-1] and b>=days[0]]
            if subset:data[code]=subset
    payload="window.TScreenNames="+json.dumps(data,ensure_ascii=False,separators=(",",":"))+";\n"
    with tempfile.NamedTemporaryFile(mode="w",encoding="utf-8",dir=folder,delete=False) as f:
        tmp=Path(f.name)
        f.write(payload)
    try:os.replace(tmp,folder/FILENAME)
    finally:tmp.unlink(missing_ok=True)
    return True
