const { test } = require("node:test");
const assert = require("node:assert/strict");
const D = require("../assets/domain.js");
const code = "000001.SZ",
  days = [
    "20261030",
    "20261102",
    "20261103",
    "20261104",
    "20261105",
    "20261106",
  ];
function trade(id, i, side, qty, price, fee = 0) {
  return { id, day: days[i], code, side, qty, price, fee };
}
const quote = (price, close = price) => ({
  o: price,
  c: close,
  l: Math.min(price, close) - 0.1,
  h: Math.max(price, close) + 0.1,
  up: null,
  down: null,
  prev: price,
  factor: 1,
});
const plan = (id, code) => ({
  id,
  code,
  day: days[0],
  action: "拟参与",
  priority: 0,
  max: 20.3,
  stop: 19.4,
  budget: 300,
  life: 1,
  reason: "测试原始预案",
  method: "B1",
  evidence:{time:"2026-10-30T08:30:00Z"},
});
const opts = {
  cash: 30000,
  risk: 2,
  single: 100,
  industry: 100,
  maxHold: 2,
  fee: 0,
  slip: 0,
  hold: 5,
};
test("周五旧仓与周一新增按批次解锁、部分卖出与超卖", () => {
  const b = D.blank();
  b.trades.push(
    trade("a", 0, "buy", 300, 20),
    trade("b", 1, "buy", 200, 19),
    trade("c", 1, "sell", 100, 21),
  );
  const snap = D.ledger(b, days[1]);
  assert.deepEqual(
    [snap.holdings[0].qty, snap.holdings[0].sellable, snap.holdings[0].locked],
    [400, 200, 200],
  );
  assert.equal(snap.realized, 100);
  assert.equal(D.ledger(b, days[2]).holdings[0].sellable, 400);
  b.trades.push(trade("d", 1, "sell", 201, 21));
  assert.throws(() => D.ledger(b), /可卖数量不足/);
});
test("持仓服务拒绝财务异常并可从完整备份恢复", () => {
  const b = D.blank();
  b.trades = [trade("same", 1, "buy", 100, 20, 5)];
  assert.deepEqual(D.validateBook(JSON.parse(JSON.stringify(b))), b);
  b.trades.push(trade("same", 1, "buy", 100, 20));
  assert.throws(() => D.validateBook(b), /重复/);
  b.trades = [trade("bad", 1, "buy", 100000, 20)];
  assert.throws(() => D.validateBook(b), /现金不足/);
});
test("收盘失效，隔日跳空退出，风险预算 300 实亏 450", () => {
  const qs = [quote(20), quote(20, 19.3), quote(19.1)];
  const r = D.portfolio(
    [plan("1", code)],
    days.slice(0, 3),
    (_, t) => qs[t],
    () => "银行",
    opts,
  );
  assert.deepEqual(
    r.events.map((e) => [e.side, e.qty]),
    [
      ["buy", 500],
      ["sell", 500],
    ],
  );
  assert.equal(r.curve[1].locked, 500);
  assert.equal(r.curve[2].equity, 29550);
});
test("超价取消、开盘限价、停牌退出意向顺延", () => {
  const p = plan("p", code);
  const r = D.portfolio(
    [p],
    days,
    (_, t) => [quote(20), quote(21.2)][t],
    () => "银行",
    opts,
  );
  assert.match(r.events[0].status, /超过/);
  const qs = [
    quote(20),
    quote(20, 19),
    null,
    { ...quote(18), down: 18 },
    quote(17),
  ];
  const s = D.portfolio(
    [p],
    days.slice(0, 5),
    (_, t) => qs[t],
    () => "银行",
    opts,
  );
  assert.equal(s.events.at(-1).day, days[4]);
  assert.equal(s.events.filter((e) => e.status.includes("顺延")).length, 2);
  assert.equal(s.curve[2].equity, s.curve[1].equity);
});
test("三选二按优先级及代码排序，输入倒序仍一致", () => {
  const plans = [
    plan("c", "600000.SH"),
    plan("b", "000002.SZ"),
    plan("a", code),
  ];
  const run = (ps) =>
    D.portfolio(
      ps,
      days,
      () => quote(20),
      () => "银行",
      opts,
    );
  const result = run(plans);
  assert.deepEqual(result, run(plans.reverse()));
  assert.equal(result.events.filter((e) => e.side === "buy").length, 2);
  assert.ok(result.events.some((e) => e.status === "持仓数已满"));
});
test("限价、确认日、留出边界均不借用未来", () => {
  const qs = [quote(20), quote(20), quote(19), null, quote(21)];
  assert.equal(
    D.researchTrade((t) => qs[t], 0, 2, 2, 0, 0).status,
    "窗口内尚未退出",
  );
  assert.equal(D.researchTrade((t) => qs[t], 0, 4, 2, 0, 0).exitDay, 4);
  const seq = [
      10, 12, 14, 16, 13, 12, 11, 9, 10, 12, 14, 18, 17, 16, 15, 12, 14, 16, 18,
      20, 18, 17, 16, 14, 15, 16, 17,
    ],
    rows = seq.map((x) => [x]);
  const all = D.trend(rows, 0);
  for (let t = 0; t < seq.length; t++)
    assert.deepEqual(D.trend(rows.slice(0, t + 1), 0).at(-1), all[t]);
  assert.ok(all.some((x) => x.n === 1));
  for (let t = 0; t < all.length; t++)
    if (all[t].turn === t) assert.equal(t - all[t].occ, 3);
});
test("缺失五日资金不能伪装为零净额，贡献分母为零另列", () => {
  const r = Array.from({ length: 5 }, () => [0, 0, 2, 5, 3, 5]);
  assert.deepEqual(D.flowWindow(r, 4), {
    complete: true,
    sum: 10,
    positive: 5,
  });
  r[0][5] = 4;
  assert.equal(D.flowWindow(r, 4).sum, null);
});

