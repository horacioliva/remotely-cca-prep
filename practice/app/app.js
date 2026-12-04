(() => {
  "use strict";

  const DATA = window.CCAF_DATA;
  if (!DATA || !Array.isArray(DATA.questions)) {
    document.body.innerHTML = "<p style='padding:32px'>Missing data.js. Run <code>npm run build:data</code>.</p>";
    return;
  }

  const QUESTIONS = DATA.questions;
  const CONCEPTS = DATA.concepts || {};
  const NOTES = DATA.notes || [];
  const DOMAINS = DATA.meta.domains;
  const Q_BY_ID = Object.fromEntries(QUESTIONS.map((q) => [q.id, q]));
  const STORAGE_KEY = "ccaf_prep_kit_progress_v1";
  const LETTERS = ["A", "B", "C", "D", "E"];

  let progress = loadProgress();
  let currentView = "practice";
  let currentNoteId = NOTES[0] ? NOTES[0].id : null;

  // Practice state
  let deck = [];
  let deckIndex = 0;
  let optionOrderCache = {};
  let selectedOrig = new Set();
  let submitted = false;
  let qStartTime = Date.now();
  let qTimerInterval = null;

  // Mock state
  let mockState = null;
  let mockTimerInterval = null;

  const $ = (id) => document.getElementById(id);

  function loadProgress() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const p = JSON.parse(raw);
        return {
          history: p.history || {},
          flagged: p.flagged || {},
          mistakes: Array.isArray(p.mistakes) ? p.mistakes : [],
        };
      }
    } catch (_) {}
    return { history: {}, flagged: {}, mistakes: [] };
  }

  function saveProgress() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(progress));
    } catch (_) {}
    updateHeaderStats();
  }

  function escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function renderInline(text) {
    let html = escapeHtml(text);
    html = html.replace(/`([^`]+)`/g, "<code>$1</code>");
    html = html.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
    html = html.replace(/(^|[^*])\*([^*]+)\*(?!\*)/g, "$1<em>$2</em>");
    html = html.replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
    return html;
  }

  function renderMarkdown(md) {
    if (!md) return "";
    const lines = String(md).split(/\r?\n/);
    let html = "";
    let inCode = false;
    let codeBuf = [];
    let listType = null; // "ul" | "ol"
    let inTable = false;
    let tableRows = [];

    function flushList() {
      if (listType) {
        html += `</${listType}>`;
        listType = null;
      }
    }

    function flushTable() {
      if (!inTable) return;
      html += "<table>";
      tableRows.forEach((row, idx) => {
        if (idx === 1 && row.every((c) => /^[-: ]+$/.test(c))) return;
        const tag = idx === 0 ? "th" : "td";
        html += "<tr>" + row.map((c) => `<${tag}>${renderInline(c)}</${tag}>`).join("") + "</tr>";
      });
      html += "</table>";
      inTable = false;
      tableRows = [];
    }

    for (const rawLine of lines) {
      const line = rawLine.trimEnd();
      if (line.startsWith("```")) {
        flushList();
        flushTable();
        if (inCode) {
          html += `<pre><code>${escapeHtml(codeBuf.join("\n"))}</code></pre>`;
          codeBuf = [];
          inCode = false;
        } else {
          inCode = true;
        }
        continue;
      }
      if (inCode) {
        codeBuf.push(rawLine);
        continue;
      }
      if (/^\|.+\|$/.test(line.trim())) {
        flushList();
        inTable = true;
        tableRows.push(line.trim().slice(1, -1).split("|").map((c) => c.trim()));
        continue;
      } else {
        flushTable();
      }
      if (/^---+$/.test(line.trim())) {
        flushList();
        html += "<hr />";
      } else if (/^#\s+/.test(line)) {
        flushList();
        html += `<h1>${renderInline(line.replace(/^#\s+/, ""))}</h1>`;
      } else if (/^##\s+/.test(line)) {
        flushList();
        html += `<h2>${renderInline(line.replace(/^##\s+/, ""))}</h2>`;
      } else if (/^###\s+/.test(line)) {
        flushList();
        html += `<h3>${renderInline(line.replace(/^###\s+/, ""))}</h3>`;
      } else if (/^####\s+/.test(line)) {
        flushList();
        html += `<h4>${renderInline(line.replace(/^####\s+/, ""))}</h4>`;
      } else if (/^>\s?/.test(line)) {
        flushList();
        html += `<blockquote>${renderInline(line.replace(/^>\s?/, ""))}</blockquote>`;
      } else if (/^[-*]\s+/.test(line)) {
        if (listType !== "ul") {
          flushList();
          html += "<ul>";
          listType = "ul";
        }
        html += `<li>${renderInline(line.replace(/^[-*]\s+/, ""))}</li>`;
      } else if (/^\d+\.\s+/.test(line)) {
        if (listType !== "ol") {
          flushList();
          html += "<ol>";
          listType = "ol";
        }
        html += `<li>${renderInline(line.replace(/^\d+\.\s+/, ""))}</li>`;
      } else if (line.trim() === "") {
        flushList();
      } else {
        flushList();
        html += `<p>${renderInline(line)}</p>`;
      }
    }
    flushList();
    flushTable();
    if (inCode && codeBuf.length) {
      html += `<pre><code>${escapeHtml(codeBuf.join("\n"))}</code></pre>`;
    }
    return html;
  }

  function shuffleArray(arr) {
    const copy = arr.slice();
    for (let i = copy.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
  }

  function formatTime(sec) {
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60);
    return `${m}:${String(s).padStart(2, "0")}`;
  }

  function showToast(msg) {
    const el = $("toast");
    el.textContent = msg;
    el.classList.remove("hidden");
    clearTimeout(showToast._t);
    showToast._t = setTimeout(() => el.classList.add("hidden"), 2600);
  }

  function updateHeaderStats() {
    const entries = Object.values(progress.history);
    const answered = entries.length;
    const right = entries.filter((h) => h.lastCorrect).length;
    const missed = answered - right;

    $("headerStats").textContent = answered
      ? `${answered} / ${QUESTIONS.length} · ${Math.round((right / answered) * 100)}%`
      : `0 / ${QUESTIONS.length}`;

    const badge = $("missedCountBadge");
    badge.textContent = String(missed);
    badge.classList.toggle("hidden", missed === 0);
  }

  function populateTSFilter() {
    const sel = $("filterTS");
    const tsList = Array.from(new Set(QUESTIONS.map((q) => q.ts))).sort((a, b) => {
      const [ad, at] = a.split(".").map(Number);
      const [bd, bt] = b.split(".").map(Number);
      return ad - bd || at - bt;
    });
    for (const ts of tsList) {
      const opt = document.createElement("option");
      opt.value = ts;
      const c = CONCEPTS[ts];
      opt.textContent = c ? `TS ${ts} · ${c.title.slice(0, 42)}` : `TS ${ts}`;
      sel.appendChild(opt);
    }
  }

  // ==================== PRACTICE ====================
  function rebuildDeck(resetIndex = true) {
    const battery = $("filterBattery").value;
    const domain = $("filterDomain").value;
    const ts = $("filterTS").value;
    const status = $("filterStatus").value;
    const shuffleQ = $("toggleShuffleQ").checked;

    let filtered = QUESTIONS.filter((q) => {
      if (battery !== "all" && q.battery !== battery) return false;
      if (domain !== "all" && String(q.domain) !== domain) return false;
      if (ts !== "all" && q.ts !== ts) return false;
      const h = progress.history[q.id];
      if (status === "unanswered" && h) return false;
      if (status === "missed" && (!h || h.lastCorrect !== false)) return false;
      if (status === "flagged" && !progress.flagged[q.id]) return false;
      return true;
    });

    if (shuffleQ) filtered = shuffleArray(filtered);
    deck = filtered;
    if (resetIndex || deckIndex >= deck.length) deckIndex = 0;
    optionOrderCache = {};
    renderCurrentQuestion();
  }

  function getOrderedOptions(q) {
    const doShuffle = $("toggleShuffleOpt").checked;
    if (!optionOrderCache[q.id]) {
      optionOrderCache[q.id] = doShuffle ? shuffleArray(q.options) : q.options.slice();
    }
    return optionOrderCache[q.id];
  }

  function startQuestionTimer() {
    clearInterval(qTimerInterval);
    qStartTime = Date.now();
    const el = $("questionTimer");
    el.textContent = "0:00";
    el.classList.remove("warn", "over");
    qTimerInterval = setInterval(() => {
      if (submitted) return;
      const s = Math.floor((Date.now() - qStartTime) / 1000);
      el.textContent = formatTime(s);
      el.classList.toggle("warn", s >= 90 && s < 120);
      el.classList.toggle("over", s >= 120);
    }, 500);
  }

  function renderCurrentQuestion() {
    if (!deck.length) {
      $("emptyState").classList.remove("hidden");
      $("questionCard").classList.add("hidden");
      $("deckCounter").textContent = "0 questions";
      $("progressFill").style.width = "0%";
      clearInterval(qTimerInterval);
      return;
    }

    $("emptyState").classList.add("hidden");
    $("questionCard").classList.remove("hidden");

    const q = deck[deckIndex];
    selectedOrig = new Set();
    submitted = false;

    $("deckCounter").textContent = `${deckIndex + 1} / ${deck.length}`;
    $("progressFill").style.width = `${((deckIndex + 1) / deck.length) * 100}%`;

    const tags = [
      `<span class="tag">${escapeHtml(q.id)}</span>`,
      `<span class="tag">${escapeHtml(q.batteryLabel)}</span>`,
      `<span class="tag">D${q.domain} · TS ${escapeHtml(q.ts)}</span>`,
    ];
    if (q.selectCount > 1) {
      tags.push(`<span class="tag tag-multi">Select ${q.selectCount}</span>`);
    }
    const prev = progress.history[q.id];
    if (prev) {
      tags.push(prev.lastCorrect ? `<span class="tag tag-right">Correct before</span>` : `<span class="tag tag-wrong">Missed before</span>`);
    }
    $("qBadges").innerHTML = tags.join("");

    const flagBtn = $("flagBtn");
    const isFlagged = !!progress.flagged[q.id];
    flagBtn.classList.toggle("flagged", isFlagged);
    flagBtn.textContent = isFlagged ? "Flagged" : "Flag";

    const scen = $("qScenario");
    if (q.scenario) {
      scen.textContent = q.scenario;
      scen.classList.remove("hidden");
    } else {
      scen.classList.add("hidden");
    }

    $("qStem").innerHTML = renderMarkdown(q.stem);
    updateSelectHint(q);

    const ordered = getOrderedOptions(q);
    const listEl = $("optionsList");
    listEl.innerHTML = "";
    ordered.forEach((opt, idx) => {
      const disp = LETTERS[idx] || String(idx + 1);
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "option-btn" + (q.selectCount > 1 ? " multi" : "");
      btn.dataset.orig = opt.letter;
      btn.innerHTML = `
        <span class="opt-key">${disp}</span>
        <span class="opt-text">${renderInline(opt.text)}</span>
      `;
      btn.addEventListener("click", () => handleOptionClick(q, opt.letter));
      listEl.appendChild(btn);
    });

    $("prevBtn").disabled = deckIndex === 0;
    $("nextBtn").textContent = deckIndex === deck.length - 1 ? "Done" : "Next →";
    const sub = $("submitBtn");
    sub.disabled = true;
    sub.textContent = "Check answer";

    const fb = $("feedbackPanel");
    fb.classList.add("hidden");
    fb.innerHTML = "";
    startQuestionTimer();
  }

  function updateSelectHint(q) {
    const fast = $("toggleFastMode").checked;
    if (q.selectCount > 1) {
      $("qSelectHint").innerHTML = `Choose <strong>${q.selectCount} options</strong> · ${selectedOrig.size} of ${q.selectCount} selected`;
    } else {
      $("qSelectHint").textContent = fast ? "Select 1 option — checks automatically" : "Select 1 option";
    }
  }

  function handleOptionClick(q, origLetter) {
    if (submitted) return;
    if (q.selectCount === 1) {
      selectedOrig.clear();
      selectedOrig.add(origLetter);
    } else {
      if (selectedOrig.has(origLetter)) selectedOrig.delete(origLetter);
      else if (selectedOrig.size < q.selectCount) selectedOrig.add(origLetter);
      else {
        showToast(`Select exactly ${q.selectCount} options.`);
        return;
      }
    }

    $("optionsList").querySelectorAll(".option-btn").forEach((btn) => {
      btn.classList.toggle("selected", selectedOrig.has(btn.dataset.orig));
    });
    updateSelectHint(q);

    const ready = selectedOrig.size === q.selectCount;
    $("submitBtn").disabled = !ready;
    if (ready && $("toggleFastMode").checked) {
      submitCurrentQuestion();
    }
  }

  function submitCurrentQuestion() {
    if (submitted || !deck.length) return;
    const q = deck[deckIndex];
    if (selectedOrig.size !== q.selectCount) return;

    submitted = true;
    const elapsedSec = Math.max(1, Math.round((Date.now() - qStartTime) / 1000));
    const chosenArr = Array.from(selectedOrig).sort();
    const correctArr = q.answers.slice().sort();
    const isCorrect =
      chosenArr.length === correctArr.length &&
      chosenArr.every((v, i) => v === correctArr[i]);

    const ordered = getOrderedOptions(q);
    const origToDisp = {};
    ordered.forEach((opt, idx) => {
      origToDisp[opt.letter] = LETTERS[idx] || opt.letter;
    });

    $("optionsList").querySelectorAll(".option-btn").forEach((btn) => {
      const orig = btn.dataset.orig;
      const isRight = correctArr.includes(orig);
      const isPicked = selectedOrig.has(orig);
      btn.classList.add("locked");
      btn.classList.remove("selected");
      if (isRight && isPicked) {
        btn.classList.add("correct");
        btn.insertAdjacentHTML("beforeend", `<span class="opt-status right">Correct</span>`);
      } else if (isRight && !isPicked) {
        btn.classList.add("missed-correct");
        btn.insertAdjacentHTML("beforeend", `<span class="opt-status right">Missed</span>`);
      } else if (!isRight && isPicked) {
        btn.classList.add("wrong-chosen");
        btn.insertAdjacentHTML("beforeend", `<span class="opt-status wrong">Your pick</span>`);
      }
    });

    const prev = progress.history[q.id] || { attempts: 0, correctCount: 0 };
    progress.history[q.id] = {
      attempts: prev.attempts + 1,
      correctCount: prev.correctCount + (isCorrect ? 1 : 0),
      lastCorrect: isCorrect,
      lastChosenOrigLetters: chosenArr,
      lastTimeSec: elapsedSec,
      updatedAt: new Date().toISOString(),
    };

    if (!isCorrect) {
      progress.mistakes.unshift({
        qid: q.id,
        chosenOrigLetters: chosenArr,
        correctOrigLetters: correctArr,
        ts: q.ts,
        domain: q.domain,
        at: new Date().toISOString(),
      });
      if (progress.mistakes.length > 250) progress.mistakes = progress.mistakes.slice(0, 250);
    }
    saveProgress();

    const sub = $("submitBtn");
    sub.disabled = false;
    sub.textContent = deckIndex === deck.length - 1 ? "View Progress" : "Next question →";

    renderFeedback(q, isCorrect, chosenArr, correctArr, origToDisp, elapsedSec);
  }

  function renderFeedback(q, isCorrect, chosenArr, correctArr, origToDisp, elapsedSec) {
    const fb = $("feedbackPanel");
    const chosenDisp = chosenArr.map((l) => origToDisp[l]).sort().join(", ");
    const correctDisp = correctArr.map((l) => origToDisp[l]).sort().join(", ");
    const concept = CONCEPTS[q.ts];

    const wrongItems = getOrderedOptions(q)
      .filter((opt) => !correctArr.includes(opt.letter))
      .map((opt) => {
        const r = q.wrongReasons && q.wrongReasons[opt.letter];
        return r ? `<li><strong>${origToDisp[opt.letter]}:</strong> ${renderInline(r)}</li>` : "";
      })
      .filter(Boolean)
      .join("");

    const rightItems = Object.keys(q.rightReasons || {}).length
      ? `<ul class="fb-list">` +
        correctArr
          .map((orig) => (q.rightReasons[orig] ? `<li><strong>${origToDisp[orig]}:</strong> ${renderInline(q.rightReasons[orig])}</li>` : ""))
          .join("") +
        `</ul>`
      : "";

    let html = "";
    if (isCorrect) {
      html += `
        <div class="fb-block ok">
          <div class="fb-title"><span>Correct · ${correctDisp}</span><span>${formatTime(elapsedSec)}</span></div>
          <div>${renderInline(q.shortWhy || q.fullWhy)}</div>
          ${q.pattern ? `<div style="margin-top:8px"><strong>Rule:</strong> ${renderInline(q.pattern)}</div>` : ""}
        </div>
      `;
      if (wrongItems || concept || (q.fullWhy && q.fullWhy !== q.shortWhy)) {
        html += `
          <details class="fb-more">
            <summary>Why other options fail &amp; concept note (TS ${escapeHtml(q.ts)})</summary>
            ${q.fullWhy && q.fullWhy !== q.shortWhy ? `<p>${renderInline(q.fullWhy)}</p>` : ""}
            ${rightItems}
            ${wrongItems ? `<ul class="fb-list">${wrongItems}</ul>` : ""}
            ${concept ? `<div class="prose concept-scroll" style="margin-top:14px">${renderMarkdown(concept.body)}</div>` : ""}
          </details>
        `;
      }
    } else {
      const pickedWrong = chosenArr
        .filter((l) => !correctArr.includes(l))
        .map((l) => {
          const r = q.wrongReasons && q.wrongReasons[l];
          return `<li><strong>Option ${origToDisp[l]}:</strong> ${r ? renderInline(r) : "Does not solve the root requirement in this scenario."}</li>`;
        })
        .join("");

      html += `
        <div class="fb-block bad">
          <div class="fb-title"><span>Not quite · Picked ${chosenDisp}, correct is ${correctDisp}</span><span>${formatTime(elapsedSec)}</span></div>
          ${pickedWrong ? `<ul class="fb-list">${pickedWrong}</ul>` : ""}
        </div>
        <div class="fb-block">
          <div class="fb-title"><span>Why ${correctDisp} is right</span></div>
          <div>${renderInline(q.fullWhy || q.shortWhy)}</div>
          ${rightItems}
          ${q.pattern ? `<div style="margin-top:8px"><strong>Exam rule:</strong> ${renderInline(q.pattern)}</div>` : ""}
        </div>
      `;

      if (concept) {
        html += `
          <div class="fb-block concept">
            <div class="fb-title">
              <span>Concept Guide · TS ${escapeHtml(q.ts)} — ${escapeHtml(concept.title)}</span>
            </div>
            <div class="prose concept-scroll">${renderMarkdown(concept.body)}</div>
          </div>
        `;
      }

      if (wrongItems) {
        html += `
          <details class="fb-more">
            <summary>See why every other option is wrong</summary>
            <ul class="fb-list">${wrongItems}</ul>
          </details>
        `;
      }
    }

    fb.innerHTML = html;
    fb.classList.remove("hidden");
  }

  function goNext() {
    if (!deck.length) return;
    if (deckIndex < deck.length - 1) {
      deckIndex += 1;
      renderCurrentQuestion();
      window.scrollTo({ top: 0, behavior: "smooth" });
    } else {
      switchView("progress");
    }
  }

  function goPrev() {
    if (deckIndex > 0) {
      deckIndex -= 1;
      renderCurrentQuestion();
      window.scrollTo({ top: 0, behavior: "smooth" });
    }
  }

  // ==================== TIMED MOCK ====================
  function buildMockDeck(count) {
    const weights = { 1: 0.27, 2: 0.18, 3: 0.20, 4: 0.20, 5: 0.15 };
    const selected = [];
    const used = new Set();

    const score = (q) => {
      let s = progress.history[q.id] ? 0 : 100;
      if (q.battery === "realistic") s += 30;
      else if (q.battery === "official" || q.battery === "multi") s += 25;
      else if (q.battery === "mock") s += 15;
      return s + Math.random() * 10;
    };

    for (let d = 1; d <= 5; d++) {
      const target = Math.max(1, Math.round(count * weights[d]));
      const pool = QUESTIONS.filter((q) => q.domain === d).sort((a, b) => score(b) - score(a));
      for (const q of pool) {
        if (selected.filter((x) => x.domain === d).length >= target) break;
        if (!used.has(q.id)) {
          used.add(q.id);
          selected.push(q);
        }
      }
    }
    while (selected.length > count) selected.pop();
    if (selected.length < count) {
      const rest = QUESTIONS.filter((q) => !used.has(q.id)).sort((a, b) => score(b) - score(a));
      for (const q of rest) {
        if (selected.length >= count) break;
        selected.push(q);
      }
    }
    return shuffleArray(selected);
  }

  function startMock(count, minutes) {
    const items = buildMockDeck(count);
    mockState = {
      items,
      index: 0,
      answers: {},
      flagged: {},
      optOrder: {},
      endTime: Date.now() + minutes * 60 * 1000,
    };
    items.forEach((q) => (mockState.optOrder[q.id] = shuffleArray(q.options)));

    $("mockLobby").classList.add("hidden");
    $("mockResults").classList.add("hidden");
    $("mockActive").classList.remove("hidden");

    clearInterval(mockTimerInterval);
    mockTimerInterval = setInterval(updateMockClock, 500);
    updateMockClock();
    renderMockQuestion();
  }

  function updateMockClock() {
    if (!mockState) return;
    const rem = Math.max(0, Math.floor((mockState.endTime - Date.now()) / 1000));
    const el = $("mockCountdown");
    el.textContent = formatTime(rem);
    el.classList.toggle("warn", rem < 600 && rem > 120);
    el.classList.toggle("over", rem <= 120);
    if (rem <= 0) finishMockExam();
  }

  function renderMockQuestion() {
    const q = mockState.items[mockState.index];
    const total = mockState.items.length;
    const ansCount = mockState.items.filter((i) => (mockState.answers[i.id]?.size || 0) === i.selectCount).length;

    $("mockProgressLabel").textContent = `${mockState.index + 1} / ${total}`;
    $("mockAnsweredLabel").textContent = `${ansCount} answered`;

    const nav = $("mockNavigator");
    nav.innerHTML = "";
    mockState.items.forEach((item, idx) => {
      const dot = document.createElement("button");
      dot.type = "button";
      const isAns = (mockState.answers[item.id]?.size || 0) === item.selectCount;
      dot.className =
        "mock-dot" +
        (idx === mockState.index ? " current" : "") +
        (isAns ? " answered" : "") +
        (mockState.flagged[item.id] ? " flagged" : "");
      dot.textContent = String(idx + 1);
      dot.onclick = () => {
        mockState.index = idx;
        renderMockQuestion();
      };
      nav.appendChild(dot);
    });

    const tags = [`<span class="tag">${escapeHtml(q.id)}</span>`, `<span class="tag">D${q.domain} · TS ${escapeHtml(q.ts)}</span>`];
    if (q.selectCount > 1) tags.push(`<span class="tag tag-multi">Select ${q.selectCount}</span>`);
    $("mockQBadges").innerHTML = tags.join("");

    const flagBtn = $("mockFlagBtn");
    flagBtn.classList.toggle("flagged", !!mockState.flagged[q.id]);
    flagBtn.textContent = mockState.flagged[q.id] ? "Flagged" : "Flag";

    const scen = $("mockQScenario");
    if (q.scenario) {
      scen.textContent = q.scenario;
      scen.classList.remove("hidden");
    } else {
      scen.classList.add("hidden");
    }

    $("mockQStem").innerHTML = renderMarkdown(q.stem);
    const chosen = mockState.answers[q.id] || new Set();
    $("mockQSelectHint").innerHTML =
      q.selectCount > 1
        ? `Choose <strong>${q.selectCount} options</strong> · ${chosen.size} of ${q.selectCount} selected`
        : "Select 1 option";

    const listEl = $("mockOptionsList");
    listEl.innerHTML = "";
    mockState.optOrder[q.id].forEach((opt, idx) => {
      const disp = LETTERS[idx] || String(idx + 1);
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "option-btn" + (q.selectCount > 1 ? " multi" : "") + (chosen.has(opt.letter) ? " selected" : "");
      btn.innerHTML = `<span class="opt-key">${disp}</span><span class="opt-text">${renderInline(opt.text)}</span>`;
      btn.onclick = () => {
        if (!mockState.answers[q.id]) mockState.answers[q.id] = new Set();
        const set = mockState.answers[q.id];
        if (q.selectCount === 1) {
          set.clear();
          set.add(opt.letter);
        } else {
          if (set.has(opt.letter)) set.delete(opt.letter);
          else if (set.size < q.selectCount) set.add(opt.letter);
          else {
            showToast(`Select exactly ${q.selectCount} options.`);
            return;
          }
        }
        renderMockQuestion();
      };
      listEl.appendChild(btn);
    });

    $("mockPrevBtn").disabled = mockState.index === 0;
    $("mockNextBtn").textContent = mockState.index === total - 1 ? "Finish & grade" : "Next →";
  }

  function finishMockExam() {
    if (!mockState) return;
    clearInterval(mockTimerInterval);

    let correct = 0;
    const total = mockState.items.length;
    const domBreak = {};
    for (let d = 1; d <= 5; d++) domBreak[d] = { total: 0, right: 0 };
    const missed = [];

    for (const q of mockState.items) {
      const chosen = Array.from(mockState.answers[q.id] || []).sort();
      const ans = q.answers.slice().sort();
      const ok = chosen.length === ans.length && chosen.every((v, i) => v === ans[i]);
      domBreak[q.domain].total += 1;
      if (ok) {
        correct += 1;
        domBreak[q.domain].right += 1;
      } else {
        missed.push({ q, chosen, ans });
      }
      const prev = progress.history[q.id] || { attempts: 0, correctCount: 0 };
      progress.history[q.id] = {
        attempts: prev.attempts + 1,
        correctCount: prev.correctCount + (ok ? 1 : 0),
        lastCorrect: ok,
        lastChosenOrigLetters: chosen,
        lastTimeSec: 0,
        updatedAt: new Date().toISOString(),
      };
      if (!ok) {
        progress.mistakes.unshift({ qid: q.id, chosenOrigLetters: chosen, correctOrigLetters: ans, ts: q.ts, domain: q.domain, at: new Date().toISOString() });
      }
    }
    saveProgress();

    const scaled = Math.round((correct / total) * 1000);
    const passed = scaled >= 720;

    $("mockActive").classList.add("hidden");
    const resEl = $("mockResults");
    resEl.classList.remove("hidden");

    const domRows = [1, 2, 3, 4, 5]
      .map((d) => {
        const s = domBreak[d];
        const dp = s.total ? Math.round((s.right / s.total) * 100) : 0;
        const cls = dp >= 80 ? "good" : dp >= 65 ? "mid" : "low";
        return `
          <div>
            <div class="domain-row-top">
              <span>D${d} · ${DOMAINS[d].short} <span class="muted">(${DOMAINS[d].weight}%)</span></span>
              <span>${s.right}/${s.total} (${dp}%)</span>
            </div>
            <div class="bar-track"><div class="bar-fill ${cls}" style="width:${dp}%"></div></div>
          </div>
        `;
      })
      .join("");

    const missedHtml = missed.length
      ? missed
          .map(
            ({ q, chosen, ans }) => `
            <div class="fb-block" style="margin-bottom:10px">
              <div class="fb-title"><span>${escapeHtml(q.id)} · TS ${escapeHtml(q.ts)}</span><span>Missed</span></div>
              <p style="margin:6px 0">${renderInline(q.stem)}</p>
              <p class="muted" style="font-size:0.84rem;margin:6px 0"><strong>Picked:</strong> ${chosen.length ? chosen.join(", ") : "None"} · <strong>Correct:</strong> ${ans.join(", ")}</p>
              <p style="font-size:0.88rem;margin:0">${renderInline(q.shortWhy || q.fullWhy)}</p>
            </div>
          `
          )
          .join("")
      : `<p class="muted">Perfect score — zero missed questions.</p>`;

    resEl.innerHTML = `
      <div class="eyebrow">${passed ? "At or above the 720 estimate" : "Below the 720 estimate"}</div>
      <h1>Estimated score: ${scaled} / 1000</h1>
      <p class="muted" style="margin:-8px 0 12px">Raw-percent estimate only (correct &divide; total &times; 1000). Anthropic reports a scaled score and does not publish the conversion. The real benchmark is Anthropic&rsquo;s official practice exam &mdash; aim for 900/1000 there before you book.</p>
      <p class="lead">${correct} of ${total} correct (${Math.round((correct / total) * 100)}%). Missed questions are saved in Progress so you can drill them.</p>
      <div class="btn-row" style="margin-bottom:32px">
        <button class="btn btn-primary" id="mockDrillMissedBtn" type="button">Drill missed questions</button>
        <button class="btn btn-subtle" id="mockNewBtn" type="button">New mock</button>
      </div>
      <div class="panel-block" style="margin-top:0">
        <h2>Domain Breakdown</h2>
        <div class="domain-list">${domRows}</div>
      </div>
      <div class="panel-block">
        <h2>Missed Questions (${missed.length})</h2>
        ${missedHtml}
      </div>
    `;

    $("mockDrillMissedBtn").onclick = () => {
      $("filterBattery").value = "all";
      $("filterDomain").value = "all";
      $("filterTS").value = "all";
      $("filterStatus").value = "missed";
      switchView("practice");
    };
    $("mockNewBtn").onclick = () => {
      mockState = null;
      $("mockResults").classList.add("hidden");
      $("mockLobby").classList.remove("hidden");
    };
  }

  // ==================== STUDY NOTES READER ====================
  function renderNotesSidebar() {
    const groups = ["Start Here", "Domains", "Reference"];
    const sidebar = $("notesSidebar");
    sidebar.innerHTML = "";
    for (const grp of groups) {
      const items = NOTES.filter((n) => n.group === grp);
      if (!items.length) continue;
      const lbl = document.createElement("div");
      lbl.className = "notes-group-label";
      lbl.textContent = grp;
      sidebar.appendChild(lbl);
      for (const note of items) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "note-link" + (note.id === currentNoteId ? " active" : "");
        btn.textContent = note.title;
        btn.onclick = () => {
          currentNoteId = note.id;
          renderNotesSidebar();
          renderNoteContent();
          window.scrollTo({ top: 0, behavior: "smooth" });
        };
        sidebar.appendChild(btn);
      }
    }
  }

  function renderNoteContent() {
    const note = NOTES.find((n) => n.id === currentNoteId) || NOTES[0];
    if (!note) return;
    $("notesReader").innerHTML = `<div class="prose">${renderMarkdown(note.content)}</div>`;
  }

  // ==================== PROGRESS & GAPS ====================
  function renderProgressView() {
    const entries = Object.entries(progress.history);
    const total = entries.length;
    const right = entries.filter(([, h]) => h.lastCorrect).length;
    const missed = total - right;
    const acc = total ? Math.round((right / total) * 100) : 0;

    $("kpiGrid").innerHTML = `
      <div class="stat-cell"><div class="stat-num">${total} / ${QUESTIONS.length}</div><div class="stat-label">Attempted</div></div>
      <div class="stat-cell"><div class="stat-num">${total ? acc + "%" : "—"}</div><div class="stat-label">Accuracy</div></div>
      <div class="stat-cell"><div class="stat-num">${missed}</div><div class="stat-label">Currently missed</div></div>
    `;

    const domStats = {};
    for (let d = 1; d <= 5; d++) domStats[d] = { total: 0, right: 0 };
    const tsStats = {};

    for (const [qid, h] of entries) {
      const q = Q_BY_ID[qid];
      if (!q) continue;
      domStats[q.domain].total += 1;
      if (h.lastCorrect) domStats[q.domain].right += 1;
      if (!tsStats[q.ts]) tsStats[q.ts] = { total: 0, missed: 0, right: 0 };
      tsStats[q.ts].total += 1;
      if (h.lastCorrect) tsStats[q.ts].right += 1;
      else tsStats[q.ts].missed += 1;
    }

    $("domainBars").innerHTML = [1, 2, 3, 4, 5]
      .map((d) => {
        const s = domStats[d];
        const pct = s.total ? Math.round((s.right / s.total) * 100) : 0;
        const cls = !s.total ? "" : pct >= 80 ? "good" : pct >= 65 ? "mid" : "low";
        return `
          <div>
            <div class="domain-row-top">
              <span>D${d} · ${DOMAINS[d].short} <span class="muted">(${DOMAINS[d].weight}%)</span></span>
              <span class="muted">${s.total ? `${s.right}/${s.total} (${pct}%)` : "Not started"}</span>
            </div>
            <div class="bar-track"><div class="bar-fill ${cls}" style="width:${pct}%"></div></div>
          </div>
        `;
      })
      .join("");

    const weakTs = Object.entries(tsStats)
      .filter(([, s]) => s.missed > 0)
      .sort((a, b) => b[1].missed / b[1].total - a[1].missed / a[1].total || b[1].missed - a[1].missed);

    const weakEl = $("weakTsList");
    if (!weakTs.length) {
      weakEl.innerHTML = `<p class="muted">No weak topics yet. Answer questions in Practice or Timed Mock to map your gaps.</p>`;
    } else {
      weakEl.innerHTML = weakTs
        .map(([ts, s]) => {
          const c = CONCEPTS[ts];
          return `
            <div class="gap-row">
              <div>
                <div><strong>TS ${escapeHtml(ts)}</strong> · ${escapeHtml(c ? c.title : "Task Statement " + ts)}</div>
                <div class="gap-row-sub">Missed ${s.missed} of ${s.total}</div>
              </div>
              <div class="btn-row">
                ${c ? `<button class="btn btn-subtle btn-sm" data-concept-ts="${escapeHtml(ts)}">Concept</button>` : ""}
                <button class="btn btn-primary btn-sm" data-drill-ts="${escapeHtml(ts)}">Drill</button>
              </div>
            </div>
          `;
        })
        .join("");

      weakEl.querySelectorAll("[data-concept-ts]").forEach((btn) => {
        btn.onclick = () => openConceptModal(btn.dataset.conceptTs);
      });
      weakEl.querySelectorAll("[data-drill-ts]").forEach((btn) => {
        btn.onclick = () => {
          $("filterBattery").value = "all";
          $("filterDomain").value = "all";
          $("filterTS").value = btn.dataset.drillTs;
          $("filterStatus").value = "all";
          switchView("practice");
        };
      });
    }

    const mEl = $("recentMistakesList");
    const unique = [];
    const seen = new Set();
    for (const m of progress.mistakes) {
      if (seen.has(m.qid) || progress.history[m.qid]?.lastCorrect === true) continue;
      seen.add(m.qid);
      unique.push(m);
      if (unique.length >= 25) break;
    }

    if (!unique.length) {
      mEl.innerHTML = `<p class="muted">No missed questions right now.</p>`;
    } else {
      mEl.innerHTML = unique
        .map((m) => {
          const q = Q_BY_ID[m.qid];
          if (!q) return "";
          return `
            <div class="gap-row">
              <div>
                <div><strong>${escapeHtml(q.id)}</strong> <span class="tag">TS ${escapeHtml(q.ts)}</span></div>
                <div class="gap-row-sub">${escapeHtml(q.stem.replace(/\s+/g, " ").slice(0, 120))}…</div>
              </div>
              <button class="btn btn-subtle btn-sm" data-retry-qid="${escapeHtml(q.id)}">Retry</button>
            </div>
          `;
        })
        .join("");

      mEl.querySelectorAll("[data-retry-qid]").forEach((btn) => {
        btn.onclick = () => {
          const qid = btn.dataset.retryQid;
          $("filterBattery").value = "all";
          $("filterDomain").value = "all";
          $("filterTS").value = "all";
          $("filterStatus").value = "all";
          $("toggleShuffleQ").checked = false;
          switchView("practice");
          const idx = deck.findIndex((x) => x.id === qid);
          if (idx >= 0) {
            deckIndex = idx;
            renderCurrentQuestion();
          }
        };
      });
    }
  }

  function buildGapSummaryText() {
    const entries = Object.entries(progress.history);
    const total = entries.length;
    const right = entries.filter(([, h]) => h.lastCorrect).length;
    const missedEntries = entries.filter(([, h]) => h.lastCorrect === false);
    const lines = [
      `# CCAF Study Gaps (${right}/${total} correct, ${missedEntries.length} missed)`,
      "",
    ];
    for (const [qid, h] of missedEntries) {
      const q = Q_BY_ID[qid];
      if (!q) continue;
      lines.push(`- **${q.id} (TS ${q.ts}):** ${q.stem.replace(/\s+/g, " ").slice(0, 180)} — Picked: ${(h.lastChosenOrigLetters || []).join(", ")} | Correct: ${q.answers.join(", ")}`);
    }
    return lines.join("\n");
  }

  function openConceptModal(ts) {
    const c = CONCEPTS[ts];
    if (!c) return;
    $("modalTsPill").textContent = `TS ${ts} · Domain ${c.domain}`;
    $("modalTsTitle").textContent = c.title;
    $("modalTsBody").innerHTML = renderMarkdown(c.body);
    $("conceptModal").classList.remove("hidden");
  }

  function switchView(view) {
    currentView = view;
    document.querySelectorAll(".nav-item").forEach((b) => {
      b.classList.toggle("active", b.dataset.view === view);
    });
    $("view-practice").classList.toggle("hidden", view !== "practice");
    $("view-mock").classList.toggle("hidden", view !== "mock");
    $("view-notes").classList.toggle("hidden", view !== "notes");
    $("view-progress").classList.toggle("hidden", view !== "progress");

    if (view === "practice") rebuildDeck(true);
    else if (view === "notes") {
      renderNotesSidebar();
      renderNoteContent();
    } else if (view === "progress") renderProgressView();
  }

  function bindEvents() {
    $("brandHomeBtn").onclick = () => switchView("practice");
    document.querySelectorAll(".nav-item").forEach((b) => {
      b.addEventListener("click", () => switchView(b.dataset.view));
    });

    ["filterBattery", "filterDomain", "filterTS", "filterStatus", "toggleShuffleQ"].forEach((id) => {
      $(id).addEventListener("change", () => rebuildDeck(true));
    });

    $("toggleShuffleOpt").addEventListener("change", () => {
      optionOrderCache = {};
      renderCurrentQuestion();
    });
    $("toggleFastMode").addEventListener("change", () => {
      if (deck.length) updateSelectHint(deck[deckIndex]);
    });

    $("resetFiltersBtn").onclick = () => {
      $("filterBattery").value = "all";
      $("filterDomain").value = "all";
      $("filterTS").value = "all";
      $("filterStatus").value = "all";
      rebuildDeck(true);
    };

    $("flagBtn").onclick = () => {
      if (!deck.length) return;
      const q = deck[deckIndex];
      if (progress.flagged[q.id]) delete progress.flagged[q.id];
      else progress.flagged[q.id] = true;
      saveProgress();
      const isF = !!progress.flagged[q.id];
      $("flagBtn").classList.toggle("flagged", isF);
      $("flagBtn").textContent = isF ? "Flagged" : "Flag";
    };

    $("prevBtn").onclick = goPrev;
    $("nextBtn").onclick = goNext;
    $("submitBtn").onclick = () => (submitted ? goNext() : submitCurrentQuestion());

    $("startMockBtn").onclick = () => startMock(60, 120);
    $("startMiniMockBtn").onclick = () => startMock(15, 30);
    $("mockPrevBtn").onclick = () => {
      if (mockState && mockState.index > 0) {
        mockState.index -= 1;
        renderMockQuestion();
      }
    };
    $("mockNextBtn").onclick = () => {
      if (!mockState) return;
      if (mockState.index < mockState.items.length - 1) {
        mockState.index += 1;
        renderMockQuestion();
      } else finishMockExam();
    };
    $("mockFlagBtn").onclick = () => {
      if (!mockState) return;
      const q = mockState.items[mockState.index];
      mockState.flagged[q.id] = !mockState.flagged[q.id];
      renderMockQuestion();
    };
    $("finishMockBtn").onclick = () => {
      if (confirm("Finish and grade the mock exam now?")) finishMockExam();
    };

    $("copyGapBtn").onclick = async () => {
      try {
        await navigator.clipboard.writeText(buildGapSummaryText());
        showToast("Gap summary copied to clipboard.");
      } catch (_) {
        showToast("Could not copy automatically.");
      }
    };

    $("resetProgressBtn").onclick = () => {
      if (!confirm("Reset all saved progress?")) return;
      progress = { history: {}, flagged: {}, mistakes: [] };
      saveProgress();
      renderProgressView();
      showToast("Progress reset.");
    };

    $("closeModalBtn").onclick = () => $("conceptModal").classList.add("hidden");
    $("conceptModal").onclick = (e) => {
      if (e.target === $("conceptModal")) $("conceptModal").classList.add("hidden");
    };

    document.addEventListener("keydown", (e) => {
      if (["SELECT", "INPUT", "TEXTAREA"].includes(e.target.tagName)) return;
      if (!$("conceptModal").classList.contains("hidden")) {
        if (e.key === "Escape") $("conceptModal").classList.add("hidden");
        return;
      }
      if (currentView !== "practice" || !deck.length) return;

      const key = e.key.toUpperCase();
      if (["A", "B", "C", "D", "E"].includes(key) || ["1", "2", "3", "4", "5"].includes(key)) {
        const idx = ["1", "2", "3", "4", "5"].includes(key) ? Number(key) - 1 : LETTERS.indexOf(key);
        const ordered = getOrderedOptions(deck[deckIndex]);
        if (ordered[idx]) {
          e.preventDefault();
          handleOptionClick(deck[deckIndex], ordered[idx].letter);
        }
      } else if (e.key === "Enter") {
        e.preventDefault();
        if (submitted) goNext();
        else submitCurrentQuestion();
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        goNext();
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        goPrev();
      } else if (key === "F") {
        e.preventDefault();
        $("flagBtn").click();
      }
    });
  }

  populateTSFilter();
  bindEvents();
  updateHeaderStats();
  rebuildDeck(true);
})();
