// Mode 2: „Wo liegt …?" — Interactive 3D Spatial Pinpoint Quiz
import {
  state,
  on,
  SYSTEM_META,
  REGION_META,
  formatStructureTitle,
  formatStructureSubtitle,
  getPartKeysForStructure
} from '../state/store.js';
import { progressStore } from '../state/progressStore.js';
import { loadAnatomySystem } from '../viewer/modelLoader.js';
import {
  setHighlights,
  addTempHighlight,
  clearHighlights,
  setXrayFocus,
  setQuizPassthroughSystems,
  restoreAllDissection
} from '../viewer/visibility.js';
import { flyToPartKeys, setPresetView } from '../viewer/camera.js';

function esc(s) {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function initPinpointQuiz() {
  const container = document.getElementById('pinpointPanelContent');

  let quizSystem = 'all';   // 'all' | 'skeletal' | 'muscular' | 'nervous'
  let quizRegion = 'all';   // 'all' | region
  let currentTarget = null;
  let attemptsOnCurrent = 0;
  let roundResolved = false;
  let showHintDesc = false;
  let sessionCorrect = 0;
  let sessionTotal = 0;
  let wrongFeedbackText = '';
  let recentIds = [];

  function getPool() {
    return state.structures.filter(s => {
      if (state.coreOnly && !s.isCore) return false;
      if (quizSystem !== 'all' && s.system !== quizSystem) return false;
      if (quizRegion !== 'all' && s.region !== quizRegion) return false;
      return true;
    });
  }

  function pickWeightedNext(pool) {
    if (!pool.length) return null;
    const candidates = pool.length > 6
      ? pool.filter(s => !recentIds.includes(s.id))
      : pool;
    const list = candidates.length ? candidates : pool;

    let totalWeight = 0;
    const weights = list.map(s => {
      const w = progressStore.getDueWeight(s.id);
      totalWeight += w;
      return w;
    });

    let r = Math.random() * totalWeight;
    for (let i = 0; i < list.length; i++) {
      r -= weights[i];
      if (r <= 0) return list[i];
    }
    return list[list.length - 1];
  }

  async function startNextQuestion() {
    const pool = getPool();
    if (!pool.length) {
      currentTarget = null;
      render();
      return;
    }

    currentTarget = pickWeightedNext(pool);
    recentIds.push(currentTarget.id);
    if (recentIds.length > 8) recentIds.shift();

    attemptsOnCurrent = 0;
    roundResolved = false;
    showHintDesc = false;
    wrongFeedbackText = '';

    // Restore any peeled muscles from previous round & clear highlights
    restoreAllDissection(state.viewer);
    clearHighlights(state.viewer);
    setXrayFocus(null, state.viewer);

    // Ensure the target's 3D system is loaded
    if (!state.loadedSystems.has(currentTarget.system)) {
      render(true);
      await loadAnatomySystem(currentTarget.system, state.viewer);
    }

    // Crucial 3D UX: Make non-target systems translucent X-ray reference guides with raycast passthrough!
    // That way when asking for a Bone or Nerve, muscles appear as 12% glass orientation silhouettes
    // and clicks pass straight through onto the exact bone or nerve!
    const allSys = ['skeletal', 'muscular', 'nervous'];
    const ghostSys = allSys.filter(id => id !== currentTarget.system);
    setQuizPassthroughSystems(ghostSys, state.viewer);

    // Orient camera neutrally toward front or back side where the target generally lives,
    // without zooming in (so the user still has to find WHERE on the body it is!)
    const isBack = currentTarget.centroid && currentTarget.centroid[2] < -0.028;
    setPresetView(isBack ? 'back' : 'front', state.viewer, true);

    render();
  }

  function handleMeshClick(partKey) {
    if (!currentTarget || roundResolved) return;
    if (!partKey) return;

    const info = state.partKeyMap.get(partKey);
    if (!info) return;

    const clickedStructure = info.structure;

    if (clickedStructure.id === currentTarget.id) {
      // HIT!
      roundResolved = true;
      sessionTotal += 1;
      sessionCorrect += 1;
      const rating = attemptsOnCurrent === 0 ? 4 : attemptsOnCurrent === 1 ? 3 : 2;
      progressStore.recordAttempt(currentTarget.id, true, rating);

      const targetKeys = getPartKeysForStructure(currentTarget);
      setQuizPassthroughSystems(null, state.viewer);
      setXrayFocus(targetKeys, state.viewer);
      setHighlights(targetKeys, 0x22c55e, 0.7, state.viewer);
      flyToPartKeys([partKey], state.viewer, { spread: 2.2 });
      wrongFeedbackText = '';
      render();
    } else {
      // Wrong mesh clicked
      attemptsOnCurrent += 1;
      const clickedTitle = `${clickedStructure.nameDe} (${clickedStructure.nameLa})`;
      wrongFeedbackText = `Nicht ganz — du hast auf „${clickedTitle}“ geklickt.`;

      // Flash clicked part crimson red
      addTempHighlight([partKey], 0xef4444, 0.65, state.viewer);
      render();
    }
  }

  function revealSolution() {
    if (!currentTarget || roundResolved) return;
    roundResolved = true;
    sessionTotal += 1;
    progressStore.recordAttempt(currentTarget.id, false, 1);

    const targetKeys = getPartKeysForStructure(currentTarget);
    setQuizPassthroughSystems(null, state.viewer);
    setXrayFocus(targetKeys, state.viewer);
    setHighlights(targetKeys, 0xfacc15, 0.75, state.viewer);

    const camKeys = currentTarget.paired ? [targetKeys[0]] : targetKeys;
    flyToPartKeys(camKeys, state.viewer, { spread: 2.15 });
    render();
  }

  function render(isLoadingModel = false) {
    if (!container) return;

    const sysOptions = `
      <option value="all" ${quizSystem === 'all' ? 'selected' : ''}>Alle Systeme (Knochen, Muskeln & Nerven)</option>
      <option value="skeletal" ${quizSystem === 'skeletal' ? 'selected' : ''}>🦴 Nur Knochen & Skelett</option>
      <option value="muscular" ${quizSystem === 'muscular' ? 'selected' : ''}>💪 Nur Muskeln</option>
      <option value="nervous" ${quizSystem === 'nervous' ? 'selected' : ''}>⚡ Nur Nerven</option>
    `;

    const regOptions = `
      <option value="all" ${quizRegion === 'all' ? 'selected' : ''}>Alle Körperregionen</option>
      ${Object.entries(REGION_META).map(([k, m]) =>
        `<option value="${k}" ${quizRegion === k ? 'selected' : ''}>${esc(m.label)}</option>`
      ).join('')}
    `;

    if (isLoadingModel) {
      container.innerHTML = `
        <div class="quiz-card">
          <div class="quiz-loading">Lade 3D-System für diese Frage …</div>
        </div>
      `;
      return;
    }

    if (!currentTarget) {
      container.innerHTML = `
        <div class="quiz-card">
          <div class="quiz-filters">
            <select id="pinSysSelect" class="select-input">${sysOptions}</select>
            <select id="pinRegSelect" class="select-input">${regOptions}</select>
          </div>
          <div class="empty-state">Keine Strukturen für diese Auswahl verfügbar.</div>
        </div>
      `;
      bindFilterSelects();
      return;
    }

    const sys = SYSTEM_META[currentTarget.system];
    const reg = REGION_META[currentTarget.region];
    const title = formatStructureTitle(currentTarget, state.nomenclature);
    const sub = formatStructureSubtitle(currentTarget, state.nomenclature);
    const wasCorrect = roundResolved && wrongFeedbackText === '' && attemptsOnCurrent < 99 && sessionCorrect > 0;

    container.innerHTML = `
      <div class="quiz-card">
        <div class="quiz-top-bar">
          <span class="quiz-mode-pill">📍 3D-Orts-Quiz</span>
          <div class="quiz-score-pills">
            <span class="score-pill">Treffer: <strong>${sessionCorrect}/${sessionTotal}</strong></span>
            <span class="score-pill streak-pill">🔥 ${progressStore.data.stats.currentStreak}</span>
          </div>
        </div>

        <div class="quiz-filters">
          <select id="pinSysSelect" class="select-input">${sysOptions}</select>
          <select id="pinRegSelect" class="select-input">${regOptions}</select>
        </div>

        <div class="quiz-prompt-box" style="border-color:${sys.border}">
          <div class="prompt-instruction">Finde &amp; klicke im 3D-Körper auf:</div>
          <div class="prompt-badges">
            <span class="badge-sys" style="background:${sys.badgeBg};color:${sys.accentLight}">${sys.icon} ${esc(sys.short)}</span>
            <span class="badge-neutral">${esc(reg ? reg.label : '')}</span>
          </div>
          <h2 class="prompt-target-name">${esc(title)}</h2>
          ${sub ? `<div class="prompt-target-sub">${esc(sub)}</div>` : ''}
          ${currentTarget.paired ? `<div class="prompt-paired-note">Paarig angelegt – linke oder rechte Seite zählt!</div>` : ''}
        </div>

        ${!roundResolved ? `
          <div class="quiz-helper-box">
            <div class="helper-tip">
              💡 <strong>Tipp für tiefe Schichten:</strong> Andere Systeme sind bereits als gläserne Röntgen-Orientierung geschaltet. Liegt ein tiefer Muskel unter einem oberflächlichen Muskel, blende die äußere Schicht mit <kbd>Alt + Klick</kbd> aus!
            </div>
            ${showHintDesc ? `
              <div class="hint-revealed">
                <strong>Hinweis (Beschreibung):</strong> ${esc(currentTarget.descriptionDe)}
              </div>
            ` : `
              <button type="button" class="btn-ghost-sm" id="btnPinHint">💡 Kurzbeschreibung als Hinweis zeigen</button>
            `}
          </div>

          ${wrongFeedbackText ? `
            <div class="quiz-feedback wrong">
              <span>❌ ${esc(wrongFeedbackText)}</span>
            </div>
          ` : ''}

          <div class="quiz-bottom-actions">
            <button type="button" class="btn-secondary" id="btnPinReveal">👁️ Lösung im 3D-Körper zeigen</button>
            <button type="button" class="btn-ghost-sm" id="btnPinSkip">Überspringen →</button>
          </div>
        ` : `
          <div class="quiz-feedback ${attemptsOnCurrent === 0 || wrongFeedbackText === '' ? 'correct' : 'revealed'}">
            <div class="fb-headline">
              ${wrongFeedbackText === '' && sessionTotal > 0 && progressStore.data.stats.currentStreak > 0
                ? `✅ Volltreffer! (${attemptsOnCurrent === 0 ? 'Beim 1. Klick!' : `Nach ${attemptsOnCurrent + 1} Klicks`})`
                : `👁️ Hier liegt: ${esc(currentTarget.nameDe)}`}
            </div>
            <div class="fb-latin">${esc(currentTarget.nameLa)}</div>
            <p class="fb-desc">${esc(currentTarget.descriptionDe)}</p>
          </div>

          <button type="button" class="btn-primary-full" id="btnPinNext">Nächste Struktur suchen (Enter) →</button>
        `}
      </div>
    `;

    bindFilterSelects();

    document.getElementById('btnPinHint')?.addEventListener('click', () => {
      showHintDesc = true;
      render();
    });

    document.getElementById('btnPinReveal')?.addEventListener('click', () => {
      wrongFeedbackText = 'revealed';
      revealSolution();
    });

    document.getElementById('btnPinSkip')?.addEventListener('click', () => {
      startNextQuestion();
    });

    document.getElementById('btnPinNext')?.addEventListener('click', () => {
      startNextQuestion();
    });
  }

  function bindFilterSelects() {
    document.getElementById('pinSysSelect')?.addEventListener('change', e => {
      quizSystem = e.target.value;
      startNextQuestion();
    });
    document.getElementById('pinRegSelect')?.addEventListener('change', e => {
      quizRegion = e.target.value;
      startNextQuestion();
    });
  }

  on('nomenclatureChanged', () => {
    if (state.mode === 'pinpoint') render();
  });

  on('coreModeChanged', () => {
    if (state.mode === 'pinpoint') startNextQuestion();
  });

  return {
    activate() {
      startNextQuestion();
    },
    deactivate() {
      setQuizPassthroughSystems(null, state.viewer);
      clearHighlights(state.viewer);
      setXrayFocus(null, state.viewer);
    },
    onPartClicked(partKey) {
      handleMeshClick(partKey);
    },
    isActiveRound() {
      return Boolean(currentTarget && !roundResolved);
    },
    onEnterKey() {
      if (roundResolved) startNextQuestion();
    }
  };
}
