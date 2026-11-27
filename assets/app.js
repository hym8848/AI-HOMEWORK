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
  const KEY_SEEN = "fb.seen";

  const wrongBook = () => store.get(KEY_WRONG, []);
  const seenBook = () => store.get(KEY_SEEN, {});

  function markWrong(id) {
    const list = wrongBook();
    if (!list.includes(id)) {
      list.push(id);
      store.set(KEY_WRONG, list);
    }
  }

  function clearWrong(id) {
    store.set(KEY_WRONG, wrongBook().filter((x) => x !== id));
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

  function card(item) {
    const isRule = item.kind === "rule";
    const base = isRule ? "#/rules/" : "#/terms/";
    const summary = isRule ? item.def : item.one;
    const qn = questionsFor(item.id).length;
    const qs = qn ? qn + " 道随堂题" : isRule ? "暂无随堂题" : "术语卡";
    return (
      '<a class="kcard" href="' + base + item.id + '">' +
      '<div class="kcard-top"><span class="' + badgeClass(item.level) + '">' + levelName(item.level) + "</span>" +
      "<span>" + esc(item.cat) + "</span></div>" +
      "<h3>" + esc(item.title) + "</h3>" +
      "<p>" + esc(summary) + "</p>" +
      '<div class="kcard-foot"><span>' + qs + "</span><span>→</span></div>" +
      "</a>"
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

    function finish() {
      const total = questions.length;
      const pct = Math.round((okCount / total) * 100);
      root.innerHTML =
        '<div class="summary">' +
        '<div class="summary-score">' + okCount + " / " + total + "</div>" +
        "<p>正确率 " + pct + "% · " +
        (pct >= 80 ? "这一组掌握得不错。" : pct >= 50 ? "基本概念有了,细节还需要再过一遍。" : "建议回到对应知识点重读一遍定义。") +
        "</p>" +
        '<div class="quiz-actions" style="justify-content:center">' +
        '<button class="btn btn--primary" id="q-again">再来一遍</button>' +
        "</div></div>";
      const again = root.querySelector("#q-again");
      if (again) {
        again.addEventListener("click", () => {
          idx = 0;
          okCount = 0;
          draw();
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

  function renderList(kind) {
    const isRule = kind === "rule";
    const source = (isRule ? D.rules : D.terms).map((x) => pool[x.id]);
    const cats = ["全部"].concat(Array.from(new Set(source.map((x) => x.cat))));
    const state = { cat: "全部", q: "", level: "all" };

    const title = isRule ? "规则百科" : "术语词典";
    const sub = isRule
      ? "按「比赛怎么进行、什么算犯规、裁判怎么判」组织。每张卡是一个独立知识点,附随堂小测。规则表述为原创改写,细节以 IFAB 最新版为准。"
      : "按「看球、踢球、教球」会遇到的说法分类。每张术语卡给出定义、展开解释、比赛场景和常见误解。";

    app.innerHTML =
      '<div class="wrap"><div class="page-head"><h1>' + title + "</h1>" +
      '<p class="page-sub">' + sub + "</p></div>" +
      '<div class="filters">' +
      '<div class="chips" id="cat-chips">' +
      cats.map((c) => '<button class="chip' + (c === "全部" ? " is-on" : "") + '" data-cat="' + esc(c) + '">' + esc(c) + "</button>").join("") +
      "</div>" +
      '<input class="search" id="q-input" type="search" placeholder="搜索' + (isRule ? "规则" : "术语") + '…">' +
      "</div>" +
      '<div class="chips" style="margin-bottom:20px" id="lv-chips">' +
      '<button class="chip is-on" data-lv="all">全部难度</button>' +
      '<button class="chip" data-lv="basic">入门</button>' +
      '<button class="chip" data-lv="pro">进阶</button>' +
      "</div>" +
      '<div class="card-grid" id="grid"></div></div>';

    const grid = app.querySelector("#grid");

    function paint() {
      const q = state.q.trim().toLowerCase();
      const rows = source.filter((item) => {
        if (state.cat !== "全部" && item.cat !== state.cat) return false;
        if (state.level !== "all" && item.level !== state.level) return false;
        if (!q) return true;
        const hay = [item.title, item.def || item.one, item.cat, (item.tags || []).join(" ")].join(" ").toLowerCase();
        return hay.includes(q);
      });
      grid.innerHTML = rows.length ? rows.map(card).join("") : '<p class="empty">没有匹配的条目,换个关键词试试。</p>';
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

  function relatedLinks(item) {
    const links = (item.related || [])
      .map((id) => pool[id])
      .filter(Boolean)
      .map((r) => '<a class="link-chip" href="#/' + (r.kind === "rule" ? "rules/" : "terms/") + r.id + '">' + esc(r.title) + "</a>");
    return links.length ? '<div class="link-chips">' + links.join("") + "</div>" : '<p class="meta-line">暂无关联条目。</p>';
  }

  function renderRule(id) {
    const r = pool[id];
    if (!r) return renderNotFound();
    markSeen(id);
    const qs = questionsFor(id);
    app.innerHTML =
      '<div class="wrap"><article class="detail">' +
      '<a class="back" href="#/rules">← 规则百科</a>' +
      '<div class="detail-head">' +
      '<span class="' + badgeClass(r.level) + '">' + levelName(r.level) + "</span>" +
      "<h1>" + esc(r.title) + "</h1>" +
      '<div class="meta-line">' + esc(r.cat) + " · 更新于 " + esc(r.updated) + " · 原创改写</div>" +
      "</div>" +
      '<section class="block"><h2>定义</h2><p class="lead-p">' + esc(r.def) + "</p></section>" +
      '<section class="block"><h2>关键判罚条件</h2>' + listOf(r.points, "dot-list") + "</section>" +
      (r.flow && r.flow.length ? '<section class="block"><h2>裁判怎么判 · 现场判断顺序</h2>' + listOf(r.flow, "flow-list") + "</section>" : "") +
      '<section class="block"><h2>例外与边界</h2>' + listOf(r.exceptions, "dot-list") + "</section>" +
      (r.edge && r.edge.length ? '<section class="block"><h2>和相邻规则怎么分</h2>' + listOf(r.edge, "edge-list") + "</section>" : "") +
      '<section class="block"><h2>比赛场景</h2><div class="panel panel--scene"><p>' + esc(r.scene) + "</p></div></section>" +
      '<section class="block"><h2>常见误区</h2><div class="panel panel--warn"><p>' + esc(r.mistakes) + "</p></div></section>" +
      '<section class="block"><h2>关联</h2>' + relatedLinks(r) + "</section>" +
      (qs.length ? '<section class="block"><h2>随堂小测 · ' + qs.length + " 题</h2><div id=\"inline-quiz\"></div></section>" : "") +
      "</article></div>";

    if (qs.length) mountQuiz(app.querySelector("#inline-quiz"), qs, {});
  }

  function renderTerm(id) {
    const t = pool[id];
    if (!t) return renderNotFound();
    markSeen(id);
    const linked = (t.related || []).map((x) => pool[x]).filter(Boolean);
    const ruleLinks = linked.filter((x) => x.kind === "rule");
    const qs = questionsFor(id);
    const cf = t.confuse && t.confuse[0] ? pool[t.confuse[0]] : null;
    const confuseHtml = cf
      ? '<section class="block"><h2>最容易混淆</h2><div class="confuse-row">' +
        '<a class="link-chip" href="#/' + (cf.kind === "rule" ? "rules/" : "terms/") + cf.id + '">' +
        esc(cf.title) + "</a>" +
        '<p class="confuse-text">' + esc(t.confuse[1]) + "</p></div></section>"
      : "";
    app.innerHTML =
      '<div class="wrap"><article class="detail">' +
      '<a class="back" href="#/terms">← 术语词典</a>' +
      '<div class="detail-head">' +
      '<span class="' + badgeClass(t.level) + '">' + levelName(t.level) + "</span>" +
      "<h1>" + esc(t.title) + "</h1>" +
      '<div class="meta-line">' + esc(t.cat) + " · 术语卡</div>" +
      "</div>" +
      '<section class="block"><h2>一句话定义</h2><p class="lead-p">' + esc(t.one) + "</p></section>" +
      '<section class="block"><h2>展开解释</h2><p>' + esc(t.detail) + "</p></section>" +
      (t.watch ? '<section class="block"><h2>实战里怎么看</h2><div class="panel panel--watch"><p>' + esc(t.watch) + "</p></div></section>" : "") +
      '<section class="block"><h2>比赛场景</h2><div class="panel panel--scene"><p>' + esc(t.scene) + "</p></div></section>" +
      '<section class="block"><h2>常见误解</h2><div class="panel panel--warn"><p>' + esc(t.wrong) + "</p></div></section>" +
      confuseHtml +
      '<section class="block"><h2>关联' + (ruleLinks.length ? " · 含相关规则" : "") + "</h2>" + relatedLinks(t) + "</section>" +
      (qs.length ? '<section class="block"><h2>随堂小测 · ' + qs.length + " 题</h2><div id=\"inline-quiz\"></div></section>" : "") +
      "</article></div>";

    if (qs.length) mountQuiz(app.querySelector("#inline-quiz"), qs, {});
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
      '<p class="page-sub">把散落的知识点串成有序的课。读完一张卡片就自动打勾,进度保存在本机浏览器里,不需要注册。</p></div>' +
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
      "</div>";
  }

  /* ---------- 测验中心 ---------- */

  function renderQuizHome() {
    const wrong = wrongBook();
    app.innerHTML =
      '<div class="wrap"><div class="page-head"><h1>测验中心</h1>' +
      '<p class="page-sub">题目全部绑定到具体知识点,答错会告诉你为什么,并给出对应的卡片链接。答错的题会自动进入错题本,答对一次就移出。</p></div>' +
      '<div class="quiz-setup" id="scope">' +
      '<button class="chip is-on" data-scope="random">随机 10 题</button>' +
      '<button class="chip" data-scope="all">全部 ' + D.questions.length + " 题</button>" +
      '<button class="chip" data-scope="basic">只做入门</button>' +
      '<button class="chip" data-scope="pro">只做进阶</button>' +
      '<button class="chip" data-scope="wrong">错题本(' + wrong.length + ")</button>" +
      "</div>" +
      '<div id="quiz-stage"></div></div>';

    const stage = app.querySelector("#quiz-stage");
    const chips = Array.from(app.querySelectorAll("#scope .chip"));

    chips.forEach((btn) => {
      btn.addEventListener("click", () => {
        chips.forEach((b) => b.classList.remove("is-on"));
        btn.classList.add("is-on");
        const scope = btn.dataset.scope;
        let list = D.questions.slice();
        if (scope === "basic" || scope === "pro") list = list.filter((q) => q.level === scope);
        if (scope === "wrong") list = list.filter((q) => wrong.includes(q.id));
        if (scope === "random") list = shuffle(list).slice(0, 10);
        if (!list.length) {
          stage.innerHTML = '<p class="empty">这一组暂时没有题目。先去 <a href="#/rules" style="color:var(--accent)">规则百科</a> 读几张卡片吧。</p>';
          return;
        }
        mountQuiz(stage, list, {});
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

  /* ---------- 战术板 ---------- */

  const PITCH_W = 1050;
  const PITCH_H = 680;
  let board = null;

  function defaultBoard(formationId) {
    const f = D.formations.find((x) => x.id === formationId) || D.formations[0];
    return {
      formation: f.id,
      home: f.slots.map((s) => ({ ...s })),
      away: null,
      lineX: null
    };
  }

  function renderTactics() {
    board = store.get("fb.board", null) || defaultBoard("f-433");
    if (!Array.isArray(board.home)) board = defaultBoard("f-433");

    app.innerHTML =
      '<div class="wrap"><div class="page-head"><h1>战术板</h1>' +
      '<p class="page-sub">拖动圆点调整站位。阵型模板来自通用战术概念,不绑定任何真实球队或球员。保存的站位只存在你自己的浏览器里,不会上传。</p></div>' +
      '<div class="board-toolbar" id="f-bar">' +
      D.formations.map((f) => '<button class="chip" data-f="' + f.id + '">' + esc(f.name) + "</button>").join("") +
      '<button class="chip" data-act="away">显示对手</button>' +
      '<button class="chip" data-act="save">保存</button>' +
      '<button class="chip" data-act="load">载入</button>' +
      '<button class="chip" data-act="reset">重置</button>' +
      "</div>" +
      '<div class="pitch-wrap"><svg class="pitch" id="pitch" viewBox="0 0 ' + PITCH_W + " " + PITCH_H + '" role="img" aria-label="足球战术板"></svg></div>' +
      '<p class="board-note" id="board-note">提示:按住圆点拖动即可调整位置。切换阵型会用模板覆盖当前站位。</p>' +
      '<div id="scenario-area"></div>' +
      '<h2 style="font-size:12px;letter-spacing:.1em;text-transform:uppercase;color:var(--ink-hint);margin:0 0 6px">阵型职责</h2>' +
      '<div class="role-list" id="roles"></div></div>';

    paintBoard();
    paintRoles();
    bindBoard();
    paintScenarios();

    const activeF = app.querySelector('#f-bar .chip[data-f="' + board.formation + '"]');
    if (activeF) activeF.classList.add("is-on");
    if (board.away) {
      const awayBtn = app.querySelector('#f-bar .chip[data-act="away"]');
      if (awayBtn) awayBtn.classList.add("is-on");
    }
  }

  function pitchSvg(inner) {
    const stroke = "var(--pitch-line)";
    return (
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
    svg.innerHTML = pitchSvg(offsideLineMarkup(board.lineX) + home + away);
    const note = document.getElementById("board-note");
    const f = D.formations.find((x) => x.id === board.formation);
    if (note && f) note.textContent = "当前阵型:" + f.name + " · " + f.desc;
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
    return (
      '<g class="player" data-team="' + team + '" data-i="' + i + '" transform="translate(' + cx.toFixed(1) + "," + cy.toFixed(1) + ')">' +
      '<circle r="15" fill="' + fill + '" fill-opacity="0.92" stroke="rgba(0,0,0,.18)" stroke-width="1" />' +
      '<text y="0.5" text-anchor="middle" dominant-baseline="central" font-size="9.5" font-weight="600" fill="#fff">' + esc(label) + "</text>" +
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
      const g = e.target.closest(".player");
      if (!g) return;
      dragging = { team: g.dataset.team, i: Number(g.dataset.i) };
      g.setPointerCapture(e.pointerId);
      e.preventDefault();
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
    });

    svg.addEventListener("pointerup", () => {
      dragging = null;
    });
    svg.addEventListener("pointercancel", () => {
      dragging = null;
    });

    app.querySelectorAll("#f-bar .chip").forEach((btn) => {
      btn.addEventListener("click", () => {
        const f = btn.dataset.f;
        const act = btn.dataset.act;
        if (f) {
          board.formation = f;
          board.lineX = null;
          const tpl = D.formations.find((x) => x.id === f);
          board.home = tpl.slots.map((s) => ({ ...s }));
          if (btn.parentElement) {
            Array.from(btn.parentElement.querySelectorAll(".chip[data-f]")).forEach((b) => b.classList.remove("is-on"));
            btn.classList.add("is-on");
          }
          paintBoard();
          paintRoles();
          return;
        }
        if (act === "away") {
          if (board.away) {
            board.away = null;
            btn.classList.remove("is-on");
          } else {
            const tpl = D.formations.find((x) => x.id === "f-442");
            board.away = tpl.slots.map((s) => ({ ...s, x: 100 - s.x }));
            btn.classList.add("is-on");
          }
          paintBoard();
        }
        if (act === "save") {
          store.set("fb.board", board);
          flash("已保存到本机浏览器。");
        }
        if (act === "load") {
          const saved = store.get("fb.board", null);
          if (saved && Array.isArray(saved.home)) {
            board = saved;
            paintBoard();
            paintRoles();
            flash("已载入上次保存的站位。");
          } else {
            flash("还没有保存过站位。");
          }
        }
        if (act === "reset") {
          board = defaultBoard(board.formation);
          paintBoard();
          paintRoles();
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
      '<h2 style="font-size:12px;letter-spacing:.1em;text-transform:uppercase;color:var(--ink-hint);margin:32px 0 10px">教学场景</h2>' +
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
          lineX: typeof s.lineX === "number" ? s.lineX : null
        };
        paintBoard();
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
      '<p class="page-sub">一个用来自学足球规则与战术的静态站,所有内容原创整理,免费阅读。</p></div>' +
      '<div class="prose">' +
      "<h2>内容原则</h2><ul>" +
      "<li>规则条文用水自己的语言重新表述,不整段复制官方原文。</li>" +
      "<li>术语定义与示例自行组织,案例来自公开比赛的常见情形,不针对具体球队或球员。</li>" +
      "<li>不使用球员照片、俱乐部徽章、联赛标识或比赛视频。</li>" +
      "<li>不提供实时比分、赔率、投注或任何与博彩相关的内容。</li>" +
      "<li>战术示意图只使用通用球场与圆点,不绑定真实阵容。</li>" +
      "</ul>" +
      "<h2>免责声明</h2><p>" + esc(D.meta.disclaimer) + "</p>" +
      "<h2>数据与更新</h2><p>规则卡片与题库的最后整理时间为 " + esc(D.meta.updated) +
      "。足球竞赛规则每年可能会有修订,涉及重大判罚的条目会标注更新时间。若你发现内容与最新规则不符,欢迎指出。" +
      "</p>" +
      "<h2>纠错与反馈</h2><p>发现错误请通过仓库的 Issue 提交(在 GitHub 上打开本项目的 Issues 页面),注明条目名称和你认为正确的表述。所有反馈会人工核对后更新,更新记录见下方更新日志。</p>" +
      "<h2>隐私</h2><p>本站不设账号系统,不收集个人信息。测验进度、错题本和战术板站位全部保存在你本机的浏览器存储(localStorage)中,不会上传到任何服务器。清除浏览器数据即全部删除。</p>" +
      "<h2>更新日志</h2><ul>" +
      "<li>2026-11-27 · 术语卡加深:" + D.terms.length + " 条术语各补「实战里怎么看」(场上的识别信号)与「最容易混淆」(与相邻术语的分界),术语卡正文体量提升约七成。</li>" +
      "<li>2026-11-27 · 规则卡加深:" + D.rules.length + " 条规则各补「裁判现场判断顺序」与「和相邻规则怎么分」,详情页新增两个区块。</li>" +
      "<li>2026-11-27 · 战术板扩充:阵型模板增至 " + D.formations.length + " 个(新增 4-1-4-1、4-4-2 菱形中场、3-4-3、5-3-2),教学场景增至 " + D.scenarios.length + " 个(新增高位逼抢封线、边路套边、反击选向);越位类场景新增可视化越位线;" +
      "术语补 3-4-3 与 5-3-2 两条并配题。</li>" +
      "<li>2026-11-27 · 术语扩至 " + D.terms.length + " 条:新增训练与体能(热身、周期化、敏捷训练、核心力量、恢复)、球迷文化(德比、死忠看台、TIFO、客场文化)、比赛组织与数据指标补充,同步新增 24 道配套题。</li>" +
      "<li>2026-11-27 · 规则扩至 " + D.rules.length + " 条:补入场地球场、人数换人、死球活球、DOGSO、严重犯规、裁判权限、VAR 流程、点球大战、任意球执行、官员判罚;学习路径增至 " + D.paths.length + " 条。</li>" +
      "<li>2026-11 · 站点上线:首发 10 张规则卡、36 张术语卡、40 道题、2 条学习路径、4 个阵型模板、2 个战术教学场景。</li>" +
      "</ul></div></div>";
  }

  /* ---------- 首页 ---------- */

  function renderHome() {
    const seen = seenBook();
    const doneCount = Object.keys(seen).length;
    app.innerHTML =
      '<div class="wrap">' +
      '<section class="hero">' +
      '<p class="eyebrow">原创足球规则与术语学习站</p>' +
      "<h1>把规则条文,翻译成比赛里看得懂的动作。</h1>" +
      '<p class="hero-sub">不背条文。每一条规则都从真实比赛场景讲起,配一张卡片、两三道题和一个能自己拖动的战术板。看到争议判罚时,你能说出依据是什么。</p>' +
      '<div class="stats">' +
      '<div class="stat"><b>' + D.rules.length + "</b><span>条规则卡片</span></div>" +
      '<div class="stat"><b>' + D.terms.length + "</b><span>个术语</span></div>" +
      '<div class="stat"><b>' + D.questions.length + "</b><span>道练习题</span></div>" +
      '<div class="stat"><b>' + doneCount + "</b><span>你已读过的卡片</span></div>" +
      "</div></section>" +
      '<section class="modules">' +
      moduleCard("01", "规则百科", "越位、手球、犯规与红黄牌、VAR,按「怎么判」组织,每条附判罚条件和常见误区。", "#/rules", D.rules.length + " 张卡片") +
      moduleCard("02", "术语词典", "技术动作、位置角色、阵型战术、赛制、数据指标、训练体能与球迷文化,看不懂的词在这里查。", "#/terms", D.terms.length + " 个词条") +
      moduleCard("03", "学习路径", "入门、进阶、裁判向、教练战术向、球迷速查五条路线,读完自动打勾。", "#/paths", D.paths.length + " 条路径") +
      moduleCard("04", "测验中心", "题目绑定到具体知识点,答错给解析、自动进错题本,答对移出。", "#/quiz", D.questions.length + " 道题") +
      moduleCard("05", "战术板", D.formations.length + " 个阵型模板、" + D.scenarios.length + " 个教学场景,配位置职责说明,拖动圆点理解越位线与防线站位。", "#/tactics", D.formations.length + " 个阵型") +
      moduleCard("06", "关于与来源", "内容原则、免责声明、纠错入口和更新日志。", "#/about", "必读") +
      "</section></div>";
  }

  function moduleCard(idx, title, desc, href, meta) {
    return (
      '<a class="module" href="' + href + '">' +
      '<span class="module-idx">' + idx + "</span>" +
      "<h2>" + esc(title) + "</h2>" +
      "<p>" + esc(desc) + "</p>" +
      '<span class="module-meta">' + esc(meta) + "</span></a>"
    );
  }

  /* ---------- 路由 ---------- */

  function parseHash() {
    const raw = location.hash.replace(/^#/, "") || "/";
    const seg = raw.split("/").filter(Boolean);
    return { seg, raw };
  }

  function render() {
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
    else if (head === "tactics") renderTactics();
    else if (head === "about") renderAbout();
    else renderNotFound();

    paintNav(head);
    window.scrollTo(0, 0);
  }

  function paintNav(head) {
    document.querySelectorAll(".nav a").forEach((a) => {
      const target = a.getAttribute("href").replace("#/", "");
      a.classList.toggle("is-active", target === head);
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
  paintFooter();
  render();
})();
