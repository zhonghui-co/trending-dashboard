/* Shared end-of-day accounting, screening and research. No network or storage. */
(function (root) {
  "use strict";
  const bits = {
    wide: 1,
    course: 2,
    strict: 4,
    brick: 8,
    needle: 16,
    longneedle: 32,
    b2: 64,
    dd: 128,
    displayneedle: 256,
  };
  const rules = {
    wide: "B1 · 历史宽表",
    course: "B1 · 课程低 J",
    strict: "B1 · 严格清单",
    brick: "首块有效红砖",
    needle: "单针下 20 · 选股",
    longneedle: "单针下 30 · 通达信",
    b2: "B2 · 启动初筛",
    dd: "DD · 破昨低",
    displayneedle: "单针下 20 · 副图",
  };
  const round = (n) => Math.round((n + Number.EPSILON) * 100) / 100;
  const number = (n) => typeof n === "number" && Number.isFinite(n);
  function need(ok, msg) {
    if (!ok) throw Error(msg);
  }
  function pct(a, b) {
    return number(a) && number(b) && b !== 0 ? (a / b - 1) * 100 : null;
  }
  function blank() {
    return {
      capital: 100000,
      plans: [],
      trades: [],
      corporateActions: [],
      notes: [],
      watch: [],
      watchInfo: {},
      experiments: [],
    };
  }
  function dayOK(v) {
    return (
      typeof v === "string" &&
      /^\d{8}$/.test(v) &&
      Number(v.slice(4, 6)) <= 12 &&
      Number(v.slice(4, 6)) > 0 &&
      Number(v.slice(6)) <= 31 &&
      Number(v.slice(6)) > 0
    );
  }
  function stockOK(v) {
    return /^(60\d{4}|68\d{4})\.SH$|^(00\d{4}|30\d{4})\.SZ$/.test(v);
  }
  function buyUnit(code) {
    return code.startsWith("688") || code.startsWith("689") ? 200 : 100;
  }
  function sizeBuy(code, qty) {
    qty += 32 * Number.EPSILON * Math.max(1, Math.abs(qty));
    return buyUnit(code) === 200
      ? qty >= 200
        ? Math.floor(qty)
        : 0
      : Math.max(0, Math.floor(qty / 100) * 100);
  }
  function ledger(book, asof = "99999999") {
    need(number(book.capital) && book.capital >= 0, "起始资金须为非负数。");
    let cash = book.capital,
      realized = 0;
    const positions = {},
      seen = new Set();
    let receivable=0;
    const events=book.trades.map((v,seq)=>({t:v,day:v.day,order:2,seq}));
    const actions=book.corporateActions ?? [];
    need(Array.isArray(actions),"公司行为格式错误。");
    const batches=new Set();
    for(const a of actions){
      const batch=[a.lot,a.code,a.day].join("/");
      need(!batches.has(batch),"该批次在该除权日已有公司行为，请合并登记。");
      batches.add(batch);
      need(a.id && !seen.has(a.id) && stockOK(a.code) && calendarDay(a.day) &&
        Number.isSafeInteger(a.shares) && a.shares>=0 && number(a.cash) && a.cash>=0 && (a.cash>0 || a.shares>0) &&
        (!a.shares || (calendarDay(a.sellFrom) && a.sellFrom>=a.day)) &&
        (!a.cash || (calendarDay(a.payDay) && a.payDay>=a.day)), "公司行为日期、金额或数量有误。");
      seen.add(a.id);
      events.push({a,day:a.day,order:0,seq:0});
      if(a.cash)events.push({a,day:a.payDay,order:1,seq:0});
    }
    const available=(lot,day)=>lot.sellFrom ? lot.sellFrom<=day : lot.day<day;
    for(const e of events.sort((a,b)=>a.day.localeCompare(b.day)||a.order-b.order||a.seq-b.seq)){
      if(e.a){
        if(e.day>asof)continue;
        const a=e.a;
        if(e.order===1){cash=round(cash+a.cash);receivable=round(receivable-a.cash);continue;}
        const lots=positions[a.code] || [];
        const eligible=lots.filter(l=>l.origin===a.lot && l.qty>0 && l.day<a.day);
        need(eligible.length>0,"除权日前找不到该买入批次的持仓。");
        const qty=eligible.reduce((n,l)=>n+l.qty,0);
        const unit=eligible.reduce((n,l)=>n+l.qty*l.unit,0)/(qty+a.shares);
        for(const lot of eligible)lot.unit=unit;
        if(a.shares)lots.push({day:a.day,sellFrom:a.sellFrom,origin:a.lot,qty:a.shares,unit,plan:eligible[0].plan});
        receivable=round(receivable+a.cash);realized+=a.cash;
        continue;
      }
      const t=e.t;
      need(t.id && !seen.has(t.id), "成交编号重复。");
      seen.add(t.id);
      need(
        dayOK(t.day) && stockOK(t.code) && ["buy", "sell"].includes(t.side),
        "成交日期、代码或方向有误。",
      );
      need(
        Number.isSafeInteger(t.qty) &&
          t.qty > 0 &&
          number(t.price) &&
          t.price > 0 &&
          number(t.fee) &&
          t.fee >= 0,
        "成交数量、价格或费用有误。",
      );
      if (t.day > asof) continue;
      const lots = positions[t.code] || (positions[t.code] = []);
      if (t.side === "buy") {
        const cost = round(t.price * t.qty + t.fee);
        need(cash + 0.005 >= cost, t.day + " 现金不足。");
        cash = round(cash - cost);
        lots.push({
          day: t.day,
          origin:t.id,
          qty: t.qty,
          unit: cost / t.qty,
          plan: t.plan || "",
        });
      } else {
        need(
          lots.filter((x) => available(x,t.day)).reduce((n, x) => n + x.qty, 0) >=
            t.qty,
          t.day + " 可卖数量不足，新买批次下一交易日解锁。",
        );
        let left = t.qty,
          cost = 0;
        for (const lot of lots) {
          if (!available(lot,t.day) || !left) continue;
          const q = Math.min(left, lot.qty);
          cost += q * lot.unit;
          lot.qty -= q;
          left -= q;
        }
        const proceeds = round(t.price * t.qty - t.fee);
        cash = round(cash + proceeds);
        realized += proceeds - cost;
      }
    }
    return {
      cash,receivable,
      realized: round(realized),
      holdings: Object.entries(positions)
        .map(([code, lots]) => {
          const qty = lots.reduce((s, r) => s + r.qty, 0),
            sellable = lots
              .filter((r) => available(r,asof))
              .reduce((s, r) => s + r.qty, 0);
          return {
            code,
            qty,
            sellable,
            locked: qty - sellable,
            cost: lots.reduce((s, r) => s + r.unit * r.qty, 0),
            lots,
          };
        })
        .filter((h) => h.qty > 0),
    };
  }
  const watchReasons=["B1","B2","B3","单针","红砖","DD","行业强势","其他"];
  function calendarDay(day) {
    if(!dayOK(day))return false;
    const value=day.slice(0,4)+"-"+day.slice(4,6)+"-"+day.slice(6);
    const time=Date.parse(value+"T00:00:00Z");
    return Number.isFinite(time) && new Date(time).toISOString().slice(0,10)===value;
  }
  function validateBook(b) {
    need(
      b &&
        ["plans", "trades", "notes", "watch", "experiments"].every((k) =>
          Array.isArray(b[k]),
        ),
      "账本文件结构有误。",
    );
    ledger(b);
    for (const p of b.plans) {
      need(
        typeof p.id === "string" &&
          dayOK(p.day) &&
          stockOK(p.code) &&
          typeof p.reason === "string" &&
          ["观察", "拟参与", "放弃"].includes(p.action),
        "预案格式有误。",
      );
      if (p.action === "拟参与")
        need(
          p.max > p.stop &&
            p.stop > 0 &&
            p.budget > 0 &&
            Number.isInteger(p.life) &&
            p.life >= 1,
          "预案价位、有效期或预算有误。",
        );
    }
    need(
      b.watch.every(stockOK) &&
        b.notes.every((n) => typeof n.text === "string" && dayOK(n.day)),
      "观察记录格式有误。",
    );
    if(b.watchInfo!==undefined) {
      need(b.watchInfo && typeof b.watchInfo==="object" && !Array.isArray(b.watchInfo),"关注资料格式有误。");
      for(const [code,r] of Object.entries(b.watchInfo))
        need(stockOK(code) && r && calendarDay(r.since) && Array.isArray(r.reasons) &&
          r.reasons.every(x=>watchReasons.includes(x)) && typeof r.note==="string" &&
          (r.reasons.length || r.note.trim()),"关注日期或原因有误。");
    }
    return b;
  }
  // Each callback supplies a one-session change on the same trading calendar.
  function coMovement(first, last, parent, child) {
    let n = 0,
      upUp = 0,
      upDown = 0,
      downUp = 0,
      downDown = 0,
      flat = 0;
    let meanX = 0,
      meanY = 0,
      xx = 0,
      yy = 0,
      xy = 0;
    for (let i = first; i <= last; i++) {
      const x = parent(i),
        y = child(i);
      if (!number(x) || !number(y)) continue;
      if (x === 0 || y === 0) flat++;
      else if (x > 0 && y > 0) upUp++;
      else if (x > 0) upDown++;
      else if (y > 0) downUp++;
      else downDown++;
      n++;
      const dx = x - meanX,
        dy = y - meanY;
      meanX += dx / n;
      meanY += dy / n;
      xx += dx * (x - meanX);
      yy += dy * (y - meanY);
      xy += dx * (y - meanY);
    }
    const directional = n - flat;
    return {
      n,
      flat,
      upUp,
      upDown,
      downUp,
      downDown,
      same: directional ? ((upUp + downDown) / directional) * 100 : null,
      r: n >= 10 && xx > 0 && yy > 0 ? Math.max(-1, Math.min(1, xy / Math.sqrt(xx * yy))) : null,
    };
  }
  function shiftTrend(tr, offset) {
    const shift = i => i == null ? null : i-offset;
    const point = p => p && {...p, pos:p.pos-offset, confirmed:p.confirmed-offset};
    return {...tr, mark:shift(tr.mark), turn:shift(tr.turn), occ:shift(tr.occ),
      swings:tr.swings.map(point), ...(tr.pivot ? {pivot:point(tr.pivot)} : {})};
  }
  function trend(series, col, seed, offset = 0) {
    const out = [];
    const initial = seed && shiftTrend(seed, offset);
    let bull = initial?.bull ?? null, mark = initial?.mark ?? null, prevRet = initial?.prevRet ?? null,
      ema = initial?.ema ?? null, white = initial?.white ?? null, nState = initial?.n ?? 0,
      turn = initial?.turn ?? null, occ = initial?.occ ?? null;
    const piv = initial?.swings || [];
    const closeAt = i => i >= 0 ? series[i]?.[col] : seed?.closes.at(i);
    for (let t = 0; t < series.length; t++) {
      let pivot = null;
      const close = series[t][col],
        p = closeAt(t - 1),
        ret = pct(close, p);
      if (number(close)) {
        ema = ema === null ? close : ema + ((close - ema) * 2) / 11;
        white = white === null ? ema : white + ((ema - white) * 2) / 11;
        if (ret !== null) {
          const two = ret + (prevRet ?? 0),
            hi = col === 0 ? 6.5 : 5.4,
            lo = col === 0 ? -4.5 : -2.6;
          if ((ret > hi || two > hi) && bull !== true) {
            bull = true;
            mark = t;
          } else if ((ret < lo || two < lo) && bull !== false) {
            bull = false;
            mark = t;
          }
        }
        if (t + (seed?.closes.length || 0) >= 6) {
          const pos = t - 3,
            v = closeAt(pos),
            other = Array.from({length:7}, (_, j) => closeAt(t-6+j))
              .filter((_, j) => j !== 3);
          const type =
            number(v) && other.every(number)
              ? other.every((x) => v > x)
                ? "H"
                : other.every((x) => v < x)
                  ? "L"
                  : ""
              : "";
          if (type) {
            const last = piv.at(-1);
            if (
              last?.type !== type ||
              (type === "H" ? v > last.v : v < last.v)
            ) {
              pivot = { type, v, pos, confirmed: t };
              if (last?.type === type) piv[piv.length - 1] = pivot;
              else piv.push(pivot);
            }
            const a = piv.slice(-4);
            let ns = 0;
            if (a.length === 4) {
              const x = Math.sign(a[2].v - a[0].v),
                y = Math.sign(a[3].v - a[1].v);
              ns = x === y ? x : 0;
            }
            if (ns !== nState) {
              turn = t;
              occ = pos;
              nState = ns;
            }
          }
        }
      }
      out.push({
        bull,
        mark,
        white: number(close) ? white : null,
        slope: number(close) ? pct(white, t >= 3 ? out[t-3]?.white : seed?.whites.at(t-3)) : null,
        n: nState,
        turn,
        occ,
        pivot,
        swings: piv.slice(-4),
        ret,
      });
      prevRet = ret;
    }
    return out;
  }
  function flowWindow(rows, t) {
    const range = rows.slice(Math.max(0, t - 4), t + 1),
      complete =
        range.length === 5 &&
        range.every((r) => number(r[2]) && r[3] > 0 && r[5] === r[3]);
    return {
      complete,
      sum: complete ? range.reduce((a, r) => a + r[2], 0) : null,
      positive: range.filter((r) => number(r[2]) && r[2] > 0).length,
    };
  }
  function gate(market, sector, t, flows) {
    const m = market[t],
      s = sector?.[t];
    let lead = false,
      why;
    if (!s || s.n !== 1) why = "行业尚未确认上升 N";
    else if (m.bull !== true || m.mark === null) why = "市场尚未确认转多";
    else if (s.turn === null || s.turn >= m.mark)
      why = s.turn === m.mark ? "同日确认" : "行业未领先本轮市场";
    else {
      lead = true;
      why = "行业先于市场确认";
    }
    const f = flows ? flowWindow(flows, t) : { complete: false };
    return {
      B: lead,
      C: lead && f.complete && f.positive >= 3 && f.sum > 0,
      bReason: why,
      cReason: !lead
        ? why
        : !f.complete
          ? "五日资金覆盖不完整"
          : f.positive < 3
            ? "五日中净流入不足三日"
            : f.sum <= 0
              ? "五日累计未转正"
              : "资金延续",
    };
  }
  function fillable(q, side) {
    if (!q) return "无有效日线／停牌";
    const limit = side === "buy" ? q.up : q.down;
    if (limit !== null && limit !== undefined) {
      if (side === "buy" ? q.o >= limit - 0.004 : q.o <= limit + 0.004)
        return "开盘触及价格限制";
      return "";
    }
    if (q.h === q.l) return "一字行情，成交性存疑";
    if (
      q.prev &&
      Math.abs(q.o / q.prev - 1) >= 0.047 &&
      (side === "buy"
        ? q.o === q.h && q.o > q.prev
        : q.o === q.l && q.o < q.prev)
    )
      return "缺限价且开盘在极值，保守跳过";
    return "";
  }
  function actionBetween(previous,bar) {
    if (!previous || !bar || previous===bar)return false;
    if (previous.factor>0 && bar.factor>0 && previous.method===bar.method && bar.method!==2)
      return Math.abs(previous.factor/bar.factor-1)>1e-7;
    if(previous.c>0 && bar.prev>0)return Math.abs(previous.c-bar.prev)>0.005;
    return true; // No comparable factor or ex-rights reference for these raw prices.
  }
  function planTiming(plan,days) {
    if(plan.timing==="exercise" || plan.id?.startsWith("exercise-"))return "练习样例";
    if(plan.timing==="retro")return "事后补录";
    const saved=Date.parse(plan.evidence?.time);
    if(!Number.isFinite(saved))return "时点未核验";
    const at=(day,clock)=>Date.parse(day.slice(0,4)+"-"+day.slice(4,6)+"-"+day.slice(6)+"T"+clock+"+08:00");
    if(saved<at(plan.day,"15:00:00"))return "时点未核验";
    const next=days.find(day=>day>plan.day);
    if(next)return saved<at(next,"09:30:00")?"事前预案":"事后补录";
    if(saved<at(plan.day,"23:59:59"))return "事前预案";
    return "时点未核验";
  }
  function researchTrade(get, t, end, hold, fee, slip) {
    const ent = t + 1;
    if (ent > end) return { status: "尚无下一交易日" };
    const first = get(ent),
      why = fillable(first, "buy");
    if (why) return { status: why };
    const entry = first.o * (1 + slip / 10000);
    let worst = 0,previous=first;
    for (let k = ent; k <= end; k++) {
      const bar = get(k);
      if (!bar) continue;
      if (k>ent && actionBetween(previous,bar))
        return { status: "除权或价格口径待确认，待核算", ent, entry };
      previous=bar;
      if (k >= ent + hold && !fillable(bar, "sell")) {
        const exit = bar.o * (1 - slip / 10000);
        return {
          status: "已闭合",
          ent,
          exitDay: k,
          entry,
          exit,
          ret: pct(exit * (1 - fee / 10000), entry * (1 + fee / 10000)),
          mae: worst,
        };
      }

      worst = Math.min(worst, pct(bar.l, entry));
    }
    return { status: "窗口内尚未退出", ent, entry, mae: worst };
  }
  function portfolio(plans, days, get, sector, opts) {
    const minFee=opts.minFee ?? 0, sellTax=opts.sellTax ?? 0;
    const commission=amount=>Math.max(minFee,amount*opts.fee/10000);
    const {
      cash: capital,
      risk,
      industry,
      maxHold,
      single,
      fee,
      slip,
      hold,
    } = opts;
    need(
      capital > 0 &&
        risk > 0 &&
        risk <= 100 &&
        industry > 0 &&
        industry <= 100 &&
        single > 0 &&
        single <= 100 &&
        Number.isInteger(maxHold) &&
        maxHold > 0 &&
        Number.isInteger(hold) &&
        hold > 0 &&
        number(minFee) && minFee>=0 && number(sellTax) && sellTax>=0 &&
        fee >= 0 &&
        slip >= 0,
      "组合参数无效。",
    );
    let cash = capital,
      peak = capital,
      drawdown = 0;
    const open = [],
      events = [],
      curve = [],
      lastPrice = {};
    let pending=null;
    const queue = plans
      .filter((p) => p.action === "拟参与" && (opts.includeRetro || planTiming(p,days)==="事前预案"))
      .map((p) => ({ ...p, t: days.indexOf(p.day) }))
      .filter((p) => p.t >= 0)
      .sort(
        (a, b) =>
          a.t - b.t ||
          (b.priority || 0) - (a.priority || 0) ||
          a.code.localeCompare(b.code) ||
          a.id.localeCompare(b.id),
      );
    for (let t = 0; t < days.length; t++) {
      const affected=open.find(lot=>actionBetween(lot.lastBar,get(lot.code,t)));
      if(affected){
        pending={day:days[t],id:affected.id,code:affected.code,status:"除权或价格口径待确认，组合暂停核算"};
        events.push(pending);
        break;
      }
      const val = (lot, field) =>
        get(lot.code, t)?.[field] ?? lastPrice[lot.code] ?? lot.entry;
      for (let i = open.length - 1; i >= 0; i--) {
        const lot = open[i],
          q = get(lot.code, t);
        if (!lot.intent || lot.buy >= t) continue;
        const why = fillable(q, "sell");
        if (why) {
          events.push({
            day: days[t],
            code: lot.code,
            id: lot.id,
            status: "退出顺延 · " + why,
          });
          continue;
        }
        const price = q.o * (1 - slip / 10000);
        const amount=price*lot.qty;
        cash += amount-commission(amount)-amount*sellTax/10000;
        events.push({
          day: days[t],
          code: lot.code,
          id: lot.id,
          status: "模拟卖出 · " + lot.intent,
          qty: lot.qty,
          price,
          side: "sell",
        });
        open.splice(i, 1);
      }
      for (const p of queue) {
        if (p.done || t <= p.t || t > p.t + p.life) continue;
        const q = get(p.code, t);
        let why = fillable(q, "buy");
        const previous=p.previous || (p.evidence?.c ? p.evidence : get(p.code,p.t));
        if(q)p.previous=q;
        if(q && actionBetween(previous,q)){p.done=true;events.push({day:days[t],id:p.id,code:p.code,status:"预案价位跨除权，需重新确认"});continue;}
        if (why && t < p.t + p.life) {
          events.push({
            day: days[t],
            id: p.id,
            code: p.code,
            status: "顺延 · " + why,
          });
          continue;
        }
        p.done = true;
        const price = q ? q.o * (1 + slip / 10000) : 0;
        if (!why && price > p.max) why = "超过最高接受价";
        if (!why && price <= p.stop) why = "开盘已失效";
        if (!why && open.some((l) => l.code === p.code))
          why = "已有同票模拟持仓";
        if (!why && open.length >= maxHold) why = "持仓数已满";
        let qty = 0;
        if (!why) {
          const equity =
              cash + open.reduce((s, l) => s + l.qty * val(l, "o"), 0),
            sid = sector(p.code, t),
            used = open
              .filter((l) => sector(l.code, t) === sid)
              .reduce((s, l) => s + l.qty * val(l, "o"), 0);
          const budget = Math.min(p.budget, (equity * risk) / 100);
          const cashRoom = Math.min(cash-minFee,cash / (1 + fee / 10000)),
            sectorRoom = (equity * industry) / 100 - used;
          qty = sizeBuy(
            p.code,
            Math.min(
              budget / (price - p.stop),
              cashRoom / price,
              sectorRoom / price,
              (equity * single) / 100 / price,
            ),
          );
          if (!qty)
            why =
              sectorRoom < price * buyUnit(p.code)
                ? "行业额度不足"
                : cashRoom < price * buyUnit(p.code)
                  ? "现金不足"
                  : "预算或单票额度不足";
        }
        if (why) {
          events.push({ day: days[t], id: p.id, code: p.code, status: why });
          continue;
        }
        cash -= qty*price+commission(qty*price);
        open.push({
          id: p.id,
          code: p.code,
          entry: price,
          lastBar:q,
          qty,
          buy: t,
          stop: p.stop,
          hold: p.hold || hold,
          intent: null,
        });
        events.push({
          day: days[t],
          code: p.code,
          id: p.id,
          status: "模拟买入",
          price,
          qty,
          side: "buy",
        });
      }
      const exposure = {};
      for (const lot of open) {
        const q = get(lot.code, t);
        if (q) {lastPrice[lot.code] = q.c;lot.lastBar=q;}
        if (!lot.intent && q && q.c < lot.stop) lot.intent = "收盘失效";
        if (!lot.intent && t - lot.buy + 1 >= lot.hold)
          lot.intent = "持有期到期";
        const s = sector(lot.code, t) || "未映射";
        exposure[s] = (exposure[s] || 0) + lot.qty * val(lot, "c");
      }
      const equity = cash + Object.values(exposure).reduce((s, n) => s + n, 0);
      peak = Math.max(peak, equity);
      drawdown = Math.min(drawdown, pct(equity, peak));
      curve.push({
        day: days[t],
        equity: round(equity),
        cash: round(cash),
        locked: open.filter((l) => l.buy === t).reduce((s, l) => s + l.qty, 0),
        largest: Math.max(0, ...Object.values(exposure)) / equity,
      });
    }
    return { curve, events, drawdown, open, pending };
  }
  root.TradeDomain = {
    bits,
    rules,
    blank,
    number,
    pct,
    round,
    dayOK,
    stockOK,
    ledger,
    validateBook,
    watchReasons,calendarDay,
    trend, shiftTrend,
    coMovement,
    flowWindow,
    gate,
    fillable,
    planTiming,actionBetween,researchTrade,
    portfolio,
    sizeBuy,
  };
  if (typeof module !== "undefined") module.exports = root.TradeDomain;
})(globalThis);
