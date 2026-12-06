"""Read-only verification of the market and stock data in this installation."""
import review


def inspect(start=None, end=None):
    with review.reader() as c:
        first, last = c.execute("select min(day),max(day) from availability").fetchone()
        lo, hi = start or first, end or last
        if not lo or not hi or lo > hi:
            raise ValueError("没有可核对的行情日期。")
        days = dict(c.execute("""
            select s.day,a.flow_status from prices.schedule s
            left join availability a using(day) where s.day between ? and ? order by s.day
        """, (lo, hi)))
        market = {r[0]:r[1:] for r in c.execute("""
            select day,count(*),count(factor),count(free),count(flow),count(up),count(down),count(cap)
            from bar where day between ? and ? group by day
        """, (lo, hi))}
        quotes = {r[0]:r[1:] for r in c.execute("""
            select day,count(*),count(factor) from prices.quote where day between ? and ? group by day
        """, (lo, hi))}
        metrics = dict(c.execute("""
            select day,count(*) from prices.metric where day between ? and ? group by day
        """, (lo, hi)))
        series = {d for d, in c.execute("select day from series where id='ALL' and day between ? and ?", (lo,hi))}
        gaps=[]
        partial=[]
        parameter_gaps=[]
        total = [0]*9
        for day,status in days.items():
            bars = market.get(day,(0,)*7)
            raw,factors = quotes.get(day,(0,0))
            count,market_factors,free,flow,up,down,cap = bars
            indicators = metrics.get(day,0)
            if not count or raw != count or market_factors!=factors or not status or day not in series:
                gaps.append(day)
            if factors!=indicators:parameter_gaps.append(day)
            if (factors != count or indicators != count or free != count or cap != count or
                (day >= "20100101" and flow != count) or
                (day >= "20070104" and (up != count or down != count))):
                partial.append(day)
            for i,n in enumerate((count,raw,factors,free,flow,up,down,indicators,cap)):
                total[i] += n
        return {"起始":lo,"截止":hi,"开市日":len(days),"按日两库及市场走势缺口":gaps,
                "部分字段缺数日期":partial,"复权参数缺口日期":parameter_gaps,
                "覆盖条数":dict(zip(("市场日线","个股原价","绝对因子","自由流通股本","大单资金","涨停价","跌停价","技术参数记录","个股总市值"),total))}
