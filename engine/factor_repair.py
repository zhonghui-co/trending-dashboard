"""Fill absent absolute factors for existing bars, independently of the security directory."""
import datetime as dt
import math

from store import day_cn
from sync import ProviderError


def repair(c, provider, end, only=None, batch=None, force=False):
    c.execute("""create table if not exists factor_retry(
        code text primary key,lo text,hi text,remaining integer,retry_on text)""")
    candidates = c.execute("""select code from state
        where (dirty=1 or n>absolute or n is null) and (? is null or code=?)
        order by code""", (only, only)).fetchall()
    today = day_cn().date()
    checked = filled = 0
    for (code,) in candidates:
        start, last, missing = c.execute("""select min(day),max(day),count(*) from quote
            where code=? and day<=? and factor is null""", (code, end)).fetchone()
        if not missing:
            continue
        prior = c.execute("select lo,hi,remaining,retry_on from factor_retry where code=?", (code,)).fetchone()
        if not force and prior and prior[:3] == (start, last, missing) and prior[3] > today.isoformat():
            continue
        records = provider.fetch("adj_factor", "ts_code,trade_date,adj_factor",
                                 ts_code=code, start_date=start, end_date=last)
        factors = {}
        for row in records:
            day = row.get("trade_date")
            factor = row.get("adj_factor")
            if (row.get("ts_code") != code or not isinstance(day, str) or not start <= day <= last
                    or day in factors or not isinstance(factor, (int, float)) or isinstance(factor, bool)
                    or not math.isfinite(factor) or factor <= 0):
                raise ProviderError(code + " 的复权因子返回无效，已保留该股原数据。")
            factors[day] = factor
        with c:
            changed = c.executemany("""update quote set factor=?,
                source=case when source='本地归档' then '本地归档＋TuShare因子' else source end
                where code=? and day=? and factor is null""",
                [(factor, code, day) for day, factor in factors.items()]).rowcount
            if changed:
                c.execute("update state set dirty=1 where code=?", (code,))
            if changed < missing:
                lo, hi = c.execute("""select min(day),max(day) from quote
                    where code=? and day<=? and factor is null""", (code, end)).fetchone()
                retry = (today + dt.timedelta(days=3)).isoformat()
                c.execute("insert or replace into factor_retry values(?,?,?,?,?)",
                          (code, lo, hi, missing - changed, retry))
            else:
                c.execute("delete from factor_retry where code=?", (code,))
        checked += 1
        filled += changed
        if checked % 100 == 0:
            print("核对绝对因子", checked, "只，已补", filled, "条", flush=True)
        if batch is not None and checked >= batch:
            break
    print("绝对因子核对", checked, "只，新增", filled, "条", flush=True)
    return checked, filled
