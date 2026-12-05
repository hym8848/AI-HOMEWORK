/* 站点应用逻辑:哈希路由 + 数据渲染 + 测验引擎 + 战术板
 * 无框架、无构建步骤,直接用浏览器原生能力实现。
 */
(function () {
  "use strict";

  const D = window.SITE_DATA;
  const app = document.getElementById("app");
  const foot = document.getElementById("foot");

  /* ---------- 存储 ---------- */

  const store = {
    get(key, fallback) {
      try {
        const raw = localStorage.getItem(key);
        return raw === null ? fallback : JSON.parse(raw);
      } catch (e) {
        return fallback;
      }
    },
    set(key, value) {
      try {
        localStorage.setItem(key, JSON.stringify(value));
      } catch (e) {
        /* 隐私模式下写入失败,忽略即可 */
      }
    }
  };

  const KEY_WRONG = "fb.wrong";
  /* 错题元信息:每题错过几次、最后一次是什么时候,用来排序与提示。
     与 id 列表分开存,早期只存 id 的旧数据照样能读。 */
  const KEY_WRONG_META = "fb.wrong.meta";
  const KEY_SEEN = "fb.seen";
  /* 战术板:当前状态随改随存,切换模块再回来仍是上次的样子 */
  const KEY_BOARD = "fb.board";
  /* 手动快照:存一份可回退的版本,与当前状态分开 */
  const KEY_BOARD_SNAP = "fb.board.snap";

  /* 列表页最近一次的完整地址(含筛选与搜索),详情页的「返回」用它,
   * 这样从「阵型与战术」分组点进去再返回,不会掉回「全部」。 */
  let listReturn = null;

  /* 错题本只从这里读写。列表存 id(兼容早期版本里存成对象的数据),次数与时间另存一份 */
  function wrongBook() {
    const raw = store.get(KEY_WRONG, []);
    return (Array.isArray(raw) ? raw : [])
      .map(function (x) { return typeof x === "string" ? x : x && x.id; })
      .filter(function (x) { return typeof x === "string" && x.length > 0; });
  }

  function wrongMeta() {
    const m = store.get(KEY_WRONG_META, {});
    return m && typeof m === "object" ? m : {};
  }

  /* 复习节奏:错过 1 次隔 1 天、2 次隔 3 天、3 次及以上隔 7 天。
     到期只看「最后一次答错的时间 + 间隔」,不做真正的记忆模型,够用且可解释。 */
  const REVIEW_DAYS = [1, 3, 7];

  function reviewInterval(n) {
    const d = REVIEW_DAYS[Math.min(Math.max(Number(n) || 1, 1), 3) - 1];
    return d * 24 * 3600 * 1000;
  }

  /* 到点该复习的错题 id(没有 meta 的旧数据按「错过 1 次、立即到期」处理) */
  function dueWrong() {
    const meta = wrongMeta();
    const now = Date.now();
    return wrongBook().filter(function (id) {
      const m = meta[id] || {};
      const t = Number(m.t) || 0;
      const n = Number(m.n) || 1;
      return now - t >= reviewInterval(n);
    });
  }

  /* 页面上所有「错题本 N」「该复习 N」都从 DOM 里刷:不让每个模块自己留快照,
     否则做完题回到测验页,chip 上还是进来时那个数字。 */
  function paintWrongCount() {
    const n = wrongBook().length;
    const due = dueWrong().length;
    Array.prototype.forEach.call(document.querySelectorAll("[data-wrong-n]"), function (el) {
      el.textContent = n;
    });
    Array.prototype.forEach.call(document.querySelectorAll("[data-wrong-act]"), function (el) {
      el.textContent = due ? "该复习 " + due + " 题" : n ? "错题本 · " + n + " 题" : "先做十道题";
    });
    Array.prototype.forEach.call(document.querySelectorAll("[data-due-n]"), function (el) {
      el.textContent = due;
    });
    Array.prototype.forEach.call(document.querySelectorAll("[data-due-chip]"), function (el) {
      el.hidden = due === 0;
    });
  }

  const seenBook = () => store.get(KEY_SEEN, {});

  function markWrong(id) {
    const list = wrongBook();
    const meta = wrongMeta();
    const cur = meta[id] || { n: 0, t: 0 };
    meta[id] = { n: (Number(cur.n) || 0) + 1, t: Date.now() };
    if (list.indexOf(id) < 0) list.push(id);
    store.set(KEY_WRONG, list);
    store.set(KEY_WRONG_META, meta);
    paintWrongCount();
  }

  function clearWrong(id) {
    const list = wrongBook();
    if (list.indexOf(id) < 0) return;
    store.set(KEY_WRONG, list.filter((x) => x !== id));
    const meta = wrongMeta();
    delete meta[id];
    store.set(KEY_WRONG_META, meta);
    paintWrongCount();
  }

  function markSeen(id) {
    const seen = seenBook();
    if (!seen[id]) {
      seen[id] = true;
      store.set(KEY_SEEN, seen);
    }
  }

  /* ---------- 索引 ---------- */

  const pool = {};
  D.rules.forEach((r) => (pool[r.id] = { ...r, kind: "rule" }));
  D.terms.forEach((t) => (pool[t.id] = { ...t, kind: "term" }));
  const qById = {};
  D.questions.forEach((q) => (qById[q.id] = q));

  const questionsFor = (id) => D.questions.filter((q) => q.kp === id);

  const levelName = (lv) => D.levels[lv] || lv;
  const badgeClass = (lv) => "badge badge--" + (lv === "pro" ? "pro" : lv === "ref" ? "ref" : "basic");

  function esc(str) {
    return String(str === undefined || str === null ? "" : str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function listOf(items, cls) {
    return '<ul class="' + cls + '">' + items.map((i) => "<li>" + esc(i) + "</li>").join("") + "</ul>";
  }

  function go(hash) {
    location.hash = hash;
  }

  /* ---------- 卡片 ---------- */

  /* 分类配色:只用在卡片左侧的色条和详情页的标签圆点上,不铺大面积。
     色相拉开、饱和度压得很低——分类是帮眼睛定位的,不是装饰。 */
  const CAT_TONE = {
    "比赛基础": "#5b7c99",
    "越位": "#b8830f",
    "手球": "#c0583a",
    "犯规与纪律": "#a8322d",
    "定位球": "#2f7d6b",
    "裁判与 VAR": "#6b5b95",
    "技术动作": "#2f6f9e",
    "位置角色": "#3a7d5c",
    "阵型与战术": "#6b5b95",
    "裁判判罚": "#a8322d",
    "比赛组织": "#b06a1e",
    "数据指标": "#2f7080",
    "训练与体能": "#6d7f3a",
    "球迷文化": "#a8477a"
  };

  function catTone(cat) {
    return CAT_TONE[cat] || "transparent";
  }

  function card(item) {
    const isRule = item.kind === "rule";
    const base = isRule ? "#/rules/" : "#/terms/";
    const summary = isRule ? item.def : item.one;
    const qn = questionsFor(item.id).length;
    /* 分类已在分组标题里写过,卡片不再重复;题数与「训练 + 饮食」并到同一行 */
    const meta = (qn ? qn + " 题" : "") + (item.training ? (qn ? " · " : "") + "训练 + 饮食" : "");
    const f = !isRule && item.group === "阵型模板" ? formationForTerm(item.id) : null;
    const thumb = f ? '<div class="kcard-thumb">' + formationThumb(f, false) + "</div>" : "";
    return (
      '<a class="kcard' + (f ? " kcard--thumb" : "") + '" href="' + base + item.id + '"' +
      ' style="--cat:' + catTone(item.cat) + '">' +
      thumb +
      "<h3>" + esc(item.title) + "</h3>" +
      "<p>" + esc(summary) + "</p>" +
      '<div class="kcard-foot">' +
      '<span class="' + badgeClass(item.level) + '">' + levelName(item.level) + "</span>" +
      (meta ? '<span class="kcard-meta">' + meta + "</span>" : "") +
      '<span class="kcard-go">→</span>' +
      "</div></a>"
    );
  }

  /* ---------- 测验引擎 ---------- */

  function mountQuiz(root, questions, opts) {
    opts = opts || {};
    if (!questions.length) {
      root.innerHTML = '<p class="empty">这里还没有题目。</p>';
      return;
    }
    let idx = 0;
    let okCount = 0;
    /* 这一组里答错过的题:结束页要列出来,还能一键只重练这几道 */
    const missed = [];

    function finish() {
      const total = questions.length;
      const pct = Math.round((okCount / total) * 100);
      const missHTML = missed.length
        ? '<div class="summary-miss"><p class="summary-miss-k">这一组错了 ' + missed.length + " 题,已经收进错题本:</p><ul>" +
          missed
            .map(function (q) {
              const pkp = pool[q.kp];
              return "<li>" + esc(q.stem) +
                (pkp ? '<a href="#/' + (pkp.kind === "rule" ? "rules/" : "terms/") + pkp.id + '">回顾:' + esc(pkp.title) + "</a>" : "") +
                "</li>";
            })
            .join("") +
          "</ul></div>"
        : "";
      root.innerHTML =
        '<div class="summary">' +
        '<div class="summary-score">' + okCount + " / " + total + "</div>" +
        "<p>正确率 " + pct + "% · " +
        (pct >= 80 ? "这一组掌握得不错。" : pct >= 50 ? "基本概念有了,细节还需要再过一遍。" : "建议回到对应知识点重读一遍定义。") +
        "</p>" + missHTML +
        '<div class="quiz-actions" style="justify-content:center">' +
        (missed.length ? '<button class="btn btn--ghost" id="q-retry">只练错这几题(' + missed.length + ")</button>" : "") +
        '<button class="btn btn--primary" id="q-again">再来一遍</button>' +
        "</div></div>";
      const again = root.querySelector("#q-again");
      if (again) {
        again.addEventListener("click", () => {
          idx = 0;
          okCount = 0;
          missed.length = 0;
          draw();
        });
      }
      const retry = root.querySelector("#q-retry");
      if (retry) {
        retry.addEventListener("click", () => {
          mountQuiz(root, missed.slice(), {});
        });
      }
      if (opts.onFinish) opts.onFinish(okCount, total);
    }

    function draw() {
      if (idx >= questions.length) {
        finish();
        return;
      }
      const q = questions[idx];
      const kp = pool[q.kp];
      const typeLabel = q.type === "tf" ? "判断题" : "单选题";
      const letters = ["A", "B", "C", "D", "E"];
      const order =
        q.type === "tf" ? q.options.map((_, i) => i) : shuffle(q.options.map((_, i) => i));
      const correctIdx = order.indexOf(q.answer);
      root.innerHTML =
        '<div class="quiz">' +
        '<div class="quiz-top"><span>第 ' + (idx + 1) + " / " + questions.length + " 题</span>" +
        "<span>" + levelName(q.level) + " · " + typeLabel + "</span></div>" +
        '<p class="quiz-stem">' + esc(q.stem) + "</p>" +
        '<div class="options">' +
        order
          .map(
            (orig, pos) =>
              '<button class="opt" data-i="' + pos + '"><span class="opt-key">' +
              (q.type === "tf" ? (pos === 0 ? "○" : "×") : letters[pos]) +
              '</span><span>' + esc(q.options[orig]) + "</span></button>"
          )
          .join("") +
        "</div>" +
        '<div id="q-fb"></div>' +
        "</div>";

      const box = root.querySelector(".quiz");
      const fb = root.querySelector("#q-fb");
      const buttons = Array.from(root.querySelectorAll(".opt"));

      buttons.forEach((btn) => {
        btn.addEventListener("click", () => {
          const chosen = Number(btn.dataset.i);
          const right = chosen === correctIdx;
          buttons.forEach((b, i) => {
            b.disabled = true;
            if (i === correctIdx) b.classList.add("is-ok");
          });
          if (!right) {
            btn.classList.add("is-no");
            markWrong(q.id);
            missed.push(q);
          } else {
            clearWrong(q.id);
            okCount++;
          }
          const nextLabel = idx === questions.length - 1 ? "看结果" : "下一题";
          fb.innerHTML =
            '<div class="feedback ' + (right ? "ok" : "no") + '">' +
            "<b>" + (right ? "正确" : "不对") + "</b>" + esc(q.why) + "</div>" +
            '<div class="quiz-actions">' +
            (kp ? '<a class="btn btn--ghost" href="#/' + (kp.kind === "rule" ? "rules/" : "terms/") + kp.id + '">回顾:' + esc(kp.title) + "</a>" : "") +
            '<button class="btn btn--primary" id="q-next">' + nextLabel + "</button>" +
            "</div>";
          const next = root.querySelector("#q-next");
          next.addEventListener("click", () => {
            idx++;
            draw();
          });
          next.focus();
        });
      });
      if (box) box.scrollIntoView({ block: "nearest" });
    }

    draw();
  }

  /* ---------- 通用列表页 ---------- */

  /* 分组顺序:规则按主题推进,术语按「先技术/位置,再阵型战术,再判罚与赛制」排列 */
  const CAT_ORDER_RULE = ["比赛基础", "越位", "手球", "犯规与纪律", "定位球", "裁判与 VAR"];
  const GROUP_ORDER = [
    "传控基础", "射门与终结", "对抗与护球",
    "门将与后防", "中场", "锋线",
    "阵型模板", "进攻战术", "防守战术",
    "判罚判定", "判罚形式", "裁判与辅助",
    "赛制与晋级", "决胜程序", "排名规则", "重启与死球",
    "进攻数据", "控球与传球", "防守与跑动",
    "训练方法", "负荷与恢复", "看台与氛围"
  ];

  function orderIndex(list, key) {
    const i = list.indexOf(key);
    return i < 0 ? 999 : i;
  }

  function renderList(kind) {
    const isRule = kind === "rule";
    const source = (isRule ? D.rules : D.terms).map((x) => pool[x.id]);
    const catList = Array.from(new Set(source.map((x) => x.cat)));
    catList.sort((a, b) => orderIndex(isRule ? CAT_ORDER_RULE : GROUP_ORDER, a) - orderIndex(isRule ? CAT_ORDER_RULE : GROUP_ORDER, b));
    const cats = ["全部"].concat(catList);
    /* 筛选与搜索同步进地址栏,刷新或从详情页返回都能回到同一个筛选结果 */
    const q0 = parseHash().query || {};
    const state = {
      cat: cats.indexOf(q0.cat) >= 0 ? q0.cat : "全部",
      q: q0.q || "",
      level: ["all", "basic", "pro"].indexOf(q0.lv) >= 0 ? q0.lv : "all"
    };

    const LV = [["all", "全部难度"], ["basic", "入门"], ["pro", "进阶"]];

    const title = isRule ? "规则百科" : "术语词典";
    const sub = isRule
      ? "共 " + D.rules.length + " 条,越位、手球、犯规、VAR 都有。先看场上发生了什么,再看裁判凭什么这么判,末尾几道小题。要查哪一条,点左边的类别。"
      : "共 " + D.terms.length + " 条,看球、踢球时听到的说法都在这儿。要查哪一条,直接点左边的类别。另有 " +
        D.terms.filter(function (t) { return t.training; }).length +
        " 个位置角色附训练方案与饮食建议。";

    /* 类别竖排在左,右侧标条数 */
    const catChips = cats
      .map(function (c) {
        const cnt = c === "全部" ? source.length : source.filter(function (x) { return x.cat === c; }).length;
        return '<button class="chip' + (c === state.cat ? " is-on" : "") + '" data-cat="' + esc(c) + '">' +
          "<span>" + esc(c) + "</span>" + '<span class="lex-n">' + cnt + "</span></button>";
      })
      .join("");
    const lvChips = LV.map((x) => '<button class="chip' + (x[0] === state.level ? " is-on" : "") + '" data-lv="' + x[0] + '">' + x[1] + "</button>").join("");
    const searchInput = '<input class="search" id="q-input" type="search" value="' + esc(state.q) + '" placeholder="搜索' + (isRule ? "规则" : "术语") + '…">';

    /* 两个列表页同一套布局:类别与难度竖排在左,搜索与条目在右。
       窄屏(≤900px)左侧退回正文上方的一排横向筛选。 */
    app.innerHTML = '<div class="wrap wrap--wide"><div class="page-head"><h1>' + title + "</h1>" +
      '<p class="page-sub">' + sub + "</p></div>" +
      '<div class="lex"><aside class="lex-side">' +
      '<div class="lex-k">类别</div><div class="lex-cats" id="cat-chips">' + catChips + "</div>" +
      '<div class="lex-k">难度</div><div class="lex-cats lex-cats--lv" id="lv-chips">' + lvChips + "</div>" +
      "</aside>" +
      '<div class="lex-main"><div class="lex-search">' + searchInput + "</div>" +
      '<div id="grid"></div></div>' +
      "</div></div>";

    const grid = app.querySelector("#grid");

    function paint() {
      const q = state.q.trim().toLowerCase();
      const rows = source.filter((item) => {
        if (state.cat !== "全部" && item.cat !== state.cat) return false;
        if (state.level !== "all" && item.level !== state.level) return false;
        if (!q) return true;
        const hay = [item.title, item.def || item.one, item.cat, item.group || "", (item.tags || []).join(" ")].join(" ").toLowerCase();
        return hay.includes(q);
      });
      if (!rows.length) {
        grid.innerHTML = '<p class="empty">没有匹配的条目,换个关键词试试。</p>';
        return;
      }

      /* 同类型集中:按二级分组归并,再按既定顺序排列 */
      const buckets = [];
      rows.forEach((item) => {
        const key = isRule ? item.cat : (item.group || item.cat);
        let b = buckets.find((x) => x.key === key);
        if (!b) buckets.push((b = { key, items: [] }));
        b.items.push(item);
      });
      const order = isRule ? CAT_ORDER_RULE : GROUP_ORDER;
      buckets.sort((a, b) => orderIndex(order, a.key) - orderIndex(order, b.key));

      grid.innerHTML = buckets
        .map(
          (b) =>
            '<section class="group">' +
            '<div class="group-head"><h2>' + esc(b.key) + "</h2>" +
            '<span class="group-count">' + b.items.length + " 条</span>" +
            (isRule ? "" : '<span class="group-cat">' + esc(b.items[0].cat) + "</span>") +
            "</div>" +
            '<div class="card-grid">' + b.items.map(card).join("") + "</div>" +
            "</section>"
        )
        .join("");
      syncUrl();
    }

    /* 用 replaceState 而不是改 location.hash:后者会触发 hashchange 重新渲染,
     * 搜索框会失去焦点。这里只更新地址栏与返回地址。 */
    function syncUrl() {
      const parts = [];
      if (state.cat !== "全部") parts.push("cat=" + encodeURIComponent(state.cat));
      if (state.level !== "all") parts.push("lv=" + state.level);
      const q = state.q.trim();
      if (q) parts.push("q=" + encodeURIComponent(q));
      const href = "#/" + (isRule ? "rules" : "terms") + (parts.length ? "?" + parts.join("&") : "");
      if (location.hash !== href) history.replaceState(null, "", href);
      listReturn = href;
    }

    app.querySelectorAll("#cat-chips .chip").forEach((btn) => {
      btn.addEventListener("click", () => {
        app.querySelectorAll("#cat-chips .chip").forEach((b) => b.classList.remove("is-on"));
        btn.classList.add("is-on");
        state.cat = btn.dataset.cat;
        paint();
      });
    });

    app.querySelectorAll("#lv-chips .chip").forEach((btn) => {
      btn.addEventListener("click", () => {
        app.querySelectorAll("#lv-chips .chip").forEach((b) => b.classList.remove("is-on"));
        btn.classList.add("is-on");
        state.level = btn.dataset.lv;
        paint();
      });
    });

    const input = app.querySelector("#q-input");
    input.addEventListener("input", () => {
      state.q = input.value;
      paint();
    });

    paint();
  }

  /* ---------- 详情页 ---------- */

  /* 返回按钮带上列表页的筛选状态;若上次停留的是另一个列表,则回该列表的默认地址 */
  function backHref(kind) {
    const base = kind === "rule" ? "#/rules" : "#/terms";
    return listReturn && listReturn.indexOf(base) === 0 ? listReturn : base;
  }

  function relatedLinks(item) {
    const links = (item.related || [])
      .map((id) => pool[id])
      .filter(Boolean)
      .map((r) => '<a class="link-chip" href="#/' + (r.kind === "rule" ? "rules/" : "terms/") + r.id + '">' + esc(r.title) + "</a>");
    return links.length ? '<div class="link-chips">' + links.join("") + "</div>" : '<p class="meta-line">暂无关联条目。</p>';
  }

  /* 规则编号刻度:一格一条,当前这条高亮。
     顺序与列表页一致(按分类排),所以「第 7 条」点回列表也确实是第 7 张。 */
  function ruleScale(id) {
    const sorted = D.rules.slice().sort(function (a, b) {
      return orderIndex(CAT_ORDER_RULE, a.cat) - orderIndex(CAT_ORDER_RULE, b.cat);
    });
    const i = sorted.map(function (r) { return r.id; }).indexOf(id);
    if (i < 0) return "";
    const marks = sorted
      .map(function (r, k) { return "<i" + (k === i ? ' class="on"' : "") + "></i>"; })
      .join("");
    const no = ("0" + (i + 1)).slice(-2);
    return (
      '<span class="rule-scale" title="第 ' + (i + 1) + " 条 / 共 " + sorted.length + ' 条">' +
      '<span class="rs-marks" aria-hidden="true">' + marks + "</span>" +
      '<b class="rs-num">' + no + " / " + sorted.length + "</b></span>"
    );
  }

  /* ---------- 页内目录 ---------- */

  /* 上一个页面的滚动监听要拆掉,不然它会一直跟着新页面算位置 */
  let tocBound = null;

  function stopToc() {
    if (tocBound) {
      window.removeEventListener("scroll", tocBound);
      tocBound = null;
    }
  }

  /* 目录直接从正文的各个 .block 里长出来:标题就是条目,不用另写一份清单。
     标题里带「·」的取前半段(「随堂小测 · 3 题」→「随堂小测」)。 */
  function mountToc(article, nav) {
    stopToc();
    if (!article || !nav) return;
    const blocks = Array.prototype.slice.call(article.querySelectorAll(".block"));
    const items = [];
    blocks.forEach(function (b, i) {
      const h = b.querySelector("h2");
      if (!h) return;
      const id = "sec-" + i;
      b.id = id;
      items.push({ id: id, label: (h.textContent || "").split("·")[0].trim() });
    });
    /* 只有两三节的页面没必要挂目录 */
    if (items.length < 3) {
      nav.parentNode && nav.parentNode.removeChild(nav);
      return;
    }

    nav.innerHTML =
      '<p class="toc-head">本页</p><ol class="toc-list">' +
      items
        .map(function (it) {
          return '<li><button type="button" class="toc-link" data-t="' + it.id + '">' + esc(it.label) + "</button></li>";
        })
        .join("") +
      "</ol>";

    const links = Array.prototype.slice.call(nav.querySelectorAll(".toc-link"));
    const targets = items.map(function (it) {
      return article.querySelector("#" + it.id);
    });

    function sync() {
      let cur = 0;
      targets.forEach(function (t, i) {
        if (t && t.getBoundingClientRect().top <= 100) cur = i;
      });
      /* 滚到底时最后一条高亮:最后几节往往挤在屏幕下半,顶部判断会漏掉 */
      if (window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4) {
        cur = targets.length - 1;
      }
      links.forEach(function (a, i) {
        a.classList.toggle("is-on", i === cur);
      });
    }

    links.forEach(function (a) {
      a.addEventListener("click", function () {
        const el = article.querySelector("#" + a.getAttribute("data-t"));
        if (!el) return;
        /* 留出顶部固定栏的高度,不然跳过去标题会被盖住。
           这里不立刻 sync:滚动是平滑的,现在算位置会把高亮打回原处,
           交给滚动过程中的 scroll 事件去跟。 */
        window.scrollTo(0, Math.max(0, el.getBoundingClientRect().top + window.scrollY - 92));
      });
    });

    /* 直接算,不做防抖:一个页面最多十来个小节,
       每次滚动就是十几次 getBoundingClientRect,比定时器省心也准 */
    tocBound = sync;
    window.addEventListener("scroll", tocBound, { passive: true });
    sync();
  }

  /* 术语小节标题按类别走:位置、战术、训练、数据、球迷文化讲的完全不是一回事,
     统一叫「展开解释」「实战里怎么看」很生硬——训练条目没有「场上怎么辨认」这回事。 */
  const TERM_SECT = {
    "技术动作": { detail: "动作怎么做", watch: "场上怎么辨认" },
    "位置角色": { detail: "职责与站位", watch: "场上怎么辨认" },
    "阵型与战术": { detail: "怎么运转", watch: "场上怎么辨认" },
    "裁判判罚": { detail: "判罚要点", watch: "场上怎么辨认" },
    "比赛组织": { detail: "赛制里怎么用", watch: "赛场上怎么认", scene: "赛制里长这样" },
    "数据指标": { detail: "怎么算出来的", watch: "这个数怎么读", scene: "一个例子" },
    "训练与体能": { detail: "训练要点", watch: "怎么判断练得对不对", scene: "现实里会怎样" },
    "球迷文化": { detail: "来龙去脉", watch: "看台与屏幕上的样子", scene: "现场是什么样" }
  };

  function renderRule(id) {
    const r = pool[id];
    if (!r) return renderNotFound();
    markSeen(id);
    const qs = questionsFor(id);
    /* 小节标题跟着内容走:场地规格、补时算法这类没有「判罚条件」,标题得换 */
    const S = r.sect || {};
    app.innerHTML =
      '<div class="wrap wrap--wide"><div class="doc">' +
      '<nav class="toc" aria-label="页内目录"></nav>' +
      '<article class="detail">' +
      '<a class="back" href="' + esc(backHref("rule")) + '">← 规则百科</a>' +
      '<div class="detail-head">' +
      '<div class="dh-top"><span class="' + badgeClass(r.level) + '">' + levelName(r.level) + "</span>" +
      ruleScale(r.id) + "</div>" +
      "<h1>" + esc(r.title) + "</h1>" +
      '<div class="meta-line"><span class="cat-tag" style="--cat:' + catTone(r.cat) + '">' + esc(r.cat) + "</span> · 更新于 " + esc(r.updated) + " · 原创改写</div>" +
      "</div>" +
      ruleFigure(r.id) +
      '<section class="block"><h2>定义</h2><p class="lead-p">' + esc(r.def) + "</p></section>" +
      '<section class="block"><h2>' + esc(S.points || "关键判罚条件") + "</h2>" + listOf(r.points, "dot-list") + "</section>" +
      (r.flow && r.flow.length ? '<section class="block"><h2>' + esc(S.flow || "裁判怎么判 · 现场判断顺序") + "</h2>" + listOf(r.flow, "flow-list") + "</section>" : "") +
      '<section class="block"><h2>' + esc(S.limits || "例外与边界") + "</h2>" + listOf(r.exceptions, "dot-list") + "</section>" +
      (r.edge && r.edge.length ? '<section class="block"><h2>' + esc(S.edge || "和相邻规则怎么分") + "</h2>" + listOf(r.edge, "edge-list") + "</section>" : "") +
      '<section class="block"><h2>比赛场景</h2><div class="panel panel--scene"><p>' + esc(r.scene) + "</p></div></section>" +
      '<section class="block"><h2>常见误区</h2><div class="panel panel--warn"><p>' + esc(r.mistakes) + "</p></div></section>" +
      (r.changes && r.changes.length
        ? '<section class="block"><h2>近年修订</h2><ol class="change-list">' +
          r.changes
            .map(function (c) {
              return '<li><span class="chg-y">' + esc(c.y) + "</span><span>" + esc(c.t) + "</span></li>";
            })
            .join("") +
          "</ol></section>"
        : "") +
      '<section class="block"><h2>关联</h2>' + relatedLinks(r) + "</section>" +
      (qs.length ? '<section class="block"><h2>随堂小测 · ' + qs.length + " 题</h2><div id=\"inline-quiz\"></div></section>" : "") +
      "</article></div></div>";

    mountToc(app.querySelector(".detail"), app.querySelector(".toc"));
    if (qs.length) mountQuiz(app.querySelector("#inline-quiz"), qs, {});
  }

  /* ---------- 位置角色的训练方案与饮食建议 ---------- */

  function trainingHtml(t) {
    const tr = t.training;
    if (!tr) return "";
    const rows = tr.plan
      .map(function (p) {
        return (
          '<li class="drill">' +
          '<div class="drill-head">' +
          '<span class="drill-part">' + esc(p.part) + "</span>" +
          '<span class="drill-name">' + esc(p.name) + "</span>" +
          '<span class="drill-dose">' + esc(p.dose) + "</span>" +
          "</div>" +
          '<p class="drill-note">' + esc(p.note) + "</p></li>"
        );
      })
      .join("");
    return (
      '<section class="block"><h2>训练方案 · 这个位置练什么</h2>' +
      '<p class="lead-p">' + esc(tr.focus) + "</p>" +
      '<ul class="drill-list">' + rows + "</ul>" +
      '<div class="panel panel--week"><p><strong>一周怎么排:</strong>' + esc(tr.week) + "</p></div></section>"
    );
  }

  function dietHtmlOf(t) {
    const d = t.training && t.training.diet;
    if (!d) return "";
    return (
      '<section class="block"><h2>饮食建议 · 让练和吃对得上</h2>' +
      '<div class="diet-grid">' +
      '<div class="diet-card"><h3>日常怎么吃</h3><p>' + esc(d.base) + "</p></div>" +
      '<div class="diet-card"><h3>比赛日时间线</h3><p>' + esc(d.match) + "</p></div>" +
      "</div>" +
      '<div class="panel panel--watch"><p><strong>这个位置最容易踩的坑:</strong>' + esc(d.key) + "</p></div>" +
      '<p class="diet-tip">以上为面向业余球员的一般性参考,不构成医疗或营养处方。有基础疾病、处于伤停期,或需要体重管理,请咨询专业人士。</p>' +
      "</section>"
    );
  }

  function renderTerm(id) {
    const t = pool[id];
    if (!t) return renderNotFound();
    markSeen(id);
    const linked = (t.related || []).map((x) => pool[x]).filter(Boolean);
    const ruleLinks = linked.filter((x) => x.kind === "rule");
    const qs = questionsFor(id);
    const cf = t.confuse && t.confuse[0] ? pool[t.confuse[0]] : null;
    const fig = figureForTerm(id);
    const figTitle = formationForTerm(id) ? "站位与攻防跑动" : "一眼看懂";
    const TS = t.sect || {};
    const TS_CAT = TERM_SECT[t.cat] || {};
    const hDetail = TS.detail || TS_CAT.detail || "展开解释";
    const hWatch = TS.watch || TS_CAT.watch || "实战里怎么看";
    const hScene = TS.scene || TS_CAT.scene || "比赛场景";
    const confuseHtml = cf
      ? '<section class="block"><h2>最容易混淆</h2><div class="confuse-row">' +
        '<a class="link-chip" href="#/' + (cf.kind === "rule" ? "rules/" : "terms/") + cf.id + '">' +
        esc(cf.title) + "</a>" +
        '<p class="confuse-text">' + esc(t.confuse[1]) + "</p></div></section>"
      : "";
    const trainHtml = trainingHtml(t);
    const dietHtml = dietHtmlOf(t);
    app.innerHTML =
      '<div class="wrap wrap--wide"><div class="doc">' +
      '<nav class="toc" aria-label="页内目录"></nav>' +
      '<article class="detail">' +
      '<a class="back" href="' + esc(backHref("term")) + '">← 术语词典</a>' +
      '<div class="detail-head">' +
      '<span class="' + badgeClass(t.level) + '">' + levelName(t.level) + "</span>" +
      "<h1>" + esc(t.title) + "</h1>" +
      '<div class="meta-line"><span class="cat-tag" style="--cat:' + catTone(t.cat) + '">' + esc(t.cat) + "</span> · 术语卡</div>" +
      "</div>" +
      '<section class="block"><h2>一句话定义</h2><p class="lead-p">' + esc(t.one) + "</p></section>" +
      '<section class="block"><h2>' + esc(hDetail) + '</h2><p>' + esc(t.detail) + "</p></section>" +
      (fig ? '<section class="block"><h2>' + figTitle + "</h2>" + fig + "</section>" : "") +
      (t.watch ? '<section class="block"><h2>' + esc(hWatch) + '</h2><div class="panel panel--watch"><p>' + esc(t.watch) + "</p></div></section>" : "") +
      '<section class="block"><h2>' + esc(hScene) + '</h2><div class="panel panel--scene"><p>' + esc(t.scene) + "</p></div></section>" +
      '<section class="block"><h2>常见误解</h2><div class="panel panel--warn"><p>' + esc(t.wrong) + "</p></div></section>" +
      confuseHtml +
      trainHtml +
      dietHtml +
      '<section class="block"><h2>关联' + (ruleLinks.length ? " · 含相关规则" : "") + "</h2>" + relatedLinks(t) + "</section>" +
      (qs.length ? '<section class="block"><h2>随堂小测 · ' + qs.length + " 题</h2><div id=\"inline-quiz\"></div></section>" : "") +
      "</article></div></div>";

    mountToc(app.querySelector(".detail"), app.querySelector(".toc"));
    if (qs.length) mountQuiz(app.querySelector("#inline-quiz"), qs, {});
    bindDemos();
  }

  function renderNotFound() {
    app.innerHTML =
      '<div class="wrap"><div class="page-head"><h1>没有这个条目</h1>' +
      '<p class="page-sub">链接可能已经变更。你可以回到 <a href="#/rules" style="color:var(--accent)">规则百科</a> 或 <a href="#/terms" style="color:var(--accent)">术语词典</a> 继续浏览。</p></div></div>';
  }

  /* ---------- 学习路径 ---------- */

  function renderPaths() {
    const seen = seenBook();
    app.innerHTML =
      '<div class="wrap"><div class="page-head"><h1>学习路径</h1>' +
      '<p class="page-sub">不知道从哪读起,就按路线走。五条路线各管一类人:刚入门的、想深入的、吹哨的、带队的、只想临场查一下的。读完一张自动打勾,进度存在本机浏览器。</p></div>' +
      '<div class="paths">' +
      D.paths
        .map((p) => {
          const done = p.steps.filter((s) => seen[s.id]).length;
          return (
            '<section class="path"><div class="path-head"><span class="' + badgeClass(p.level) + '">' +
            levelName(p.level) + "</span><h2>" + esc(p.title) + "</h2></div>" +
            "<p>" + esc(p.desc) + "</p>" +
            '<ul class="steps">' +
            p.steps
              .map((s) => {
                const item = pool[s.id];
                if (!item) return "";
                const href = "#/" + (item.kind === "rule" ? "rules/" : "terms/") + item.id;
                return (
                  '<li><a href="' + href + '" class="' + (seen[s.id] ? "is-done" : "") + '">' +
                  '<span class="step-kind">' + (item.kind === "rule" ? "规则" : "术语") + "</span>" +
                  "<span>" + esc(item.title) + "</span>" +
                  '<span class="step-arrow">→</span></a></li>'
                );
              })
              .join("") +
            "</ul>" +
            '<p class="meta-line" style="margin-top:14px">已完成 ' + done + " / " + p.steps.length + "</p></section>"
          );
        })
        .join("") +
      "</div></div>";
  }

  /* ---------- 测验中心 ---------- */

  function renderQuizHome() {
    const wrong = wrongBook();
    const due = dueWrong().length;
    app.innerHTML =
      '<div class="wrap"><div class="page-head"><h1>测验中心</h1>' +
      '<p class="page-sub">题都挂在具体知识点上,答错有解释,也会进错题本;答对一次就移出来。错过的题会按 1 / 3 / 7 天的节奏回到待复习里。</p></div>' +
      '<div class="quiz-setup" id="scope">' +
      '<button class="chip chip--due" data-scope="due" data-due-chip' + (due ? "" : " hidden") + ">该复习 <span data-due-n>" + due + "</span></button>" +
      '<button class="chip is-on" data-scope="random">随机 10 题</button>' +
      '<button class="chip" data-scope="all">全部 ' + D.questions.length + " 题</button>" +
      '<button class="chip" data-scope="basic">只做入门</button>' +
      '<button class="chip" data-scope="pro">只做进阶</button>' +
      '<button class="chip" data-scope="ref">只做裁判</button>' +
      '<button class="chip" data-scope="wrong">错题本(<span data-wrong-n>' + wrong.length + "</span>)</button>" +
      "</div>" +
      '<div id="quiz-stage"></div>' +
      '<section class="sim-entry">' +
      '<div class="sim-entry-txt"><span class="sim-entry-k">串联题</span>' +
      "<h2>比赛模拟 · " + esc(D.match.title) + "</h2>" +
      "<p>一场球九个瞬间,每局从五十个局面里随机抽。比分、士气、体能都跟着你的选择走,练的是临场反应。</p></div>" +
      '<a class="btn btn--primary" href="#/match">开一场</a></section>' +
      "</div>";

    const stage = app.querySelector("#quiz-stage");
    const chips = Array.from(app.querySelectorAll("#scope .chip"));

    chips.forEach((btn) => {
      btn.addEventListener("click", () => {
        chips.forEach((b) => b.classList.remove("is-on"));
        btn.classList.add("is-on");
        const scope = btn.dataset.scope;
        let list = D.questions.slice();
        if (scope === "basic" || scope === "pro" || scope === "ref") list = list.filter((q) => q.level === scope);
        if (scope === "wrong") {
          /* 现读现算:刚在别处答错的题、刚答对清掉的题,这里都要立刻反映出来 */
          const meta = wrongMeta();
          list = wrongBook()
            .map((id) => qById[id])
            .filter(Boolean)
            .sort((a, b) => ((meta[b.id] && meta[b.id].t) || 0) - ((meta[a.id] && meta[a.id].t) || 0));
          paintWrongCount();
        }
        if (scope === "due") {
          list = dueWrong().map((id) => qById[id]).filter(Boolean);
          paintWrongCount();
        }
        if (scope === "random") list = shuffle(list).slice(0, 10);
        if (!list.length) {
          stage.innerHTML = '<p class="empty">' +
            (scope === "wrong"
              ? "错题本还是空的。做错一道题它会自己进来,答对一次就移出去。"
              : scope === "due"
                ? "今天没有到点的题。错过的题会按 1 / 3 / 7 天的节奏自己回到这里。"
                : '这一组暂时没有题目。先去 <a href="#/rules" style="color:var(--accent)">规则百科</a> 读几张卡片吧。') +
            "</p>";
          return;
        }
        mountQuiz(stage, list, { onFinish: paintWrongCount });
      });
    });
  }

  function shuffle(arr) {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const t = a[i];
      a[i] = a[j];
      a[j] = t;
    }
    return a;
  }

  /* ---------- 比赛模拟:一串连着的临场判断 ---------- */

  let sim = null;

  /* 分钟数:取 "45+2′" 里的 45,只用来排序和分段 */
  function minNum(ev) {
    const m = String((ev && ev.min) || "").match(/^\d+/);
    return m ? Number(m[0]) : 50;
  }

  /* 事件的条件:满足才进入候选池。这是「分支」的开关——
     红牌之后才会出现「十个人怎么踢」,落后两球才会出现「要不要全线压上」。 */
  function needOk(need, s) {
    if (!need) return true;
    if (need.card != null && s.card < need.card) return false;
    if (need.behind != null && s.ga - s.gf < need.behind) return false;
    if (need.lead != null && s.gf - s.ga < need.lead) return false;
    if (need.stamMax != null && s.stam > need.stamMax) return false;
    if (need.moodMax != null && s.mood > need.moodMax) return false;
    return true;
  }

  /* 一局九个瞬间,对应九个大致的时间点。
     每题现抽现出,而不是开局一次性抽完:这样「红牌后」「落后两球后」这类事件
     才能根据此刻的比分和体能决定出不出现。 */
  const SIM_SLOTS = [5, 13, 21, 30, 39, 48, 58, 69, 81];

  function drawEvent(s) {
    const last = s.events.length ? s.events[s.events.length - 1].ref : null;
    const lastMin = last ? minNum(last) : 0;
    const target = SIM_SLOTS[Math.min(s.events.length, SIM_SLOTS.length - 1)];
    const used = s.events.map(function (e) { return e.ref.min; });
    const pool = D.match.events.filter(function (e) {
      return used.indexOf(e.min) < 0 && needOk(e.need, s);
    });
    if (!pool.length) return null;

    function dist(e) {
      const d = Math.abs(minNum(e) - target);
      /* 带条件的题是「刚发生的事」的后续,给它一点距离折扣,
         否则红牌来得晚一点,「十个人怎么踢」就永远排不上号 */
      return e.need ? d - 9 : d;
    }

    /* 先保证时间往前走,实在没有再用全部候选 */
    const later = pool.filter(function (e) { return minNum(e) >= lastMin; });
    const list = (later.length ? later : pool).slice().sort(function (a, b) {
      return dist(a) - dist(b);
    });
    /* 在最近的四个里随机取一个,免得每局都沿着同一条线走;
       如果带条件的题排到了第一,大概率就出它 */
    const top = list.slice(0, 4);
    let ref;
    if (top.length && top[0].need && Math.random() < 0.8) ref = top[0];
    else ref = top[Math.floor(Math.random() * top.length)];
    return {
      ref: ref,
      opts: shuffle(ref.opts.map(function (o, i) { return { o: o, i: i }; }))
    };
  }

  function newSim() {
    const s = { events: [], i: 0, gf: 0, ga: 0, mood: 6, stam: 8, card: 0, picked: null, log: [] };
    const first = drawEvent(s);
    if (first) s.events.push(first);
    return s;
  }

  function simMeter(label, v) {
    const n = Math.max(0, Math.min(10, v));
    let cells = "";
    for (let i = 0; i < 10; i++) cells += '<i class="' + (i < n ? "is-on" : "") + '"></i>';
    return '<div class="meter"><span class="meter-k">' + label + '</span><span class="meter-bar">' + cells + "</span></div>";
  }

  function simEffText(eff) {
    const out = [];
    if (eff.gf) out.push("进球 +" + eff.gf);
    if (eff.ga) out.push("失球 +" + eff.ga);
    if (eff.mood) out.push("士气 " + (eff.mood > 0 ? "+" : "") + eff.mood);
    if (eff.stam) out.push("体能 " + (eff.stam > 0 ? "+" : "") + eff.stam);
    if (eff.card === 1) out.push("黄牌");
    if (eff.card >= 2) out.push("红牌");
    return out.join(" · ");
  }

  function renderMatch() {
    const M = D.match;
    if (!M || !M.events || !M.events.length) return renderNotFound();
    sim = newSim();
    app.innerHTML =
      '<div class="wrap"><div class="page-head">' +
      '<a class="back" href="#/quiz" style="margin-bottom:16px">← 测验中心</a>' +
      "<h1>" + esc(M.title) + "</h1>" +
      '<p class="page-sub">' + esc(M.sub) + "</p></div>" +
      '<p class="board-note" style="margin-bottom:20px">' + esc(M.intro) + "</p>" +
      '<div id="sim"></div></div>';
    paintSim();
  }

  function paintSim() {
    const box = document.getElementById("sim");
    if (!box || !sim) return;
    const total = SIM_SLOTS.length;
    const cur = sim.events[sim.i] || null;
    const done = !cur;
    const ev = cur ? cur.ref : null;

    let dots = "";
    for (let i = 0; i < total; i++) {
      dots += '<i class="' + (i < sim.i ? "is-done" : i === sim.i && !done ? "is-now" : "") + '"></i>';
    }

    const board =
      '<div class="sim-bar">' +
      '<div class="sim-score"><b>' + sim.gf + '</b><span class="sim-colon">:</span><b>' + sim.ga + "</b>" +
      '<span class="sim-side">我方 · 对手</span></div>' +
      '<div class="sim-clock">' + (done ? "全场结束" : ev.min) + "</div>" +
      "</div>" +
      '<div class="sim-meters">' + simMeter("士气", sim.mood) + simMeter("体能", sim.stam) +
      (sim.card ? '<span class="sim-cards' + (sim.card >= 2 ? " is-red" : "") + '">' + (sim.card >= 2 ? "红牌" : "黄牌 ×" + sim.card) + "</span>" : "") +
      "</div>" +
      '<div class="sim-progress">' + dots + "</div>";

    let body;
    if (done) {
      body = simFinish();
    } else {
      const picked = sim.picked;
      const opts = cur.opts
        .map(function (item, k) {
          let cls = "sim-opt";
          if (picked !== null) {
            if (k === picked) cls += " is-pick";
          }
          return '<button class="' + cls + '" data-opt="' + k + '"' + (picked !== null ? " disabled" : "") + ">" +
            '<span class="sim-opt-k">' + "ABCDEFG".charAt(k) + "</span><span>" + esc(item.o.k) + "</span></button>";
        })
        .join("");

      let fb = "";
      if (picked !== null) {
        const o = cur.opts[picked].o;
        fb = '<div class="sim-res">' +
          "<p>" + esc(o.res) + "</p>" +
          '<div class="sim-res-foot">' +
          (o.eff && simEffText(o.eff) ? '<span class="sim-eff">' + esc(simEffText(o.eff)) + "</span>" : '<span class="sim-eff"></span>') +
          '<span class="sim-res-links">' +
          (o.kp && pool[o.kp] ? '<a class="link-chip" href="#/' + (pool[o.kp].kind === "rule" ? "rules/" : "terms/") + o.kp + '">回顾:' + esc(pool[o.kp].title) + "</a>" : "") +
          '<button class="btn btn--primary" id="sim-next">' + (sim.i >= total - 1 ? "看终场" : "继续") + "</button>" +
          "</span></div></div>";
      }

      body = '<div class="sim-card">' +
        '<div class="sim-card-top"><span class="sim-min">' + esc(ev.min) + '</span><span class="sim-evtag">' + esc(ev.tag) + "</span></div>" +
        '<p class="sim-scene">' + esc(ev.scene) + "</p>" +
        '<p class="sim-ask">' + esc(ev.ask) + "</p>" +
        '<div class="sim-opts">' + opts + "</div>" + fb + "</div>";
    }

    box.innerHTML = board + body;

    Array.prototype.forEach.call(box.querySelectorAll(".sim-opt"), function (btn) {
      btn.addEventListener("click", function () {
        if (sim.picked !== null) return;
        const k = Number(btn.dataset.opt);
        const o = cur.opts[k].o;
        applyEff(o.eff || {});
        sim.picked = k;
        sim.log.push({ min: ev.min, k: o.k, good: !!o.good, kp: o.kp || "", tip: ev.tip || "" });
        paintSim();
      });
    });

    const next = box.querySelector("#sim-next");
    if (next) {
      next.addEventListener("click", function () {
        sim.i++;
        sim.picked = null;
        /* 下一题现抽:此刻的比分、体能、红黄牌都会影响能抽到什么 */
        if (sim.i < SIM_SLOTS.length && !sim.events[sim.i]) {
          const nx = drawEvent(sim);
          if (nx) sim.events.push(nx);
        }
        paintSim();
      });
    }
    const again = box.querySelector("#sim-again");
    if (again) {
      again.addEventListener("click", function () {
        sim = newSim();
        paintSim();
      });
    }
  }

  function applyEff(eff) {
    if (eff.gf) sim.gf += eff.gf;
    if (eff.ga) sim.ga += eff.ga;
    if (eff.mood) sim.mood = Math.max(0, Math.min(10, sim.mood + eff.mood));
    if (eff.stam) sim.stam = Math.max(0, Math.min(10, sim.stam + eff.stam));
    if (eff.card) sim.card += eff.card;
  }

  function simFinish() {
    const total = sim.log.length || 1;
    const good = sim.log.filter(function (x) { return x.good; }).length;
    const diff = sim.gf - sim.ga;
    const result = diff > 0 ? "赢下这场" : diff === 0 ? "打成平局" : "输掉这场";

    let verdict;
    if (good >= Math.ceil(total * 0.75)) {
      verdict = total + " 个瞬间里 " + good + " 个处理得当,基本没给对手送机会。比分之外,这场球的判断质量很高。";
    } else if (good >= Math.ceil(total * 0.45)) {
      verdict = good + " 个处理得当。有几处该慢半拍的地方你抢了,也有几处硬救了回来——这就是真实比赛的样子。";
    } else {
      verdict = "只有 " + good + " 个处理得当。比分是结果,值得看的其实是下面这几处判断。";
    }

    const rows = sim.log
      .map(function (x) {
        return '<li class="sim-log-item' + (x.good ? " is-good" : "") + '">' +
          '<span class="sim-log-min">' + esc(x.min) + "</span>" +
          '<span class="sim-log-k">' + esc(x.k) +
          (!x.good && x.tip ? '<span class="sim-log-tip">更好:' + esc(x.tip) + "</span>" : "") +
          "</span>" +
          (x.kp && pool[x.kp] ? '<a class="sim-log-link" href="#/' + (pool[x.kp].kind === "rule" ? "rules/" : "terms/") + x.kp + '">回顾</a>' : "") +
          "</li>";
      })
      .join("");

    return '<div class="sim-end">' +
      '<div class="sim-end-top"><span class="sim-end-res">' + result + "</span>" +
      '<span class="sim-end-score">' + sim.gf + " : " + sim.ga + "</span></div>" +
      '<p class="sim-verdict">' + verdict + "</p>" +
      '<h3 class="sim-log-k-head">这一场你的 ' + total + " 个选择</h3>" +
      '<ul class="sim-log">' + rows + "</ul>" +
      '<p class="sim-end-hint">每局抽到的九个瞬间不一样,选项顺序也不固定;再来一场会换一批。</p>' +
      '<div class="sim-end-foot">' +
      '<button class="btn btn--primary" id="sim-again">再来一场</button>' +
      '<a class="btn btn--ghost" href="#/quiz">去做普通题</a>' +
      "</div></div>";
  }

  /* ---------- 示意图:全部用内联 SVG 生成,不引入任何图片资源 ---------- */

  const FIG_W = 320;
  const FIG_H = 208;
  const FIG_PAD = 12;
  const FIG_RED = "#e5484d";

  function figX(x) {
    return FIG_PAD + (x / 100) * (FIG_W - FIG_PAD * 2);
  }
  function figY(y) {
    return FIG_PAD + (y / 100) * (FIG_H - FIG_PAD * 2);
  }
  function n(v) {
    return Number(v).toFixed(1);
  }

  function figPitchBase() {
    const l = figX(0), r = figX(100), t = figY(0), b = figY(100);
    return (
      '<g fill="none" stroke="var(--pitch-line)" stroke-width="1.2">' +
      '<rect x="' + n(l) + '" y="' + n(t) + '" width="' + n(r - l) + '" height="' + n(b - t) + '" />' +
      '<line x1="' + n(figX(50)) + '" y1="' + n(t) + '" x2="' + n(figX(50)) + '" y2="' + n(b) + '" />' +
      '<circle cx="' + n(figX(50)) + '" cy="' + n(figY(50)) + '" r="' + n((figY(50) - t) * 0.26) + '" />' +
      '<rect x="' + n(l) + '" y="' + n(figY(32)) + '" width="' + n(figX(13) - l) + '" height="' + n(figY(68) - figY(32)) + '" />' +
      '<rect x="' + n(figX(87)) + '" y="' + n(figY(32)) + '" width="' + n(r - figX(87)) + '" height="' + n(figY(68) - figY(32)) + '" />' +
      "</g>"
    );
  }

  function figDot(x, y, color, label) {
    const cx = figX(x), cy = figY(y);
    return (
      '<circle cx="' + n(cx) + '" cy="' + n(cy) + '" r="6.6" fill="' + color + '" fill-opacity="0.92" />' +
      (label
        ? '<text x="' + n(cx) + '" y="' + n(cy + 0.4) + '" text-anchor="middle" dominant-baseline="central" font-size="6.2" font-weight="700" fill="#fff">' + esc(label) + "</text>"
        : "")
    );
  }

  function figArrow(x1, y1, x2, y2, color, dash) {
    const ax = figX(x1), ay = figY(y1), bx = figX(x2), by = figY(y2);
    const ang = Math.atan2(by - ay, bx - ax);
    const L = 7, s = 0.42;
    const p1 = [bx - L * Math.cos(ang - s), by - L * Math.sin(ang - s)];
    const p2 = [bx - L * Math.cos(ang + s), by - L * Math.sin(ang + s)];
    return (
      '<line x1="' + n(ax) + '" y1="' + n(ay) + '" x2="' + n(bx) + '" y2="' + n(by) + '" stroke="' + color + '" stroke-width="1.7" stroke-linecap="round"' +
      (dash ? ' stroke-dasharray="5 4"' : "") + " />" +
      '<polygon points="' + n(bx) + "," + n(by) + " " + n(p1[0]) + "," + n(p1[1]) + " " + n(p2[0]) + "," + n(p2[1]) + '" fill="' + color + '" />'
    );
  }

  function figLink(x1, y1, x2, y2, color) {
    return (
      '<line x1="' + n(figX(x1)) + '" y1="' + n(figY(y1)) + '" x2="' + n(figX(x2)) + '" y2="' + n(figY(y2)) +
      '" stroke="' + color + '" stroke-width="1.3" stroke-dasharray="3 4" opacity="0.85" />'
    );
  }

  function figZones(zones, palette) {
    return zones
      .map((z) => {
        const color = palette || "var(--accent)";
        const x = figX(z.x1), y = figY(z.y1);
        const w = figX(z.x2) - x, h = figY(z.y2) - y;
        return (
          '<rect x="' + n(x) + '" y="' + n(y) + '" width="' + n(w) + '" height="' + n(h) + '" rx="3" fill="' + color +
          '" fill-opacity="' + (z.op || 0.14) + '" stroke="' + color + '" stroke-opacity="0.4" stroke-width="1" />' +
          (z.label
            ? '<text x="' + n(x + 5) + '" y="' + n(z.y1 < 10 ? y + 11 : y - 3) + '" text-anchor="start" font-size="8" font-weight="600" fill="var(--accent-ink)">' + esc(z.label) + "</text>"
            : "")
        );
      })
      .join("");
  }

  /* 无球场模式用的色板:键名写进 spec,实际值走主题变量,深浅色自动跟随 */
  const FIG_TONE = {
    ink: "var(--ink)", soft: "var(--ink-soft)", hint: "var(--ink-hint)",
    accent: "var(--accent)", accentInk: "var(--accent-ink)",
    red: "var(--away)", blue: "var(--home)",
    ok: "var(--ok-ink)", no: "var(--no-ink)", line: "var(--line-strong)"
  };

  function figTone(k, d) {
    if (k == null) return d || "var(--ink-hint)";
    if (FIG_TONE[k]) return FIG_TONE[k];
    /* 直接写死的颜色(牌色、条形图上的白字)原样透出 */
    if (/^(#|var\(|rgb)/.test(k)) return k;
    return d || "var(--ink-hint)";
  }

  /* 纯几何原语:矩形、横线、文字、曲线箭头、勾叉。
     积分表、淘汰赛对阵、补时条、心率曲线这类不是空间关系的图,用它们画,不需要球场。 */
  function figRect(r) {
    const stroke = r.stroke === false ? "none" : figTone(r.tone, "var(--line-strong)");
    return (
      '<rect x="' + n(figX(r.x1)) + '" y="' + n(figY(r.y1)) + '" width="' + n(figX(r.x2) - figX(r.x1)) +
      '" height="' + n(figY(r.y2) - figY(r.y1)) + '" rx="' + (r.rx == null ? 3 : r.rx) + '" fill="' +
      (r.fill ? figTone(r.fill) : "none") + '" fill-opacity="' + (r.op == null ? 1 : r.op) +
      '" stroke="' + stroke + '" stroke-opacity="' + (r.strokeOp == null ? 0.55 : r.strokeOp) +
      '" stroke-width="' + (r.w || 1.1) + '"' + (r.dash ? ' stroke-dasharray="4 3"' : "") + " />"
    );
  }

  function figLine(l) {
    return (
      '<line x1="' + n(figX(l.x1)) + '" y1="' + n(figY(l.y1)) + '" x2="' + n(figX(l.x2)) + '" y2="' + n(figY(l.y2)) +
      '" stroke="' + figTone(l.tone, "var(--line-strong)") + '" stroke-width="' + (l.w || 1.2) + '"' +
      (l.dash ? ' stroke-dasharray="4 4"' : "") + ' stroke-linecap="round" />'
    );
  }

  function figText(t) {
    return (
      '<text x="' + n(figX(t.x)) + '" y="' + n(figY(t.y)) + '" font-size="' + (t.size || 7) +
      '" font-weight="' + (t.bold === false ? 400 : 600) + '" text-anchor="' + (t.anchor || "middle") +
      '" dominant-baseline="central" fill="' + figTone(t.tone, "var(--ink-soft)") + '">' + esc(t.s) + "</text>"
    );
  }

  /* 曲线箭头:任意球弧线、传球弧线都靠它 */
  function figCurve(c) {
    const x1 = figX(c.x1), y1 = figY(c.y1), cx = figX(c.cx), cy = figY(c.cy), x2 = figX(c.x2), y2 = figY(c.y2);
    const col = figTone(c.tone, "var(--away)");
    const ang = Math.atan2(y2 - cy, x2 - cx);
    const L = 7.5, s = 0.42;
    const p1 = [x2 - L * Math.cos(ang - s), y2 - L * Math.sin(ang - s)];
    const p2 = [x2 - L * Math.cos(ang + s), y2 - L * Math.sin(ang + s)];
    return (
      '<path d="M' + n(x1) + " " + n(y1) + "Q" + n(cx) + " " + n(cy) + " " + n(x2) + " " + n(y2) + '" fill="none" stroke="' +
      col + '" stroke-width="' + (c.w || 1.7) + '" stroke-linecap="round"' + (c.dash ? ' stroke-dasharray="5 4"' : "") + " />" +
      '<polygon points="' + n(x2) + "," + n(y2) + " " + n(p1[0]) + "," + n(p1[1]) + " " + n(p2[0]) + "," + n(p2[1]) + '" fill="' + col + '" />'
    );
  }

  function figMark(m) {
    const cx = figX(m.x), cy = figY(m.y), s = m.size || 4;
    const col = figTone(m.tone, m.kind === "x" ? "var(--no-ink)" : "var(--ok-ink)");
    if (m.kind === "x") {
      return '<g stroke="' + col + '" stroke-width="1.7" stroke-linecap="round">' +
        '<line x1="' + n(cx - s) + '" y1="' + n(cy - s) + '" x2="' + n(cx + s) + '" y2="' + n(cy + s) + '" />' +
        '<line x1="' + n(cx + s) + '" y1="' + n(cy - s) + '" x2="' + n(cx - s) + '" y2="' + n(cy + s) + '" /></g>';
    }
    return '<path d="M' + n(cx - s) + " " + n(cy) + "l" + n(s * 0.75) + " " + n(s * 0.8) + "l" + n(s * 1.5) + " " + n(-s * 1.6) +
      '" fill="none" stroke="' + col + '" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" />';
  }

  /* 通用示意图:spec 描述点、箭头、高亮区、越位线、分区网格;
     plain:true 时不画球场,改用几何原语(rects/lines/texts/curves/marks) */
  function figureSvg(spec) {
    const parts = [];
    if (spec.zones) parts.push(figZones(spec.zones, spec.zoneColor));
    if (!spec.plain) parts.push(figPitchBase());
    (spec.rects || []).forEach((r) => parts.push(figRect(r)));
    (spec.lines || []).forEach((l) => parts.push(figLine(l)));
    (spec.rings || []).forEach((g) =>
      parts.push(
        '<circle cx="' + n(figX(g.x)) + '" cy="' + n(figY(g.y)) + '" r="' + (g.r || 20) + '" fill="none" stroke="' +
        figTone(g.tone, "var(--line-strong)") + '" stroke-width="' + (g.w || 1.2) + '"' +
        (g.dash ? ' stroke-dasharray="4 4"' : "") + " />"
      )
    );
    (spec.vlines || []).forEach((v) => {
      const x = figX(v.x);
      parts.push(
        '<line x1="' + n(x) + '" y1="' + n(figY(0)) + '" x2="' + n(x) + '" y2="' + n(figY(100)) + '" stroke="' + FIG_RED + '" stroke-width="1.5" stroke-dasharray="6 4" opacity="0.9" />' +
        (v.label ? '<text x="' + n(x + 4) + '" y="' + n(figY(0) + 10) + '" font-size="7.5" font-weight="700" fill="' + FIG_RED + '">' + esc(v.label) + "</text>" : "")
      );
    });
    (spec.grid || []).forEach((g) => {
      parts.push(
        '<rect x="' + n(figX(g.x1)) + '" y="' + n(figY(g.y1)) + '" width="' + n(figX(g.x2) - figX(g.x1)) + '" height="' + n(figY(g.y2) - figY(g.y1)) +
        '" fill="none" stroke="var(--accent)" stroke-opacity="0.45" stroke-width="1" stroke-dasharray="4 4" />'
      );
    });
    (spec.links || []).forEach((l) => parts.push(figLink(l.x1, l.y1, l.x2, l.y2, l.color || "var(--ink-hint)")));
    (spec.curves || []).forEach((c) => parts.push(figCurve(c)));
    (spec.arrows || []).forEach((a) => parts.push(figArrow(a.x1, a.y1, a.x2, a.y2, a.color || "var(--away)", a.dash)));
    (spec.dots || []).forEach((d) => {
      const c = d.c ? figTone(d.c, d.c) : d.t === "h" ? "var(--home)" : "var(--away)";
      if (d.r) {
        parts.push('<circle cx="' + n(figX(d.x)) + '" cy="' + n(figY(d.y)) + '" r="' + d.r + '" fill="' + c + '" fill-opacity="0.9" />');
      } else {
        parts.push(figDot(d.x, d.y, c, d.l));
      }
    });
    (spec.marks || []).forEach((m) => parts.push(figMark(m)));
    (spec.texts || []).forEach((t) => parts.push(figText(t)));
    return (
      '<svg class="figure' + (spec.plain ? " is-plain" : "") + '" viewBox="0 0 ' + FIG_W + " " + FIG_H +
      '" role="img" aria-label="' + esc(spec.alt || "战术示意图") + '">' +
      parts.join("") + "</svg>"
    );
  }

  /* ---------- 规则图解:一条规则一张 300×110 的说明图 ----------
     坐标仍用 0~100 的球场百分比(和战术板一致),这样改图时脑子里不用换算。
     mode:"plain" 时不画球场,用来画牌、时间轴、VAR 流程这类不是空间关系的规则。 */

  const RF_W = 300;
  const RF_H = 110;
  const RF_PAD = 6;

  function rfX(v) { return RF_PAD + (v / 100) * (RF_W - RF_PAD * 2); }
  function rfY(v) { return RF_PAD + (v / 100) * (RF_H - RF_PAD * 2); }

  const RF_TONE = {
    danger: "var(--no-ink)",
    ok: "var(--ok-ink)",
    mute: "var(--ink-hint)",
    accent: "var(--accent)",
    ink: "var(--ink)"
  };

  function rfArrow(a) {
    const x1 = rfX(a.x1), y1 = rfY(a.y1), x2 = rfX(a.x2), y2 = rfY(a.y2);
    const dx = x2 - x1, dy = y2 - y1;
    const len = Math.sqrt(dx * dx + dy * dy) || 1;
    const ux = dx / len, uy = dy / len;
    const c = RF_TONE[a.tone] || "var(--away)";
    const h = 5.5, w = 3.2;
    const bx = x2 - ux * h, by = y2 - uy * h;
    return '<g stroke="' + c + '" fill="none" stroke-width="' + (a.w || 1.4) + '" stroke-linecap="round">' +
      '<line x1="' + n(x1) + '" y1="' + n(y1) + '" x2="' + n(bx) + '" y2="' + n(by) + '"' + (a.dash ? ' stroke-dasharray="4 3"' : "") + " />" +
      '<path d="M' + n(x2) + " " + n(y2) + "L" + n(bx - uy * w) + " " + n(by + ux * w) + "L" + n(bx + uy * w) + " " + n(by - ux * w) + 'Z" fill="' + c + '" stroke="none" /></g>';
  }

  function ruleFigure(id) {
    const spec = (D.ruleFigs || {})[id];
    if (!spec) return "";
    const parts = [];

    if (spec.mode !== "plain") {
      const x0 = rfX(0), x1 = rfX(100), y0 = rfY(0), y1 = rfY(100);
      const line = "var(--pitch-line)";
      parts.push('<rect x="' + n(x0) + '" y="' + n(y0) + '" width="' + n(x1 - x0) + '" height="' + n(y1 - y0) + '" fill="var(--pitch)" stroke="' + line + '" stroke-width="1" />');
      parts.push('<line x1="' + n(rfX(50)) + '" y1="' + n(y0) + '" x2="' + n(rfX(50)) + '" y2="' + n(y1) + '" stroke="' + line + '" stroke-width="1" />');
      parts.push('<rect x="' + n(x0) + '" y="' + n(rfY(24)) + '" width="' + n(rfX(16) - x0) + '" height="' + n(rfY(76) - rfY(24)) + '" fill="none" stroke="' + line + '" stroke-width="1" />');
      parts.push('<rect x="' + n(rfX(84)) + '" y="' + n(rfY(24)) + '" width="' + n(x1 - rfX(84)) + '" height="' + n(rfY(76) - rfY(24)) + '" fill="none" stroke="' + line + '" stroke-width="1" />');
      parts.push('<line x1="' + n(x0) + '" y1="' + n(rfY(42)) + '" x2="' + n(x0) + '" y2="' + n(rfY(58)) + '" stroke="' + line + '" stroke-width="2.4" />');
      parts.push('<line x1="' + n(x1) + '" y1="' + n(rfY(42)) + '" x2="' + n(x1) + '" y2="' + n(rfY(58)) + '" stroke="' + line + '" stroke-width="2.4" />');
    }

    (spec.zones || []).forEach(function (z) {
      parts.push('<rect x="' + n(rfX(z.x1)) + '" y="' + n(rfY(z.y1)) + '" width="' + n(rfX(z.x2) - rfX(z.x1)) + '" height="' + n(rfY(z.y2) - rfY(z.y1)) + '" fill="' + (RF_TONE[z.tone] || RF_TONE.danger) + '" fill-opacity="0.13" />');
    });
    (spec.rects || []).forEach(function (r) {
      parts.push('<rect x="' + n(rfX(r.x1)) + '" y="' + n(rfY(r.y1)) + '" width="' + n(rfX(r.x2) - rfX(r.x1)) + '" height="' + n(rfY(r.y2) - rfY(r.y1)) + '" rx="' + (r.rx == null ? 3 : r.rx) + '" fill="' + (r.fill || "none") + '" stroke="' + (RF_TONE[r.tone] || "var(--ink-hint)") + '" stroke-width="' + (r.w || 1.2) + '"' + (r.dash ? ' stroke-dasharray="4 3"' : "") + " />");
    });
    (spec.lines || []).forEach(function (l) {
      parts.push('<line x1="' + n(rfX(l.x1)) + '" y1="' + n(rfY(l.y1)) + '" x2="' + n(rfX(l.x2)) + '" y2="' + n(rfY(l.y2)) + '" stroke="' + (RF_TONE[l.tone] || "var(--ink-hint)") + '" stroke-width="' + (l.w || 1.4) + '"' + (l.dash ? ' stroke-dasharray="5 4"' : "") + " />");
    });
    (spec.arrows || []).forEach(function (a) { parts.push(rfArrow(a)); });
    (spec.dots || []).forEach(function (d) {
      if (d.t === "b") {
        parts.push('<circle cx="' + n(rfX(d.x)) + '" cy="' + n(rfY(d.y)) + '" r="3.4" fill="#fff" stroke="var(--ink)" stroke-width="1.1" />');
      } else {
        const c = d.t === "h" ? "var(--home)" : d.t === "n" ? "var(--ink-hint)" : "var(--away)";
        parts.push('<circle cx="' + n(rfX(d.x)) + '" cy="' + n(rfY(d.y)) + '" r="5" fill="' + c + '" fill-opacity="0.92" />');
      }
    });
    (spec.crosses || []).forEach(function (c) {
      const cx = rfX(c.x), cy = rfY(c.y), s = 4.2;
      const col = RF_TONE[c.tone] || RF_TONE.danger;
      parts.push('<g stroke="' + col + '" stroke-width="1.6" stroke-linecap="round">' +
        '<line x1="' + n(cx - s) + '" y1="' + n(cy - s) + '" x2="' + n(cx + s) + '" y2="' + n(cy + s) + '" />' +
        '<line x1="' + n(cx + s) + '" y1="' + n(cy - s) + '" x2="' + n(cx - s) + '" y2="' + n(cy + s) + '" /></g>');
    });
    (spec.labels || []).forEach(function (t) {
      parts.push('<text x="' + n(rfX(t.x)) + '" y="' + n(rfY(t.y)) + '" text-anchor="middle" dominant-baseline="central" font-size="' + (t.size || 9) + '" font-weight="600" fill="' + (RF_TONE[t.tone] || "var(--ink-soft)") + '">' + esc(t.s) + "</text>");
    });

    return '<figure class="rule-fig">' +
      '<svg class="' + (spec.mode === "plain" ? "is-plain" : "") + '" viewBox="0 0 ' + RF_W + " " + RF_H + '" role="img" aria-label="' + esc(spec.cap || "规则图解") + '">' +
      parts.join("") + "</svg>" +
      (spec.cap ? "<figcaption>" + esc(spec.cap) + "</figcaption>" : "") +
      "</figure>";
  }

  /* 阵型缩略图:直接读 formations 的 11 个坐标 */
  function formationThumb(f, labeled) {
    const dots = f.slots
      .map((s) => figDot(s.x, s.y, "var(--home)", labeled ? (s.pos || "").slice(0, 3) : ""))
      .join("");
    return (
      '<svg class="figure' + (labeled ? "" : " figure--thumb") + '" viewBox="0 0 ' + FIG_W + " " + FIG_H +
      '" role="img" aria-label="' + esc(f.name) + ' 站位示意">' + figPitchBase() + dots + "</svg>"
    );
  }

  const TERM_FORMATION = {
    "t-442": "f-442", "t-433": "f-433", "t-4231": "f-4231", "t-352": "f-352",
    "t-4141": "f-4141", "t-442diamond": "f-442d", "t-343": "f-343", "t-532": "f-532"
  };

  function formationForTerm(id) {
    const fid = TERM_FORMATION[id];
    return fid ? D.formations.find((x) => x.id === fid) : null;
  }

  /* 概念图:蓝点=防守方,红点=进攻方(与战术板同一套配色) */
  const FIGURES = {
    "t-offside": {
      alt: "越位判定示意",
      dots: [
        { x: 8, y: 50, t: "h", l: "GK" },
        { x: 45, y: 16, t: "h" }, { x: 45, y: 38, t: "h" }, { x: 45, y: 62, t: "h" }, { x: 45, y: 84, t: "h" },
        { x: 36, y: 28, t: "a", l: "传" }, { x: 57, y: 60, t: "a", l: "接" }
      ],
      vlines: [{ x: 45, label: "越位线" }],
      arrows: [{ x1: 36, y1: 28, x2: 55, y2: 58, color: "var(--away)", dash: true }],
      caption: "蓝点防守、红点进攻。接球人已越过倒数第二名防守球员,球出脚的瞬间就定住了判罚,之后跑多远都不改结论。"
    },
    "t-offsidetrap": {
      alt: "造越位站位示意",
      dots: [
        { x: 10, y: 50, t: "h", l: "GK" },
        { x: 46, y: 14, t: "h" }, { x: 46, y: 38, t: "h" }, { x: 46, y: 62, t: "h" }, { x: 46, y: 86, t: "h" },
        { x: 52, y: 26, t: "a", l: "前" }, { x: 54, y: 74, t: "a", l: "前" },
        { x: 28, y: 80, t: "a", l: "传" }
      ],
      arrows: [
        { x1: 38, y1: 14, x2: 46, y2: 14, color: "var(--home)" },
        { x1: 38, y1: 38, x2: 46, y2: 38, color: "var(--home)" },
        { x1: 38, y1: 62, x2: 46, y2: 62, color: "var(--home)" },
        { x1: 38, y1: 86, x2: 46, y2: 86, color: "var(--home)" }
      ],
      vlines: [{ x: 46, label: "四人齐平" }],
      caption: "四名后卫必须在对手出球的一瞬一起前压。任何一个人慢半步,他就成了最后一名防守者,这条线立刻失效。"
    },
    "t-halfspace": {
      alt: "肋部区域示意",
      zones: [
        { x1: 28, y1: 0, x2: 42, y2: 100, label: "肋部" },
        { x1: 58, y1: 0, x2: 72, y2: 100, label: "肋部" }
      ],
      dots: [
        { x: 6, y: 50, t: "h", l: "GK" },
        { x: 40, y: 18, t: "h" }, { x: 40, y: 40, t: "h" }, { x: 40, y: 60, t: "h" }, { x: 40, y: 82, t: "h" },
        { x: 66, y: 34, t: "a", l: "接" }, { x: 24, y: 66, t: "a", l: "传" }
      ],
      arrows: [{ x1: 26, y1: 66, x2: 64, y2: 36, color: "var(--away)", dash: true }],
      caption: "两条高亮带就是肋部:边线以内、中卫以外。在这里接球的人既能直面中卫,也能一脚斜插边路,是防守最难处理的位置。"
    },
    "t-overlap": {
      alt: "边路套边示意",
      dots: [
        { x: 6, y: 50, t: "h", l: "GK" },
        { x: 42, y: 34, t: "h" }, { x: 42, y: 50, t: "h" }, { x: 42, y: 68, t: "h" },
        { x: 58, y: 22, t: "a", l: "边锋" }, { x: 44, y: 12, t: "a", l: "边卫" },
        { x: 50, y: 36, t: "h", l: "守" }
      ],
      arrows: [
        { x1: 44, y1: 12, x2: 76, y2: 14, color: "var(--away)", dash: true },
        { x1: 57, y1: 24, x2: 51, y2: 33, color: "var(--away)" }
      ],
      caption: "边锋持球内切把人带走,边后卫同时从身后套到外侧(虚线)。两人不在同一条线上,才会形成局部二打一。"
    },
    "t-one-two": {
      alt: "二过一示意",
      dots: [
        { x: 46, y: 56, t: "a", l: "A" }, { x: 62, y: 40, t: "a", l: "B" },
        { x: 55, y: 48, t: "h", l: "守" }
      ],
      arrows: [
        { x1: 47, y1: 55, x2: 61, y2: 41, color: "var(--away)" },
        { x1: 62, y1: 40, x2: 76, y2: 54, color: "var(--away)", dash: true }
      ],
      caption: "A 传给 B 之后立刻前插, B 必须在防守人转身之前把球送回空当。慢半拍这个配合就没了。"
    },
    "t-throughball": {
      alt: "直塞示意",
      dots: [
        { x: 6, y: 50, t: "h", l: "GK" },
        { x: 60, y: 16, t: "h" }, { x: 60, y: 38, t: "h" }, { x: 60, y: 62, t: "h" }, { x: 60, y: 84, t: "h" },
        { x: 44, y: 50, t: "a", l: "传" }, { x: 50, y: 32, t: "a", l: "跑" }
      ],
      arrows: [
        { x1: 45, y1: 50, x2: 78, y2: 50, color: "var(--away)", dash: true },
        { x1: 50, y1: 32, x2: 76, y2: 26, color: "var(--away)" }
      ],
      caption: "直塞的落点在防线身后:球从两名中卫之间穿过,接球人同时斜插。传球和跑动必须同时启动。"
    },
    "t-cross": {
      alt: "传中落点示意",
      zones: [{ x1: 78, y1: 30, x2: 100, y2: 70, label: "落点区", op: 0.1 }],
      dots: [
        { x: 8, y: 50, t: "h", l: "GK" },
        { x: 86, y: 36, t: "h" }, { x: 86, y: 62, t: "h" },
        { x: 70, y: 14, t: "a", l: "传" }, { x: 90, y: 50, t: "a", l: "包" }
      ],
      arrows: [{ x1: 71, y1: 16, x2: 88, y2: 44, color: "var(--away)", dash: true }],
      caption: "好的传中落在门将和后卫线之间那块区域。传到门将怀里或无人区,数量再多也没有威胁。"
    },
    "t-highpress": {
      alt: "高位逼抢区域示意",
      zones: [{ x1: 62, y1: 0, x2: 100, y2: 100, label: "压迫区", op: 0.11 }],
      dots: [
        { x: 84, y: 24, t: "h" }, { x: 84, y: 44, t: "h" }, { x: 84, y: 66, t: "h" }, { x: 84, y: 86, t: "h" },
        { x: 72, y: 18, t: "a", l: "逼" }, { x: 70, y: 42, t: "a" }, { x: 70, y: 64, t: "a" },
        { x: 66, y: 82, t: "a", l: "封" }
      ],
      arrows: [
        { x1: 74, y1: 18, x2: 83, y2: 22, color: "var(--away)" },
        { x1: 68, y1: 82, x2: 78, y2: 86, color: "var(--away)" }
      ],
      caption: "逼抢是把对方压在出球区里,靠封传球线路而不是靠抢。移动是整体的,一个人冲上去没有意义。"
    },
    "t-lowblock": {
      alt: "低位防守区域示意",
      zones: [{ x1: 0, y1: 0, x2: 32, y2: 100, label: "紧凑区", op: 0.11 }],
      dots: [
        { x: 8, y: 50, t: "h", l: "GK" },
        { x: 18, y: 20, t: "h" }, { x: 18, y: 40, t: "h" }, { x: 18, y: 60, t: "h" }, { x: 18, y: 80, t: "h" },
        { x: 28, y: 26, t: "h" }, { x: 28, y: 44, t: "h" }, { x: 28, y: 56, t: "h" }, { x: 28, y: 74, t: "h" },
        { x: 46, y: 34, t: "a" }, { x: 46, y: 66, t: "a" }
      ],
      caption: "低位防守把两排人收进本方三十米,主动放弃前场。对手只能在外围倒脚,进不了禁区就是成功。"
    },
    "t-counter": {
      alt: "反击路线示意",
      dots: [
        { x: 40, y: 34, t: "h", l: "抢" },
        { x: 64, y: 30, t: "a", l: "跑" }, { x: 70, y: 66, t: "a", l: "跟" },
        { x: 78, y: 50, t: "h" }, { x: 88, y: 34, t: "h" }
      ],
      arrows: [
        { x1: 42, y1: 34, x2: 76, y2: 42, color: "var(--away)", dash: true },
        { x1: 64, y1: 30, x2: 80, y2: 40, color: "var(--away)" }
      ],
      caption: "反击的质量取决于抢断后的第一脚:往前一脚就形成单刀,往后一脚就退回阵地进攻。"
    },
    "t-zone": {
      alt: "区域防守分区示意",
      grid: [
        { x1: 0, y1: 0, x2: 33, y2: 50 }, { x1: 33, y1: 0, x2: 66, y2: 50 }, { x1: 66, y1: 0, x2: 100, y2: 50 },
        { x1: 0, y1: 50, x2: 33, y2: 100 }, { x1: 33, y1: 50, x2: 66, y2: 100 }, { x1: 66, y1: 50, x2: 100, y2: 100 }
      ],
      dots: [
        { x: 16, y: 25, t: "h" }, { x: 50, y: 25, t: "h" }, { x: 84, y: 25, t: "h" },
        { x: 16, y: 75, t: "h" }, { x: 50, y: 75, t: "h" }, { x: 84, y: 75, t: "h" }
      ],
      caption: "每名防守球员守一个格子,盯的是进入格子的人。对手跑出格就交接给队友,不跟出去。"
    },
    "t-mantoman": {
      alt: "人盯人示意",
      dots: [
        { x: 40, y: 16, t: "h" }, { x: 40, y: 38, t: "h" }, { x: 40, y: 62, t: "h" }, { x: 40, y: 84, t: "h" },
        { x: 48, y: 14, t: "a" }, { x: 50, y: 40, t: "a" }, { x: 47, y: 64, t: "a" }, { x: 50, y: 86, t: "a" }
      ],
      links: [
        { x1: 40, y1: 16, x2: 48, y2: 14 },
        { x1: 40, y1: 38, x2: 50, y2: 40 },
        { x1: 40, y1: 62, x2: 47, y2: 64 },
        { x1: 40, y1: 84, x2: 50, y2: 86 }
      ],
      caption: "一人对一个,跟到哪里防到哪里。好处是贴身紧,代价是对手一次交叉跑位就能把整条防线带走。"
    },
    "t-wingback": {
      alt: "边翼卫覆盖范围示意",
      zones: [{ x1: 4, y1: 2, x2: 96, y2: 24, label: "整条边路", op: 0.1 }],
      dots: [
        { x: 8, y: 50, t: "h", l: "GK" },
        { x: 30, y: 34, t: "h" }, { x: 30, y: 50, t: "h" }, { x: 30, y: 66, t: "h" },
        { x: 20, y: 12, t: "a", l: "翼卫" }, { x: 78, y: 12, t: "a", l: "→" }
      ],
      arrows: [{ x1: 22, y1: 12, x2: 74, y2: 12, color: "var(--away)", dash: true }],
      caption: "边翼卫的活动范围从本方角旗区到对方角旗区。他跑不动,三中卫体系的两侧就是空的。"
    },
    "t-switch": {
      alt: "转移球示意",
      dots: [
        { x: 20, y: 78, t: "a", l: "持" }, { x: 68, y: 20, t: "a", l: "接" },
        { x: 44, y: 30, t: "h" }, { x: 44, y: 52, t: "h" }, { x: 44, y: 74, t: "h" }, { x: 44, y: 92, t: "h" }
      ],
      arrows: [{ x1: 22, y1: 76, x2: 66, y2: 22, color: "var(--away)", dash: true }],
      caption: "转移的价值在于逼着对手整条防线横移。球换了一侧而对手阵型没动,那只是一次普通传球。"
    },

    /* ---- 技术动作 ---- */
    "t-pass": {
      alt: "传球线路的选择",
      dots: [
        { x: 20, y: 52, t: "h", l: "传" },
        { x: 34, y: 26, t: "h", l: "接" },
        { x: 74, y: 32, t: "h", l: "接" },
        { x: 54, y: 16, t: "a" }, { x: 54, y: 46, t: "a" }, { x: 54, y: 76, t: "a" }
      ],
      arrows: [
        { x1: 22, y1: 50, x2: 32, y2: 29, color: "var(--home)" },
        { x1: 22, y1: 54, x2: 71, y2: 33, color: "var(--away)", dash: true }
      ],
      caption: "传脚下最安全,但接了球对方面前还是一堵墙;穿过两名后卫之间那脚(红虚线)风险大,接球人一转身就是空当。"
    },
    "t-control": {
      alt: "第一脚触球的方向",
      dots: [
        { x: 24, y: 64, t: "h", l: "传" },
        { x: 50, y: 46, t: "h", l: "接" },
        { x: 62, y: 38, t: "a" }
      ],
      arrows: [
        { x1: 26, y1: 62, x2: 47, y2: 48, color: "var(--ink-hint)", dash: true },
        { x1: 52, y1: 43, x2: 42, y2: 32, color: "var(--home)" }
      ],
      caption: "停球不是把球停死,是把球停到下一步要去的方向。第一脚朝空当拨,对手就得重新转身;停在脚下,等于把节奏还给他。"
    },
    "t-dribble": {
      alt: "带球变向",
      dots: [
        { x: 36, y: 52, t: "h", l: "突" },
        { x: 50, y: 46, t: "a" },
        { x: 66, y: 62, t: "a" }
      ],
      arrows: [
        { x1: 38, y1: 52, x2: 62, y2: 56, color: "var(--ink-hint)", dash: true },
        { x1: 38, y1: 49, x2: 52, y2: 24, color: "var(--home)" }
      ],
      caption: "直着往前推,防守者只要跟着退就行;变向的意义是把他的重心留在原地。触球幅度小,才有第二次变向的余地。"
    },
    "t-shoot": {
      alt: "射门的角度选择",
      dots: [
        { x: 74, y: 54, t: "h", l: "射" },
        { x: 86, y: 44, t: "a" },
        { x: 96, y: 52, t: "a", l: "GK" }
      ],
      arrows: [
        { x1: 76, y1: 52, x2: 97, y2: 33, color: "var(--home)" },
        { x1: 76, y1: 56, x2: 97, y2: 72, color: "var(--home)", dash: true }
      ],
      caption: "门将站在近门柱一侧,远角(虚线)就是空的。角度被封住时别急着发力,先做一脚把人骗倒,射门才有门。"
    },
    "t-header": {
      alt: "争顶的起跳点",
      dots: [
        { x: 18, y: 86, t: "h", l: "传" },
        { x: 46, y: 40, t: "h", l: "争" },
        { x: 56, y: 54, t: "a" },
        { x: 92, y: 50, t: "a", l: "GK" }
      ],
      zones: [{ x1: 34, y1: 22, x2: 62, y2: 58, label: "争顶区" }],
      arrows: [{ x1: 20, y1: 84, x2: 44, y2: 44, color: "var(--ink-hint)", dash: true }],
      caption: "起跳点要落在球的下落线上。早跳会在最高点够不到球,晚跳只能仰着头蹭一下——顶球输的往往不是身高,是起跳时机。"
    },
    "t-tackle": {
      alt: "铲球的接触点",
      dots: [
        { x: 60, y: 50, t: "a", l: "持" },
        { x: 46, y: 50, t: "h", l: "铲" }
      ],
      zones: [{ x1: 50, y1: 40, x2: 68, y2: 60, label: "接触点" }],
      arrows: [{ x1: 58, y1: 50, x2: 34, y2: 50, color: "var(--home)" }],
      caption: "先碰到球、动作不过分,不算犯规;从侧后方铲到脚踝,哪怕先碰球也可能被罚——裁判看的是接触点和力量。"
    },
    "t-shield": {
      alt: "护球的身体位置",
      dots: [
        { x: 54, y: 44, t: "h", l: "护" },
        { x: 60, y: 56, t: "a" },
        { x: 28, y: 50, t: "h" }
      ],
      zones: [{ x1: 46, y1: 30, x2: 60, y2: 62, label: "身体屏障" }],
      caption: "把身体横在球和对手之间,用远离对手的那只脚控球。对手只能从侧面绕,正面抢不到——这就是背身护球的全部逻辑。"
    },
    "t-volley": {
      alt: "凌空射门的击球点",
      dots: [
        { x: 20, y: 20, t: "h", l: "传" },
        { x: 60, y: 52, t: "h", l: "凌" },
        { x: 93, y: 54, t: "a", l: "GK" }
      ],
      arrows: [
        { x1: 22, y1: 24, x2: 57, y2: 48, color: "var(--ink-hint)", dash: true },
        { x1: 62, y1: 50, x2: 91, y2: 40, color: "var(--home)" }
      ],
      caption: "凌空最难的是判断落点:球还在上升就抡,多半打飞;等它落到腰高、身体侧过来再抽,才压得住。"
    },

    /* ---- 位置角色 ---- */
    "t-goalkeeper": {
      alt: "门将的活动范围",
      dots: [
        { x: 4, y: 50, t: "h", l: "GK" },
        { x: 26, y: 36, t: "h" }, { x: 26, y: 64, t: "h" },
        { x: 46, y: 50, t: "a" }
      ],
      zones: [
        { x1: 0, y1: 14, x2: 30, y2: 86, label: "出击范围" },
        { x1: 0, y1: 32, x2: 13, y2: 68, label: "小禁区" }
      ],
      caption: "门将的地盘是「球门到防线身后」这一整段,不只是门线。出击一定要喊出来,不然后卫和你撞在一起,球门就空了。"
    },
    "t-cb": {
      alt: "中后卫的防守区域",
      dots: [
        { x: 32, y: 38, t: "h" }, { x: 32, y: 62, t: "h" },
        { x: 28, y: 12, t: "h" }, { x: 28, y: 88, t: "h" },
        { x: 50, y: 40, t: "a" }, { x: 50, y: 60, t: "a" }
      ],
      zones: [{ x1: 20, y1: 24, x2: 44, y2: 76, label: "中卫防区" }],
      caption: "两名中卫一前一后是「一个盯人、一个保护」;两人完全齐平就变成造越位。两名中卫之间那道缝,是全队最怕被打穿的地方。"
    },
    "t-fb": {
      alt: "边后卫的边路走廊",
      dots: [
        { x: 34, y: 12, t: "h", l: "边" },
        { x: 48, y: 8, t: "a" },
        { x: 32, y: 46, t: "h" }
      ],
      zones: [{ x1: 16, y1: 0, x2: 58, y2: 20, label: "边路走廊" }],
      arrows: [{ x1: 36, y1: 14, x2: 56, y2: 8, color: "var(--home)", dash: true }],
      caption: "边后卫同时管边路走廊和禁区外侧。前插之后(虚线),身后那块空当必须有人补——这就是「边后卫上去,后腰下来」的原因。"
    },
    "t-dm": {
      alt: "后腰的屏障位置",
      dots: [
        { x: 38, y: 50, t: "h", l: "腰" },
        { x: 22, y: 38, t: "h" }, { x: 22, y: 62, t: "h" },
        { x: 54, y: 38, t: "a" }, { x: 54, y: 62, t: "a" }
      ],
      zones: [{ x1: 28, y1: 26, x2: 48, y2: 74, label: "屏障区" }],
      caption: "后腰站在中卫身前、球与防线之间。他的第一任务不是抢断,是让对手找不到一条能直塞给前锋的线路。"
    },
    "t-am": {
      alt: "前腰的两线之间",
      dots: [
        { x: 58, y: 50, t: "h", l: "腰" },
        { x: 44, y: 50, t: "a" },
        { x: 76, y: 32, t: "a" }, { x: 76, y: 68, t: "a" }
      ],
      zones: [{ x1: 50, y1: 22, x2: 68, y2: 78, label: "两线之间" }],
      caption: "前腰的黄金地带是「对手后腰身后、后卫身前」。接球时背对后腰、面朝球门,才有转身的空间;一旦被顶住,这脚球只能回做。"
    },
    "t-winger": {
      alt: "边锋的边线走廊",
      dots: [
        { x: 70, y: 10, t: "h", l: "锋" },
        { x: 82, y: 18, t: "a" },
        { x: 80, y: 46, t: "a" }
      ],
      zones: [{ x1: 54, y1: 0, x2: 94, y2: 18, label: "边线走廊" }],
      arrows: [
        { x1: 72, y1: 12, x2: 92, y2: 6, color: "var(--home)" },
        { x1: 70, y1: 14, x2: 80, y2: 36, color: "var(--home)", dash: true }
      ],
      caption: "站得越贴边线,一对一的空间越大;一旦内切(虚线),边后卫必须套上补位,否则边路就只剩对手一个人在跑。"
    },
    "t-st": {
      alt: "中锋的反越位前插",
      dots: [
        { x: 46, y: 50, t: "h", l: "锋" },
        { x: 58, y: 30, t: "a" }, { x: 58, y: 50, t: "a" }, { x: 58, y: 70, t: "a" },
        { x: 26, y: 62, t: "h", l: "传" }
      ],
      vlines: [{ x: 58, label: "越位线" }],
      arrows: [{ x1: 48, y1: 52, x2: 66, y2: 40, color: "var(--home)", dash: true }],
      caption: "中锋贴着对方倒数第二名防守球员站,球出脚的瞬间才启动。早半步再漂亮的跑位也是越位,晚半步球已经被门将拿住。"
    },
    "t-false9": {
      alt: "伪九号的回撤",
      dots: [
        { x: 42, y: 50, t: "h", l: "九" },
        { x: 54, y: 44, t: "a" },
        { x: 32, y: 26, t: "h" }, { x: 32, y: 74, t: "h" }
      ],
      zones: [{ x1: 56, y1: 34, x2: 74, y2: 66, label: "身后空当" }],
      arrows: [{ x1: 44, y1: 52, x2: 30, y2: 62, color: "var(--home)" }],
      caption: "伪九号回撤,把中卫从防线里拉出来,身后那条通道就开了。他的价值不在进球,在于替别人腾位置。"
    },
    "t-sweeper": {
      alt: "清道夫的补位区",
      dots: [
        { x: 24, y: 50, t: "h", l: "清" },
        { x: 40, y: 28, t: "h" }, { x: 40, y: 50, t: "h" }, { x: 40, y: 72, t: "h" },
        { x: 56, y: 40, t: "a" }, { x: 56, y: 60, t: "a" }
      ],
      zones: [{ x1: 12, y1: 26, x2: 32, y2: 74, label: "补位区" }],
      caption: "清道夫拖在防线身后,专门补被打穿的那一下;三中卫体系里,他同时是后场出球的第一站。"
    },
    "t-playmaker": {
      alt: "组织核心的连接",
      dots: [
        { x: 42, y: 52, t: "h", l: "核" },
        { x: 30, y: 26, t: "h" }, { x: 30, y: 76, t: "h" },
        { x: 56, y: 42, t: "a" }
      ],
      links: [
        { x1: 42, y1: 52, x2: 30, y2: 26 },
        { x1: 42, y1: 52, x2: 30, y2: 76 },
        { x1: 30, y1: 26, x2: 30, y2: 76 }
      ],
      caption: "核心的作用是让球在他脚下多停半秒:队友知道该往哪跑,对手不知道他要往哪传。这半秒就是整支球队的呼吸。"
    },
    "t-wingmid": {
      alt: "边前卫的往返区",
      dots: [
        { x: 56, y: 12, t: "h", l: "边" },
        { x: 44, y: 18, t: "h" },
        { x: 68, y: 8, t: "a" }
      ],
      zones: [{ x1: 26, y1: 0, x2: 80, y2: 22, label: "往返区" }],
      arrows: [
        { x1: 56, y1: 14, x2: 72, y2: 5, color: "var(--home)" },
        { x1: 54, y1: 16, x2: 40, y2: 26, color: "var(--home)", dash: true }
      ],
      caption: "四中场里的边前卫是「半个边锋加半个边后卫」,一条边上下往返,是全队跑动最多的人。"
    },
    "t-sidecb": {
      alt: "边中卫的外侧防区",
      dots: [
        { x: 34, y: 22, t: "h", l: "边" },
        { x: 34, y: 50, t: "h" }, { x: 34, y: 78, t: "h" },
        { x: 48, y: 14, t: "a" }
      ],
      zones: [{ x1: 20, y1: 6, x2: 46, y2: 42, label: "外侧防区" }],
      caption: "三中卫里的边中卫要能跟到边路去,本质是「会防守的边后卫」。他的速度够不够,决定三中卫能不能成立。"
    },
    "t-shadow": {
      alt: "影子前锋的站位",
      dots: [
        { x: 54, y: 44, t: "h", l: "影" },
        { x: 58, y: 60, t: "h", l: "锋" },
        { x: 70, y: 38, t: "a" }, { x: 70, y: 64, t: "a" }
      ],
      arrows: [{ x1: 56, y1: 42, x2: 68, y2: 32, color: "var(--home)", dash: true }],
      caption: "影子前锋躲在中锋身后,专吃中锋争下来的第二点。他不占锋线名额,却总在禁区里出现。"
    },

    /* ---- 战术概念 ---- */
    "t-possession": {
      alt: "控球打法的循环",
      dots: [
        { x: 34, y: 30, t: "h" }, { x: 58, y: 32, t: "h" },
        { x: 60, y: 70, t: "h" }, { x: 34, y: 66, t: "h" },
        { x: 50, y: 22, t: "a" }, { x: 66, y: 52, t: "a" }, { x: 46, y: 80, t: "a" }
      ],
      links: [
        { x1: 34, y1: 30, x2: 58, y2: 32 },
        { x1: 58, y1: 32, x2: 60, y2: 70 },
        { x1: 60, y1: 70, x2: 34, y2: 66 },
        { x1: 34, y1: 66, x2: 34, y2: 30 }
      ],
      caption: "控球不是把球传来传去,是让对手跟着球横移。他的阵型散开的那一瞬,才是往前打的时机——所以控球是为了创造缝隙,不是为了看数字。"
    },
    "t-secondball": {
      alt: "第二落点的争抢",
      dots: [
        { x: 46, y: 46, t: "h", l: "争" },
        { x: 52, y: 54, t: "a" },
        { x: 60, y: 68, t: "h", l: "抢" }
      ],
      zones: [{ x1: 54, y1: 58, x2: 78, y2: 80, label: "第二落点" }],
      arrows: [{ x1: 48, y1: 48, x2: 58, y2: 66, color: "var(--ink-hint)", dash: true }],
      caption: "第一点争不赢没关系,关键是第二点有没有人。落点区里多站一个人,进攻就不用从头再组织一遍。"
    },
    "t-direct": {
      alt: "直接打法越过中场",
      dots: [
        { x: 16, y: 52, t: "h", l: "后" },
        { x: 40, y: 60, t: "h" },
        { x: 66, y: 40, t: "h", l: "锋" }
      ],
      arrows: [{ x1: 18, y1: 50, x2: 63, y2: 41, color: "var(--home)", dash: true }],
      caption: "直接打法跳过中场,一脚长传找锋线。省掉组织,也省掉了中场的那次失误——代价是球权一旦丢了,中场就是一整片空地。"
    },
    "t-handball": {
      alt: "手球判定示意",
      dots: [
        { x: 96, y: 50, t: "h" },
        { x: 84, y: 58, t: "h" },
        { x: 62, y: 66, t: "a" }
      ],
      lines: [{ x1: 84, y1: 58, x2: 76, y2: 45, tone: "blue", w: 3.4 }],
      arrows: [{ x1: 62, y1: 66, x2: 80, y2: 47, color: "var(--away)", dash: true }],
      marks: [{ x: 78, y: 46, tone: "no" }],
      texts: [{ x: 80, y: 34, s: "手臂离开躯干", size: 6.2 }],
      caption: "判手球看三件事:手臂是否使身体不自然地扩大、是否处于自然摆动的位置、球是不是从近处打上来。手臂张开挡在球路上,就算无意识也算。"
    },
    "t-foul": {
      alt: "犯规判定示意",
      dots: [
        { x: 90, y: 50, t: "h" },
        { x: 66, y: 50, t: "a" },
        { x: 58, y: 62, t: "h" },
        { x: 74, y: 48, t: "a", c: "var(--line-strong)", r: 3 }
      ],
      arrows: [
        { x1: 66, y1: 50, x2: 80, y2: 50, color: "var(--away)" },
        { x1: 58, y1: 62, x2: 64, y2: 55, color: "var(--home)" }
      ],
      marks: [{ x: 65, y: 53, tone: "no", size: 3.6 }],
      texts: [{ x: 40, y: 74, s: "先碰到人", size: 6.2, anchor: "start" }],
      caption: "先碰到球不等于没事:判罚看的是动作有没有草率、鲁莽或使用过分力量。球被捅走之后把人带倒,照样是犯规。"
    },
    "t-freekick": {
      alt: "任意球人墙示意",
      dots: [
        { x: 97, y: 44, t: "a", l: "" },
        { x: 68, y: 28, t: "h" }, { x: 68, y: 40, t: "h" }, { x: 68, y: 52, t: "h" }, { x: 68, y: 64, t: "h" },
        { x: 26, y: 70, t: "a", l: "球" }
      ],
      lines: [{ x1: 26, y1: 70, x2: 66, y2: 50, tone: "hint", dash: true }],
      curves: [{ x1: 26, y1: 70, cx: 52, cy: 18, x2: 94, y2: 38, tone: "red" }],
      texts: [{ x: 40, y: 63, s: "9.15 m", size: 6, tone: "soft" }],
      caption: "人墙退到离球 9.15 米,球要绕过人墙外侧再拐回来。弧线不是花活,是为了让门将最后一刻才看见球。"
    },
    "t-penalty": {
      alt: "点球站位示意",
      dots: [
        { x: 84, y: 50, t: "a", c: "var(--line-strong)", r: 3.4 },
        { x: 96, y: 50, t: "h", l: "GK" },
        { x: 68, y: 46, t: "a" }
      ],
      rects: [{ x1: 97.5, y1: 40, x2: 100, y2: 60, tone: "line", w: 2, strokeOp: 0.9, rx: 0 }],
      arrows: [{ x1: 84, y1: 50, x2: 98, y2: 40, color: "var(--away)" }],
      lines: [{ x1: 30, y1: 50, x2: 82, y2: 50, tone: "hint", dash: true }],
      texts: [{ x: 56, y: 44, s: "11 m", size: 6, tone: "hint" }],
      caption: "点球点离门线 11 米。主罚者只能触球一次;球被踢出前,门将要有一只脚触及门线、与门线齐平或位于门线之后——两条都是为了不让这 11 米变成必进球。"
    },
    "t-advantage": {
      alt: "有利原则示意",
      dots: [{ x: 50, y: 56, t: "a" }, { x: 78, y: 40, t: "a" }],
      marks: [{ x: 50, y: 56, tone: "red", size: 5 }],
      arrows: [{ x1: 52, y1: 54, x2: 76, y2: 42, color: "var(--away)" }],
      curves: [{ x1: 78, y1: 38, cx: 64, cy: 66, x2: 54, y2: 60, tone: "hint", dash: true }],
      texts: [
        { x: 64, y: 28, s: "不吹 · 让他打", size: 6.2 },
        { x: 74, y: 66, s: "几秒内丢了球权", size: 5.8, tone: "hint" }
      ],
      caption: "犯规瞬间球还在进攻方脚下,就先不吹;如果两三秒内进攻自己断了,再回来罚那个任意球。便宜不能让犯规的人占。"
    },
    "t-assistant": {
      alt: "助理裁判跑位示意",
      dots: [
        { x: 52, y: 20, t: "h" }, { x: 52, y: 38, t: "h" }, { x: 52, y: 56, t: "h" }, { x: 52, y: 74, t: "h" },
        { x: 92, y: 50, t: "h", l: "GK" },
        { x: 64, y: 44, t: "a" },
        { x: 64, y: 96, t: "h", c: "var(--ink-hint)", r: 4 }
      ],
      arrows: [{ x1: 44, y1: 96, x2: 82, y2: 96, color: "var(--ink-hint)" }],
      vlines: [{ x: 52, label: "倒数第二人" }],
      caption: "助理裁判沿着边线跟住倒数第二名防守球员,因为越位线就画在他身上。他跟得准,主裁才敢信那面旗。"
    },
    "t-interception": {
      alt: "拦截示意",
      dots: [
        { x: 22, y: 72, t: "a" },
        { x: 78, y: 42, t: "a" },
        { x: 44, y: 46, t: "h" }
      ],
      links: [{ x1: 22, y1: 72, x2: 78, y2: 42 }],
      arrows: [{ x1: 44, y1: 46, x2: 54, y2: 56, color: "var(--home)" }],
      marks: [{ x: 55, y: 57, tone: "ok" }],
      caption: "拦截不是等球到脚下再抢,是读出门将的传球线路、提前半步横移过去。抢断靠对抗,拦截靠预判。"
    },
    "t-duel": {
      alt: "对抗示意",
      dots: [{ x: 47, y: 50, t: "h" }, { x: 55, y: 50, t: "a" }],
      arrows: [
        { x1: 58, y1: 50, x2: 66, y2: 50, color: "var(--away)" },
        { x1: 44, y1: 50, x2: 36, y2: 50, color: "var(--home)" }
      ],
      lines: [{ x1: 51, y1: 42, x2: 51, y2: 58, tone: "hint", dash: true }],
      texts: [{ x: 51, y: 70, s: "肩并肩,球在中间", size: 6.2 }],
      caption: "对抗成功率算的是五五球抢到的比例。判罚尺度在这里最松——肩对肩、手不离身都算正常,但推、拉、抬手就是犯规。"
    },
    "t-passacc": {
      alt: "传球成功率示意",
      dots: [
        { x: 26, y: 62, t: "a" },
        { x: 48, y: 42, t: "a" }, { x: 52, y: 80, t: "a" }, { x: 70, y: 50, t: "a" },
        { x: 86, y: 26, t: "a" }, { x: 40, y: 90, t: "a" }
      ],
      arrows: [
        { x1: 26, y1: 62, x2: 46, y2: 43, color: "var(--away)" },
        { x1: 26, y1: 62, x2: 50, y2: 78, color: "var(--away)" },
        { x1: 48, y1: 42, x2: 68, y2: 49, color: "var(--away)" }
      ],
      links: [
        { x1: 26, y1: 62, x2: 84, y2: 26 },
        { x1: 26, y1: 62, x2: 40, y2: 88 }
      ],
      marks: [{ x: 86, y: 26, tone: "no" }, { x: 40, y: 89, tone: "no" }],
      caption: "成功率的分母是全部传球尝试。回传横传能把数字刷到九成,所以真正要看的是向前传球那一列——线是实线还是虚线。"
    },
    "t-bicycle": {
      alt: "倒钩示意",
      dots: [
        { x: 26, y: 58, t: "a" },
        { x: 22, y: 42, t: "a", r: 4.4 }
      ],
      curves: [{ x1: 30, y1: 40, cx: 16, cy: 20, x2: 5, y2: 44, tone: "red", dash: true }],
      arrows: [{ x1: 26, y1: 58, x2: 22, y2: 44, color: "var(--away)", dash: true }],
      texts: [
        { x: 40, y: 26, s: "击球点高过肩", size: 6.2 },
        { x: 62, y: 72, s: "身体腾空 · 背对球门", size: 6, tone: "hint" }
      ],
      caption: "倒钩的前提是身体腾空、击球点高过肩。真踢起来最难的不是腿,是判断落点——所以它多数出现在球已经开始下落的那半秒。"
    },
    "t-shootout": {
      alt: "点球大战五轮示意",
      plain: true,
      dots: [
        { x: 18, y: 44, c: "hint", r: 8 }, { x: 34, y: 44, c: "hint", r: 8 },
        { x: 50, y: 44, c: "hint", r: 8 }, { x: 66, y: 44, c: "hint", r: 8 },
        { x: 82, y: 44, c: "hint", r: 8 }
      ],
      marks: [
        { x: 18, y: 44, kind: "ok" }, { x: 34, y: 44, kind: "x" }, { x: 50, y: 44, kind: "ok" },
        { x: 66, y: 44, kind: "x" }, { x: 82, y: 44, kind: "ok" }
      ],
      texts: [
        { x: 18, y: 24, s: "1", size: 6, tone: "hint" }, { x: 34, y: 24, s: "2", size: 6, tone: "hint" },
        { x: 50, y: 24, s: "3", size: 6, tone: "hint" }, { x: 66, y: 24, s: "4", size: 6, tone: "hint" },
        { x: 82, y: 24, s: "5", size: 6, tone: "hint" },
        { x: 50, y: 66, s: "3 : 2 · 结束", size: 7.5, tone: "ink" },
        { x: 50, y: 82, s: "五轮打平 → 一轮一轮突然死亡", size: 6, tone: "hint" }
      ],
      caption: "点球大战固定五轮,按顺序一人一次。五轮打平就进入一轮定胜负:同一轮里一个进一个不进,当场结束。"
    },
    "t-fourthofficial": {
      alt: "第四官员与技术区示意",
      plain: true,
      rects: [
        { x1: 0, y1: 78, x2: 100, y2: 86, fill: "blue", op: 0.12, stroke: false },
        { x1: 16, y1: 46, x2: 52, y2: 74, tone: "accent", dash: true },
        { x1: 60, y1: 52, x2: 84, y2: 70, tone: "line" }
      ],
      dots: [{ x: 28, y: 60, c: "blue", l: "4", r: 6 }],
      texts: [
        { x: 36, y: 60, s: "技术区", size: 6, tone: "accentInk", anchor: "start" },
        { x: 72, y: 61, s: "替补席", size: 6, tone: "hint" },
        { x: 92, y: 82, s: "边线", size: 6, tone: "hint", anchor: "end" },
        { x: 50, y: 24, s: "举牌 / 记换人 / 管技术区", size: 6.4 }
      ],
      caption: "第四官员站在两队替补席之间:举补时与换人牌、盯着技术区里谁站起来了、记录每一次换人。主裁看不见的身后,归他管。"
    },
    "t-ultras": {
      alt: "死忠看台位置示意",
      plain: true,
      rects: [
        { x1: 8, y1: 18, x2: 92, y2: 70, fill: "red", op: 0.1, tone: "red" },
        { x1: 42, y1: 78, x2: 58, y2: 88, tone: "line", w: 1.6 },
        { x1: 47, y1: 70, x2: 53, y2: 78, fill: "line", op: 0.3, stroke: false }
      ],
      dots: [
        { x: 15, y: 25, c: "red", r: 2.6 }, { x: 25, y: 25, c: "red", r: 2.6 }, { x: 35, y: 25, c: "red", r: 2.6 },
        { x: 45, y: 25, c: "red", r: 2.6 }, { x: 55, y: 25, c: "red", r: 2.6 }, { x: 65, y: 25, c: "red", r: 2.6 },
        { x: 75, y: 25, c: "red", r: 2.6 }, { x: 85, y: 25, c: "red", r: 2.6 },
        { x: 20, y: 37, c: "red", r: 2.6 }, { x: 30, y: 37, c: "red", r: 2.6 }, { x: 40, y: 37, c: "red", r: 2.6 },
        { x: 50, y: 37, c: "red", r: 2.6 }, { x: 60, y: 37, c: "red", r: 2.6 }, { x: 70, y: 37, c: "red", r: 2.6 },
        { x: 80, y: 37, c: "red", r: 2.6 },
        { x: 18, y: 49, c: "red", r: 2.6 }, { x: 33, y: 49, c: "red", r: 2.6 }, { x: 48, y: 49, c: "red", r: 2.6 },
        { x: 63, y: 49, c: "red", r: 2.6 }, { x: 78, y: 49, c: "red", r: 2.6 },
        { x: 26, y: 61, c: "red", r: 2.6 }, { x: 44, y: 61, c: "red", r: 2.6 }, { x: 62, y: 61, c: "red", r: 2.6 }
      ],
      texts: [
        { x: 50, y: 9, s: "球门后 · 票价最低 · 声音最响", size: 6.4 },
        { x: 50, y: 94, s: "球门", size: 6, tone: "hint" }
      ],
      caption: "死忠看台几乎都在球门后方:视野最差、票价最便宜,所以站得住整场。他们不是来看球的,是来把声音送到对面去的。"
    },
    "t-agility": {
      alt: "敏捷绕锥示意",
      plain: true,
      dots: [
        { x: 10, y: 74, c: "blue", r: 5 },
        { x: 26, y: 76, c: "hint", r: 3 }, { x: 40, y: 40, c: "hint", r: 3 },
        { x: 54, y: 76, c: "hint", r: 3 }, { x: 68, y: 40, c: "hint", r: 3 },
        { x: 82, y: 76, c: "hint", r: 3 },
        { x: 92, y: 40, c: "blue", r: 5 }
      ],
      links: [
        { x1: 10, y1: 74, x2: 26, y2: 76 }, { x1: 26, y1: 76, x2: 40, y2: 40 },
        { x1: 40, y1: 40, x2: 54, y2: 76 }, { x1: 54, y1: 76, x2: 68, y2: 40 },
        { x1: 68, y1: 40, x2: 82, y2: 76 }, { x1: 82, y1: 76, x2: 92, y2: 40 }
      ],
      texts: [
        { x: 10, y: 62, s: "起", size: 6, tone: "hint" },
        { x: 92, y: 28, s: "终", size: 6, tone: "hint" },
        { x: 50, y: 92, s: "降重心 · 每一步都踩在锥外侧", size: 6.2 }
      ],
      caption: "敏捷训练练的是变向时不掉速:重心压低、脚落在锥的外侧,身体不用停下来再启动。跑得快是速度,转得快才是敏捷。"
    },
    "t-card": {
      alt: "黄牌与红牌示意",
      plain: true,
      rects: [
        { x1: 22, y1: 24, x2: 40, y2: 68, fill: "#e8b900", stroke: false, rx: 2.5 },
        { x1: 60, y1: 24, x2: 78, y2: 68, fill: "#c8372d", stroke: false, rx: 2.5 }
      ],
      texts: [
        { x: 31, y: 15, s: "警告", size: 6.5, tone: "hint" },
        { x: 69, y: 15, s: "罚下", size: 6.5, tone: "hint" },
        { x: 31, y: 78, s: "黄牌", size: 7, tone: "ink" },
        { x: 69, y: 78, s: "红牌", size: 7, tone: "ink" },
        { x: 50, y: 91, s: "同一场两张黄牌 = 一张红牌", size: 6, tone: "hint" }
      ],
      caption: "黄牌是警告,红牌是离场。同一场吃两张黄牌也会变红,所以第二张黄牌总要和第一张一起看。"
    },
    "t-var": {
      alt: "VAR 五类可介入情形",
      plain: true,
      rects: [
        { x1: 6, y1: 28, x2: 22.4, y2: 48, tone: "accent" },
        { x1: 25.4, y1: 28, x2: 41.8, y2: 48, tone: "accent" },
        { x1: 44.8, y1: 28, x2: 61.2, y2: 48, tone: "accent" },
        { x1: 64.2, y1: 28, x2: 80.6, y2: 48, tone: "accent" },
        { x1: 83.6, y1: 28, x2: 100, y2: 48, tone: "accent" }
      ],
      arrows: [{ x1: 50, y1: 52, x2: 50, y2: 60, color: "var(--ink-hint)" }],
      texts: [
        { x: 50, y: 16, s: "只有这五类可以叫 VAR", size: 6.4 },
        { x: 14.2, y: 38, s: "进球", size: 5.6, tone: "accentInk" },
        { x: 33.6, y: 38, s: "点球", size: 5.6, tone: "accentInk" },
        { x: 53, y: 38, s: "红牌", size: 5.6, tone: "accentInk" },
        { x: 72.4, y: 38, s: "认错人", size: 5.2, tone: "accentInk" },
        { x: 91.8, y: 38, s: "角球", size: 5.6, tone: "accentInk" },
        { x: 50, y: 70, s: "主裁先自己判,回看只改「明显错误」", size: 6.2 },
        { x: 50, y: 86, s: "不改判罚尺度,只改事实与身份", size: 6, tone: "hint" }
      ],
      caption: "VAR 不是「什么都能看」:进球、点球、直接红牌、认错人、错判角球这五类可以介入,而且只纠正清楚的错判,不重新裁量尺度。"
    },
    "t-group": {
      alt: "小组赛积分表示意",
      plain: true,
      rects: [{ x1: 8, y1: 20, x2: 92, y2: 50, fill: "ok", op: 0.1, stroke: false }],
      lines: [
        { x1: 8, y1: 20, x2: 92, y2: 20, tone: "line" },
        { x1: 8, y1: 34, x2: 92, y2: 34, tone: "line" },
        { x1: 8, y1: 50, x2: 92, y2: 50, tone: "line" },
        { x1: 8, y1: 66, x2: 92, y2: 66, tone: "line" },
        { x1: 8, y1: 82, x2: 92, y2: 82, tone: "line" }
      ],
      texts: [
        { x: 12, y: 13, s: "球队", size: 5.8, tone: "hint", anchor: "start" },
        { x: 70, y: 13, s: "净胜", size: 5.8, tone: "hint" },
        { x: 88, y: 13, s: "积分", size: 5.8, tone: "hint", anchor: "end" },
        { x: 12, y: 27, s: "A 队", size: 6.4, tone: "ink", anchor: "start" }, { x: 70, y: 27, s: "+5", size: 6.4 }, { x: 88, y: 27, s: "6", size: 6.4, anchor: "end" },
        { x: 12, y: 42, s: "B 队", size: 6.4, tone: "ink", anchor: "start" }, { x: 70, y: 42, s: "+2", size: 6.4 }, { x: 88, y: 42, s: "6", size: 6.4, anchor: "end" },
        { x: 12, y: 58, s: "C 队", size: 6.4, tone: "ink", anchor: "start" }, { x: 70, y: 58, s: "-1", size: 6.4 }, { x: 88, y: 58, s: "3", size: 6.4, anchor: "end" },
        { x: 12, y: 74, s: "D 队", size: 6.4, tone: "ink", anchor: "start" }, { x: 70, y: 74, s: "-6", size: 6.4 }, { x: 88, y: 74, s: "0", size: 6.4, anchor: "end" },
        { x: 50, y: 93, s: "前两名出线 · 同分先比净胜球", size: 6, tone: "hint" }
      ],
      caption: "以世界杯为例:四队单循环,前两名出线。积分相同先比净胜球,再比进球数——所以垃圾时间的第五个球也算数。"
    },
    "t-knockout": {
      alt: "淘汰赛对阵示意",
      plain: true,
      rects: [
        { x1: 4, y1: 12, x2: 24, y2: 26, tone: "line" },
        { x1: 4, y1: 34, x2: 24, y2: 48, tone: "line" },
        { x1: 4, y1: 56, x2: 24, y2: 70, tone: "line" },
        { x1: 4, y1: 78, x2: 24, y2: 92, tone: "line" },
        { x1: 40, y1: 23, x2: 60, y2: 37, tone: "accent" },
        { x1: 40, y1: 67, x2: 60, y2: 81, tone: "accent" },
        { x1: 76, y1: 45, x2: 96, y2: 59, tone: "red" }
      ],
      lines: [
        { x1: 24, y1: 19, x2: 40, y2: 30, tone: "line" }, { x1: 24, y1: 41, x2: 40, y2: 30, tone: "line" },
        { x1: 24, y1: 63, x2: 40, y2: 74, tone: "line" }, { x1: 24, y1: 85, x2: 40, y2: 74, tone: "line" },
        { x1: 60, y1: 30, x2: 76, y2: 52, tone: "line" }, { x1: 60, y1: 74, x2: 76, y2: 52, tone: "line" }
      ],
      texts: [
        { x: 14, y: 19, s: "8 强", size: 5.8, tone: "hint" },
        { x: 14, y: 41, s: "8 强", size: 5.8, tone: "hint" },
        { x: 14, y: 63, s: "8 强", size: 5.8, tone: "hint" },
        { x: 14, y: 85, s: "8 强", size: 5.8, tone: "hint" },
        { x: 50, y: 30, s: "4 强", size: 5.8, tone: "accentInk" },
        { x: 50, y: 74, s: "4 强", size: 5.8, tone: "accentInk" },
        { x: 86, y: 52, s: "决赛", size: 5.8, tone: "red" }
      ],
      caption: "淘汰赛没有积分,只有生死:90 分钟平了打加时,还平就点球。赢了继续,输了回家,所以球队会为一场球准备三套方案。"
    },
    "t-et": {
      alt: "加时赛时间轴示意",
      plain: true,
      rects: [
        { x1: 10, y1: 30, x2: 49, y2: 46, fill: "accent", op: 0.14, tone: "accent" },
        { x1: 51, y1: 30, x2: 90, y2: 46, fill: "accent", op: 0.14, tone: "accent" }
      ],
      lines: [
        { x1: 10, y1: 52, x2: 90, y2: 52, tone: "line", w: 1.6 },
        { x1: 10, y1: 47, x2: 10, y2: 57, tone: "line", w: 1.6 },
        { x1: 50, y1: 47, x2: 50, y2: 57, tone: "line", w: 1.6 },
        { x1: 90, y1: 47, x2: 90, y2: 57, tone: "line", w: 1.6 }
      ],
      texts: [
        { x: 29.5, y: 38, s: "加时上半 15'", size: 6, tone: "accentInk" },
        { x: 70.5, y: 38, s: "加时下半 15'", size: 6, tone: "accentInk" },
        { x: 10, y: 66, s: "90'", size: 6, tone: "hint" },
        { x: 50, y: 66, s: "105'", size: 6, tone: "hint" },
        { x: 90, y: 66, s: "120'", size: 6, tone: "hint" },
        { x: 10, y: 22, s: "常规时间结束", size: 6, tone: "hint", anchor: "start" },
        { x: 50, y: 82, s: "两段之间换边,没有金球", size: 6.2 },
        { x: 50, y: 93, s: "打完还平 → 点球大战", size: 6, tone: "hint" }
      ],
      caption: "加时赛固定 30 分钟,分两段各 15 分钟,中间换边。没有「金球」——不管进几个,都要把 30 分钟走完。"
    },
    "t-xg": {
      alt: "预期进球示意",
      plain: true,
      rects: [{ x1: 34, y1: 12, x2: 66, y2: 24, tone: "line", w: 1.6, rx: 0 }],
      links: [
        { x1: 50, y1: 42, x2: 50, y2: 26 }, { x1: 36, y1: 58, x2: 44, y2: 26 },
        { x1: 66, y1: 54, x2: 58, y2: 26 }, { x1: 26, y1: 74, x2: 40, y2: 26 }
      ],
      dots: [
        { x: 50, y: 42, c: "red", r: 3.4 }, { x: 36, y: 58, c: "red", r: 3.4 },
        { x: 66, y: 54, c: "red", r: 3.4 }, { x: 26, y: 74, c: "red", r: 3.4 }
      ],
      texts: [
        { x: 50, y: 6, s: "同一位置射一千次,大概进几个", size: 5.8, tone: "hint" },
        { x: 42, y: 42, s: "0.32", size: 6, anchor: "end" },
        { x: 28, y: 58, s: "0.17", size: 6, anchor: "end" },
        { x: 74, y: 54, s: "0.08", size: 6, anchor: "start" },
        { x: 18, y: 74, s: "0.03", size: 6, anchor: "end" },
        { x: 50, y: 91, s: "越近、越正面、越无人干扰,值越高", size: 5.8, tone: "hint" }
      ],
      caption: "xG 是把射门位置、角度、方式折成一个概率。单次射门的 xG 是 0.32,不代表这脚一定进,只代表这种球平均十次进三个多。"
    },
    "t-possessionpct": {
      alt: "控球率示意",
      plain: true,
      rects: [
        { x1: 10, y1: 42, x2: 56, y2: 58, fill: "blue", op: 0.8, stroke: false, rx: 3 },
        { x1: 56, y1: 42, x2: 90, y2: 58, fill: "red", op: 0.8, stroke: false, rx: 3 }
      ],
      texts: [
        { x: 33, y: 50, s: "我方 58%", size: 6.4, tone: "#ffffff" },
        { x: 73, y: 50, s: "对手 42%", size: 6.4, tone: "#ffffff" },
        { x: 50, y: 28, s: "控球率 = 球在谁脚下的时间占比", size: 6.2 },
        { x: 50, y: 72, s: "控球多不等于威胁大", size: 6, tone: "hint" },
        { x: 50, y: 86, s: "要看控球在哪个区域、往前推了多少", size: 5.8, tone: "hint" }
      ],
      caption: "控球率只统计时间,不统计位置。后场倒脚也能刷到六成,所以它必须和推进区域、射门数一起看。"
    },
    "t-warmup": {
      alt: "热身心率曲线示意",
      plain: true,
      curves: [{ x1: 10, y1: 82, cx: 44, cy: 78, x2: 88, y2: 28, tone: "red", w: 2 }],
      lines: [{ x1: 12, y1: 44, x2: 88, y2: 44, tone: "accent", dash: true }],
      dots: [{ x: 10, y: 82, c: "red", r: 3.4 }, { x: 88, y: 28, c: "red", r: 3.4 }],
      texts: [
        { x: 14, y: 36, s: "心率 80% 上限", size: 5.8, tone: "accentInk", anchor: "start" },
        { x: 10, y: 92, s: "静息", size: 6, tone: "hint" },
        { x: 88, y: 18, s: "开球", size: 6, tone: "hint" },
        { x: 62, y: 66, s: "由慢到快 · 15~20 分钟", size: 6, tone: "hint" }
      ],
      caption: "热身的目的只有一个:把心率和体温抬到比赛水平。慢跑、动态拉伸、几脚加速,顺序不能倒——静态拉伸放在热身前反而降爆发力。"
    },
    "t-periodization": {
      alt: "周期化负荷曲线示意",
      plain: true,
      rects: [
        { x1: 10, y1: 62, x2: 14, y2: 84, fill: "accent", op: 0.55, stroke: false, rx: 1 },
        { x1: 15.6, y1: 52, x2: 19.6, y2: 84, fill: "accent", op: 0.55, stroke: false, rx: 1 },
        { x1: 21.2, y1: 40, x2: 25.2, y2: 84, fill: "accent", op: 0.55, stroke: false, rx: 1 },
        { x1: 26.8, y1: 32, x2: 30.8, y2: 84, fill: "accent", op: 0.55, stroke: false, rx: 1 },
        { x1: 32.4, y1: 54, x2: 36.4, y2: 84, fill: "accent", op: 0.3, stroke: false, rx: 1 },
        { x1: 38, y1: 46, x2: 42, y2: 84, fill: "accent", op: 0.55, stroke: false, rx: 1 },
        { x1: 43.6, y1: 36, x2: 47.6, y2: 84, fill: "accent", op: 0.55, stroke: false, rx: 1 },
        { x1: 49.2, y1: 26, x2: 53.2, y2: 84, fill: "accent", op: 0.55, stroke: false, rx: 1 },
        { x1: 54.8, y1: 50, x2: 58.8, y2: 84, fill: "accent", op: 0.3, stroke: false, rx: 1 },
        { x1: 60.4, y1: 42, x2: 64.4, y2: 84, fill: "accent", op: 0.55, stroke: false, rx: 1 },
        { x1: 66, y1: 30, x2: 70, y2: 84, fill: "accent", op: 0.55, stroke: false, rx: 1 },
        { x1: 71.6, y1: 20, x2: 75.6, y2: 84, fill: "accent", op: 0.55, stroke: false, rx: 1 },
        { x1: 77.2, y1: 46, x2: 81.2, y2: 84, fill: "accent", op: 0.3, stroke: false, rx: 1 },
        { x1: 82.8, y1: 38, x2: 86.8, y2: 84, fill: "accent", op: 0.55, stroke: false, rx: 1 }
      ],
      lines: [{ x1: 8, y1: 84, x2: 92, y2: 84, tone: "line", w: 1.6 }],
      texts: [
        { x: 22, y: 94, s: "准备期", size: 5.8, tone: "hint" },
        { x: 70, y: 94, s: "比赛期", size: 5.8, tone: "hint" },
        { x: 50, y: 10, s: "练三周 · 减一周,峰值压在关键战", size: 6.2 }
      ],
      caption: "周期化就是把负荷排成波浪:三周往上加,第四周减下来让身体吸收。一直顶在最高点,只会练到崩。"
    },
    "t-core": {
      alt: "核心稳定性示意",
      plain: true,
      rects: [{ x1: 42, y1: 26, x2: 58, y2: 66, fill: "accent", op: 0.14, tone: "accent", rx: 5 }],
      arrows: [
        { x1: 18, y1: 46, x2: 40, y2: 46, color: "var(--ink-hint)" },
        { x1: 82, y1: 46, x2: 60, y2: 46, color: "var(--ink-hint)" }
      ],
      curves: [{ x1: 58, y1: 30, cx: 76, cy: 42, x2: 72, y2: 62, tone: "no", dash: true }],
      marks: [{ x: 74, y: 58, tone: "no", size: 4 }],
      texts: [
        { x: 50, y: 46, s: "躯干", size: 6.4, tone: "accentInk" },
        { x: 18, y: 36, s: "对抗", size: 5.8, tone: "hint" },
        { x: 82, y: 36, s: "对抗", size: 5.8, tone: "hint" },
        { x: 78, y: 72, s: "塌腰", size: 5.8, tone: "no" },
        { x: 50, y: 88, s: "核心 = 抗旋转 · 抗侧屈 · 抗后仰", size: 6, tone: "hint" }
      ],
      caption: "核心不是腹肌好看,是对方从侧面撞过来时躯干不散架。所以核心训练多数是抗旋转、抗侧屈的动作,不是卷腹。"
    },
    "t-recovery": {
      alt: "恢复窗口示意",
      plain: true,
      rects: [{ x1: 30, y1: 22, x2: 56, y2: 88, fill: "accent", op: 0.1, stroke: false }],
      curves: [{ x1: 10, y1: 32, cx: 34, cy: 98, x2: 86, y2: 34, tone: "red", w: 2 }],
      lines: [{ x1: 10, y1: 52, x2: 90, y2: 52, tone: "line", dash: true }],
      texts: [
        { x: 14, y: 24, s: "负荷高峰", size: 5.8, tone: "hint", anchor: "start" },
        { x: 43, y: 30, s: "48h 窗口", size: 5.8, tone: "accentInk" },
        { x: 86, y: 24, s: "回到基线以上", size: 5.8, tone: "hint", anchor: "end" },
        { x: 12, y: 46, s: "基线", size: 5.4, tone: "hint", anchor: "start" },
        { x: 50, y: 96, s: "睡够 · 吃够蛋白 · 别连着上强度", size: 5.8, tone: "hint" }
      ],
      caption: "训练把身体压下去,恢复把它抬得更高一点,这一步才叫变强。48 小时内睡不够、蛋白不够,再练就是往下压。"
    },
    "t-injurytime": {
      alt: "补时构成示意",
      plain: true,
      rects: [
        { x1: 26, y1: 14, x2: 38, y2: 24, fill: "accent", op: 0.5, stroke: false, rx: 2 },
        { x1: 26, y1: 28, x2: 54, y2: 38, fill: "accent", op: 0.5, stroke: false, rx: 2 },
        { x1: 26, y1: 42, x2: 48, y2: 52, fill: "accent", op: 0.5, stroke: false, rx: 2 }
      ],
      lines: [{ x1: 8, y1: 70, x2: 92, y2: 70, tone: "line", w: 1.6 }],
      texts: [
        { x: 8, y: 19, s: "换人", size: 5.8, tone: "hint", anchor: "start" },
        { x: 8, y: 33, s: "伤停", size: 5.8, tone: "hint", anchor: "start" },
        { x: 8, y: 47, s: "VAR", size: 5.8, tone: "hint", anchor: "start" },
        { x: 40, y: 19, s: "+0:40", size: 5.6, tone: "hint", anchor: "start" },
        { x: 56, y: 33, s: "+1:50", size: 5.6, tone: "hint", anchor: "start" },
        { x: 50, y: 47, s: "+1:20", size: 5.6, tone: "hint", anchor: "start" },
        { x: 50, y: 60, s: "逐项累加 → 第四官员举牌", size: 5.8, tone: "hint" },
        { x: 50, y: 80, s: "补时 5 分钟", size: 7.4, tone: "ink" },
        { x: 50, y: 92, s: "补多补少由主裁定,不是固定值", size: 5.6, tone: "hint" }
      ],
      caption: "补时是把中断的时间还回来:换人、伤停、庆祝、VAR、点球准备各算各的,加起来才是那块牌上的数字。"
    },
    "t-distance": {
      alt: "各位置跑动距离对比",
      plain: true,
      rects: [
        { x1: 24, y1: 18, x2: 82, y2: 26, fill: "blue", op: 0.7, stroke: false, rx: 2 },
        { x1: 24, y1: 38, x2: 79, y2: 46, fill: "blue", op: 0.7, stroke: false, rx: 2 },
        { x1: 24, y1: 58, x2: 71, y2: 66, fill: "blue", op: 0.7, stroke: false, rx: 2 },
        { x1: 24, y1: 78, x2: 48, y2: 86, fill: "blue", op: 0.7, stroke: false, rx: 2 }
      ],
      texts: [
        { x: 8, y: 22, s: "中前卫", size: 5.8, tone: "ink", anchor: "start" },
        { x: 8, y: 42, s: "边后卫", size: 5.8, tone: "ink", anchor: "start" },
        { x: 8, y: 62, s: "中后卫", size: 5.8, tone: "ink", anchor: "start" },
        { x: 8, y: 82, s: "门将", size: 5.8, tone: "ink", anchor: "start" },
        { x: 84, y: 22, s: "11.8", size: 5.6, tone: "hint", anchor: "start" },
        { x: 81, y: 42, s: "11.2", size: 5.6, tone: "hint", anchor: "start" },
        { x: 73, y: 62, s: "9.6", size: 5.6, tone: "hint", anchor: "start" },
        { x: 50, y: 82, s: "4.9 km", size: 5.6, tone: "hint", anchor: "start" },
        { x: 50, y: 10, s: "场均跑动(公里)", size: 5.8, tone: "hint" },
        { x: 50, y: 96, s: "跑得多不等于跑得对", size: 5.8, tone: "hint" }
      ],
      caption: "跑动距离只说明量,不说明质。同样是 11 公里,有人是在追球,有人是在补位——要看高强度跑和冲刺次数。"
    },
    "t-xa": {
      alt: "预期助攻示意",
      plain: true,
      rects: [{ x1: 36, y1: 12, x2: 64, y2: 22, tone: "line", w: 1.6, rx: 0 }],
      dots: [
        { x: 16, y: 74, c: "red", l: "传" },
        { x: 52, y: 46, c: "red", l: "接" },
        { x: 80, y: 68, c: "red" }
      ],
      arrows: [
        { x1: 20, y1: 70, x2: 48, y2: 48, color: "var(--away)", dash: true },
        { x1: 55, y1: 43, x2: 58, y2: 24, color: "var(--away)" },
        { x1: 20, y1: 74, x2: 76, y2: 68, color: "var(--away)", dash: true }
      ],
      texts: [
        { x: 50, y: 6, s: "这一脚传出去,队友射门的 xG 就是它的 xA", size: 5.6, tone: "hint" },
        { x: 36, y: 34, s: "xA 0.24", size: 6, tone: "ink" },
        { x: 84, y: 78, s: "xA 0.02", size: 5.6, tone: "hint", anchor: "end" },
        { x: 50, y: 93, s: "看的是传球质量,不是有没有助攻", size: 5.8, tone: "hint" }
      ],
      caption: "xA 是「这脚传球让队友获得了多好的射门机会」。队友射飞了,xA 照样记在这脚传球上——它衡量的是创造,不是结果。"
    },
    "t-derby": {
      alt: "德比示意",
      plain: true,
      rings: [{ x: 50, y: 50, r: 56, tone: "line", dash: true }],
      dots: [{ x: 41, y: 44, c: "blue", l: "A" }, { x: 59, y: 56, c: "red", l: "B" }],
      links: [{ x1: 41, y1: 44, x2: 59, y2: 56, color: "var(--away)" }],
      texts: [
        { x: 50, y: 16, s: "同一座城", size: 6, tone: "hint" },
        { x: 50, y: 80, s: "两队的球迷住在同一片街区", size: 6, tone: "hint" },
        { x: 50, y: 92, s: "所以这场球不为积分,为面子", size: 6.2, tone: "ink" }
      ],
      caption: "德比的强度来自地理,不是实力。同一个城市、同一批球迷、同一份工作,输了要一起上班——这才是它比对阵表更重的原因。"
    },
    "t-tifo": {
      alt: "TIFO 拼图示意",
      plain: true,
      rects: [
        { x1: 12, y1: 22, x2: 88, y2: 68, tone: "line" },
        { x1: 14, y1: 24, x2: 25, y2: 37, fill: "red", op: 0.7, stroke: false, rx: 1 },
        { x1: 26, y1: 24, x2: 37, y2: 37, fill: "red", op: 0.7, stroke: false, rx: 1 },
        { x1: 38, y1: 24, x2: 49, y2: 37, fill: "accent", op: 0.7, stroke: false, rx: 1 },
        { x1: 50, y1: 24, x2: 61, y2: 37, fill: "accent", op: 0.7, stroke: false, rx: 1 },
        { x1: 62, y1: 24, x2: 73, y2: 37, fill: "accent", op: 0.7, stroke: false, rx: 1 },
        { x1: 74, y1: 24, x2: 85, y2: 37, fill: "red", op: 0.7, stroke: false, rx: 1 },
        { x1: 14, y1: 39, x2: 25, y2: 52, fill: "accent", op: 0.7, stroke: false, rx: 1 },
        { x1: 26, y1: 39, x2: 37, y2: 52, fill: "accent", op: 0.7, stroke: false, rx: 1 },
        { x1: 38, y1: 39, x2: 49, y2: 52, fill: "red", op: 0.7, stroke: false, rx: 1 },
        { x1: 50, y1: 39, x2: 61, y2: 52, fill: "red", op: 0.7, stroke: false, rx: 1 },
        { x1: 62, y1: 39, x2: 73, y2: 52, fill: "accent", op: 0.7, stroke: false, rx: 1 },
        { x1: 74, y1: 39, x2: 85, y2: 52, fill: "accent", op: 0.7, stroke: false, rx: 1 },
        { x1: 14, y1: 54, x2: 25, y2: 66, fill: "red", op: 0.7, stroke: false, rx: 1 },
        { x1: 26, y1: 54, x2: 37, y2: 66, fill: "accent", op: 0.7, stroke: false, rx: 1 },
        { x1: 38, y1: 54, x2: 49, y2: 66, fill: "accent", op: 0.7, stroke: false, rx: 1 },
        { x1: 50, y1: 54, x2: 61, y2: 66, fill: "accent", op: 0.7, stroke: false, rx: 1 },
        { x1: 62, y1: 54, x2: 73, y2: 66, fill: "accent", op: 0.7, stroke: false, rx: 1 },
        { x1: 74, y1: 54, x2: 85, y2: 66, fill: "red", op: 0.7, stroke: false, rx: 1 }
      ],
      texts: [
        { x: 50, y: 14, s: "一整片看台举起同一张图", size: 6 },
        { x: 50, y: 76, s: "每人一块颜色卡,举不举由自己", size: 5.8, tone: "hint" },
        { x: 50, y: 88, s: "所以它只能在赛前几秒成立", size: 5.8, tone: "hint" }
      ],
      caption: "TIFO 不是俱乐部的广告,是看台自己组织的:几千人各拿一块色卡,开球前同时举起,几秒就散。散了就再也拍不到第二张。"
    },
    "t-away": {
      alt: "客场球迷示意",
      plain: true,
      rects: [
        { x1: 8, y1: 40, x2: 30, y2: 66, fill: "blue", op: 0.1, tone: "blue" },
        { x1: 70, y1: 40, x2: 92, y2: 66, fill: "red", op: 0.1, tone: "red" },
        { x1: 70, y1: 58, x2: 80, y2: 66, fill: "red", op: 0.45, stroke: false }
      ],
      arrows: [{ x1: 33, y1: 53, x2: 67, y2: 53, color: "var(--ink-hint)", dash: true }],
      dots: [
        { x: 76, y: 62, c: "red", r: 2 }, { x: 78.5, y: 62, c: "red", r: 2 }, { x: 74, y: 62, c: "red", r: 2 }
      ],
      texts: [
        { x: 19, y: 53, s: "主场", size: 6.2, tone: "blue" },
        { x: 81, y: 50, s: "客场", size: 6.2, tone: "red" },
        { x: 50, y: 44, s: "大巴 / 飞机", size: 5.6, tone: "hint" },
        { x: 50, y: 78, s: "客队票只占一小块,通常在角落", size: 6 },
        { x: 50, y: 90, s: "3000 人要喊过 6 万人", size: 6, tone: "ink" }
      ],
      caption: "客场文化就是这一小块:几百到几千张票、位置在角旗附近、要坐几小时车。他们喊不过主场,但要让人听见。"
    },
    "t-homeaway": {
      alt: "主客场制示意",
      plain: true,
      rects: [
        { x1: 8, y1: 28, x2: 34, y2: 48, tone: "blue" },
        { x1: 66, y1: 28, x2: 92, y2: 48, tone: "red" }
      ],
      arrows: [
        { x1: 37, y1: 20, x2: 63, y2: 20, color: "var(--ink-hint)" },
        { x1: 63, y1: 56, x2: 37, y2: 56, color: "var(--ink-hint)" }
      ],
      texts: [
        { x: 21, y: 38, s: "A 队", size: 6.4, tone: "ink" },
        { x: 79, y: 38, s: "B 队", size: 6.4, tone: "ink" },
        { x: 50, y: 12, s: "B 主场", size: 5.8, tone: "hint" },
        { x: 50, y: 64, s: "A 主场", size: 5.8, tone: "hint" },
        { x: 50, y: 78, s: "两回合各在自己主场打一次", size: 6 },
        { x: 50, y: 90, s: "联赛里同样如此,只是分别算积分", size: 5.8, tone: "hint" }
      ],
      caption: "主客场制是把「场地优势」摊平:你在我家打一场,我再去你家打一场。杯赛两回合相加,联赛则各算各的三分。"
    },
    "t-aggregate": {
      alt: "两回合总比分示意",
      plain: true,
      rects: [
        { x1: 40, y1: 14, x2: 72, y2: 30, tone: "line" },
        { x1: 40, y1: 40, x2: 72, y2: 56, tone: "line" }
      ],
      texts: [
        { x: 10, y: 22, s: "首回合", size: 6, tone: "hint", anchor: "start" },
        { x: 10, y: 48, s: "次回合", size: 6, tone: "hint", anchor: "start" },
        { x: 56, y: 22, s: "1 - 0", size: 7, tone: "ink" },
        { x: 56, y: 48, s: "0 - 2", size: 7, tone: "ink" },
        { x: 90, y: 22, s: "客", size: 5.6, tone: "hint" },
        { x: 90, y: 48, s: "主", size: 5.6, tone: "hint" },
        { x: 50, y: 66, s: "两回合相加 → 1 - 2", size: 7.4, tone: "ink" },
        { x: 50, y: 82, s: "总比分平了进加时,不再比客场进球", size: 5.8, tone: "hint" },
        { x: 50, y: 93, s: "加时也平 → 点球", size: 5.8, tone: "hint" }
      ],
      caption: "总比分是两场球加起来算,不是一比一各算一分。所以首回合 1-0 领先的队,次回合输 0-2 一样出局。"
    },
    "t-goaldiff": {
      alt: "净胜球示意",
      plain: true,
      rects: [
        { x1: 6, y1: 18, x2: 94, y2: 32, fill: "ok", op: 0.1, stroke: false },
        { x1: 6, y1: 32, x2: 94, y2: 46, fill: "ok", op: 0.1, stroke: false }
      ],
      lines: [
        { x1: 6, y1: 18, x2: 94, y2: 18, tone: "line" },
        { x1: 6, y1: 32, x2: 94, y2: 32, tone: "line" },
        { x1: 6, y1: 46, x2: 94, y2: 46, tone: "line" },
        { x1: 6, y1: 60, x2: 94, y2: 60, tone: "line" }
      ],
      texts: [
        { x: 10, y: 12, s: "球队", size: 5.6, tone: "hint", anchor: "start" },
        { x: 50, y: 12, s: "进 : 失", size: 5.6, tone: "hint" },
        { x: 88, y: 12, s: "净胜", size: 5.6, tone: "hint", anchor: "end" },
        { x: 10, y: 25, s: "A 队", size: 6.2, tone: "ink", anchor: "start" }, { x: 50, y: 25, s: "8 : 3", size: 6.2 }, { x: 88, y: 25, s: "+5", size: 6.2, tone: "ok", anchor: "end" },
        { x: 10, y: 39, s: "B 队", size: 6.2, tone: "ink", anchor: "start" }, { x: 50, y: 39, s: "5 : 3", size: 6.2 }, { x: 88, y: 39, s: "+2", size: 6.2, tone: "ok", anchor: "end" },
        { x: 10, y: 53, s: "C 队", size: 6.2, tone: "ink", anchor: "start" }, { x: 50, y: 53, s: "4 : 5", size: 6.2 }, { x: 88, y: 53, s: "-1", size: 6.2, tone: "no", anchor: "end" },
        { x: 50, y: 72, s: "三队同积 6 分 → 比净胜球", size: 6, tone: "hint" },
        { x: 50, y: 86, s: "净胜球相同,再比进球数", size: 5.8, tone: "hint" }
      ],
      caption: "净胜球 = 进球减失球,它把「赢多少」也算进去。同样拿三分,5-0 赢是 +5、1-0 赢是 +1,排名可能就差这一下。"
    },
    "t-awaygoals": {
      alt: "客场进球规则的历史",
      plain: true,
      rects: [
        { x1: 10, y1: 18, x2: 46, y2: 34, tone: "line" },
        { x1: 54, y1: 18, x2: 90, y2: 34, tone: "line" }
      ],
      texts: [
        { x: 28, y: 12, s: "首回合(客)", size: 5.6, tone: "hint" },
        { x: 72, y: 12, s: "次回合(主)", size: 5.6, tone: "hint" },
        { x: 28, y: 26, s: "1 - 1", size: 6.8, tone: "ink" },
        { x: 72, y: 26, s: "0 - 0", size: 6.8, tone: "ink" },
        { x: 50, y: 46, s: "总分 1-1 → 客场进球多的一方晋级", size: 6, tone: "ink" },
        { x: 22, y: 68, s: "2021/22 起取消", size: 6.4, tone: "no", anchor: "start" },
        { x: 50, y: 82, s: "总分平了直接进加时,不再数客场进球", size: 5.8, tone: "hint" }
      ],
      marks: [{ x: 12, y: 68, tone: "no", size: 4 }],
      caption: "客场进球规则曾经让「客场 1-1」比「主场 0-0」值钱。2021 年起欧战取消:两回合打平就加时,加时再平点球。"
    },
    "t-refsignal": {
      alt: "裁判手势示意",
      plain: true,
      dots: [
        { x: 18, y: 26, c: "hint", r: 5 }, { x: 50, y: 26, c: "hint", r: 5 }, { x: 82, y: 26, c: "hint", r: 5 }
      ],
      lines: [
        { x1: 18, y1: 31, x2: 18, y2: 10, tone: "ink", w: 2.4 },
        { x1: 18, y1: 34, x2: 18, y2: 44, tone: "ink", w: 2.8 },
        { x1: 50, y1: 31, x2: 65, y2: 26, tone: "ink", w: 2.4 },
        { x1: 50, y1: 34, x2: 50, y2: 44, tone: "ink", w: 2.8 },
        { x1: 82, y1: 31, x2: 70, y2: 18, tone: "ink", w: 2.2 },
        { x1: 82, y1: 31, x2: 94, y2: 18, tone: "ink", w: 2.2 },
        { x1: 82, y1: 34, x2: 82, y2: 44, tone: "ink", w: 2.8 }
      ],
      texts: [
        { x: 18, y: 54, s: "间接任意球", size: 5.6, tone: "ink" },
        { x: 50, y: 54, s: "直接任意球", size: 5.6, tone: "ink" },
        { x: 82, y: 54, s: "有利原则", size: 5.6, tone: "ink" },
        { x: 18, y: 64, s: "手臂竖直向上", size: 5.2, tone: "hint" },
        { x: 50, y: 64, s: "手臂前平举略上抬", size: 5.0, tone: "hint" },
        { x: 82, y: 64, s: "双臂向前伸出", size: 5.2, tone: "hint" },
        { x: 50, y: 82, s: "哨声之后,手势就是球场上最通用的一句话", size: 5.4, tone: "hint" },
        { x: 50, y: 92, s: "球员、教练、看台都靠它读懂判罚", size: 5.4, tone: "hint" }
      ],
      caption: "手势不是做给记录台看的,它首先是给场上球员的即时通知。看懂它,你就能在哨响的同一秒知道下一步是任意球、角球还是继续比赛。"
    },
    "t-conversion": {
      alt: "射门转化率示意",
      plain: true,
      dots: [
        { x: 16, y: 26, c: "red", r: 3.2 }, { x: 26, y: 26, c: "red", r: 3.2 }, { x: 36, y: 26, c: "red", r: 3.2 },
        { x: 46, y: 26, c: "red", r: 3.2 }, { x: 56, y: 26, c: "red", r: 3.2 }, { x: 66, y: 26, c: "red", r: 3.2 },
        { x: 76, y: 26, c: "red", r: 3.2 },
        { x: 16, y: 42, c: "red", r: 3.2 }, { x: 26, y: 42, c: "red", r: 3.2 }, { x: 36, y: 42, c: "red", r: 3.2 },
        { x: 46, y: 42, c: "red", r: 3.2 }, { x: 56, y: 42, c: "red", r: 3.2 }, { x: 66, y: 42, c: "red", r: 3.2 },
        { x: 76, y: 42, c: "red", r: 3.2 }
      ],
      marks: [{ x: 16, y: 26, kind: "ok", size: 4 }, { x: 46, y: 42, kind: "ok", size: 4 }],
      texts: [
        { x: 50, y: 10, s: "转化率 = 进球 ÷ 射门", size: 6 },
        { x: 50, y: 60, s: "14 脚射门 · 2 个进球 = 14%", size: 6.4, tone: "ink" },
        { x: 50, y: 76, s: "样本小的时候,一场 3 球说明不了什么", size: 5.8, tone: "hint" },
        { x: 50, y: 88, s: "要连着十几场看才有意义", size: 5.8, tone: "hint" }
      ],
      caption: "转化率是进球除以射门。它波动极大:同一个前锋可能这周 5 脚进 3 个、下周 5 脚进 0 个,所以短样本的转化率别当结论。"
    },
    "t-corner": {
      alt: "角球站位示意",
      dots: [
        { x: 96, y: 96, t: "a", r: 4 },
        { x: 82, y: 46, t: "a" }, { x: 80, y: 60, t: "a" }, { x: 84, y: 72, t: "a" },
        { x: 90, y: 52, t: "h" }, { x: 88, y: 68, t: "h" },
        { x: 96, y: 50, t: "h", l: "GK" }
      ],
      curves: [{ x1: 94, y1: 94, cx: 92, cy: 72, x2: 85, y2: 64, tone: "red" }],
      texts: [{ x: 72, y: 96, s: "角球区", size: 5.4, tone: "hint" }],
      caption: "球放在角旗旁那个半径 1 米的四分之一圆里,开出的弧线找前点或后点。角球不判越位,所以前锋可以贴着门将站。"
    },
    "t-throwin": {
      alt: "界外球示意",
      dots: [
        { x: 46, y: 96, t: "a", r: 4.5 },
        { x: 38, y: 72, t: "a" }, { x: 60, y: 70, t: "a" },
        { x: 50, y: 56, t: "h" }
      ],
      arrows: [{ x1: 46, y1: 94, x2: 39, y2: 74, color: "var(--away)" }],
      links: [{ x1: 46, y1: 94, x2: 59, y2: 72 }],
      texts: [{ x: 26, y: 88, s: "双脚不离地", size: 5.4, tone: "hint" }],
      caption: "双手从头后经头顶把球掷出,双脚必须有一部分踩在边线上或边线外的地面上。掷出瞬间不判越位,所以边路快发往往能直接打身后。"
    },
    "t-goalkick": {
      alt: "球门球示意",
      dots: [
        { x: 7, y: 50, t: "h", l: "GK" },
        { x: 62, y: 28, t: "a", l: "接" },
        { x: 42, y: 18, t: "h" }, { x: 42, y: 38, t: "h" }, { x: 42, y: 58, t: "h" }, { x: 42, y: 78, t: "h" }
      ],
      curves: [{ x1: 10, y1: 52, cx: 34, cy: 20, x2: 58, y2: 26, tone: "red" }],
      caption: "门将把球摆在球门区里开球,对手必须全部退出罚球区。球被踢出并明显移动就算活球,不用再等它离开罚球区——这是 2019/20 之后的变化。"
    },
    "t-kickoff": {
      alt: "开球站位示意",
      dots: [
        { x: 48, y: 52, t: "a" }, { x: 52, y: 47, t: "a" },
        { x: 68, y: 24, t: "h" }, { x: 68, y: 76, t: "h" }
      ],
      arrows: [{ x1: 48, y1: 52, x2: 34, y2: 60, color: "var(--away)", dash: true }],
      texts: [{ x: 50, y: 88, s: "对手须退出中圈", size: 5.4, tone: "hint" }],
      caption: "开球不要求向前踢,回传是最常见的做法。对手必须退到中圈外,球被踢动比赛就算开始。"
    },
    "t-dropball": {
      alt: "坠球示意",
      dots: [
        { x: 50, y: 50, t: "h", c: "var(--ink)", l: "裁", r: 5 },
        { x: 40, y: 36, t: "a" }, { x: 60, y: 64, t: "h" }
      ],
      rings: [{ x: 50, y: 50, r: 26, tone: "accent", dash: true }],
      texts: [{ x: 50, y: 26, s: "4 m 内不许站人", size: 5.4, tone: "accentInk" }],
      caption: "裁判单手持球、手臂下垂把球松开,坠给拥有或本会获得控球权一方的一名球员(判断不出才给最后触球方)。其余人必须退到 4 米外——两队围着裁判争顶的画面已经取消了。"
    },
    "t-setpiece": {
      alt: "定位球的五种形式",
      plain: true,
      rects: [
        { x1: 4, y1: 42, x2: 22, y2: 62, tone: "accent" },
        { x1: 24, y1: 42, x2: 42, y2: 62, tone: "accent" },
        { x1: 44, y1: 42, x2: 62, y2: 62, tone: "accent" },
        { x1: 64, y1: 42, x2: 82, y2: 62, tone: "accent" },
        { x1: 84, y1: 42, x2: 100, y2: 62, tone: "accent" }
      ],
      texts: [
        { x: 50, y: 22, s: "比赛停下来,球摆在固定位置再开", size: 6.2 },
        { x: 13, y: 52, s: "任意球", size: 5.6, tone: "accentInk" },
        { x: 33, y: 52, s: "角球", size: 5.6, tone: "accentInk" },
        { x: 53, y: 52, s: "球门球", size: 5.2, tone: "accentInk" },
        { x: 73, y: 52, s: "点球", size: 5.6, tone: "accentInk" },
        { x: 92, y: 52, s: "界外球", size: 5.2, tone: "accentInk" },
        { x: 50, y: 76, s: "强队会专门排练:人墙、前点后点、第二落点", size: 5.8, tone: "hint" },
        { x: 50, y: 90, s: "职业比赛约三成进球来自定位球", size: 5.8, tone: "hint" }
      ],
      caption: "定位球是一整类:凡是死球后按规定位置开出的球都算。它也是全场唯一没人逼抢的出球机会,所以值得单独排练。"
    },
    "t-longball": {
      alt: "长传越过压迫线示意",
      dots: [
        { x: 7, y: 50, t: "h", l: "GK" },
        { x: 66, y: 24, t: "a", l: "锋" },
        { x: 40, y: 20, t: "h" }, { x: 40, y: 40, t: "h" }, { x: 40, y: 60, t: "h" }, { x: 40, y: 80, t: "h" }
      ],
      curves: [{ x1: 10, y1: 52, cx: 34, cy: 4, x2: 62, y2: 22, tone: "red" }],
      texts: [{ x: 26, y: 92, s: "越过压迫线", size: 5.6, tone: "hint" }],
      caption: "对方把防线压到中线附近时,短传每一下都在自己半场冒险。一脚长传越过整条压迫线,让锋线去追落点,风险反而更低。"
    },
    "t-beatoffside": {
      alt: "反越位跑位示意",
      dots: [
        { x: 26, y: 70, t: "a" },
        { x: 52, y: 62, t: "a" },
        { x: 55, y: 20, t: "h" }, { x: 55, y: 38, t: "h" }, { x: 55, y: 56, t: "h" }, { x: 55, y: 74, t: "h" },
        { x: 92, y: 50, t: "h", l: "GK" }
      ],
      arrows: [{ x1: 53, y1: 60, x2: 74, y2: 50, color: "var(--away)" }],
      links: [{ x1: 28, y1: 68, x2: 60, y2: 56 }],
      vlines: [{ x: 55, label: "防守线" }],
      texts: [{ x: 38, y: 86, s: "出脚瞬间仍在线后", size: 5.6, tone: "hint" }],
      caption: "传球出脚的那一刻,前插的人还在防守线后面;球出去之后他才加速。早半步是越位,晚半步就是单刀。"
    },
    "t-block": {
      alt: "封堵示意",
      dots: [
        { x: 58, y: 54, t: "a" },
        { x: 74, y: 52, t: "h" },
        { x: 96, y: 50, t: "h", l: "GK" }
      ],
      arrows: [
        { x1: 60, y1: 54, x2: 72, y2: 52, color: "var(--away)" },
        { x1: 76, y1: 54, x2: 84, y2: 74, color: "var(--home)", dash: true }
      ],
      texts: [{ x: 74, y: 38, s: "封堵点", size: 5.6, tone: "hint" }],
      caption: "封堵是站着把身体横到球路上,人还立着,球漏了能立刻二次反应。倒地伸脚去够球是铲球,失败就是空门。"
    },
    "t-clearance": {
      alt: "解围方向示意",
      dots: [
        { x: 12, y: 60, t: "h" },
        { x: 24, y: 52, t: "a" },
        { x: 6, y: 50, t: "h", l: "GK" }
      ],
      arrows: [{ x1: 13, y1: 60, x2: 22, y2: 94, color: "var(--home)" }],
      texts: [
        { x: 40, y: 92, s: "踢向边线", size: 5.6, tone: "hint" },
        { x: 40, y: 44, s: "中路最危险", size: 5.4, tone: "no" }
      ],
      caption: "解围不是越远越好,是越偏越好:踢向边线最多送一个界外球,踢回中路等于把球还给对手,还可能直接送出一脚射门。"
    },
    "t-transition": {
      alt: "丢球后反抢示意",
      dots: [
        { x: 50, y: 50, t: "a", l: "球" },
        { x: 36, y: 32, t: "h" }, { x: 66, y: 36, t: "h" }, { x: 44, y: 70, t: "h" }
      ],
      arrows: [
        { x1: 38, y1: 34, x2: 48, y2: 48, color: "var(--home)" },
        { x1: 64, y1: 38, x2: 52, y2: 48, color: "var(--home)" },
        { x1: 45, y1: 68, x2: 49, y2: 54, color: "var(--home)" }
      ],
      curves: [{ x1: 54, y1: 48, cx: 70, cy: 56, x2: 84, y2: 34, tone: "red", dash: true }],
      texts: [
        { x: 50, y: 22, s: "丢球后 3 秒", size: 6, tone: "ink" },
        { x: 76, y: 56, s: "抢下即向前", size: 5.4, tone: "hint" }
      ],
      caption: "丢球瞬间对手的阵型也还没展开,是最容易抢回来的几秒。三个人围上去,抢不下再整体退回——这就是攻防转换的前一半。"
    }
  };

  function figureForTerm(id) {
    const f = formationForTerm(id);
    /* 阵型:静态站位 + 攻防演示。阵型描述在「展开解释」里已经讲过,这里不再重复一遍 */
    if (f) return '<div class="figure-box">' + formationDemo(f) + "</div>";
    const spec = FIGURES[id];
    if (!spec) return "";
    return '<div class="figure-box">' + figureSvg(spec) +
      '<p class="figure-cap">' + esc(spec.caption) + "</p></div>";
  }

  /* ---------- 阵型攻防演示:点按钮在同一块球场上跑一段动画 ---------- */

  /* 演示里对手的起始位置:一套 4-4-2,压过中线往我方球门打 */
  const DEMO_OPP = [
    { x: 84, y: 86 }, { x: 84, y: 62 }, { x: 84, y: 38 }, { x: 84, y: 14 },
    { x: 75, y: 78 }, { x: 75, y: 56 }, { x: 75, y: 44 }, { x: 75, y: 22 },
    { x: 66, y: 56 }, { x: 66, y: 44 }
  ];

  /* 每个阵型一段说明:动起来之后看什么 */
  const DEMO_NOTE = {
    "f-442": {
      atk: "两名前锋一前一后拉开层次,边前卫下底,中场两人轮流前顶。推进靠两条线的整体平移,不靠个人突破。",
      def: "两条四人线平行后撤,前锋只封中路出球,边路故意放给对手传中。"
    },
    "f-433": {
      atk: "单后腰留在中路做支点,两名中场前插肋部,边锋拉到底线附近,中锋压住两名中卫。",
      def: "前场三人先封中路,中场三人回收成一条线,边后卫内收保护禁区。"
    },
    "f-4231": {
      atk: "双后腰一攻一守,前腰在中锋身后接球,两名边锋内切射门。推进从中路渗透开始。",
      def: "双后腰守住禁区弧顶,前腰回撤成第三层,边锋一路回追到边后卫身前。"
    },
    "f-352": {
      atk: "两名翼卫一路压到对方底线,三名中场形成三角,两名前锋一人回撤一人插身后。",
      def: "翼卫退回成五后卫,三名中场收窄保护禁区弧顶。"
    },
    "f-4141": {
      atk: "单后腰留下保护,四名中场整体推过中线,单前锋回撤做球再反插。",
      def: "四名中场退成一条线,单前锋去封对方后腰,整个阵型压成两条紧凑的线。"
    },
    "f-442d": {
      atk: "前腰在两名前锋之间拿球,两名边中场拉开宽度,后腰单独留在后面保护。",
      def: "菱形中场容易被边路绕过:退防时前腰回到中路,两名边中场收到禁区两侧。"
    },
    "f-343": {
      atk: "两名边锋压住对方边后卫,翼卫从身后套上形成边路二打一,三名前锋全部内收。",
      def: "两名边锋回撤成五中场,三中卫拉开覆盖整个禁区宽度。"
    },
    "f-532": {
      atk: "两名翼卫前插提供宽度,两名前锋一个做球一个插身后,中场只留一人拖后。",
      def: "五后卫保持横向紧凑,三名中场封住禁区弧顶,主动放弃边路传中。"
    }
  };

  function demoBallAt(p) {
    return { x: Math.min(97, p.x + 4), y: Math.min(97, p.y + 5) };
  }

  /* 退防的终点:把 10 名非门将按原有前后层次吸附到几条竖线上,
   * 这样后卫线与中场线不会挤在一起,球场上能看出「两条线」。 */
  function demoSnap(players, gk) {
    const out = players.map(function (p) { return { x: p.x, y: p.y }; });
    const idxs = players.map(function (p, i) { return i; }).filter(function (i) { return i !== gk; });
    if (!idxs.length) return out;
    const sorted = idxs.slice().sort(function (a, b) { return players[a].x - players[b].x; });
    const lines = [];
    let cur = [sorted[0]];
    for (let i = 1; i < sorted.length; i++) {
      if (players[sorted[i]].x - players[sorted[i - 1]].x > 8) {
        lines.push(cur);
        cur = [];
      }
      cur.push(sorted[i]);
    }
    lines.push(cur);
    const targets = [19, 32, 45, 58];
    lines.forEach(function (line, li) {
      const tx = targets[Math.min(li, targets.length - 1)];
      line.forEach(function (k) {
        out[k].x = tx;
        out[k].y = 50 + (players[k].y - 50) * 0.84;
      });
    });
    return out;
  }

  function demoLerp(from, to, t) {
    return from.map(function (p, i) {
      return { x: p.x + (to[i].x - p.x) * t, y: p.y + (to[i].y - p.y) * t };
    });
  }

  /* 生成动画帧:每帧是一整套 11 个坐标 + 球的位置 + 一句说明。
   * 起点全部来自阵型模板,所以每个阵型的动作路线都不一样。 */
  function demoFrames(f, mode) {
    const slots = f.slots;
    const gk = slots.findIndex(function (s) { return s.pos === "GK"; });
    const idxs = slots.map(function (s, i) { return i; }).filter(function (i) { return i !== gk; });
    const byX = idxs.slice().sort(function (a, b) { return slots[a].x - slots[b].x; });
    const base = slots.map(function (s) { return { x: s.x, y: s.y }; });
    const baseOpp = DEMO_OPP.map(function (p) { return { x: p.x, y: p.y }; });
    const frames = [];

    function push(pos, opp, ball, text, dur) {
      frames.push({ pos: pos, opp: opp, ball: ball, text: text, dur: dur || 0 });
    }
    function clamp(p) {
      return { x: Math.max(3, Math.min(96, p.x)), y: Math.max(5, Math.min(95, p.y)) };
    }

    if (mode === "atk") {
      const start = base.map(function (p) { return { x: p.x, y: p.y }; });
      push(start, baseOpp, demoBallAt(slots[byX[0]]), "站位 · 后场控球", 0);

      /* 一、后场出球:后卫线拉开宽度,球交给中场 */
      const p1 = base.map(function (p) { return { x: p.x, y: p.y }; });
      byX.slice(0, 4).forEach(function (k) {
        p1[k].x += 4;
        p1[k].y = 50 + (p1[k].y - 50) * 1.08;
      });
      const mid = byX[Math.min(4, byX.length - 1)];
      push(p1.map(clamp), baseOpp, demoBallAt(p1[mid]), "后场出球 · 后卫拉开", 1200);

      /* 二、中场推进:中场往前顶,后卫线只跟半步,不留身后空当 */
      const p2 = p1.map(function (p, i) {
        if (i === gk) return { x: p.x, y: p.y };
        if (p.x >= 58) return { x: p.x + (100 - p.x) * 0.18, y: p.y };
        if (p.x >= 30) return { x: p.x + (100 - p.x) * 0.14, y: p.y };
        return { x: p.x + 2, y: p.y };
      });
      push(p2.map(clamp), baseOpp, demoBallAt(p2[mid]), "中场推进 · 中场线前顶", 1200);

      /* 三、边路拉开:边路球员向外拉,球转移到弱侧 */
      const wide = idxs.filter(function (k) { return Math.abs(slots[k].y - 50) > 26; });
      const p3 = p2.map(function (p) { return { x: p.x, y: p.y }; });
      wide.forEach(function (k) {
        p3[k].x += (100 - p3[k].x) * 0.1;
        p3[k].y = 50 + (p3[k].y - 50) * 1.07;
      });
      const target = wide.length ? wide.sort(function (a, b) { return p3[b].x - p3[a].x; })[0] : byX[byX.length - 1];
      push(p3.map(clamp), baseOpp, demoBallAt(p3[target]), "边路拉开 · 球转移到弱侧", 1300);

      /* 四、禁区终结:锋线插进禁区,中场跟到弧顶,后卫线不再跟 */
      const p4 = p3.map(function (p, i) {
        if (i === gk) return { x: p.x, y: p.y };
        if (p.x > 56) {
          return { x: p.x + (100 - p.x) * 0.5, y: 50 + (p.y - 50) * 0.72 };
        }
        if (p.x >= 40) return { x: p.x + 5, y: p.y };
        return { x: p.x, y: p.y };
      });
      const fin = idxs.slice().sort(function (a, b) { return p4[b].x - p4[a].x; })[0];
      push(p4.map(clamp), baseOpp, demoBallAt(p4[fin]), "禁区终结 · 抢前点", 1300);
      return frames;
    }

    /* 防守:对手从右向左推进,我方逐步回收 */
    push(base, baseOpp, { x: 70, y: 46 }, "站位 · 对手控球", 0);

    const ball0 = { x: 70, y: 46 };
    const near = idxs
      .slice()
      .sort(function (a, b) {
        const da = Math.pow(slots[a].x - ball0.x, 2) + Math.pow(slots[a].y - ball0.y, 2);
        const db = Math.pow(slots[b].x - ball0.x, 2) + Math.pow(slots[b].y - ball0.y, 2);
        return da - db;
      })
      .slice(0, 3);
    const p1 = base.map(function (p) { return { x: p.x, y: p.y }; });
    near.forEach(function (k) {
      p1[k].x += 6;
      p1[k].y += (ball0.y - p1[k].y) * 0.25;
    });
    const opp1 = baseOpp.map(function (p) { return { x: p.x - 1, y: p.y }; });
    push(p1.map(clamp), opp1, { x: 66, y: 48 }, "就地延缓 · 最近的三人上抢", 1100);

    const packed = demoSnap(base, gk);
    const p2 = demoLerp(p1, packed, 0.55);
    const opp2 = opp1.map(function (p) { return { x: p.x - 6, y: p.y }; });
    push(p2.map(clamp), opp2, { x: 58, y: 52 }, "全队回收 · 两层一起退", 1200);

    const p3 = packed.map(function (p) { return { x: p.x, y: p.y }; });
    const opp3 = opp2.map(function (p) { return { x: p.x - 5, y: p.y }; });
    push(p3.map(clamp), opp3, { x: 52, y: 56 }, "落位成型 · 中路不留缝", 1200);
    return frames;
  }

  /* 演示的起始站位:模板原样 + 球放在最靠后的非门将球员脚下。
     跑动画、恢复站位都要用它,计算方式只留一份 */
  function demoStart(f) {
    const gk = f.slots.findIndex(function (s) { return s.pos === "GK"; });
    const deepest = f.slots
      .map(function (s, i) { return { s: s, i: i }; })
      .filter(function (o) { return o.i !== gk; })
      .sort(function (a, b) { return a.s.x - b.s.x; })[0];
    return {
      pos: f.slots.map(function (s) { return { x: s.x, y: s.y }; }),
      ball: deepest ? demoBallAt(deepest.s) : { x: 20, y: 50 }
    };
  }

  const DEMO_HINT = "点按钮,看这套阵型怎么往前推、怎么往回收";

  function formationDemo(f) {
    const start = demoStart(f);
    const ball0 = start.ball;

    const dots = f.slots
      .map(function (s, i) {
        return '<g class="dd" data-i="' + i + '" transform="translate(' + n(figX(s.x)) + "," + n(figY(s.y)) + ')">' +
          '<circle r="6.6" fill="var(--home)" fill-opacity="0.92" />' +
          '<text y="0.4" text-anchor="middle" dominant-baseline="central" font-size="6.2" font-weight="700" fill="#fff">' +
          esc((s.pos || "").slice(0, 3)) + "</text></g>";
      })
      .join("");

    const opp = DEMO_OPP.map(function (p) {
      return '<g class="dd" transform="translate(' + n(figX(p.x)) + "," + n(figY(p.y)) + ')">' +
        '<circle r="6" fill="var(--away)" fill-opacity="0.85" /></g>';
    }).join("");

    return (
      '<div class="demo" data-f="' + f.id + '">' +
      '<svg class="figure demo-svg" viewBox="0 0 ' + FIG_W + " " + FIG_H + '" role="img" aria-label="' + esc(f.name) + ' 进攻与防守跑位演示">' +
      figPitchBase() +
      '<g class="demo-opp" style="display:none">' + opp + "</g>" +
      '<g class="demo-dots">' + dots + "</g>" +
      '<circle class="demo-ball" r="3.6" fill="#fff" stroke="var(--ink)" stroke-width="1.1" cx="' + n(figX(ball0.x)) + '" cy="' + n(figY(ball0.y)) + '" />' +
      "</svg>" +
      '<div class="demo-bar">' +
      '<button class="chip" data-mode="atk">进攻模拟</button>' +
      '<button class="chip" data-mode="def">防守模拟</button>' +
      '<button class="chip demo-reset" data-demo-reset="1">恢复站位</button>' +
      '<span class="demo-state">站位</span>' +
      "</div>" +
      '<p class="demo-note">' + DEMO_HINT + "</p>" +
      "</div>"
    );
  }

  /* 动画状态:同一时间只跑一个,离开页面就停。
   * 用 setTimeout 而不是 requestAnimationFrame:后台标签页、无头环境里 rAF 可能不产帧,
   * 这里只是插值几个点,16ms 的定时器足够,而且行为可预期。 */
  let demoTimer = 0;

  function stopDemo() {
    if (demoTimer) clearTimeout(demoTimer);
    demoTimer = 0;
  }

  function bindDemos() {
    Array.prototype.forEach.call(document.querySelectorAll(".demo"), function (root) {
      const f = D.formations.find(function (x) { return x.id === root.dataset.f; });
      if (!f) return;
      Array.prototype.forEach.call(root.querySelectorAll("[data-mode]"), function (btn) {
        btn.addEventListener("click", function () {
          Array.prototype.forEach.call(root.querySelectorAll("[data-mode]"), function (b) {
            b.classList.remove("is-on");
          });
          btn.classList.add("is-on");
          playDemo(root, f, btn.dataset.mode);
        });
      });
      const rb = root.querySelector("[data-demo-reset]");
      if (rb) rb.addEventListener("click", function () { resetDemo(root, f); });
    });
  }

  /* 恢复原阵容:停在半路或已经演完都能一键回到模板站位,对手层一起收起 */
  function resetDemo(root, f) {
    stopDemo();
    const svg = root.querySelector(".demo-svg");
    const stateEl = root.querySelector(".demo-state");
    const noteEl = root.querySelector(".demo-note");
    const ballEl = root.querySelector(".demo-ball");
    if (!svg || !stateEl || !ballEl) return;

    Array.prototype.forEach.call(root.querySelectorAll("[data-mode]"), function (b) {
      b.classList.remove("is-on");
    });
    const oppG = svg.querySelector(".demo-opp");
    if (oppG) oppG.style.display = "none";

    const start = demoStart(f);
    Array.prototype.forEach.call(svg.querySelectorAll(".demo-dots .dd"), function (g, k) {
      const p = start.pos[k];
      if (!p) return;
      g.setAttribute("transform", "translate(" + n(figX(p.x)) + "," + n(figY(p.y)) + ")");
    });
    ballEl.setAttribute("cx", n(figX(start.ball.x)));
    ballEl.setAttribute("cy", n(figY(start.ball.y)));
    stateEl.textContent = "站位";
    if (noteEl) noteEl.textContent = DEMO_HINT;
  }

  function playDemo(root, f, mode) {
    stopDemo();
    const svg = root.querySelector(".demo-svg");
    const stateEl = root.querySelector(".demo-state");
    const noteEl = root.querySelector(".demo-note");
    const ballEl = root.querySelector(".demo-ball");
    if (!svg || !stateEl || !ballEl) return;

    const oppG = svg.querySelector(".demo-opp");
    if (oppG) oppG.style.display = mode === "def" ? "" : "none";
    const note = DEMO_NOTE[f.id] && DEMO_NOTE[f.id][mode];
    if (note && noteEl) noteEl.textContent = (mode === "atk" ? "进攻时:" : "防守时:") + note;

    const frames = demoFrames(f, mode);
    const dots = Array.prototype.slice.call(svg.querySelectorAll(".demo-dots .dd"));
    const oppDots = Array.prototype.slice.call(svg.querySelectorAll(".demo-opp .dd"));
    const reduce = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    /* 起点固定回模板站位,保证每次点都是从「阵型原样」开始 */
    const start = demoStart(f);
    const startPos = start.pos;
    const startOpp = DEMO_OPP.map(function (p) { return { x: p.x, y: p.y }; });
    const startBall = start.ball;

    let cur = startPos;
    let curOpp = startOpp;
    let curBall = startBall;

    function apply() {
      dots.forEach(function (g, k) {
        g.setAttribute("transform", "translate(" + n(figX(cur[k].x)) + "," + n(figY(cur[k].y)) + ")");
      });
      oppDots.forEach(function (g, k) {
        if (!curOpp[k]) return;
        g.setAttribute("transform", "translate(" + n(figX(curOpp[k].x)) + "," + n(figY(curOpp[k].y)) + ")");
      });
      ballEl.setAttribute("cx", n(figX(curBall.x)));
      ballEl.setAttribute("cy", n(figY(curBall.y)));
    }

    /* 起点立即生效:上一次动画停在半路,这里直接归位 */
    apply();

    const total = frames.length;
    let idx = 0;
    let t0 = 0;
    let painted = -1;

    function ease(t) {
      return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
    }

    function tick() {
      const now = performance.now();
      if (!t0) t0 = now;
      const fr = frames[idx];
      const prev = idx === 0
        ? { pos: startPos, opp: startOpp, ball: startBall }
        : frames[idx - 1];
      if (painted !== idx) {
        painted = idx;
        stateEl.textContent = fr.text;
      }
      const dur = reduce ? 0 : fr.dur;
      const t = dur ? Math.min(1, (now - t0) / dur) : 1;
      const e = ease(t);
      cur = fr.pos.map(function (p, k) {
        const q = prev.pos[k];
        return { x: q.x + (p.x - q.x) * e, y: q.y + (p.y - q.y) * e };
      });
      curOpp = fr.opp.map(function (p, k) {
        const q = prev.opp[k] || p;
        return { x: q.x + (p.x - q.x) * e, y: q.y + (p.y - q.y) * e };
      });
      curBall = {
        x: prev.ball.x + (fr.ball.x - prev.ball.x) * e,
        y: prev.ball.y + (fr.ball.y - prev.ball.y) * e
      };
      apply();

      if (t >= 1) {
        if (idx === total - 1) {
          stateEl.textContent = fr.text + " · 演示结束";
          demoTimer = 0;
          return;
        }
        idx++;
        t0 = now;
      }
      demoTimer = setTimeout(tick, 16);
    }

    demoTimer = setTimeout(tick, 16);
  }


  /* ---------- 战术板 ---------- */

  const PITCH_W = 1050;
  const PITCH_H = 680;
  let board = null;
  /* 当前选中的球员 {team,i},拖动结束或单击圆点时设置,编辑面板跟着它走 */
  let sel = null;
  /* 上一次渲染编辑面板时选中的是谁。换人时必须强制刷新输入框,否则会残留上一个人的名字 */
  let selKey = "";

  function defaultBoard(formationId) {
    const f = D.formations.find((x) => x.id === formationId) || D.formations[0];
    return {
      formation: f.id,
      home: f.slots.map((s) => ({ ...s })),
      away: null,
      awayFormation: "f-442",
      awayShift: 0,
      awayLink: false,
      lineX: null
    };
  }

  /* 从本地存储读回来的数据必须逐项校验:版本变动、手工改坏、坐标越界都要挡掉,不能直接塞进渲染 */
  function cleanPlayer(p) {
    if (!p || typeof p.pos !== "string") return null;
    const x = Number(p.x);
    const y = Number(p.y);
    if (!isFinite(x) || !isFinite(y)) return null;
    const out = {
      pos: p.pos.slice(0, 6),
      x: Math.min(99, Math.max(1, x)),
      y: Math.min(99, Math.max(1, y))
    };
    if (typeof p.name === "string" && p.name.trim()) out.name = p.name.trim().slice(0, 8);
    return out;
  }

  function readBoard(raw) {
    if (!raw || typeof raw !== "object") return null;
    if (!Array.isArray(raw.home) || raw.home.length !== 11) return null;
    if (!D.formations.some((f) => f.id === raw.formation)) return null;
    const home = raw.home.map(cleanPlayer);
    if (home.some((p) => !p)) return null;
    let away = null;
    if (Array.isArray(raw.away) && raw.away.length === 11) {
      const a = raw.away.map(cleanPlayer);
      if (a.every(Boolean)) away = a;
    }
    /* awayFormation 允许是空串:教学场景的对手是手写坐标,不属于任何模板,读回来还要保持这个状态 */
    const af = raw.awayFormation;
    const afOk = typeof af === "string" && (af === "" || D.formations.some((f) => f.id === af));
    return {
      formation: raw.formation,
      home: home,
      away: away,
      awayFormation: afOk ? af : "f-442",
      awayShift: raw.awayShift === 1 || raw.awayShift === -1 ? raw.awayShift : 0,
      awayLink: !!raw.awayLink,
      lineX: typeof raw.lineX === "number" && raw.lineX > 0 && raw.lineX < 100 ? raw.lineX : null
    };
  }

  /* 每一次会改变站位的操作结束后调用,切换模块再回来就是上一次的样子 */
  function autoSaveBoard() {
    store.set(KEY_BOARD, board);
  }

  /* ---------- 对手:阵型、进退档位、对位连线 ---------- */

  /* 三档进退的位移量(球场百分比)。
     取奇数:阵型坐标基本都是偶数,平移偶数会让两队某个点正好重合成一个圆点。
     -7 在八个阵型里最小间距还有 1 个单位,彼此贴住也分得清 */
  const AWAY_SHIFT = { "-1": 5, "0": 0, "1": -7 };

  function awayDX() {
    const v = AWAY_SHIFT[String(board.awayShift || 0)];
    return typeof v === "number" ? v : 0;
  }

  /* 按模板生成对手:整体镜像到另一半场。
     x、y 都要翻——两队是面对面站的,对手的右边在图上是上方;
     只翻 x 会让两条边路错位(我方左边锋连到对手的左边前卫),对位关系全是错的 */
  function setAway(fid) {
    const tpl =
      D.formations.find((x) => x.id === fid) ||
      D.formations.find((x) => x.id === "f-442") ||
      D.formations[0];
    board.awayFormation = tpl.id;
    board.awayShift = 0;
    board.away = tpl.slots.map(function (s) {
      return { pos: s.pos, x: 100 - s.x, y: 100 - s.y };
    });
  }

  /* 档位记的是「最近一次整体往哪边挪」,位移直接落到坐标上:
     看到的坐标就是存下来的坐标,拖过、存过、再读回来都不会错位 */
  function applyShift(next) {
    const to = AWAY_SHIFT[String(next)];
    if (typeof to !== "number") return;
    const d = to - awayDX();
    if (d && board.away) {
      board.away.forEach(function (p) {
        p.x = Math.min(99, Math.max(1, p.x + d));
      });
    }
    board.awayShift = next;
  }

  /* 对位:每个我方球员找最近的对手。门将两边都不参与——门将的对位没有意义,只会把线拉满全场 */
  const FREE_D = 18;

  function linkPairs(home, away) {
    if (!home || !away) return [];
    const out = [];
    home.forEach(function (h) {
      if (h.pos === "GK") return;
      let best = null;
      let bd = Infinity;
      away.forEach(function (a) {
        if (a.pos === "GK") return;
        const dx = h.x - a.x;
        const dy = h.y - a.y;
        const d = Math.sqrt(dx * dx + dy * dy);
        if (d < bd) {
          bd = d;
          best = a;
        }
      });
      if (best) out.push({ h: h, a: best, d: bd, free: bd > FREE_D });
    });
    return out;
  }

  function toPx(v) { return (v / 100) * PITCH_W; }
  function toPy(v) { return (v / 100) * PITCH_H; }

  /* 连线画在圆点下面一层,红色的圈标出「最近的对手也离得远」的位置 */
  function linkageMarkup(home, away) {
    const pairs = linkPairs(home, away);
    if (!pairs.length) return "";
    const lines = pairs
      .map(function (o) {
        return '<line x1="' + toPx(o.h.x).toFixed(1) + '" y1="' + toPy(o.h.y).toFixed(1) +
          '" x2="' + toPx(o.a.x).toFixed(1) + '" y2="' + toPy(o.a.y).toFixed(1) + '" />';
      })
      .join("");
    const rings = pairs
      .filter(function (o) { return o.free; })
      .map(function (o) {
        return '<circle cx="' + toPx(o.h.x).toFixed(1) + '" cy="' + toPy(o.h.y).toFixed(1) + '" r="30" />';
      })
      .join("");
    return '<g class="link-layer">' + lines + rings + "</g>";
  }

  /* 对手控制条:只在显示对手时出现,不占平时的版面 */
  function paintAwayBar() {
    const bar = document.getElementById("away-bar");
    if (!bar) return;
    const on = !!board.away;
    bar.hidden = !on;
    const awayBtn = document.querySelector('#board-actions [data-act="away"]');
    if (awayBtn) awayBtn.classList.toggle("is-on", on);
    const linkBtn = document.querySelector('#board-actions [data-act="link"]');
    if (linkBtn) {
      linkBtn.hidden = !on;
      linkBtn.classList.toggle("is-on", on && !!board.awayLink);
      linkBtn.textContent = board.awayLink ? "收起连线" : "对位连线";
    }
    if (!on) return;

    const fBox = document.getElementById("away-f");
    if (fBox) {
      /* 教学场景自带的对手不属于任何模板,标出来,免得看成一整套 4-4-2 */
      const custom = !D.formations.some(function (f) { return f.id === board.awayFormation; });
      fBox.innerHTML =
        (custom ? '<span class="away-custom">场景自带</span>' : "") +
        D.formations
          .map(function (f) {
            return '<button class="chip' + (f.id === board.awayFormation ? " is-on" : "") +
              '" data-af="' + f.id + '">' + esc(f.name) + "</button>";
          })
          .join("");
    }
    const sBox = document.getElementById("away-s");
    if (sBox) {
      Array.from(sBox.querySelectorAll("[data-shift]")).forEach(function (b) {
        b.classList.toggle("is-on", Number(b.dataset.shift) === (board.awayShift || 0));
      });
    }
    const stat = document.getElementById("away-stat");
    if (stat) {
      if (!board.awayLink) {
        stat.textContent = "";
      } else {
        const pairs = linkPairs(board.home, board.away);
        const free = pairs.filter(function (o) { return o.free; }).length;
        stat.textContent = "已连 " + pairs.length + " 条对位线。" +
          (free ? "有 " + free + " 个点没人管,红圈标出来了。" : "每个点附近都有人跟着。");
      }
    }
  }

  /* 位置库:中文名、职责、活动区域、典型锚点。
   * zone = [x1, x2, y1, y2],坐标以本方球门(0)为起点、指向对方球门(100);
   * anchor 是该位置的典型站位,用于「拖到这里该叫什么」的推荐打分。
   */
  const POS_LIB = {
    GK: { name: "门将", zone: [1, 13, 32, 68], anchor: [6, 50], desc: "最后一道防线。本方禁区内可以合法用手触球,职责是扑救、出击处理身后球、指挥整条防线。" },
    SW: { name: "清道夫", zone: [7, 24, 26, 74], anchor: [11, 50], desc: "站在中卫身后的自由人,补队友身后的空当,断球后直接长传发起进攻。现代足球里已少见。" },
    LCB: { name: "左中卫", zone: [11, 30, 16, 45], anchor: [19, 32], desc: "三中卫体系左侧。既要顶对方中锋,也要在翼卫压上后补整条边路。" },
    CB: { name: "中后卫", zone: [10, 30, 30, 70], anchor: [18, 50], desc: "防线中路。盯防对方中锋、争顶第一落点,并在整条线移动时负责指挥。" },
    RCB: { name: "右中卫", zone: [11, 30, 55, 84], anchor: [19, 68], desc: "三中卫体系右侧,职责与左中卫对称。" },
    LB: { name: "左后卫", zone: [12, 40, 0, 22], anchor: [23, 15], desc: "防线左侧。兼顾边路防守与前插助攻,进攻时要为身前的队友提供宽度。" },
    RB: { name: "右后卫", zone: [12, 40, 78, 100], anchor: [23, 85], desc: "防线右侧,职责与左后卫对称。" },
    LWB: { name: "左翼卫", zone: [12, 58, 0, 17], anchor: [41, 13], desc: "三中卫体系的左侧翼卫。一个人负责整条左边路,跑动距离通常全队最高。" },
    RWB: { name: "右翼卫", zone: [12, 58, 83, 100], anchor: [41, 87], desc: "三中卫体系的右侧翼卫,职责与左翼卫对称。" },
    DM: { name: "后腰", zone: [28, 45, 28, 72], anchor: [35, 50], desc: "站在后卫线之前,负责拦截、保护防线身前,并承担由守转攻的第一脚出球。" },
    CM: { name: "中场", zone: [35, 58, 24, 76], anchor: [43, 50], desc: "中场中路。负责接应串联与区域覆盖,丢球后就地反抢的第一人。" },
    LM: { name: "左前卫", zone: [32, 62, 0, 24], anchor: [48, 17], desc: "四中场体系里的左侧中场,需要覆盖整条边路的攻防往返。" },
    RM: { name: "右前卫", zone: [32, 62, 76, 100], anchor: [48, 83], desc: "四中场体系里的右侧中场,职责与左前卫对称。" },
    AM: { name: "前腰", zone: [52, 70, 26, 74], anchor: [60, 50], desc: "站在中场与锋线之间,负责串联与创造机会,主要活动在对方肋部。" },
    LW: { name: "左边锋", zone: [54, 86, 0, 28], anchor: [62, 19], desc: "锋线左侧。以突破、内切或传中制造机会,回防任务相对轻。" },
    RW: { name: "右边锋", zone: [54, 86, 72, 100], anchor: [62, 81], desc: "锋线右侧,职责与左边锋对称。" },
    SS: { name: "影子前锋", zone: [56, 74, 28, 72], anchor: [66, 50], desc: "在中锋身后活动,抢二点球和补射,靠突然前插而不是背身拿球制造威胁。" },
    CF: { name: "影锋", zone: [62, 80, 32, 68], anchor: [70, 50], desc: "介于前腰与中锋之间,回撤接球后再做给前插的队友,也能自己转身射门。" },
    ST: { name: "中锋", zone: [62, 92, 30, 70], anchor: [73, 50], desc: "顶在最前面。负责终结进攻,并用背身拿球为队友争取压上的时间。" }
  };

  /* 分组用于位置图鉴与下拉选择 */
  const POS_GROUPS = [
    ["门将", ["GK"]],
    ["后防", ["SW", "LCB", "CB", "RCB", "LB", "RB", "LWB", "RWB"]],
    ["中场", ["DM", "CM", "LM", "RM", "AM"]],
    ["锋线", ["LW", "RW", "SS", "CF", "ST"]]
  ];

  /* 位置标签 -> [中文名, 职责],悬停提示用 */
  const POS_INFO = {};
  Object.keys(POS_LIB).forEach(function (k) {
    POS_INFO[k] = [POS_LIB[k].name, POS_LIB[k].desc];
  });
  POS_INFO["跑位"] = ["跑位球员", "教学场景里标记的进攻跑动点,用来对照越位线与防线位置。"];
  POS_INFO["前锋"] = ["前锋", "教学场景里标记的进攻球员,通常压在防守方最后一条线上。"];

  /* 把球员拖到某个坐标后,推断这里最像哪些位置(按典型站位的距离排序)。
   * current 传当前的位置名称:离得也很近时优先保留,避免「本来就是他」被改成邻近位置。 */
  function suggestPositions(x, y, team, current) {
    const px = team === "away" ? 100 - x : x;
    return Object.keys(POS_LIB)
      .map(function (k) {
        const a = POS_LIB[k].anchor;
        const d = Math.sqrt(Math.pow(a[0] - px, 2) + Math.pow(a[1] - y, 2));
        return { k: k, d: d - (k === current ? 2.5 : 0) };
      })
      .sort(function (a, b) { return a.d - b.d; })
      .slice(0, 4)
      .map(function (o) { return o.k; });
  }

  /* 站位识别:把非门将球员按横坐标分线,相邻间隔超过阈值就断开
   * 阈值取 10(约合 10 米),刚好能把 4-3-3 的三名中场并成一条、把 4-4-2 菱形拆开
   */
  const SHAPE_ALIAS = { "4-1-2-1-2": "4-4-2 菱形", "4-2-1-3": "4-2-1-3" };

  function detectShape(players) {
    if (!Array.isArray(players)) return "";
    const field = players.filter((p) => p.pos !== "GK");
    if (field.length < 5) return "";
    const xs = field.map((p) => p.x).sort((a, b) => a - b);
    const lines = [];
    let cur = [xs[0]];
    for (let i = 1; i < xs.length; i++) {
      if (xs[i] - xs[i - 1] > 10) {
        lines.push(cur.length);
        cur = [];
      }
      cur.push(xs[i]);
    }
    lines.push(cur.length);
    const key = lines.join("-");
    return SHAPE_ALIAS[key] || key;
  }

  function updateShape() {
    const nameEl = document.getElementById("shape-name");
    if (!nameEl) return;
    const shape = detectShape(board.home) || "自定";
    nameEl.textContent = shape;
    const f = D.formations.find((x) => x.id === board.formation);
    const hint = document.getElementById("shape-hint");
    if (hint) {
      if (!f) {
        hint.textContent = "";
      } else if (f.name.indexOf(shape) === 0) {
        hint.textContent = "与模板一致";
        hint.className = "shape-hint is-match";
      } else {
        hint.textContent = "模板为 " + f.name;
        hint.className = "shape-hint is-diff";
      }
    }
  }

  /* 战术板使用说明:收成可点开的小标签,不占版面 */
  const INTRO_ITEMS = [
    [
      "用途",
      "以 11 对 11 的二维示意图对照阵型轮廓与位置职责,可以随时叫出一套对手站位做对位参照。它是静态图,不含跑动、球权与传球路线,不作为临场指挥或比赛模拟工具。"
    ],
    [
      "方向",
      "球场以球门分列左右两端:左端是本方球门,右端是对手球门,本方由左向右进攻。对手正面朝我们站立,它的左右在图上跟我们正好相反——左上角那个对手边卫,其实是它的右后卫。"
    ],
    [
      "阵型命名",
      '名称由本方除门将外 10 名球员沿球场长度方向(即左右方向)的位置推断:相邻两人的前后间距超过场长 10% 即视为不在同一层次,再按由后到前的各层人数依次连接,写成「<span class="nb">4-3-3</span>」这样的形式。它描述的是站位轮廓,不等同于球队的实际战术要求。'
    ],
    [
      "调整与命名",
      "按住圆点拖动即可改位置,双方圆点都能拖。松手后按落点坐标列出最接近的几个位置名称,点选其一即改写圆点内的缩写与对应职责说明;也可以在下拉框中直接选择全部 19 个位置。每个圆点可填 1 至 8 个字的自定义名字,显示在圆点下方,仅用于辨识。"
    ],
    [
      "提示与参照",
      "鼠标悬停圆点可显示位置的中文名称与职责。球场背景的虚线把场地分为后场、中场、前场三段,以及从左路到右路的五条纵向通道,仅作位置参照,不是竞赛规则中的区域划分。"
    ],
    [
      "教学场景",
      "载入场景后使用固定的双方站位演示判罚情形,其中的红色虚线为越位线示意,用于比对进攻球员与防守方倒数第二名球员的位置关系。"
    ],
    [
      "数据与局限",
      "站位的每一次改动(阵型、位置、球员名、对手与连线开关)都会自动保留在本机浏览器,切换模块、刷新页面或重新打开后再回来仍是原来的样子;也可以用「存快照 / 读快照」另存一份随时读回。这些内容不上传、不跨设备同步,清除浏览器数据后即不再保留。示意图不按真实球场比例绘制,球员之间的间距只表示相对关系。"
    ]
  ];

  function renderTactics() {
    board = readBoard(store.get(KEY_BOARD, null)) || defaultBoard("f-433");
    sel = null;

    app.innerHTML =
      '<div class="wrap"><div class="page-head"><h1>战术板</h1>' +
      '<p class="page-sub">一个球场、十一个圆点,随便拖。阵型名字跟着站位走,位置名和球员名都能改,改完自己留着,下次打开还在。</p>' +
      '<div class="intro-bar" id="intro-bar">' +
      '<span class="intro-k">说明</span>' +
      INTRO_ITEMS.map(function (it, i) {
        return '<button class="intro-chip" data-i="' + i + '" aria-expanded="false">' + esc(it[0]) + "</button>";
      }).join("") +
      "</div>" +
      '<div class="intro-body" id="intro-body" hidden></div></div>' +
      '<h2 class="sec-label">阵型模板</h2>' +
      '<div class="formation-picker" id="f-pick">' +
      D.formations
        .map(
          (f) =>
            '<button class="fcard" data-f="' + f.id + '">' +
            '<span class="fcard-thumb">' + formationThumb(f, false) + "</span>" +
            '<span class="fcard-name">' + esc(f.name) + "</span></button>"
        )
        .join("") +
      "</div>" +
      '<div class="shape-strip"><span class="shape-k">当前站位</span>' +
      '<b id="shape-name">4-3-3</b><span class="shape-hint" id="shape-hint"></span></div>' +
      '<div class="pitch-wrap"><svg class="pitch" id="pitch" viewBox="0 0 ' + PITCH_W + " " + PITCH_H + '" role="img" aria-label="足球战术板"></svg>' +
      '<div class="board-tip" id="board-tip"></div></div>' +
      '<div class="board-toolbar" id="board-actions">' +
      '<button class="chip" data-act="away">显示对手</button>' +
      '<button class="chip" data-act="link" hidden>对位连线</button>' +
      '<button class="chip" data-act="save">存快照</button>' +
      '<button class="chip" data-act="load">读快照</button>' +
      '<button class="chip" data-act="reset">恢复模板</button>' +
      "</div>" +
      '<div class="away-bar" id="away-bar" hidden>' +
      '<div class="away-group"><span class="away-k">对手阵型</span>' +
      '<div class="chips" id="away-f"></div></div>' +
      '<div class="away-group"><span class="away-k">整体位置</span>' +
      '<div class="chips" id="away-s">' +
      '<button class="chip" data-shift="-1">回收</button>' +
      '<button class="chip" data-shift="0">对峙</button>' +
      '<button class="chip" data-shift="1">压上</button>' +
      "</div></div>" +
      '<p class="away-stat" id="away-stat"></p>' +
      "</div>" +
      '<div class="board-edit" id="board-edit" hidden>' +
      '<div class="be-top"><b id="be-title">已选中球员</b><span class="be-hint" id="be-hint"></span></div>' +
      '<div class="be-row"><span class="be-label">位置</span><div class="chips" id="be-pos"></div></div>' +
      '<div class="be-row"><span class="be-label">全部</span><select class="be-select" id="be-select" aria-label="选择位置"></select></div>' +
      '<div class="be-row"><span class="be-label">球员名</span>' +
      '<input class="be-input" id="be-name" maxlength="8" placeholder="自定义名字,最多 8 个字">' +
      '<button class="chip" id="be-clear">清除名字</button></div>' +
      "</div>" +
      '<p class="board-note" id="board-note">提示:按住圆点拖动即可调整位置。切换阵型会用模板覆盖当前站位。</p>' +
      '<div id="scenario-area"></div>' +
      '<h2 class="sec-label">阵型职责</h2>' +
      '<div class="role-list" id="roles"></div>' +
      '<h2 class="sec-label">位置图鉴 · 19 个位置在哪、做什么</h2>' +
      '<p class="board-note">每张图是一场球的横向视图,左端是本方球门。方框是这个位置主要覆盖的区域,圆点是它最常见的站位。</p>' +
      '<div id="pos-guide"></div></div>';

    /* 按钮状态跟着棋盘走:上次开着对手,回来也要是开着的(paintAwayBar 统管) */
    paintBoard();
    paintRoles();
    bindBoard();
    paintScenarios();
    paintPicker();
    paintPosGuide();
    bindIntro();
    updateEditPanel();
  }

  /* 说明标签:点标签展开一条,再点同一个收回;同一时间只展开一条 */
  function bindIntro() {
    const bar = document.getElementById("intro-bar");
    const body = document.getElementById("intro-body");
    if (!bar || !body) return;
    let open = -1;

    function paint() {
      Array.from(bar.querySelectorAll(".intro-chip")).forEach(function (b) {
        const on = Number(b.dataset.i) === open;
        b.classList.toggle("is-on", on);
        b.setAttribute("aria-expanded", on ? "true" : "false");
      });
      if (open < 0) {
        body.hidden = true;
        body.innerHTML = "";
      } else {
        body.hidden = false;
        body.innerHTML = '<b class="intro-body-k">' + esc(INTRO_ITEMS[open][0]) + "</b>" + INTRO_ITEMS[open][1];
      }
    }

    bar.addEventListener("click", function (e) {
      const b = e.target.closest(".intro-chip");
      if (!b) return;
      const i = Number(b.dataset.i);
      open = open === i ? -1 : i;
      paint();
    });

    paint();
  }

  function paintPicker() {
    const pick = document.getElementById("f-pick");
    if (!pick) return;
    Array.from(pick.querySelectorAll(".fcard")).forEach((b) => {
      b.classList.toggle("is-on", b.dataset.f === board.formation);
    });
  }

  /* 区域参照:纵向三区(后场/中场/前场)+ 横向五通道(左路/左肋/中路/右肋/右路)
   * 只画极淡的分隔线,目的是让拖动圆点时知道自己在往哪个区域放人。
   */
  function pitchZones() {
    const x0 = 20, x1 = 1030, y0 = 20, y1 = 660;
    const col = "var(--pitch-line)";
    const thirds = [x0, x0 + (x1 - x0) / 3, x0 + 2 * (x1 - x0) / 3, x1];
    const chans = [0, 1, 2, 3, 4, 5].map((i) => y0 + (i * (y1 - y0)) / 5);
    let s = '<g class="pitch-zones" pointer-events="none">';

    for (let i = 1; i < 5; i++) {
      s += '<line x1="' + x0 + '" y1="' + chans[i].toFixed(1) + '" x2="' + x1 + '" y2="' + chans[i].toFixed(1) +
        '" stroke="' + col + '" stroke-width="1" stroke-dasharray="5 9" opacity="0.5" />';
    }
    for (let i = 1; i < 3; i++) {
      s += '<line x1="' + thirds[i].toFixed(1) + '" y1="' + y0 + '" x2="' + thirds[i].toFixed(1) + '" y2="' + y1 +
        '" stroke="' + col + '" stroke-width="1" stroke-dasharray="2 8" opacity="0.85" />';
    }

    const tnames = ["后场", "中场", "前场"];
    for (let i = 0; i < 3; i++) {
      s += '<text x="' + ((thirds[i] + thirds[i + 1]) / 2).toFixed(1) + '" y="' + (y0 + 17) +
        '" text-anchor="middle" font-size="11" letter-spacing="1.5" fill="var(--ink-hint)" opacity="0.55">' + tnames[i] + "</text>";
    }

    const cnames = ["左路", "左肋", "中路", "右肋", "右路"];
    for (let i = 0; i < 5; i++) {
      const cy = (chans[i] + chans[i + 1]) / 2;
      s += '<text x="9" y="' + cy.toFixed(1) + '" transform="rotate(-90 9 ' + cy.toFixed(1) +
        ')" text-anchor="middle" font-size="9.5" letter-spacing="0.5" fill="var(--ink-hint)" opacity="0.62">' + cnames[i] + "</text>";
    }

    return s + "</g>";
  }

  function pitchSvg(inner) {
    const stroke = "var(--pitch-line)";
    return (
      pitchZones() +
      '<g stroke="' + stroke + '" fill="none" stroke-width="2">' +
      '<rect x="20" y="20" width="1010" height="640" />' +
      '<line x1="525" y1="20" x2="525" y2="660" />' +
      '<circle cx="525" cy="340" r="91.5" />' +
      '<circle cx="525" cy="340" r="3" fill="' + stroke + '" />' +
      '<rect x="20" y="138.5" width="165" height="403" />' +
      '<rect x="865" y="138.5" width="165" height="403" />' +
      '<rect x="20" y="248.5" width="55" height="183" />' +
      '<rect x="975" y="248.5" width="55" height="183" />' +
      '<circle cx="130" cy="340" r="3.5" fill="' + stroke + '" />' +
      '<circle cx="920" cy="340" r="3.5" fill="' + stroke + '" />' +
      '<path d="M185 291.2 A91.5 91.5 0 0 1 185 388.8" />' +
      '<path d="M865 291.2 A91.5 91.5 0 0 0 865 388.8" />' +
      '<path d="M20 32 A12 12 0 0 0 32 20" />' +
      '<path d="M1030 20 A12 12 0 0 0 1018 32" />' +
      '<path d="M20 648 A12 12 0 0 1 32 660" />' +
      '<path d="M1030 660 A12 12 0 0 1 1018 648" />' +
      "</g>" +
      inner
    );
  }

  function paintBoard() {
    const svg = document.getElementById("pitch");
    if (!svg) return;
    const home = board.home
      .map((p, i) => playerMarkup(p, "home", i))
      .join("");
    const away = board.away
      ? board.away.map((p, i) => playerMarkup(p, "away", i)).join("")
      : "";
    const link = board.away && board.awayLink ? linkageMarkup(board.home, board.away) : "";
    svg.innerHTML = pitchSvg(offsideLineMarkup(board.lineX) + link + home + away);
    const note = document.getElementById("board-note");
    const f = D.formations.find((x) => x.id === board.formation);
    if (note && f) note.textContent = "当前阵型:" + f.name + " · " + f.desc;
    updateShape();
    paintAwayBar();
  }

  /* ---------- 选中球员后的位置 / 名字编辑 ---------- */

  function selPlayer() {
    if (!sel) return null;
    const arr = sel.team === "home" ? board.home : board.away;
    return arr && arr[sel.i] ? arr[sel.i] : null;
  }

  /* recommend 传入时直接用(拖动结束时算过),否则按当前坐标重新推断
     note 传入时用它顶掉默认的位置提示(用于「原名字已清除」这类一次性说明) */
  function updateEditPanel(recommend, note) {
    const box = document.getElementById("board-edit");
    if (!box) return;
    const p = selPlayer();
    if (!p) {
      box.hidden = true;
      selKey = "";
      return;
    }
    box.hidden = false;

    /* 换了一个球员就必须重设输入框,不能因为光标还留在输入框里就跳过 */
    const key = sel.team + ":" + sel.i;
    const switched = key !== selKey;
    selKey = key;

    const lib = POS_LIB[p.pos];
    const curName = lib ? lib.name : p.pos || "未命名";
    const nm = (p.name || "").trim();
    document.getElementById("be-title").textContent =
      (sel.team === "home" ? "我方" : "对手") + "第 " + (sel.i + 1) + " 名球员 · " +
      (nm ? nm + " · " : "") + curName;

    const cands = recommend || suggestPositions(p.x, p.y, sel.team, p.pos);
    const list = cands.slice();
    if (p.pos && list.indexOf(p.pos) < 0) list.push(p.pos);
    document.getElementById("be-pos").innerHTML = list
      .map(function (k) {
        const n = POS_LIB[k] ? POS_LIB[k].name : POS_INFO[k] ? POS_INFO[k][0] : k;
        return '<button class="chip' + (k === p.pos ? " is-on" : "") + '" data-pos="' + esc(k) + '">' + esc(n) + "</button>";
      })
      .join("");

    const hint = document.getElementById("be-hint");
    const top = cands[0];
    if (note) {
      hint.textContent = note;
      hint.className = "be-hint is-note";
    } else if (top && POS_LIB[top] && top !== p.pos) {
      hint.textContent = "这个位置更像「" + POS_LIB[top].name + "」,点一下即可改名";
      hint.className = "be-hint is-diff";
    } else {
      hint.textContent = "位置名称与站位一致";
      hint.className = "be-hint is-match";
    }

    const drop = document.getElementById("be-select");
    if (!drop.dataset.built) {
      drop.innerHTML = POS_GROUPS.map(function (g) {
        return '<optgroup label="' + esc(g[0]) + '">' +
          g[1].map(function (k) {
            return '<option value="' + k + '">' + esc(POS_LIB[k].name) + " · " + k + "</option>";
          }).join("") + "</optgroup>";
      }).join("");
      drop.dataset.built = "1";
    }
    drop.value = POS_LIB[p.pos] ? p.pos : "";

    const inp = document.getElementById("be-name");
    if (switched || document.activeElement !== inp) inp.value = p.name || "";
  }

  /* 改位置:名字是跟着「位置槽位」走的,换了位置就清掉旧名字,避免中锋还挂着左前卫的名字 */
  function applyPos(k) {
    const p = selPlayer();
    if (!p || !k) return;
    const changed = p.pos !== k;
    const oldName = (p.name || "").trim();
    p.pos = k;
    let note = "";
    if (changed && oldName) {
      p.name = "";
      const inp = document.getElementById("be-name");
      if (inp) inp.value = "";
      note = "位置已改为「" + (POS_LIB[k] ? POS_LIB[k].name : k) + "」,原名字「" + oldName + "」已清除";
    }
    paintBoard();
    updateEditPanel(null, note);
    autoSaveBoard();
  }

  function clearSel() {
    sel = null;
    updateEditPanel();
  }

  /* ---------- 位置图鉴 ---------- */

  function posThumb(k) {
    const it = POS_LIB[k];
    const z = it.zone;
    const a = it.anchor;
    const W = 180, H = 112;
    const x1 = (z[0] / 100) * W, x2 = (z[1] / 100) * W;
    const y1 = (z[2] / 100) * H, y2 = (z[3] / 100) * H;
    const line = "var(--pitch-line)";
    return (
      '<svg class="pos-fig" viewBox="0 0 180 112" role="img" aria-label="' + esc(it.name) + '的活动区域">' +
      '<rect width="180" height="112" fill="var(--pitch)" />' +
      '<g stroke="' + line + '" fill="none" stroke-width="1.2">' +
      '<rect x="2" y="2" width="176" height="108" />' +
      '<line x1="90" y1="2" x2="90" y2="110" />' +
      '<circle cx="90" cy="56" r="14" />' +
      '<rect x="2" y="30" width="26" height="52" />' +
      '<rect x="152" y="30" width="26" height="52" />' +
      "</g>" +
      '<rect x="' + x1.toFixed(1) + '" y="' + y1.toFixed(1) + '" width="' + Math.max(5, x2 - x1).toFixed(1) +
      '" height="' + Math.max(5, y2 - y1).toFixed(1) +
      '" fill="var(--accent)" fill-opacity="0.16" stroke="var(--accent)" stroke-opacity="0.55" stroke-width="1.2" rx="3" />' +
      '<circle cx="' + ((a[0] / 100) * W).toFixed(1) + '" cy="' + ((a[1] / 100) * H).toFixed(1) +
      '" r="4.5" fill="var(--accent)" />' +
      "</svg>"
    );
  }

  function paintPosGuide() {
    const box = document.getElementById("pos-guide");
    if (!box) return;
    box.innerHTML = POS_GROUPS.map(function (g) {
      return (
        '<div class="pos-group"><h3>' + esc(g[0]) + '<span class="pos-count">' + g[1].length + " 个</span></h3>" +
        '<div class="pos-grid">' +
        g[1]
          .map(function (k) {
            const it = POS_LIB[k];
            return (
              '<figure class="pos-card">' + posThumb(k) +
              '<figcaption><b>' + esc(it.name) + '</b><span class="pos-code">' + k + "</span>" +
              "<p>" + esc(it.desc) + "</p></figcaption></figure>"
            );
          })
          .join("") +
        "</div></div>"
      );
    }).join("");
  }

  /* 悬停提示:显示位置中文名与职责,位置跟随圆点 */
  function showTip(g, p) {
    const tip = document.getElementById("board-tip");
    const wrap = document.querySelector(".pitch-wrap");
    if (!tip || !wrap) return;
    const info = POS_INFO[p.pos] || [p.pos || "球员", "教学场景里自定义的标记位置。"];
    const r = g.getBoundingClientRect();
    const w = wrap.getBoundingClientRect();
    tip.innerHTML =
      "<b>" + esc(info[0]) + "</b>" +
      (info[1] ? '<p>' + esc(info[1]) + "</p>" : "");
    tip.style.left = r.left - w.left + r.width / 2 + "px";
    tip.style.top = r.top - w.top - 10 + "px";
    tip.classList.add("is-on");
  }

  function hideTip() {
    const tip = document.getElementById("board-tip");
    if (tip) tip.classList.remove("is-on");
  }

  /* 越位线:只在教学场景里出现,表示防守方的最后一条横线 */
  function offsideLineMarkup(lineX) {
    if (typeof lineX !== "number" || lineX <= 0 || lineX >= 100) return "";
    const x = (lineX / 100) * PITCH_W;
    return (
      '<g class="offside-line">' +
      '<line x1="' + x + '" y1="20" x2="' + x + '" y2="660" stroke="#e5484d" stroke-width="2.5" stroke-dasharray="10 8" opacity="0.85" />' +
      '<text x="' + (x + 8) + '" y="38" font-size="12" font-weight="600" fill="#e5484d">越位线</text>' +
      "</g>"
    );
  }

  function playerMarkup(p, team, i) {
    const cx = (p.x / 100) * PITCH_W;
    const cy = (p.y / 100) * PITCH_H;
    const fill = team === "home" ? "var(--home)" : "var(--away)";
    const label = (p.pos || "").slice(0, 3);
    const isSel = sel && sel.team === team && sel.i === i;
    const nm = (p.name || "").trim();
    return (
      '<g class="player' + (isSel ? " is-sel" : "") + '" data-team="' + team + '" data-i="' + i + '" transform="translate(' + cx.toFixed(1) + "," + cy.toFixed(1) + ')">' +
      (isSel ? '<circle r="26" fill="none" stroke="var(--accent)" stroke-width="2.2" stroke-dasharray="6 4" />' : "") +
      /* 底下一层球场色:两队贴身时(中锋顶住中卫)靠它把两个圆点分开,不至于糊成一团 */
      '<circle class="p-chip" r="21" fill="var(--pitch)" fill-opacity="0.92" />' +
      '<circle r="19" fill="' + fill + '" fill-opacity="0.94" stroke="rgba(0,0,0,.16)" stroke-width="1.2" />' +
      '<text y="0.5" text-anchor="middle" dominant-baseline="central" font-size="11.5" font-weight="600" fill="#fff">' + esc(label) + "</text>" +
      (nm
        ? '<text class="player-name" y="36" text-anchor="middle" font-size="12" font-weight="600" fill="var(--ink)" stroke="var(--surface)" stroke-width="3.6" paint-order="stroke">' + esc(nm.slice(0, 6)) + "</text>"
        : "") +
      "</g>"
    );
  }

  function paintRoles() {
    const box = document.getElementById("roles");
    const f = D.formations.find((x) => x.id === board.formation);
    if (!box || !f) return;
    box.innerHTML = f.roles
      .map((r) => '<div class="role-item"><b>' + esc(r.group) + "</b><span>" + esc(r.text) + "</span></div>")
      .join("");
  }

  function bindBoard() {
    const svg = document.getElementById("pitch");
    if (!svg) return;
    let dragging = null;

    svg.addEventListener("pointerdown", (e) => {
      /* 拖拽会 preventDefault,输入框可能一直保持焦点,必须主动失焦,否则换人后输入框内容不跟着换 */
      const ae = document.activeElement;
      if (ae && ae.id === "be-name") ae.blur();
      const g = e.target.closest(".player");
      if (!g) {
        if (sel) {
          clearSel();
          paintBoard();
        }
        return;
      }
      hideTip();
      dragging = { team: g.dataset.team, i: Number(g.dataset.i) };
      g.setPointerCapture(e.pointerId);
      e.preventDefault();
    });

    /* 悬停显示位置名称与职责 */
    svg.addEventListener("pointerover", (e) => {
      if (dragging) return;
      const g = e.target.closest(".player");
      if (!g) return;
      const arr = g.dataset.team === "home" ? board.home : board.away;
      const p = arr && arr[Number(g.dataset.i)];
      if (p) showTip(g, p);
    });

    svg.addEventListener("pointerout", (e) => {
      if (e.target.closest(".player")) hideTip();
    });

    svg.addEventListener("pointermove", (e) => {
      if (!dragging) return;
      const pt = svg.createSVGPoint();
      pt.x = e.clientX;
      pt.y = e.clientY;
      const loc = pt.matrixTransform(svg.getScreenCTM().inverse());
      const x = Math.max(1, Math.min(99, (loc.x / PITCH_W) * 100));
      const y = Math.max(1, Math.min(99, (loc.y / PITCH_H) * 100));
      const arr = dragging.team === "home" ? board.home : board.away;
      if (!arr || !arr[dragging.i]) return;
      arr[dragging.i].x = x;
      arr[dragging.i].y = y;
      const g = svg.querySelector('.player[data-team="' + dragging.team + '"][data-i="' + dragging.i + '"]');
      if (g) g.setAttribute("transform", "translate(" + ((x / 100) * PITCH_W).toFixed(1) + "," + ((y / 100) * PITCH_H).toFixed(1) + ")");
      if (dragging.team === "home") updateShape();
    });

    svg.addEventListener("pointerup", () => {
      if (!dragging) return;
      const d = dragging;
      dragging = null;
      /* 拖动或单击后选中该球员,并把这里最像的位置推荐出来 */
      sel = { team: d.team, i: d.i };
      paintBoard();
      updateEditPanel();
      autoSaveBoard();
    });
    svg.addEventListener("pointercancel", () => {
      dragging = null;
      autoSaveBoard();
    });

    /* 编辑面板:位置快捷切换、全部位置下拉、自定义球员名 */
    const posChips = document.getElementById("be-pos");
    if (posChips) {
      posChips.addEventListener("click", (e) => {
        const b = e.target.closest("[data-pos]");
        if (b) applyPos(b.dataset.pos);
      });
    }
    const drop = document.getElementById("be-select");
    if (drop) drop.addEventListener("change", (e) => applyPos(e.target.value));

    const nameInp = document.getElementById("be-name");
    if (nameInp) {
      nameInp.addEventListener("input", (e) => {
        const p = selPlayer();
        if (!p) return;
        p.name = e.target.value.slice(0, 8);
        paintBoard();
        updateEditPanel();
        autoSaveBoard();
      });
    }
    const clearBtn = document.getElementById("be-clear");
    if (clearBtn) {
      clearBtn.addEventListener("click", () => {
        const p = selPlayer();
        if (!p) return;
        p.name = "";
        paintBoard();
        updateEditPanel();
        autoSaveBoard();
      });
    }

    app.querySelectorAll("#f-pick [data-f]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const f = btn.dataset.f;
        board.formation = f;
        board.lineX = null;
        const tpl = D.formations.find((x) => x.id === f);
        if (!tpl) return;
        board.home = tpl.slots.map((s) => ({ ...s }));
        sel = null;
        paintPicker();
        paintBoard();
        paintRoles();
        updateEditPanel();
        autoSaveBoard();
      });
    });

    /* 对手控制条:换对手阵型、整体进退。换阵型会覆盖拖过的对手站位,所以每次都提示一句 */
    const awayBar = document.getElementById("away-bar");
    if (awayBar) {
      awayBar.addEventListener("click", function (e) {
        const fb = e.target.closest("[data-af]");
        if (fb) {
          const label = fb.textContent;
          setAway(fb.dataset.af);
          sel = null;
          paintBoard();
          updateEditPanel();
          autoSaveBoard();
          flash("对手换成了 " + label + ",原来的对手站位被覆盖。");
          return;
        }
        const sb = e.target.closest("[data-shift]");
        if (!sb) return;
        const v = Number(sb.dataset.shift);
        if (v === (board.awayShift || 0)) return;
        applyShift(v);
        paintBoard();
        autoSaveBoard();
        flash(
          v === 1
            ? "对手整体压上一档,身后那一大片空间跟着变大。"
            : v === -1
              ? "对手整体回收一档,中场让出来了。"
              : "对手回到中位。"
        );
      });
    }

    app.querySelectorAll("#board-actions [data-act]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const act = btn.dataset.act;
        if (act === "away") {
          if (board.away) {
            board.away = null;
            board.awayLink = false;
            btn.classList.remove("is-on");
          } else {
            setAway(board.awayFormation);
            btn.classList.add("is-on");
          }
          paintBoard();
          updateEditPanel();
          autoSaveBoard();
        }
        if (act === "link") {
          if (!board.away) return;
          board.awayLink = !board.awayLink;
          paintBoard();
          autoSaveBoard();
        }
        if (act === "save") {
          store.set(KEY_BOARD_SNAP, board);
          flash("已存为快照。之后继续调整不影响这份快照,随时可以读回来。");
        }
        if (act === "load") {
          const snap = readBoard(store.get(KEY_BOARD_SNAP, null));
          if (snap) {
            board = snap;
            sel = null;
            paintPicker();
            paintBoard();
            paintRoles();
            updateEditPanel();
            autoSaveBoard();
            flash("已读取快照,恢复为存快照时的站位。");
          } else {
            flash("还没有存过快照。");
          }
        }
        if (act === "reset") {
          board = defaultBoard(board.formation);
          sel = null;
          paintPicker();
          paintBoard();
          paintRoles();
          updateEditPanel();
          autoSaveBoard();
          flash("已恢复该阵型的默认站位。");
        }
      });
    });
  }

  function flash(msg) {
    const note = document.getElementById("board-note");
    if (!note) return;
    const old = note.textContent;
    note.textContent = msg;
    setTimeout(() => {
      const f = D.formations.find((x) => x.id === board.formation);
      note.textContent = f ? "当前阵型:" + f.name + " · " + f.desc : old;
    }, 1800);
  }

  function paintScenarios() {
    const area = document.getElementById("scenario-area");
    if (!area) return;
    area.innerHTML =
      '<h2 class="sec-label" style="margin-top:32px">教学场景</h2>' +
      '<div class="chips" id="sc-bar">' +
      D.scenarios.map((s, i) => '<button class="chip" data-s="' + i + '">' + esc(s.title.replace("教学场景:", "")) + "</button>").join("") +
      "</div>" +
      '<div id="sc-body" style="margin-top:14px"></div>';

    area.querySelectorAll("#sc-bar .chip").forEach((btn) => {
      btn.addEventListener("click", () => {
        const s = D.scenarios[Number(btn.dataset.s)];
        board = {
          formation: board.formation,
          home: s.home.map((p) => ({ ...p })),
          away: s.away.map((p) => ({ ...p })),
          /* 场景的对手是手写坐标,不属于任何模板:留空,免得控制条把 4-4-2 标成选中 */
          awayFormation: "",
          awayShift: 0,
          awayLink: false,
          lineX: typeof s.lineX === "number" ? s.lineX : null
        };
        sel = null;
        paintBoard();
        updateEditPanel();
        autoSaveBoard();
        const body = document.getElementById("sc-body");
        body.innerHTML =
          '<div class="panel panel--scene"><p style="font-size:14px"><b style="color:var(--accent-ink)">' + esc(s.title.replace("教学场景:", "")) + "</b><br>" + esc(s.desc) + "</p></div>" +
          '<p class="board-note">' + esc(s.note) + "</p>";
      });
    });
  }

  /* ---------- 关于 / 免责 ---------- */

  function renderAbout() {
    app.innerHTML =
      '<div class="wrap"><div class="page-head"><h1>关于本站</h1>' +
      '<p class="page-sub">这个站为什么写、内容打哪儿来、写错了去哪儿说。</p></div>' +
      '<div class="about-facts">' +
      '<section class="fact"><h2>内容原则</h2><ul>' +
      "<li>规则条文用自己的语言重新表述,不整段复制官方原文。</li>" +
      "<li>术语定义与示例自行组织,案例来自公开比赛的常见情形,不针对具体球队或球员。</li>" +
      "<li>不使用球员照片、俱乐部徽章、联赛标识或比赛视频。</li>" +
      "<li>不提供实时比分、赔率、投注或任何与博彩相关的内容。</li>" +
      "<li>战术示意图只使用通用球场与圆点,不绑定真实阵容。</li>" +
      "</ul></section>" +
      '<section class="fact"><h2>免责声明</h2><p>' + esc(D.meta.disclaimer) + "</p></section>" +
      '<section class="fact"><h2>数据与更新</h2><p>规则卡片与题库的最后整理时间为 ' + esc(D.meta.updated) +
      "。足球竞赛规则每年可能会有修订,涉及重大判罚的条目会标注更新时间。若你发现内容与最新规则不符,欢迎指出。" +
      "</p></section>" +
      '<section class="fact"><h2>纠错与反馈</h2><p>发现错误请通过仓库的 Issue 提交(在 GitHub 上打开本项目的 Issues 页面),注明条目名称和你认为正确的表述。所有反馈会人工核对后更新,更新记录见下方更新日志。</p></section>' +
      '<section class="fact"><h2>隐私</h2><p>本站不设账号系统,不收集个人信息。测验进度、错题本和战术板站位全部保存在你本机的浏览器存储(localStorage)中,不会上传到任何服务器。清除浏览器数据即全部删除。</p></section>' +
      "</div>" +
      '<section class="changelog"><div class="changelog-head"><h2>更新日志</h2><span>按时间倒序</span></div><ul class="log">' +
      "<li>2026-12-05 · 点球二次触球的分档纠正。原文的前提是「球还没被其他球员触及」:门将把球扑出之后,球已经被他触及,主罚者冲上去补射进球是合法的——站里原先把这类补射一律判成间接任意球,一道裁判题的正确答案也因此反了,现已改正。同时按原文补全两处:门将提前离线的后果分三种(球进了算进、球被扑出则重罚、球偏出或击柱弹出只有在明显影响了主罚者时才重罚);攻方球员提前进区不是自动判罚,要看他是否明显影响了门将、或随后参与进攻并因此得分或造出机会。点球大战补一条:意外双触时球没进记为罚失,而不是判间接任意球,因为大战里没有这种重启方式。</li>" +
      "<li>2026-12-05 · 补齐 IFAB 第 4 条规则「球员装备」。此前 17 条规则里只有这一条没有独立条目,装备问题只在第四官员的职责里顺带提了一句。新条目讲清楚:危险物品必须移除、不能靠缠胶带遮盖;强制装备是球衣、短裤、球袜、护腿板、球鞋五项,护腿板必须塞在球袜里;队长袖标要么是赛事发放或授权的,要么是单色;两队与裁判的颜色必须可区分,两队门将同色且无备用衣时允许照常比赛;护腿板或球鞋意外脱落,补回之前触球甚至进球都算有效;球员不得佩戴电子设备(EPTS 除外)。顺带明确 2026/27 的一处改动:附件只要不危险且被安全覆盖就可以佩戴。新增四条配套题,规则 20 条增至 21 条,题库 268 题增至 272 题。</li>" +
      "<li>2026-11-30 · 逐条对照 IFAB《足球竞赛规则》2026/27 原文复核:VAR 的可介入范围已从四类扩到五类——明显错误的第二张黄牌导致的红牌可以回看,角球判错在「能立即纠正且不延误重启」时可由赛事选择回看,站里原先把这两条都写成「不在范围内」,十余处表述一并改正。同时补进 2026/27 生效的三项新程序:换人牌举起后被换下球员须 10 秒内离场(超时则替补要等比赛重新开始满 1 分钟)、界外球与球门球加入 5 秒倒计时(超时改判给对方,球门球超时判角球)、场内接受评估或治疗的球员离场后要等 1 分钟才能回场。另外校准了三处精度:点球门将站位补上「或位于门线之后」,国际比赛场地尺寸是「要求」不是「建议」,角球时人墙外 1 米的规定有前提(守方三名及以上球员组成人墙)。场地、球、球门、罚球点、人墙距离、人数下限、补时、点球大战轮数这些硬数据逐条核过,与原文一致。</li>" +
      "<li>2026-11-30 · 全库口径复查:把手球的三条近年修订年份核准了——肩部与手臂的界线是 2020/21 赛季明确为腋窝底部的,「队友意外手球导致进球不再算犯规」是 2021/22 赛季改的,原来这两条都记成了 2019/20。另外越位的一句话定义漏了「比球更靠近球门线」这个条件(队友回传时最容易忽略),手球规则卡开头也还写着「进攻方手球」而不是「进球者本人」。三处已改。</li>" +
      "<li>2026-11-30 · 题库校对:266 道题逐条读过题干、四个选项、正确答案和解释,改掉 4 道——有一道把五后卫阵型的两侧写成「边后卫」(应为翼卫);一道「小组赛积分相同先比净胜球」没限定赛事(欧洲杯等是先比相互战绩,现已改为以世界杯为例);一道把角球不判越位的理由说成「球从底线开始」(规则是直接规定球门球、角球、界外球三种重启不判越位);一道手球题的解释仍写「进攻方手球」,没区分进球者本人和队友。规则卡里同样的手球口径还散在判断流程和分界说明两处,一并改齐。</li>" +
      "<li>2026-11-30 · 术语正文二轮校对:94 条术语的一句话定义、详解、场景、误区、实战识别、易混辨析全部逐条读过,又清掉 20 余处——助理裁判那条写着「判罚权限于协助」的断句、点球门将站位与别处不一致(补上「或与门线齐平」)、「进攻方手球后进球一律无效」没区分进球者本人与队友(2020/21 起队友手球不再一律取消)、加时赛写成「中间不休息」、清道夫被「紧逼门将」取代这种没人看得懂的说法、净胜球误区里用「0:0 输一场」举例(0:0 是平局)、5-3-2 的误区仍把翼卫写成边后卫、铲球写成「先干净触球就不算犯规」、裁判手势那条自己和自己矛盾(说间接任意球「手臂上下摆动」)。另外裁判手势的图注原本写着「手势是给记录台和助理裁判看的,不是用来向球员解释判罚的」,这句是错的——判罚手势首先是吹给场上球员的。</li>" +
      "<li>2026-11-30 · 全文校对:把 20 条规则、94 条术语、266 道题、50 个比赛事件、86 张图注逐条过了一遍,修掉一批硬错——门将持球上限还写着 6 秒判间接任意球(现行为 8 秒、判角球)、球门球的旧规则残留(还写着「没出禁区要重开」)、把 2004 年就废除的「银球制」当成现行选项、换人离场点仍写「中线」、把越位线说成「最后一名防守球员」(应为倒数第二名)、加时绝杀写成「比赛直接结束」、5-3-2 把翼卫写成边后卫、界外球示范写成「一只脚踩线」、比赛事件里混进一个英文单词。另外首页「19 个位置附训练方案」改成跟着数据走(实际 14 个)。</li>" +
      "<li>2026-11-30 · 学习路线补厚:入门路径从 8 步扩到 12 步,补进门将、中后卫、停球、射门——原来的入门路线直接从规则跳到越位,读者不知道场上十一个人在干什么;裁判向补入「死球与活球的界线」和「界外球、球门球、角球的区别」两条,这两条是所有判罚的前置条件。现在五条路线共 49 步。</li>" +
      "<li>2026-11-30 · 纠错:此前有一道题把「门将在本方禁区内用手挡住必进球」判成黄牌加点球,这是错的——门将在本方禁区内用手是规则允许的,那就是一次正常扑救,既没有点球也没有牌。同一批错误表述还散在黄红牌规则卡和 DOGSO 规则卡里,现已一并改正,并把「点球加黄牌」的适用范围写清楚:它只给禁区内「对对手的犯规」,手球阻止进球一直是一律红牌。</li>" +
      "<li>2026-11-30 · 术语表补了 11 条漏掉的基础词(83 → 94):角球、界外球、球门球、开球、坠球、定位球这六个「重启方式」原先只在规则卡里被顺带提到,词典里搜不到,现在单独立条并新增「重启与死球」分组;另补长传、反越位、封堵、解围、攻防转换五个高频概念。每条都配了图和两道随堂题。</li>" +
      "<li>2026-11-30 · 术语图解补齐到 83 条,覆盖 100%:给示意图引擎加了一套不画球场的几何原语,于是积分表、淘汰赛对阵、加时与补时时间轴、点球大战成绩单、控球率条、跑动距离对比、热身心率曲线、周期化负荷、xG 射门分布、裁判手势这些没有球场空间关系的词也有了图。剩下的 37 条里,判罚类(手球、犯规、任意球、点球、有利原则、助理裁判)、技术类(倒钩、拦截、对抗、传球成功率、敏捷绕锥)仍走球场图。</li>" +
      "<li>2026-11-30 · 术语图解补到 46 条(覆盖 55%):技术动作这一步终于有图了——传球线路、第一脚触球、变向、射门角度、争顶起跳点、铲球接触点、护球身位、凌空击球点;11 个位置角色各配一张活动区域图(门将出击范围、后腰屏障区、前腰的两线之间、伪九号回撤、清道夫补位等);再加控球循环、第二落点、直接打法三张战术图。</li>" +
      "<li>2026-11-30 · 规则卡加「近年修订」:10 条规则补上真正改过的条款与年份(手球 2019/20 与 2021/22、门将持球 8 秒、五个换人名额转正、补时逐项计时、点球门将单脚、球门球出禁区不再要求离开等),详情页里按时间轴排,翻旧印象时能直接对上。顺手修了两处与现行规则不一致的旧说法(换人离场点、球门球何时进入比赛)。</li>" +
      "<li>2026-11-30 · 错题按节奏回来:错 1 次隔 1 天、2 次隔 3 天、3 次以上隔 7 天,到点的题进「该复习 N」入口,首页的入口按钮也会换成这个数字。答对一次即从错题本移出,不再出现在待复习里。</li>" +
      "<li>2026-11-30 · 裁判向题目从 6 道补到 28 道:专门考边界情形——防守方主动触球后的越位、拉拽与抢球两种破坏单刀的区别、点球二次触球、球门球新规、双方人数不等的点球大战、球触裁判后进球。测验中心相应加了「只做裁判」一档。</li>" +
      "<li>2026-11-29 · 列表卡减负:卡片不再重复分组标题里已经写过的分类(左侧那道色条还在),难度、随堂题数与箭头收进同一行,题数写成「2 题」,摘要截到两行。规则百科与术语词典一屏里卡片高度齐了,不用一张张读满。</li>" +
      "<li>2026-11-28 · 整体降密度:背景草茬间距 30→52px、透明度减半,中圈再淡一档,两侧禁区弧去掉;卡片最小宽 260→300(1440 屏从 4 列变 3 列)、卡片间距 14→18;页头留白 56/28→72/36;首页四个统计方块收成一行细字,hero 下面那条绿色球场带删掉(背景里已经有一块球场);关于页的更新日志默认只露最近 8 条,剩下的点「展开全部」再看。</li>" +
      "<li>2026-11-28 · 关于页也铺开了:不再收在 820 宽的正文栏里,改成整幅两栏——内容原则、免责声明、数据与更新、纠错、隐私分两栏并排,更新日志单独成节、两栏流水、条目之间加虚线分隔;正文字号 15→16、行高 1.8,小节标题 17→19。</li>" +
      "<li>2026-11-28 · 背景铺满全站:球场底纹(中线、中圈、两侧禁区弧、四角旗弧加斜向草茬)从首页 hero 里搬出来,做成固定不动的整屏背景层,规则、术语、路径、测验、战术板、详情页都共用同一张,往下翻也不会只剩上半截;首页左右两块同时加宽(右栏 336→480、副标题 54→64 字),中间那条过道收窄一半。</li>" +
      "<li>2026-11-28 · 修错题本不刷新:以前错题本的数字是进测验页时拍的快照,做完题点「看结果」,chip 上的数还是旧的,点进去还会说「这一组暂时没有题目」。现在错题本只走一个入口读写,页面上所有「错题本 N」都直接跟着数据走;结果页会把这一组错的题逐条列出来、标出对应知识点,并给一个「只练错这几题」的按钮;错题按最近答错时间排,每题还记了错过几次。</li>" +
      "<li>2026-11-28 · 边距统一:规则百科、术语词典、学习路径、测验、比赛模拟、战术板都改成首页那套弹性宽度,页头页脚一起对齐,1440 屏左右各留约 43px、1920 屏封顶 1400;学习路径在宽屏下改成两列并排,详情页正文仍收在 720 保持行长。</li>" +
      "<li>2026-11-28 · 首页放宽:内容区改成随视口伸缩——小屏顶满只留内边距,桌面按比例留边,超宽封顶 1400;标题固定两行,大屏放大到 56px;模块卡固定三列(平板两列、手机一列)。</li>" +
      "<li>2026-11-28 · 规则详情页加编号刻度:标题右上方一条 20 格的细刻度尺,当前这条高亮,旁边标出「09 / 20」。编号顺序与规则百科列表一致,翻到哪条都清楚自己站在哪。</li>" +
      "<li>2026-11-28 · 首页换了一层视觉:标题后面铺开整幅球场底纹(中线、中圈、两侧禁区弧、角旗弧,加一层斜向草茬),左右两侧的留白不再空着;左栏补了三个入口——随机一条规则、错题本或十道题、打开战术板——和一条全站阅读进度;六个模块卡各配一个线性图标。</li>" +
      "<li>2026-11-28 · 规则百科改成和术语词典一样的双栏:类别与难度竖排在左、各带条数,搜索框和卡片在右。窄屏下左侧退回页面顶部的一排横向按钮。</li>" +
      "<li>2026-11-28 · 详情页加页内目录:右侧一栏列出这一页的所有小节,跟着滚动走,读到哪一节就亮哪一条,点一下直接跳过去;手机宽度下收成正文上方一行小标签,横着滑。规则页与术语页都有。</li>" +
      "<li>2026-11-28 · 画面改版:" + D.rules.length + " 条规则各配一张内联 SVG 图解(越位线、手球手臂、点球站位、人墙距离、VAR 四类、场地尺寸等),放在详情页标题下方;卡片左侧加一道分类色条,规则 6 类、术语 8 类各一色;首页 hero 下加一条球场带,四个数字改成四格仪表;章节标题加短横线;卡片悬停加一层淡阴影,换页淡入。</li>" +
      "<li>2026-11-28 · 九十分钟改成按局势出题:局面由 9 个扩到 " + D.match.events.length + " 个,其中 8 个带条件——吃红牌才出「十个人怎么踢」,落后两球才出「要不要全线压上」,背了黄牌才出「还能不能放铲」。每题现抽现出,所以同样的选择顺序也会走出不同的比赛。</li>" +
      "<li>2026-11-28 · 阵型演示加「恢复站位」:进攻或防守演示跑完后,一键回到模板的原始站位,对手层一起收起,再点重新看一遍。</li>" +
      "<li>2026-11-28 · 战术板「显示对手」扩成三件事:一是对手阵型可选,8 个模板任意切换,不再写死 4-4-2;二是整体进退分回收、对峙、压上三档,一键看对手把防线推到哪;三是对位连线,给我方每个球员连一条虚线到最近的对手,并把身边最近的对手也在二十米开外的点用红圈标出来,一眼看出哪里是没人管的空当。控制条只在打开对手时出现,平时不占版面;这些状态连同阵型一起存在本机。</li>" +
      "<li>2026-11-28 · 比赛模拟(串联题):测验中心新增「九十分钟」,一场球分九个瞬间——开局逼抢、手球争议、越位、角球防守、补时任意球、体能下降、破坏单刀、点球、收尾。每题三个选择,各自改写比分、士气、体能与吃牌;终场给结果、纠正建议与逐条复盘,复盘里可跳到对应知识点。练的是临场判断,不是背定义。</li>" +
      "<li>2026-11-28 · 阵型攻防演示:8 个阵型术语(4-4-2、4-3-3、4-2-3-1、3-5-2、4-1-4-1、4-4-2 菱形、3-4-3、5-3-2)的站位图下方各加「进攻模拟 / 防守模拟」两个按钮,点击在同块球场上跑一段动画:进攻分后场出球、中场前顶、边路拉开、禁区终结四拍;防守分就地延缓、全队回收、落位成型三拍,并画出对手的站位。动画按阵型模板的实际坐标推演,每个阵型的路线不同。</li>" +
      "<li>2026-11-28 · 术语词典改双栏:类别与难度竖排在左,搜索框与条目在右,类别旁标出条数;窄屏自动回到横向筛选。各模块简介改成更短的口语说法,去掉书面腔。</li>" +
      "<li>2026-11-28 · 题库扩充:新增 79 道题,题量由 143 增至 222,103 个知识点全部至少有 2 题。新题以场景判断为主——给出具体的比赛情形,要求选出正确处理方式,与原有偏定义的题目形成互补。覆盖技术动作、位置角色、阵型、战术、判罚、比赛组织、数据与体能、球迷文化各类。</li>" +
      "<li>2026-11-28 · 战术板球员图标放大:圆点直径由 30 增至 38(按球场坐标计),内部位置缩写与圆点下的自定义名字同步放大,选中虚线环相应外扩;拖动与悬停的判定范围随之变大,手机上更容易点中。</li>" +
      "<li>2026-11-27 · 战术板说明改为折叠:原先占据页面上方的七条说明收成一行可点的小标签,点击才展开该条全文,再点同一个标签收起,同一时间只展开一条。默认全部收起,把版面留给阵型模板与球场。</li>" +
      "<li>2026-11-27 · 首页改版:右上角新增「每日一题」,按当天日期取一道单选题,选项顺序当天固定;答完记在本机,错题自动进错题本,并给出解析与知识点回顾入口。首页标题与简介重写,各模块简介同步改为更短的说明式写法。</li>" +
      "<li>2026-11-27 · 战术板自动保留:阵型、站位与球员名字的每次改动都会即时存进本机浏览器,切到其它模块、刷新页面或下次打开都还是离开时的样子,包括对手显示状态与教学场景的站位。原「保存 / 载入」改为「存快照 / 读快照」,用来另存一份可随时回退的版本。</li>" +
      "<li>2026-11-27 · 战术板改名逻辑修正:改变球员位置时,该球员原先填写的自定义名字会自动清除并给出提示,不会带着旧名字出现在新位置上;切换到另一名球员时,名字输入框立即显示这名球员自己的名字,不再残留上一个人的内容。</li>" +
      "<li>2026-11-27 · 战术板位置编辑:拖动或单击任一球员后出现编辑面板,自动推荐「这个位置最像什么」——把前腰拖到中锋位置会给出中锋 / 影锋 / 影子前锋 / 前腰 四个候选,点一下即可改名;也可以从 19 个位置的下拉里任选。同时支持给球员自定义名字(最多 8 字),名字直接显示在圆点下方。推荐会做镜像处理,对手球员同样适用。</li>" +
      "<li>2026-11-27 · 位置图鉴:战术板页新增 19 个位置的图示卡片,按门将 / 后防 / 中场 / 锋线分组,每张画一张迷你球场,标出该位置的活动区域与常见站位。</li>" +
      "<li>2026-11-27 · 修复:从「阵型与战术」等分组筛选进入详情页后,返回会掉回「全部」。现在筛选与搜索会同步进地址栏,返回按钮与浏览器后退都能回到原来的分类和关键词;刷新页面也不再重置筛选。</li>" +
      "<li>2026-11-27 · 位置训练与饮食:" + D.terms.filter(function (t) { return t.training; }).length + " 个位置角色(门将、中卫、边后卫、边翼卫、边中卫、清道夫、后腰、前腰、边前卫、组织核心、边锋、中锋、伪九号、影子前锋)各补一组「训练方案」(5 项:技术 / 体能 / 对抗 / 阅读 / 恢复,含组次剂量与要点、一周安排)与「饮食建议」(日常、比赛日时间线、该位置最容易踩的坑)。列表卡片标注「训练 + 饮食」。</li>" +
      "<li>2026-11-27 · 结构重整:规则百科与术语词典改为「同类型集中」分组显示——规则按主题分为 " + CAT_ORDER_RULE.length + " 组,术语在 8 个分类下再分 " + GROUP_ORDER.length + " 个小组(阵型模板与战术概念分开)。阵型术语卡与阵型模板列表加入站位缩略图,另有 " + Object.keys(FIGURES).length + " 条术语配示意图。</li>" +
      "<li>2026-11-27 · 战术板增强:阵型选择改为带缩略图的卡片;拖动球员后自动识别并显示当前站位(如 3-3-4),并提示是否偏离模板;悬停球员圆点显示位置中文名与职责;球场背景增加后场/中场/前场与五通道的区域参照线。</li>" +
      "<li>2026-11-27 · 术语卡加深:" + D.terms.length + " 条术语各补「实战里怎么看」(场上的识别信号)与「最容易混淆」(与相邻术语的分界),术语卡正文体量提升约七成。</li>" +
      "<li>2026-11-27 · 规则卡加深:" + D.rules.length + " 条规则各补「裁判现场判断顺序」与「和相邻规则怎么分」,详情页新增两个区块。</li>" +
      "<li>2026-11-27 · 战术板扩充:阵型模板增至 " + D.formations.length + " 个(新增 4-1-4-1、4-4-2 菱形中场、3-4-3、5-3-2),教学场景增至 " + D.scenarios.length + " 个(新增高位逼抢封线、边路套边、反击选向);越位类场景新增可视化越位线;" +
      "术语补 3-4-3 与 5-3-2 两条并配题。</li>" +
      "<li>2026-11-27 · 术语扩至 " + D.terms.length + " 条:新增训练与体能(热身、周期化、敏捷训练、核心力量、恢复)、球迷文化(德比、死忠看台、TIFO、客场文化)、比赛组织与数据指标补充,同步新增 24 道配套题。</li>" +
      "<li>2026-11-27 · 规则扩至 " + D.rules.length + " 条:补入场地球场、人数换人、死球活球、DOGSO、严重犯规、裁判权限、VAR 流程、点球大战、任意球执行、官员判罚;学习路径增至 " + D.paths.length + " 条。</li>" +
      "<li>2026-11 · 站点上线:首发 10 张规则卡、36 张术语卡、40 道题、2 条学习路径、4 个阵型模板、2 个战术教学场景。</li>" +
      "</ul>" +
      '<button class="log-more" id="log-more" type="button"></button>' +
      "</section></div>";

    /* 日志条目在数据里固定写成「日期 · 正文」,渲染后再把日期单独包一层,方便上色 */
    const log = app.querySelector(".log");
    if (log) {
      log.innerHTML = log.innerHTML.replace(
        /<li>(\d{4}-\d{2}(?:-\d{2})?) · /g,
        '<li><span class="log-date">$1</span> '
      );
    }

    /* 默认只露 8 条,按钮展开全部 */
    const more = app.querySelector("#log-more");
    const total = log ? log.querySelectorAll("li").length : 0;
    if (more && total > 8) {
      more.textContent = "展开全部 " + total + " 条";
      more.addEventListener("click", function () {
        const open = log.classList.toggle("is-open");
        more.textContent = open ? "收起" : "展开全部 " + total + " 条";
      });
    } else if (more) {
      more.remove();
    }
  }

  /* ---------- 首页 · 每日一题 ---------- */

  const KEY_DAILY = "fb.daily";

  /* 同一天进来必须是同一道题、同一个选项顺序,所以乱序不用 Math.random,改用当天日期当种子 */
  function dailySeed() {
    const d = new Date();
    const key = d.getFullYear() + "-" + (d.getMonth() + 1) + "-" + d.getDate();
    let h = 2166136261;
    for (let i = 0; i < key.length; i++) {
      h ^= key.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return {
      key: key,
      seed: Math.abs(h),
      month: d.getMonth() + 1,
      day: d.getDate(),
      week: "日一二三四五六".charAt(d.getDay())
    };
  }

  function dailyOrder(q, seed) {
    const n = q.options.length;
    const arr = [];
    for (let i = 0; i < n; i++) arr.push(i);
    if (q.type === "tf") return arr;
    let s = seed || 1;
    for (let i = n - 1; i > 0; i--) {
      s = (s * 1103515245 + 12345) % 2147483648;
      const j = s % (i + 1);
      const t = arr[i];
      arr[i] = arr[j];
      arr[j] = t;
    }
    return arr;
  }

  function paintDaily() {
    const box = document.getElementById("daily");
    if (!box) return;
    const st = dailySeed();
    /* 优先出单选题,判断题只有两个选项,放在这张卡上信息量偏低 */
    const dailyPool = D.questions.filter(function (x) { return x.type === "single"; });
    const list = dailyPool.length ? dailyPool : D.questions;
    const q = list[st.seed % list.length];
    const order = dailyOrder(q, st.seed);
    const kp = pool[q.kp];
    const letters = "ABCDEFGH";
    const saved = store.get(KEY_DAILY, null);
    const pick = saved && saved.date === st.key && saved.qid === q.id && typeof saved.pick === "number" ? saved.pick : null;

    const opts = order
      .map(function (orig, pos) {
        let cls = "dopt";
        if (pick !== null) {
          if (orig === q.answer) cls += " is-ok";
          else if (orig === pick) cls += " is-no";
        }
        return (
          '<button class="' + cls + '" data-orig="' + orig + '"' + (pick !== null ? " disabled" : "") + ">" +
          '<span class="dopt-key">' + (q.type === "tf" ? (pos === 0 ? "○" : "×") : letters.charAt(pos)) + "</span>" +
          "<span>" + esc(q.options[orig]) + "</span></button>"
        );
      })
      .join("");

    const fb =
      pick === null
        ? ""
        : '<div class="daily-fb' + (pick === q.answer ? "" : " is-no") + '"><b>' + (pick === q.answer ? "正确" : "不对") + "</b>" + esc(q.why) +
          (kp ? '<br><a class="daily-link" href="#/' + (kp.kind === "rule" ? "rules/" : "terms/") + kp.id + '">回顾:' + esc(kp.title) + "</a>" : "") +
          "</div>";

    box.innerHTML =
      '<div class="daily-head"><span class="daily-tag">每日一题</span>' +
      '<span class="daily-date">' + st.month + " 月 " + st.day + " 日 · 周" + st.week + "</span></div>" +
      '<p class="daily-stem">' + esc(q.stem) + "</p>" +
      '<div class="daily-opts">' + opts + "</div>" + fb +
      '<div class="daily-foot"><span>' + (pick === null ? "每天零点换一题" : "明天再来一道") + '</span><a href="#/quiz">更多题目 →</a></div>';

    if (pick === null) {
      Array.from(box.querySelectorAll(".dopt")).forEach(function (btn) {
        btn.addEventListener("click", function () {
          const chosen = Number(btn.dataset.orig);
          store.set(KEY_DAILY, { date: st.key, qid: q.id, pick: chosen });
          if (chosen === q.answer) clearWrong(q.id);
          else markWrong(q.id);
          paintDaily();
        });
      });
    }
  }

  /* ---------- 首页 ---------- */

  function renderHome() {
    const seen = seenBook();
    const doneCount = Object.keys(seen).length;
    app.innerHTML =
      '<div class="wrap wrap--home"><section class="hero">' +
      '<div class="hero-copy">' +
      '<p class="eyebrow">原创足球规则与术语学习站</p>' +
      "<h1>条文很短,<br>球场很长。</h1>" +
      '<p class="hero-sub">一条规则配一个场面:场上发生了什么,裁判凭什么这么判。顺读、单查都行;看完有题,阵型还能在战术板上拖开看。</p>' +
      heroActs() +
      heroProg() +
      "</div>" +
      '<aside class="daily" id="daily" aria-label="每日一题"></aside>' +
      "</section></div>" +
      '<div class="wrap wrap--home">' +
      '<p class="stat-line">' +
      '<span class="si"><b>' + D.rules.length + "</b> 条规则</span>" +
      '<span class="si"><b>' + D.terms.length + "</b> 个术语</span>" +
      '<span class="si"><b>' + D.questions.length + "</b> 道练习题</span>" +
      '<span class="si">你已读过 <b>' + doneCount + "</b> 个知识点</span>" +
      "</p>" +
      '<section class="modules">' +
      moduleCard("01", "规则百科", "越位、手球、犯规、红黄牌、VAR。先看场面,再看判罚依据,末尾几道题。", "#/rules", D.rules.length + " 张卡片", "rules") +
      moduleCard("02", "术语词典", "看球、踢球时听到的说法都在这。" + D.terms.filter(function (t) { return t.training; }).length + " 个位置另附训练方案和饮食建议。", "#/terms", D.terms.length + " 个词条", "terms") +
      moduleCard("03", "学习路径", "五条路线,从入门到临场速查。读完一张自己打勾。", "#/paths", D.paths.length + " 条路径 · " + D.paths.reduce(function (n, p) { return n + p.steps.length; }, 0) + " 步", "paths") +
      moduleCard("04", "测验中心", "题对着知识点出,答错有解释,还会进错题本;也能玩一局每局都不重样的比赛模拟。", "#/quiz", D.questions.length + " 道题", "quiz") +
      moduleCard("05", "战术板", D.formations.length + " 个阵型、" + D.scenarios.length + " 个教学场景。圆点随便拖,位置名和球员名都能改,还能叫出一套对手站位逐点对位。", "#/tactics", D.formations.length + " 个阵型", "tactics") +
      moduleCard("06", "关于与来源", "内容哪来的、有哪些免责、写错了去哪儿说。", "#/about", "必读", "about") +
      "</section></div>";

    paintDaily();
  }

  /* ---------- 线性图标 ---------- */

  /* 24 格、1.6 描边,颜色跟随 currentColor,所以明暗主题都自适应 */
  const ICON_PATHS = {
    rules: '<path d="M6.5 3.5h10a2 2 0 0 1 2 2v15h-12a2 2 0 0 1-2-2v-13a2 2 0 0 1 2-2z"/><path d="M8.5 8h6M8.5 11.8h6M8.5 15.6h3.5"/>',
    terms: '<rect x="3.5" y="4.5" width="17" height="15" rx="3"/><path d="M9.2 15.4l2.8-6.8 2.8 6.8"/><path d="M10.4 13.1h3.2"/>',
    paths: '<path d="M4.2 18.4l5.4-6 4 2.6 6.2-8.6"/><circle cx="4.2" cy="18.4" r="1.7"/><circle cx="19.8" cy="6.4" r="1.7"/>',
    quiz: '<rect x="3.5" y="3.5" width="17" height="17" rx="4.5"/><path d="M8.2 12.2l2.7 2.7 4.9-5.1"/>',
    tactics: '<rect x="2.5" y="5" width="19" height="14" rx="2.5"/><path d="M12 5v14"/><circle cx="12" cy="12" r="3"/>',
    about: '<circle cx="12" cy="12" r="8.5"/><path d="M12 11.4V17"/><path d="M12 8.2v.01"/>',
    dice: '<rect x="3.5" y="3.5" width="17" height="17" rx="4"/><circle cx="8.6" cy="8.6" r="1.1"/><circle cx="15.4" cy="15.4" r="1.1"/><circle cx="12" cy="12" r="1.1"/>',
    flag: '<path d="M6 21V4"/><path d="M6 5h10l-1.8 3.6L16 12H6"/>'
  };

  function icon(name, size) {
    const d = size || 22;
    return '<svg class="ico" viewBox="0 0 24 24" width="' + d + '" height="' + d +
      '" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
      (ICON_PATHS[name] || "") + "</svg>";
  }

  /* ---------- 全站背景 ---------- */

  /* 一层球场底纹:中线、中圈、两侧禁区弧、四个角旗弧,外加一层斜向草茬。
     viewBox 按视口比例画(1440×900),slice 裁边铺满,**整屏都盖住**,
     所以不论哪个模块、滚到多下面,背景都是同一张。 */
  function heroBg() {
    return (
      '<div class="hero-bg" aria-hidden="true">' +
      '<svg viewBox="0 0 1440 900" preserveAspectRatio="xMidYMid slice">' +
      '<g stroke="var(--hero-line)" fill="none" stroke-width="1.5">' +
      '<line x1="720" y1="0" x2="720" y2="900" stroke-width="1.8"/>' +
      '<ellipse cx="720" cy="268" rx="108" ry="104" stroke-opacity="0.35"/>' +
      '<circle cx="720" cy="268" r="3.2" fill="var(--hero-line)" stroke="none"/>' +
      '<path d="M0 26 A26 26 0 0 1 26 0"/>' +
      '<path d="M1414 0 A26 26 0 0 1 1440 26"/>' +
      '<path d="M0 874 A26 26 0 0 0 26 900"/>' +
      '<path d="M1414 900 A26 26 0 0 0 1440 874"/>' +
      "</g></svg></div>"
    );
  }

  /* 背景只在启动时画一次:换模块不重绘,也不会跟着页面滚走 */
  function paintBg() {
    const el = document.getElementById("bg");
    if (el) el.innerHTML = heroBg();
  }

  /* 左栏底部的三个入口:填掉两栏高度差,同时把最常用的下一步摆到首屏 */
  function heroActs() {
    const wrong = wrongBook();
    const pick = D.rules[dailySeed().seed % D.rules.length] || D.rules[0];
    const quizText = wrong.length ? "错题本 · " + wrong.length + " 题" : "先做十道题";
    return (
      '<div class="hero-acts">' +
      '<a class="ha ha--main" href="#/rules/' + pick.id + '">' + icon("dice", 15) + "随机一条规则</a>" +
      '<a class="ha" href="#/quiz">' + icon("quiz", 15) + '<span data-wrong-act>' + quizText + "</span></a>" +
      '<a class="ha" href="#/tactics">' + icon("tactics", 15) + "打开战术板</a>" +
      "</div>"
    );
  }

  /* 入口下面一条全站进度:填掉两栏剩余的高度差,也给个"读完"的目标 */
  function heroProg() {
    const total = D.rules.length + D.terms.length;
    const done = Object.keys(seenBook()).length;
    const pct = total ? Math.round((done / total) * 100) : 0;
    return (
      '<div class="hero-prog">' +
      '<span class="hp-t">已读 <b>' + done + "</b> / " + total + " 个知识点</span>" +
      '<span class="hp-bar"><i style="width:' + pct + '%"></i></span>' +
      '<span class="hp-p">' + pct + "%</span></div>"
    );
  }

  function moduleCard(idx, title, desc, href, meta, ic) {
    return (
      '<a class="module" href="' + href + '">' +
      '<span class="module-head"><span class="module-ico">' + icon(ic, 22) + '</span>' +
      '<span class="module-idx">' + idx + "</span></span>" +
      "<h2>" + esc(title) + "</h2>" +
      "<p>" + esc(desc) + "</p>" +
      '<span class="module-meta">' + esc(meta) + "</span></a>"
    );
  }

  /* ---------- 路由 ---------- */

  function parseHash() {
    const raw = location.hash.replace(/^#/, "") || "/";
    const sp = raw.split("?");
    const seg = sp[0].split("/").filter(Boolean);
    const query = {};
    (sp[1] || "").split("&").forEach(function (kv) {
      if (!kv) return;
      const i = kv.indexOf("=");
      const k = i < 0 ? kv : kv.slice(0, i);
      const v = i < 0 ? "" : kv.slice(i + 1);
      query[decodeURIComponent(k)] = decodeURIComponent(v);
    });
    return { seg: seg, query: query, raw: raw };
  }

  function render() {
    stopDemo();
    stopToc();
    const { seg } = parseHash();
    const head = seg[0] || "";
    const id = seg[1];

    if (head === "" ) renderHome();
    else if (head === "rules" && !id) renderList("rule");
    else if (head === "rules" && id) renderRule(id);
    else if (head === "terms" && !id) renderList("term");
    else if (head === "terms" && id) renderTerm(id);
    else if (head === "paths") renderPaths();
    else if (head === "quiz") renderQuizHome();
    else if (head === "match") renderMatch();
    else if (head === "tactics") renderTactics();
    else if (head === "about") renderAbout();
    else renderNotFound();

    paintNav(head);
    /* 每次换页都按当前数据刷一遍「错题本 / 该复习」,首屏文案不会停在旧值上 */
    paintWrongCount();
    window.scrollTo(0, 0);
  }

  function paintNav(head) {
    /* 比赛模拟从测验中心进,导航仍高亮「测验」 */
    const key = head === "match" ? "quiz" : head;
    document.querySelectorAll(".nav a").forEach((a) => {
      const target = a.getAttribute("href").replace("#/", "");
      a.classList.toggle("is-active", target === key);
    });
  }

  function paintFooter() {
    if (!foot) return;
    foot.innerHTML =
      "<p>" + esc(D.meta.disclaimer) + "</p>" +
      "<p>最后整理:" + esc(D.meta.updated) + " · 内容原创改写 · " +
      '<a href="#/about">来源说明与纠错</a></p>';
  }

  window.addEventListener("hashchange", render);
  paintBg();
  paintFooter();
  render();
})();