test("10送10除权日先中止组合，挂起的退出单不会按半价成交", () => {
  const bars=days.map(()=>quote(20));
  bars[2]= {...quote(10),factor:2};
  const replay=D.portfolio([plan("p",code)],days,(_,t)=>bars[t],()=>"行业",{...opts,hold:1});
  assert.equal(replay.pending.day,days[2]);
  assert.deepEqual(replay.curve.map(v=>v.equity),[30000,30000]);
  assert.equal(replay.events.filter(e=>e.side==="sell").length,0);
  assert.equal(replay.drawdown,0);
  assert.match(D.researchTrade(t=>bars[t],0,5,1,0,0).status,/待核算/);
  assert.equal(D.actionBetween({c:20},{prev:19.99}),true);
  assert.equal(D.actionBetween({c:20},{c:10}),true);
  assert.equal(D.actionBetween({c:20,method:2,factor:1},{prev:20,method:2,factor:1.0001}),false);
});

test("分批送转与现金红利分别在可卖日和到账日生效", () => {
  const book=D.blank();
  book.capital=10000;
  book.trades=[trade("one",0,"buy",100,20),trade("two",1,"buy",100,22)];
  book.corporateActions=[{id:"div",code,lot:"one",day:days[2],shares:100,sellFrom:days[4],cash:30,payDay:days[3]}];
  let at=D.ledger(book,days[2]);
  assert.deepEqual([at.cash,at.receivable,at.holdings[0].qty,at.holdings[0].sellable,at.holdings[0].cost],[5800,30,300,200,4200]);
  assert.equal(D.ledger(book,days[3]).cash,5830);
  book.trades.push(trade("exit",3,"sell",300,11));
  assert.throws(()=>D.validateBook(book),/可卖数量不足/);
  book.trades.at(-1).day=days[4];
  at=D.ledger(book,days[4]);
  assert.deepEqual([at.cash,at.receivable,at.realized,at.holdings.length],[9130,0,-870,0]);
  book.corporateActions.push({...book.corporateActions[0],id:"again"});
  assert.throws(()=>D.validateBook(book),/已有公司行为/);
});

test("保存时点采用上海收盘及下一交易日开盘，默认排除补录与练习",()=>{
  const base=plan("p",code);
  const dated=time=>({...base,evidence:{time}});
  assert.equal(D.planTiming(dated("2026-11-01T10:00:00Z"),days),"事前预案");
  assert.equal(D.planTiming(dated("2026-11-02T01:30:00Z"),days),"事后补录");
  const get=()=>quote(20), retro={...base,timing:"retro"};
  assert.equal(D.portfolio([retro],days,get,()=>"A",opts).events.length,0);
  assert.ok(D.portfolio([retro],days,get,()=>"A",{...opts,includeRetro:true}).events.some(e=>e.side==="buy"));
});

test("现金上限计入最低佣金，卖出单列印花税",()=>{
  const p={...plan("fees",code),budget:10000};
  const run=cash=>D.portfolio([p],days,()=>quote(20),()=>"A",{...opts,cash,hold:1,fee:1,minFee:5,sellTax:5,risk:100});
  assert.equal(run(2000).events[0].status,"现金不足");
  assert.equal(run(2005).curve.at(-1).equity,1994);
});
