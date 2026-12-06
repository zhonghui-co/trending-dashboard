"""Fetch complete trading sessions from TuShare in bounded date ranges."""
from collections import deque
from concurrent.futures import ThreadPoolExecutor
from datetime import date

from security_codes import normalize
from store import ashare
from sync import ProviderError, TransientProviderError


def windows(days):
    # Separate sparse retries so a pair of missing dates never requests years of data.
    chunk=[]
    previous=None
    for day in days:
        current=date(int(day[:4]),int(day[4:6]),int(day[6:]))
        if chunk and (len(chunk)>=size or (current-previous).days>14):
            yield chunk
            chunk=[]
        if not chunk:
            year=current.year
            size=40 if year<1994 else 12 if year<2001 else 5 if year<2010 else 3 if year<2016 else 2 if year<2019 else 1
        chunk.append(day)
        previous=current
    if chunk:yield chunk


def read_field(provider, api, fields, days):
    threshold={"moneyflow":"20100101","stk_limit":"20070104"}.get(api,"")
    eligible=[d for d in days if d>=threshold]
    result={d:{} for d in days}
    if not eligible:return result
    params={"trade_date":eligible[0]} if len(eligible)==1 else {"start_date":eligible[0],"end_date":eligible[-1]}
    try:rows=provider.fetch(api,fields,**params)
    except TransientProviderError:
        raise
    except ProviderError as exc:
        if api not in ("moneyflow","stk_limit"):raise
        if len(eligible)>1:
            for day in eligible:result[day]=read_field(provider,api,fields,[day])[day]
        else:
            print(eligible[0],str(exc),"保留缺口",flush=True)
        return result
    for r in rows:
        day=r.get("trade_date","");code=r["ts_code"]
        if not eligible[0]<=day<=eligible[-1]:raise ProviderError(api+" 返回区间以外的日期："+day)
        if day not in result or not ashare(code):continue
        if code in result[day]:raise ProviderError(api+" 返回重复证券："+code+" "+day)
        result[day][code]=r
    return {d:normalize(raw,d,api) for d,raw in result.items()}


def fetch_days(provider,days,fields):
    with ThreadPoolExecutor(max_workers=16) as pool:
        pending=deque()
        def finish():
            chunk,requests=pending.popleft()
            tables={api:f.result() for api,f in requests.items()}
            for day in chunk:yield day,{api:t[day] for api,t in tables.items()}
        for chunk in windows(days):
            pending.append((chunk,{api:pool.submit(read_field,provider,api,f,chunk) for api,f in fields.items()}))
            if len(pending)>=8:yield from finish()
        while pending:yield from finish()
