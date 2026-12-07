/* Integration against real on-disk market artifacts; no browser profile or credentials. */
const { test } = require("node:test"),
  assert = require("node:assert/strict");
const fs = require("node:fs"),
  path = require("node:path"),
  vm = require("node:vm");
const base = path.resolve(__dirname, "..");
const fixture = process.env.ZH_REVIEW_FIXTURE || "20261103-8f7feca6";
const fixtureRoot = process.env.ZH_FIXTURE_ROOT || base;
test("固定历史样本、页面生成、预案留存、研究和组合贯通", {skip:!fs.existsSync(path.join(fixtureRoot,"data","releases",fixture,"catalog.js"))}, async () => {
  const nodes = new Map(),
    saved = new Map(),
    scripts = new Set();
  const element = (id) => {
    if (!nodes.has(id))
      nodes.set(id, {
        id,
        innerHTML: "",
        textContent: "",
        hidden: true,
        open: false,
        style: {},
        addEventListener() {},
        setAttribute(key, value) { this[key] = value; },
        focus() { ctx.document.activeElement=this; },
        showModal() {
          this.open = true;
        },
        close() {
          this.open = false;
        },
      });
    return nodes.get(id);
  };
  const ctx = vm.createContext({
    console,
    structuredClone,
    URLSearchParams,
    Uint8Array,
    Int32Array,
    Int16Array,
    Uint16Array,
    atob,
    Date,
    Number,
    Set,
    Map,
    Object,
    Math,
    setTimeout: () => 0,
    clearTimeout() {},
    location: { search: "", protocol: "file:" },
    crypto: require("node:crypto").webcrypto,
    localStorage: {
      getItem: (k) => saved.get(k) ?? null,
      setItem: (k, v) => saved.set(k, v),
      removeItem: (k) => saved.delete(k),
    },
    document: {
      getElementById: element,
      createElement: () => ({}),
      addEventListener() {},
      head: {
        appendChild(el) {
          assert.match(el.src, /^data\/releases\/[\w-]+\/[\w]+\.js$/);
          scripts.add(el.src);
          vm.runInContext(
            fs.readFileSync(path.join(fixtureRoot, el.src), "utf8"),
            ctx,
          );
          el.onload();
        },
      },
    },
  });
  ctx.window = ctx;
  ctx.addEventListener = () => {};
  const evaluate = (src) => vm.runInContext(src, ctx);
  // An already running local server only exposes the original frontend script paths.
  const legacyPaths = new Set(["assets/domain.js", "data/current.js", "assets/data.js", "assets/app.js"]);
  const html = fs.readFileSync(path.join(base, "index.html"), "utf8");
  for (const [, file] of html.matchAll(/<script\b[^>]*\bsrc="([^"]+)"[^>]*>/g)) {
    assert.ok(legacyPaths.has(file), "旧服务无法提供 " + file);
    evaluate(file==="data/current.js" ? "window.TRelease="+JSON.stringify(fixture) : fs.readFileSync(path.join(base, file), "utf8"));
  }
  assert.equal(evaluate("typeof globalThis.Rotation"), "undefined");
  await new Promise(setImmediate);
  assert.equal(element("shell").hidden, false, element("fatal").textContent);
  const final = evaluate("TCatalog.days.length-1");
  assert.ok(final >= 349);
  assert.equal(element("view")["aria-labelledby"],"tab-home");
  assert.equal(element("replayMenu").hidden,true);
  assert.match(element("homeTapes").innerHTML,/量能活跃市值/);
  assert.match(element("homeTapes").innerHTML,/活筹活跃市值/);
  assert.match(element("homeRanks").innerHTML,/价格超沪深300/);
  assert.match(element("homeRankBasis").textContent,/此快照无价格对照/);
  await evaluate('change(b=>{delete b.watchInfo;b.watch=["600825.SH"];});act("tab","watchlist")');
  assert.equal(element("view")["aria-labelledby"],"tab-watchlist");
  assert.match(element("watchRows").innerHTML,/600825.SH/);
  assert.match(element("watchRows").innerHTML,/待补录/);
  assert.equal(evaluate("book().watchInfo"),undefined);
  await new Promise(setImmediate);
  assert.equal(evaluate("scanState.code"),"600825.SH");
  assert.equal(element("dialog").open,false);
  assert.match(element("watchRecord").innerHTML,/待补录/);
  assert.match(element("scanPrice").innerHTML,/data-stock-line/);
  assert.doesNotMatch(element("scanGraph").innerHTML,/data-act="stock"/);
  for(const text of ["新传","XHCM","６００８２５","sh600825"]) {
    element("watchQuery").oninput({target:{value:text}});
    assert.match(element("watchMatches").innerHTML,/新华传媒/);
    assert.match(element("watchRows").innerHTML,/600825.SH/);
  }
  assert.equal(evaluate('Market.searchSecurities("PFYH",today())[0].code'),"600000.SH");
  element("watchQuery").oninput({target:{value:""}});
  ctx.FormData=class {
    constructor(target){this.fields=target;}
    get(key){return this.fields[key] ?? null;}
    getAll(key){return this.fields[key] || [];}
  };
  const submitWatch=(since,reason,note)=>element("watchForm").onsubmit({preventDefault(){},currentTarget:{since,reason,note}});
  await evaluate('act("watch","600825.SH")');
  assert.match(element("watchRecord").innerHTML,/id="watchForm"/);
  assert.equal(element("dialog").open,false);
  submitWatch("2026-09-21",["B1","单针"],"量缩回踩");
  assert.equal(evaluate('readStore().personal.watchInfo["600825.SH"].since'),"20260921");
  assert.equal(evaluate('readStore().personal.watch.join(",")'),"600825.SH");
  assert.match(element("watchRows").innerHTML,/量缩回踩/);
  assert.equal(evaluate("book().watchInfo['600825.SH'].reasons.join('、')"),"B1、单针");
  await evaluate('act("watchPreview","000001.SZ")');
  assert.match(element("watchRecord").innerHTML,/加入关注/);
  assert.equal(evaluate("scanState.code"),"000001.SZ");
  submitWatch("2026-09-22",[],"");
  assert.match(element("watchError").textContent,/关注原因/);
  assert.equal(evaluate("book().watch.length"),1);
  submitWatch("2026-09-22",[],"历史平台观察");
  assert.equal(evaluate("readStore().personal.watchInfo['000001.SZ'].reasons[0]"),"其他");
  await evaluate('act("watchStock","600825.SH")');
  assert.match(element("watchRecord").innerHTML,/量缩回踩/);
  assert.equal(evaluate("scanState.code"),"600825.SH");
  const watchRowsPane=element("watchRows");
  watchRowsPane.scrollTop=42;
  watchRowsPane.onkeydown({key:"ArrowUp",target:{closest:()=>({dataset:{val:"600825.SH"}})},preventDefault(){},stopPropagation(){}});
  await new Promise(setImmediate);
  assert.match(element("watchRecord").innerHTML,/历史平台观察/);
  assert.equal(evaluate("scanState.code"),"000001.SZ");
  assert.equal(watchRowsPane.scrollTop,42);
  assert.equal(ctx.document.activeElement.id,"watchRow-000001.SZ");
  assert.equal(element("dialog").open,false);
  element("watchReasonFilter").onchange({target:{value:"单针"}});
  assert.doesNotMatch(element("watchRows").innerHTML,/000001.SZ/);
  assert.equal(evaluate("watchView.code"),"600825.SH");
  assert.match(element("watchRecord").innerHTML,/单针/);
  await evaluate('act("booktype","practice")');
  assert.equal(evaluate("book().watch.length"),0);
  await evaluate('act("booktype","personal");act("watch","600825.SH")');
  element("watchRemove").onclick();
  assert.equal(evaluate("book().watch.includes('600825.SH')"),false);
  assert.equal(evaluate("book().watchInfo['600825.SH']"),undefined);
  await evaluate('act("watch","000001.SZ")');element("watchRemove").onclick();
  await evaluate('memo.watchFilter="";act("tab","home")');await new Promise(setImmediate);
  const homeCount=Number(element("homeScans").innerHTML.match(/data-val="wide"[^>]*>[^]*?<b>(\d+) 只/)[1]);
  await evaluate('memo.scope="old";memo.search="old";memo.scanCap=true;act("homeRule","wide")');
  await new Promise(setImmediate);
  assert.equal(evaluate("scanCodes.length"),homeCount);
  element("day").onchange({target:{value:final-7}});
  assert.match(element("asofDate").textContent,/回看中/);
  await evaluate('act("tab","market")');
  assert.equal(evaluate("memo.t"),final-7);
  await evaluate('act("tab","book")');
  assert.equal(evaluate("memo.t"),final);
  element("day").onchange({target:{value:final-6}});
  await evaluate('act("tab","home")');
  await new Promise(setImmediate);
  assert.equal(evaluate("memo.t"),final);
  const choices=[...element("homeRanks").innerHTML.matchAll(/data-act="homeSector" data-val="([^"]+)"/g)];
  assert.ok(choices.length>2);
  await evaluate('act("homeSector",'+JSON.stringify(choices[1][1])+')');
  await new Promise(setImmediate);
  assert.equal(evaluate("memo.sector"),choices[1][1]);
  // Restore the default review setup for the interaction cases below.
  await evaluate('memo.level="L2";memo.sector="";memo.sort="alpha";memo.industryValue="alpha";firstReview=true;industryChosen=false;render()');
  await new Promise(setImmediate);
  assert.match(element("view").innerHTML,/行业轮动/);
  assert.match(element("nav").innerHTML, /id="tab-market"[^>]*aria-selected="true"/);
  assert.equal(element("view")["aria-labelledby"], "tab-market");
  const review = element("view").innerHTML;
  const industryColumn = review.indexOf('class="panel industry-picker"');
  const memberColumn = review.indexOf('class="link-picker"');
  const chartColumn = review.indexOf('class="market-analysis"');
  const sidebar = review.indexOf('class="market-sidebar"');
  assert.ok(sidebar >= 0 && sidebar < industryColumn && industryColumn < memberColumn && memberColumn < chartColumn);
  assert.match(review, /id="linkBody"><\/div><\/aside><\/div><div class="market-analysis"/);
  assert.doesNotMatch(review,/日线明细|市场资金与宽度|转折记录/);
  // Replacing the review DOM initially hides the stock pane. Its return shrinks the main plot.
  const mainPlot = element("rotDrawing"), stockPanel = element("stockCompare");
  let heightWithStock = 235, notifyResize;
  Object.defineProperty(mainPlot,"clientHeight",{
    configurable:true, get:() => stockPanel.hidden ? 563 : heightWithStock,
  });
  Object.assign(mainPlot,{clientWidth:914,isConnected:true});
  ctx.ResizeObserver = class {
    constructor(callback) { notifyResize = callback; }
    observe() {}
    disconnect() {}
  };
  const originalWindow = element("rotRange").textContent;
  assert.equal(evaluate("memo.sort"), "alpha");
  assert.equal(evaluate("linksOrder"),"alpha");
  assert.match(review,/data-act="industrySort" data-val="alpha"/);
  assert.equal(evaluate('compareValue(null,0,1,"a","b")'),1);
  assert.equal(evaluate('compareValue(-3,-1,1,"a","b")'),-2);
  await evaluate('act("industrySort","alpha")');
  assert.equal(evaluate("memo.sortDir"),1);
  await evaluate('act("industrySort","alpha")');
  assert.equal(evaluate("memo.sortDir"),-1);
  element("sort").onchange({target:{value:"riseThenRelative5"}});
  const edgeCases = evaluate(`[
    {s:'A',tr:{n:0},relative5:100}, {s:'B',tr:{n:1},relative5:null},
    {s:'C',tr:{n:1},relative5:-2}, {s:'D',tr:{n:-1},relative5:null},
    {s:'E',tr:{n:1},relative5:0}, {s:'F',tr:{n:-1},relative5:100}
  ].sort(compareIndustries).map(x=>x.s).join('')`);
  assert.equal(edgeCases, "ECBAFD");
  function checkMarketBackground() {
    const bands = id => Array.from(element(id).innerHTML.matchAll(
      /<rect data-regime="(bull|bear)" x="([^"]+)" y="[^"]+" width="([^"]+)"/g
    ), m => m.slice(1));
    const market = bands("rotCanvas");
    assert.ok(market.length);
    assert.deepEqual(bands("stockCanvas"), market);
  }
  for (const level of ["L1","L3","L2"]) {
    stockPanel.hidden = true;
    await evaluate("act('level'," + JSON.stringify(level) + ")");
    await new Promise(setImmediate);
    notifyResize();
    assert.equal(stockPanel.hidden,false);
    assert.ok(evaluate(`rankedIndustries.every((b,i,list) => {
      if (!i) return true;
      const a = list[i-1];
      return (a.tr.n === 1) === (b.tr.n === 1)
        ? (a.relative5 ?? -Infinity) >= (b.relative5 ?? -Infinity)
        : a.tr.n === 1;
    })`));
    checkMarketBackground();
    assert.match(element("rotCanvas").innerHTML,/viewBox="0 0 914 235"/);
    assert.equal(element("rotRange").textContent,originalWindow);
  }
  heightWithStock = 300;
  notifyResize();
  assert.match(element("rotCanvas").innerHTML,/viewBox="0 0 914 300"/);
  delete mainPlot.clientHeight;
  delete mainPlot.clientWidth;
  delete ctx.ResizeObserver;
  await evaluate('act("unfocus","")');
  await new Promise(setImmediate);
  function hoverAt(index) {
    const drawing = element("rotDrawing"), tip = element("rotHover");
    const width = 1000, height = 355;
    drawing.getBoundingClientRect = () => ({left:0, top:0, width, height});
    tip.offsetWidth = 103;
    tip.offsetHeight = 37;
    const x = evaluate("rotationPlotState.plot.left + (" + index + " - rotationPlotState.plot.start + 0.5) * rotationPlotState.plot.step");
    drawing.onpointermove({clientX:x, clientY:height-2});
    assert.equal(tip.hidden, false);
    assert.equal(element("rotHoverDay").textContent, evaluate("date(rotationPlotState.model.dates[" + index + "])"));
    const ret = evaluate("rotationPlotState.model.trends[" + index + "].ret");
    const percent = ret === null ? "—" : (ret > 0 ? "+" : "") + ret.toFixed(2) + "%";
    assert.equal(element("rotHoverReturn").textContent, percent);
    assert.ok(element("rotReadout").textContent.includes("日涨跌 " + percent));
    assert.ok(parseFloat(tip.style.left) + tip.offsetWidth <= width);
    assert.ok(parseFloat(tip.style.top) + tip.offsetHeight <= height);
    drawing.onpointerleave();
    assert.equal(tip.hidden, true);
    assert.equal(element("rotCross").visibility, "hidden");
  }
  hoverAt(evaluate("rotationPlotState.model.t"));
  // Exercise the public controls against the active release, including pre-snapshot years.
  const windowDates = () => [element("chartFrom").value,element("chartTo").value];
  const resetWindow = () => evaluate("rotationPlotState.setRange(rotationPlotState.model.limit-99,rotationPlotState.model.limit)");
  const withHistory = evaluate('!!TCatalog.chartHistory');
  assert.equal(evaluate("rotationPlotState.plot.count"),100);
  assert.doesNotMatch(review,/id="rotN"|id="rotCompare"|data-act="fullRange"|data-act="recentRange"/);
  if (withHistory) {
    const years = () => Array.from(evaluate("new Set(rotationPlotState.model.dates.map(d=>d.slice(0,4)))"));
    const latest = years();
    assert.equal(latest.length,3);
    assert.equal(element("chartFrom").min.slice(0,4), latest[0]);
    if (evaluate("!!TCatalog.chartHistory.pages")) {
      const recent = evaluate("TCatalog.chartHistory.pages.ALL");
      for (const [year,part] of Object.entries(recent))
        assert.equal([...scripts].some(f=>f.endsWith("/s"+part+".js")), latest.includes(year));
    }
    await evaluate('rotationKey({key:"PageUp",preventDefault(){}})');
    const prior = windowDates(), startSvg=element("rotCanvas").innerHTML;
    const edge=evaluate("rotationPlotState.model.t");
    evaluate("rotationPlotState.setRange(0,rotationPlotState.model.t)");
    const right=windowDates()[1], size=evaluate("rotationPlotState.plot.count");
    await evaluate('rotationKey({key:"ArrowDown",preventDefault(){}})');
    assert.equal(windowDates()[1],right);
    assert.ok(evaluate("rotationPlotState.plot.count")>size);
    await evaluate("memo.historyBatches=1;memo.window=100;bindRotation(memo.sector || 'ALL')");
    evaluate("rotationPlotState.setRange("+Math.max(0,edge-99)+","+edge+")");
    await element("loadOlder").onclick();
    assert.deepEqual(windowDates(),prior);
    assert.equal(years().length,6);
    assert.equal(element("rotCanvas").innerHTML,startSvg);
    while (!element("loadOlder").hidden) await element("loadOlder").onclick();
    assert.equal(element("chartFrom").min,evaluate('date(Market.chartDays()[0])'));
    evaluate("rotationPlotState.setRange(0,rotationPlotState.model.limit)");
    hoverAt(0);
    assert.ok(element("rotHoverMarket").textContent.includes("全市场大单 —"));
    const start = evaluate("date(Market.chartDays()[101])");
    const end = evaluate("date(Market.chartDays()[243])");
    element("chartFrom").onchange({target:{value:start}});
    element("chartTo").onchange({target:{value:end}});
    assert.equal(evaluate("rotationPlotState.plot.count"),143);
    assert.equal(evaluate("memo.t"),final);
    await evaluate('act("focus","801010.SI")');
    await new Promise(setImmediate);
    await evaluate('act("col","1")');
    hoverAt(evaluate("rotationPlotState.model.t-1"));
    assert.deepEqual(windowDates(),[start,end]);
    await evaluate('act("rotDay","0")');
    await new Promise(setImmediate);
    assert.equal(element("chartTo").max,evaluate('date(TCatalog.days[0])'));
    await evaluate('act("rotDay",String(TCatalog.days.length-1))');
    await evaluate('act("unfocus","")');
    await evaluate('act("col","0")');
    await new Promise(setImmediate);
    resetWindow();
  }
  const historyDays = evaluate("rotationPlotState.model.dates.length");
  const marks = evaluate(
    'Market.trend("ALL",0).flatMap((r,i)=>r.mark===i&&i>memo.t-memo.window ? [(r.bull?"转多 ":"转空 ")+date(TCatalog.days[i]).slice(5)] : [])',
  );
  for (const mark of marks)
    assert.ok(element("rotCanvas").innerHTML.includes(mark));
  // A sector switch must not rebuild the picker or reset the user's review context.
  const workspace = element("view").innerHTML;
  assert.match(workspace, /id="industryList"/);
  element("industryList").scrollTop = 620;
  await evaluate('act("focus","801010.SI")');
  assert.match(element("marketChart").innerHTML, /全市场 · 活跃市值走势/);
  assert.match(element("marketChart").innerHTML, /跌日超额/);
  assert.equal(element("view").innerHTML, workspace);
  assert.equal(element("industryList").scrollTop, 620);
  await evaluate('act("unfocus","")');
  element("industryNext").onclick();
  assert.equal(evaluate("memo.sector"), evaluate("rankedIndustries[0].s"));
  assert.equal(element("industryPrev").disabled, true);
  element("industryNext").onclick();
  assert.equal(evaluate("memo.sector"), evaluate("rankedIndustries[1].s"));
  element("industryPrev").onclick();
  assert.equal(evaluate("memo.sector"), evaluate("rankedIndustries[0].s"));
  assert.equal(evaluate("memo.t"), final);
  assert.equal(evaluate("memo.window"), 100);
  element("sort").onchange({target:{value:"down"}});
  assert.equal(element("industryList").scrollTop, 0);
  const downs = Array.from(evaluate('rankedIndustries.map(x => industryMetric(x)).filter(Number.isFinite)'));
  assert.deepEqual(downs, downs.slice().sort((a,b) => b-a));
  const retained = evaluate("memo.sector");
  element("indSearch").value = "无匹配行业";
  element("industrySearchForm").onsubmit({preventDefault(){}});
  assert.equal(evaluate("memo.sector"), retained);
  assert.equal(element("industryNext").disabled, true);
  assert.match(element("view").innerHTML, /没有符合条件的行业/);
  element("indSearch").value = "";
  element("industrySearchForm").onsubmit({preventDefault(){}});
  await evaluate('act("focus","801010.SI")');
  assert.equal(evaluate("rotationPlotState.model.sectorOverlay"),true);
  assert.match(element("rotCanvas").innerHTML,/data-series="sector-close"/);
  await evaluate('rotationKey({key:"ArrowUp",preventDefault(){}})');
  assert.equal(evaluate("memo.window"), 66);
  await evaluate('rotationKey({key:"ArrowLeft",preventDefault(){}})');
  assert.equal(evaluate("memo.t"), final);
  assert.equal(evaluate("rotationPlotState.model.t"), historyDays - 2);
  await evaluate(
    'rotationKey({key:"ArrowLeft",target:{closest(){return {}}},preventDefault(){throw Error("输入框被劫持")}})',
  );
  assert.equal(evaluate("memo.t"), final);
  assert.equal(evaluate("rotationPlotState.model.t"), historyDays - 2);
  await evaluate('rotationKey({key:"End",preventDefault(){}})');
  await evaluate('act("col","1")');
  assert.ok(
    element("rotReadout").textContent.startsWith(evaluate("date(today())")),
  );
  await evaluate('act("col","0")');
  await evaluate('act("unfocus","")');
  await evaluate('act("focus","801010.SI")');
  await new Promise(setImmediate);
  assert.match(element("linkBody").innerHTML, /股价等权/);
  assert.match(element("linkBody").innerHTML, /相关 r/);
  assert.match(element("linkBody").innerHTML, /data-act="compareStock"/);
  assert.match(element("linkBody").innerHTML,/市值.亿/);
  const one=evaluate("rotationPlotState.linkResults[1].st[0]");
  await evaluate("act('compareStock',"+JSON.stringify(one)+")");
  assert.equal(evaluate("rotationPlotState.stockChart.code"),one);
  assert.equal(element("dialog").open,false);
  assert.match(element("stockCanvas").innerHTML,/B3 候选/);
  assert.match(element("stockCanvas").innerHTML,/首红/);
  assert.match(element("stockCanvas").innerHTML,/data-stock-line="white"/);
  assert.match(element("stockCanvas").innerHTML,/data-stock-line="yellow"/);
  element("stockOverlay").onchange({target:{value:"ma"}});
  for(const n of [10,20,40,60]) assert.ok(element("stockCanvas").innerHTML.includes('data-stock-line="ma'+n+'"'));
  assert.doesNotMatch(element("stockCanvas").innerHTML,/data-stock-line="white"/);
  assert.equal(evaluate('localStorage.getItem("zhixing.stock-overlay")'),"ma");
  hoverAt(evaluate("rotationPlotState.model.t-1"));
  assert.match(element("stockHover").textContent,/MA40 [\d.]+/);
  element("stockOverlay").onchange({target:{value:"trend"}});
  assert.equal(evaluate("rotationPlotState.stockChart.points.length"),evaluate("rotationPlotState.plot.count"));
  hoverAt(evaluate("rotationPlotState.model.t-1"));
  assert.match(element("stockHover").textContent,/单针/);
  assert.match(element("stockHover").textContent,/白线 [\d.]+　黄线 [\d.]+/);
  assert.match(element("rotHoverMarket").textContent,/市场上涨 \/ 有效/);
  assert.doesNotMatch(element("view").innerHTML,/id="stockBasis"/);
  checkMarketBackground();
  assert.match(element("stockReadout").innerHTML,/前复权 · 基准 \d{4}-\d{2}-\d{2}/);
  const trendFixture = evaluate(`(() => {
    const dates = ["20200102","20200103","20200106","20200107"];
    const quote = { o:10,h:11,l:9,c:10,w:12,y:8,method:1 };
    const history = new Map([[dates[0],quote],[dates[2],{...quote,y:null}],[dates[3],quote]]);
    const prices = new Map(dates.map((d,i) => [d,{factor:i===3?2:1,o:20,h:22,l:18,c:20}]));
    const state = {model:{dates,t:3,offset:4},plot:{start:0,count:4,w:400,left:40,step:80}};
    const chart = () => stockPanelChart(state,"fixture",history,prices,frontBase(history.get(dates[3]),dates[3],prices));
    const factor = chart();
    state.model.t=2; state.plot.count=3;
    const panned=chart();
    state.model.t=3; state.plot.count=4;
    for (const r of prices.values()) r.factor = null;
    history.set(dates[3],{...quote,method:2});
    const archived = chart();
    return JSON.stringify({panned:panned.points.map(p=>p.bar?.[3]??null),factor:factor.points.map(p=>[p.w,p.y]),archived:archived.points.map(p=>[p.w,p.y]),svg:factor.svg});
  })()`);
  const trend = JSON.parse(trendFixture);
  assert.deepEqual(trend.panned,[5,null,5]);
  assert.deepEqual(trend.factor, [[6,4],[null,null],[6,null],[12,8]]);
  assert.deepEqual(trend.archived, [[null,null],[null,null],[null,null],[12,8]]);
  const adjusted = evaluate(`(() => {
    const quotes = [{o:11.6,h:11.6,l:11.6,c:11.6,method:1,factor:139.008}, {o:11.3,h:11.3,l:11.3,c:11.3,method:1,factor:142.0699}];
    const anchor=frontBase(quotes[1],"20260924");
    return [frontBar(quotes[0],"20260923",null,anchor)[3],
      frontBar(quotes[1],"20260924",null,anchor)[3],
      frontBar({...quotes[0],factor:null},"20260923",null,anchor),
      frontBar(quotes[0],"20260923",null,null)];
  })()`);
  assert.equal(adjusted[0].toFixed(2),"11.35");
  assert.equal(adjusted[1].toFixed(2),"11.30");
  assert.equal(adjusted[2],null);
  assert.equal(adjusted[3],null);
  assert.equal(trend.svg.match(/data-stock-line="white" d="([^"]+)"/)[1].split("M").length-1, 2);
  await evaluate('act("memberSort","cap")');
  assert.equal(evaluate("linksDir"),-1);
  await evaluate('act("memberSort","cap")');
  assert.equal(evaluate("linksDir"),1);
  await new Promise(setImmediate);
  assert.equal(evaluate("memo.compareStock"),one);
  await evaluate('act("linkMode","pairs")');
  assert.match(element("linkBody").innerHTML,/上↑下↓/);
  // Candidate depends only on the previous B2 candle and the current smaller positive body.
  assert.equal(evaluate('stockSignals({o:100,c:101},{o:10,c:10.5,flags:64,y:10})[2]'),true);
  assert.equal(evaluate('stockSignals({o:100,c:106},{o:10,c:10.5,flags:64,y:10})[2]'),false);
  assert.equal(evaluate('stockSignals({o:100,c:101},null)[2]'),null);
  assert.deepEqual(Array.from(evaluate('stockSignals({o:8,c:8.1,y:7,j:8,flags:330,short:10,long:75,brick:3},{o:8,c:8.5,y:7,flags:64,brick:2})')),[true,true,true,true,true,true]);
  assert.deepEqual(Array.from(evaluate('stockSignals(null,null)')),[null,null,null,null,null,null]);
  if (evaluate("!!TCatalog.chartHistory")) {
    await evaluate('rotationKey({key:"Home",preventDefault(){}})');
    assert.match(element("linkBody").innerHTML,/历史成分配对自/);
    assert.match(element("stockReadout").innerHTML,/需本机历史库/);
  }
  resetWindow();
  await new Promise(setImmediate);
  await evaluate('act("unfocus","")');
  await evaluate('act("sector","801010.SI")');
  assert.match(element("dialogBody").innerHTML, /原版贡献比/);
  await evaluate('act("tab","scan")');
  await new Promise(setImmediate);
  assert.match(element("scanRows").innerHTML, /通过/);
  const scanLayout=element("view").innerHTML;
  assert.ok(scanLayout.indexOf('id="scanRows"')<scanLayout.indexOf('id="scanGraph"'));
  const candidates=evaluate("scanCodes.length");
  assert.ok(candidates>40);
  const list=element("scanRows").innerHTML;
  assert.equal((list.match(/data-act="scanStock"/g)||[]).length,candidates);
  assert.doesNotMatch(list,/上一页|下一页/);
  assert.match(list,/市值\(亿\)/);
  const finalRow=evaluate("scanCodes[scanCodes.length-1]");
  const cap=evaluate("fmt(Market.quote(scanCodes[scanCodes.length-1],memo.t).cap)");
  assert.ok(list.slice(list.indexOf('id="scanRow-'+finalRow+'"')).includes('title="'+cap+' 亿元"'));
  for (const study of ["volume","kdj","macd","needle","brick"])
    assert.match(element("scanPlot-"+study).innerHTML,/role="img"/);
  for (const [plot,keys] of [["kdj",["k","d","j"]],["macd",["dif","dea"]],["needle",["short","long"]]]) {
    for (const k of keys)
      assert.ok(element("scanPlot-"+plot).innerHTML.includes('data-stock-line="'+k+'"'),plot+" "+k);
  }
  assert.match(element("scanPlot-volume").innerHTML,/data-bar="volume"/);
  assert.match(element("scanValue-volume").textContent,/手$/);
  const end=evaluate("scanState.end");
  for(const id of ["volume","kdj","macd","needle","brick"]){
    element("scanPanel-"+id).ondblclick();
    assert.equal(evaluate("memo.scanFocus"),id);
    assert.ok(["volume","kdj","macd","needle","brick"].every(other=>element("scanPanel-"+other).hidden===(other!==id)));
    assert.equal(evaluate("scanState.end"),end);
    element("scanPanel-"+id).ondblclick();
    assert.equal(evaluate("memo.scanFocus"),"");
  }
  element("scanPanel-volume").ondblclick();
  await evaluate("selectScanStock(scanCodes[scanCodes.length-1])");
  assert.ok(evaluate("scanState.code===scanCodes[scanCodes.length-1]"));
  assert.equal(element("scanPanel-kdj").hidden,true);
  element("scanPanel-volume").ondblclick();
  assert.match(element("scanPlot-macd").innerHTML,/data-bar="macd"/);
  assert.match(element("scanPlot-brick").innerHTML,/data-bar="brick"/);
  assert.match(element("scanPrice").innerHTML,/data-stock-line="white"/);
  element("scanOverlay").onchange({target:{value:"ma"}});
  for(const n of [10,20,40,60])assert.ok(element("scanPrice").innerHTML.includes('data-stock-line="ma'+n+'"'));
  element("scanOverlay").onchange({target:{value:"trend"}});
  const span=evaluate("scanState.span");
  await element("scanCharts").onkeydown({key:"ArrowDown",preventDefault(){},stopPropagation(){}});
  assert.ok(evaluate("scanState.plot.count")>span);
  await evaluate("selectScanStock(scanCodes[1])");
  assert.ok(evaluate("scanState.code===scanCodes[1] && memo.scanStock===scanCodes[1]"));
  assert.equal(evaluate('["ST交昂","*ST皇庭","ST*样本","ＳＴ示例","S*ST样本","XD*ST示例"].every(Market.riskName)'),true);
  assert.equal(evaluate('Market.riskName("华星科技")'),false);
  assert.equal(evaluate('scanCodes.some(c=>Market.riskName(Market.screenName(Market.stock(c),today())))'),false);
  const nameHistory=evaluate(`(() => {
    const before=window.TScreenNames;
    window.TScreenNames={A:[["20200101","20200131","正常名"],["20200201","20200229","*ST样本"],["20200301","99991231","摘帽名"]]};
    try {return ["20200131","20200201","20200229","20200301"].map(d=>Market.screenName(["A","摘帽名"],d)).join("/");}
    finally {window.TScreenNames=before;}
  })()`);
  assert.equal(nameHistory,"正常名/*ST样本/*ST样本/摘帽名");
  const board=element("scanCharts"), tBefore=evaluate("scanState.t");
  const right=evaluate("scanState.end"), step=evaluate("scanState.plot.step");
  for(const target of ["scanPrice","scanPlot-volume","scanPlot-kdj","scanPlot-macd","scanPlot-needle","scanPlot-brick"]){
    const surface=element(target);
    board.onpointerdown({button:0,pointerId:7,clientX:160,target:surface});
    board.onpointermove({pointerId:7,clientX:160+Math.max(8,5*step),target:surface});
    assert.ok(evaluate("scanState.t")<tBefore);
    board.onpointermove({pointerId:7,clientX:160,target:surface});
    board.onpointerup({pointerId:7});
    assert.equal(evaluate("scanState.end"),right);
  }
  element("scanBasis").onchange({target:{value:"1"}});
  assert.equal(evaluate("memo.col"),1);
  assert.equal(evaluate("scanState.end"),right);
  assert.equal(evaluate("scanState.market[scanState.t]?.bull"),evaluate('scanRegimes(scanState).get(scanState.end)?.bull'));
  element("scanBasis").onchange({target:{value:"0"}});
  element("scanCap").onchange({target:{checked:true}});
  await new Promise(setImmediate);
  assert.ok(evaluate('scanCodes.length>0 && scanCodes.every(c=>Market.quote(c,memo.t).cap>=100)'));
  for(const level of ["L1","L2","L3"]){
    element("scanGroup").onchange({target:{value:level}});
    await new Promise(setImmediate);
    assert.match(element("scanRows").innerHTML,/class="scan-group-name"/);
    assert.equal(evaluate(`(() => {const seq=scanCodes.map(c=>Market.sector(c,memo.t,memo.scanGroup)).filter((s,i,a)=>!i || s!==a[i-1]);return seq.length===new Set(seq).size;})()`),true);
  }
  element("scanCap").onchange({target:{checked:false}});
  await new Promise(setImmediate);
  element("scanGroup").onchange({target:{value:"code"}});
  await new Promise(setImmediate);
  const testStudy=(id,rows)=>evaluate('scanStudyPlot(scanStudies.find(s=>s.id==="'+id+'"),'+JSON.stringify(rows)+',{w:160,left:20,right:140,step:40})');
  const volumeOnly=evaluate('scanTechnical(["20200102"],()=>({vol:120.75,o:10,c:9}),null,null)[0]');
  assert.equal(volumeOnly.volume,120.75);assert.equal(volumeOnly.up,false);
  assert.ok(testStudy("volume",[null,volumeOnly,{volume:0,up:true}]).includes('fill="var(--down)"'));
  assert.match(testStudy("volume",[null,{volume:null,up:null}]),/缺少指标数据/);
  assert.doesNotMatch(testStudy("volume",[{volume:0,up:null}]),/缺少指标数据|data-bar="volume"/);
  const bricks=testStudy("brick",[{brick:2,previousBrick:2},{brick:5,previousBrick:2},{brick:3,previousBrick:5}]);
  assert.equal((bricks.match(/data-bar="brick"/g)||[]).length,2);
  assert.match(bricks,/fill="var\(--up\)"/);assert.match(bricks,/fill="var\(--down\)"/);
  const threshold=testStudy("needle",[{short:20,long:60},{short:20,long:59.9},{short:null,long:95}]);
  assert.equal((threshold.match(/data-bar="needle"/g)||[]).length,1);
  const flat=evaluate(`scanTechnical(["20200102","20200103"],()=>({o:10,h:10,l:10,c:10,factor:1,method:1}),{day:"20200103",kind:"因子前复权",factor:1},null)[1]`);
  assert.deepEqual([flat.k,flat.d,flat.j,flat.hist],[50,50,50,0]);
  await evaluate('memo.search="没有这种股票";scanPage()');
  await new Promise(setImmediate);
  assert.match(element("scanRows").innerHTML,/通过 0 只/);
  assert.match(element("scanGraph").innerHTML,/没有可对照/);
  await evaluate('memo.search=""');
  await evaluate('act("booktype","practice")');
  await evaluate('act("tab","book")');
  await evaluate('act("ledgerTab","trades")');
  assert.match(element("view").innerHTML, /<th>关联预案<\/th>/);
  assert.doesNotMatch(element("view").innerHTML, /<th>今日可卖<\/th>/);
  await evaluate("example()");
  assert.equal(evaluate("book().plans.length"), 3);
  assert.equal(evaluate("store.personal.plans.length"), 0);
  await evaluate('act("tab","portfolio")');
  await evaluate(
    "runSim({includeRetro:1,cash:30000,risk:1,single:50,industry:100,maxHold:2,fee:5,slip:2,hold:5})",
  );
  assert.ok(evaluate("memo.sim.events.length") >= 3);
  assert.match(element("simResult").innerHTML, /执行归因/);
  await evaluate('act("tab","study")');
  await evaluate(
    'runStudy({from:memo.t-9,to:memo.t,split:memo.t-3,hold:2,fee:5,slip:2,rule:"wide"})',
  );
  assert.ok(evaluate("memo.study.rows.length") > 10);
  assert.match(element("studyResult").innerHTML, /A 中未通过 B/);
  const counts = evaluate(
    '({date:today(),stocks:TCatalog.stocks.length,research:memo.study.rows.length,completed:memo.study.rows.filter(r=>r.status==="已闭合").length,simulation:memo.sim.events.length})',
  );
  await evaluate('act("expSave","")');
  assert.equal(evaluate("readStore().practice.experiments.length"), 1);
  assert.equal(
    evaluate(
      "D.validateBook(JSON.parse(JSON.stringify(store.practice))).plans.length",
    ),
    3,
  );
  assert.ok([...scripts].every((s) => s.startsWith("data/releases/")));
  // Two confirmed suspensions in the published 600825.SH tape. All stock plots
  // must refer to the same actual session, including during cross-chart hover.
  if(evaluate('TCatalog.days.includes("20260904") && TCatalog.days.includes("20261016")')) {
    const code="600825.SH";
    await evaluate('Market.loadStock("600825.SH")');
    await evaluate('scanCodes=["600825.SH"]; scanState=null; selectScanStock("600825.SH")');
    await evaluate('scanState.pending');
    assert.equal(evaluate("scanState.plot.count"),100);
    for(const [before,after,skipped] of [["20260904","20260921",10],["20261012","20261016",3]]) {
      const i=evaluate('scanState.days.indexOf("'+after+'")');
      assert.equal(evaluate("scanState.days["+(i-1)+"]"),before);
      assert.equal(evaluate("scanState.gaps["+i+"]"),skipped);
      assert.ok(evaluate("scanState.tech["+i+"].volume>0 && scanState.days.length===scanState.market.length"));
      await evaluate("scanReadout(scanState,"+i+")");
      assert.ok(element("scanDay").textContent.includes(skipped+" 个市场交易日无个股日线"));
    }
    const detail=evaluate('candles("600825.SH",TCatalog.days.indexOf("20261016"))');
    assert.equal((detail.match(/<g><title>/g)||[]).length,60);
    assert.ok(detail.includes("2026-10-16") && detail.includes("此前 3 个市场交易日"));
    await evaluate('memo.sector=Market.sector("600825.SH",memo.t,memo.level);act("tab","market")');
    await new Promise(setImmediate);
    await evaluate('selectCompareStock("600825.SH")');
    assert.equal(evaluate("memo.compareStock"),code);
    element("reviewStockAxis").onchange({target:{value:"stock"}});
    const resume=evaluate('rotationPlotState.model.dates.indexOf("20261016")');
    const slot=evaluate("reviewStockSlot(rotationPlotState,"+resume+")");
    assert.ok(slot>0);
    assert.equal(evaluate("rotationPlotState.stockChart.gaps["+slot+"]"),3);
    assert.equal(evaluate("reviewStockSlot(rotationPlotState,"+(resume-1)+")"),-1);
    const sd=element("stockDrawing");
    sd.getBoundingClientRect=()=>({left:0,top:0,width:1000,height:300});
    const xx=evaluate("(rotationPlotState.plot.left+("+slot+"+.5)*rotationPlotState.plot.step*rotationPlotState.plot.count/rotationPlotState.stockChart.points.length)*1000/rotationPlotState.plot.w");
    sd.onpointermove({currentTarget:sd,clientX:xx,clientY:20});
    assert.equal(element("rotHoverDay").textContent,"2026-10-16");
    assert.match(element("stockHover").textContent,/此前 3 个市场交易日/);
    element("reviewStockAxis").onchange({target:{value:"market"}});
    assert.equal(evaluate("rotationPlotState.stockChart.points.length"),evaluate("rotationPlotState.plot.count"));
  }
  assert.equal(evaluate(`(() => {
    const q={o:10,h:10,l:10,c:10,factor:null};
    const s=stockSessions(["a","b","c"],i=>[q,null,q][i],2);
    return s.days.join(",")==="a,c" && s.gaps[1]===1 && !frontBar(s.rows[1],"c",null,{factor:1});
  })()`),true);
  console.log("真实快照验收", counts);
});
