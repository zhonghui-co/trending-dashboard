const { test } = require("node:test");
const assert = require("node:assert/strict");
const D = require("../assets/domain.js");
const R = require("../assets/app.js");
function row(c, flow = null) {
  return [
    c,
    2 * c,
    flow,
    10,
    5,
    flow === null ? 0 : 10,
    1,
    10,
    c - 1,
    c + 2,
    c - 2,
    2 * c - 1,
    2 * c + 2,
    2 * c - 2,
  ];
}
function model(closes, t) {
  const rows = closes.map((c) => row(c)),
    tr = D.trend(rows, 0);
  return {
    rows,
    benchRows: rows,
    trends: tr,
    market: tr,
    dates: rows.map((_, i) => "202601" + String(i + 1).padStart(2, "0")),
    t,
    span: 20,
    col: 0,
    benchCol: 1,
    compare: true,
    mode: "k",
    showN: true,
  };
}
test("两种口径各读取自己的 OHLC，缺失价不会生成 K 线", () => {
  const r = row(100);
  assert.deepEqual(R.candle(r, 1), {
    o: 199,
    h: 202,
    l: 198,
    c: 200,
    full: true,
  });
  assert.equal(R.candle(r.slice(0, 8), 0).full, false);
  const m = model([100, 108, 100], 2);
  m.rows[0] = m.rows[0].slice(0, 8);
  const plot = R.draw(m, 550);
  assert.equal(plot.closeOnly, 1);
  assert.equal(plot.events.filter((e) => e.text.startsWith("市场")).length, 2);
  assert.match(plot.svg, /转多 01-02/);
  assert.match(plot.svg, /转空 01-03/);
  assert.doesNotMatch(plot.svg, /大单净额|窗口内无资金数据/);
  assert.equal(plot.anchor, 0);
});
test("四个拐点抬高才确认上升 N，历史切片和全量回放当日一致", () => {
  const close = [
    10, 11, 12, 16, 12, 11, 10, 8, 11, 12, 13, 18, 15, 14, 13, 10, 13, 14, 15,
    25, 24, 23, 22,
  ];
  const m = model(close, 17),
    today = R.draw(m, 600);
  assert.equal(m.trends[17].swings.length, 3);
  assert.ok(!today.events.some((e) => e.text === "上升 N"));
  m.t = 18;
  assert.deepEqual(
    m.trends[18].swings.map((p) => [p.pos, p.confirmed]),
    [
      [3, 6],
      [7, 10],
      [11, 14],
      [15, 18],
    ],
  );
  assert.equal(m.trends[18].n, 1);
  assert.deepEqual(
    R.draw(m, 600).events.find((e) => e.text === "上升 N"),
    { i: 18, text: "上升 N", at: 15 },
  );
  assert.deepEqual(R.draw(m, 600), R.draw(model(close.slice(0, 19), 18), 600));
});
test("五日相对强弱与涨跌日超额独立，按有效配对交易日计算", () => {
  assert.equal(R.strength(-2, -4).label, "下跌抗跌");
  assert.equal(R.strength(1, 3).label, "上涨落后");
  assert.equal(R.strength(null, 3).rel, null);
  const t = (xs) => xs.map((ret) => ({ ret }));
  const a = t([null, 4, -5, 6, 3, 100]),
    b = t([1, 2, -3, 0, 1, -9]);
  assert.deepEqual(R.participation(a, b, 4), {
    up: 2,
    down: -2,
    upDays: 2,
    downDays: 1,
  });
  assert.equal(R.participation(a, b, 0).up, null);
});
test("键盘缩放到任意日数，平移及翻页不越界", () => {
  assert.deepEqual(R.navigate("ArrowUp", 99, 60, 350), { t: 99, span: 40 });
  assert.deepEqual(R.navigate("ArrowDown", 99, 60, 350), { t: 99, span: 90 });
  assert.deepEqual(R.navigate("PageUp", 26, 20, 350), { t: 19, span: 20 });
  assert.deepEqual(R.navigate("ArrowRight", 349, 20, 350), {
    t: 349,
    span: 20,
  });
  assert.deepEqual(R.navigate("ArrowDown", 2345, 350, 4086), { t: 2345, span: 525 });
  assert.deepEqual(R.navigate("Home", 4085, 525, 4086), { t: 524, span: 525 });
  assert.deepEqual(R.navigate("ArrowUp", 0, 1, 4086), { t: 0, span: 1 });
  assert.equal(R.navigate("x", 9, 20, 350), null);
});

test("联动按交易日配对，区分涨跌方向、超额与相关", () => {
  const x = [-2, -1, 0, 1, 2, -3, 3, -1, 1, 2, 4, null, 99];
  const sample = (ys, first=0, last=11) => D.coMovement(first, last, i=>x[i], i=>ys[i]);
  const up = sample(x.map(v => v === null ? null : 2 * v));
  assert.equal(up.r, 1);
  assert.deepEqual([up.upUp, up.downDown, up.flat, up.same, up.n], [6, 4, 1, 100, 11]);
  const inverse = sample(x.map(v => v === null ? null : -v));
  assert.equal(inverse.r, -1);
  assert.deepEqual([inverse.upDown, inverse.downUp, inverse.same], [6, 4, 0]);
  assert.equal(sample(x.map(()=>7)).r, null);
  assert.equal(sample(x, 1, 7).r, null);
  const missing = sample(x.map((v,i)=>i===3 ? null : v));
  assert.equal(missing.n, 10);
  const positiveWhileOpposite = sample(x.map(v=>v===null?null:v+10));
  assert.equal(positiveWhileOpposite.r, 1);
  assert.ok(positiveWhileOpposite.downUp > 0);
});
