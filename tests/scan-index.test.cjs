const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.resolve(__dirname, "..");
const loader = fs.readFileSync(path.join(root, "assets/data.js"), "utf8");
function market(read) {
  const requests = [];
  const ctx = vm.createContext({
    location: {search:""}, URLSearchParams, Uint8Array, Uint16Array, Int32Array, atob,
    document: {createElement: () => ({}), head: {appendChild(tag) {
      requests.push(tag.src);
      const name = tag.src.split("/").pop().split("?")[0];
      const script = read(name);
      if (script == null) { tag.onerror(); return; }
      vm.runInContext(script, ctx); tag.onload();
    }}}
  });
  ctx.window = ctx;
  ctx.TRelease = "20261204-01234567";
  const app = vm.runInContext(loader+"\nMarket",ctx);
  return {app, requests};
}
function fixture() {
  const rows = new Int32Array(25 * 3);
  rows[9] = 2 | 512; rows[25] = 1; rows[25+9] = 128;
  rows[50] = 2; rows[50+9] = 128 | 64;
  const payload = Buffer.from(rows.buffer).toString("base64");
  return {"catalog.js": 'window.TCatalog={days:["A","B","C"],stride:25,stocks:[["X","X",0,[]]]}',
    "s0.js":'window.TradeChunk(0,{"0":"'+payload+'"})'};
}
test("选股索引无法读取时，首页可用，按同一快照重建并区分 DD 与白黄线标记",async () => {
  const files = fixture();
  const {app,requests} = market(n => n==="scanner.js" ? null : files[n] ?? "");
  await app.ready();
  assert.equal(requests.some(u=>u.includes("scanner.js")),false);
  await Promise.all([app.prepareScans(),app.prepareScans()]);
  assert.match(requests.find(u=>u.includes("scanner.js?")),/retry=/);
  assert.equal(requests.filter(u=>u.endsWith("s0.js")).length,1);
  assert.deepEqual(Array.from(app.scan(0)),[0,2]);
  assert.deepEqual(Array.from(app.scan(1)),[]);
  assert.deepEqual(Array.from(app.scan(2)),[0,192]);
});
test("损坏索引以及缺少个股分包时不发布空结果，修复后可在同页重试",async () => {
  const files = fixture();
  let missing = true;
  const {app} = market(n => n==="scanner.js" ? 'window.TScans=["AA==","",""];' :
    n==="s0.js" && missing ? null : files[n] ?? "");
  await app.ready();
  await assert.rejects(app.prepareScans(),/s0\.js/);
  missing = false;
  await app.prepareScans();
  assert.deepEqual(Array.from(app.scan(0)),[0,2]);
});

function chartFixture() {
  const chartHistory = {days:["20220104","20230103"], pages:{ALL:{"2022":118,"2023":119}}};
  const files = {"catalog.js":"window.TCatalog="+JSON.stringify({chartHistory,days:["20240102"],stocks:[]}),
    "ALL.js":"window.TSeries.ALL=[[33]]"};
  for (const [i, close] of [11,22].entries())
    files["s"+(118+i)+".js"]="window.TradeChartPage("+(118+i)+", [[],[["+i+","+close+"]]])";
  return files;
}
test("起始年相同的两个复盘区间各自加载截止年行情",async () => {
  const files = chartFixture();
  const {app} = market(n => files[n] ?? "");
  await app.ready();
  const first = app.chartRange("20221230",1), extended = app.chartRange("20231229",1);
  assert.equal((await app.loadChart("ALL",first)).rows[0][0],11);
  assert.equal(app.chartSource("ALL",extended),null);
  assert.equal((await app.loadChart("ALL",extended)).rows[1][0],22);
});
test("行业分包返回空脚本后可自动重试，也可在修复后同页重新载入",async () => {
  const files = chartFixture();
  let failures = 2;
  const {app,requests} = market(n => n==="s118.js" && failures-- > 0 ? "" : files[n] ?? "");
  await app.ready();
  const range = app.chartRange("20221230",1);
  await assert.rejects(app.loadChart("ALL",range),/s118\.js/);
  assert.equal(requests.filter(u=>u.includes("s118.js")).length,2);
  assert.equal((await app.loadChart("ALL",range)).rows[0][0],11);
});

const current = path.join(root,"data/current.js");
const match = fs.existsSync(current) && fs.readFileSync(current,"utf8").match(/"([\da-f-]+)"/);
test("实盘快照逐日重建结果与发布索引逐字节一致", {skip:!match}, async () => {
  const dir = path.join(root,"data/releases",match[1]);
  const read = name => fs.readFileSync(path.join(dir,name),"utf8");
  const encoded = read("scanner.js").trim();
  assert.ok(encoded.startsWith("window.TScans="));
  const original = JSON.parse(encoded.slice("window.TScans=".length).replace(/;$/,""));
  const {app} = market(n => n==="scanner.js" ? null : read(n));
  await app.ready(); await app.prepareScans();
  for (const [i,expected] of original.entries())
    assert.equal(Buffer.from(app.scan(i).buffer).toString("base64"),expected,"交易日编号 "+i);
});
