"""Storage policy for installations created by the Raspberry Pi deployer."""
import calendar
import contextlib
import datetime as dt
import shutil
import re
import sqlite3

import store

YEARS = 8
LAN_NAME = "raspberrypi.local"
PORT = 8765
RESERVE = 1024**3


def enabled():
    return (store.ROOT / "state" / "pi-installation").is_file()


def floor(now=None):
    if not enabled():
        return None
    return rolling_floor(now)


def session_date(now, pi):
    cutoff = (16, 30) if pi else (18, 0)
    return now.date() - dt.timedelta(days=(now.hour, now.minute) < cutoff)


def rolling_floor(now=None):
    now = now or store.day_cn()
    day = session_date(now,True)
    year = day.year - YEARS
    return day.replace(year=year, day=min(day.day, calendar.monthrange(year, day.month)[1])).strftime("%Y%m%d")


def check_space(extra=0):
    if enabled() and shutil.disk_usage(store.ROOT).free < RESERVE + extra:
        raise ValueError("树莓派磁盘余量不足，行情更新已暂停。请清理空间后续传，工作台保留最近的快照。")


def trim(market, stocks, cutoff):
    """Run under the writer lock. Small transactions bound the migration WAL.
    Checkpoints are advanced last, so an interrupted migration can be replayed.
    """
    if not cutoff or store.meta(market, "trimmed_before") == cutoff:
        return
    def expired(db, table):
        return db.execute(f"select 1 from {table} where day<? limit 1", (cutoff,)).fetchone()

    # Write the rebuild request before removing input from either database.
    if expired(stocks,"quote") or expired(market,"bar") or expired(market,"availability"):
        with market:
            store.put(market,"dirty_from",cutoff)
            store.put(market,"snapshot_dirty",True)
    for db,table,companions,key in (
            (stocks,"quote",("metric",),"code"),
            (market,"bar",("turnover",),"code"),
            (market,"series",("candles",),"id")):
        if not expired(db,table):
            continue
        ids=[row[0] for row in db.execute(f"select distinct {key} from {table} where day<?",(cutoff,))]
        for j in range(0,len(ids),16):
            group=ids[j:j+16]
            marks=",".join("?" for _ in group)
            with db:
                if table=="quote":
                    db.execute(f"update state set dirty=1 where code in ({marks})",group)
                for target in (*companions,table):
                    db.execute(f"delete from {target} where {key} in ({marks}) and day<?",(*group,cutoff))
    with stocks:
        for table in ("daily_sync","schedule"):
            stocks.execute(f"delete from {table} where day<?",(cutoff,))
        for table in ("checkpoint","issue"):
            stocks.execute(f"delete from {table} where lo<?",(cutoff,))
    for filename,tables in (("benchmarks.sqlite",("price","checked")),("reviews.sqlite",("candidates",))):
        path=store.ROOT/"state"/"tushare"/filename
        if path.is_file():
            with contextlib.closing(sqlite3.connect(path,timeout=30)) as cache, cache:
                existing={r[0] for r in cache.execute("select name from sqlite_master where type='table'")}
                for table in tables:
                    if table in existing:cache.execute(f"delete from {table} where day<?",(cutoff,))
    with market:
        for table in ("availability","quote_coverage"):
            market.execute(f"delete from {table} where day<?",(cutoff,))
        store.put(market,"trimmed_before",cutoff)


# Each native snapshot starts unobserved. Its first catalogue read and its
# retirement compete for the same marker by atomic rename. Previously deployed
# snapshots have no marker and are always preserved (offline books may use them).
UNOPENED = ".pi-unopened"
OPENED = ".pi-opened"
RETIRING = ".pi-retiring"


def observe(folder):
    if (folder / OPENED).exists():
        return True
    try:
        (folder / UNOPENED).rename(folder / OPENED)
    except FileNotFoundError:
        return folder.is_dir() and not (folder / RETIRING).exists()
    return True


def prune_unopened(releases, current, previous):
    for folder in releases.iterdir():
        if (not re.fullmatch(r"[0-9]{8}-[0-9a-f]{8}", folder.name)
                or folder.name in (current, previous) or folder.is_symlink() or not folder.is_dir()):
            continue
        try:
            (folder / UNOPENED).rename(folder / RETIRING)
        except FileNotFoundError:
            if not (folder / RETIRING).exists():
                continue
        shutil.rmtree(folder)
