// Mode 3: „Wie heißt das?" — 3D Highlight -> Name Recall Quiz (Multiple Choice & Free-Text)
import {
  state,
  on,
  SYSTEM_META,
  REGION_META,
  normalizeSearch,
  formatStructureTitle,
  formatStructureSubtitle,
  getPartKeysForStructure
} from '../state/store.js';
import { progressStore } from '../state/progressStore.js';
import { loadAnatomySystem } from '../viewer/modelLoader.js';
import {
  setHighlights,
  clearHighlights,
  setXrayFocus,
  restoreAllDissection
} from '../viewer/visibility.js';
import { flyToPartKeys } from '../viewer/camera.js';
import { isWasmReady, wasmLevenshtein } from '../viewer/wasmAccel.js';

function esc(s) {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function cleanAnatomicalAnswer(raw) {
  return normalizeSearch(raw)
    .replace(/\b(musculus|musculi|m\.|mm\.|nervus|nervi|n\.|nn\.|os|ossa)\b/g, ' ')
    .replace(/\([ivxlcdm]+\)/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function levenshtein(a, b) {
  if (a === b) return 0;
  if (isWasmReady()) {
    const d = wasmLevenshtein(a, b);
    if (d !== null) return d;
  }
  const m = a.length, n = b.length;
  if (!m) return n;
  if (!n) return m;
  const dp = Array.from({ length: m + 1 }, (_, i) => i);
  for (let j = 1; j <= n; j++) {
    let prev = dp[0];
    dp[0] = j;
    for (let i = 1; i <= m; i++) {
      const tmp = dp[i];
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i] = Math.min(dp[i] + 1, dp[i - 1] + 1, prev + cost);
      prev = tmp;
    }
  }
  return dp[m];
}

function checkFreeTextMatch(inputRaw, structure) {
  const userFull = normalizeSearch(inputRaw).replace(/\s+/g, ' ').trim();
  const userClean = cleanAnatomicalAnswer(inputRaw);
  if (userClean.length < 3) return false;

  const candidates = [
    structure.nameDe,
    structure.nameLa,
    structure.nameEn,
    // Also accept main term before parenthetical clarification, e.g. "Sitzbeinnerv (Ischiasnerv)" -> "Sitzbeinnerv" or "Ischiasnerv"
    ...structure.nameDe.split(/[()/–-]/).map(s => s.trim()).filter(s => s.length >= 4),
    ...structure.nameLa.split(/[()/]/).map(s => s.trim()).filter(s => s.length >= 4)
  ].filter(Boolean);

  for (const cand of candidates) {
    const cNorm = normalizeSearch(cand).replace(/\s+/g, ' ').trim();
    const cClean = cleanAnatomicalAnswer(cand);
    if (!cClean) continue;

    if (userFull === cNorm || userClean === cClean) return true;
    const maxDist = cClean.length >= 12 ? 2 : cClean.length >= 6 ? 1 : 0;
    if (maxDist > 0 && levenshtein(userClean, cClean) <= maxDist) return true;
  }
  return false;
}

export function initNameQuiz() {
  const container = document.getElementById('nameQuizPanelContent');

  let quizSystem = 'all';
  let quizRegion = 'all';
  let answerStyle = 'mc'; // 'mc' (Multiple Choice) | 'text' (Freitext)
  let currentTarget = null;
  let options = [];
  let chosenOptionId = null;
  let typedAnswer = '';
  let isCorrectResult = null;
  let roundResolved = false;
  let sessionCorrect = 0;
  let sessionTotal = 0;
  let recentIds = [];

  function getPool() {
    return state.structures.filter(s => {
      if (state.coreOnly && !s.isCore) return false;
      if (quizSystem !== 'all' && s.system !== quizSystem) return false;
      if (quizRegion !== 'all' && s.region !== quizRegion) return false;
      return true;
    });
  }

  function buildSmartDistractors(target, pool) {
    const others = state.structures.filter(s =>
      s.id !== target.id && (!state.coreOnly || s.isCore)
    );

    // Score candidates so distractors come from same system + same region + nearby in 3D!
    const scored = others.map(s => {
      let score = 0;
      if (s.system === target.system) score += 100;
      if (s.subtype === target.subtype) score += 50;
      if (s.region === target.region) score += 40;
      if (s.centroid && target.centroid) {
        const dist = Math.hypot(
          s.centroid[0] - target.centroid[0],
          s.centroid[1] - target.centroid[1],
          s.centroid[2] - target.centroid[2]
        );
        score += Math.max(0, 30 - dist * 40);
      }
      score += Math.random() * 18;
      return { s, score };
    });

    scored.sort((a, b) => b.score - a.score);
    const topSlice = scored.slice(0, 8).map(x => x.s);
    // Shuffle top 8 and pick 3
    for (let i = topSlice.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [topSlice[i], topSlice[j]] = [topSlice[j], topSlice[i]];
    }
    const four = [target, ...topSlice.slice(0, 3)];
    for (let i = four.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [four[i], four[j]] = [four[j], four[i]];
    }
    return four;
  }

  async function startNextQuestion() {
    const pool = getPool();
    if (!pool.length) {
      currentTarget = null;
      render();
      return;
    }

    const candidates = pool.length > 6 ? pool.filter(s => !recentIds.includes(s.id)) : pool;
    const list = candidates.length ? candidates : pool;
    let totalW = 0;
    const weights = list.map(s => {
      const w = progressStore.getDueWeight(s.id);
      totalW += w;
      return w;
    });
    let r = Math.random() * totalW;
    currentTarget = list[list.length - 1];
    for (let i = 0; i < list.length; i++) {
      r -= weights[i];
      if (r <= 0) {
        currentTarget = list[i];
        break;
      }
    }

    recentIds.push(currentTarget.id);
    if (recentIds.length > 8) recentIds.shift();

    options = buildSmartDistractors(currentTarget, pool);
    chosenOptionId = null;
    typedAnswer = '';
    isCorrectResult = null;
    roundResolved = false;

    restoreAllDissection(state.viewer);

    if (!state.loadedSystems.has(currentTarget.system)) {
      render(true);
      await loadAnatomySystem(currentTarget.system, state.viewer);
    }

    const targetKeys = getPartKeysForStructure(currentTarget);
    // Ghost surrounding body to 12% X-ray glass & light up the mystery structure in bright gold-cyan!
    setXrayFocus(targetKeys, state.viewer);
    setHighlights(targetKeys, 0xfacc15, 0.72, state.viewer);

    const camKeys = (currentTarget.paired && currentTarget.centroid && Math.abs(currentTarget.centroid[0]) > 0.11)
      ? [targetKeys[0]]
      : targetKeys;
    flyToPartKeys(camKeys, state.viewer, { spread: 2.3 });

    render();
    if (answerStyle === 'text') {
      setTimeout(() => document.getElementById('freeTextQuizInput')?.focus(), 60);
    }
  }

  function submitMC(optionId) {
    if (!currentTarget || roundResolved) return;
    chosenOptionId = optionId;
    roundResolved = true;
    isCorrectResult = optionId === currentTarget.id;
    sessionTotal += 1;
    if (isCorrectResult) sessionCorrect += 1;

    progressStore.recordAttempt(currentTarget.id, isCorrectResult, isCorrectResult ? 3 : 1);

    const targetKeys = getPartKeysForStructure(currentTarget);
    setHighlights(targetKeys, isCorrectResult ? 0x22c55e : 0xfacc15, 0.72, state.viewer);
    render();
  }

  function submitFreeText(rawText) {
    if (!currentTarget || roundResolved) return;
    typedAnswer = rawText;
    roundResolved = true;
    isCorrectResult = checkFreeTextMatch(rawText, currentTarget);
    sessionTotal += 1;
    if (isCorrectResult) sessionCorrect += 1;

    progressStore.recordAttempt(currentTarget.id, isCorrectResult, isCorrectResult ? 4 : 1);

    const targetKeys = getPartKeysForStructure(currentTarget);
    setHighlights(targetKeys, isCorrectResult ? 0x22c55e : 0xfacc15, 0.72, state.viewer);
    render();
  }

  function render(isLoading = false) {
    if (!container) return;

    const sysOptions = `
      <option value="all" ${quizSystem === 'all' ? 'selected' : ''}>Alle Systeme</option>
      <option value="skeletal" ${quizSystem === 'skeletal' ? 'selected' : ''}>🦴 Nur Knochen</option>
      <option value="muscular" ${quizSystem === 'muscular' ? 'selected' : ''}>💪 Nur Muskeln</option>
      <option value="nervous" ${quizSystem === 'nervous' ? 'selected' : ''}>⚡ Nur Nerven</option>
    `;
    const regOptions = `
      <option value="all" ${quizRegion === 'all' ? 'selected' : ''}>Alle Regionen</option>
      ${Object.entries(REGION_META).map(([k, m]) =>
        `<option value="${k}" ${quizRegion === k ? 'selected' : ''}>${esc(m.label)}</option>`
      ).join('')}
    `;

    if (isLoading) {
      container.innerHTML = `<div class="quiz-card"><div class="quiz-loading">Lade 3D-Modell …</div></div>`;
      return;
    }

    if (!currentTarget) {
      container.innerHTML = `
        <div class="quiz-card">
          <div class="quiz-filters">
            <select id="nqSysSelect" class="select-input">${sysOptions}</select>
            <select id="nqRegSelect" class="select-input">${regOptions}</select>
          </div>
          <div class="empty-state">Keine Strukturen im gewählten Filter.</div>
        </div>
      `;
      bindSelects();
      return;
    }

    const sys = SYSTEM_META[currentTarget.system];
    const reg = REGION_META[currentTarget.region];

    container.innerHTML = `
      <div class="quiz-card">
        <div class="quiz-top-bar">
          <span class="quiz-mode-pill">🧠 Namens-Quiz</span>
          <div class="quiz-score-pills">
            <span class="score-pill">Richtig: <strong>${sessionCorrect}/${sessionTotal}</strong></span>
            <span class="score-pill streak-pill">🔥 ${progressStore.data.stats.currentStreak}</span>
          </div>
        </div>

        <div class="quiz-filters">
          <select id="nqSysSelect" class="select-input">${sysOptions}</select>
          <select id="nqRegSelect" class="select-input">${regOptions}</select>
        </div>

        <div class="submode-toggle">
          <button type="button" class="submode-btn ${answerStyle === 'mc' ? 'active' : ''}" data-style="mc">Multiple-Choice (1–4)</button>
          <button type="button" class="submode-btn ${answerStyle === 'text' ? 'active' : ''}" data-style="text">Freitext (DE / LA)</button>
        </div>

        <div class="quiz-prompt-box" style="border-color:${sys.border}">
          <div class="prompt-badges">
            <span class="badge-sys" style="background:${sys.badgeBg};color:${sys.accentLight}">${sys.icon} ${esc(sys.short)}</span>
            <span class="badge-neutral">${esc(reg ? reg.label : '')}</span>
          </div>
          <div class="prompt-question-text">Wie heißt die gelb leuchtende Struktur im 3D-Körper?</div>
          <button type="button" class="btn-ghost-sm" id="btnRefocusMystery">🎯 Kamera erneut auf Struktur richten</button>
        </div>

        ${answerStyle === 'mc' ? `
          <div class="mc-options-list">
            ${options.map((opt, idx) => {
              const oTitle = formatStructureTitle(opt, state.nomenclature);
              const oSub = formatStructureSubtitle(opt, state.nomenclature);
              let cls = 'mc-option';
              if (roundResolved) {
                if (opt.id === currentTarget.id) cls += ' correct';
                else if (opt.id === chosenOptionId) cls += ' wrong';
                else cls += ' dimmed';
              }
              return `
                <button type="button" class="${cls}" data-opt-id="${esc(opt.id)}" ${roundResolved ? 'disabled' : ''}>
                  <span class="mc-key">${idx + 1}</span>
                  <div class="mc-text">
                    <div class="mc-main">${esc(oTitle)}</div>
                    ${oSub ? `<div class="mc-sub">${esc(oSub)}</div>` : ''}
                  </div>
                </button>
              `;
            }).join('')}
          </div>
        ` : `
          <form id="freeTextForm" class="freetext-box">
            <input
              type="text"
              id="freeTextQuizInput"
              class="text-input"
              placeholder="Deutschen oder lateinischen Namen eingeben …"
              value="${esc(typedAnswer)}"
              autocomplete="off"
              ${roundResolved ? 'disabled' : ''}
            />
            ${!roundResolved ? `
              <div class="freetext-actions">
                <button type="submit" class="btn-primary-full">Antwort prüfen</button>
                <button type="button" class="btn-ghost-sm" id="btnGiveUpText">Lösung zeigen</button>
              </div>
            ` : ''}
          </form>
        `}

        ${roundResolved ? `
          <div class="quiz-feedback ${isCorrectResult ? 'correct' : 'wrong'}">
            <div class="fb-headline">
              ${isCorrectResult ? '✅ Richtig erkannt!' : '💡 Richtige Antwort:'}
            </div>
            <div class="fb-answer-de">${esc(currentTarget.nameDe)}</div>
            <div class="fb-latin">${esc(currentTarget.nameLa)}</div>
            <p class="fb-desc">${esc(currentTarget.descriptionDe)}</p>
          </div>
          <button type="button" class="btn-primary-full" id="btnNqNext">Nächste Frage (Enter) →</button>
        ` : ''}
      </div>
    `;

    bindSelects();

    container.querySelectorAll('.submode-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        answerStyle = btn.dataset.style;
        render();
        if (answerStyle === 'text' && !roundResolved) {
          document.getElementById('freeTextQuizInput')?.focus();
        }
      });
    });

    document.getElementById('btnRefocusMystery')?.addEventListener('click', () => {
      const targetKeys = getPartKeysForStructure(currentTarget);
      const camKeys = currentTarget.paired ? [targetKeys[0]] : targetKeys;
      flyToPartKeys(camKeys, state.viewer, { spread: 2.15 });
    });

    container.querySelectorAll('.mc-option').forEach(btn => {
      btn.addEventListener('click', () => submitMC(btn.dataset.optId));
    });

    document.getElementById('freeTextForm')?.addEventListener('submit', e => {
      e.preventDefault();
      const val = document.getElementById('freeTextQuizInput')?.value || '';
      if (!val.trim()) return;
      submitFreeText(val);
    });

    document.getElementById('btnGiveUpText')?.addEventListener('click', () => {
      submitFreeText('');
    });

    document.getElementById('btnNqNext')?.addEventListener('click', () => {
      startNextQuestion();
    });
  }

  function bindSelects() {
    document.getElementById('nqSysSelect')?.addEventListener('change', e => {
      quizSystem = e.target.value;
      startNextQuestion();
    });
    document.getElementById('nqRegSelect')?.addEventListener('change', e => {
      quizRegion = e.target.value;
      startNextQuestion();
    });
  }

  on('nomenclatureChanged', () => {
    if (state.mode === 'namequiz') render();
  });

  on('coreModeChanged', () => {
    if (state.mode === 'namequiz') startNextQuestion();
  });

  return {
    activate() {
      startNextQuestion();
    },
    deactivate() {
      clearHighlights(state.viewer);
      setXrayFocus(null, state.viewer);
    },
    shouldHideHoverLabel() {
      return !roundResolved;
    },
    onKeyDown(event) {
      if (state.mode !== 'namequiz') return;
      if (document.activeElement?.tagName === 'INPUT') {
        return;
      }
      if (!roundResolved && answerStyle === 'mc' && ['1', '2', '3', '4'].includes(event.key)) {
        const idx = Number(event.key) - 1;
        if (options[idx]) {
          event.preventDefault();
          submitMC(options[idx].id);
        }
      } else if (roundResolved && event.key === 'Enter') {
        event.preventDefault();
        startNextQuestion();
      }
    }
  };
}
