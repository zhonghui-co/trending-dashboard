"""Causal daily indicators. Bits are independent filters, never trading instructions."""
from collections import deque

RULE_VERSION="日线-1.0.0"
WIDE, COURSE, STRICT, BRICK, NEEDLE, LONG_NEEDLE, B2, DD, DISPLAY_NEEDLE = [1<<i for i in range(9)]
def pct(x,y):
    return (x/y-1)*100 if x is not None and y else None
def ratio(c,lo,hi):
    return (c-lo)*100/(hi-lo) if hi>lo else None
def b1_flags(j,trend,close,yellow,cap):
    if len(trend)!=10 or not all(trend) or j>=15: return 0
    return WIDE | (COURSE if j<13 else 0) | (STRICT if close>yellow and cap is not None and cap>100 else 0)

def first_brick(brick,previous,older):
    return all(x is not None for x in (brick,previous,older)) and older>previous and brick>0 and brick-previous>(older-previous)*.70

def needles(short,long):
    if short is None or long is None: return 0
    return (NEEDLE if short<=20 and long>=70 else 0) | (LONG_NEEDLE if short<=30 and long>=85 else 0) | (DISPLAY_NEEDLE if short<=20 and long>=60 else 0)

def indicator_rows(rows):
    closes=[]; highs=[]; lows=[]; volumes=[]; trend=deque(maxlen=10)
    sums=[0.0]*4
    k=d=50.0
    ema=white=var2=var4=var5=None
    old_j=old_y=old_c=brick1=brick2=None
    last_b1=-999
    for i,row in enumerate(rows):
        day,o,h,l,c,vol,factor,prev,cap,free,flow,up,down=row
        if not factor or c<=0:
            yield (0,None,None,None,None,None,None,None)
            continue
        ac,ah,al=c*factor,h*factor,l*factor
        closes.append(ac); highs.append(ah); lows.append(al); volumes.append(vol)
        for z,n in enumerate((14,28,57,114)):
            sums[z]+=ac-(closes[-n-1] if len(closes)>n else 0)
        yellow=sum(v/n for v,n in zip(sums,(14,28,57,114)))/4 if len(closes)>=114 else None
        ema=ac if ema is None else ema+(ac-ema)*2/11
        white=ema if white is None else white+(ema-white)*2/11
        r=ratio(ac,min(lows[-9:]),max(highs[-9:]))
        k=(2*k+(r if r is not None else 50))/3
        d=(2*d+k)/3
        j=3*k-2*d
        trend.append(yellow is not None and white>yellow)
        short=ratio(ac,min(lows[-3:]),max(closes[-3:]))
        long=ratio(ac,min(lows[-21:]),max(closes[-21:])) if len(closes)>=21 else None
        r4=ratio(ac,min(lows[-4:]),max(highs[-4:]))
        brick=None
        if r4 is not None:
            v1=10-r4
            var2=v1 if var2 is None else (3*var2+v1)/4
            var4=r4 if var4 is None else (5*var4+r4)/6
            var5=var4 if var5 is None else (5*var5+var4)/6
            brick=max(0,var5-var2-4)
        flags=b1_flags(j,trend,ac,yellow,cap) | needles(short,long)
        change=pct(c,prev)
        if change is not None and 0<i-last_b1<=10 and old_j is not None and old_j<j<55 and 3<=change<=5 and vol>volumes[-2]:
            flags|=B2
        if flags&WIDE: last_b1=i
        if first_brick(brick,brick1,brick2) and yellow is not None and old_y is not None and ac>yellow and old_c>old_y and white>yellow and ac<white*1.02 and c<50:
            flags|=BRICK
        if len(lows)>1 and ac<lows[-2]: flags|=DD
        yield flags,j,white/factor,yellow/factor if yellow else None,short,long,brick,(vol/max(volumes[-21:-1]) if len(volumes)>1 and max(volumes[-21:-1]) else None)
        old_j,old_y,old_c,brick2,brick1=j,yellow,ac,brick1,brick
