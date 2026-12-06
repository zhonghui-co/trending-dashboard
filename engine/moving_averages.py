"""Simple moving averages in the trading day's price units, with up to 59 prior quotes."""
from collections import deque
from itertools import chain
PERIODS=(10,20,40,60)

def for_stock(db,code,first,last):
    columns="day,c,factor,ac"
    past=db.execute("select "+columns+" from quote where code=? and day<? order by day desc limit 59",(code,first)).fetchall()
    current=db.execute("select "+columns+" from quote where code=? and day between ? and ? order by day",(code,first,last))
    history=deque(maxlen=max(PERIODS));sums=[0.0]*len(PERIODS)
    result={};basis=None
    for day,close,factor,archive in chain(reversed(past),current):
        method="factor" if factor and factor>0 else "archive" if archive and archive>0 else None
        if method!=basis:
            history.clear();sums=[0.0]*len(PERIODS);basis=method
        if not method or not close:continue
        price=close*factor if method=="factor" else archive
        for i,n in enumerate(PERIODS):
            sums[i]+=price-(history[-n] if len(history)>=n else 0)
        history.append(price)
        if day>=first:
            result[day]=tuple(sums[i]/n*close/price if len(history)>=n else None for i,n in enumerate(PERIODS))
    return result
