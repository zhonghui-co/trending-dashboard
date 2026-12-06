const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const TradeDomain = require("../assets/domain.js");

const source = fs.readFileSync(require.resolve("../assets/app.js"), "utf8");
function chartContext(bindings) {
  const context = vm.createContext({TradeDomain, ...bindings});
  vm.runInContext(source, context);
  return context;
}

test("归档前复权图仅使用同口径的预计算均线、KDJ 和 MACD", () => {
  const days = ["20250102", "20250103"];
  const quotes = days.map(() => ({o:10,h:10,l:10,c:10,method:1,factor:2,
    ma10:88,k:99,d:98,j:101,dif:7,dea:6,hist:2}));
  const archive = new Map(days.map(day => [day,{o:20,h:20,l:20,c:20,factor:2}]));
  const base = {kind:"归档前复权",scale:0.5};
  const ctx = chartContext({days, quotes, archive, base});
  const averages = vm.runInContext("stockAverages(i=>quotes[i],days,0,1,archive,base)",ctx);
  assert.equal(averages.get(1).ma10,null);
  const study = vm.runInContext("scanTechnical(days,i=>quotes[i],base,archive)[1]",ctx);
  assert.deepEqual([study.k,study.d,study.j,study.dif,study.dea,study.hist],[50,50,50,0,0,0]);
  assert.equal(study.exact,false);
  const exact = vm.runInContext("scanTechnical(days,i=>quotes[i],{factor:2},archive)[1]",ctx);
  assert.deepEqual([exact.k,exact.d,exact.j,exact.dif,exact.dea,exact.hist],[99,98,101,7,6,2]);
});

test("复盘快照缺基准时读取本机前复权，平移保持复盘日基准", async () => {
  const days=["20250102","20250103"];
  const quotes=days.map((day,i)=>({day,o:10+i,h:10+i,l:10+i,c:10+i,method:0}));
  const urls=[];
  const ctx=chartContext({TCatalog:{days},frozenRevision:null,location:{protocol:"http:",hostname:"127.0.0.1"},
    Market:{quote:(_,i)=>quotes[i],stock:()=>["X","示例"]},
    fetch:async url=>{
      urls.push(url);
      const query=new URL(url,"http://127.0.0.1").searchParams;
      const rows=quotes.filter(row=>row.day>=query.get("start") && row.day<=query.get("asof"));
      return {ok:true,json:async()=>({anchor:{day:days[1],archive_scale:0.5},
        rows:rows.map(row=>({...row,o:2*row.o,h:2*row.h,l:2*row.l,c:2*row.c}))})};
    }});
  const nodes=new Map();
  ctx.document={getElementById(id){if(!nodes.has(id))nodes.set(id,{});return nodes.get(id);}};
  const result=await vm.runInContext(`(async()=>{
    store={personal:D.blank()};Object.assign(memo,{page:"market",compareStock:"X",t:1});
    const state=rotationPlotState={focus:"sector",model:{dates:TCatalog.days,market:[],rows:[],benchRows:[],offset:0,t:1},
      plot:{start:0,count:2,w:300,left:25,right:280,step:120}};
    await renderStockPanel(state);
    const closes=state.stockChart.points.map(p=>p.bar?.[3]);
    state.model.t=0;state.plot.count=1;
    await renderStockPanel(state);
    return [...closes,state.stockChart.points[0].bar?.[3]];
  })()`,ctx);
  assert.deepEqual(Array.from(result),[10,11,10]);
  assert.equal(urls.filter(url=>url.includes("basis=qfq")).length,1);
  assert.match(nodes.get("stockReadout").innerHTML,/基准 2025-01-03/);
});
