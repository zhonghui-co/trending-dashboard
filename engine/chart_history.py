"""Publish yearly chart slices and causal starting states from the project database."""
import json
from itertools import groupby
from pathlib import Path



def trend_seeds(rows, boundaries, col):
    """State immediately before each year, in the full calendar's coordinates."""
    closes, whites, swings = [], [], []
    bull = mark = prev_ret = ema = white = turn = occ = None
    state = 0
    for i, row in enumerate(rows):
        if i in boundaries:
            yield i, dict(bull=bull, mark=mark, prevRet=prev_ret, ema=ema, white=white,
                          n=state, turn=turn, occ=occ, swings=swings[-4:],
                          closes=closes[-6:], whites=whites[-3:])
        v = row[col] if row else None
        ret = (v / closes[-1] - 1) * 100 if v is not None and closes and closes[-1] else None
        closes.append(v)
        if v is not None:
            ema = v if ema is None else ema + (v - ema) * 2 / 11
            white = ema if white is None else white + (ema - white) * 2 / 11
            if ret is not None:
                two = ret + (prev_ret or 0)
                high, low = (6.5,-4.5) if col == 1 else (5.4,-2.6)
                if (ret > high or two > high) and bull is not True:
                    bull, mark = True, i
                elif (ret < low or two < low) and bull is not False:
                    bull, mark = False, i
            if i >= 6:
                week = closes[-7:]
                if None not in week:
                    center, others = week[3], week[:3]+week[4:]
                    kind = "H" if center > max(others) else "L" if center < min(others) else None
                    if kind:
                        point = dict(type=kind,v=center,pos=i-3,confirmed=i)
                        if not swings or swings[-1]["type"] != kind:
                            swings.append(point)
                        elif center > swings[-1]["v"] if kind == "H" else center < swings[-1]["v"]:
                            swings[-1] = point
                        if len(swings)>=4:
                            a,b,c,d = (p["v"] for p in swings[-4:])
                            direction = 1 if c>a and d>b else -1 if c<a and d<b else 0
                            if direction != state:
                                state,turn,occ = direction,i,i-3
        whites.append(white if v is not None else None)
        prev_ret = ret


def publish_prefix(db, dest, first_review_day, sectors, first_part):
    days = [r[0] for r in db.execute("""select day from series where id='ALL'
        and day<? order by day""", (first_review_day,))]
    if not days:
        return None
    positions = {day: i for i, day in enumerate(days)}
    pages = {}
    starts = [i for i, day in enumerate(days) if i == 0 or day[:4] != days[i-1][:4]]
    ends = starts[1:]+[len(days)]
    boundaries = set(starts)
    part = first_part
    cursor = db.execute("""select s.id,s.day,s.a,s.b,c.ao,c.ah,c.al,c.bo,c.bh,c.bl
        from series s left join candles c using(id,day) where s.day<? order by s.id,s.day""", (first_review_day,))
    for sector, group in groupby(cursor, key=lambda row: row[0]):
        if sector not in sectors:
            continue
        rows = [None] * len(days)
        for row in group:
            if row[1] in positions:
                i = positions[row[1]]
                rows[i] = [i,*row[2:]]
        if not any(rows):
            continue
        seeds = [dict(trend_seeds(rows,boundaries,col)) for col in (1,2)]
        pages[sector] = {}
        seen = False
        for start,end in zip(starts,ends):
            values = [row for row in rows[start:end] if row]
            seen = seen or bool(values)
            if not seen:
                continue
            pages[sector][days[start][:4]] = part
            with (dest / ("s%d.js" % part)).open("w",encoding="utf8") as stream:
                stream.write("window.TradeChartPage(" + str(part) + ",")
                json.dump([[state[start] for state in seeds],values],stream,separators=(",",":"),allow_nan=False)
                stream.write(");\n")
            part += 1
    return {"days": days, "pages": pages}


