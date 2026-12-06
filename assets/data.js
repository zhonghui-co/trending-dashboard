"use strict";
const frozenRevision = new URLSearchParams(location.search).get("version");
if (frozenRevision && /^[0-9]{8}-[a-f0-9]{8}$/.test(frozenRevision))
  window.TRelease = frozenRevision;
window.TSeries = {};
const Market = (() => {
  const fetched = new Map(),
    packs = new Map(),
    seriesCache = new Map(),
    retainedStockPacks = new Set(),
    buffers = new Map();
  const src = () => "data/releases/" + window.TRelease + "/";
  function requestScript(name, retry, registered) {
    return new Promise((resolve, reject) => {
      const tag = document.createElement("script");
      tag.src = src() + name + ".js" + (retry ? "?retry=" + Date.now() : "");
      const failed = () => {
        tag.remove?.();
        reject(Error("无法读取快照 " + window.TRelease + " 的 " + name + ".js"));
      };
      tag.onerror = failed;
      tag.onload = () => registered && !registered() ? failed() : resolve();
      document.head.appendChild(tag);
    });
  }
  function load(name, registered) {
    if (!fetched.has(name)) {
      const request = requestScript(name, false, registered).catch(() => requestScript(name, true, registered)).catch(error => {
        fetched.delete(name);
        throw error;
      });
      fetched.set(name, request);
    }
    return fetched.get(name);
  }
  window.TradeChunk = (id, pack) => packs.set(id, pack);
  const bytes = s => Uint8Array.fromBase64 ? Uint8Array.fromBase64(s)
    : Uint8Array.from(atob(s), v => v.charCodeAt(0));
  let lookup;
  async function ready() {
    if (!window.TRelease)
      throw Error(
        "未找到本地快照。请双击启动工作台，或运行 python3 engine/publish.py。",
      );
    await load("catalog");
    await Promise.all(["ALL", "L1", "L2", "L3"].map(name => load(name)));
    lookup = new Map(TCatalog.stocks.map((r, i) => [r[0], i]));
  }
  const chartCache = new Map();
  const missingChartRow = Object.freeze(Array(14).fill(null));
  let chartCalendar;
  function chartDays() {
    return chartCalendar ||= (TCatalog.chartHistory?.days || []).concat(TCatalog.days);
  }
  const chartPages = new Map(), legacyChunks = new Map();
  window.TradeChartPage = (part, data) => {
    if (!Array.isArray(data?.[0]) || !Array.isArray(data[1])) return;
    chartPages.set(part,data);
    if (chartPages.size > 256) {
      const oldest = chartPages.keys().next().value;
      chartPages.delete(oldest);
      fetched.delete("s"+oldest);
    }
  };
  window.TradeChartChunk = (id, data) => {
    if (!Array.isArray(data)) return;
    legacyChunks.set(id,data);
    if (legacyChunks.size > 12) {
      const oldest = legacyChunks.keys().next().value;
      legacyChunks.delete(oldest);
      fetched.delete("s"+TCatalog.chartHistory.parts[oldest]);
    }
  };
  function chartRange(asof, batches) {
    const days = chartDays(), lastYear = asof.slice(0,4);
    const years = [...new Set(days.map(d => d.slice(0,4)))].filter(y => y <= lastYear);
    const index = Math.max(0, years.length - batches * 3);
    const floor = days.findIndex(d => d.slice(0,4) === years[index]);
    return {floor, years:years.slice(index), more:Math.min(3,index)};
  }
  function yearPages(id, range) {
    const parts = TCatalog.chartHistory?.pages?.[id] || {};
    return range.years.map(year => parts[year]).filter(part => part != null);
  }
  function chartSource(id, range) {
    const key = id + "/" + range.floor + "/" + range.years.at(-1);
    if (chartCache.has(key)) return chartCache.get(key);
    const hist = TCatalog.chartHistory;
    const pages = yearPages(id, range), legacy = hist?.parts?.[id];
    if (pages.some(part => !chartPages.has(part)) || (legacy != null && !legacyChunks.has(id))) return null;
    const start = legacy != null ? 0 : range.floor;
    const prefix = Array(Math.max(0,(hist?.days.length || 0)-start)).fill(missingChartRow);
    const unpack = (packed) => {
      for (const [i,a,b,ao,ah,al,bo,bh,bl] of packed)
        if (i >= start) prefix[i-start] = [a,b,null,null,null,null,null,null,ao,ah,al,bo,bh,bl];
    };
    if (legacy != null) unpack(legacyChunks.get(id));
    for (const part of pages) unpack(chartPages.get(part)[1]);
    const rows = prefix.concat(TSeries[id].slice(Math.max(0,start-(hist?.days.length || 0))));
    const initialPart = hist?.pages?.[id]?.[range.years[0]];
    const seed = initialPart != null ? chartPages.get(initialPart)[0] : [];
    const source = {rows:rows.slice(range.floor-start),trends:[]};
    source.trend = col => (source.trends[col] ||= TradeDomain.trend(rows,col,seed[col],start)
      .slice(range.floor-start));
    // Old frozen releases used a single historical pack. Their indices must also be local to this window.
    if (start !== range.floor) {
      source.trend = col => (source.trends[col] ||= TradeDomain.trend(rows,col)
        .slice(range.floor).map(tr => TradeDomain.shiftTrend(tr,range.floor)));
    }
    if (chartCache.size >= 12) chartCache.delete(chartCache.keys().next().value);
    chartCache.set(key,source);
    return source;
  }
  async function loadChart(id, range) {
    const legacy = TCatalog.chartHistory?.parts?.[id];
    const parts = legacy != null ? [legacy] : yearPages(id, range);
    await Promise.all(parts.map(part => load("s"+part, () =>
      legacy != null ? legacyChunks.has(id) : chartPages.has(part))));
    const result = chartSource(id, range);
    if (!result) throw Error("历史行情分包未载入");
    return result;
  }
  let scanIndex, scanRequest;
  function decodeScans(encoded) {
    if (!Array.isArray(encoded) || encoded.length !== TCatalog.days.length)
      throw Error("选股索引日期数不符");
    return encoded.map(day => {
      if (typeof day !== "string") throw Error("选股索引格式错误");
      const data = bytes(day);
      if (data.length % 4) throw Error("选股索引记录不完整");
      const pairs = new Uint16Array(data.buffer);
      for (let i = 0; i < pairs.length; i += 2)
        if (pairs[i] >= TCatalog.stocks.length) throw Error("选股索引证券编号无效");
      return pairs;
    });
  }
  async function rebuildScans() {
    const result = TCatalog.days.map(() => []);
    const stride = TCatalog.stride || 21;
    const groups = new Map();
    TCatalog.stocks.forEach((stock, index) => {
      const part = stock[2];
      if (!groups.has(part)) groups.set(part, []);
      groups.get(part).push(index);
    });
    for (const [part, indices] of groups) {
      const name = "s" + part;
      await load(name, () => packs.has(part));
      try {
        for (const index of indices) {
          const encoded = packs.get(part)?.[index];
          if (typeof encoded !== "string") throw Error(name + ".js 缺少 " + TCatalog.stocks[index][0]);
          const data = bytes(encoded);
          if (data.length % (stride * 4)) throw Error(name + ".js 的日线记录不完整");
          const rows = new Int32Array(data.buffer);
          for (let pos = 0; pos < rows.length; pos += stride) {
            const day = rows[pos], stored = rows[pos + 9];
            if (day < 0 || day >= result.length) throw Error(name + ".js 的交易日编号无效");
            // Packed quotes add bit 512 for line strength. The published scanner excludes DD-only rows.
            const flags = stored === -2147483648 ? 0 : stored & ~512;
            if (flags & ~128) result[day].push(index, flags);
          }
        }
      } finally {
        if (!retainedStockPacks.has(part)) {
          packs.delete(part);
          fetched.delete(name);
        }
      }
    }
    return result.map(day => Uint16Array.from(day));
  }
  function prepareScans() {
    if (!scanRequest) {
      scanRequest = (async () => {
        try {
          await load("scanner");
          scanIndex = decodeScans(window.TScans);
        } catch {
          scanIndex = await rebuildScans();
        }
      })().catch(error => {
        scanRequest = null;
        throw error;
      });
    }
    return scanRequest;
  }
  function scan(t) {
    return scanIndex[t];
  }
  let namesRequest;
  function prepareNames() {
    // Frozen releases predate the catalogue field and may have an optional local supplement.
    if (!namesRequest) namesRequest=load("s"+(TCatalog.nameHistoryPart || 2147483647)).catch(()=>{
      if(TCatalog.nameHistoryPart){namesRequest=null;throw Error("证券曾用名未载入，请重新读取");}
    });
    return namesRequest;
  }
  function screenName(stock,day){
    const list=window.TScreenNames?.[stock[0]];
    if(list)for(let i=list.length-1;i>=0;i--){
      const [start,end,n]=list[i];
      if(start<=day && day<=end)return n;
    }
    return stock[1];
  }
  const pinyinOrder=new Intl.Collator("zh-CN-u-co-pinyin");
  const initialsCache=new Map();
  const searchText=s=>String(s??"").normalize("NFKC").toUpperCase().replace(/[^\p{L}\p{N}]/gu,"");
  function initials(name) {
    if(initialsCache.has(name))return initialsCache.get(name);
    const alphabet="ABCDEFGHJKLMNOPQRSTWXYZ";
    const words=name.replace(/银行/g,"YH").replace(/重庆/g,"CQ").replace(/厦门/g,"XM")
      .replace(/长(?=江|城|安|春|虹|沙|电|航|汽|盛|盈|信)/g,"C");
    const result=Array.from(words,c=>{
      if(!/\p{Script=Han}/u.test(c))return c;
      // ICU's pinyin index labels give the lower bound of each initial.
      let lo=0,hi=alphabet.length;
      while(lo<hi){
        const mid=(lo+hi)>>1;
        if(pinyinOrder.compare("\uFDD0"+alphabet[mid],c)<=0)lo=mid+1;else hi=mid;
      }
      return alphabet[lo-1]||"";
    }).join("");
    initialsCache.set(name,result);
    return result;
  }
  function termScore(query,value,allowGaps) {
    if(query===value)return 0;
    const offset=value.indexOf(query);
    if(offset>=0)return offset===0?1:2;
    if(allowGaps && query.length>=2) {
      let i=0;
      for(const c of value)if(c===query[i] && ++i===query.length)return 4;
    }
    return Infinity;
  }
  function securityMatcher(query,day) {
    let key=searchText(query);
    key=key.replace(/^(SH|SZ)(\d{6})$/,"$2$1");
    const former=new Map();
    for(const [old,[current,,formerName]] of Object.entries(TCatalog.codeChanges||{})){
      if(!former.has(current))former.set(current,[]);
      former.get(current).push(old,formerName);
    }
    const initialsQuery=/^[A-Z][A-Z0-9]*$/.test(key);
    function score(code,name) {
      if(!key)return Infinity;
      let best=termScore(key,searchText(code),false);
      if(best===0)return best;
      const names=[name,...(former.get(code)||[])];
      for(const [start,,alias] of window.TScreenNames?.[code]||[])
        if(start<=day && !names.includes(alias))names.push(alias);
      for(const n of names){
        const norm=searchText(n);
        best=Math.min(best,termScore(key,norm,true));
        if(initialsQuery)best=Math.min(best,termScore(key,initials(norm),true)+0.25);
      }
      return best;
    }
    return score;
  }
  function searchSecurities(query,day,instruments) {
    if(!searchText(query))return [];
    const score=securityMatcher(query,day);
    const rows=instruments || TCatalog.stocks.map(stock=>({code:stock[0],name:screenName(stock,day)}));
    return rows.map(row=>({row,rank:score(row.code,row.name)})).filter(hit=>Number.isFinite(hit.rank))
      .sort((a,b)=>a.rank-b.rank || a.row.code.localeCompare(b.row.code)).map(hit=>hit.row);
  }
  function riskName(n){
    return /^(?:(?:XD|XR|DR|G))?S?\*?ST/.test(String(n||"").normalize("NFKC").replace(/\s/g,"").toUpperCase());
  }
  async function loadStock(code) {
    const idx = lookup.get(code);
    if (idx === undefined) return;
    const part = TCatalog.stocks[idx][2];
    retainedStockPacks.add(part);
    await load("s" + part, () => packs.has(part));
  }
  function quote(code, t) {
    const idx = lookup.get(code);
    if (idx === undefined) return null;
    if (!buffers.has(idx)) {
      const raw = packs.get(TCatalog.stocks[idx][2])?.[idx];
      if (!raw) return null;
      const b = bytes(raw);
      const a = new Int32Array(b.buffer),
        map = new Int16Array(TCatalog.days.length);
      map.fill(-1);
      const stride = TCatalog.stride || 21;
      for (let i = 0; i < a.length; i += stride) map[a[i]] = i / stride;
      buffers.set(idx, { a, map });
    }
    const { a, map } = buffers.get(idx),
      pos = map[t];
    if (pos === undefined || pos < 0) return null;
    const stride = TCatalog.stride || 21;
    const v = (i, k = 1) =>
      i >= stride || a[pos * stride + i] === -2147483648
        ? null
        : a[pos * stride + i] / k;
    return {
      o: v(1, 100),
      h: v(2, 100),
      l: v(3, 100),
      c: v(4, 100),
      vol: v(5),
      pct: v(6, 100),
      cap: v(7, 100),
      flow: v(8, 10000),
      flags: v(9),
      j: v(10, 100),
      w: v(11, 100),
      y: v(12, 100),
      short: v(13, 100),
      long: v(14, 100),
      brick: v(15, 100),
      vr: v(16, 1000),
      up: v(17, 100),
      down: v(18, 100),
      factor: v(19, 100000),
      prev: v(20, 100),
      chartO: v(21, 10000),
      chartH: v(22, 10000),
      chartL: v(23, 10000),
      method: v(24),
      ma10:v(25,10000), ma20:v(26,10000), ma40:v(27,10000), ma60:v(28,10000),
    };
  }
  function members(stock, day) {
    return [
      ...new Set(
        stock[3].filter((r) => r[1] <= day && day < r[2]).map((r) => r[0]),
      ),
    ];
  }
  function sector(code, t, level = "L2") {
    const s = TCatalog.stocks[lookup.get(code)];
    return s
      ? members(s, TCatalog.days[t]).find(
          (k) => TCatalog.sectors[k]?.level === level,
        )
      : null;
  }
  function trend(s, col) {
    const key = s + col;
    if (!seriesCache.has(key))
      seriesCache.set(key, TradeDomain.trend(TSeries[s], col));
    return seriesCache.get(key);
  }
  function stock(code) {
    return TCatalog.stocks[lookup.get(code)];
  }
  return { ready, chartDays, chartRange, chartSource, loadChart, prepareNames, screenName, riskName, securityMatcher, searchSecurities, prepareScans, scan, loadStock, quote, trend, sector, stock, members };
})();
