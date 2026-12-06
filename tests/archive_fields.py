"""Recover independently checkable raw daily fields from the local source archive."""
import math

def reconcile(c, folder):
    archive = (folder / "pool.db").resolve()
    stat = archive.stat()
    version = f"raw-fields-2/{stat.st_size}/{stat.st_mtime_ns}"
    c.execute("""create table if not exists archive_field_check(
        code text,version text,previous integer,amounts integer,conflicts integer,
        primary key(code,version)) without rowid""")
    c.execute("attach database ? as supplement", (archive.as_uri() + "?mode=ro&immutable=1",))
    try:
        codes = list(c.execute("""select code from state where imported=1 and code not in
            (select code from archive_field_check where version=?) order by code""", (version,)))
        for i, (code,) in enumerate(codes):
            reconcile_stock(c, code, version)
            if i % 500 == 0:
                print("核对归档原始字段", i + 1, "/", len(codes), flush=True)
        return c.execute("""select coalesce(sum(previous),0),coalesce(sum(amounts),0),coalesce(sum(conflicts),0)
            from archive_field_check where version=?""", (version,)).fetchone()
    finally:
        c.execute("detach database supplement")

def reconcile_stock(c, code, version):
    # Each input is independently checked against the unadjusted quote for the same primary key.
    sql = """select q.day,q.c,q.l,q.h,q.vol,q.prev,q.amount,r.pre_close,r.pct_chg,r.vol,r.amount
        from supplement.{table} r join quote q on q.code=r.ts_code and q.day=r.trade_date
        where r.ts_code=? and q.source in ('本地归档','本地归档＋TuShare因子')
        and (q.prev is null or q.amount is null)"""
    evidence = {}
    for table in ("daily_qfq_all", "daily"):
        for day, close, low, high, vol, prev, amount, ref, change, src_vol, src_amount in c.execute(sql.format(table=table),(code,)):
            if not (vol and src_vol and abs(vol-src_vol)<=0.011 and ref and ref>0 and change is not None):
                continue
            if not math.isfinite(ref) or not math.isfinite(change):
                continue
            difference = abs(100*(close-ref)/ref-change)
            if difference > 0.00011:
                # Some source batches store percentage changes to just two decimal places.
                # For these rows, independently require the preceding raw close as corroboration.
                if round(change,2)!=change or difference>0.005001:
                    continue
                prior = c.execute("select c from quote where code=? and day<? order by day desc limit 1",
                                  (code,day)).fetchone()
                if not prior or abs(ref-prior[0])>0.000001:
                    continue
            values = evidence.setdefault(day, (set(),set()))
            if prev is None:
                values[0].add(ref)
            # raw volume is hands, amount is thousand yuan; allow one cent of rounding.
            if amount is None and src_amount and src_amount>0 and low-.01<=src_amount*10/vol<=high+.01:
                values[1].add(src_amount)
    updates = []
    conflicts = previous = amounts = 0
    for day,(refs,turnover) in evidence.items():
        conflicts += int(len(refs)>1 or len(turnover)>1)
        ref = next(iter(refs)) if len(refs)==1 else None
        amount = next(iter(turnover)) if len(turnover)==1 else None
        if ref is not None or amount is not None:
            updates.append((ref,amount,code,day))
            previous += int(ref is not None)
            amounts += int(amount is not None)
    with c:
        c.executemany("update quote set prev=coalesce(prev,?),amount=coalesce(amount,?) where code=? and day=?",updates)
        if previous:
            c.execute("update state set dirty=1 where code=?", (code,))
        c.execute("insert into archive_field_check values(?,?,?,?,?)",(code,version,previous,amounts,conflicts))
