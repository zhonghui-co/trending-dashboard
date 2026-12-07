"""Offline opening-period replay while the continuous backfill works towards the recent snapshot."""
import contextlib
import json
import os
from pathlib import Path
import tempfile
import filelock
import history
import pi_window
import publish
import store
from sync import aggregates

FIRST="19901219"
END="19911231"
POINTER=store.ROOT/"data"/"history-start.json"


def available():
    if pi_window.enabled():return None
    try:
        data=json.loads(POINTER.read_text(encoding="utf8"))
        if (store.ROOT/"data/releases"/data["version"]/"catalog.js").is_file():return data
    except (OSError,ValueError,KeyError):pass
    return None


def build():
    if pi_window.enabled():return None
    existing=available()
    if existing:return existing
    store.STATE.mkdir(parents=True,exist_ok=True)
    with (store.STATE/"historical-preview.lock").open("a") as lock:
        filelock.flock(lock,filelock.LOCK_EX)
        if available():return available()
        with tempfile.TemporaryDirectory(dir=store.STATE) as tmp:
            tmp=Path(tmp)
            with contextlib.closing(store.connect(tmp/"period.sqlite")) as m,history.writer(tmp/"stocks.sqlite") as stocks:
                source=store.DB.resolve().as_uri()+"?mode=ro"
                prices=history.HDB.resolve().as_uri()+"?mode=ro"
                m.execute("attach database ? as src",(source,))
                m.execute("attach database ? as prices",(prices,))
                expected=[r[0] for r in m.execute("select day from prices.schedule where day between ? and ? order by day",(FIRST,END))]
                days=[r[0] for r in m.execute("select a.day from src.availability a join prices.daily_sync q using(day) where a.day between ? and ? order by day",(FIRST,END))]
                if not expected or expected[0]!=FIRST or expected[-1]!=END or expected!=days:return None
                with m:
                    for table in ("bar","turnover","availability"):
                        m.execute("insert into "+table+" select * from src."+table+" where day between ? and ?",(FIRST,END))
                    m.execute("insert into universe select distinct code from bar")
                    m.execute("insert into stock select code,name from src.stock where code in (select code from universe)")
                    m.execute("insert into member select * from src.member where code in (select code from universe) and begin<=? and end>?",(END,FIRST))
                    m.execute("insert into sector select * from src.sector")
                    m.execute("insert into meta select * from src.meta where key in ('source','members_asof','code_identity')")
                stocks.execute("attach database ? as src",(prices,))
                with stocks:
                    stocks.execute("insert into quote select * from src.quote where day between ? and ?",(FIRST,END))
                    stocks.execute("insert into instrument select * from src.instrument where code in (select distinct code from main.quote)")
                    stocks.execute("insert into state(code,dirty) select distinct code,1 from quote")
                history.calculate(stocks)
                with m:aggregates(m,FIRST)
                version=publish.publish(m,history_path=tmp/"stocks.sqlite",activate=False)
            data={"version":version,"first":days[0],"last":days[-1],"sessions":len(days)}
            staging=POINTER.with_suffix(".tmp")
            staging.write_text(json.dumps(data),encoding="utf8");os.replace(staging,POINTER)
            return data
