"use strict";
const numberFormats = new Map();
function formatNumber(value, digits = 2) {
  if (!Number.isFinite(value)) return "—";
  if (!numberFormats.has(digits)) {
    numberFormats.set(digits, new Intl.NumberFormat("zh-CN", {
      minimumFractionDigits: digits, maximumFractionDigits: digits,
    }));
  }
  return numberFormats.get(digits).format(value);
}
// The local server and offline entry both load this chart with the application.
const rotationChart = (() => {
  const num = Number.isFinite;
  const up = "var(--up)",
    down = "var(--down)",
    neutral = "var(--muted)",
    gold = "var(--gold)";
  const fmt = formatNumber;
  const signed = (v) => (v > 0 ? "+" : "") + fmt(v);
  const day = (s) =>
    s ? s.slice(0, 4) + "-" + s.slice(4, 6) + "-" + s.slice(6) : "—";
  const short = (s) => day(s).slice(5);
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const esc = (s) =>
    String(s).replace(
      /[&<>"]/g,
      (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c],
    );
  function navigate(key, t, span, total) {
    let size = span;
    let end = t;
    switch (key) {
      case "ArrowUp": size = Math.floor(span * 2 / 3); break;
      case "ArrowDown": size = Math.max(span + 1, Math.ceil(span * 1.5)); break;
      case "ArrowLeft": end--; break;
      case "ArrowRight": end++; break;
      case "PageUp": end -= span; break;
      case "PageDown": end += span; break;
      case "Home": end = 0; break;
      case "End": end = total - 1; break;
      default: return null;
    }
    size = clamp(size, 1, total);
    return { t: clamp(end, size - 1, total - 1), span: size };
  }
  function candle(row, col) {
    const i = 8 + 3 * col,
      c = row?.[col],
      o = row?.[i],
      h = row?.[i + 1],
      l = row?.[i + 2];
    if (!num(c) || c <= 0) return { c: null, full: false };
    return {
      o,
      h,
      l,
      c,
      full:
        [o, h, l].every((v) => num(v) && v > 0) &&
        h >= Math.max(o, c) &&
        l <= Math.min(o, c),
    };
  }
  function strength(a, b) {
    if (!num(a) || !num(b)) return { rel: null, label: "样本不足" };
    const rel = Math.round((a - b) * 1e8) / 1e8;
    const label =
      rel === 0
        ? "与市场同步"
        : a > 0
          ? rel > 0
            ? b < 0
              ? "逆势上涨"
              : "上涨领先"
            : "上涨落后"
          : a < 0
            ? rel > 0
              ? "下跌抗跌"
              : b > 0
                ? "逆势下跌"
                : "下跌更弱"
            : rel > 0
              ? "持平偏强"
              : "持平偏弱";
    return { rel, label };
  }
  function structure(tr) {
    if (!tr.swings || tr.swings.length < 4) return "待确认";
    return tr.n === 1 ? "上升 N" : tr.n === -1 ? "下降 N" : "高低点分化";
  }
  function participation(trends, market, t) {
    const rising = { sum: 0, n: 0 },
      falling = { sum: 0, n: 0 };
    for (let i = Math.max(0, t - 19); i <= t; i++) {
      const a = trends[i].ret,
        b = market[i].ret;
      if (!num(a) || !num(b) || b === 0) continue;
      const group = b > 0 ? rising : falling;
      group.sum += a - b;
      group.n++;
    }
    return {
      up: rising.n ? rising.sum / rising.n : null,
      down: falling.n ? falling.sum / falling.n : null,
      upDays: rising.n,
      downDays: falling.n,
    };
  }
  function mini(tr, days) {
    const ps = tr.swings || [];
    if (ps.length < 4) return '<span class="dim">待确认</span>';
    const lo = Math.min(...ps.map((p) => p.v)),
      hi = Math.max(...ps.map((p) => p.v));
    const points = ps.map((p) => [
      3 + (67 * (p.pos - ps[0].pos)) / Math.max(1, ps[3].pos - ps[0].pos),
      24 - (19 * (p.v - lo)) / (hi - lo || 1),
    ]);
    const title = ps
      .map(
        (p) =>
          (p.type === "H" ? "高点 " : "低点 ") +
          day(days[p.pos]) +
          " " +
          fmt(p.v) +
          " 亿，确认 " +
          day(days[p.confirmed]),
      )
      .join(" / ");
    const color = tr.n === 1 ? "var(--up-text)" : tr.n === -1 ? "var(--down-text)" : neutral;
    return (
      '<span class="swing-mini" title="' +
      title +
      '"><svg viewBox="0 0 74 28" aria-hidden="true"><polyline fill="none" stroke="' +
      color +
      '" stroke-width="1.6" points="' +
      points.join(" ") +
      '"/>' +
      points
        .map(
          ([x, y]) =>
            '<circle cx="' +
            x +
            '" cy="' +
            y +
            '" r="2" fill="' +
            color +
            '"/>',
        )
        .join("") +
      "</svg>" +
      structure(tr) +
      "</span>"
    );
  }
  function pivots(asOfTrend) {
    const points = [];
    for (const item of asOfTrend) {
      const p = item.pivot;
      if (!p) continue;
      if (points.at(-1)?.type === p.type) points.pop();
      points.push(p);
    }
    return points;
  }
  const dailyPercent = (ret) => num(ret) ? signed(ret) + "%" : "—";
  function inspect(model, i) {
    const { rows, dates, col, trends, market } = model,
      r = model.sectorOverlay ? model.benchRows[i] : rows[i],
      b = candle(r, col);
    const f = num(r[2]) && r[5] > 0 ? signed(r[2]) + " 亿" : "缺数";
    const x = trends[i],
      regime = market[i].bull;
    return (
      day(dates[i]) +
      "　开 " +
      fmt(b.full ? b.o : null) +
      "　高 " +
      fmt(b.full ? b.h : null) +
      "　低 " +
      fmt(b.full ? b.l : null) +
      "　收 " +
      fmt(b.c) +
      " 亿　日涨跌 " +
      dailyPercent(model.sectorOverlay ? market[i].ret : x.ret) +
      (model.sectorOverlay ? "　｜　板块收 " + fmt(rows[i]?.[col]) + " 亿　日涨跌 " + dailyPercent(x.ret) : "") +
      "　｜　大单 " +
      f +
      (num(r[3]) ? "（" + r[5] + "/" + r[3] + "）" : "") +
      "　｜　市场" +
      (regime === null ? "待确认" : regime ? "多头" : "空头") +
      (market[i].mark === i ? "（当日切换）" : "") +
      " · " +
      structure(x) +
      (x.turn === i ? "（当日确认，折点 " + day(dates[x.occ]) + "）" : "")
    );
  }
  function regimeBackground(market, start, end, left, step, top, bottom) {
    let svg = "";
    for (let i = start; i <= end;) {
      const first = i, bull = market?.[i]?.bull;
      i++;
      while (i <= end && market?.[i]?.bull === bull) i++;
      if (bull == null) continue;
      svg += '<rect data-regime="' + (bull ? 'bull' : 'bear') + '" x="' +
        (left + (first - start) * step) + '" y="' + top + '" width="' + ((i - first) * step) +
        '" height="' + (bottom - top) + '" fill="' + (bull ? up : down) + '" opacity="0.07"/>';
    }
    return svg;
  }
  function draw(model, width, height = 355) {
    const {
      rows,
      benchRows,
      market,
      trends,
      dates,
      t,
      col,
      benchCol,
      span,
      mode,
      compare,
    } = model;
    const start = Math.max(0, t - span + 1),
      count = t - start + 1;
    const w = clamp(Math.round(width || 1000), 240, 6000),
      left = w < 520 ? 45 : 66,
      right = w - 14;
    const h = clamp(Math.round(height || 355), 235, 1800),
      top = 10,
      bottom = h - 25;
    const step = (right - left) / count,
      x = (i) => left + (i - start + 0.5) * step;
    const primary=model.sectorOverlay ? benchRows : rows;
    const reference=model.sectorOverlay ? rows : benchRows;
    const refCol=model.sectorOverlay ? col : benchCol;
    const slice = primary.slice(start, t + 1),
      bars = slice.map((r) => candle(r, col));
    const anchor = bars.findIndex(
      (b, j) => b.c > 0 && reference[start + j]?.[refCol] > 0,
    );
    const scale =
      compare && anchor >= 0
        ? bars[anchor].c / reference[start + anchor][refCol]
        : null;
    const refs = bars.map((_, j) =>
      scale && reference[start + j]?.[refCol] > 0
        ? scale * reference[start + j][refCol]
        : null,
    );
    const vals = bars
      .flatMap((b) => (b.full && mode === "k" ? [b.h, b.l] : [b.c]))
      .concat(refs)
      .filter(num);
    const high = vals.length ? Math.max(...vals) : 1,
      low = vals.length ? Math.min(...vals) : 0;
    const pad = (high - low || Math.abs(high) * 0.05 || 1) * 0.08;
    const y = (v) =>
      bottom - ((bottom - top) * (v - low + pad)) / (high - low + 2 * pad);
    const line = (x1, y1, x2, y2, color, extra = "") =>
      '<line x1="' +
      x1 +
      '" y1="' +
      y1 +
      '" x2="' +
      x2 +
      '" y2="' +
      y2 +
      '" stroke="' +
      color +
      '" ' +
      extra +
      "/>";
    const label = (xx, yy, str, anchor = "start", color = neutral) =>
      '<text x="' +
      xx +
      '" y="' +
      yy +
      '" text-anchor="' +
      anchor +
      '" fill="' +
      color +
      '">' +
      esc(str) +
      "</text>";
    const path = (arr, color, extra = "") => {
      let d = "",
        previous = false;
      arr.forEach((v, j) => {
        if (num(v))
          d +=
            (previous ? "L" : "M") +
            x(start + j).toFixed(2) +
            " " +
            y(v).toFixed(2);
        previous = num(v);
      });
      return (
        '<path d="' + d + '" fill="none" stroke="' + color + '" ' + extra + "/>"
      );
    };
    let svg =
      '<svg id="rotationPlot" role="img" aria-label="活跃市值走势与市场多空触发日" viewBox="0 0 ' +
      w +
      " " +
      h +
      '">';
    svg += regimeBackground(market, start, t, left, step, top, bottom);
    for (let g = 0; g < 5; g++) {
      const v = low - pad + ((high - low + 2 * pad) * g) / 4,
        yy = y(v);
      svg +=
        line(left, yy, right, yy, "var(--gridline)", 'stroke-dasharray="3 4"') +
        label(left - 5, yy + 4, fmt(v, high > 100 ? 0 : 1), "end");
    }
    const ticks = Math.min(count, w < 520 ? 3 : 6);
    for (let j = 0; j < ticks; j++) {
      const i = start + Math.round(((count - 1) * j) / Math.max(1, ticks - 1));
      svg += label(
        x(i),
        h - 7,
        (count > 240 ? day(dates[i]).slice(0, 7) : short(dates[i])),
        j === 0 ? "start" : j === ticks - 1 ? "end" : "middle",
      );
    }
    const events = [];
    let lastCaption = -Infinity;
    for (let i = start; i <= t; i++) {
      const state = market[i];
      if (state.mark === i) {
        const tone = state.bull ? up : down, caption = state.bull ? "转多" : "转空";
        events.push({i, text:"市场" + caption, at:i});
        const xx = x(i), tx = Math.min(right-56, Math.max(left,xx+3));
        svg += (state.bull ? '<g data-turn-day="' + dates[i] + '" tabindex="0" role="button" style="cursor:pointer"><rect x="'+(xx-4)+'" y="'+top+'" width="8" height="'+(bottom-top)+'" fill="transparent"/>' : "<g>") + "<title>" + caption + " " + short(dates[i]) + " · " + day(dates[i]) + "</title>" +
          line(xx,top,xx,bottom,tone,'stroke-dasharray="2 4" opacity=".45"');
        if (tx > lastCaption + 57) {
          svg += label(tx,top+11,caption + " " + short(dates[i]),"start",state.bull ? "var(--up-highlight)" : "var(--down-highlight)");
          lastCaption=tx;
        }
        svg += "</g>";
      }
      const tr = trends[i];
      if (tr.turn === i) events.push({ i, text: structure(tr), at: tr.occ });
    }
    if (mode === "k") {
      const bucket = Math.max(1, Math.ceil(2 / step));
      for (let j = 0; j < count;) {
        const first = bars[j];
        if (!num(first.c)) { j++; continue; }
        let end = j, high = first.h, low = first.l;
        while (first.full && end + 1 < Math.min(count, j + bucket) && bars[end + 1].full) {
          end++;
          high = Math.max(high, bars[end].h);
          low = Math.min(low, bars[end].l);
        }
        const xx = x(start + (j + end) / 2), bw = clamp((end-j+1)*step*.66, .8, 16);
        if (first.full) {
          const close = bars[end].c, color = close >= first.o ? up : down;
          svg += line(xx, y(high), xx, y(low), color) +
            `<rect x="${xx-bw/2}" y="${Math.min(y(first.o),y(close))}" width="${bw}" height="${Math.max(1,Math.abs(y(first.o)-y(close)))}" fill="${color}" stroke="${color}"/>`;
        } else svg += line(xx-bw/2, y(first.c), xx+bw/2, y(first.c), neutral);
        j = end + 1;
      }
    }
    else
      svg += path(
        bars.map((b) => b.c),
        "var(--price)",
        'stroke-width="2"',
      );
    if (!vals.length) {
      const message=col===1 && slice.some(r=>r[0]>0)
        ? "该区间缺少活筹数据，可切换到量能"
        : "该区间没有可用的行情记录";
      svg += label((left+right)/2,(top+bottom)/2,message,"middle");
    }
    if (scale) svg += path(refs, "var(--blue)", 'data-series="' + (model.sectorOverlay ? "sector-close" : "market-comparison") + '" stroke-width="1.6"');
    const ps = pivots(trends.slice(0, t + 1)).filter((p) => p.pos >= start);
    if (model.showN && (!model.sectorOverlay || scale)) {
      const pivotY=v=>y(model.sectorOverlay ? v*scale : v);
      const pts = ps.map((p) => x(p.pos) + "," + pivotY(p.v)).join(" ");
      svg +=
        '<polyline points="' +
        pts +
        '" stroke="' +
        neutral +
        '" fill="none" stroke-width="1.4" stroke-dasharray="4 3"/>';
      for (const p of (step < 1 ? [] : ps)) {
        svg +=
          '<circle cx="' +
          x(p.pos) +
          '" cy="' +
          pivotY(p.v) +
          '" r="3" fill="' +
          (p.type === "H" ? "var(--pivot-high)" : "var(--pivot-low)") +
          '"><title>' +
          (p.type === "H" ? "高" : "低") +
          "点 " +
          day(dates[p.pos]) +
          "，确认 " +
          day(dates[p.confirmed]) +
          "</title></circle>";
      }
      // Diamonds sit on the confirmation bar. Swing circles sit on the earlier turning bar.
      let lastLabel = left - 1;
      for (const e of events.filter((e) => e.at !== e.i)) {
        const value=model.sectorOverlay ? refs[e.i-start] : bars[e.i-start].c;
        if (!num(value)) continue;
        const xx = x(e.i),
          yy = y(value);
        svg +=
          "<g><title>" +
          e.text +
          "：折点 " +
          day(dates[e.at]) +
          "，确认 " +
          day(dates[e.i]) +
          "</title>" +
          '<path d="M' +
          xx +
          " " +
          (yy - 4) +
          'l4 4 -4 4 -4 -4z" fill="' +
          gold +
          '"/>';
        const caption = e.text + " " + short(dates[e.i]);
        const labelWidth = [...caption].reduce((n,c) => n + (c.charCodeAt(0)>255 ? 12 : 7), 2);
        const tx = clamp(xx - 22, left, right - labelWidth);
        if (tx >= lastLabel) {
          svg += label(
            tx,
            Math.max(top + 9, Math.min(bottom - 4, yy - 9)),
            caption,
            "start",
            gold,
          );
          lastLabel = tx + labelWidth + 4;
        }
        svg += "</g>";
      }
    }

    svg +=
      '<line id="rotCross" x1="' +
      x(t) +
      '" x2="' +
      x(t) +
      '" y1="' +
      top +
      '" y2="' + (h - 26) + '" stroke="var(--muted)" stroke-dasharray="3 3" visibility="hidden"/></svg>';
    return {
      svg,
      events,
      start,
      count,
      left,
      step,
      w,
      anchor: scale ? start + anchor : null,
      closeOnly: bars.filter((b) => num(b.c) && !b.full).length,
    };
  }
  return {
    navigate,
    candle,
    strength,
    participation,
    structure,
    mini,
    inspect,
    dailyPercent,
    regimeBackground,
    draw,
  };
})();

const D = globalThis.TradeDomain,
  $ = (id) => document.getElementById(id),
  esc = (v) =>
    String(v ?? "").replace(
      /[&<>"']/g,
      (c) =>
        ({
          "&": "&amp;",
          "<": "&lt;",
          ">": "&gt;",
          '"': "&quot;",
          "'": "&#39;",
        })[c],
    );
const fmt = formatNumber,
  sign = (v) => (Number.isFinite(v) ? (v > 0 ? "+" : "") + fmt(v) : "—"),
  color = (v) => (v > 0 ? "up" : v < 0 ? "down" : ""),
  date = (d) =>
    d ? d.slice(0, 4) + "-" + d.slice(4, 6) + "-" + d.slice(6) : "—",
  money = (v) => "¥" + fmt(v),
  safeid = () =>
    globalThis.crypto?.randomUUID?.() ||
    "i" + Date.now().toString(36) + Math.random().toString(36).slice(2);
const memo = {
  page: "home",
  t: 0,
  col: 0,
  level: "L2",
  sector: "",
  sort: "alpha",
  sortDir: -1,
  industryValue: "alpha",
  rotationFilter: "all",
  stockOverlay: "trend",
  stockAxis: "market",
  compareStock: "",
  ledgerTab: "lots",
  historyBatches: 1,
  rule: "wide",
  scanFocus: "",
  scanCap: false,
  scanGroup: "code",
  watchQuery: "",
  watchFilter: "",
  scope: "",
  search: "",
  window: 100,
  chartEnd: null,

  book: "personal",
  study: null,
  sim: null,
};
const KEY = "zhixing.eod.books.v1";
let store,
  storageRevision,
  renderSeq = 0,
  modalSeq = 0,
  storageOK = true;
function readStore() {
  const raw = localStorage.getItem(KEY);
  const value = raw
    ? JSON.parse(raw)
    : { version: 1, revision: 0, personal: D.blank(), practice: D.blank() };
  if (value.version !== 1) throw Error("备份版本暂不支持");
  D.validateBook(value.personal);
  D.validateBook(value.practice);
  storageRevision = value.revision;
  return value;
}
const book = () => store[memo.book],
  today = () => TCatalog.days[memo.t],
  name = (code) => Market.stock(code)?.[1] || code,
  sname = (s) => TCatalog.sectors[s]?.name || "未映射";
function change(fn) {
  if (!storageOK)
    throw Error("浏览器未允许本地存储，请先导出记录或使用本机启动入口。");
  const newest = readStore(),
    candidate = structuredClone(newest);
  fn(candidate[memo.book], candidate);
  D.validateBook(candidate.personal);
  D.validateBook(candidate.practice);
  candidate.revision = storageRevision + 1;
  localStorage.setItem(KEY, JSON.stringify(candidate));
  store = candidate;
}
function notify(msg) {
  $("toast").textContent = msg;
  $("toast").style.display = "block";
  clearTimeout(notify.timer);
  notify.timer = setTimeout(() => ($("toast").style.display = "none"), 4000);
}
function modal(title, html) {
  modalSeq++;
  $("dialogTitle").textContent = title;
  $("dialogBody").innerHTML = html;
  if (!$("dialog").open) $("dialog").showModal();
  $("dialog").scrollTop = 0;
}
function closeModal() {
  if ($("dialog").open) $("dialog").close();
}
function tag(v) {
  return '<span class="tag">' + esc(v) + "</span>";
}
function btn(act, label, val = "", kind = "") {
  return (
    '<button class="' +
    kind +
    '" data-act="' +
    act +
    '" data-val="' +
    esc(val) +
    '">' +
    esc(label) +
    "</button>"
  );
}
function signed(v, unit = "") {
  return (
    '<span class="' +
    color(v) +
    '">' +
    sign(v) +
    (D.number(v) ? unit : "") +
    "</span>"
  );
}
function panel(title, content, action = "") {
  return (
    '<section class="panel"><div class="panelhead"><h2>' +
    title +
    "</h2>" +
    action +
    "</div>" +
    content +
    "</section>"
  );
}
function kpi(label, value, desc) {
  return (
    '<div class="kpi"><span>' +
    label +
    "</span><b>" +
    value +
    "</b><small>" +
    desc +
    "</small></div>"
  );
}
function table(heads, rows, empty = "暂无符合条件的记录") {
  return (
    '<div class="scroller"><table><thead><tr>' +
    heads.map((h) => "<th>" + h + "</th>").join("") +
    "</tr></thead><tbody>" +
    rows
      .map(
        (r) => "<tr>" + r.map((v) => "<td>" + v + "</td>").join("") + "</tr>",
      )
      .join("") +
    "</tbody></table>" +
    (rows.length ? "" : '<p class="empty">' + esc(empty) + "</p>") +
    "</div>"
  );
}
function switches(items, act, cur) {
  return (
    '<div class="switch">' +
    items
      .map(([v, l]) =>
        btn(act, l, v, String(cur) === String(v) ? "chosen" : ""),
      )
      .join("") +
    "</div>"
  );
}
function options(items, current) {
  return items
    .map(
      ([v, label]) =>
        '<option value="' +
        esc(v) +
        '" ' +
        (String(v) === String(current) ? "selected" : "") +
        ">" +
        esc(label) +
        "</option>",
    )
    .join("");
}
function input(key, label, value, type = "number", attrs = "") {
  return (
    "<label>" +
    label +
    '<input name="' +
    key +
    '" type="' +
    type +
    '" value="' +
    esc(value) +
    '" ' +
    attrs +
    " required></label>"
  );
}
function select(key, label, items, v) {
  return (
    "<label>" +
    label +
    '<select name="' +
    key +
    '">' +
    options(items, v) +
    "</select></label>"
  );
}
function chart(lines, labels, unit = "%", height = 178) {
  const w = 720,
    left = 57,
    right = 15,
    top = 13,
    bottom = 22,
    ph = height - top - bottom,
    visible = lines.flatMap((s) => s.values).filter(Number.isFinite);
  if (!visible.length) return '<p class="empty">本窗口缺少可绘制数据</p>';
  let lo = Math.min(...visible),
    hi = Math.max(...visible);
  const pad = (hi - lo || Math.max(1, Math.abs(hi) * 0.02)) * 0.12;
  lo -= pad;
  hi += pad;
  const x = (i) =>
      left + (i * (w - left - right)) / Math.max(1, labels.length - 1),
    y = (n) => top + ((hi - n) / (hi - lo)) * ph;
  let art = "";
  for (let i = 0; i <= 4; i++) {
    const n = lo + ((hi - lo) * i) / 4;
    art +=
      '<path d="M' +
      left +
      " " +
      y(n) +
      "H" +
      (w - right) +
      '" stroke="var(--gridline)" stroke-dasharray="3 4"/><text x="' +
      (left - 7) +
      '" y="' +
      (y(n) + 3) +
      '" text-anchor="end" class="axis">' +
      fmt(n, Math.abs(hi) > 1000 ? 0 : 1) +
      "</text>";
  }
  lines.forEach((s) => {
    let prev = false;
    let d = "";
    s.values.forEach((v, i) => {
      if (!Number.isFinite(v)) {
        prev = false;
        return;
      }
      d += (prev ? "L" : "M") + x(i).toFixed(1) + " " + y(v).toFixed(1);
      prev = true;
    });
    art +=
      '<path d="' +
      d +
      '" fill="none" stroke="' +
      s.color +
      '" stroke-width="2.4" stroke-linejoin="round"/>';
  });
  for (const i of [
    ...new Set([0, Math.floor((labels.length - 1) / 2), labels.length - 1]),
  ])
    art +=
      '<text x="' +
      x(i) +
      '" y="' +
      (height - 4) +
      '" text-anchor="' +
      (i === 0 ? "start" : i === labels.length - 1 ? "end" : "middle") +
      '" class="axis">' +
      esc(date(labels[i])) +
      "</text>";
  return (
    '<svg class="chart" role="img" aria-label="' +
    esc(lines.map((s) => s.name).join("与") + "走势，单位" + unit) +
    '" viewBox="0 0 ' +
    w +
    " " +
    height +
    '">' +
    art +
    '</svg><div class="legend">' +
    lines
      .map(
        (s) =>
          '<span><i style="border-color:' +
          s.color +
          '"></i>' +
          esc(s.name) +
          "</span>",
      )
      .join("") +
    "<span>" +
    unit +
    "</span></div>"
  );
}
const tabs = [
  ["home", "总览"], ["market", "今日复盘"], ["scan", "定式选股"], ["watchlist", "关注证券"], ["book", "预案与持仓"],
  ["study", "历史研究"], ["portfolio", "组合复盘"],
];
function tabButtons(action, entries, selected, panelId) {
  return entries.map(([id, label]) => {
    const active = id === selected;
    return `<button type="button" role="tab" id="${action}-${id}" aria-controls="${panelId}"
      aria-selected="${active}" tabindex="${active ? 0 : -1}" data-act="${action}" data-val="${id}">${esc(label)}</button>`;
  }).join("");
}
function switchTabByKey(event) {
  const tab = event.target.closest?.('[role="tab"]');
  if (!tab || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  const buttons = Array.from(tab.parentElement.querySelectorAll('[role="tab"]'));
  const i = buttons.indexOf(tab);
  const positions = {ArrowLeft: i - 1, ArrowRight: i + 1, Home: 0, End: buttons.length - 1};
  if (!(event.key in positions)) return;
  event.preventDefault();
  const next = buttons[(positions[event.key] + buttons.length) % buttons.length];
  next.click();
}
function setReviewDay(t) {
  if(!Number.isInteger(t) || t<0 || t>=TCatalog.days.length)return;
  memo.t=t;
  memo.chartEnd=null;
  memo.historyBatches=1;
  memo.study=null;
  memo.sim=null;
}
function render() {
  clearTimeout(homeRankTimer);
  if(memo.page!=="market"){clearTimeout(rankTimer);rankView=null;}
  rotationObserver?.disconnect();
  renderSeq++;
  $("shell").className = memo.page === "market" ? "market-shell" : ["scan","watchlist"].includes(memo.page) ? "scan-shell" : "";
  watchView=null; scanPick++;
  scanResize?.disconnect();scanListObserver?.disconnect();scanCodes=[];scanState=null;
  $("nav").innerHTML = tabButtons("tab", tabs, memo.page, "view");
  $("view").setAttribute("aria-labelledby", "tab-" + memo.page);
  $("bookMode").value = memo.book;
  const replay=memo.t!==TCatalog.days.length-1;
  $("asofDate").textContent=(frozenRevision?"固定快照 · ":"")+(replay?"回看中 ":"行情截至 ")+date(today());
  $("asofDate").className="asof-date"+(replay || frozenRevision?" historical":"");
  $("replayMenu").hidden=memo.page==="home" || memo.page==="watchlist";
  if($("replayMenu").hidden)$("replayMenu").open=false;
  $("exitReplay").hidden=!replay;
  $("liveRelease").hidden=!frozenRevision;
  $("day").value = memo.t;
  $("prev").disabled = !memo.t;
  $("next").disabled = memo.t >= TCatalog.days.length - 1;
  if (memo.page === "home") homePage();
  if (memo.page === "market") marketPage();
  if (memo.page === "scan") scanPage();
  if (memo.page === "watchlist") watchPage();
  if (memo.page === "book") bookPage();
  if (memo.page === "study") studyPage();
  if (memo.page === "portfolio") portfolioPage();
}
const homeRules=["wide","course","strict","b2","brick","needle"];
let homeSort="alpha",homeAscending=false,homeRankTimer;

function homeMarketCharts(source,dates,t,offset) {
  return [0,1].map(col=>{
    const rows=source.rows,trends=source.trend(col),tr=trends[t];
    const label=col?"活筹":"量能", start=Math.max(0,t-39);
    const bars=rows.slice(start,t+1).map(row=>rotationChart.candle(row,col));
    const bounds=bars.flatMap(b=>b.full?[b.l,b.h]:b.c>0?[b.c]:[]);
    const low=Math.min(...bounds),high=Math.max(...bounds);
    const y=v=>high===low?38:72-66*(v-low)/(high-low);
    const step=400/bars.length,marketDays=Market.chartDays();
    let svg=rotationChart.regimeBackground(trends,start,t,0,step,3,76);
    bars.forEach((b,i)=>{
      if(!b.c)return;
      const index=start+i,x=(i+.5)*step, ret=trends[index].ret;
      const tone=b.full?(b.c>=b.o?"var(--up)":"var(--down)"):"var(--price)";
      svg+='<g><title>'+date(dates[index])+' · '+label+' '+fmt(b.c)+' 亿 · '+rotationChart.dailyPercent(ret)+'</title>'+
        (b.full?'<path d="M'+x+' '+y(b.h)+'V'+y(b.l)+'" stroke="'+tone+'"/>':'')+
        '<rect x="'+(x-step*.31)+'" y="'+(b.full?Math.min(y(b.o),y(b.c)):y(b.c))+'" width="'+step*.62+
        '" height="'+(b.full?Math.max(1.3,Math.abs(y(b.o)-y(b.c))):1.3)+'" fill="'+tone+'"/></g>';
    });
    const known=rows[t]?.[col]>0;
    const regime=known?tr.bull:null, mark=regime!=null && Number.isInteger(tr.mark)?marketDays[offset+tr.mark]:null;
    const state=regime===true?"多头":regime===false?"空头":"待确认";
    return '<section class="home-market"><div class="home-section-head"><h2>'+label+'活跃市值</h2>'+btn("homeMarket","看全图",col,"link")+'</div>'+
      '<div class="home-quote"><b class="'+(regime===true?"up":regime===false?"down":"")+'">'+state+'</b><strong>'+fmt(known?rows[t][col]:null)+'</strong><small>亿</small>'+signed(known?tr.ret:null,"%")+'</div>'+
      '<div class="home-caption">'+(mark?date(mark)+(regime?" 转多":" 转空"):"转折待确认")+' · '+(known?rotationChart.structure(tr):"结构待确认")+'</div>'+
      '<svg class="home-tape" viewBox="0 0 400 78" preserveAspectRatio="none" role="img" aria-label="'+label+'活跃市值最近 '+bars.length+' 个交易日日K">'+svg+'</svg>'+
      '<div class="home-range"><time>'+date(dates[start])+'</time><span>'+bars.length+' 个交易日</span><time>'+date(dates[t])+'</time></div></section>';
  }).join("");
}
function homeBreadth(t) {
  const row=TSeries.ALL[t],flow=D.flowWindow(TSeries.ALL,t);
  const valid=row?.[7],up=row?.[4];
  const covered=valid>0 && D.number(up);
  return '<section class="home-breadth"><h2>全市场宽度与资金</h2><div class="home-width"><strong>'+fmt(covered?up/valid*100:null,1)+'</strong><span>% 上涨</span></div>'+
    '<div class="breadth-meter" aria-hidden="true">'+(covered?'<i style="width:'+Math.max(0,Math.min(100,up/valid*100))+'%"></i>':'')+'</div>'+
    '<dl><dt>上涨 / 有效</dt><dd>'+(covered?up.toLocaleString()+" / "+valid.toLocaleString():"—")+'</dd><dt>个股等权日涨跌</dt><dd>'+signed(valid>0?row[6]:null,"%")+
    '</dd><dt>当日大单净额</dt><dd>'+signed(row?.[5]>0?row[2]:null," 亿")+'</dd><dt>五日大单净额</dt><dd>'+signed(flow.complete?flow.sum:null," 亿")+'</dd></dl></section>';
}
function homePage() {
  clearTimeout(homeRankTimer);
  const seq=renderSeq,t=memo.t,day=today(),active=()=>seq===renderSeq && memo.page==="home";
  const range=Market.chartRange(day,1), all=Market.chartDays(), dates=all.slice(range.floor);
  const ledger=book(), holdings=D.ledger(ledger,day).holdings, plans=ledger.plans.filter(p=>p.day===day);
  const base=subSeries("ALL",memo.col,t);
  const sectors=Object.keys(TCatalog.sectors).filter(id=>TCatalog.sectors[id].level==="L1" && TSeries[id]?.[t]?.[memo.col]>0)
    .map(id=>industryInfo(id,base));
  $("view").innerHTML='<div class="home-board"><div class="home-market-row"><div id="homeTapes"></div>'+homeBreadth(t)+'</div>'+
    '<div class="home-work"><section class="home-sectors"><div class="home-section-head"><h2>申万一级行业</h2><div class="home-controls"><select id="homeSectorBasis" aria-label="行业活跃市值口径">'+options([[0,"量能"],[1,"活筹"]],memo.col)+'</select><select id="homeRankSort" aria-label="行业排行口径">'+options([["alpha","区间价格超额"],["flow","五日活跃市值超额"]],homeSort)+'</select>'+
    '<select id="homeRankDir" aria-label="行业排行方向">'+options([["desc","强到弱"],["asc","弱到强"]],homeAscending?"asc":"desc")+'</select></div></div>'+
    '<p id="homeRankBasis" class="home-caption"></p><div id="homeRanks"></div></section>'+
    '<div class="home-side"><section><div class="home-section-head"><h2>收盘复核</h2>'+btn("homeBook","查看持仓","lots","link")+'</div>'+
    '<div class="home-ledger-meta">'+(memo.book==="practice"?"练习账本":"个人账本")+' · 持仓 '+holdings.length+' 只 · 当日预案 '+plans.length+' 笔 '+btn("homeBook","全部预案","plans","link")+'</div><div id="homeHoldings"></div></section>'+
    '<section><div class="home-section-head"><h2>定式初筛</h2><small>全市场 · 已剔除 ST</small></div><div id="homeScans">读取选股索引…</div></section></div></div></div>';
  let price=null,scope=null,rankStatus="";
  function drawRanks() {
    if(!active())return;
    const available=D.number(price?.market);
    const ordered=sectors.map(info=>({...info,alpha:excess(price?.sectors?.[info.s]?.[0],price?.market)}));
    const byPrice=homeSort==="alpha" && ordered.some(x=>D.number(x.alpha));
    $("homeRanks").setAttribute("data-metric",byPrice?"alpha":"flow");
    const dir=homeAscending?1:-1;
    ordered.sort((a,b)=>{
      if(byPrice)return compareValue(a.alpha,b.alpha,dir,a.s,b.s);
      if(!homeAscending && (a.tr.n===1)!==(b.tr.n===1))return a.tr.n===1?-1:1;
      return compareValue(a.relative5,b.relative5,dir,a.s,b.s);
    });
    const period=scope?.start?scope.label+" "+date(scope.start)+" 至 "+date(scope.day):"价格区间待确认";
    const fallback=homeSort==="alpha" && !byPrice;
    const orderHint=byPrice?"":(fallback?"价格缺数 · ":"")+(homeAscending?"五日活跃超额升序":"上升 N 优先，再按五日活跃超额降序")+" · ";
    $("homeRankBasis").textContent=orderHint+period+" · 沪深300 "+(available?sign(price.market)+"%":"—")+(rankStatus?" · "+rankStatus:"");
    $("homeRanks").innerHTML=table(["行业","N 型","五日活跃超额 pp","价格超沪深300 pp","价格基准"],ordered.map(x=>[
      btn("homeSector",sname(x.s),x.s,"link"),esc(rotationChart.structure(x.tr)),signed(x.relative5),
      signed(x.alpha),esc(price?.sectors?.[x.s]?.[1]||"—")]),"当日暂无有效行业行情");
  }
  $("homeRankSort").onchange=e=>{homeSort=e.target.value;drawRanks();};
  $("homeSectorBasis").onchange=e=>{memo.col=Number(e.target.value)===1?1:0;render();};
  $("homeRankDir").onchange=e=>{homeAscending=e.target.value==="asc";drawRanks();};
  drawRanks();
  $("homeTapes").innerHTML=homeMarketCharts({rows:TSeries.ALL,trend:col=>Market.trend("ALL",col)},TCatalog.days,t,all.length-TCatalog.days.length);
  async function loadRanks() {
    if(!active() || !scope?.start)return;
    try {
      price=rankCache.get(scope.key) || await reviewRequest("ranking",{start:scope.start,day});
      if(!active())return;
      rankStatus=price.pending?"指数收盘读取中":price.errors?.length?"部分指数缺数":"";
      if(!price.pending && !price.errors?.length){
        if(rankCache.size>=24)rankCache.delete(rankCache.keys().next().value);
        rankCache.set(scope.key,price);
      }
      if(price.pending)homeRankTimer=setTimeout(loadRanks,2000);
    } catch {if(active())rankStatus="价格对照暂不可用";}
    drawRanks();
  }
  Market.loadChart("ALL",range).then(source=>{
    if(!active())return;
    const index=dates.indexOf(day);
    $("homeTapes").innerHTML=homeMarketCharts(source,dates,index,range.floor);
    scope=rankScope({dates,t:index,market:source.trend(memo.col)});
    rankStatus=!localHTTP() || frozenRevision?"此快照无价格对照":scope.start?"读取价格对照":"";
    drawRanks();
    if(localHTTP() && !frozenRevision)loadRanks();
  }).catch(()=>{if(active()){rankStatus="历史分包未载入";drawRanks();}});
  Promise.all([Market.prepareNames(),Market.prepareScans()]).then(()=>{
    if(!active())return;
    const counts=Object.fromEntries(homeRules.map(key=>[key,0])), scan=Market.scan(t);
    for(let i=0;i<scan.length;i+=2) {
      if(Market.riskName(Market.screenName(TCatalog.stocks[scan[i]],day)))continue;
      for(const key of homeRules)if(scan[i+1]&D.bits[key])counts[key]++;
    }
    $("homeScans").innerHTML='<div class="home-rule-list">'+homeRules.map(key=>'<button data-act="homeRule" data-val="'+key+'"><span>'+esc(D.rules[key])+'</span><b>'+counts[key]+' 只</b></button>').join("")+'</div>';
  }).catch(()=>{if(active())$("homeScans").innerHTML='选股索引未就绪 '+btn("tab","重试读取","home","link");});
  const holdingNode=$("homeHoldings");
  holdingNode.textContent=holdings.length?"读取持仓日线…":"当前账本暂无持仓。";
  if(holdings.length)Promise.all(holdings.map(h=>Market.loadStock(h.code))).then(()=>{
    if(!active())return;
    const rows=holdings.map(h=>{
      const q=Market.quote(h.code,t), lots=h.lots.filter(l=>l.qty>0);
      const conditions=lots.map(l=>holdingCondition(ledger.plans.find(p=>p.id===l.plan && p.day<=day),q,l,ledger,day));
      const breach=conditions.includes("收盘跌破认错位"), dd=Boolean(q?.flags & D.bits.dd);
      return {code:h.code,qty:h.qty,priority:breach?0:dd?1:2,status:[...new Set(conditions),...(dd?["DD"]:[])].join(" / ")};
    }).sort((a,b)=>a.priority-b.priority || a.code.localeCompare(b.code));
    holdingNode.innerHTML=table(["持仓","股数","收盘复核"],rows.map(h=>[btn("stock",name(h.code),h.code,"link"),h.qty.toLocaleString(),esc(h.status)]));
  }).catch(()=>{if(active())holdingNode.textContent="持仓日线暂不可用，可进入持仓重试。";});
  if(plans.length)holdingNode.insertAdjacentHTML?.("afterend",'<div class="home-plans">'+plans.slice(-3).reverse().map(p=>btn("planDetail",name(p.code)+" · "+p.action,p.id,"link")).join("")+"</div>");
}

function subSeries(sec, col, t) {
  const row = TSeries[sec],
    cur = row?.[t]?.[col],
    prev = row?.[t - 1]?.[col];
  return {
    value: cur,
    delta: D.number(cur) && D.number(prev) ? cur - prev : null,
    ret: D.pct(cur, prev),
    five: D.pct(cur, row?.[t - 5]?.[col]),
  };
}
function rotationPanel(focus, info) {
  const sector = focus !== "ALL",
    col = memo.col;
  const benchmark = sector ? sname(focus) : col ? "量能" : "活筹";
  const active = Market.trend("ALL", col)[memo.t];
  return (
    '<section class="panel rotation-panel"><div class="rotation-head"><h2>' +
    "全市场 · 活跃市值走势</h2>" +
    '<div class="rotation-options">' +
    switches(
      [
        [0, "量能"],
        [1, "活筹"],
      ],
      "col",
      col,
    ) +
    (sector ? btn("sector", "成分与归因", focus) : "") +
    "</div></div>" +
    '<div class="asof-stats" title="复盘日汇总"><span class="asof-label">' +
    date(TCatalog.days[memo.t]) +
    "</span>" +
    (info
      ? industryReadout(info)
      : comparisonReadout([
          ["五日涨跌", signed(subSeries("ALL", col, memo.t).five, "%")],
          ["当日涨跌", signed(active.ret, "%")],
        ])) +
    "</div>" +
    '<div id="rotBoard" tabindex="0" role="group" aria-label="日线图，使用上下方向键缩放，左右方向键移动时间窗口">' +
    '<p id="rotReadout" class="rot-readout"></p><div id="rotDrawing"><div id="rotCanvas"></div>' +
    '<div id="rotHover" role="tooltip" hidden><time id="rotHoverDay"></time>' +
    '<div>' + (sector ? '板块' : '市场') + '日涨跌 <b id="rotHoverReturn"></b></div><div id="rotHoverMarket"></div><div id="sourceAtCursor"></div></div></div></div>' +
    '<div class="chart-footer"><div class="chart-footline"><span class="legend-market" title="底色表示全市场多空区间">市场 K · 红底多 绿底空</span>' +
    '<span class="legend-bench">' + esc(benchmark) + '折线</span><span class="legend-n" title="虚线连接高低点，菱形标出确认日">N 型</span>' +
    '<details class="chart-dates"><summary id="rotRange" title="点击选择起止日期"></summary>' +
    '<div><input type="date" id="chartFrom" aria-label="图表开始日期"> 至 <input type="date" id="chartTo" aria-label="图表结束日期"></div></details>' +
    '<select id="turnChooser" aria-label="本窗口转多日回放"></select><button type="button" id="loadOlder">加载更早 3 年</button><button type="button" data-act="chartOrigin">历史起点</button>' + (frozenRevision ? '<a class="btn" href="./">返回当前行情</a>' : '') + '</div>' +
    '<div class="overview"><span id="overviewFirst"></span>' +
    '<div id="historyRail" title="拖动两端缩放，拖动选区平移，双击查看已加载区间">' +
    '<svg id="historySpark" viewBox="0 0 600 22" preserveAspectRatio="none" aria-hidden="true"></svg>' +
    '<div id="historySelection"><button type="button" id="rangeLeft" role="slider" aria-label="窗口左端"></button>' +
    '<button type="button" id="rangeRight" role="slider" aria-label="窗口右端"></button></div></div><span id="overviewLast"></span></div></div></section>'
  );
}
let linksOrder = "alpha", linksDir = -1, linkMode = "strength";
let rankView=null, rankTimer=null, industryChosen=false, memberChosen=false;
const rankCache=new Map();
const memberLabels={name:"成分股",cap:"市值/亿",alpha:"超行业",today:"当日",same:"同向",r:"r",
  upUp:"同涨",upDown:"上↑下↓",downUp:"上↓下↑",downDown:"同跌"};
function sortHeader(action,key,label,active,dir,title="") {
  const arrow=key===active ? (dir===1?" ↑":" ↓") : "";
  return '<button type="button" class="sort-head" data-act="'+action+'" data-val="'+key+
    '" title="'+esc(title||label)+'" aria-label="'+esc(label+arrow+'，点击排序')+'">'+esc(label+arrow)+'</button>';
}
function compareValue(x,y,dir,codeA,codeB) {
  const ax=x!=null && !(typeof x==="number" && !Number.isFinite(x));
  const ay=y!=null && !(typeof y==="number" && !Number.isFinite(y));
  if(ax!==ay)return ax?-1:1;
  const cmp=ax ? (typeof x==="string" ? x.localeCompare(y,"zh-CN") : x-y) : 0;
  return dir*cmp || codeA.localeCompare(codeB);
}
function rankScope(model) {
  const days=Market.chartDays(), t=model.t, i=days.indexOf(model.dates[t]), regime=model.market[t];
  const bull=regime?.bull===true && Number.isInteger(regime.mark) && regime.mark<t;
  const start=days[bull ? i-t+regime.mark : i-5] || null;
  return {day:days[i],start,label:bull?"转多以来":regime?.bull===true?"转多当日·近五日":regime?.bull===false?"空头·近五日":"近五日",key:[days[i],start,bull].join("/")};
}
function excess(a,b) {return D.number(a)&&D.number(b) ? a-b : null;}
function sectorReturn(id) {return rankView?.data?.sectors?.[id] || [];}
function memberExcess(code,sector) {return excess(rankView?.data?.stocks?.[code],sectorReturn(sector)[0]);}
function rankCaption() {
  if(!rankView)return "正在读取比较区间";
  const {start,day,label,data,error}=rankView;
  if(!start)return "历史不足，暂无区间超额";
  const sources=data?new Set(Object.values(data.sectors).map(row=>row[1])):null;
  const basis=sources?.size===1?(sources.has("申万")?" · 申万指数":" · 行业等权"):sources?.size?" · 申万/等权":"";
  return label+" "+date(start)+" → "+date(day)+" · 沪深300 "+(D.number(data?.market)?sign(data.market)+"%":data?.pending?"读取中":"—")+
    basis+(error?" · "+error:!data?" · 正在读取":!D.number(data.market)&&!data.pending?" · 指数缺数":"");
}
function syncRanking(state) {
  const scope=rankScope(state.model);
  if(rankView?.key===scope.key)return;
  clearTimeout(rankTimer);
  const view=rankView={...scope,data:rankCache.get(scope.key),error:""};
  const apply=()=>{
    if(rankView!==view || memo.page!=="market")return;
    updateIndustryRank();
    const active=rotationPlotState;
    if(active)showMarketLinks(active,$("linkBody"));
  };
  if(!scope.start || !localHTTP() || frozenRevision) {
    if(scope.start && !view.data)view.error="此快照无指数对照";
    updateIndustryRank();return;
  }
  if(view.data){apply();return;}
  updateIndustryRank();
  async function fetchRank() {
    try {
      const reply=await reviewRequest("ranking",{day:scope.day,start:scope.start});
      if(rankView!==view || memo.page!=="market")return;
      view.data=reply; view.error="";
      if(!reply.pending && !reply.errors?.length) {
        if(rankCache.size>=24)rankCache.delete(rankCache.keys().next().value);
        rankCache.set(scope.key,reply);
      }
      if(reply.pending)rankTimer=setTimeout(fetchRank,1800);
      else if(reply.errors?.length)rankTimer=setTimeout(fetchRank,185000);
    } catch(e) {
      if(rankView!==view || memo.page!=="market")return;
      view.error=e.message;rankTimer=setTimeout(fetchRank,15000);
    }
    apply();
  }
  rankTimer=setTimeout(fetchRank,120);
}
function memberMetric(row,key) {
  if(key==="name")return row.st[1];
  if(key==="alpha")return memberExcess(row.st[0],memo.sector);
  if(key==="cap")return row.cap;
  if(key==="today")return row.pair?.[1];
  const st=row.stats;
  if(!st)return null;
  if(key==="r" || key==="same")return st[key];
  const denominator=key.startsWith("up")?st.upUp+st.upDown:st.downUp+st.downDown;
  return denominator?st[key]/denominator:null;
}
function sortMembers(rows) {
  return rows.slice().sort((a,b)=>compareValue(memberMetric(a,linksOrder),memberMetric(b,linksOrder),linksDir,a.st[0],b.st[0]));
}
function memberHeaders(keys) {
  return keys.map(k=>sortHeader("memberSort",k,memberLabels[k],linksOrder,linksDir,k==="alpha"?"个股前复权区间收益减行业区间收益，百分点":memberLabels[k])).join("");
}
function memberBasis(sector) {
  const [ret,source]=sectorReturn(sector);
  return ' · '+(source==="申万"?"申万行业指数":source==="等权"?"行业成分等权":"行业基准")+' '+(D.number(ret)?sign(ret)+'%':'—');
}
function directionPair(x, y) {
  if (!D.number(x) || !D.number(y)) return "缺数";
  if (!x || !y) return "含平盘";
  if (x > 0) return y > 0 ? "同涨" : "上↑ 下↓";
  return y > 0 ? "上↓ 下↑" : "同跌";
}
function linkCells(pair, stats) {
  if (linkMode === "strength")
    return [
      signed(pair[1], "%"),
      D.number(stats.same) ? fmt(stats.same, 0) + "%" : "—",
      fmt(stats.r),
    ];
  const up = stats.upUp + stats.upDown,
    down = stats.downUp + stats.downDown;
  const fraction = (a, b) => (b ? a + "/" + b : "—");
  return [
    fraction(stats.upUp, up),
    fraction(stats.upDown, up),
    fraction(stats.downUp, down),
    fraction(stats.downDown, down),
  ];
}
let breadthFilter = false;
function lineState(q) {
  if (!D.number(q?.w) || !D.number(q?.y)) return null;
  return TCatalog.lineFlag ? !!(q.flags & 512) : q.w > q.y;
}
async function reviewRequest(kind, params) {
  const query = new URLSearchParams({...params, version:TCatalog.version});
  const response = await fetch("/api/review/" + kind + "?" + query, kind==="ranking" && hostControls() ? {method:"POST",headers:{"X-Workbench":"eod"}} : {});
  const result = await response.json();
  if (!response.ok) throw Error(result.error || "复盘资料暂不可用");
  return result;
}
function breadthLine(n, valid, before, total) {
  return '<div class="member-tools"><button data-act="breadthFilter" aria-pressed="' + breadthFilter +
    '" title="筛选当日白线高于黄线的成分">白＞黄 ' + n + '/' + valid + '</button><small>五日前 ' +
    (before ? before.above+'/'+before.valid : '—') + ' · 在籍 ' + total + '</small></div>';
}
async function earlierMembers(state,body,scope,day) {
  if (!localHTTP() || frozenRevision) {
    body.innerHTML=scope+'<p class="empty">历史成分配对自 ' + date(TCatalog.days[0]) + ' 起随快照提供，更早日期可在本机服务中查看。</p>';return;
  }
  try {
    const data=await (state.breadthData ||= reviewRequest("breadth",{sector:state.focus,day}).catch(e=>{state.breadthData=null;throw e;}));
    if (rotationPlotState!==state) return;
    const x=data.today, visible=sortMembers(data.members.filter(r=>!breadthFilter || r[2]).map(st=>({st,cap:st[3]}))).map(r=>r.st);
    state.linkResults=visible.map(st=>({st}));
    if ((!memberChosen && linksOrder==="alpha") || !visible.some(r=>r[0]===memo.compareStock)) memo.compareStock=visible[0]?.[0] || "";
    body.innerHTML=scope+breadthLine(x.above,x.valid,data.before,x.total)+
      '<div class="member-count">上涨 '+x.up+'/'+x.daily+' · 资金覆盖 '+x.flow+'/'+x.total+esc(memberBasis(state.focus))+'</div><div class="member-grid history-members"><div class="member-head">'+memberHeaders(['name','cap','alpha'])+'</div><div id="memberList">'+
      visible.map(r=>'<button class="member-row" data-act="compareStock" data-val="'+esc(r[0])+'" aria-pressed="'+(r[0]===memo.compareStock)+'"><strong>'+esc(r[1])+' '+esc(r[0])+'</strong><span>'+fmt(r[3],1)+'</span><span>'+signed(memberExcess(r[0],state.focus))+'</span></button>').join("")+'</div></div>';
    renderStockPanel(state);
  } catch(e) { if(rotationPlotState===state) body.innerHTML=scope+esc(e.message); }
}
async function replayTurn(day) {
  const asof=today(), focus=memo.sector;
  modal(date(day)+" 转多首日回放","正在核对上一段空头的逐日日线…");
  const id=modalSeq;
  if (!localHTTP() || frozenRevision) {
    $("dialogBody").textContent="请从本机服务打开当前版本，以读取完整时期的逐股证据。";return;
  }
  try {
    const r=await reviewRequest("turn",{day,col:String(memo.col),asof});
    if (id!==modalSeq) return;
    if (r.message) {$("dialogBody").textContent=r.message;return;}
    const draw=()=>{
      const industry=$("turnScope").value, b1=$("turnB1").checked;
      const rows=r.rows.filter(x=>(!industry || x[2]===industry) && (!b1 || x[4]));
      $("turnList").innerHTML=table(["证券","转多日行业","此前五日 B1","第三日复核涨跌"],
        rows.map(x=>[btn("turnStock",esc(x[1])+" "+x[0],day+"|"+x[0]),esc(x[3]||"未分类"),date(x[4]),signed(r.follow[x[0]],"%")]),"该条件下无候选");
    };
    const groups=Array.from(new Map(r.rows.filter(x=>x[2]).map(x=>[x[2],x[3]])).entries());
    $("dialogBody").innerHTML='<p>上一段空头始于 '+date(r.start)+'，共 '+r.sessions+' 个交易日。逐日白线高于黄线且转多日仍保持，缺日线或双线的股票跳过。名单截至 '+date(day)+(r.frozen?' 已冻结':' · 预热历史不足，暂存观察')+(r.dataStart?'（行情起点 '+date(r.dataStart)+'）':'')+'。第三日复核 '+(r.check?date(r.check):'尚未到达或数据未齐')+'。</p>'+
      '<div class="toolbar"><select id="turnScope">'+options([["","全部行业"],...groups],groups.some(x=>x[0]===focus)?focus:"")+'</select><label><input type="checkbox" id="turnB1">仅此前五日有课程 B1</label></div><div id="turnList"></div>';
    $("turnScope").onchange=$("turnB1").onchange=draw;draw();
  } catch(e) {if(id===modalSeq) $("dialogBody").textContent=e.message;}
}
async function showMarketLinks(state, body) {
  const { model, plot, focus } = state,
    { dates, t, offset } = model,
    day = dates[t];
  const oldScroll = body.dataset?.focus === focus ? $("memberList")?.scrollTop || 0 : 0;
  if (body.dataset) body.dataset.focus = focus;
  const mp = (i) => (model.benchRows[i]?.[7] > 0 ? model.benchRows[i][6] : null);
  const sp = (i) => (model.rows[i]?.[7] > 0 ? model.rows[i][6] : null);
  if (focus === "ALL") {
    body.innerHTML =
      comparisonReadout([
        ["全市场", date(day)],
        ["活跃市值", signed(model.market[t].ret, "%")],
        ["等权股价", signed(mp(t), "%")],
      ]) + '<p class="empty">选一个行业，查看成分股联动与日 K。</p>';
    return;
  }
  const priceStart = Math.max(plot.start, offset);
  const am = (i) => model.market[i].ret,
    as = (i) => model.trends[i].ret;
  const summary = (label, a, b, start) => [
    label,
    signed(a(t), "%"),
    signed(b(t), "%"),
    fmt(D.coMovement(start, t, a, b).r),
  ];
  const totals = [summary(model.col ? "活筹" : "量能", am, as, plot.start)];
  if (priceStart <= t) totals.push(summary("股价等权", mp, sp, priceStart));
  const scope =
    '<div class="link-context"><strong>' +
    esc(sname(focus)) +
    "</strong><small>" +
    date(dates[plot.start]) +
    " 至 " +
    date(day) +
    "</small></div>" +
    table(["市场 → 板块", "市场", "板块", "相关 r"], totals);
  if (priceStart > t) {
    await earlierMembers(state,body,scope,day);
    return;
  }
  const current = () => rotationPlotState === state && memo.page === "market";
  if (!state.linkResults) {
    body.innerHTML = scope + '<p class="empty">读取成分日线…</p>';
    const members = TCatalog.stocks.filter((st) => Market.members(st, day).includes(focus));
    try {
      const earlierDay = TCatalog.days[t-offset-5];
      const earlier = t-5 >= offset ? TCatalog.stocks.filter(st=>Market.members(st,earlierDay).includes(focus)) : [];
      const packs = new Map([...members,...earlier].map((st) => [st[2], st[0]]));
      await Promise.all([...packs.values()].map((code) => Market.loadStock(code)));
      if (!current()) return;
      const priorLines=earlier.map(st=>lineState(Market.quote(st[0],t-5-offset))).filter(x=>x!=null);
      state.priorBreadth=t-5>=offset ? {above:priorLines.filter(Boolean).length,valid:priorLines.length} : null;
      if (!state.priorBreadth && localHTTP() && !frozenRevision && TCatalog.source==="TuShare") {
        try { state.priorBreadth=(await reviewRequest("breadth",{sector:focus,day})).before; } catch {}
        if (!current()) return;
      }
      state.linkResults = members.map((st) => {
        const intervals = st[3].filter((m) => m[0] === focus);
        const price = (i) =>
          st[4]!==dates[i] && intervals.some((m) => m[1] <= dates[i] && dates[i] < m[2])
            ? Market.quote(st[0], i - offset)?.pct
            : null;
        const parent = (i) => (model.rows[i][7] > 1 ? sp(i) : null);
        return {
          st,
          cap:Market.quote(st[0],t-offset)?.cap,
          above:lineState(Market.quote(st[0],t-offset)),
          pair: [parent(t), price(t)],
          stats: D.coMovement(priceStart, t, parent, price),
        };
      });
    } catch (err) {
      if (current()) body.innerHTML = scope + esc(err.message) + btn("retryLinks", "重试");
      return;
    }
  }
  const all = state.linkResults;
  const above=all.filter(r=>r.above);
  const rows=breadthFilter ? above : all;
  const ordered=sortMembers(rows);
  const returns = all.map((r) => r.pair[1]).filter(D.number);
  const up = returns.filter((v) => v > 0).length,
    down = returns.filter((v) => v < 0).length;
  const previousSelection = memo.compareStock;
  if ((!memberChosen && linksOrder==="alpha") || !ordered.some(r=>r.st[0]===memo.compareStock))
    memo.compareStock=(ordered.find(r=>D.number(memberMetric(r,"alpha"))) && linksOrder==="alpha" ? ordered[0] :
      ordered.find(r=>D.number(r.pair[1])) || ordered[0])?.st[0] || "";
  const list = ordered
    .map(
      ({ st, pair, stats, cap }) =>
        '<button type="button" class="member-row" data-act="compareStock" data-val="' +
        esc(st[0]) +
        '" aria-pressed="' +
        (st[0] === memo.compareStock) +
        '" title="' +
        esc(
          st[1] +
            " " +
            st[0] +
            " · " +
            directionPair(...pair) +
            " · 有效 " +
            stats.n +
            " 日 / 含平盘 " +
            stats.flat +
            " 日",
        ) +
        '"><strong>' +
        esc(st[1]) +
        "</strong>" +
        '<span>'+fmt(cap,1)+'</span><span>'+signed(memberExcess(st[0],focus))+'</span>' +
        linkCells(pair, stats)
          .map((v) => "<span>" + v + "</span>")
          .join("") +
        "</button>",
    )
    .join("");
  body.innerHTML =
    scope + breadthLine(above.length,all.filter(r=>r.above!=null).length,state.priorBreadth,all.length) +
    '<div class="member-tools">' +
    switches(
      [
        ["strength", "强弱"],
        ["pairs", "配对"],
      ],
      "linkMode",
      linkMode,
    ) +
    '<select id="linkOrder" aria-label="联动成分排序">' +
    options(
      Object.entries(memberLabels).filter(([k])=>["alpha","cap","today","name","r","same"].includes(k)).map(([k,l])=>[k,l+(linksOrder===k?(linksDir===1?" ↑":" ↓"):"")]),
      linksOrder,
    ) +
    "</select></div>" +
    '<div class="member-count">成分 ' +
    all.length + esc(memberBasis(focus)) +
    " · 涨 " +
    up +
    " / 跌 " +
    down +
    " / 平 " +
    (returns.length - up - down) +
    " / 缺 " +
    (all.length - returns.length) +
    (plot.start < offset ? " · 股价自 " + date(dates[offset]) : "") +
    "</div>" +
    '<select id="memberSelect" aria-label="选择对照个股">' +
    options(
      ordered.map((r) => [r.st[0], r.st[1] + " " + r.st[0] + " · " + fmt(r.cap,1) + " 亿"]),
      memo.compareStock,
    ) +
    "</select>" +
    '<div class="member-grid ' +
    (linkMode === "pairs" ? "pair-grid" : "") +
    '"><div class="member-head">'+memberHeaders(["name","cap","alpha",...(linkMode==="strength"?["today","same","r"]:["upUp","upDown","downUp","downDown"])])+
    '</div><div id="memberList">' +
    (list || '<p class="empty">无在籍成分</p>') +
    "</div></div>";
  $("linkOrder").onchange = (e) => {
    linksOrder = e.target.value; linksDir=linksOrder==="name"?1:-1;
    showMarketLinks(state, body);
  };
  $("memberSelect").onchange = (e) => selectCompareStock(e.target.value);
  $("memberList").scrollTop = oldScroll;
  $("memberList").onkeydown = (e) => {
    if (!["ArrowUp", "ArrowDown"].includes(e.key)) return;
    const index = ordered.findIndex((r) => r.st[0] === e.target.dataset?.val);
    if (index < 0) return;
    e.preventDefault();
    e.stopPropagation();
    const next = ordered[index + (e.key === "ArrowUp" ? -1 : 1)];
    if (next) {
      selectCompareStock(next.st[0]);
      $("memberList").querySelector('[aria-pressed="true"]')?.focus();
    }
  };
  if (previousSelection !== memo.compareStock) renderStockPanel(state);
}
function selectCompareStock(code) {
  const state = rotationPlotState;
  if (!state?.linkResults?.some((r) => r.st[0] === code)) return;
  memberChosen=true; memo.compareStock = code;
  for (const row of $("memberList").querySelectorAll?.(".member-row") || [])
    row.setAttribute("aria-pressed", row.dataset.val === code);
  if ($("memberSelect")) $("memberSelect").value = code;
  renderStockPanel(state);
}
const stockSignalRows = [
  ["B1 低 J", "var(--blue)"],
  ["B2 初筛", "var(--violet)"],
  ["B3 候选", "var(--gold)"],
  ["单针", "var(--cyan)"],
  ["红砖", "var(--up)"],
  ["首红", "var(--orange)"],
];
const stockTrendLines = [
  { key: "w", field: "white", label: "白线", name: "知行趋势线", color: "var(--stock-white)" },
  { key: "y", field: "yellow", label: "黄线", name: "知行多空线", color: "var(--stock-yellow)" },
];
const averageLines=[10,20,40,60].map((n,i)=>({key:"ma"+n,field:"ma"+n,label:"MA"+n,name:n+" 日均线",period:n,color:["var(--stock-white)","var(--stock-yellow)","var(--violet)","var(--cyan)"][i]}));
function overlayLines() {return memo.stockOverlay==="ma" ? averageLines : stockTrendLines;}
function overlayLegend() {
  return overlayLines().map(line=>'<span style="--swatch:'+line.color+'" title="'+line.name+'">'+line.label+'</span>').join("");
}
function overlaySelect(id) {
  return '<select id="'+id+'" aria-label="个股主图叠加">'+options([["trend","黄白线"],["ma","MA 均线"]],memo.stockOverlay)+'</select>';
}
function setStockOverlay(val) {
  memo.stockOverlay=val==="ma"?"ma":"trend";
  try {localStorage.setItem("zhixing.stock-overlay",memo.stockOverlay);} catch {}
  if ($("stockOverlay")) $("stockOverlay").value=memo.stockOverlay;
  if ($("stockLegend")) $("stockLegend").innerHTML=overlayLegend();
  if (memo.page==="market" && rotationPlotState) renderStockPanel(rotationPlotState);
}
function lineValues(p) {
  return overlayLines().map(line=>line.label+" "+fmt(p?.[line.key])).join("　");
}
// New snapshots and local history carry prewarmed averages. Older frozen snapshots
// derive them from the adjusted quotes available before the visible window.
function stockAverages(get,days,start,end,history,base) {
  const result=new Map(), values=[];
  let first=start,prior=0;
  while(first>0 && prior<59) {first--;if(get(first))prior++;}
  for(let i=first;i<=end;i++) {
    const q=get(i);
    if (!q) continue;
    const bar=frontBar(q,days[i],history,base);
    if (!bar) {values.length=0;continue;}
    values.push(bar[3]);
    if(values.length>60)values.shift();
    if(i<start)continue;
    const row={};
    const sameBasis=(frontFactors(q,days[i],history).factor>0) === (base.factor>0);
    for (const {key,period} of averageLines) {
      row[key]=sameBasis && q[key]>0 ? q[key]*bar[3]/q.c :
        values.length>=period ? values.slice(-period).reduce((a,b)=>a+b,0)/period : null;
    }
    result.set(i,row);
  }
  return result;
}
function stockTrendPath(values, x, y, line) {
  let path = "", connected = false;
  values.forEach((v, i) => {
    if (Number.isFinite(v)) {
      path += (connected ? "L" : "M") + x(i).toFixed(2) + " " + y(v).toFixed(2);
      if (!connected) path += "l0 0";
      connected = true;
    } else connected = false;
  });
  return path ? '<path data-stock-line="' + line.field + '" d="' + path +
    '" fill="none" stroke="' + line.color + '" stroke-width="1.5" stroke-linejoin="round" stroke-linecap="round"><title>' +
    line.label + ' · ' + line.name + '</title></path>' : "";
}
function stockSessions(dates, quoteAt, end) {
  const days=[], rows=[], indices=[], gaps=[];
  for(let i=0;i<=end;i++) {
    const q=quoteAt(i);
    if(!q)continue;
    gaps.push(indices.length ? i-indices.at(-1)-1 : 0);
    indices.push(i); days.push(dates[i]); rows.push(q);
  }
  return {days,rows,indices,gaps};
}
function stockGapText(skipped) {
  return skipped>0 ? '　此前 '+skipped+' 个市场交易日无个股日线' : '';
}
function stockSignals(q, prev) {
  if (!q) return stockSignalRows.map(() => null);
  const flag = (key, ready) => (ready && D.number(q.flags) ? !!(q.flags & D.bits[key]) : null);
  const trendReady = D.number(q.j) && D.number(q.y);
  const positiveBody = (bar) => bar.c / bar.o - 1;
  const b3 =
    q.o > 0 && q.c > 0 && prev?.o > 0 && prev.c > 0 && D.number(prev.flags) && D.number(prev.y)
      ? !!(prev.flags & D.bits.b2) && positiveBody(q) > 0 && positiveBody(q) < positiveBody(prev)
      : null;
  return [
    flag("course", trendReady),
    flag("b2", trendReady),
    b3,
    flag("displayneedle", D.number(q.short) && D.number(q.long)),
    D.number(q.brick) && D.number(prev?.brick) ? q.brick > prev.brick : null,
    flag("brick", D.number(q.brick) && D.number(q.y)),
  ];
}
const stockArchives = new Map();
// Raw history provides canonical flags. The legacy view also carries absolute factors
// and archived OHLC, so a window can use one explicitly identified price basis.
function stockArchive(code, basis, start, asof) {
  const key = [code, basis, start, asof].join("/");
  if (stockArchives.has(key)) return stockArchives.get(key);
  const request = fetch(
    "/api/history/" + encodeURIComponent(code) + "?basis=" + basis + "&start=" + start + "&asof=" + asof,
  ).then(async (response) => {
    if (!response.ok) throw Error("完整个股库暂时无法读取");
    const data = await response.json();
    if (basis === "legacy") return new Map(data.rows.map((r) => [r.day, r]));
    return new Map(
      data.rows.map((r) => [
        r.day,
        {
          o: r.o,
          h: r.h,
          l: r.l,
          c: r.c,
          pct: r.pct_chg,
          vol: r.vol,
          flags: r.flags,
          j: r.j,k:r.k,d:r.d,dif:r.dif,dea:r.dea,hist:r.hist,
          w: r.white,
          y: r.yellow,
          factor: r.factor,
          ma10:r.ma10, ma20:r.ma20, ma40:r.ma40, ma60:r.ma60,
          method: r.basis === "因子" ? 1 : r.basis === "归档" ? 2 : 0,
          short: r.short,
          long: r.long,
          brick: r.brick,
        },
      ]),
    );
  });
  stockArchives.set(key, request);
  request.catch(() => {
    if (stockArchives.get(key) === request) stockArchives.delete(key);
  });
  if (stockArchives.size > 48) stockArchives.delete(stockArchives.keys().next().value);
  return request;
}
async function stockHistoryWindow(code, basis, dates, start, end, cutoff) {
  const first = +dates[Math.max(0,start-1)].slice(0,4);
  const last = +dates[end].slice(0,4);
  const pages = [];
  for (let year=first; year<=last && String(year)+"0101"<=cutoff; year++) {
    const to = String(year)+"1231";
    pages.push(stockArchive(code,basis,String(year)+"0101",to<cutoff?to:cutoff));
  }
  return new Map((await Promise.all(pages)).flatMap(page => [...page]));
}
function frontFactors(q, day, history) {
  const row = history?.get(day);
  if (row) return {factor:row.factor, archived:[row.o,row.h,row.l,row.c]};
  if (!(q?.factor > 0)) return {};
  if (TCatalog.seedEnd && day<=TCatalog.seedEnd && q.method===2)
    return {archived:[q.chartO,q.chartH,q.chartL,q.c].map(v=>v>0?v*q.factor:null)};
  return q.method===1 || !TCatalog.seedEnd || day>TCatalog.seedEnd ? {factor:q.factor} : {};
}
function frontBase(q, day, history) {
  const values=frontFactors(q,day,history);
  if (values.factor>0) return {day,kind:"因子前复权",factor:values.factor};
  if (values.archived?.[3]>0 && q.c>0) return {day,kind:"归档前复权",scale:q.c/values.archived[3]};
  return null;
}
function frontBar(q, day, history, base) {
  if (!q || !base) return null;
  const values=frontFactors(q,day,history);
  const bar=base.factor && values.factor>0
    ? [q.o,q.h,q.l,q.c].map(v=>v*values.factor/base.factor)
    : base.scale && values.archived?.map(v=>v*base.scale);
  return bar && bar.every(v=>Number.isFinite(v) && v>0) ? bar : null;
}
function snapshotBase(code, reviewIndex) {
  for (let i=reviewIndex;i>=0;i--) {
    const q=Market.quote(code,i);
    if (q) return frontBase(q,TCatalog.days[i]) || null;
  }
  return undefined;
}
async function historicalBase(code, asof) {
  const key="anchor/"+code+"/"+asof;
  if (!stockArchives.has(key)) {
    const url="/api/history/"+encodeURIComponent(code)+"?basis=qfq&start="+asof+"&asof="+asof;
    const request=fetch(url).then(async response=>{
      if (!response.ok) throw Error("无法读取前复权基准");
      const {anchor}=await response.json();
      if(anchor?.factor>0)return {day:anchor.day,kind:"因子前复权",factor:anchor.factor};
      return anchor?.archive_scale>0 ? {day:anchor.day,kind:"归档前复权",scale:anchor.archive_scale} : null;
    });
    stockArchives.set(key,request);
    request.catch(()=>{if(stockArchives.get(key)===request)stockArchives.delete(key);});
    if (stockArchives.size>48) stockArchives.delete(stockArchives.keys().next().value);
  }
  return stockArchives.get(key);
}
function stockPanelChart(state, code, archive, adjustedHistory, base) {
  const { model, plot } = state,
    { start, count, w, left, step } = plot,
    { dates, t, offset } = model;
  const get = state.quoteAt || ((i) =>
    i < 0 ? null : i < offset ? archive?.get(dates[i]) : Market.quote(code, i - offset));
  const averages=memo.stockOverlay==="ma" ? stockAverages(get,dates,start,t,adjustedHistory,base) : null;
  const priceSource=base?.kind || "缺前复权基准";
  const confirmedDays = new Set(
    book()
      .plans.filter(
        (p) =>
          p.code === code &&
          p.method?.startsWith("B3") &&
          p.ref &&
          book().plans.some(
            (b) => b.id === p.ref && b.code === code && b.day < p.day && b.method?.startsWith("B2"),
          ),
      )
      .map((p) => p.day),
  );
  const points = [];
  let prev = get(start - 1),
    lo = Infinity,
    hi = -Infinity;
  for (let i = start; i <= t; i++) {
    const q = get(i);
    const bar = frontBar(q,dates[i],adjustedHistory,base);
    if (bar) {
      lo = Math.min(lo, bar[2]);
      hi = Math.max(hi, bar[1]);
    }
    // Published and historical quotes express both lines in that day's raw-price units.
    const compatible = q?.method === (priceSource === "因子前复权" ? 1 : 2);
    const scale = bar && compatible ? bar[3] / q.c : null;
    const point = { q, bar, signals: stockSignals(q, state.gaps?.[i] ? null : prev), plan: confirmedDays.has(dates[i]) };
    for (const { key } of overlayLines()) {
      const v = averages ? (averages.get(i)?.[key] ?? null) : (scale && q[key] > 0 ? q[key] * scale : null);
      point[key] = v;
      if (v !== null) {
        lo = Math.min(lo, v);
        hi = Math.max(hi, v);
      }
    }
    points.push(point);
    prev = q;
  }
  const h = state.priceOnly ? state.height : Math.max(162, Math.min(700, $("stockDrawing").clientHeight || 230)),
    top = 8,
    bottom = h - (state.priceOnly?19:88);
  const pad = (hi - lo || hi * 0.03 || 1) * 0.06;
  const y = (v) => bottom - ((v - lo + pad) / (hi - lo + 2 * pad)) * (bottom - top);
  const x = (j) => left + (j + 0.5) * step;
  const right = x(count - 1) + step / 2;
  const axis = (xx, yy, txt, align = "start") =>
    '<text x="' + xx + '" y="' + yy + '" text-anchor="' + align + '">' + esc(txt) + "</text>";
  let svg =
    '<svg id="'+(state.priceOnly?"scanPricePlot":"stockPlot")+'" role="img" aria-label="个股日 K、市场多空底色、主图叠加与逐日信号" viewBox="0 0 ' +
    w +
    " " +
    h +
    '" preserveAspectRatio="none">';
  svg += rotationChart.regimeBackground(model.market, start, t, left, step, top, bottom);
  if (lo !== Infinity) {
    for (let k = 0; k < 3; k++) {
      const v = lo + ((hi - lo) * k) / 2,
        yy = y(v);
      svg +=
        '<path d="M' +
        left +
        " " +
        yy +
        "H" +
        right +
        '" stroke="var(--gridline)"/>' +
        axis(left - 4, yy + 3, fmt(v), "end");
      if (hi === lo) break;
    }
  } else
    svg += axis(
      (left + right) / 2,
      (top + bottom) / 2,
      "本窗口无有效前复权日 K",
      "middle",
    );
  const bucket = Math.max(1, Math.ceil(2 / step));
  for (let j = 0; j < count; ) {
    const first = points[j].bar;
    if (!first) {
      j++;
      continue;
    }
    let end = j,
      high = first[1],
      low = first[2];
    while (end + 1 < Math.min(count, j + bucket) && points[end + 1].bar) {
      end++;
      high = Math.max(high, points[end].bar[1]);
      low = Math.min(low, points[end].bar[2]);
    }
    const close = points[end].bar[3],
      tone = close >= first[0] ? "var(--up)" : "var(--down)";
    const cx = x((j + end) / 2),
      bw = Math.max(0.8, Math.min(18, (end - j + 1) * step * 0.68));
    svg +=
      '<path d="M' +
      cx +
      " " +
      y(high) +
      "V" +
      y(low) +
      '" stroke="' +
      tone +
      '"/><rect x="' +
      (cx - bw / 2) +
      '" y="' +
      Math.min(y(first[0]), y(close)) +
      '" width="' +
      bw +
      '" height="' +
      Math.max(1, Math.abs(y(first[0]) - y(close))) +
      '" stroke="' +
      tone +
      '" fill="' +
      tone +
      '"/>';
    j = end + 1;
  }
  for (const line of overlayLines())
    svg += stockTrendPath(points.map((p) => p[line.key]), x, y, line);
  if(!state.priceOnly)stockSignalRows.forEach(([label, tone], k) => {
    const yy = bottom + 11 + k * 12;
    svg +=
      axis(left - 4, yy + 3, label, "end") +
      '<path d="M' +
      left +
      " " +
      yy +
      "H" +
      right +
      '" stroke="var(--gridline)"/>';
    for (const value of [null, true]) {
      let path = "";
      for (let j = 0; j < count; ) {
        if (points[j].signals[k] !== value) {
          j++;
          continue;
        }
        const first = j++;
        while (j < count && points[j].signals[k] === value) j++;
        const inset = value ? Math.min(step * 0.13, 0.7) : 0;
        path +=
          "M" +
          (left + first * step + inset).toFixed(2) +
          " " +
          yy +
          "H" +
          (left + j * step - inset).toFixed(2);
      }
      if (path)
        svg +=
          '<path d="' +
          path +
          '" fill="none" stroke="' +
          (value ? tone : "var(--muted)") +
          '" stroke-width="' +
          (value ? 7 : 2) +
          '" ' +
          (value ? "" : 'stroke-dasharray="2 2" opacity=".65"') +
          "/>";
    }
    if (k === 2)
      points.forEach((p, j) => {
        if (p.plan) svg += axis(x(j), yy + 3, "◆", "middle");
      });
  });
  svg +=
    axis(left, h - 3, date(dates[start])) +
    axis(right, h - 3, date(dates[t]), "end") +
    '<line id="'+(state.priceOnly?"scanMainCross":"stockCross")+'" x1="0" x2="0" y1="0" y2="' +
    (h - 13) +
    '" stroke="var(--muted)" stroke-dasharray="3 3" visibility="hidden"/></svg>';
  return { svg, points, code, priceSource };
}
function reviewStockChart(state,code,archive,adjustedHistory,base) {
  if(memo.stockAxis!=="stock")return stockPanelChart(state,code,archive,adjustedHistory,base);
  const {model,plot}=state, {dates,offset,t}=model;
  const s=stockSessions(dates,i=>i<offset ? archive?.get(dates[i]) : Market.quote(code,i-offset),t);
  const first=s.indices.findIndex(i=>i>=plot.start);
  if(first<0)return stockPanelChart(state,code,archive,adjustedHistory,base);
  const visible=s.indices.slice(first), step=plot.step*plot.count/visible.length;
  const chart=stockPanelChart({...state,quoteAt:i=>s.rows[i],gaps:s.gaps,
    model:{...model,dates:s.days,market:s.indices.map(i=>model.market[i]),t:s.days.length-1},
    plot:{...plot,start:first,count:visible.length,step}},code,null,adjustedHistory,base);
  chart.marketIndices=visible;
  chart.gaps=s.gaps.slice(first);
  return chart;
}
function reviewStockSlot(state,i) {
  const indices=state.stockChart?.marketIndices;
  return indices ? indices.indexOf(i) : i-state.plot.start;
}
function stockDayComparison(state, i) {
  const slot=reviewStockSlot(state,i),p = state.stockChart?.points[slot],
    { model } = state;
  const pct = rotationChart.dailyPercent;
  return (
    date(model.dates[i]) +
    "　个股 " +
    pct(p?.q?.pct) +
    "　板块等权 " +
    pct(model.rows[i]?.[7] > 0 ? model.rows[i][6] : null) +
    "　市场等权 " +
    pct(model.benchRows[i]?.[7] > 0 ? model.benchRows[i][6] : null) +
    "　" + lineValues(p) + stockGapText(state.stockChart?.gaps?.[slot])
  );
}
function formerIdentity(code,day) {
  for (const [former,[current,effective,name]] of Object.entries(TCatalog.codeChanges || {})) {
    if (code===current && day<effective) return name+" "+former;
  }
  return "";
}
function stockInspection(state, i) {
  const slot=reviewStockSlot(state,i), p = state.stockChart?.points[slot];
  if (!p) return date(state.model.dates[i]) + " · 无个股日线";
  const { q, bar, signals, plan } = p;
  if (!q) return date(state.model.dates[i]) + " · 无个股日线";
  const signalText = stockSignalRows
    .map(([label], k) => label + " " + (signals[k] === null ? "—" : signals[k] ? "✓" : "×"))
    .join("　");
  return (
    [date(state.model.dates[i]),formerIdentity(memo.compareStock,state.model.dates[i])].filter(Boolean).join(" · ") +
    "　开 " +
    fmt(bar?.[0]) +
    "　高 " +
    fmt(bar?.[1]) +
    "　低 " +
    fmt(bar?.[2]) +
    "　收 " +
    fmt(bar?.[3]) +
    "　涨跌 " +
    rotationChart.dailyPercent(q.pct) +
    "\n" + lineValues(p) +
    "\n" +
    signalText +
    (plan ? "　◆ B3 预案" : "") +
    "\nJ " +
    fmt(q.j) +
    "　单针短/长 " +
    fmt(q.short) +
    " / " +
    fmt(q.long) +
    "　砖值 " +
    fmt(q.brick) + stockGapText(state.stockChart.gaps?.[slot])
  );
}
function syncStockPanelVisibility(focus) {
  const visible = focus !== "ALL" && Boolean(memo.compareStock);
  $("stockCompare").hidden = !visible;
  return visible;
}
async function renderStockPanel(state) {
  const code = memo.compareStock;
  const request = (state.stockRequest || 0) + 1;
  state.stockRequest = request;
  const valid = () =>
    rotationPlotState === state &&
    state.stockRequest === request &&
    memo.page === "market" &&
    memo.compareStock === code;
  state.stockChart = null;
  if (!syncStockPanelVisibility(state.focus)) return;
  $("stockTitle").textContent = name(code) + " · " + code;
  $("reviewWatch").innerHTML=watchButton(code);
  $("stockDayValues").textContent = "";
  $("stockHover").hidden = true;
  const note = $("stockReadout"),
    canvas = $("stockCanvas");
  const earlier = state.plot.start <= state.model.offset;
  let base=snapshotBase(code,memo.t);
  const needPrices=!base || Boolean(TCatalog.seedEnd);
  const local = localHTTP() && !frozenRevision && (earlier || needPrices);
  // Snapshot bars are already in memory once the member list has finished loading.
  let archive = null,
    adjustedHistory = null,
    error = "";
  if (local) {
    note.textContent = "读取早期个股日线…";
    canvas.innerHTML = "";
    const [history, prices, anchor] = await Promise.allSettled([
      earlier ? stockHistoryWindow(code,"raw",state.model.dates,state.plot.start,state.model.t,TCatalog.days[0]) : null,
      needPrices ? stockHistoryWindow(code,"legacy",state.model.dates,state.plot.start,state.model.t,today()) : null,
      needPrices ? historicalBase(code,today()) : null,
    ]);
    if (history.status === "fulfilled") archive = history.value;
    else error = history.reason.message;
    if (prices.status === "fulfilled") adjustedHistory = prices.value;
    else error = prices.reason.message;
    if (anchor.status === "fulfilled") base=anchor.value || base;
    else error=anchor.reason.message;
  }
  if (!valid()) return;
  const chart = reviewStockChart(state, code, archive, adjustedHistory, base);
  canvas.innerHTML = chart.svg;
  state.stockChart = chart;
  $("stockDayValues").textContent = stockDayComparison(state, state.hoverIndex ?? state.model.t);
  note.innerHTML =
    (error ? esc(error) + " " + btn("retryStockChart", "重试") + " · " : "") +
    (state.plot.start < state.model.offset && !archive
      ? "早于 " + date(TCatalog.days[0]) + " 的个股日线需本机历史库 · "
      : "") +
    (chart.priceSource + (base ? " · 基准 " + date(base.day) : "") + " · ") +
    '<span title="B1 为课程低 J；B2 为启动初筛；B3 候选为 B2 初筛阳线后的下一交易日再收阳且实体涨幅较小。单针为副图口径；红砖为砖值上升，首红为首块有效红砖公式。">亮块命中 · 细线未中 · 虚线缺数 · ◆ B3 预案</span>';
  if (state.hoverIndex != null) state.showStockHover(state.hoverIndex);
}
let rotationPlotState,
  rotationObserver,
  rotationRequest = 0;
function bindRotation(focus) {
  rotationObserver?.disconnect();
  const request = ++rotationRequest;
  rotationPlotState = null;
  const range = Market.chartRange(TCatalog.days[memo.t],memo.historyBatches);
  const stock = Market.chartSource(focus,range), market = Market.chartSource("ALL",range);
  const older = $("loadOlder");
  const canBackfill = !range.more && Market.chartDays()[0]>chartFloor() && hostControls() && !frozenRevision;
  older.hidden = !range.more && !canBackfill;
  older.textContent = range.more ? "加载更早 " + range.more + " 年" : "补取更早 3 年";
  older.disabled = true;
  if (!stock || !market) {
    $("rotReadout").textContent = "正在读取本地历史日线…";
    $("linkBody").textContent = "正在读取行业…";
    $("stockCompare").hidden = true;
    Promise.all([Market.loadChart("ALL",range), Market.loadChart(focus,range)])
      .then(() => {
        if (request === rotationRequest && memo.page === "market") bindRotation(focus);
      })
      .catch((err) => {
        if (request !== rotationRequest || memo.page !== "market") return;
        $("rotReadout").innerHTML = esc(err.message) + " " + btn("retryChart", "重试");
      });
    return;
  }
  const drawing = $("rotDrawing"),
    col = memo.col;
  const dates = Market.chartDays().slice(range.floor),
    offset = dates.length - TCatalog.days.length,
    limit = offset + memo.t;
  const model = {
    rows: stock.rows,
    benchRows: market.rows,
    dates,
    offset,
    limit,
    col,
    trends: stock.trend(col),
    market: market.trend(col),
    benchCol: focus === "ALL" ? 1 - col : col,
    compare: true,
    showN: true,
    mode: "k",
    sectorOverlay: focus !== "ALL",
    t: Math.min(memo.chartEnd == null ? limit : Math.max(0,memo.chartEnd-range.floor), limit),
    span: memo.window,
  };
  const stockDrawing = $("stockDrawing");
  drawing.onclick = e => {const d=e.target.closest?.("[data-turn-day]")?.dataset.turnDay;if(d) replayTurn(d);};
  drawing.onkeydown = e => {if (["Enter"," "].includes(e.key) && e.target.dataset?.turnDay) {e.preventDefault(); replayTurn(e.target.dataset.turnDay);}};
  let pointer = null;
  function showStockHover(i) {
    const state = rotationPlotState;
    const cross = $("stockCross");
    if (!state?.stockChart || !cross) return;
    const slot=reviewStockSlot(state,i);
    const step=state.plot.step*state.plot.count/state.stockChart.points.length;
    const x = state.plot.left + (slot+0.5)*step;
    cross.setAttribute("x1", x);
    cross.setAttribute("x2", x);
    cross.setAttribute("visibility", slot<0 ? "hidden" : "visible");
    const text = stockInspection(state, i);
    $("stockHover").textContent = text + "\n" + $("rotHoverMarket").textContent + "\n" + ($("sourceAtCursor")?.textContent||"");
    $("stockDayValues").textContent = stockDayComparison(state, i);
  }
  function hideHover() {
    pointer = null;
    if (rotationPlotState) rotationPlotState.hoverIndex = null;
    $("rotHover").hidden = $("stockHover").hidden = true;
    $("rotCross")?.setAttribute("visibility", "hidden");
    $("stockCross")?.setAttribute("visibility", "hidden");
    if (rotationPlotState?.stockChart)
      $("stockDayValues").textContent = stockDayComparison(rotationPlotState, model.t);
    $("rotReadout").textContent = rotationChart.inspect(model, model.t);
  }
  function showHover(point) {
    const surface = point.currentTarget === stockDrawing ? stockDrawing : drawing;
    const onStock = surface === stockDrawing;
    const rect = surface.getBoundingClientRect();
    const x = point.clientX - rect.left,
      y = point.clientY - rect.top;
    if (!rect.width || !rect.height || x < 0 || y < 0 || x > rect.width || y > rect.height) {
      hideHover();
      return;
    }
    pointer = { clientX: point.clientX, clientY: point.clientY, currentTarget: surface };
    const state = rotationPlotState,
      { plot } = state;
    const stockIndices=onStock && state.stockChart?.marketIndices;
    const count=stockIndices ? stockIndices.length : plot.count;
    const step=plot.step*plot.count/count;
    const slot = Math.max(
      0,
      Math.min(count - 1, Math.floor(((x * plot.w) / rect.width - plot.left) / step)),
    );
    const i = stockIndices ? stockIndices[slot] : plot.start+slot;
    if (state.hoverIndex !== i) {
      state.hoverIndex = i;
      const xx = plot.left + (i-plot.start+0.5) * plot.step;
      const cross = $("rotCross");
      cross.setAttribute("x1", xx);
      cross.setAttribute("x2", xx);
      cross.setAttribute("visibility", "visible");
      $("rotHoverDay").textContent = date(dates[i]);
      $("rotHoverReturn").textContent = rotationChart.dailyPercent(model.trends[i].ret);
      $("rotHoverReturn").className = color(model.trends[i].ret);
      const row = model.benchRows[i],
        flow = D.flowWindow(model.benchRows, i);
      const recent = model.latestFlow[i];
      const coverage = row[3] > 0 ? row[5] + " / " + row[3] : "—";
      const breadth =
        row[7] > 0 ? row[4] + " / " + row[7] + "（" + fmt((row[4] * 100) / row[7], 1) + "%）" : "—";
      $("rotHoverMarket").textContent =
        "市场日涨跌 " + rotationChart.dailyPercent(model.market[i].ret) + " · 全市场大单 " +
        (row[5] > 0 ? sign(row[2]) + " 亿" : "—") +
        " · 五日 " +
        (flow.complete ? sign(flow.sum) + " 亿" : "—") +
        "\n资金覆盖 " +
        coverage +
        " · 最近记录 " +
        (recent >= 0 ? date(dates[recent]) : "—") +
        "\n市场上涨 / 有效 " +
        breadth +
        " · 等权涨跌 " +
        rotationChart.dailyPercent(row[7] > 0 ? row[6] : null);
      showEvidence(state,i);
      $("rotReadout").textContent = rotationChart.inspect(model, i);
      showStockHover(i);
    }
    const isStock = onStock && !!state.stockChart;
    const tip = isStock ? $("stockHover") : $("rotHover");
    $("rotHover").hidden = isStock;
    $("stockHover").hidden = !isStock;
    const gap = 8,
      width = tip.offsetWidth,
      height = tip.offsetHeight;
    tip.style.left = Math.max(0, x + gap + width <= rect.width ? x + gap : x - width - gap) + "px";
    tip.style.top = Math.max(0, y + gap + height <= rect.height ? y + gap : y - height - gap) + "px";
  }
  let recent = -1;
  model.latestFlow = model.benchRows.map((row, i) => (row[5] > 0 ? (recent = i) : recent));
  let drawnWidth, drawnHeight, stockHeightAtPaint;
  const paint = () => {
    if (request !== rotationRequest || memo.page !== "market") return;
    const t = model.t;
    if ($("stockOverlay")) $("stockOverlay").onchange=e=>setStockOverlay(e.target.value);
    $("reviewStockAxis").onchange=e=>{
      memo.stockAxis=e.target.value;
      hideHover();
      if(rotationPlotState)renderStockPanel(rotationPlotState);
    };
    syncStockPanelVisibility(focus);
    drawnWidth = drawing.clientWidth;
    drawnHeight = drawing.clientHeight;
    stockHeightAtPaint = stockDrawing.clientHeight;
    const plot = rotationChart.draw(model, drawnWidth, drawnHeight);
    $("rotCanvas").innerHTML = plot.svg;

    $("rotReadout").textContent = rotationChart.inspect(model, t);
    $("rotRange").textContent = date(dates[plot.start]) + " — " + date(dates[t]) + " · " + plot.count + " 根";
    $("rotRange").title = "选择起止日期" +
      (plot.anchor !== null ? " · 对照线按 " + date(dates[plot.anchor]) + " 收盘对齐" : "") +
      (plot.closeOnly ? " · " + plot.closeOnly + " 日仅有收盘" : "");
    const previous = rotationPlotState;
    const sameWindow =
      previous?.model === model &&
      previous.plot.start === plot.start &&
      previous.plot.count === plot.count;
    rotationPlotState = {
      model,
      focus,
      plot,
      setRange,
      expandOlder,
      showStockHover,
      linkResults: sameWindow ? previous.linkResults : null,
      priorBreadth: sameWindow ? previous.priorBreadth : null,
    };
    updateRangeControls(model, plot);
    renderStockPanel(rotationPlotState);
    showMarketLinks(rotationPlotState, $("linkBody"));
    syncRanking(rotationPlotState);
    if (pointer) showHover(pointer);
  };
  function setRange(start, end) {
    start = Math.max(0, Math.min(limit, Math.round(start)));
    end = Math.max(start, Math.min(limit, Math.round(end)));
    if (end === model.t && end - start + 1 === model.span) return;
    model.t = end;
    model.span = memo.window = end - start + 1;
    memo.chartEnd = end === limit ? null : end + range.floor;
    paint();
  }
  paint();
  drawing.onpointerleave = stockDrawing.onpointerleave = hideHover;
  bindOverview(model, setRange, showHover);
  if (typeof ResizeObserver !== "undefined") {
    rotationObserver = new ResizeObserver(() => {
      if (
        drawing.isConnected &&
        (drawing.clientWidth !== drawnWidth ||
          drawing.clientHeight !== drawnHeight ||
          stockDrawing.clientHeight !== stockHeightAtPaint)
      ) {
        paint();
      }
    });
    rotationObserver.observe(drawing);
    rotationObserver.observe(stockDrawing);
  }
  older.disabled = false;
  older.onclick = ()=>expandOlder(null);
  async function expandOlder(wanted) {
    if (older.disabled || request!==rotationRequest)return;
    const end=model.dates[model.t];
    if (!range.more) {
      if (wanted) setRange(0,model.t);
      if(canBackfill) {
        if (wanted) await backfillFromChart(wanted,end);
        else await historyDownload("older").catch(e=>notify(e.message));
      } else if(wanted)notify("已到"+(frozenRevision?"此快照":"本地行情")+"起点 "+date(model.dates[0]));
      return;
    }
    older.disabled=true;
    older.textContent="正在读取更早日线…";
    const next=Market.chartRange(today(),memo.historyBatches+1);
    try {
      await Promise.all([Market.loadChart("ALL",next),Market.loadChart(focus,next)]);
      if(request!==rotationRequest || memo.page!=="market")return;
      memo.historyBatches++;
      if(wanted && model.dates[model.t]===end) {
        const endIndex=Market.chartDays().indexOf(end);
        memo.chartEnd=endIndex;
        memo.window=Math.min(wanted,endIndex-next.floor+1);
      }
      bindRotation(focus);
    } catch {
      if(request!==rotationRequest || memo.page!=="market")return;
      older.disabled=false;
      older.textContent="重试加载 "+range.more+" 年";
      notify("历史行情未载入，可点击或按 ↓ 重试");
    }
  }
}
function updateRangeControls(model, plot) {
  const { t, dates, limit } = model;
  const from = $("chartFrom"),
    to = $("chartTo");
  from.min = to.min = date(dates[0]);
  from.max = to.max = date(dates[limit]);
  from.value = date(dates[plot.start]);
  to.value = date(dates[t]);
  const turns=$("turnChooser"), choices=[];
  for (let i=plot.start;i<=t;i++) if(model.market[i]?.bull && model.market[i].mark===i) choices.push([dates[i],date(dates[i])]);
  turns.innerHTML=options([["","转多回放"],...choices.reverse()],"");turns.disabled=!choices.length;
  turns.onchange=()=>{const d=turns.value;turns.value="";if(d)replayTurn(d);};
  const selection = $("historySelection");
  selection.style.left = (100 * plot.start) / (limit + 1) + "%";
  selection.style.width = (100 * plot.count) / (limit + 1) + "%";
  for (const [handle, i, min, max] of [
    [$("rangeLeft"), plot.start, 0, t],
    [$("rangeRight"), t, plot.start, limit],
  ]) {
    handle.setAttribute("aria-valuemin", min);
    handle.setAttribute("aria-valuemax", max);
    handle.setAttribute("aria-valuenow", i);
    handle.setAttribute("aria-valuetext", date(dates[i]));
  }
}
function overviewPath(rows, col, limit) {
  // Keep the high and low of each pixel bin in chronological order; gaps break the path.
  const points = [];
  let lo = Infinity,
    hi = -Infinity;
  const step = Math.max(1, Math.ceil((limit + 1) / 600));
  for (let i = 0; i <= limit; ) {
    if (!Number.isFinite(rows[i][col]) || rows[i][col] <= 0) {
      if (points.length && points.at(-1) !== null) points.push(null);
      i++;
      continue;
    }
    let low = i,
      high = i,
      last = i;
    while (last + 1 <= limit && last + 1 < i + step && rows[last + 1][col] > 0) {
      last++;
      if (rows[last][col] < rows[low][col]) low = last;
      if (rows[last][col] > rows[high][col]) high = last;
    }
    lo = Math.min(lo, rows[low][col]);
    hi = Math.max(hi, rows[high][col]);
    for (const k of [...new Set([i, Math.min(low, high), Math.max(low, high), last])])
      points.push(k);
    i = last + 1;
  }
  let pen = "M",
    path = "";
  for (const i of points) {
    if (i === null) {
      pen = "M";
      continue;
    }
    path +=
      pen +
      ((600 * i) / Math.max(1, limit)).toFixed(1) +
      " " +
      (20 - (18 * (rows[i][col] - lo)) / (hi - lo || 1)).toFixed(1);
    pen = "L";
  }
  return path;
}
function bindOverview(model, setRange, showHover) {
  const { dates, limit } = model,
    rail = $("historyRail"),
    drawing = $("rotDrawing");
  $("overviewFirst").textContent = dates[0].slice(0, 4);
  $("overviewLast").textContent = dates[limit].slice(0, 4);
  $("historySpark").innerHTML =
    '<path d="' +
    overviewPath(model.sectorOverlay ? model.benchRows : model.rows, model.col, limit) +
    '" fill="none" stroke="var(--muted)" vector-effect="non-scaling-stroke"/>';
  const range = () => [Math.max(0, model.t - model.span + 1), model.t];
  function pan(start, end, shift) {
    shift = Math.max(-start, Math.min(limit - end, Math.round(shift)));
    setRange(start + shift, end + shift);
  }
  const dayIndex = (x, box) =>
    Math.max(0, Math.min(limit, Math.floor(((x - box.left) / box.width) * (limit + 1))));
  let drag = null;
  rail.onpointerdown = (e) => {
    if (e.button !== 0) return;
    const box = rail.getBoundingClientRect(),
      i = dayIndex(e.clientX, box);
    const [start, end] = range();
    const side = e.target.id;
    if (side !== "rangeLeft" && side !== "rangeRight" && (i < start || i > end))
      pan(start, end, i - (start + end) / 2);
    const [left, right] = range();
    drag = { pointer: e.pointerId, side, i, left, right, box };
    rail.setPointerCapture(e.pointerId);
  };
  rail.onpointermove = (e) => {
    if (!drag || e.pointerId !== drag.pointer) return;
    const delta = dayIndex(e.clientX, drag.box) - drag.i;
    if (drag.side === "rangeLeft") setRange(Math.min(drag.right, drag.left + delta), drag.right);
    else if (drag.side === "rangeRight")
      setRange(drag.left, Math.max(drag.left, drag.right + delta));
    else pan(drag.left, drag.right, delta);
  };
  rail.onlostpointercapture =
    rail.onpointercancel =
    rail.onpointerup =
      () => {
        drag = null;
      };
  rail.ondblclick = () => setRange(0, limit);
  for (const [id, isLeft] of [
    ["rangeLeft", true],
    ["rangeRight", false],
  ]) {
    $(id).onkeydown = (e) => {
      const [a, b] = range(),
        v = isLeft ? a : b;
      const keys = {
        ArrowLeft: v - 1,
        ArrowRight: v + 1,
        Home: isLeft ? 0 : a,
        End: isLeft ? b : limit,
      };
      if (!(e.key in keys)) return;
      e.preventDefault();
      if (isLeft) setRange(Math.min(b, keys[e.key]), b);
      else setRange(a, Math.max(a, keys[e.key]));
    };
  }
  function pickDate(input, isLeft) {
    const day = input.value.replaceAll("-", ""),
      [a, b] = range();
    if (!/^\d{8}$/.test(day) || day < dates[0] || day > dates[limit]) {
      updateRangeControls(model, rotationPlotState.plot);
      notify("可选日期 " + date(dates[0]) + " 至 " + date(dates[limit]));
      return;
    }
    const pos = isLeft ? dates.findIndex((d) => d >= day) : dates.findLastIndex((d) => d <= day);
    if (isLeft) setRange(pos, Math.max(pos, b));
    else setRange(Math.min(a, pos), pos);
    updateRangeControls(model, rotationPlotState.plot);
  }
  $("chartFrom").onchange = (e) => pickDate(e.target, true);
  $("chartTo").onchange = (e) => pickDate(e.target, false);
  for (const surface of [drawing, $("stockDrawing")]) {
    surface.onwheel = (e) => {
      if (!e.deltaY) return;
      e.preventDefault();
      const [a, b] = range(),
        n = b - a + 1,
        box = surface.getBoundingClientRect();
      let pos = Math.max(0, Math.min(1, (e.clientX - box.left) / box.width));
      const indices=surface===drawing ? null : rotationPlotState.stockChart?.marketIndices;
      if(indices) {
        const plot=rotationPlotState.plot;
        const slot=Math.floor((pos*plot.w-plot.left)*indices.length/(plot.step*plot.count));
        pos=(indices[Math.max(0,Math.min(indices.length-1,slot))]-a+0.5)/n;
      }
      const scale = Math.exp(
        Math.sign(e.deltaY) * Math.min(1, Math.abs(e.deltaY) * (e.deltaMode === 0 ? 0.008 : 0.12)),
      );
      const width = Math.max(
        1,
        Math.min(
          limit + 1,
          n + (e.deltaY > 0 ? 1 : -1) * Math.max(1, Math.round(Math.abs(n * (scale - 1)))),
        ),
      );
      const left = Math.max(0, Math.min(limit - width + 1, Math.round(a + (n - width) * pos)));
      setRange(left, left + width - 1);
    };
    let chartDrag = null;
    surface.onpointerdown = (e) => {
      if (e.button !== 0) return;
      $("rotBoard").focus({ preventScroll: true });
      showHover(e);
      const [a, b] = range();
      chartDrag = { x: e.clientX, a, b, id: e.pointerId };
      surface.setPointerCapture(e.pointerId);
    };
    surface.onpointermove = (e) => {
      showHover(e);
      if (chartDrag && chartDrag.id === e.pointerId)
        pan(chartDrag.a, chartDrag.b, (chartDrag.x - e.clientX) / rotationPlotState.plot.step);
    };
    surface.onlostpointercapture =
      surface.onpointercancel =
      surface.onpointerup =
        () => {
          chartDrag = null;
        };
  }
}
function rotationKey(e) {
  if (
    memo.page !== "market" ||
    !rotationPlotState ||
    $("dialog").open ||
    e.altKey ||
    e.ctrlKey ||
    e.metaKey ||
    e.shiftKey ||
    e.target?.closest?.("input,textarea,select,button,a,summary,[contenteditable=true]")
  )
    return;
  const { model, plot, setRange } = rotationPlotState;
  if(e.key==="ArrowDown") {
    e.preventDefault();
    const wanted=Math.max(plot.count+1,Math.ceil(plot.count*1.5));
    if(wanted>model.t+1)return rotationPlotState.expandOlder(wanted);
    setRange(model.t-wanted+1,model.t);
    return;
  }
  const next = rotationChart.navigate(e.key, model.t, plot.count, model.limit + 1);
  if (!next) return;
  e.preventDefault();
  setRange(next.t - next.span + 1, next.t);
}
const industrySorts = {
  alpha:["超沪深300","pp"],name:["行业名称",""],shape:["N 型结构",""],
  riseThenRelative5: ["上升 N 优先 · 五日超额", "pp"],
  relative5: ["五日相对市场", "pp"],
  up: ["涨日平均超额", "pp"],
  down: ["跌日平均超额", "pp"],
  delta: ["活跃市值增量", "亿"],
  ret: ["当日涨跌", "%"],
  rel: ["当日相对市场", "pp"],
  five: ["五日涨跌", "%"],
  slope: ["白线斜率", "%"],
  flow: ["当日大单净额", "亿"],
  net5: ["五日大单净额", "亿"],
};
const industryFilters = [
  ["all", "全部形态"], ["rise", "上升 N"], ["fall", "下降 N"],
  ["strong", "强于市场"], ["weak", "弱于市场"],
];
let rankedIndustries = [], industryQuery = "", industryScrollTop = 0;

function industryInfo(s, base) {
  const {t, col} = memo;
  const r = TSeries[s][t],
    v = subSeries(s, col, t),
    f = D.flowWindow(TSeries[s], t),
    tr = Market.trend(s, col)[t];
  const relative = rotationChart.strength(v.five, base.five);
  return {
    relative,
    relative5: relative.rel,
    participation: rotationChart.participation(
      Market.trend(s, col),
      Market.trend("ALL", col),
      t,
    ),
    s,
    tr,
    delta: v.delta,
    flow: r[2],
    five: v.five,
    net5: f.sum,
    slope: tr.slope,
    ret: v.ret,
    rel: D.number(v.ret) && D.number(base.ret) ? v.ret - base.ret : null,
  };
}
function industryMetric(info, key = memo.sort) {
  if(key==="alpha")return excess(sectorReturn(info.s)[0],rankView?.data?.market);
  if(key==="name")return sname(info.s);
  if(key==="shape")return info.tr.n;
  if (key === "riseThenRelative5") return info.relative5;
  if (key === "up" || key === "down") return info.participation[key];
  return info[key];
}
function compareIndustries(a, b) {
  if (memo.sort === "riseThenRelative5") {
    const priority = Number(b.tr.n === 1) - Number(a.tr.n === 1);
    if (priority) return -memo.sortDir*priority;
  }
  return compareValue(industryMetric(a),industryMetric(b),memo.sortDir,a.s,b.s);
}
function industryReadout(info) {
  const p = info.participation;
  return comparisonReadout([
    ["五日相对市场 · " + info.relative.label, signed(info.relative5, " pp")],
    ["涨日超额 · " + p.upDays + " 天", signed(p.up, " pp")],
    ["跌日超额 · " + p.downDays + " 天", signed(p.down, " pp")],
  ], "近 20 个交易日按市场涨跌分组，超额为行业与市场的涨幅之差，单位为百分点。");
}
function comparisonReadout(cells, title = "") {
  return '<div class="industry-readout" title="' + esc(title) + '">' +
    cells.map(([label, value]) => '<div><small>' + label + '</small><b>' + value + '</b></div>').join("") + "</div>";
}
function industryRows(metric) {
  return rankedIndustries.map((x) => `
    <button type="button" class="industry-row" data-act="focus" data-val="${esc(x.s)}"
      title="${esc(sname(x.s))} · ${x.relative.label} · ${esc(memberBasis(x.s))}" aria-pressed="${memo.sector === x.s}">
      <span class="industry-name"><b>${esc(sname(x.s))}</b><small>${sectorReturn(x.s)[1]||""}</small></span>
      <span class="industry-shape">${rotationChart.mini(x.tr, TCatalog.days)}</span>
      <span>${signed(x.participation.up)}</span><span>${signed(x.participation.down)}</span>
      <strong>${signed(industryMetric(x, metric))}</strong>
    </button>`).join("") || '<p class="empty">没有符合条件的行业</p>';
}
function updateIndustryRank() {
  const list=$("industryList");
  if(!list)return;
  rankedIndustries.sort(compareIndustries);
  list.innerHTML=industryRows(memo.industryValue);
  const choices=[["","全市场"],...rankedIndustries.map(x=>[x.s,sname(x.s)])];
  if(memo.sector&&!choices.some(([k])=>k===memo.sector))choices.push([memo.sector,sname(memo.sector)+"（筛选外）"]);
  $("industrySelect").innerHTML=options(choices,memo.sector);
  $("rankPeriod").textContent=rankCaption();
  $("rankPeriod").title=(rankView?.data?.errors||[]).join(" · ") || "两级超额使用同一区间。行业优先取申万行情，缺数时按当日在籍有效成分等权逐日复利。";
  const top=rankedIndustries[0];
  if(!industryChosen && memo.sort==="alpha" && top && D.number(industryMetric(top)) && memo.sector!==top.s){
    showIndustry(top.s);return;
  }
  syncIndustrySelection();
}
function industryHeaders() {
  const metric=memo.industryValue, [label,unit]=industrySorts[metric];
  const header=(caption,key,title)=>sortHeader("industrySort",key,caption,memo.sort,memo.sortDir,title);
  return header("行业","name")+header("N 型","shape","复盘日已确认的 N 型结构")+
    header("涨日 pp","up","近20个交易日中，全市场活跃市值上涨日的行业涨跌幅减全市场涨跌幅，取平均，单位为百分点")+header("跌日 pp","down","近20个交易日中，全市场活跃市值下跌日的行业涨跌幅减全市场涨跌幅，取平均；正值表示相对抗跌")+
    header(label.replace("五日相对市场","五日超额")+(unit?" "+unit:""),metric,metric==="alpha"?"行业区间收益减沪深300，百分点":label);
}
function industryPicker() {
  const {level,parent,rotationFilter,sort,sector}=memo;
  const metric=memo.industryValue;
  const index=rankedIndustries.findIndex(x=>x.s===sector);
  // Keep an out-of-filter selection identifiable when refining the ranking.
  const choices = [["", "全市场"], ...rankedIndustries.map((x) => [x.s, sname(x.s)])];
  if (sector && index < 0) choices.splice(1, 0, [sector, sname(sector) + "（筛选外）"]);
  return '<aside class="panel industry-picker" aria-label="行业轮动">' +
    '<div class="picker-title"><h2>行业轮动 <small>' + rankedIndustries.length + ' · ' + date(TCatalog.days[memo.t]) + '</small></h2>' +
    '<small id="pickerHint">列表 ↑ ↓ 切换行业</small><div class="picker-actions">' +
    '<button class="market-choice" id="marketChoice" data-act="unfocus" aria-pressed="' + !sector + '">全市场</button>' +
    '<button type="button" id="mobileFilters" aria-controls="industryFilters" aria-expanded="' +
    !!memo.indFiltersOpen + '">筛选</button><button type="button" id="industryPrev" aria-label="上一行业" title="上一行业">‹</button>' +
    '<button type="button" id="industryNext" aria-label="下一行业" title="下一行业">›</button></div></div>' +
    '<div class="industry-filters" id="industryFilters"' + (memo.indFiltersOpen ? ' data-open' : '') + '><div>' +
    switches([["L1", "申万一级"], ["L2", "二级"], ["L3", "三级"]], "level", level) +
    '<select id="industryFilter" aria-label="行业形态与强弱筛选">' + options(industryFilters, rotationFilter) +
    '</select></div><div><form id="industrySearchForm"><input type="search" id="indSearch" aria-label="行业名称或代码" placeholder="行业名称或代码" value="' +
    esc(memo.indSearch || "") + '"><button aria-label="查询行业">查询</button></form>' +
    '<select id="sort" aria-label="行业排序">' + options(Object.entries(industrySorts).map(([key, [label]]) => [key, label+(key===sort?(memo.sortDir===1?" ↑":" ↓"):"")]), sort) + '</select></div>' +
    (parent ? btn("allsectors", "清除上级筛选 · " + sname(parent)) : "") + '</div>' +
    '<div class="industry-mobile-select"><select id="industrySelect" aria-label="选择对比行业">' +
    options(choices, sector) + '</select></div><div class="industry-columns" id="industryColumns">'+industryHeaders()+
    '</div><div id="rankPeriod" class="rank-period">'+esc(rankCaption())+'</div><div class="industry-list" id="industryList" role="group" aria-label="行业排名">'+
    industryRows(metric)+'</div><p class="industry-empty-mobile"'+(rankedIndustries.length?' hidden':'')+'>没有符合条件的行业</p></aside>';
}
function syncIndustrySelection(reveal = false, takeFocus = false) {
  const i = rankedIndustries.findIndex((x) => x.s === memo.sector);
  $("industryPrev").disabled = i <= 0;
  $("industryNext").disabled = i + 1 >= rankedIndustries.length;
  $("marketChoice").setAttribute?.("aria-pressed", String(!memo.sector));
  $("industrySelect").value = memo.sector;
  $("pickerHint").textContent = memo.sector && i < 0 ? "当前图表行业在筛选外" : "列表 ↑ ↓ 切换行业";
  const list = $("industryList");
  for (const row of list.querySelectorAll?.(".industry-row") || []) {
    const selected = row.dataset.val === memo.sector;
    row.setAttribute("aria-pressed", String(selected));
    row.tabIndex = (selected || (i < 0 && row === list.firstElementChild)) ? 0 : -1;
    if (!selected || !reveal) continue;
    // Scroll only the ranking. The chart and the document must stay in place.
    const box = row.getBoundingClientRect(), bounds = list.getBoundingClientRect();
    if (box.top < bounds.top) list.scrollTop += box.top - bounds.top;
    else if (box.bottom > bounds.bottom) list.scrollTop += box.bottom - bounds.bottom;
    if (takeFocus) row.focus({preventScroll:true});
  }
}
function showIndustry(s, reveal = false, takeFocus = false) {
  if (s !== memo.sector) {memo.compareStock = "";memberChosen=false;}
  memo.sector = s;
  const info = s && (rankedIndustries.find((x) => x.s === s) ||
    industryInfo(s, subSeries("ALL", memo.col, memo.t)));
  $("marketChart").innerHTML = rotationPanel(s || "ALL", info);
  bindRotation(s || "ALL");
  const analysis = $("marketChart").parentElement;
  if (analysis?.scrollTop && $("rotDrawing").getBoundingClientRect().bottom < analysis.getBoundingClientRect().top) {
    analysis.scrollTop = 0;
  }
  syncIndustrySelection(reveal, takeFocus);
}
function stepIndustry(step, from = memo.sector, takeFocus = false) {
  const i = rankedIndustries.findIndex((x) => x.s === from);
  const next = rankedIndustries[i + step];
  if (next) {industryChosen=true;showIndustry(next.s,true,takeFocus);}
}
function bindIndustryPicker() {
  $("industryPrev").onclick = () => stepIndustry(-1);
  $("industryNext").onclick = () => stepIndustry(1);
  $("industrySelect").onchange = e=>{industryChosen=true;showIndustry(e.target.value,true);};
  $("industryList").onscroll = (e) => { industryScrollTop = e.currentTarget.scrollTop; };
  $("industryList").onkeydown = (e) => {
    if (!["ArrowUp", "ArrowDown"].includes(e.key) || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    const row = e.target.closest(".industry-row");
    if (!row) return;
    e.preventDefault();
    e.stopPropagation();
    stepIndustry(e.key === "ArrowUp" ? -1 : 1, row.dataset.val, true);
  };
  $("mobileFilters").onclick = () => {
    memo.indFiltersOpen = !memo.indFiltersOpen;
    $("industryFilters").toggleAttribute("data-open", memo.indFiltersOpen);
    $("mobileFilters").setAttribute("aria-expanded", String(memo.indFiltersOpen));
  };
  $("industrySearchForm").onsubmit = (e) => {
    e.preventDefault();
    memo.indSearch = $("indSearch").value.trim();
    render();
    $("indSearch").focus?.({preventScroll:true});
  };
  $("industryFilter").onchange = (e) => { memo.rotationFilter = e.target.value; render(); };
  $("sort").onchange = e=>setIndustrySort(e.target.value,false);
  syncIndustrySelection();
}
function setIndustrySort(key,toggle) {
  if(!industrySorts[key])return;
  memo.sortDir=toggle && memo.sort===key?-memo.sortDir:key==="name"?1:-1;
  memo.sort=key;
  if(!["name","shape","up","down"].includes(key))memo.industryValue=key==="riseThenRelative5"?"relative5":key;
  $("industryColumns").innerHTML=industryHeaders();
  $("sort").innerHTML=options(Object.entries(industrySorts).map(([k,[label]])=>[k,label+(k===key?(memo.sortDir===1?" ↑":" ↓"):"")]),key);
  $("sort").value=key;
  updateIndustryRank();
  $("industryList").scrollTop=0;
  if(toggle)$("industryColumns").querySelector?.('[data-val="'+key+'"]')?.focus({preventScroll:true});
}
let firstReview = true;
function marketPage() {
  const {t, col} = memo;
  const a = subSeries("ALL", 0, t), b = subSeries("ALL", 1, t);
  const base = col ? b : a, ts = Market.trend("ALL", col)[t];
  const needle = (memo.indSearch || "").trim();
  const query = JSON.stringify([memo.level, memo.parent, needle, memo.rotationFilter, memo.sort]);
  const listTop = query === industryQuery ? ($("industryList")?.scrollTop ?? industryScrollTop) : 0;
  industryScrollTop = listTop;
  industryQuery = query;
  rankedIndustries = Object.keys(TCatalog.sectors)
    .filter((s) => TCatalog.sectors[s].level === memo.level &&
      (!memo.parent || TCatalog.sectors[s].parent === memo.parent) &&
      (!needle || s.includes(needle) || sname(s).includes(needle)))
    .map((s) => industryInfo(s, base))
    .filter(({tr, relative5}) => {
      if (memo.rotationFilter === "rise") return tr.n === 1;
      if (memo.rotationFilter === "fall") return tr.n === -1;
      if (memo.rotationFilter === "strong") return relative5 > 0;
      if (memo.rotationFilter === "weak") return relative5 < 0;
      return true;
    })
    .sort(compareIndustries);
  if(firstReview) {
    memo.sector=rankedIndustries.find(x=>TSeries[x.s][t]?.[3]>0)?.s || rankedIndustries[0]?.s || "";
    memo.compareStock="";memberChosen=false;firstReview=false;
  }
  const focus = memo.sector || "ALL";
  const info = memo.sector && (rankedIndustries.find((x) => x.s === memo.sector) || industryInfo(focus, base));
  const nlabel = rotationChart.structure(ts);
  const why =
    ts.bull === true
      ? "多头区间"
      : ts.bull === false
        ? "空头区间"
        : "起点待确认";
  $("view").innerHTML =
    '<div class="kpis market-tape" aria-label="全市场收盘概况">' +
    kpi(
      "量能活跃市值 / 亿",
      fmt(a.value),
      signed(a.delta) + "（" + sign(a.ret) + "%）",
    ) +
    kpi(
      "活筹市值 / 亿",
      fmt(b.value),
      signed(b.delta) + "（" + sign(b.ret) + "%）",
    ) +
    kpi(
      "市场结构",
      why,
      nlabel +
        " · " +
        (ts.mark === null
          ? "起点待确认"
          : date(TCatalog.days[ts.mark]) + " 触发"),
    ) +
    '</div><div class="market-workspace"><div class="market-sidebar">' + industryPicker() +
    '<aside class="link-picker" aria-label="三级联动"><h2>三级联动</h2><div id="linkBody"></div></aside></div>' +
    '<div class="market-analysis" role="region" aria-label="走势与市场概览"><div id="marketChart">' +
    rotationPanel(focus, info) + '</div><section id="stockCompare" aria-label="个股对照" hidden>' +
    '<div class="stock-tools"><h2 id="stockTitle"></h2><span id="reviewWatch"></span><select id="reviewStockAxis" aria-label="个股时间轴">'+
    options([["market","对齐市场"],["stock","个股连排"]],memo.stockAxis)+'</select>' + overlaySelect("stockOverlay") + '<span class="stock-line-legend" id="stockLegend">' + overlayLegend() +
    '</span></div>' +
    '<div class="stock-caption"><div id="stockDayValues"></div><div id="stockReadout"></div></div><div id="stockDrawing" tabindex="0" aria-label="个股日线与信号，同主图缩放">' +
    '<div id="stockCanvas"></div><div id="stockHover" class="chart-tip" role="tooltip" hidden></div></div></section></div></div>';

  bindRotation(focus);
  bindIndustryPicker();
  $("industryList").scrollTop = listTop;
}
async function sectorDetail(s) {
  const t = memo.t,
    d = today(),
    r = TSeries[s][t],
    v = subSeries(s, memo.col, t),
    base = subSeries("ALL", memo.col, t),
    tr = Market.trend(s, memo.col)[t],
    mk = Market.trend("ALL", memo.col)[t],
    level = TCatalog.sectors[s].level;
  const members = TCatalog.stocks.filter((st) =>
    Market.members(st, d).includes(s),
  );
  modal(sname(s) + " · 行业复盘", "<p>正在读取成分日线…</p>");
  const seq = modalSeq;
  await Promise.all(
    [...new Set(members.map((st) => st[2]))].map((b) =>
      Market.loadStock(members.find((x) => x[2] === b)[0]),
    ),
  );
  if (modalSeq !== seq) return;
  const list = members
    .map((st) => ({ st, q: Market.quote(st[0], t) }))
    .filter((x) => x.q)
    .sort((x, y) => (y.q.flow ?? -Infinity) - (x.q.flow ?? -Infinity));
  const note = book()
    .notes.filter((n) => n.sector === s && n.day <= d)
    .slice(-5);
  const lead = D.gate(
    Market.trend("ALL", memo.col),
    Market.trend(s, memo.col),
    t,
    TSeries[s],
  );
  const timing = lead.B ? mk.mark - tr.turn + " 个交易日" : lead.bReason;
  modal(
    sname(s) + " · " + level,
    '<div class="actions">' +
      btn("compareSector", "与全市场叠图", s) +
      btn("scope", "在此行业选股", s, "primary") +
      (level !== "L3" ? btn("drill", "查看下一级", s) : "") +
      btn("hypothesis", "记录行业假设", s) +
      '</div><div class="split"><div class="mini">活跃市值变化<p class="big">' +
      signed(v.delta, " 亿") +
      "</p><p>占全市场增量 " +
      (base.delta === 0
        ? "无定义"
        : D.number(base.delta) && D.number(v.delta)
          ? sign((v.delta / base.delta) * 100) + "%"
          : "—") +
      " · 等权股价涨跌 " +
      signed(r[6], "%") +
      " · 白线三日斜率 " +
      signed(tr.slope, "%") +
      " · 活跃市值当日相对市场 " +
      signed(
        D.number(v.ret) && D.number(base.ret) ? v.ret - base.ret : null,
        "pp",
      ) +
      '</p></div><div class="mini">行业确认时点<p>' +
      esc(timing) +
      "</p><p>转折发生 " +
      date(TCatalog.days[tr.occ]) +
      "　可确认 " +
      date(TCatalog.days[tr.turn]) +
      '</p></div></div><p class="note">资金覆盖 ' +
      r[5] +
      " / " +
      r[3] +
      "；有效行业成员 " +
      members.length +
      " 只。全市场该日未映射到本层级的净额 " +
      unmapped(level, t) +
      " 亿元。原版贡献比为行业大单净额 ÷ 全市场量能口径活跃市值变化：" +
      fmt(contribution(r[2], subSeries("ALL", 0, t).delta)) +
      "%。</p>" +
      sectorContext(s, t) +
      note
        .map(
          (n) => '<p class="help">' + date(n.day) + "　" + esc(n.text) + "</p>",
        )
        .join("") +
      table(
        ["有效成分", "涨跌", "收盘", "J", "大单净额 / 亿"],
        list.map(({ st, q }) => [
          btn("stock", st[1] + " " + st[0], st[0], "link"),
          signed(q.pct, "%"),
          fmt(q.c),
          fmt(q.j),
          signed(q.flow),
        ]),
      ),
  );
}
function contribution(flow, delta) {
  return D.number(flow) && D.number(delta) && delta !== 0
    ? (flow / delta) * 100
    : null;
}
function sectorContext(s, t) {
  const start = Math.max(0, t - 39),
    labels = TCatalog.days.slice(start, t + 1),
    col = memo.col;
  const lines = [
    ["ALL", "全市场", "var(--blue)"],
    [s, sname(s), "var(--gold)"],
  ].map(([id, name, color]) => {
    const vals = TSeries[id].slice(start, t + 1).map((r) => r[col]),
      base = vals.find((x) => x > 0);
    return { name, color, values: vals.map((x) => D.pct(x, base)) };
  });
  const a = Math.max(0, t - 4);
  return (
    chart(lines, labels, "首日归零 · %", 145) +
    table(
      ["最近五日", "已覆盖大单净额 / 亿", "资金覆盖", "上涨 / 有效"],
      TSeries[s]
        .slice(a, t + 1)
        .map((row, j) => [
          date(TCatalog.days[a + j]),
          signed(row[2]),
          row[5] + " / " + row[3],
          row[4] + " / " + row[7],
        ]),
    )
  );
}
function unmapped(level, t) {
  const sum = TSeries.ALL[t][2];
  if (sum === null) return "—";
  let assigned = 0;
  for (const s of Object.keys(TSeries))
    if (TCatalog.sectors[s]?.level === level) assigned += TSeries[s][t][2] || 0;
  return sign(sum - assigned);
}
const methodText = {
  wide: "趋势回踩初筛。J＜15，且连续十根日线白线高于黄线。仍需核对前面是否上攻、回落是否缩量、参照低点是否守住。",
  course:
    "在历史宽表上把 J 收紧到＜13。J＝14 时宽表通过、课程低 J 未通过。前期强弱与小 K 需要结合日线判断。",
  strict:
    "历史宽表加上收盘高于黄线、总市值＞100 亿元。归档总市值按当时可得的最近总股本快照乘当日收盘估算。",
  b2: "过去十根日线曾入围 B1 宽表，J 拐头且＜55、涨幅 3%～5%、量高于前一日。此区间为机械实验参数，人工核对前次 B1 及阳线质量。",
  brick:
    "用于轮动补涨。检查前砖下跌、当砖为正、增量严格超过前降幅的 70%，昨今收盘均在黄线上，白＞黄，今收＜白×1.02 且＜50 元。",
  needle:
    "主升短洗。3 日短端≤20、21 日长端≥70。高点取窗口最高收盘，低点取最低价。请核对主线、缩量与结构低点。",
  longneedle:
    "通达信下 30 两线。短端≤30、长端≥85。亮针后复核主升背景、空间和承接。",
  displayneedle:
    "同花顺下 20 副图。短端≤20、长端≥60。短 18、长 65 可亮副图，但达不到长端≥70 的选股版。",
  dd: "仅列收盘跌破前一有效日低点的机械提示。判断 DD 还要看前期位置、已有利润和参照 K。S1 看加速后的巨量阴，S2 看双头反抽，S3 看较弱反抽。",
};
const scanStudies=[
  {id:"volume",name:"成交量",lines:[],levels:[0]},
  {id:"kdj",name:"KDJ",lines:[["k","K","var(--stock-white)"],["d","D","var(--stock-yellow)"],["j","J","var(--violet)"]],levels:[20,80]},
  {id:"macd",name:"MACD",lines:[["dif","DIF","var(--stock-white)"],["dea","DEA","var(--stock-yellow)"]],levels:[0]},
  {id:"needle",name:"单针",lines:[["short","短 3","var(--stock-white)"],["long","长 21","var(--up)"]]},
  {id:"brick",name:"红砖",lines:[],levels:[0]}
];
let scanCodes=[],scanState=null,scanResize=null,scanListObserver=null,scanPick=0;
const lotsFormat=new Intl.NumberFormat("zh-CN",{maximumFractionDigits:2});
function scanThresholds() {
  return memo.rule==="longneedle"?[30,85]:memo.rule==="needle"?[20,70]:[20,60];
}
// Warm recursive indicators from the entire available segment. Scrolling only slices the finished series.
function scanTechnical(days,quoteAt,base,legacy) {
  let highs=[],lows=[],k=50,d=50,fast=null,slow=null,dea=0,previousBrick=null,previousDif=null;
  return days.map((day,i)=>{
    const q=quoteAt(i);
    if(!q)return null;
    const volume=D.number(q.vol)&&q.vol>=0?q.vol:null;
    const up=D.number(q.o)&&D.number(q.c)?q.c>=q.o:null;
    const bar=frontBar(q,day,legacy,base);
    if(!bar){
      highs=[];lows=[];k=d=50;fast=slow=null;dea=0;previousBrick=previousDif=null;
      return {volume,up};
    }
    const [,high,low,close]=bar;
    highs.push(high);lows.push(low);
    if(highs.length>9){highs.shift();lows.shift();}
    const hi=Math.max(...highs),lo=Math.min(...lows),rsv=hi>lo?100*(close-lo)/(hi-lo):50;
    k=(2*k+rsv)/3;d=(2*d+k)/3;
    fast=fast==null?close:fast+(close-fast)*2/13;
    slow=slow==null?close:slow+(close-slow)*2/27;
    const dif=fast-slow;
    dea+=(dif-dea)*2/10;
    const sameBasis=q.method===(base.factor>0?1:2);
    const exact=sameBasis&&D.number(q.k)&&D.number(q.d)&&D.number(q.j);
    const scale=close/q.c;
    const row={volume,up,k:exact?q.k:k,d:exact?q.d:d,j:exact?q.j:3*k-2*d,
      dif:sameBasis&&D.number(q.dif)?q.dif*scale:dif,dea:sameBasis&&D.number(q.dea)?q.dea*scale:dea,
      hist:sameBasis&&D.number(q.hist)?q.hist*scale:2*(dif-dea),short:q.short,long:q.long,
      brick:q.brick,previousBrick,previousDif,exact:exact&&D.number(q.hist)};
    previousBrick=q.brick;previousDif=row.dif;
    return row;
  });
}
function scanStudyPlot(study,values,geometry) {
  const {w,left,right,step}=geometry,h=Math.max(28,geometry.height||84),top=5,bottom=h-5;
  const [shortCut,longCut]=scanThresholds();
  const levels=study.id==="needle"?[shortCut,shortCut===30?85:80]:study.levels;
  const extent=[...levels];
  for(const v of values) {
    if(!v)continue;
    for(const [key] of study.lines)if(D.number(v[key]))extent.push(v[key]);
    if(study.id==="volume" && D.number(v.volume))extent.push(v.volume);
    if(study.id==="macd" && D.number(v.hist))extent.push(v.hist);
    if(study.id==="brick")for(const n of [v.brick,v.previousBrick])if(D.number(n))extent.push(n);
  }
  if(study.id==="needle")extent.push(-30,100);
  const lo=Math.min(...extent),hi=Math.max(...extent);
  const axisLevels=study.id==="volume" && hi>0?[hi,0]:levels;
  const axisText=n=>study.id==="volume" && n>=10000?fmt(n/10000,1)+"万":String(n);
  const y=v=>bottom-(v-lo)*(bottom-top)/(hi-lo||1),x=i=>left+(i+.5)*step;
  let svg='<svg class="scan-study-plot" role="img" aria-label="'+study.name+'逐日指标" viewBox="0 0 '+w+' '+h+'" preserveAspectRatio="none">';
  for(const n of axisLevels)svg+='<path d="M'+left+' '+y(n)+'H'+right+'" stroke="var(--gridline)" stroke-dasharray="3 3"/><text x="'+(left-3)+'" y="'+Math.min(h-2,Math.max(10,y(n)+3))+ '" text-anchor="end">'+axisText(n)+'</text>';
  const bar=(i,from,to,tone,marker)=>{
    const width=Math.max(.8,Math.min(16,step*.72)),height=Math.abs(y(to)-y(from));
    svg+='<rect data-bar="'+marker+'" x="'+(x(i)-width/2)+'" y="'+Math.min(y(from),y(to))+'" width="'+width+'" height="'+Math.max(.8,height)+'" fill="'+tone+'"/>';
  };
  values.forEach((v,i)=>{
    if(!v)return;
    if(study.id==="volume" && v.volume>0) {
      const color=v.up===null?"var(--muted)":v.up?"var(--up)":"var(--down)";
      bar(i,0,v.volume,color,"volume");
    }
    if(study.id==="macd" && D.number(v.hist)) {
      const crossUp=v.previousDif!=null && v.previousDif<=0 && v.dif>0;
      const crossDown=v.previousDif!=null && v.previousDif>=0 && v.dif<0;
      bar(i,0,v.hist,crossUp?"var(--up-highlight)":crossDown?"var(--down-highlight)":v.hist>=0?"var(--up)":"var(--down)","macd");
    }
    if(study.id==="brick" && D.number(v.brick) && D.number(v.previousBrick) && v.brick!==v.previousBrick)
      bar(i,v.previousBrick,v.brick,v.brick>v.previousBrick?"var(--up)":"var(--down)","brick");
    if(study.id==="needle" && D.number(v.short)&&D.number(v.long)&&v.short<=shortCut&&v.long>=longCut)
      bar(i,0,-30,"var(--stock-yellow)","needle");
  });
  for(const [key,label,color] of study.lines)
    svg+=stockTrendPath(values.map(v=>v?.[key]),x,y,{field:key,label,name:study.name,color});
  const presentKey={volume:"volume",brick:"brick"}[study.id];
  if(!values.some(v=>v && (presentKey?D.number(v[presentKey]):study.lines.some(([k])=>D.number(v[k])))))
    svg+='<text x="'+((left+right)/2)+'" y="45" text-anchor="middle">本窗口缺少指标数据</text>';
  return svg+'</svg>';
}
function scanReadout(state,index) {
  const {days,tech,quoteAt,chart,start}=state,point=chart.points[index-start],bar=point?.bar;
  const v=tech[index],q=quoteAt(index);
  $("scanDay").textContent=date(days[index])+'　开 '+fmt(bar?.[0])+'　高 '+fmt(bar?.[1])+'　低 '+fmt(bar?.[2])+'　收 '+fmt(bar?.[3])+
    '　涨跌 '+sign(q?.pct)+(D.number(q?.pct)?'%':'')+'　'+lineValues(point)+stockGapText(state.gaps[index]);
  for(const study of scanStudies) {
    const parts=study.lines.map(([key,label])=>label+' '+fmt(v?.[key]));
    if(study.id==="volume")parts.push(D.number(v?.volume)?lotsFormat.format(v.volume)+" 手":"— 手");
    if(study.id==="macd")parts.push("柱 "+fmt(v?.hist,3));
    if(study.id==="brick")parts.push("砖值 "+fmt(v?.brick),"变化 "+sign(excess(v?.brick,v?.previousBrick)));
    if(study.id==="needle"){const [a,b]=scanThresholds();parts.push("亮针 ≤"+a+" / ≥"+b);}
    $("scanValue-"+study.id).textContent=parts.join("　");
  }
}
function drawScan(state) {
  if(scanState!==state || !state.days?.length)return;
  const {days,quoteAt,base,legacy}=state,board=$("scanCharts"),price=$("scanPrice");
  let t=days.indexOf(state.end);
  if(t<0){
    t=days.findIndex(d=>d>state.end);
    t=t<0?days.length-1:Math.max(0,t-1);
  }
  const start=Math.max(0,t-state.span+1),count=t-start+1;
  const w=Math.max(300,board.clientWidth||800),left=w<480?38:50,right=w-12,step=(right-left)/count;
  const plot={start,count,w,left,right,step};
  const model={dates:days,t,offset:0,market:state.market};
  const chart=stockPanelChart({model,plot,height:Math.max(135,price.clientHeight||215),priceOnly:true,quoteAt,gaps:state.gaps},state.code,null,legacy,base);
  price.innerHTML=chart.svg;
  const values=state.tech.slice(start,t+1);
  for(const study of scanStudies){
    if(memo.scanFocus && memo.scanFocus!==study.id)continue;
    const pane=$("scanPlot-"+study.id);
    pane.innerHTML=scanStudyPlot(study,values,{...plot,height:pane.clientHeight});
  }
  Object.assign(state,{chart,start,t,plot});
  $("scanHistoryStatus").textContent=chart.priceSource+' · '+date(days[start])+' 至 '+date(days[t])+' · '+count+' 根'+(values.some(v=>v?.exact===false)?" · KDJ/MACD 含快照预热":"");
  const hover=state.hoverDay?days.indexOf(state.hoverDay):-1;
  const cross=$("scanCross");
  cross.hidden=hover<start || hover>t;
  if(!cross.hidden)cross.style.left=100*(left+(hover-start+.5)*step)/w+"%";
  scanReadout(state,cross.hidden?t:hover);
  board.onpointermove=e=>{
    const drag=state.drag;
    if(drag && e.pointerId===drag.id) {
      const pixels=e.clientX-drag.x;
      if(!drag.moved && Math.abs(pixels)>=4){
        drag.moved=true;
        board.setPointerCapture?.(e.pointerId);
        board.setAttribute("data-dragging","true");
      }
      if(drag.moved){
        const anchor=days.indexOf(drag.end);
        const target=Math.max(drag.count-1,Math.min(days.length-1,anchor-Math.round(pixels/drag.step)));
        state.hoverDay=null;
        if(target!==t){state.end=days[target];drawScan(state);}
        return;
      }
    }
    const rect=board.getBoundingClientRect(),pos=(e.clientX-rect.left)*w/rect.width;
    const i=Math.max(0,Math.min(count-1,Math.floor((pos-left)/step)));
    state.hoverDay=days[start+i];
    $("scanCross").hidden=false;$("scanCross").style.left=100*(left+(i+.5)*step)/w+"%";
    scanReadout(state,start+i);
  };
  board.onpointerleave=()=>{if(state.drag?.moved)return;state.drag=null;state.hoverDay=null;$("scanCross").hidden=true;scanReadout(state,t);};
}
function buildScanSeries(state) {
  if(state!==scanState)return;
  const calendar=new Set(state.calendar),dayIndex=new Map(TCatalog.days.map((d,i)=>[d,i]));
  for(const d of state.raw?.keys() || [])if(d<=state.day)calendar.add(d);
  const sessions=[...calendar].sort();
  const {days,rows,gaps}=stockSessions(sessions,i=>{
    const d=sessions[i], idx=dayIndex.get(d);
    const packed=idx==null?null:Market.quote(state.code,idx),raw=state.raw?.get(d);
    if(!packed)return raw;
    if(!raw)return packed;
    const q={...packed};
    for(const [k,value] of Object.entries(raw))if(value!=null && (k!=="method" || value>0))q[k]=value;
    return q;
  },sessions.length-1);
  const quoteAt=i=>rows[i];
  const base=rows.length ? frontBase(rows.at(-1),days.at(-1),state.legacy) : null;
  const market=days.map(d=>state.regimes.get(d));
  Object.assign(state,{days,gaps,quoteAt,base,market,tech:scanTechnical(days,quoteAt,base,state.legacy)});
  drawScan(state);
}
async function scanHistory(state,older) {
  if(state.pending) {
    await state.pending;
    if(!older || state!==scanState)return;
  }
  if(older&&state.full)return;
  const all=Market.chartDays(), range=Market.chartRange(state.day,state.batches+(older?1:0));
  const publishedStart=all[range.floor];
  const local=localHTTP()&&!frozenRevision;
  const needPrices=local && (TCatalog.seedEnd || !snapshotBase(state.code,memo.t));
  let start=publishedStart;
  if(older && state.first && publishedStart>=state.first) {
    if(!local || state.first<=chartFloor()){state.full=true;return;}
    start=String(Number(state.first.slice(0,4))-3)+"0101";
    if(start<chartFloor())start=chartFloor();
  }
  state.pending=(async()=>{
    // Market regimes come from the same seeded three-year pages as today's review.
    const [market,raw,legacy]=await Promise.allSettled([Market.loadChart("ALL",range),
      local?stockArchive(state.code,"raw",start,state.day):null,
      needPrices?stockArchive(state.code,"legacy",start,state.day):null]);
    if(state!==scanState)return;
    if(market.status==="fulfilled"){
      state.marketSource=market.value;
      state.marketDates=all.slice(range.floor);
      state.regimes=scanRegimes(state);
    }
    if(local && raw.status==="rejected"){
      $("scanHistoryStatus").textContent+=" · 完整个股库暂不可用";
      return;
    }
    state.raw=raw.value;
    if(legacy.status==="fulfilled")state.legacy=legacy.value;
    const earliest=state.raw?.keys().next().value;
    const first=earliest && earliest<state.packedStart?earliest:state.packedStart;
    state.calendar=all.filter(d=>d>=first && d<=state.day);
    state.first=start;
    if(older)state.batches++;
    state.full=local?start===chartFloor():first<=state.packedStart;
    buildScanSeries(state);
  })();
  try {await state.pending;}finally{state.pending=null;}
}
function scanRegimes(state){
  const dates=state.marketDates || TCatalog.days;
  const trends=state.marketSource?state.marketSource.trend(memo.col):Market.trend("ALL",memo.col);
  return new Map(dates.map((day,i)=>[day,trends[i]]));
}
function setScanLayout() {
  const solo=memo.scanFocus;
  $("scanCharts").setAttribute("data-solo",String(Boolean(solo)));
  for(const {id} of scanStudies){
    const panel=$("scanPanel-"+id);
    panel.hidden=Boolean(solo && solo!==id);
    panel.title=solo?"双击恢复全部副图":"双击单独查看此副图";
  }
}
function selectScanStock(code) {
  if(scanCodes.includes(code))return showSecurityChart(code);
}
async function showSecurityChart(code) {
  const pick=++scanPick,watch=memo.page==="watchlist",day=today(),prev=scanState;
  if(prev?.code===code && prev.day===day)return;
  scanResize?.disconnect();
  scanState=null;
  $("scanGraph").innerHTML='<p class="empty">正在读取 '+esc(name(code))+' 的日线…</p>';
  if(!Market.quote(code,memo.t)){
    try {await Market.loadStock(code);}
    catch {
      if(pick===scanPick)$("scanGraph").innerHTML='<p class="empty">个股行情未载入。'+btn(watch?"watchPreview":"scanStock","重新读取",watch?watchView.code:code)+'</p>';
      return;
    }
  }
  if(pick!==scanPick)return;
  const calendar=TCatalog.days.slice(0,memo.t+1),state=scanState={code,day,calendar,regimes:scanRegimes({}),
    packedStart:calendar[0],batches:1,span:prev?.span||100,end:prev?.end||day};
  if(!watch){
    if(memo.scanStock)$("scanRow-"+memo.scanStock)?.setAttribute("aria-pressed","false");
    memo.scanStock=code;
    $("scanRow-"+code)?.setAttribute("aria-pressed","true");
  }
  const stock=Market.stock(code),chartName=stock?Market.screenName(stock,day):name(code);
  $("scanGraph").innerHTML='<div class="scan-chart-tools"><h2>'+esc(chartName)+' <small>'+esc(code)+'</small></h2>'+overlaySelect("scanOverlay")+
    '<label>背景 <select id="scanBasis" aria-label="活跃市值背景口径">'+options([[0,"量能"],[1,"活筹"]],memo.col)+'</select></label>'+
    '<span id="scanLegend" class="stock-line-legend">'+overlayLegend()+'</span><div>'+(watch?'':btn("stock","详情",code)+watchButton(code))+btn("plan","写预案",code)+'</div></div>'+
    (watch?watchQuoteDetails(code):'')+'<div id="scanDay" class="scan-day"></div><div id="scanCharts" tabindex="0" aria-label="个股日 K 和五项副图，上下缩放，左右平移">'+
    '<div class="scan-price" id="scanPrice"></div>'+scanStudies.map(st=>'<div class="scan-study" tabindex="0" id="scanPanel-'+st.id+'" aria-label="'+st.name+'副图"><div class="scan-study-head"><b>'+st.name+
    '</b><span id="scanValue-'+st.id+'"></span></div><div id="scanPlot-'+st.id+'" class="scan-study-body"></div></div>').join("")+
    '<div id="scanCross" hidden></div></div><div id="scanHistoryStatus" class="scan-status"></div>';
  const board=$("scanCharts");
  board.onpointerdown=e=>{
    if(e.button!==0 || !state.plot || e.isPrimary===false)return;
    state.drag={id:e.pointerId,x:e.clientX,step:state.plot.step,count:state.plot.count,end:state.days[state.t],moved:false};
  };
  const endDrag=e=>{
    if(state.drag?.id!==e.pointerId)return;
    if(state.drag.moved)state.lastDrag=Date.now();
    state.drag=null;
    board.setAttribute("data-dragging","false");
    if(board.hasPointerCapture?.(e.pointerId))board.releasePointerCapture(e.pointerId);
  };
  board.onpointerup=board.onpointercancel=board.onlostpointercapture=endDrag;
  $("scanBasis").onchange=e=>{
    memo.col=Number(e.target.value);
    state.regimes=scanRegimes(state);
    state.market=state.days.map(d=>state.regimes.get(d));
    drawScan(state);
  };
  setScanLayout();
  for(const {id} of scanStudies){
    const panel=$("scanPanel-"+id);
    const toggle=()=>{
      memo.scanFocus=memo.scanFocus===id?"":id;
      setScanLayout();
      drawScan(state);
    };
    panel.ondblclick=()=>{if(!state.lastDrag || Date.now()-state.lastDrag>300)toggle();};
    panel.onkeydown=e=>{
      if(e.key!=="Enter" && e.key!==" ")return;
      e.preventDefault();e.stopPropagation();
      if(!e.repeat)toggle();
    };
  }
  $("scanOverlay").onchange=e=>{setStockOverlay(e.target.value);$("scanLegend").innerHTML=overlayLegend();drawScan(state);};
  $("scanCharts").onkeydown=async e=>{
    if(!["ArrowUp","ArrowDown","ArrowLeft","ArrowRight","Home","End","PageUp","PageDown"].includes(e.key)||!state.chart)return;
    e.preventDefault();e.stopPropagation();
    const n=state.plot.count,end=state.days[state.t];
    if(e.key==="ArrowDown"&&Math.ceil(1.5*n)>state.t+1){
      if(!state.full)await scanHistory(state,true);
      if(state===scanState && state.full && state.t+1<=n)notify("已到此股可用历史起点 "+date(state.days[0]));
    }
    if(state!==scanState)return;
    const t=state.days.indexOf(end);
    const next=rotationChart.navigate(e.key,t,n,state.days.length);
    const target=e.key==="ArrowDown"?t:next.t;
    state.span=Math.min(next.span,target+1);state.end=state.days[target];drawScan(state);
  };
  buildScanSeries(state);
  scanHistory(state,false).then(()=>{
    if(state===scanState && !state.days?.length){
      $("scanDay").textContent="当前历史窗口内没有该证券的日线。";
      if(!state.full)$("scanHistoryStatus").innerHTML=btn("chartEarlier","向前加载三年",code);
    }
  });
  if(typeof ResizeObserver!=="undefined"){
    scanResize=new ResizeObserver(()=>drawScan(state));scanResize.observe($("scanCharts"));
  }
}

function scanPage() {
  const d = today(),
    t = memo.t,
    bit = D.bits[memo.rule],
    search = memo.search.trim().toUpperCase();
  const ddFilter = memo.rule === "dd";
  $("view").innerHTML =
    '<div class="scan-workspace"><aside class="scan-candidates" aria-label="规则候选股"><div class="scan-tools toolbar"><select id="rule" aria-label="选择定式">'+
    options(Object.entries(D.rules),memo.rule)+'</select><input id="searchStock" aria-label="在候选中搜索" placeholder="代码、简称或拼音" value="'+
    esc(memo.search)+'"><button id="doSearch">查询</button></div>'+
    '<div class="scan-filters"><label title="按复盘日总市值筛选，缺失市值的股票会被滤除"><input id="scanCap" type="checkbox" '+(memo.scanCap?"checked":"")+'> 市值 ≥100 亿</label>'+
    '<select id="scanGroup" aria-label="候选股排列">'+options([["code","按代码"],["L1","按申万一级"],["L2","按申万二级"],["L3","按申万三级"]],memo.scanGroup)+'</select></div>'+
    (memo.scope?btn("unscope","清除行业 · "+sname(memo.scope)):"")+
    '<details class="scan-formula"><summary>规则说明</summary><p>'+esc(methodText[memo.rule])+'</p></details>'+
    '<section id="scanRows" aria-label="证券筛选结果">读取日线…</section><div class="scan-links">'+btn("manualrules","人工确认规则")+
    btn("course","课程教材")+btn("historySearch","个股全历史")+'</div></aside>'+
    '<section id="scanGraph" aria-label="候选股日线与指标"><p class="help">正在读取候选股…</p></section></div>';
  $("scanCap").onchange=e=>{memo.scanCap=e.target.checked;render();};
  $("scanGroup").onchange=e=>{memo.scanGroup=e.target.value;render();};
  $("rule").onchange = (e) => {
    memo.rule = e.target.value;
    memo.search = "";
    render();
  };
  const searchInput=$("searchStock");
  let searchTimer;
  function applySearch(){
    clearTimeout(searchTimer);
    if($("searchStock")!==searchInput || memo.page!=="scan" || memo.search===searchInput.value)return;
    const focused=document.activeElement===searchInput,position=searchInput.selectionStart;
    memo.search=searchInput.value;
    render();
    if(focused){$("searchStock").focus();$("searchStock").setSelectionRange(position,position);}
  }
  const queueSearch=()=>{clearTimeout(searchTimer);searchTimer=setTimeout(applySearch,180);};
  $("doSearch").onclick=applySearch;
  searchInput.oninput=e=>{if(!e.isComposing)queueSearch();};
  searchInput.oncompositionstart=()=>clearTimeout(searchTimer);
  searchInput.oncompositionend=queueSearch;
  searchInput.onkeydown=e=>{if(e.key==="Enter" && !e.isComposing)applySearch();};
  const seq = renderSeq;
  (async () => {
    await Promise.all([Market.prepareNames(),ddFilter?null:Market.prepareScans()]);
    if(seq!==renderSeq)return;
    let rows=[];
    if(ddFilter) rows=TCatalog.stocks.map((_,i)=>i);
    else {
      const raw=Market.scan(t);
      for(let i=0;i<raw.length;i+=2)if(raw[i+1]&bit)rows.push(raw[i]);
    }
    const match=search?Market.securityMatcher(search,d):null;
    rows=rows.filter(i=>{
      const stock=TCatalog.stocks[i],n=Market.screenName(stock,d);
      if(Market.riskName(n))return false;
      return !match || Number.isFinite(match(stock[0],n));
    });
    if (memo.scope)
      rows = rows.filter((i) =>
        Market.members(TCatalog.stocks[i], d).includes(memo.scope),
      );

    if (ddFilter || memo.scanCap) {
      await Promise.all(
        [
          ...new Map(
            rows.map((i) => [TCatalog.stocks[i][2], TCatalog.stocks[i][0]]),
          ).values(),
        ].map(Market.loadStock),
      );
      if (seq !== renderSeq) return;
      rows=rows.filter(i=>{
        const q=Market.quote(TCatalog.stocks[i][0],t);
        return (!ddFilter || (q?.flags&bit)) && (!memo.scanCap || (D.number(q?.cap)&&q.cap>=100));
      });
    }
    const codes=rows.map(i=>TCatalog.stocks[i][0]);
    const sectors=new Map(), grouped=memo.scanGroup!=="code";
    if(grouped){
      for(const code of codes)sectors.set(code,Market.sector(code,t,memo.scanGroup));
      codes.sort((a,b)=>{
        const x=sectors.get(a),y=sectors.get(b);
        if(x===y)return a.localeCompare(b);
        if(!x || !y)return x?-1:1;
        return sname(x).localeCompare(sname(y),"zh-CN") || x.localeCompare(y);
      });
    }
    const selected=codes.includes(memo.scanStock)?memo.scanStock:codes[0];
    const first=new Set(typeof IntersectionObserver==="undefined"?codes:codes.slice(0,32));
    if(selected)first.add(selected);
    await Promise.all([...first].map(Market.loadStock));
    if(seq!==renderSeq)return;
    scanCodes=codes;
    function cells(code,ready) {
      const q=ready?Market.quote(code,t):null;
      const industry=sname(grouped?sectors.get(code):Market.sector(code,t));
      const cap=ready?fmt(q?.cap,q?.cap>=10000?0:q?.cap>=1000?1:2):"…";
      const values=ready?[signed(q?.pct,"%"),fmt(q?.j),fmt(q?.vr)]:["…","…","…"];
      return '<span class="scan-security"><b>'+esc(Market.screenName(Market.stock(code),d))+'</b><small title="'+esc(industry)+'">'+code.slice(0,6)+' · '+esc(industry)+'</small></span>'+
        '<span title="'+(D.number(q?.cap)?fmt(q.cap)+' 亿元':'')+'">'+cap+'</span>'+values.map(v=>'<span>'+v+'</span>').join("");
    }
    const rowHTML=(code,i)=>{
      const group=sectors.get(code);
      const label=grouped&&(i===0||sectors.get(codes[i-1])!==group)?'<div class="scan-group-name">'+esc(sname(group))+'</div>':"";
      return label+'<button class="scan-row" type="button" id="scanRow-'+code+'" data-act="scanStock" data-val="'+code+
        '" aria-pressed="'+(code===selected)+'">'+cells(code,first.has(code))+'</button>';
    };
    $("scanRows").innerHTML='<div class="scan-count">通过 '+codes.length+' 只 · '+(window.TScreenNames?"已剔除 ST":"按快照简称剔除 ST")+'</div><div class="scan-list" id="scanList">'+
      '<div class="scan-columns"><span>股票 / 行业</span><span title="复盘日总市值，单位亿元">市值(亿)</span><span>涨跌</span><span>J</span><span>量比</span></div>'+
      (codes.map(rowHTML).join("") || '<p class="empty">本日没有符合条件的股票</p>')+'</div>';
    if(!selected){memo.scanStock="";$("scanGraph").innerHTML='<p class="empty">当前规则没有可对照的个股。</p>';return;}
    const list=$("scanList");
    if(first.size<codes.length) {
      const observer=scanListObserver=new IntersectionObserver(entries=>{
        for(const {target,isIntersecting} of entries) {
          if(!isIntersecting || scanCodes!==codes)continue;
          const code=target.dataset.val;
          Market.loadStock(code).then(()=>{
            if(scanCodes!==codes)return;
            target.innerHTML=cells(code,true);
            observer.unobserve(target);
          }).catch(()=>{if(scanCodes===codes)target.innerHTML=cells(code,true);});
        }
      },{root:list,rootMargin:"240px 0px"});
      for(const row of list.querySelectorAll(".scan-row"))
        if(!first.has(row.dataset.val))observer.observe(row);
    }
    list.onkeydown=async e=>{
      const row=e.target.closest?.(".scan-row");
      if(!row || !["ArrowUp","ArrowDown"].includes(e.key))return;
      e.preventDefault();e.stopPropagation();
      const next=codes[codes.indexOf(row.dataset.val)+(e.key==="ArrowDown"?1:-1)];
      if(next){$("scanRow-"+next).focus();await selectScanStock(next);}
    };
    await selectScanStock(selected);
    if(scanCodes===codes && codes[0]!==selected)$("scanRow-"+selected)?.scrollIntoView?.({block:"nearest"});
  })().catch(e => {
    if (seq !== renderSeq) return;
    $("scanGraph").innerHTML='<p class="empty">候选行情尚未就绪。</p>';
    $("scanRows").innerHTML = esc(e.message) + " " + btn("retryScan", "重新读取");
  });
}
function candles(code, t) {
  const sessions=stockSessions(TCatalog.days,i=>Market.quote(code,i),t);
  const start=Math.max(0,sessions.days.length-60),days=sessions.days.slice(start),raw=sessions.rows.slice(start);
  const base=raw.length ? frontBase(raw.at(-1),days.at(-1)) : null;
  const averages=memo.stockOverlay==="ma" ? stockAverages(i=>sessions.rows[i],sessions.days,start,sessions.days.length-1,null,base) : null;
  const quotes = raw.map((q,i)=>{
    const bar=frontBar(q,days[i],null,base);
    if (!bar) return null;
    const scale=bar[3]/q.c;
    const lines=q.method===(base.factor?1:2);
    return {...q,...averages?.get(start+i),o:bar[0],h:bar[1],l:bar[2],c:bar[3],
      w:lines && q.w>0?q.w*scale:null,y:lines && q.y>0?q.y*scale:null};
  });
  const vals=quotes.flatMap(q=>q?[q.h,q.l,...overlayLines().map(line=>q[line.key]).filter(v=>v>0)]:[]);
  if (!vals.length) return '<p class="help">缺少可对齐的前复权行情。</p>';
  const hi = Math.max(...vals),
    lo = Math.min(...vals),
    span = hi - lo || 1,
    volume = Math.max(1, ...quotes.map((q) => q?.vol || 0)),
    y = (v) => 15 + ((hi - v) / span) * 128,
    x = (i) => 46 + (i * 642) / Math.max(1, days.length - 1);
  let art = "";
  for (let j = 0; j < 4; j++) {
    const v = lo + (span * j) / 3;
    art +=
      '<path d="M43 ' +
      y(v) +
      'H700" stroke="var(--gridline)"/><text x="39" y="' +
      (y(v) + 3) +
      '" text-anchor="end" class="axis">' +
      fmt(v) +
      "</text>";
  }
  quotes.forEach((q, i) => {
    if (!q) return;
    const col = q.c >= q.o ? "var(--up)" : "var(--down)",
      xx = x(i);
    art +=
      "<g><title>" +
      date(days[i]) +
      " 开" +
      fmt(q.o) +
      " 高" +
      fmt(q.h) +
      " 低" +
      fmt(q.l) +
      " 收" +
      fmt(q.c) + " " + lineValues(q) +
      " 涨跌 " +
      (D.number(q.pct) ? fmt(q.pct) + "%" : "—") +
      " 量" +
      fmt(q.vol, 0) +
      '手' + stockGapText(sessions.gaps[start+i]) + '</title><path d="M' +
      xx +
      " " +
      y(q.h) +
      "V" +
      y(q.l) +
      '" stroke="' +
      col +
      '"/><rect x="' +
      (xx - 3) +
      '" width="6" y="' +
      y(Math.max(q.o, q.c)) +
      '" height="' +
      Math.max(1, Math.abs(y(q.c) - y(q.o))) +
      '" fill="' +
      col +
      '"/><rect x="' +
      (xx - 3) +
      '" width="6" y="' +
      (190 - (32 * q.vol) / volume) +
      '" height="' +
      (32 * q.vol) / volume +
      '" fill="' +
      col +
      '" opacity=".55"/></g>';
  });
  for (const line of overlayLines())
    art += stockTrendPath(quotes.map((q) => q?.[line.key] > 0 ? q[line.key] : null), x, y, line);
  return (
    '<svg class="chart stockchart" role="img" aria-label="截至复盘日的日K线、主图指标与成交量" viewBox="0 0 720 210">' +
    art +
    '<text x="45" y="205" class="axis">' +
    date(days[0]) +
    '</text><text x="690" y="205" text-anchor="end" class="axis">' +
    date(days.at(-1)) +
    '</text></svg><p class="help">日 K 与悬停价格均按所选日期前复权。下方为成交量。</p>'
  );
}
function ruleCheckRows(q){
  return Object.entries(D.rules).map(([key, label]) => [
    esc(label),
    q.flags & D.bits[key] ? tag("通过") : "未通过",
    '<span class="break">' + esc(methodText[key]) + "</span>",
  ]);
}
async function stockDetail(code) {
  const seq = ++modalSeq;
  await Market.loadStock(code);
  if (seq !== modalSeq) return;
  const t = memo.t,
    q = Market.quote(code, t),
    s = Market.sector(code, t);
  if (!q) {
    modal(name(code), "<p>所选日没有有效日线。</p>"+watchButton(code,"watchFromDetail")+btn("historyStock","上市以来行情",code));
    return;
  }
  modal(
    name(code) + "　" + code,
    '<div class="bar"><p>' +
      date(today()) +
      "　" +
      (s ? btn("sector", sname(s), s, "link") : "未映射") +
      "　收盘 <strong>" +
      fmt(q.c) +
      "</strong>　" +
      signed(q.pct, "%") +
      '</p><div class="row">' +
      watchButton(code,"watchFromDetail") +
      btn("plan", "写盘后预案", code, "primary") +
      "</div></div>" +
      overlaySelect("detailOverlay") + candles(code, t) +
      '<div class="actions">' +
      btn("historyStock", "上市以来行情与复权参数", code) +
      '</div><div class="pills">' +
      [
        ["J", q.j],
        ["白线", q.w],
        ["黄线", q.y],
        ["短端", q.short],
        ["长端", q.long],
        ["砖值", q.brick],
        ["量比前峰", q.vr],
        ["总市值/亿", q.cap],
      ]
        .map(([k, v]) => tag(k + " " + fmt(v)))
        .join("") +
      '</div><h3 class="subhead">逐条核对</h3>' +
      table(["定式", "判定", "规则与人工复核"], ruleCheckRows(q)),
  );
  $("detailOverlay").onchange=e=>{setStockOverlay(e.target.value);stockDetail(code);};
}
const manual = [
  "SB1 · 再次试低",
  "B3 · 中继确认",
  "DD · 跌破参照",
  "S1 · 加速后关键阴",
  "S2 · 反抽双头",
  "S3 · 弱反抽",
  "部分兑现",
];
function planForm(code, relation = "") {
  const q = Market.quote(code, memo.t);
  if (!q) {
    notify("该日无行情，无法冻结预案");
    return;
  }
  const retro=Boolean(frozenRevision) || memo.t<TCatalog.days.length-1;
  const links = book().plans.filter((p) => p.code === code && p.day <= today());
  modal(
    "写预案 · " + name(code),
    '<form id="planForm"><p class="help">'+(memo.book==="practice"?"练习账本":"个人账本")+' · 冻结 ' +
      date(today()) + (retro?" · 事后补录，默认从回放剔除":"") +
      ' 收盘证据。下一交易日开始评估。新仓买入当日锁定。</p><div class="formgrid">' +
      select(
        "action",
        "决定",
        [
          ["观察", "观察"],
          ["拟参与", "拟参与"],
          ["放弃", "放弃"],
        ],
        "观察",
      ) +
      select(
        "method",
        "定式",
        [...Object.values(D.rules), ...manual].map((s) => [s, s]),
        D.rules[memo.rule],
      ) +
      select(
        "ref",
        "关联此前预案",
        [["", "无"], ...links.map((p) => [p.id, date(p.day) + " " + p.method])],
        relation,
      ) +
      input("max", "最高接受价 / 元", q.c, "number", 'step="0.01" min="0.01"') +
      input(
        "stop",
        "认错位 / 元",
        Math.max(0.01, q.l - 0.01).toFixed(2),
        "number",
        'step="0.01" min="0.01"',
      ) +
      input(
        "budget",
        "单笔风险预算 / 元",
        300,
        "number",
        'min="0.01" step="0.01"',
      ) +
      input("life", "预案有效交易日", 1, "number", 'min="1" max="30"') +
      input(
        "priority",
        "组合优先级（高者先）",
        0,
        "number",
        'min="0" max="100"',
      ) +
      '</div><label class="field">参与依据、放弃原因或失效条件<textarea required name="reason" placeholder="例如：前高量能明显，回踩缩量。若收盘跌破哪一根 K 的低点，原判断失效？"></textarea></label><button class="primary">保存当日判断</button></form>',
  );
  $("planForm").onsubmit = (e) => {
    e.preventDefault();
    try {
      const f = new FormData(e.target),
        method = f.get("method"),
        ref = f.get("ref");
      if ((method.startsWith("SB1") || method.startsWith("B3")) && !ref)
        throw Error("请关联前一次 B1 或 B2 预案。");
      const prior = links.find((p) => p.id === ref);
      if (
        (method.startsWith("SB1") && !prior?.method.startsWith("B1")) ||
        (method.startsWith("B3") && !prior?.method.startsWith("B2"))
      )
        throw Error("关联预案的定式不匹配。");
      const p = {
        id: safeid(),
        code,
        day: today(),
        timing:retro?"retro":"live",
        method,
        ref,
        reason: f.get("reason").trim(),
        action: f.get("action"),
        max: +f.get("max"),
        stop: +f.get("stop"),
        budget: +f.get("budget"),
        life: +f.get("life"),
        priority: +f.get("priority"),
        rule: TCatalog.rule,
        release: TCatalog.version,
        evidence: {
          ...q,
          sector: Market.sector(code, memo.t),
          market: TSeries.ALL[memo.t].slice(),
          time: new Date().toISOString(),
        },
        follow: [],
      };
      if (!p.reason) throw Error("请填写理由。");
      change((b) => b.plans.push(p));
      memo.sim = null;
      closeModal();
      render();
      notify("已在本机保存当日判断");
    } catch (err) {
      notify(err.message);
    }
  };
}
const watchRuleReason={wide:"B1",course:"B1",strict:"B1",b2:"B2",brick:"红砖",needle:"单针",longneedle:"单针",displayneedle:"单针",dd:"DD"};
function chinaCalendarDay(){
  const parts=new Intl.DateTimeFormat("en", {timeZone:"Asia/Shanghai",year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(new Date());
  return ["year","month","day"].map(k=>parts.find(p=>p.type===k).value).join("");
}
function watchButton(code,action="watch"){
  return btn(action,book().watch.includes(code)?"编辑关注":"加关注",code);
}
function watchList(){
  const ledger=book(), day=today();
  return [...new Set(ledger.watch)].map(code=>{
    const stock=Market.stock(code),info=ledger.watchInfo?.[code];
    return {code,name:stock?Market.screenName(stock,day):(TCatalog.codeChanges?.[code]?.[2]||code),
      sector:sname(Market.sector(code,memo.t)),since:info?.since||"",reasons:info?.reasons||[],note:info?.note||""};
  }).sort((a,b)=>b.since.localeCompare(a.since)||a.code.localeCompare(b.code));
}
let watchView=null;
const watchSelections=new Map();
function watchReasonText(row){
  return row.reasons.join("、") || (row.note?"自定义":"待补录");
}
function watchQuoteDetails(code){
  const q=Market.quote(code,memo.t);
  if(!q)return "";
  const metrics=[["总市值",fmt(q.cap)+" 亿"],["J",fmt(q.j)],["白线",fmt(q.w)],["黄线",fmt(q.y)],
    ["短端",fmt(q.short)],["长端",fmt(q.long)],["砖值",fmt(q.brick)],["量比前峰",fmt(q.vr)]];
  return '<details class="watch-quote"><summary>当日指标与定式判定</summary><div class="pills">'+metrics.map(([k,v])=>tag(k+" "+v)).join("")+'</div>'+
    table(["定式","判定","规则与人工复核"],ruleCheckRows(q))+'</details>';
}
function watchPage(){
  const seq=renderSeq;
  let rows=[],all=[];
  const view=watchView={code:"",editing:false,select,refresh};
  $("view").innerHTML='<div class="scan-workspace watch-workspace"><aside class="watch-sidebar" aria-label="关注证券列表">'+
    '<div class="watch-tools toolbar"><input id="watchQuery" type="search" aria-label="搜索股票" autocomplete="off" placeholder="代码、简称或拼音首字母" value="'+esc(memo.watchQuery)+'">'+
    '<select id="watchReasonFilter" aria-label="筛选关注原因">'+options([["","全部原因"],...D.watchReasons.map(v=>[v,v]),["legacy","待补录"]],memo.watchFilter)+'</select>'+
    '<button id="watchExport">导出列表</button></div><div id="watchMatches" hidden></div><div id="watchCount"></div>'+
    '<div id="watchRows" aria-label="关注列表"></div></aside><section class="watch-detail" aria-label="当前证券">'+
    '<div id="watchRecord"></div><section id="scanGraph" aria-label="个股日线与指标"></section></section></div>';

  function showRecord(){
    const row=all.find(r=>r.code===view.code);
    $("watchRecord").innerHTML=row?'<div class="watch-record-head"><b>关注记录</b><span>始于 '+(row.since?date(row.since):"待补录")+'</span><strong>'+esc(watchReasonText(row))+'</strong>'+
      btn("watch","编辑关注",row.code)+'</div>'+(row.note?'<p class="watch-note">'+esc(row.note)+'</p>':''):"";
  }
  async function select(code,edit=false){
    if(seq!==renderSeq || !code)return;
    const prev=view.code;
    if(prev)$("watchRow-"+prev)?.setAttribute("aria-pressed","false");
    view.code=code;
    if(book().watch.includes(code))watchSelections.set(memo.book,code);
    $("watchRow-"+code)?.setAttribute("aria-pressed","true");
    if(edit && (!view.editing || code!==prev)){
      view.editing=true;
      watchForm(code,false,view);
    }else if(!edit){
      view.editing=false;
      showRecord();
    }
    const chartCode=TCatalog.codeChanges?.[code]?.[0] || code;
    await showSecurityChart(chartCode);
  }
  function clearSelection(){
    if(view.code || scanState){scanPick++;scanResize?.disconnect();scanState=null;}
    view.code="";view.editing=false;
    $("watchRecord").innerHTML="";
    $("scanGraph").innerHTML='<p class="empty">'+(all.length?"当前条件下没有关注证券。":"关注列表为空，可在左侧搜索并添加证券。")+'</p>';
  }
  function refresh(preferred="",keepEditor=false){
    if(seq!==renderSeq)return;
    const day=today(),q=memo.watchQuery.trim(),matcher=q?Market.securityMatcher(q,day):null;
    all=watchList();
    rows=all.filter(row=>(!matcher||Number.isFinite(matcher(row.code,row.name))) &&
      (!memo.watchFilter || (memo.watchFilter==="legacy"?!row.since:row.reasons.includes(memo.watchFilter))));
    $("watchCount").textContent=(memo.book==="practice"?"练习账本":"个人账本")+" · "+rows.length+" / "+all.length+" 只";
    const list=$("watchRows"),scroll=list.scrollTop,focused=document.activeElement?.closest?.(".watch-row")?.id;
    list.innerHTML=rows.length?'<div class="watch-columns"><span>证券 / 行业</span><span>关注原因</span><span>开始关注</span></div>'+rows.map(r=>
      '<button class="watch-row" type="button" id="watchRow-'+esc(r.code)+'" data-act="watchStock" data-val="'+esc(r.code)+'" aria-pressed="'+(view.code===r.code)+'">'+
      '<span><b>'+esc(r.name)+'</b><small>'+esc(r.code)+' · '+esc(r.sector)+'</small></span><span title="'+esc(r.note||watchReasonText(r))+'">'+esc(watchReasonText(r))+
      '</span><time>'+ (r.since?date(r.since):"待补录")+'</time></button>').join(""):'<p class="empty">'+(all.length?"没有符合条件的关注证券":"暂无关注证券")+'</p>';
    list.scrollTop=scroll;
    if(focused)$(focused)?.focus?.({preventScroll:true});
    $("watchExport").disabled=!rows.length;
    const found=$("watchMatches");found.hidden=!q;
    if(q){
      const hits=Market.searchSecurities(q,day);
      found.innerHTML='<div class="watch-match-head">全市场匹配 '+hits.length+' 只'+(hits.length>40?" · 前 40 只":"")+'</div><div class="watch-hit-list">'+
        hits.slice(0,40).map(r=>'<button type="button" data-act="watchPreview" data-val="'+esc(r.code)+'"><b>'+esc(r.name)+'</b> '+esc(r.code)+' <span>'+
        (book().watch.includes(r.code)?"已关注":"＋关注")+'</span></button>').join("")+'</div>';
    }else found.innerHTML="";
    if(keepEditor && view.editing)return;
    const current=preferred || view.code || watchSelections.get(memo.book);
    const next=rows.some(r=>r.code===current)?current:rows[0]?.code;
    if(next)select(next);else clearSelection();
  }
  $("watchRows").onkeydown=e=>{
    const row=e.target.closest?.(".watch-row");
    if(!row || !["ArrowUp","ArrowDown"].includes(e.key))return;
    e.preventDefault();e.stopPropagation();
    const next=rows[rows.findIndex(r=>r.code===row.dataset.val)+(e.key==="ArrowDown"?1:-1)];
    if(next){$("watchRow-"+next.code).focus();select(next.code);}
  };
  $("watchQuery").oninput=e=>{memo.watchQuery=e.target.value;refresh();};
  $("watchReasonFilter").onchange=e=>{memo.watchFilter=e.target.value;refresh();};
  $("watchExport").onclick=()=>csv("关注证券-"+memo.book+"-"+chinaCalendarDay()+".csv",[
    ["证券代码","名称","行业","开始关注","关注原因","备注"],
    ...rows.map(r=>[r.code,r.name,r.sector,r.since?date(r.since):"待补录",watchReasonText(r),r.note])]);
  refresh();
  Market.prepareNames().then(()=>refresh("",true)).catch(()=>{ /* Catalogue names remain searchable. */ });
}
function watchForm(code,fromDetail=false,inline=null){
  const ledger=book(),existing=ledger.watch.includes(code);
  if(!existing && !Market.stock(code))return notify("此证券未收录在当前行情快照中。");
  const original=ledger.watchInfo?.[code],owner=memo.book,now=chinaCalendarDay();
  const reason=memo.page==="scan" && scanState?.code===code?watchRuleReason[memo.rule]:null;
  const selected=original?.reasons || (!existing && reason?[reason]:[]);
  const since=existing?(original?.since||""):now;
  const title=(existing?"编辑关注 · ":"加入关注 · ")+name(code);
  const form='<form id="watchForm"><div class="toolbar"><span>'+esc(code)+' · '+(owner==="practice"?"练习账本":"个人账本")+'</span>'+
    '<label>开始关注 <input type="date" name="since" value="'+(since?date(since):"")+'" max="'+date(now)+'" required></label></div>'+
    '<fieldset class="watch-reasons"><legend>关注原因（可多选）</legend>'+D.watchReasons.map(v=>'<label><input type="checkbox" name="reason" value="'+esc(v)+'" '+(selected.includes(v)?"checked":"")+'>'+esc(v)+'</label>').join("")+'</fieldset>'+
    '<label class="field">备注<textarea name="note" placeholder="可写具体观察依据">'+esc(original?.note||"")+'</textarea></label>'+
    '<div class="actions"><button class="primary" type="submit">保存关注</button><button type="button" id="watchCancel">取消</button>'+
    (existing?'<button type="button" id="watchRemove">移出关注</button>':'')+'</div><p id="watchError" class="error" role="status"></p></form>';
  if(inline)$("watchRecord").innerHTML='<h3 class="watch-form-title">'+esc(title)+'</h3>'+form;
  else modal(title,form);
  async function finish(){
    if(inline){inline.refresh(code);return;}
    closeModal(); render();
    if(fromDetail)await stockDetail(code);
  }
  function commit(record){
    try{
      if(memo.book!==owner)throw Error("账本已切换，请重新打开关注记录。");
      change(b=>{
        if(b.watch.includes(code)!==existing || JSON.stringify(b.watchInfo?.[code])!==JSON.stringify(original))
          throw Error("此关注记录已更新，请重新打开后编辑。");
        if(!b.watchInfo)b.watchInfo={};
        if(record){
          if(!existing)b.watch.push(code);
          b.watchInfo[code]=record;
        } else{
          b.watch=b.watch.filter(c=>c!==code);
          delete b.watchInfo[code];
        }
      });
      finish().catch(e=>notify(e.message));
    }catch(e){$("watchError").textContent=e.message;}
  }
  $("watchForm").onsubmit=e=>{
    e.preventDefault();
    const values=new FormData(e.currentTarget);
    const since=String(values.get("since")||"").replaceAll("-","");
    const reasons=values.getAll("reason"),note=String(values.get("note")||"").trim();
    if(!D.calendarDay(since)||since>now){$("watchError").textContent="请填写有效的开始关注日期，最晚可选今天。";return;}
    if(!reasons.some(r=>r!=="其他") && !note){$("watchError").textContent="请选择具体关注原因，或在备注写下依据。";return;}
    if(!reasons.length)reasons.push("其他");
    commit({since,reasons,note});
  };
  $("watchCancel").onclick=()=>{if(inline){inline.refresh();return;}closeModal();if(fromDetail)stockDetail(code);};
  if(existing)$("watchRemove").onclick=()=>commit(null);
}

function bookPage() {
  const b = book(),
    d = today(),
    snap = D.ledger(b, d),
    plans = b.plans
      .filter((p) => p.day <= d)
      .slice()
      .reverse(),
    trades = b.trades
      .filter((p) => p.day <= d)
      .slice()
      .reverse();
  const regime=Market.trend("ALL",memo.col)[memo.t]?.bull;
  const pages = {
    lots: () => '<div class="help">'+(regime===false?"全市场空头 · 新机会单独观察，逐笔核对已有持仓。":regime===true?"全市场多头 · 逐笔核对原预案。":"市场状态待确认。")+'</div>'+table(
        ["证券", "总数 / 股", "今日可卖", "新增锁定", "持仓成本 / 元", "操作"],
        snap.holdings.map((h) => [
          btn("stock", name(h.code), h.code, "link"),
          h.qty,
          h.sellable,
          h.locked,
          fmt(h.cost),
          btn("lots", "查看批次", h.code, "link"),
        ]),
        "还没有持仓。可补记一笔实际成交，或切换到练习账本。",
      ),
    plans: () => table(
        ["证券", "日期", "决定", "定式", "最高价 / 认错位", "记录"],
        plans.map((p) => [
          btn("planDetail", name(p.code), p.id, "link"),
          date(p.day),
          tag(p.action)+" "+esc(D.planTiming(p,TCatalog.days)),
          esc(p.method),
          fmt(p.max) + " / " + fmt(p.stop),
          btn("planDetail", "查看与跟进", p.id, "link"),
        ]),
        "在定式选股或行业成分中打开股票，选择「写盘后预案」。",
      ),
    trades: () => table(
        ["证券", "成交日", "方向", "数量", "成交价", "费用", "关联预案"],
        trades.map((x) => [
          esc(name(x.code)),
          date(x.day),
          x.side === "buy" ? "买入" : "卖出",
          x.qty,
          fmt(x.price),
          fmt(x.fee),
          x.plan ? btn("planDetail", "原预案", x.plan, "link") : "独立记录",
        ]),
      ),
  };
  const actions=(b.corporateActions || []).filter(a=>a.day<=d);
  pages.actions=()=>table(["证券","除权日","买入批次","新增股数","可卖日","净红利 / 元","到账日","操作"],actions.slice().reverse().map(a=>[
    esc(name(a.code)),date(a.day),date(b.trades.find(t=>t.id===a.lot).day),a.shares,a.shares?date(a.sellFrom):"—",fmt(a.cash),a.cash?date(a.payDay):"—",btn("corporate","更正",a.id,"link")
  ]),"按券商交割记录登记每个买入批次实际获配的股数与净红利。");
  const sections = [
    ["lots", "持仓批次 " + snap.holdings.length], ["plans", "盘后预案 " + plans.length],
    ["trades", "实际成交 " + trades.length], ["actions","公司行为 "+actions.length],
  ];
  $("view").innerHTML =
    '<div class="toolbar">' +
    btn("trade", "补记实际成交", "", "primary") +
    btn("importTrades", "导入成交 CSV") +
    btn("corporate","登记分红送转") +
    btn("capital", "设置初始资金") +
    (memo.book === "practice" ? btn("example", "载入练习预案") : "") +
    '</div><div class="kpis">' +
    kpi("可用现金", money(snap.cash), "初始 " + money(b.capital)+" · 应收红利 "+money(snap.receivable)) +
    kpi("已实现盈亏", signed(snap.realized), "按先进先出计入费用") +
    kpi("持有证券", String(snap.holdings.length), "按成交批次维护") +
    kpi("收盘预案", String(plans.length), "截至 " + date(d)) +
    "</div>" +
    '<div class="record-tabs" role="tablist" aria-label="账本记录">' +
    tabButtons("ledgerTab", sections, memo.ledgerTab, "ledgerRecords") +
    '</div><div class="panel record-panel" id="ledgerRecords" role="tabpanel" aria-labelledby="ledgerTab-' +
    memo.ledgerTab + '">' + pages[memo.ledgerTab]() + (memo.ledgerTab==="lots"?'<div id="holdingChecks"></div>':"") + '</div>';
  if(memo.ledgerTab==="lots") holdingReview(snap,d);
}
function planDetail(id) {
  const p = book().plans.find((p) => p.id === id);
  if (!p) return;
  const fs = (p.follow || []).filter((n) => n.day <= today());
  modal(
    name(p.code) + " · 原始预案",
    '<div class="mini"><p>' +
      date(p.day) +
      "　" +
      tag(p.action) + " " + esc(D.planTiming(p,TCatalog.days)) +
      "　" +
      esc(p.method) +
      "</p><p>" +
      esc(p.reason) +
      "</p><p>最高 " +
      fmt(p.max) +
      "　认错 " +
      fmt(p.stop) +
      "　风险 " +
      money(p.budget) +
      "　有效 " +
      p.life +
      " 个交易日</p><small>规则 " +
      esc(p.rule) +
      "　数据 " +
      esc(p.release) +
      '</small></div><p class="help">原始证据：收盘 ' +
      fmt(p.evidence?.c) +
      "，J " +
      fmt(p.evidence?.j) +
      "，短端 " +
      fmt(p.evidence?.short) +
      "，长端 " +
      fmt(p.evidence?.long) +
      "。</p>" +
      (p.release &&
      p.release !== TCatalog.version &&
      /^[0-9]{8}-[a-f0-9]{8}$/.test(p.release)
        ? '<a class="btn" href="?version=' +
          esc(p.release) +
          "&amp;day=" +
          esc(p.day) +
          '">查看当时的行情快照</a>'
        : "") +
      (p.ref ? btn("planDetail", "查看关联预案", p.ref) : "") +
      '<h3 class="subhead">逐日跟进</h3>' +
      fs
        .map(
          (n) => '<p class="note">' + date(n.day) + "　" + esc(n.text) + "</p>",
        )
        .join("") +
      '<div class="actions">' +
      btn("follow", "追加收盘复核", id) +
      btn("trade", "登记关联成交", id) +
      btn("related", "建立关联预案", id) +
      "</div>",
  );
}
function corporateForm(id="") {
  const entry=(book().corporateActions || []).find(a=>a.id===id);
  const buys=book().trades.filter(t=>t.side==="buy" && t.day<today());
  if(!buys.length){notify("先登记除权日前的买入成交。");return;}
  modal("登记分红送转",'<form id="corporateForm"><div class="formgrid">'+
    select("lot","买入批次",buys.map(t=>[t.id,name(t.code)+" "+date(t.day)+" "+t.qty+"股 @ "+fmt(t.price)+" · "+t.id]),entry?.lot || buys[0].id)+
    input("day","除权除息日",date(entry?.day || today()),"date")+
    input("shares","实际新增股数",entry?.shares ?? 0,"number",'min="0" step="1"')+
    input("sellFrom","新增股份可卖日",date(entry?.sellFrom || today()),"date")+
    input("cash","该批次税后现金红利 / 元",entry?.cash ?? 0,"number",'min="0" step=".01"')+
    input("payDay","现金到账日",date(entry?.payDay || today()),"date")+
    '</div><button class="primary">登记公司行为</button></form>');
  $("corporateForm").onsubmit=e=>{
    e.preventDefault();
    try{
      const f=new FormData(e.target), lot=buys.find(t=>t.id===f.get("lot"));
      const day=k=>f.get(k).replaceAll("-","");
      const a={id:entry?.id || safeid(),lot:lot.id,code:lot.code,day:day("day"),shares:+f.get("shares"),
        cash:+f.get("cash"),sellFrom:day("sellFrom"),payDay:day("payDay")};
      if(a.day>today())throw Error("除权日不能晚于当前复盘日。");
      change(b=>{
        const actions=b.corporateActions ||= [];
        if(entry){
          const i=actions.findIndex(x=>x.id===entry.id);
          if(i<0 || JSON.stringify(actions[i])!==JSON.stringify(entry))throw Error("该记录已在其他页面更改，请重新打开。");
          actions[i]=a;
        }else actions.push(a);
      });
      memo.sim=null;memo.ledgerTab="actions";closeModal();render();
    }catch(err){notify(err.message);}
  };
}
function tradeForm(planId = "") {
  const p = book().plans.find((x) => x.id === planId),
    choices = book().plans.filter((x) => x.day <= today());
  modal(
    "补记实际成交",
    '<form id="tradeForm"><p class="help">'+(memo.book==="practice"?"练习账本":"个人账本")+' · 行情截至 '+date(today())+'</p><div class="formgrid">' +
      input(
        "code",
        "证券代码（含市场）",
        p?.code || "",
        "text",
        'placeholder="000001.SZ"',
      ) +
      input("day", "真实成交日", date(today()), "date") +
      select(
        "side",
        "方向",
        [
          ["buy", "买入"],
          ["sell", "卖出"],
        ],
        "buy",
      ) +
      input("qty", "股数", 100, "number", 'min="1"') +
      input("price", "实际成交价", "", "number", 'min="0.001" step="0.001"') +
      input("fee", "本笔费用合计 / 元", 0, "number", 'min="0" step="0.01"') +
      select(
        "plan",
        "对应预案",
        [
          ["", "独立记录"],
          ...choices.map((v) => [v.id, date(v.day) + " " + name(v.code)]),
        ],
        planId,
      ) +
      '</div><button class="primary">登记到账本</button></form>',
  );
  $("tradeForm").onsubmit = (e) => {
    e.preventDefault();
    try {
      const v = new FormData(e.target),
        x = {
          id: safeid(),
          code: v.get("code").trim().toUpperCase(),
          day: v.get("day").replaceAll("-", ""),
          side: v.get("side"),
          qty: +v.get("qty"),
          price: +v.get("price"),
          fee: +v.get("fee"),
          plan: v.get("plan"),
        };
      checkTrade(x);
      change((b) => b.trades.push(x));
      memo.sim = null;
      closeModal();
      render();
      notify("成交已记入本地账本");
    } catch (err) {
      notify(err.message);
    }
  };
}
function checkTrade(x) {
  if (
    !TCatalog.days.includes(x.day) ||
    x.day > today() ||
    !Market.stock(x.code)
  )
    throw Error("请选择已发布、且不晚于复盘日的交易日与沪深股票。");
  const p = book().plans.find((p) => p.id === x.plan);
  if (x.plan && (!p || p.code !== x.code || p.day >= x.day))
    throw Error("关联成交必须来自更早交易日的同一证券预案。");
}
const dateopts = () =>
  TCatalog.days.slice(0, memo.t + 1).map((d, i) => [i, date(d)]);
function studyPage() {
  const cfg = memo.studyCfg || {},
    t = memo.t,
    old = book().experiments || [];
  $("view").innerHTML =
    '<section class="panel"><form id="studyForm"><div class="formgrid">' +
        select(
          "rule",
          "基础机械规则",
          Object.entries(D.rules).filter(([k]) => k !== "dd"),
          cfg.rule || "wide",
        ) +
        select(
          "from",
          "开始交易日",
          dateopts(),
          Math.min(cfg.from ?? Math.max(0, t - 59), t),
        ) +
        select("to", "截至交易日", dateopts(), Math.min(cfg.to ?? t, t)) +
        select(
          "split",
          "留出区间首日",
          dateopts(),
          Math.min(cfg.split ?? Math.max(0, t - 15), t),
        ) +
        input(
          "hold",
          "持有交易日",
          cfg.hold ?? 5,
          "number",
          'min="1" max="60"',
        ) +
        input(
          "fee",
          "单边佣金 / 万分",
          cfg.fee ?? 5,
          "number",
          'min="0" max="100" step=".1"',
        ) +
        input(
          "slip",
          "单边滑点 / 万分",
          cfg.slip ?? 2,
          "number",
          'min="0" max="100" step=".1"',
        ) +
        '</div><button class="primary">运行历史对照</button></form><details><summary>实验分组与成交口径</summary>' +
        '<p class="help">A 保留同一定式的首次连续入围。B 增加二级行业先于市场确认。C 再要求近五日至少三日净流入、累计为正且覆盖完整。每组使用同一种开盘成交假设。</p><p class="help">以信号次日开盘评估入场。第 N 个持有日收盘形成退出意向，下一可成交开盘退出。训练样本的退出也截在留出区间之前。</p></details></section>' +
    '<div id="studyResult"></div>' +
    panel(
      "已保存的实验",
      table(
        ["规则", "起讫", "版本", "操作"],
        old
          .slice()
          .reverse()
          .map((v) => [
            esc(D.rules[v.params.rule]),
            date(v.start) + " — " + date(v.end),
            esc(v.version),
            btn("loadExp", "载入参数", v.id, "link"),
          ]),
        "运行后可保存参数、分组汇总与数据版本。",
      ),
    );
  if (memo.study && memo.study.asof === today()) studyResult();
  $("studyForm").onsubmit = async (e) => {
    e.preventDefault();
    const v = new FormData(e.target),
      p = { rule: v.get("rule") };
    for (const k of ["from", "to", "split", "hold", "fee", "slip"])
      p[k] = +v.get(k);
    try {
      await runStudy(p);
    } catch (err) {
      notify(err.message);
    }
  };
}
async function runStudy(p) {
  await Promise.all([Market.prepareScans(),Market.prepareNames()]);
  if (p.from > p.to || p.to > memo.t || p.split < p.from || p.split > p.to)
    throw Error("留出区间首日应位于研究起讫日期之间。");
  const seq = renderSeq,
    bit = D.bits[p.rule],
    samples = [],
    codes = new Set(),
    m = Market.trend("ALL", 0);
  $("studyResult").innerHTML = panel(
    "正在计算",
    "<p>读取本地行业与个股日线…</p>",
  );
  const prev = new Set();
  if (p.from > 0) {
    const prior = Market.scan(p.from - 1);
    for (let j = 0; j < prior.length; j += 2)
      if ((prior[j+1]&bit) && !Market.riskName(Market.screenName(TCatalog.stocks[prior[j]],TCatalog.days[p.from-1])))prev.add(prior[j]);
  }
  for (let t = p.from; t <= p.to; t++) {
    const scan = Market.scan(t),
      now = new Set();
    for (let j = 0; j < scan.length; j += 2) {
      const idx = scan[j];
      if (!(scan[j + 1] & bit) || Market.riskName(Market.screenName(TCatalog.stocks[idx],TCatalog.days[t]))) continue;
      now.add(idx);
      if (prev.has(idx)) continue;
      const code = TCatalog.stocks[idx][0],
        s = Market.sector(code, t),
        g = D.gate(m, s ? Market.trend(s, 0) : null, t, s ? TSeries[s] : null);
      samples.push({
        t,
        day: TCatalog.days[t],
        code,
        sector: s || "",
        env:
          m[t].bull === true ? "多头" : m[t].bull === false ? "空头" : "待确认",
        period: t >= p.split ? "留出" : "训练",
        ...g,
      });
      codes.add(code);
    }
    prev.clear();
    for (const i of now) prev.add(i);
  }
  await Promise.all(
    [...new Map([...codes].map((c) => [Market.stock(c)[2], c])).values()].map(
      Market.loadStock,
    ),
  );
  if (seq !== renderSeq) return;
  for (const row of samples) {
    const end = row.period === "训练" ? p.split - 1 : p.to;
    Object.assign(
      row,
      D.researchTrade(
        (i) => Market.quote(row.code, i),
        row.t,
        end,
        p.hold,
        p.fee,
        p.slip,
      ),
    );
  }
  memo.studyCfg = p;
  memo.study = {
    params: p,
    rows: samples,
    asof: today(),
    version: TCatalog.version,
  };
  memo.studyPeriod = "全部";
  memo.studyEnv = "全部";
  studyResult();
}
function studyStats(rows) {
  const closed = rows.filter((x) => x.status === "已闭合"),
    entries = rows.filter((x) => x.ent !== undefined);
  return {
    n: rows.length,
    fill: rows.length ? (entries.length / rows.length) * 100 : null,
    closed: closed.length,
    win: closed.length
      ? (closed.filter((r) => r.ret > 0).length / closed.length) * 100
      : null,
    mean: closed.length
      ? closed.reduce((s, r) => s + r.ret, 0) / closed.length
      : null,
    mae: closed.length ? closed.reduce((s, r) => Math.min(s, r.mae), 0) : null,
  };
}
function studyResult() {
  const exp = memo.study;
  if (!exp || !$("studyResult")) return;
  const filtered = exp.rows.filter(
    (r) =>
      (memo.studyPeriod === "全部" || r.period === memo.studyPeriod) &&
      (memo.studyEnv === "全部" || r.env === memo.studyEnv),
  );
  const groups = [
    ["A · 基础", filtered],
    ["B · 行业领先", filtered.filter((r) => r.B)],
    ["C · 加资金延续", filtered.filter((r) => r.C)],
    ["A 中未通过 B", filtered.filter((r) => !r.B)],
    ["B 中未通过 C", filtered.filter((r) => r.B && !r.C)],
  ];
  $("studyResult").innerHTML = panel(
    "实验结果",
    '<div class="toolbar">' +
      switches(
        ["全部", "训练", "留出"].map((v) => [v, v]),
        "studyPeriod",
        memo.studyPeriod,
      ) +
      '<select id="studyEnv" aria-label="市场环境">' +
      options(
        ["全部", "多头", "空头", "待确认"].map((v) => [
          v,
          v === "全部" ? "全部市场环境" : v,
        ]),
        memo.studyEnv,
      ) +
      "</select>" +
      btn("expSave", "保存实验") +
      btn("expCSV", "导出全部样本 CSV") +
      "</div>" +
      table(
        [
          "分组",
          "入围",
          "成交率",
          "已闭合",
          "净收益均值",
          "胜率",
          "最大不利波动",
        ],
        groups.map(([label, r]) => {
          const s = studyStats(r);
          return [
            label,
            s.n,
            fmt(s.fill) + "%",
            s.closed,
            signed(s.mean, "%"),
            fmt(s.win) + "%",
            signed(s.mae, "%"),
          ];
        }),
      ) +
      '<h3 class="subhead">逐笔样本</h3><p class="help">显示前 100 笔；导出包含所有样本、过滤原因及运行参数。费用与滑点按参数统一估算。</p>' +
      table(
        [
          "证券",
          "信号日",
          "区间",
          "行业判断",
          "资金判断",
          "成交结果",
          "净收益",
        ],
        filtered
          .slice(0, 100)
          .map((r) => [
            btn("sample", name(r.code), r.code + "|" + r.t, "link"),
            date(r.day),
            r.period,
            esc(r.bReason),
            esc(r.cReason),
            esc(r.status),
            signed(r.ret, "%"),
          ]),
      ),
  );
  $("studyEnv").onchange = (e) => {
    memo.studyEnv = e.target.value;
    studyResult();
  };
}
function portfolioPage() {
  const cfg = memo.simCfg || {},
    b = book();
  $("view").innerHTML =
    '<section class="panel"><form id="simForm"><div class="formgrid">' +
        input(
          "cash",
          "回放起始资金 / 元",
          cfg.cash ?? b.capital,
          "number",
          'min="1" step=".01"',
        ) +
        input(
          "risk",
          "单笔最大风险 / %",
          cfg.risk ?? 1,
          "number",
          'min=".01" max="100" step=".01"',
        ) +
        input(
          "single",
          "单票上限 / %",
          cfg.single ?? 25,
          "number",
          'min=".1" max="100" step=".1"',
        ) +
        input(
          "industry",
          "一级行业上限 / %",
          cfg.industry ?? 40,
          "number",
          'min=".1" max="100" step=".1"',
        ) +
        input(
          "maxHold",
          "最多持仓数",
          cfg.maxHold ?? 5,
          "number",
          'min="1" max="100"',
        ) +
        input(
          "hold",
          "默认持有交易日",
          cfg.hold ?? 5,
          "number",
          'min="1" max="120"',
        ) +
        input(
          "fee",
          "单边佣金 / 万分",
          cfg.fee ?? 5,
          "number",
          'min="0" max="100" step=".1"',
        ) +
        input(
          "slip",
          "单边滑点 / 万分",
          cfg.slip ?? 2,
          "number",
          'min="0" max="100" step=".1"',
        ) +
        input("minFee","每笔最低佣金 / 元",cfg.minFee ?? 0,"number",'min="0" step=".01"')+
        input("sellTax","卖出印花税 / 万分",cfg.sellTax ?? 0,"number",'min="0" step=".01"')+
        '</div><label><input type="checkbox" name="includeRetro" value="1" '+(cfg.includeRetro?'checked':'')+'>纳入事后补录、练习和时点未核验的预案</label> <button class="primary">运行组合复盘</button></form><details><summary>预案顺序与现金分配</summary>' +
        '<p class="help">只使用已保存的「拟参与」预案。同日按优先级从高到低、再按证券代码和预案编号排序。允许开盘先处置旧仓，再为新机会分配现金。</p></details></section><div id="simResult"></div>';
  if (memo.sim && memo.sim.asof === today()) simResult();
  $("simForm").onsubmit = async (e) => {
    e.preventDefault();
    const p = Object.fromEntries(
      [...new FormData(e.target)].map(([k, v]) => [k, +v]),
    );
    try {
      await runSim(p);
    } catch (err) {
      notify(err.message);
    }
  };
}
async function runSim(p) {
  const b = book(),
    plans = b.plans.filter((x) => x.day <= today()),
    trades = b.trades.filter((x) => x.day <= today()),
    seq = renderSeq,
    days = TCatalog.days.slice(0, memo.t + 1);
  if (!plans.some((x) => x.action === "拟参与") && !trades.length) {
    notify("请先写一张拟参与预案或登记实际成交，练习账本可载入实例。");
    return;
  }
  await Promise.all(
    [...new Set([...plans, ...trades].map((x) => x.code))].map(
      Market.loadStock,
    ),
  );
  if (seq !== renderSeq) return;
  const sim = D.portfolio(
      plans,
      days,
      Market.quote,
      (c, t) => Market.sector(c, t, "L1"),
      p,
    ),
    actual = [],
    prices = {};
  let peak = b.capital,
    dd = 0, actualPending=null, prior=[];
  for (let t = 0; t < days.length; t++) {
    const snap = D.ledger(b, days[t]);
    for (const h of prior) {
      const q=Market.quote(h.code,t);
      if (!actualPending && D.actionBetween(prices[h.code],q)) {
        const recorded=new Set((b.corporateActions || []).filter(a=>a.code===h.code && a.day>prices[h.code].day && a.day<=days[t]).map(a=>a.lot));
        if(h.lots.some(l=>l.qty && !recorded.has(l.origin)))actualPending={day:days[t],code:h.code};
      }
    }
    for(const h of prior)if(!snap.holdings.some(x=>x.code===h.code))delete prices[h.code];
    prior=snap.holdings;
    let val = snap.cash + snap.receivable,
      known = true;
    for (const h of snap.holdings) {
      const q = Market.quote(h.code, t);
      if (q) prices[h.code] = {...q,day:days[t]};
      if (!prices[h.code]) known = false;
      else val += prices[h.code].c * h.qty;
    }
    known=known && !actualPending;
    actual.push(known ? val : null);
    if (known) {
      peak = Math.max(peak, val);
      dd = Math.min(dd, D.pct(val, peak) ?? 0);
    }
  }
  memo.simCfg = p;
  memo.sim = { ...sim, actual, actualDD: dd, actualPending, asof: today(), plans, trades };
  simResult();
}
function simResult() {
  const s = memo.sim,
    cur = s.curve.at(-1),
    plans = s.plans.filter((p) => p.action === "拟参与"),
    start = Math.max(
      0,
      TCatalog.days.findIndex(
        (d) =>
          d >=
          (s.plans
            .concat(s.trades)
            .map((x) => x.day)
            .sort()[0] || today()),
      ) - 1,
    ),
    days = TCatalog.days.slice(start,memo.t+1);
  const attr = plans.map((p) => {
    const real = s.trades.filter((t) => t.plan === p.id),
      paper = s.events.filter((e) => e.id === p.id),
      buy = real.find((x) => x.side === "buy"),
      planned = paper.find((x) => x.side === "buy"),
      ex = real.find((x) => x.side === "sell"),
      expected = paper.find((x) => x.side === "sell");
    let why = [];
    if (!buy && planned) why.push("缺少实际买入记录");
    if (buy && !planned) why.push("模拟未买入");
    if (buy && planned) {
      if (
        buy.day !== planned.day ||
        Math.abs(buy.price - planned.price) > 0.005
      )
        why.push("入场日或价格差异");
      if (
        real.filter((x) => x.side === "buy").reduce((v, x) => v + x.qty, 0) !==
        planned.qty
      )
        why.push("仓位差异");
    }
    if (
      (expected || ex) &&
      (!expected ||
        !ex ||
        ex.day !== expected.day ||
        Math.abs(ex.price - expected.price) > 0.005)
    )
      why.push("退出差异");
    return [
      btn("planDetail", name(p.code), p.id, "link"),
      date(p.day),
      esc(paper.map((x) => x.status).join(" → ") || (!memo.simCfg.includeRetro && D.planTiming(p,TCatalog.days)!=="事前预案" ? D.planTiming(p,TCatalog.days)+" · 已排除" : "待下一交易日")),
      real.length,
      esc(why.join(" → ") || "无已识别差异"),
    ];
  });
  $("simResult").innerHTML =
    (s.pending ? '<p class="help">'+date(s.pending.day)+" "+esc(name(s.pending.code))+" 的除权口径待确认。模拟净值和回撤截至 "+date(cur.day)+"。</p>" : "") +
    '<div class="kpis">' +
    kpi("模拟收盘净值", money(cur.equity), "剩余现金 " + money(cur.cash)) +
    kpi("模拟最大回撤", signed(s.drawdown, "%"), "按每日收盘净值") +
    kpi("实际最大回撤", signed(s.actualDD, "%"), s.actualPending ? date(s.actualPending.day)+" "+name(s.actualPending.code)+" 公司行为待登记" : "按已登记成交和日收盘估值") +
    kpi(
      "最大行业占比",
      fmt(cur.largest * 100) + "%",
      "当前组合 · 今日锁定 " + cur.locked + " 股",
    ) +
    "</div>" +
    panel(
      "净值路径",
      chart(
        [
          {
            name: "照预案模拟",
            color: "var(--blue)",
            values: days.map((_,i)=>s.curve[start+i]?.equity ?? null),
          },
          { name: "实际记录", color: "var(--gold)", values: s.actual.slice(start) },
        ],
        days,
        "人民币元",
      ),
    ) +
    panel(
      "执行归因",
      table(["证券", "预案日", "模拟路径", "实际成交笔数", "差异"], attr),
    ) +
    panel(
      "模拟事件",
      table(
        ["交易日", "证券", "结果或跳过原因", "数量", "价格"],
        s.events.map((x) => [
          date(x.day),
          esc(name(x.code)),
          esc(x.status),
          x.qty || "—",
          fmt(x.price),
        ]),
      ),
      btn("simCSV", "导出事件与每日净值"),
    );
}
function download(name, text, type = "application/json") {
  const url = URL.createObjectURL(new Blob([text], { type })),
    a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}
function csv(name, rows) {
  const encode = (v) => {
    let s = String(v ?? "");
    if (/^\s*[=+@-]/.test(s) && !Number.isFinite(Number(s))) s = "'" + s;
    return '"' + s.replaceAll('"', '""') + '"';
  };
  download(
    name,
    "\uFEFF" + rows.map((r) => r.map(encode).join(",")).join("\r\n"),
    "text/csv;charset=utf-8",
  );
}
function parseCSV(s) {
  const rows = [];
  let row = [],
    v = "",
    q = false;
  s = s.replace(/^\uFEFF/, "");
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '"') {
      if (q && s[i + 1] === '"') {
        v += '"';
        i++;
      } else q = !q;
    } else if (c === "," && !q) {
      row.push(v.trim());
      v = "";
    } else if (c === "\n" && !q) {
      row.push(v.trim());
      if (row.some(Boolean)) rows.push(row);
      row = [];
      v = "";
    } else v += c;
  }
  if (q) throw Error("CSV 引号不完整。");
  row.push(v.trim());
  if (row.some(Boolean)) rows.push(row);
  return rows;
}
function csvImport() {
  modal(
    "导入实际成交",
    '<p>每笔成交请提供唯一成交编号。同一文件再次导入时自动去重。费用填本笔合计。</p><p class="note">id,day,code,side,qty,price,fee,plan<br>demo-1,20261102,000001.SZ,buy,100,11.00,5,</p>' +
      btn("csvTpl", "下载空模板") +
      '<label class="field">选择 UTF-8 CSV 文件<input id="tradeFile" type="file" accept=".csv,text/csv"></label><div id="importStatus" class="help"></div>',
  );
  $("tradeFile").onchange = async (e) => {
    try {
      const file = e.target.files[0];
      if (!file) return;
      const [headers, ...rows] = parseCSV(await file.text());
      if (
        !headers ||
        !["id", "day", "code", "side", "qty", "price", "fee"].every((k) =>
          headers.includes(k),
        )
      )
        throw Error("缺少必填列，请按模板导入。");
      const items = rows.map((r) => {
        const x = Object.fromEntries(headers.map((h, i) => [h, r[i] || ""]));
        return {
          id: x.id,
          day: x.day.replaceAll("-", ""),
          code: x.code.toUpperCase(),
          side: { 买入: "buy", 卖出: "sell" }[x.side] || x.side,
          qty: +x.qty,
          price: +x.price,
          fee: +x.fee,
          plan: x.plan || "",
        };
      });
      let count = 0;
      change((b) => {
        const ids = new Map(b.trades.map((t) => [t.id, t]));
        for (const x of items) {
          if (!x.id) throw Error("缺少成交编号。");
          if (ids.has(x.id)) {
            const old = ids.get(x.id);
            if (
              ["day", "code", "side", "qty", "price", "fee", "plan"].some(
                (k) => (old[k] || "") !== (x[k] || ""),
              )
            )
              throw Error("同一成交编号内容冲突：" + x.id);
            continue;
          }
          checkTrade(x);
          ids.set(x.id, x);
          b.trades.push(x);
          count++;
        }
      });
      memo.sim = null;
      render();
      $("importStatus").textContent =
        "完成，新增 " + count + " 笔，重复 " + (items.length - count) + " 笔。";
    } catch (err) {
      $("importStatus").textContent = err.message;
    }
  };
}
const hostControls = () =>
  location.protocol === "http:" && location.hostname === "127.0.0.1";
let lanClient=false;
let hostHistoryFloor="19901219";
const chartFloor=()=>frozenRevision ? (TCatalog.historyFloor || "19901219") : [hostHistoryFloor,TCatalog.historyFloor || "19901219"].sort()[1];
const localHTTP = () => hostControls() || lanClient;
function settings() {
  const i = memo.t,
    r = TSeries.ALL[i];
  modal(
    "数据与备份",
    '<div class="split"><div class="mini"><h3>本机行情</h3><p>已发布 ' +
      date(TCatalog.days[0]) +
      " 至 " +
      date(TCatalog.days.at(-1)) +
      "，规则 " + esc(TCatalog.rule) + "，共 " +
      TCatalog.days.length +
      " 个可选复盘日；图表最早至 " + date(TCatalog.chartHistory?.days?.[0] || TCatalog.days[0]) + "，证券名录 " +
      TCatalog.stocks.length +
      " 只证券。</p><p>" + date(today()) + " · " +
      esc(TCatalog.origin[today()]) +
      "。日线 " + fmt(r[3], 0) + " 只，大单资金覆盖 " + fmt(r[5], 0) + " / " + fmt(r[3], 0) +
      (r[5] === 0 ? " 只，当日净额缺数。" : " 只。") + "行业成员快照 " +
      date(TCatalog.membersDate) +
      '。</p><p class="help">市场与行业从本机 state/tushare/market.sqlite 发布，个股日线与复权指标保存在 state/tushare/stocks.sqlite。复盘页面加载 data/releases 下的快照。' +
      (TCatalog.seedEnd ? '截至 ' + date(TCatalog.seedEnd) + ' 的随附归档来自 daily-signal。market.db 提供原价日线和量能序列，pool.db 提供活筹序列、行业成员、资金与复权资料。' : '') +
      'TuShare 盘后更新成功后才会发布新的复盘日。</p>' +
      (TCatalog.seedEnd === "20261103" ? '<p class="help">2026-11-03 归档核对：5,216 只个股收盘价与原库相符。按成分复算，全市场量能与归档一致，活筹少 0.05 亿。413 个可对照行业中，农林牧渔一级量能少 23.51 亿、活筹少 23.77 亿。历史图沿用归档值。</p>' : '') +
      '<div class="actions">' +
      (hostControls()
        ? btn("sync", "更新盘后行情", "", "primary") + btn("fullSync","核验并补齐历史") + btn("schedule","定时更新") + btn("provider", "配置行情源")
        : lanClient ? "<p>行情更新、密钥和定时任务由主机管理。</p>" : "<p>打开项目启动器即可更新行情。</p>") +
      (localHTTP() && !frozenRevision && TCatalog.source==="TuShare" ? btn("dayAudit","核对当日覆盖") : "") +
      '</div><div id="syncStatus" class="help"></div><div id="lanLinks" class="help" hidden></div></div><div class="mini"><h3>本地账本</h3><p>个人账本和练习账本保存在当前浏览器 localStorage。固定使用同一浏览器和入口。更换浏览器、清理站点数据或由文件入口切换到本机地址前，先导出备份。</p><div class="actions">' +
      btn("backup", "导出完整备份") +
      btn("restore", "从备份恢复") +
      '</div><p class="help">备份包含两套账本、成交、原始预案、笔记和实验设置。密钥只由本机行情更新程序读取。</p></div></div><h3 class="subhead">口径说明</h3><p class="help">量能口径逐股计算 EMA10(成交量，手) × 收盘价 × 100 并折合亿元。单日或连续两日涨跌幅之和严格高于 +6.5% 转多，低于 −4.5% 转空。活筹阈值为 +5.4% / −2.6%。白线为双重 EMA10，斜率比较三日前。确认 N 型使用收盘价左右各三日严格分形，连续同型保留更极端者，最近两对高低点同向才确认。该日线确认口径独立标记，不采用事后回画。</p><p class="help">账户均使用人民币。整手与 T+1 按普通沪深股票建模。停牌或缺日线、开盘触及价格限制时采用保守成交假设。实际账本按交割单登记费用和公司行为。组合模拟在持仓跨除权时停止估值，等待核算。</p><div class="actions">' +
      btn("historySearch", "查完整个股库") +
      btn("course", "打开课程教材") +
      "</div>",
  );
  if (localHTTP()) {
    syncStatus(false);
    const body = $("dialogBody"),
      node = document.createElement("p");
    node.className = "note";
    body.append(node);
    fetch("/api/history/status")
      .then((r) => r.json())
      .then((h) => {
        if (h.securities === undefined) return;
        node.textContent =
          "完整个股库 · " +
          fmt(h.securities, 0) +
          " 只 / " +
          fmt(h.bars, 0) +
          " 条日线。绝对因子 " +
          fmt(h.absoluteFactors, 0) +
          " 条，归档复权指标 " +
          fmt(h.legacyAdjusted, 0) +
          " 条。起讫 " +
          date(h.first) +
          " 至 " +
          date(h.last) +
          (h.verifiedThrough ? "。逐股历史单独核对至 "+date(h.verifiedThrough) : "") +
          "。已有行情中，尚缺绝对因子 " +
          fmt(h.bars - h.absoluteFactors, 0) +
          " 条，尚缺技术参数 " +
          fmt(h.bars - h.metrics, 0) +
          " 条。" +
          (h.recoveredArchiveFields
            ? "从归档核对补入昨收 " + fmt(h.recoveredArchiveFields.preClose, 0) + " 条。"
            : "");
      })
      .catch(() => {
        node.textContent = "完整个股库暂不可用。";
      });
  }
}
let poll;
async function syncStatus(start) {
  clearTimeout(poll);
  const out = $("syncStatus");
  if (!out) return;
  try {
    const res = await fetch(
      start ? "/api/"+(start==="full"?"prepare":"sync") : "/api/status",
      start ? { method: "POST", headers: { "X-Workbench": "eod" } } : {},
    );
    if (!res.ok) throw Error("本机服务未响应");
    const x = await res.json();
    if (!$("syncStatus")) return;
    const links=$("lanLinks");
    if (links && hostControls() && x.lanUrls?.length) {
      links.replaceChildren("局域网访问　");
      for (const url of x.lanUrls) {
        const link=document.createElement("a");
        link.href=url;link.textContent=url;
        links.append(link,"　");
      }
      links.hidden=false;
    }
    out.textContent = x.providerConfigured === false && !x.running
      ? "可使用已下载的行情。要获取新交易日，请先配置 TuShare 密钥。"
      : x.message;
    if (x.piClose) {
      const h=x.piClose, phase={running:"正在更新",partial:"已发布，等待补齐字段",ready:"已就绪",closed:"休市",retry:"等待重试"};
      out.textContent+="　树莓派盘后更新 16:30（北京时间）"+(phase[h.status]?"，"+date(h.day)+" "+phase[h.status]:"")+"。";
    }
    if (!x.running && x.verified && x.verified.version===x.version) {
      const v=x.verified;
      out.textContent += "　两库已比对 "+date(v.first)+" 至 "+date(v.last)+"，"+v.days+" 个交易日，"+(v.counts?.["个股原价"] ?? 0).toLocaleString()+" 条个股日线。"+(v.securityCoverage ? "在籍覆盖通过 "+v.securityCoverage.verified+" 天，证据有限 "+v.securityCoverage.limited+" 天。" : "在籍覆盖待核验。")+(v.partialDays ? "其中 "+v.partialDays+" 天存在源端字段缺数，保留空值。" : "");
    }
    if (x.running) poll = setTimeout(() => syncStatus(false), 2500);
    if (x.version && x.version !== TCatalog.version && !x.running) {
      out.append(" ");
      const b = document.createElement("button");
      b.textContent = "载入新快照";
      b.onclick = () => location.reload();
      out.append(b);
    }
  } catch (e) {
    out.textContent = e.message;
  }
}
function restoreForm() {
  modal(
    "恢复本地账本",
    '<p class="note">恢复会替换此浏览器中的个人和练习账本。可先导出当前记录。读取文件并核对笔数后，再确认替换。</p>' +
      btn("backup", "导出当前记录") +
      '<label class="field">本地 JSON 备份<input id="restoreFile" type="file" accept=".json,application/json"></label><div id="restoreStatus"></div>',
  );
  $("restoreFile").onchange = async (e) => {
    try {
      const f = e.target.files[0];
      if (!f) return;
      if (f.size > 12e6) throw Error("备份文件过大。");
      const v = JSON.parse(await f.text());
      if (v.version !== 1) throw Error("不支持该备份版本。");
      D.validateBook(v.personal);
      D.validateBook(v.practice);
      $("restoreStatus").innerHTML =
        '<p class="note">个人账本：' +
        v.personal.trades.length +
        " 笔成交、" +
        v.personal.plans.length +
        " 张预案。练习账本：" +
        v.practice.trades.length +
        " 笔成交、" +
        v.practice.plans.length +
        ' 张预案。</p><button id="commitRestore" class="primary">确认替换两套本地账本</button>';
      $("commitRestore").onclick = () => {
        try {
          change((b, all) => {
            all.personal = v.personal;
            all.practice = v.practice;
          });
          memo.sim = null;
          memo.study = null;
          closeModal();
          render();
          notify("账本已恢复");
        } catch (err) {
          notify(err.message);
        }
      };
    } catch (err) {
      $("restoreStatus").textContent = err.message;
    }
  };
}
function noteForm(id, sector) {
  modal(
    sector ? "记录行业假设" : "追加收盘复核",
    '<form id="noteForm"><p>' +
      date(today()) +
      "　" +
      (sector ? esc(sname(sector)) : "原始预案保留当时判断") +
      '</p><label class="field">' +
      (sector
        ? "需求改变的证据、来源和可能推翻判断的条件"
        : "复核结果、退出意向、兑现或放弃原因") +
      '<textarea name="text" required></textarea></label><button class="primary">保存记录</button></form>',
  );
  $("noteForm").onsubmit = (e) => {
    e.preventDefault();
    try {
      const n = {
        id: safeid(),
        day: today(),
        text: new FormData(e.target).get("text").trim(),
        author: "本人",
        sector: sector || null,
      };
      if (!n.text) throw Error("请填写观察。");
      change((b) => {
        if (sector) b.notes.push(n);
        else {
          const p = b.plans.find((x) => x.id === id);
          (p.follow || (p.follow = [])).push(n);
        }
      });
      if (sector) sectorDetail(sector);
      else planDetail(id);
    } catch (err) {
      notify(err.message);
    }
  };
}
async function example() {
  if (memo.book !== "practice") return;
  await Promise.all([Market.prepareScans(),Market.prepareNames()]);
  if (memo.book !== "practice") return;
  const t = Math.max(0, memo.t - 10),
    raw = Market.scan(t);
  let found = 0,
    selected = 0;
  for (let j = 0; j < raw.length && selected < 3; j += 2) {
    if (!(raw[j+1]&1) || Market.riskName(Market.screenName(TCatalog.stocks[raw[j]],TCatalog.days[t])))continue;
    const code = TCatalog.stocks[raw[j]][0];
    await Market.loadStock(code);
    const q = Market.quote(code, t);
    if (!q) continue;
    selected++;
    const id = "exercise-" + TCatalog.days[t] + code;
    if (book().plans.some((p) => p.id === id)) continue;
    change((b) =>
      b.plans.push({
        id,
        code,
        day: TCatalog.days[t],
        timing:"exercise",
        action: "拟参与",
        reason: "练习：历史宽表入围，观察下一可成交开盘能否在预算内参与。",
        method: D.rules.wide,
        ref: "",
        max: D.round(q.c * 1.02),
        stop: D.round(q.c * 0.96),
        budget: 500,
        priority: 4 - selected,
        life: 1,
        rule: TCatalog.rule,
        release: TCatalog.version,
        evidence: q,
        follow: [],
      }),
    );
    found++;
  }
  memo.sim = null;
  render();
  notify("已加入 " + found + " 张练习预案，可在组合复盘中回放");
}
function openOriginView() {
  const dates=Market.chartDays();
  memo.historyBatches=Math.ceil(new Set(dates.map(d=>d.slice(0,4))).size/3);
  memo.sector=""; firstReview=false;
  memo.chartEnd=Math.min(memo.window-1,dates.indexOf(today()));
  render();
}
let olderRequest=null;
async function backfillFromChart(span,end) {
  if(olderRequest)return;
  const first=Market.chartDays()[0], reviewDay=today(), version=TCatalog.version;
  const task=olderRequest={};
  let requested=false;
  function currentWindow() {
    const m=rotationPlotState?.model;
    return memo.page==="market" && today()===reviewDay && m?.dates[m.t]===end && rotationPlotState.plot.start===0;
  }
  async function check() {
    try {
      if(!currentWindow()){olderRequest=null;return;}
      const response=await fetch("/api/chart/range");
      if(!response.ok)throw Error("重开项目启动器，即可从本机补更早的日线。");
      const job=await response.json();
      if(!currentWindow()){olderRequest=null;return;}
      if(job.version!==version && job.first && job.first<first) {
        const q=new URLSearchParams({day:reviewDay,through:end,span:String(span),sector:memo.sector,
          level:memo.level,col:String(memo.col),stock:memo.compareStock,sort:memo.sort,dir:String(memo.sortDir),
          memberSort:linksOrder,memberDir:String(linksDir)});
        location.assign("?"+q);return;
      }
      if(!job.running) {
        if(requested)throw Error(job.lastJob?.error || "未取得更早日期，可按 ↓ 重试。");
        if(!job.providerConfigured)throw Error("请在数据与备份配置 TuShare 密钥后按 ↓ 续取。");
        const r=await fetch("/api/chart/older",{method:"POST",headers:{"X-Workbench":"eod"}});
        if(!r.ok)throw Error("补取历史尚未启动，可再按 ↓ 重试。");
        requested=true;
      }
      if(olderRequest===task) {
        $("loadOlder").textContent="正在补更早日线…";
        setTimeout(check,3000);
      }
    } catch(e) {
      olderRequest=null;
      if(currentWindow()){$("loadOlder").textContent="重试补取历史";notify(e.message);}
    }
  }
  await check();
}
function restoreChartWindow(q) {
  const days=Market.chartDays(),end=days.indexOf(q.get("through"));
  if(end<0 || days[end]>today())return;
  const span=Math.min(end+1,Math.max(1,Number(q.get("span"))||100));
  const years=new Set(days.slice(end-span+1,days.indexOf(today())+1).map(d=>d.slice(0,4)));
  memo.historyBatches=Math.ceil(years.size/3);memo.chartEnd=end;memo.window=span;
  const level=q.get("level");
  if(["L1","L2","L3"].includes(level))memo.level=level;
  const sector=q.get("sector")||"";
  memo.sector=TCatalog.sectors[sector]?sector:"";memo.col=Number(q.get("col")==="1");
  firstReview=false;industryChosen=true;
  const stock=q.get("stock");
  if(stock && Market.stock(stock)){memo.compareStock=stock;memberChosen=true;}
  const sort=q.get("sort");
  if(industrySorts[sort]){memo.sort=sort;memo.sortDir=q.get("dir")==="1"?1:-1;
    if(!["name","shape","up","down","riseThenRelative5"].includes(sort))memo.industryValue=sort;}
  if(memberLabels[q.get("memberSort")]){linksOrder=q.get("memberSort");linksDir=q.get("memberDir")==="1"?1:-1;}
}
async function historyDownload(action) {
  const statusReply=await fetch("/api/chart/history-start");
  if (!statusReply.ok) {
    if (statusReply.status===404) throw Error("当前服务尚未更新，重新打开本文件夹的启动器即可补取历史。");
    throw Error("本机历史服务未响应，请重试。");
  }
  const existing=await statusReply.json();
  if (action==="first" && existing.replay) {
    location.assign("?version="+encodeURIComponent(existing.replay.version)+"&chartAt=first");
    return;
  }
  if (!existing.job.running && !hostControls()) {
    openOriginView();
    notify("已到主机发布的历史起点 "+date(Market.chartDays()[0]));
    return;
  }
  if (!existing.job.running) {
    const r=await fetch(action==="first"?"/api/full":"/api/chart/older",{method:"POST",headers:{"X-Workbench":"eod"}});
    if(!r.ok)throw Error((await r.json()).error || "本机补取任务未启动");
  }
  modal("历史行情",'<p id="historyDownloadStatus">正在检查已保存的交易日…</p><div id="historyDownloadActions"></div>');
  const seq=modalSeq;
  async function pollHistory() {
    if(seq!==modalSeq || !$("historyDownloadStatus"))return;
    try {
      const r=await fetch("/api/chart/history-start");
      if(!r.ok)throw Error("本机服务未响应");
      const {job,replay}=await r.json();
      if(seq!==modalSeq)return;
      $("historyDownloadStatus").textContent=job.message;
      let link="";
      if(action==="first" && replay) link='<a class="btn" href="?version='+encodeURIComponent(replay.version)+'&chartAt=first">打开 '+date(replay.first)+' 起的行情</a>';
      if(job.version && job.version!==TCatalog.version) link+='<a class="btn" href="./?expandHistory=1&day='+today()+'">载入已发布的历史</a>';
      if(!job.running && !link && hostControls()) link=btn("retryHistorical", "继续补取",action);
      $("historyDownloadActions").innerHTML=link;
      if(job.running) setTimeout(pollHistory,2500);
    } catch(e) {if(seq===modalSeq) $("historyDownloadStatus").textContent=e.message;}
  }
  await pollHistory();
}
async function act(key, val) {
  if(key==="homeMarket" || key==="homeSector") {
    if(key==="homeSector" && !TCatalog.sectors[val])return;
    memo.chartEnd=null;memo.historyBatches=1;memo.page="market";
    memo.parent="";memo.indSearch="";memo.rotationFilter="all";memo.compareStock="";
    firstReview=false;industryChosen=true;memberChosen=false;
    if(key==="homeSector"){
      memo.level=TCatalog.sectors[val].level;memo.sector=val;
      const activeSort=$("homeRanks")?.dataset?.metric || homeSort;
      memo.sort=activeSort==="alpha"?"alpha":"riseThenRelative5";memo.sortDir=homeAscending?1:-1;
      memo.industryValue=memo.sort==="alpha"?"alpha":"relative5";
    }else{memo.col=Number(val)==1?1:0;memo.sector="";}
    render();return;
  }
  if(key==="homeRule" && homeRules.includes(val)){
    memo.rule=val;memo.scope="";memo.search="";memo.scanCap=false;memo.scanStock="";
    await act("tab","scan");return;
  }
  if(key==="homeBook" && ["lots","plans"].includes(val)){
    memo.ledgerTab=val;await act("tab","book");return;
  }
  if(key==="industrySort"){industryChosen=true;setIndustrySort(val,true);return;}
  if(key==="memberSort" && memberLabels[val]){
    memberChosen=true;linksDir=linksOrder===val?-linksDir:val==="name"?1:-1;linksOrder=val;
    if(rotationPlotState)await showMarketLinks(rotationPlotState,$("linkBody"));return;
  }
  if(key==="focus" || key==="unfocus")industryChosen=true;
  if (key==="retryHistorical") {await historyDownload(val);return;}
  if (key==="chartOrigin") {
    if (Market.chartDays()[0]<=chartFloor()) openOriginView();
    else if (localHTTP() && !frozenRevision) await historyDownload("first");
    else {memo.historyBatches=100;memo.chartEnd=Math.min(memo.window-1,Market.chartDays().indexOf(today()));render();notify("已到此快照起点 "+date(Market.chartDays()[0]));}
    return;
  }
  if(key==="scanStock"){await selectScanStock(val);return;}
  if(key==="chartEarlier"){
    const chart=scanState;
    if(chart?.code===val){
      await scanHistory(chart,true);
      if(chart===scanState && !chart.days?.length && chart.full)$("scanHistoryStatus").textContent="已到历史起点。";
    }
    return;
  }
  if (key === "retryScan") {render();return;}
  if (key === "retryChart") { bindRotation(memo.sector || "ALL"); return; }

  if (key === "breadthFilter") {
    breadthFilter=!breadthFilter;
    if(rotationPlotState) await showMarketLinks(rotationPlotState,$("linkBody"));
    return;
  }
  if (key==="turnStock") {
    const [day,code]=val.split("|");
    await fullStock(code,day);return;
  }
  if (key === "retryLinks" || key === "linkMode") {
    if (key === "linkMode") linkMode = val;
    if (rotationPlotState) showMarketLinks(rotationPlotState, $("linkBody"));
    return;
  }
  if (key === "compareStock") { selectCompareStock(val); return; }
  if (key === "retryStockChart") {
    if (rotationPlotState) renderStockPanel(rotationPlotState);
    return;
  }
  if(key==="corporate"){corporateForm(val);return;}
  if (key === "ledgerTab") {
    memo.ledgerTab = val;
    bookPage();
    $("ledgerTab-" + val).focus?.({preventScroll:true});
    return;
  }
  if (key === "historySearch") {
    historyFinder();
    return;
  }
  if (key === "historyStock") {
    await fullStock(val);
    return;
  }
  if (key === "tab") {
    if(!tabs.some(([id])=>id===val))return;
    if(val!==memo.page) {
      const charts=["market","scan"];
      if(memo.t!==TCatalog.days.length-1 && !(charts.includes(val) && charts.includes(memo.page)))setReviewDay(TCatalog.days.length-1);
      $("replayMenu").open=false;
    }
    memo.page = val;
    closeModal();
    render();
    $("tab-" + val).focus?.({preventScroll:true});
    return;
  }
  if (key === "rotDay") {
    setReviewDay(Number(val)); render(); $("rotBoard").focus?.({preventScroll:true}); return;
  }
  if (key==="stockOverlay") {
    setStockOverlay(val);
    return;
  }
  if (key === "window" || key === "col") {
    memo[key] = +val;
    render();
    return;
  }
  if (key === "level" || key === "allsectors") {
    if (key === "level" && memo.level!==val) {
      memo.level=val;
      if(memo.sector){firstReview=true;industryChosen=false;}
    }
    memo.parent = "";
    memo.indSearch = "";
    render();
    return;
  }
  if (key === "sector") {
    await sectorDetail(val);
    return;
  }
  if (key === "focus" || key === "compareSector" || key === "unfocus") {
    const inMarket = memo.page === "market";
    memo.page = "market";
    const sector = key === "unfocus" ? "" : val;
    closeModal();
    if (inMarket) showIndustry(sector, key === "compareSector");
    else { memo.sector = sector; render(); }
    return;
  }
  if (key === "drill") {
    memo.parent = val;
    memo.indSearch = "";
    memo.level = TCatalog.sectors[val].level === "L1" ? "L2" : "L3";
    memo.page = "market";
    closeModal();
    render();
    return;
  }
  if (key === "scope" || key === "unscope") {
    memo.scope = key === "scope" ? val : "";
    memo.search = "";
    memo.page = "scan";
    closeModal();
    render();
    return;
  }
  if (key === "stock") {
    await stockDetail(val);
    return;
  }
  if(key==="watchStock" || key==="watchPreview"){if(watchView)await watchView.select(val,key==="watchPreview" && !book().watch.includes(val));return;}
  if(key==="watch" && watchView){await watchView.select(val,true);return;}
  if(key==="watch" || key==="watchFromDetail"){watchForm(val,key==="watchFromDetail");return;}
  if (key === "plan") {
    planForm(val);
    return;
  }
  if (key === "planDetail") {
    planDetail(val);
    return;
  }
  if (key === "related") {
    const p = book().plans.find((x) => x.id === val);
    await Market.loadStock(p.code);
    planForm(p.code, val);
    return;
  }
  if (key === "follow" || key === "hypothesis") {
    noteForm(key === "follow" ? val : null, key === "hypothesis" ? val : null);
    return;
  }
  if (key === "trade") {
    tradeForm(val);
    return;
  }
  if (key === "booktype") {
    memo.book = val;
    memo.sim = null;
    memo.study = null;
    memo.simCfg = null;
    render();
    return;
  }
  if (key === "lots") {
    const h = D.ledger(book(), today()).holdings.find((x) => x.code === val);
    modal(
      name(val) + " · 持仓批次",
      table(
        ["买入日", "剩余股数", "可卖股数", "单位成本"],
        h.lots
          .filter((l) => l.qty)
          .map((l) => [
            date(l.day),
            l.qty,
            (l.sellFrom ? l.sellFrom<=today() : l.day<today()) ? l.qty : 0,
            fmt(l.unit),
          ]),
      ),
    );
    return;
  }
  if (key === "capital") {
    modal(
      "设置期初资金",
      '<form id="capitalForm"><div class="formgrid">' +
        input(
          "capital",
          "最初投入的现金 / 元",
          book().capital,
          "number",
          'step=".01" min="0"',
        ) +
        '</div><button class="primary">保存并重算账本</button></form>',
    );
    $("capitalForm").onsubmit = (e) => {
      e.preventDefault();
      try {
        change((b) => {
          b.capital = +new FormData(e.target).get("capital");
        });
        memo.sim = null;
        memo.simCfg = null;
        closeModal();
        render();
      } catch (err) {
        notify(err.message);
      }
    };
    return;
  }
  if (key === "example") {
    await example();
    return;
  }
  if (key === "importTrades") {
    csvImport();
    return;
  }
  if (key === "csvTpl") {
    csv("成交导入模板.csv", [
      ["id", "day", "code", "side", "qty", "price", "fee", "plan"],
    ]);
    return;
  }
  if (key === "course") {
    window.open("assets/course.html", "_blank", "noopener");
    return;
  }
  if (key === "manualrules") {
    modal(
      "结构确认与卖点",
      '<p class="note">SB1 关联前一次 B1，先写清上一张预案为何失效。B3 关联 B2 阳线，在回落中寻找承接和参照低点。两者都需要在看过截至当天的日线后手动确认。</p><p class="help">B2 可复核常规 N 型、平行重炮、灾后重建。退出分为守新仓低点、已有浮盈部分兑现、DD 与 S1／S2／S3。将判断和参照 K 写入原预案的收盘跟进。B1 通常观察约三个交易日；B2 从买入算第一天，下一日复核延续。</p>' +
        btn("course", "阅读图例与失败案例"),
    );
    return;
  }
  if (key === "studyPeriod") {
    memo.studyPeriod = val;
    studyResult();
    return;
  }
  if (key === "expSave") {
    const s = memo.study;
    change((b) =>
      b.experiments.push({
        id: safeid(),
        params: s.params,
        version: s.version,
        rule: TCatalog.rule,
        start: TCatalog.days[s.params.from],
        end: TCatalog.days[s.params.to],
        split: TCatalog.days[s.params.split],
        summary: [
          studyStats(s.rows),
          studyStats(s.rows.filter((r) => r.B)),
          studyStats(s.rows.filter((r) => r.C)),
        ],
      }),
    );
    render();
    notify("实验参数、版本与汇总已保存");
    return;
  }
  if (key === "loadExp") {
    const e = book().experiments.find((x) => x.id === val);
    const vals = [e.start, e.end, e.split].map((d) => TCatalog.days.indexOf(d));
    if (vals.some((x) => x < 0 || x > memo.t))
      throw Error("本次复盘日期窗口不覆盖该实验。");
    memo.studyCfg = { ...e.params, from: vals[0], to: vals[1], split: vals[2] };
    memo.study = null;
    render();
    notify("已载入参数；重新运行会使用当前快照");
    return;
  }
  if (key === "expCSV") {
    const s = memo.study,
      p = s.params;
    csv("历史对照-" + today() + ".csv", [
      [
        "日期",
        "代码",
        "行业",
        "环境",
        "区间",
        "A",
        "B",
        "C",
        "B理由",
        "C理由",
        "执行状态",
        "入场日",
        "退出日",
        "净收益%",
        "不利波动%",
        "版本",
        "规则",
        "持有期",
        "单边费用万分",
        "滑点万分",
      ],
      ...s.rows.map((r) => [
        r.day,
        r.code,
        sname(r.sector),
        r.env,
        r.period,
        1,
        +r.B,
        +r.C,
        r.bReason,
        r.cReason,
        r.status,
        TCatalog.days[r.ent],
        TCatalog.days[r.exitDay],
        r.ret,
        r.mae,
        s.version,
        p.rule,
        p.hold,
        p.fee,
        p.slip,
      ]),
    ]);
    return;
  }
  if (key === "simCSV") {
    const s = memo.sim;
    csv("组合复盘-" + today() + ".csv", [
      [
        "类型",
        "日期",
        "证券",
        "预案",
        "事件",
        "数量",
        "价格",
        "模拟净值",
        "现金",
        "锁定股数",
        "最大行业占比",
        "实际净值",
      ],
      ...s.events.map((e) => [
        "事件",
        e.day,
        e.code,
        e.id,
        e.status,
        e.qty,
        e.price,
      ]),
      ...s.actual.map((actual, i) => [
        "日结",
        TCatalog.days[i],
        "",
        "",
        "",
        "",
        "",
        s.curve[i]?.equity,
        s.curve[i]?.cash,
        s.curve[i]?.locked,
        s.curve[i]?.largest,
        actual,
      ]),
    ]);
    return;
  }
  if (key === "sample") {
    const [code, t] = val.split("|");
    memo.t = +t;
    render();
    await stockDetail(code);
    return;
  }
  if (key === "backup") {
    download("知行账本-" + today() + ".json", JSON.stringify(store, null, 2));
    return;
  }
  if (key === "restore") {
    restoreForm();
    return;
  }
  if (["schedule","installSchedule","removeSchedule"].includes(key)) {
    modal("本机定时更新","正在读取系统任务…");
    try {
      const action=key==="schedule"?"":key==="installSchedule"?"install":"remove";
      const response=await fetch("/api/schedule"+(action?"/"+action:""),action?{method:"POST",headers:{"X-Workbench":"eod"}}:{});
      const s=await response.json();
      if (!response.ok) throw Error(s.error || "本机定时任务不可用。");
      const status=s.registered?(s.thisFolder?"已启用此目录。":"已注册其他目录的工作台。"):"尚未启用。";
      const timing=s.beijingClose ? "北京时间 16:30 开始。当日数据尚未到齐时，16:40、16:50、17:00、17:15 和 18:00 再检查。" : "每小时检查一次，以北京时间 18 时为盘后更新界线。同一交易日完成后，再分批补早期历史。";
      $("dialogBody").innerHTML='<p>'+status+' '+timing+'</p>'+
        (s.lastError?'<p class="help">'+esc(s.lastError)+'</p>':'')+
        (s.available?'<div class="actions">'+btn("installSchedule",s.registered?"改用当前目录":"启用定时更新")+
           (s.thisFolder?btn("removeSchedule","停用定时更新"):"")+'</div>':'<p>此系统未提供 '+esc(s.tool)+'。可通过系统任务调用 jobs.py scheduled。</p>');
    } catch(e) { $("dialogBody").textContent=e.message; }
    return;
  }
  if (key === "dayAudit") {
    const day=today();
    modal(date(day)+" 数据覆盖","正在核对本机行情库…");
    try {
      const r=await reviewRequest("coverage",{day});
      const fields=r["覆盖条数"], coverage=r["证券覆盖核验"] || {}, detail=r["当日证券覆盖"];
      $("dialogBody").innerHTML='<table><thead><tr><th>字段</th><th>记录数</th></tr></thead><tbody>'+
        Object.entries({...fields,...r["与前一交易日比较"]}).map(([label,n])=>'<tr><td>'+esc(label)+'</td><td>'+fmt(n,0)+'</td></tr>').join("")+
        '</tbody></table><p class="help">'+(r["按日两库及市场走势缺口"].length?'两库或市场走势存在缺口。':'已核对市场日线、个股日线与市场走势。')+
        (coverage.verified?'在籍证券已逐只核验。':coverage.limited?'名录、停牌记录或行情源覆盖有限。':coverage.pending?'有在籍证券缺日线，待补取。':'当日在籍覆盖尚未核验。')+
        (r["部分字段缺数日期"].length?'部分字段缺数。':'各项均覆盖当日行情。')+'</p>'+
        (detail?.["在籍证券"]!=null ? '<p class="help">在籍 '+fmt(detail["在籍证券"],0)+' 只，有日线 '+fmt(detail["日线证券"],0)+' 只，确认停牌 '+fmt(detail["确认停牌"],0)+' 只，缺报价待确认 '+fmt(detail["待确认证券"],0)+' 只。'+
          (detail["示例"]?'缺报价示例 '+esc(detail["示例"])+'。':'')+'</p>' : '');
    } catch(e) { $("dialogBody").textContent=e.message; }
    return;
  }
  if (key === "sync" || key === "fullSync") {
    await syncStatus(key==="fullSync"?"full":"sync");
    return;
  }
  if (key === "provider") {
    const state = await fetch("/api/status").then((r) => r.json());
    if (state.providerFromEnvironment) {
      notify("当前行情密钥来自本机 TUSHARE_TOKEN 环境变量。");
      return;
    }
    modal("配置行情源", '<p>盘后更新使用 TuShare。密钥仅保存到此工作台的本机文件。</p>' +
      '<label class="field">TuShare 密钥<input id="providerToken" type="password" maxlength="256" autocomplete="off"></label>' +
      '<div class="actions">' + btn("saveProvider", state.providerConfigured ? "替换密钥" : "保存密钥", "", "primary") + '</div>');
    return;
  }
  if (key === "saveProvider") {
    const input = $("providerToken");
    const token = input.value.trim();
    if (!token) return notify("请输入 TuShare 密钥。");
    const response = await fetch("/api/provider", {
      method: "POST", headers: { "Content-Type": "application/json", "X-Workbench": "eod" },
      body: JSON.stringify({ token }),
    });
    if (!response.ok) return notify((await response.json()).error || "保存失败。");
    input.value = "";
    settings();
    showPreparation();
    notify("密钥已保存，工作台会自动准备行情。");
    return;
  }
}
let instrumentDirectory;
function historyFinder() {
  if(!localHTTP()){
    modal("完整个股数据库","<p>请从本机启动器进入，查询上市以来的行情与参数。</p>");
    return;
  }
  modal("查询完整个股数据库",
    '<div class="toolbar"><input id="histQuery" type="search" aria-label="搜索完整个股库" placeholder="代码、简称或拼音首字母"><button id="histGo">查找</button></div><div id="histFound"></div>');
  const seq=modalSeq, input=$("histQuery"), found=$("histFound");
  let request=0,timer;
  const catalog=instrumentDirectory || (instrumentDirectory=fetch("/api/history/search?catalog=1").then(async response=>{
    if(!response.ok)throw Error();
    const rows=await response.json();
    return Array.isArray(rows) && rows.length ? rows : null;
  }).catch(()=>{instrumentDirectory=null;return null;}));
  async function search(){
    const current=++request,q=input.value.trim(),day=today();
    if(!q){found.innerHTML="";return;}
    found.textContent="查询中…";
    try{
      const [directory]=await Promise.all([catalog,Market.prepareNames().catch(()=>{})]);
      if(current!==request || seq!==modalSeq)return;
      let hits=Market.searchSecurities(q,day,directory);
      if(!directory){
        // Older local servers can still enrich snapshot matches and find delisted names.
        const keyword=hits.length===1?hits[0].code:q;
        const resp=await fetch("/api/history/search?q="+encodeURIComponent(keyword));
        if(!resp.ok)throw Error("本机个股库暂不可用");
        const extra=await resp.json();
        const merged=new Map(hits.map(r=>[r.code,r]));
        for(const row of extra)merged.set(row.code,row);
        hits=[...merged.values()];
      }
      if(current!==request || seq!==modalSeq)return;
      found.innerHTML='<div class="help">匹配 '+hits.length+' 只'+(hits.length>80?" · 显示最相关的 80 只":"")+'</div>'+table(
        ["股票","上市日","退市日"],hits.slice(0,80).map(x=>[btn("historyStock",x.name+" "+x.code,x.code,"link"),date(x.listed),date(x.delisted)]),"没有匹配的证券。");
    }catch(e){if(current===request && seq===modalSeq)found.textContent=e.message;}
  }
  input.oninput=()=>{request++;clearTimeout(timer);timer=setTimeout(search,140);};
  $("histGo").onclick=()=>{clearTimeout(timer);search();};
  input.onkeydown=e=>{if(e.key==="Enter")$("histGo").click();};
  input.focus?.();
}
async function fullStock(code, asof = today()) {
  if (!localHTTP()) {
    historyFinder();
    return;
  }
  modal(code + " · 完整个股日线", "<p>正在本机读取截至所选日期的历史…</p>");
  const seq = modalSeq;
  const url = "/api/history/" + encodeURIComponent(code),
    query = "?asof=" + asof + "&basis=qfq";
  const response = await fetch(url + query);
  if (seq !== modalSeq) return;
  if (!response.ok) {
    modal(code, "暂无该证券历史或本机行情库尚未就绪。");
    return;
  }
  const result = await response.json();
  if (seq !== modalSeq) return;
  const last = result.rows.at(-1),
    anchor = result.anchor;
  const sample = result.rows.slice(-250),
    labels = sample.map((x) => x.day);
  const chartHtml = sample.length
    ? chart(
        [
          { name: "收盘", color: "var(--blue)", values: sample.map((x) => x.c) },
          ...overlayLines().map((line) => ({
            name: line.label + " · " + line.name, color: line.color, values: sample.map((x) => x[line.field]),
          })),
        ],
        labels,
        "元 · 最近 250 根",
      )
    : "";
  modal(
    (formerIdentity(result.stock.code,asof) || result.stock.name + " · " + result.stock.code),
    '<div class="toolbar"><label>基准日 <input id="hfDay" type="date" max="' +
      date(today()) +
      '" value="' +
      date(asof) +
      '"></label><span>前复权</span>' + overlaySelect("historyOverlay") + '<a class="btn" download="' +
      code + "-qfq-" +
      asof +
      '.csv" href="' +
      url +
      ".csv" +
      query +
      '">导出该股全部日线及参数</a></div><p class="help">有效日线 ' +
      result.rows.length +
      " 条，上市日 " +
      date(result.stock.listed) +
      "。基准行情日 " +
      date(anchor?.day) +
      "，绝对因子 " +
      fmt(anchor?.factor, 5) +
      (anchor?.factor>0 ? "。缺少当日因子的价格留空。" : anchor?.archive_scale>0 ? "。按同源归档行情折算为基准日价格。" : "。缺少前复权基准，价格留空。") + "</p>" +
      chartHtml +
      '<h3 class="subhead">所选日参数</h3><div class="pills">' +
      [
        ["MA5", "ma5"],
        ["MA10", "ma10"],
        ["MA20", "ma20"],
        ["MA60", "ma60"],
        ["DIF", "dif"],
        ["DEA", "dea"],
        ["MACD", "hist"],
        ["K", "k"],
        ["D", "d"],
        ["J", "j"],
        ["白线", "white"],
        ["黄线", "yellow"],
        ["砖值", "brick"],
        ["短端", "short"],
        ["长端", "long"],
      ]
        .map(([l, k]) => tag(l + " " + fmt(last?.[k])))
        .join("") +
      '</div><p class="help">指标计算基准：' +
      esc(last?.basis || "待补齐") +
      "；参数版本 " +
      esc(result.version) +
      '。价格型指标与图中收盘使用同一基准。</p><h3 class="subhead">最近 100 根日线</h3>' +
      table(
        [
          "日期",
          "开",
          "高",
          "低",
          "收",
          "前复权昨收",
          "当日涨跌幅 / %",
          "成交量 / 手",
          "成交额 / 千元",
          "因子",
        ],
        result.rows
          .slice(-100)
          .reverse()
          .map((x) => [
            date(x.day),
            fmt(x.o),
            fmt(x.h),
            fmt(x.l),
            fmt(x.c),
            fmt("raw_pre_close" in x ? x.pre_close :
              x.pre_close != null && x.factor > 0 && anchor?.factor > 0 ? x.pre_close * x.factor / anchor.factor : null),
            fmt(x.pct_chg),
            fmt(x.vol, 0),
            fmt(x.amount),
            fmt(x.factor, 5),
          ]),
      ),
  );
  const redraw = () => {
    const day = $("hfDay").value.replaceAll("-", "");
    if (D.dayOK(day) && day <= today())
      fullStock(code, day).catch((e) => notify(e.message));
  };
  $("hfDay").onchange = redraw;
  $("historyOverlay").onchange=e=>{setStockOverlay(e.target.value);redraw();};
}
const reviewEvidence = new Map();
let evidenceTimer = null;
function showEvidence(state,i) {
  const {model,focus}=state, day=model.dates[i], node=$("sourceAtCursor");
  if (!node) return;
  const row=model.rows[i], source=TCatalog.origin[day] || TCatalog.source || "历史归档";
  const text=(name,member,quoted,flow)=>name+" · "+sname(focus)+" · "+
    (member==null?"":"在籍 "+member+" · ")+"日线 "+(quoted??"—")+" · 大单覆盖 "+(flow??"—");
  const key=TCatalog.version+focus+day;
  const fallback=text(source,null,row[3],row[5]);
  node.textContent=reviewEvidence.get(key)||fallback;
  clearTimeout(evidenceTimer);
  if (!localHTTP() || frozenRevision || !TCatalog.source || reviewEvidence.has(key)) return;
  evidenceTimer=setTimeout(async()=>{
    try {
      const x=await reviewRequest("evidence",{day,sector:focus});
      const info=text(x.source||source,x.members,x.quotes,x.flow);
      if(reviewEvidence.size>800) reviewEvidence.clear();
      reviewEvidence.set(key,info);
      if(rotationPlotState===state && state.hoverIndex===i) {node.textContent=info;state.showStockHover(i);}
    } catch { /* The snapshot still supplies its own published coverage. */ }
  },110);
}
function holdingCondition(plan,quote,lot,ledger,day) {
  if(!plan)return "未关联预案";
  if(!D.number(quote?.c))return "缺当日收盘";
  if((plan.evidence?.factor>0 && quote.factor>0 && plan.evidence.method===quote.method && quote.method!==2 && D.actionBetween(plan.evidence,quote)) ||
    (ledger?.corporateActions || []).some(a=>a.lot===lot?.origin && a.day>plan.day && a.day<=day))return "除权后须复核原认错位";
  if(!(plan.stop>0))return "未设认错位";
  return quote.c<plan.stop?"收盘跌破认错位":"守住认错位";
}
async function holdingReview(snap,day) {
  const node=$("holdingChecks");
  if (!node || !snap.holdings.length) return;
  const t=memo.t, ledger=book();
  try {
    await Promise.all(snap.holdings.filter(h=>Market.stock(h.code)).map(h=>Market.loadStock(h.code)));
    if($("holdingChecks")!==node || memo.t!==t)return;
    const rows=[];
    for(const h of snap.holdings) {
      const q=Market.quote(h.code,t);
      for(const lot of h.lots.filter(l=>l.qty>0)) {
        const p=ledger.plans.find(x=>x.id===lot.plan && x.day<=day);
        const condition=holdingCondition(p,q,lot,ledger,day);
        const lines=!D.number(q?.w)||!D.number(q?.y)?"双线缺数":q.w>q.y?"白＞黄":q.w<q.y?"白＜黄":"白＝黄";
        rows.push([esc(name(h.code))+" "+date(lot.day),lot.qty,
          p?btn("planDetail","原预案",p.id,"link"):"—",fmt(p?.stop),fmt(q?.c),condition+" · "+lines,
          q?.flags & D.bits.dd ? "DD" : "—"]);
      }
    }
    node.innerHTML=table(["持仓批次","股数","预案","认错位","收盘","收盘复核","退出标记"],rows);
  } catch(e){if($("holdingChecks")===node)node.textContent=e.message;}
}
async function firstRun(brokenVersion=null) {
  const pane=$("fatal");
  if (!localHTTP()) {pane.textContent="请用项目内的启动器打开工作台，首次启动会自动准备行情。";return;}
  pane.hidden=false;
  pane.innerHTML='<section class="panel setup"><h2>准备本地日线</h2><p id="initState" role="status"></p>'+
    '<form id="initCredentials" hidden><label>TuShare 密钥 <input id="initToken" required type="password" autocomplete="new-password"></label> <button>保存并开始</button></form>'+
    '<button id="initRetry" hidden>重新核验并续传</button></section>';
  const out=$("initState");
  let timer;
  async function progress() {
    clearTimeout(timer);
    try {
      const s=await fetch("/api/status").then(r=>r.json());
      const failed=s.lastJob?.ok===false || /积分、权限|未获有效响应/.test(s.message);
      $("initCredentials").hidden=!hostControls() || s.providerFromEnvironment || (s.providerConfigured && !failed);
      $("initRetry").hidden=!hostControls() || !s.providerConfigured || s.running;
      out.textContent=lanClient ? (s.running ? "主机正在准备日线，完成后自动打开。" : "请在运行工作台的电脑上完成行情初始化，完成后此页会自动打开。") :
        s.providerConfigured ? s.message : "填写 TuShare 密钥后，应用将自动拉取日线、计算指标并核验交易日覆盖。";
      if(s.version && s.version!==brokenVersion){location.reload();return;}
    } catch {out.textContent="正在重新连接本机服务…";}
    timer=setTimeout(progress,3000);
  }
  $("initCredentials").onsubmit=async e=>{
    e.preventDefault();
    try {
      const r=await fetch("/api/provider",{method:"POST",headers:{"Content-Type":"application/json","X-Workbench":"eod"},body:JSON.stringify({token:$("initToken").value.trim()})});
      if(!r.ok)throw Error("密钥保存失败。");
      $("initToken").value="";await progress();
    } catch(err){out.textContent=err.message;}
  };
  $("initRetry").onclick=async()=>{
    try {
      const r=await fetch("/api/prepare",{method:"POST",headers:{"X-Workbench":"eod"}});
      if(!r.ok)throw Error("任务暂时无法启动。");
      await progress();
    } catch(err){out.textContent=err.message;}
  };
  await progress();
}
let prepareTimer;
async function showPreparation() {
  clearTimeout(prepareTimer);
  const button=$("settings");
  try {
    const s=await fetch("/api/status").then(r=>r.json());
    const p=s.progress, fresh=s.version && s.version!==TCatalog.version;
    button.textContent=s.running ? (p?.stage ? p.stage+(p.expected ? " "+Math.floor(100*p.completed/p.expected)+"%" : "") : "行情准备中") :
      fresh ? "新行情已就绪" : s.lastJob?.ok===false ? "行情待重试" : "数据与备份";
    button.title=s.message;
    if(s.running)prepareTimer=setTimeout(showPreparation,5000);
  } catch {button.title="本机服务暂不可用";}
}
async function init() {
  if (!hostControls() && location.protocol==="http:" && (/^[\d.]+$/.test(location.hostname) || (location.hostname==="raspberrypi.local" && location.port==="8765"))) {
    try {
      const res=await fetch("/api/status");
      if (res.ok) {
        const host=await res.json();
        lanClient=host.app==="zhixing-eod" && host.lanEnabled===true;
        if(lanClient && host.historyFloor)hostHistoryFloor=host.historyFloor;
      }
    } catch { /* A static copy can still read its published snapshot. */ }
  }
  if (hostControls() && !frozenRevision) {
    const host=await fetch("/api/status").then(r=>r.json());
    if(host.historyFloor)hostHistoryFloor=host.historyFloor;
    if (host.apiVersion!==3) {
      $("fatal").innerHTML='<section class="panel setup"><h2>此端口仍在运行旧版工作台</h2><p>打开本文件夹的启动器进入新版，或先关闭旧服务，再用原端口启动。原浏览器账本可在这里导出。</p><button id="oldBackup">导出此端口的账本</button></section>';
      $("oldBackup").onclick=()=>download("知行账本.json",JSON.stringify(readStore(),null,2));
      return;
    }
  }
  if (!window.TRelease) {await firstRun();return;}
  await Market.ready();
  try {memo.stockOverlay=localStorage.getItem("zhixing.stock-overlay")==="ma"?"ma":"trend";} catch {}
  const dayIndex = TCatalog.days.indexOf(
    new URLSearchParams(location.search).get("day"),
  );
  memo.t = dayIndex < 0 ? TCatalog.days.length - 1 : dayIndex;
  const intent=new URLSearchParams(location.search);
  if(dayIndex>=0 || frozenRevision || ["chartAt","through","expandHistory"].some(k=>intent.has(k)))memo.page="market";
  else if(intent.get("tab")==="watchlist")memo.page="watchlist";
  try {
    store = readStore();
    const probe = "zhixing.storage-probe";
    localStorage.setItem(probe, "1");
    localStorage.removeItem(probe);
  } catch (e) {
    if (
      !["SecurityError", "QuotaExceededError", "NotAllowedError"].includes(
        e.name,
      )
    )
      throw Error("本地账本异常，原始记录已保留。请先备份浏览器站点数据。");
    if (!store) {
      store = {
        version: 1,
        revision: 0,
        personal: D.blank(),
        practice: D.blank(),
      };
    }
    storageOK = false;
    notify("此浏览器无法写入账本，行情可照常浏览");
  }
  $("day").innerHTML = options(
    TCatalog.days.map((d, i) => [i, date(d)]).reverse(),
    memo.t,
  );
  const set = (t) => {
    setReviewDay(t);
    closeModal();
    render();
  };
  $("day").onchange = (e) => set(+e.target.value);
  $("prev").onclick = () => set(memo.t - 1);
  $("next").onclick = () => set(memo.t + 1);
  $("exitReplay").onclick=()=>{ $("replayMenu").open=false;set(TCatalog.days.length-1); };
  $("settings").onclick = settings;
  if(localHTTP() && !frozenRevision) showPreparation();
  $("bookMode").onchange = (e) => act("booktype", e.target.value);
  document.addEventListener("keydown", switchTabByKey);
  $("close").onclick = closeModal;
  $("dialog").addEventListener("close", () => {
    modalSeq++;
    clearTimeout(poll);
  });
  document.addEventListener("keydown",rotationKey);
  document.addEventListener("click", (e) => {
    const b = e.target.closest("button[data-act]");
    if (b)
      act(b.dataset.act, b.dataset.val).catch((err) => notify(err.message));
  });
  window.addEventListener("storage", (e) => {
    if (e.key === KEY) {
      try {
        store = readStore();
        memo.sim = null;
        render();
      } catch (err) {
        notify(err.message);
      }
    }
  });
  $("shell").hidden = false;
  if(intent.get("chartAt")==="first") openOriginView();
  else {if(intent.has("through"))restoreChartWindow(intent);else if(intent.get("expandHistory")==="1") memo.historyBatches=2;render();}
  $("topbar").hidden = false;
  $("fatal").hidden = true;
}
if (typeof document !== "undefined") {
  init().catch((e) => {
    $("shell").hidden = true;
    $("topbar").hidden = true;
    $("fatal").hidden = false;
    $("fatal").textContent = e.message;
    if(localHTTP() && !frozenRevision && window.TRelease) { firstRun(window.TRelease); return; }
    if (frozenRevision) {
      const link = document.createElement("a");
      link.href = location.pathname;
      link.textContent = "打开当前快照";
      $("fatal").append(" ", link);
    }
  });
} else if (typeof module !== "undefined" && module.exports) {
  module.exports = rotationChart;
}
