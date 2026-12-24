// Mode 4: 3D-Synchronized Spaced Repetition Flashcards (Leitner / SM-2)
import {
  state,
  on,
  SYSTEM_META,
  REGION_META,
  SUBTYPE_META,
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
import { flyToPartKeys, setPresetView } from '../viewer/camera.js';

function esc(s) {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function initFlashcardMode() {
  const container = document.getElementById('flashcardPanelContent');

  let deckSystem = 'all';
  let deckRegion = 'all';
  let cardDirection = 'loc_to_name'; // 'loc_to_name' (3D-Ort -> Name) | 'name_to_loc' (Name -> 3D-Ort)
  let currentCard = null;
  let isFlipped = false;
  let cardsReviewed = 0;
  let recentIds = [];

  function getDeck() {
    return state.structures.filter(s => {
      if (state.coreOnly && !s.isCore) return false;
      if (deckSystem !== 'all' && s.system !== deckSystem) return false;
      if (deckRegion !== 'all' && s.region !== deckRegion) return false;
      return true;
    });
  }

  async function loadNextCard() {
    const deck = getDeck();
    if (!deck.length) {
      currentCard = null;
      render();
      return;
    }

    const candidates = deck.length > 6 ? deck.filter(s => !recentIds.includes(s.id)) : deck;
    const list = candidates.length ? candidates : deck;

    let totalW = 0;
    const weights = list.map(s => {
      const w = progressStore.getDueWeight(s.id);
      totalW += w;
      return w;
    });
    let r = Math.random() * totalW;
    currentCard = list[list.length - 1];
    for (let i = 0; i < list.length; i++) {
      r -= weights[i];
      if (r <= 0) {
        currentCard = list[i];
        break;
      }
    }

    recentIds.push(currentCard.id);
    if (recentIds.length > 8) recentIds.shift();
    isFlipped = false;

    restoreAllDissection(state.viewer);

    if (!state.loadedSystems.has(currentCard.system)) {
      render(true);
      await loadAnatomySystem(currentCard.system, state.viewer);
    }

    sync3DForCardState();
    render();
  }

  function sync3DForCardState() {
    if (!currentCard) return;
    const targetKeys = getPartKeysForStructure(currentCard);
    const sys = SYSTEM_META[currentCard.system];
    const camKeys = (currentCard.paired && currentCard.centroid && Math.abs(currentCard.centroid[0]) > 0.11)
      ? [targetKeys[0]]
      : targetKeys;

    if (cardDirection === 'loc_to_name') {
      // Show glowing structure immediately on front so user recalls its name & function!
      setXrayFocus(targetKeys, state.viewer);
      setHighlights(targetKeys, sys.hex, 0.68, state.viewer);
      flyToPartKeys(camKeys, state.viewer, { spread: 2.25 });
    } else {
      // Name -> 3D-Ort: keep body neutral before flip, then fly & glow upon flip!
      if (!isFlipped) {
        clearHighlights(state.viewer);
        setXrayFocus(null, state.viewer);
        setPresetView('front', state.viewer, true);
      } else {
        setXrayFocus(targetKeys, state.viewer);
        setHighlights(targetKeys, sys.hex, 0.72, state.viewer);
        flyToPartKeys(camKeys, state.viewer, { spread: 2.2 });
      }
    }
  }

  function flipCard() {
    if (!currentCard || isFlipped) return;
    isFlipped = true;
    if (cardDirection === 'name_to_loc') {
      sync3DForCardState();
    }
    render();
  }

  function rateCard(rating) {
    if (!currentCard || !isFlipped) return;
    const isGood = rating >= 2;
    progressStore.recordAttempt(currentCard.id, isGood, rating);
    cardsReviewed += 1;
    loadNextCard();
  }

  function render(isLoading = false) {
    if (!container) return;

    const sysOptions = `
      <option value="all" ${deckSystem === 'all' ? 'selected' : ''}>Alle Systeme</option>
      <option value="skeletal" ${deckSystem === 'skeletal' ? 'selected' : ''}>🦴 Knochen</option>
      <option value="muscular" ${deckSystem === 'muscular' ? 'selected' : ''}>💪 Muskeln</option>
      <option value="nervous" ${deckSystem === 'nervous' ? 'selected' : ''}>⚡ Nerven</option>
    `;
    const regOptions = `
      <option value="all" ${deckRegion === 'all' ? 'selected' : ''}>Alle Regionen</option>
      ${Object.entries(REGION_META).map(([k, m]) =>
        `<option value="${k}" ${deckRegion === k ? 'selected' : ''}>${esc(m.label)}</option>`
      ).join('')}
    `;

    if (isLoading) {
      container.innerHTML = `<div class="quiz-card"><div class="quiz-loading">Lade 3D-System …</div></div>`;
      return;
    }

    if (!currentCard) {
      container.innerHTML = `
        <div class="quiz-card">
          <div class="quiz-filters">
            <select id="fcSysSelect" class="select-input">${sysOptions}</select>
            <select id="fcRegSelect" class="select-input">${regOptions}</select>
          </div>
          <div class="empty-state">Keine Karten in diesem Stapel.</div>
        </div>
      `;
      bindSelects();
      return;
    }

    const sys = SYSTEM_META[currentCard.system];
    const reg = REGION_META[currentCard.region];
    const subMeta = SUBTYPE_META[currentCard.subtype];
    const itemProg = progressStore.getItem(currentCard.id);

    container.innerHTML = `
      <div class="quiz-card">
        <div class="quiz-top-bar">
          <span class="quiz-mode-pill">🗂️ 3D-Karteikarten</span>
          <div class="quiz-score-pills">
            <span class="score-pill">Geübt: <strong>${cardsReviewed}</strong></span>
            <span class="score-pill">Stufe: <strong>${itemProg.box}/5</strong></span>
          </div>
        </div>

        <div class="quiz-filters">
          <select id="fcSysSelect" class="select-input">${sysOptions}</select>
          <select id="fcRegSelect" class="select-input">${regOptions}</select>
        </div>

        <div class="submode-toggle">
          <button type="button" class="submode-btn ${cardDirection === 'loc_to_name' ? 'active' : ''}" data-dir="loc_to_name">3D-Ort → Name</button>
          <button type="button" class="submode-btn ${cardDirection === 'name_to_loc' ? 'active' : ''}" data-dir="name_to_loc">Name → 3D-Ort</button>
        </div>

        <div class="flashcard-stage ${isFlipped ? 'flipped' : ''}" style="border-color:${sys.border}">
          <div class="fc-badges">
            <span class="badge-sys" style="background:${sys.badgeBg};color:${sys.accentLight}">${sys.icon} ${esc(sys.short)}</span>
            <span class="badge-neutral">${esc(reg ? reg.label : '')}</span>
            ${subMeta ? `<span class="badge-neutral">${esc(subMeta.label)}</span>` : ''}
          </div>

          ${!isFlipped ? (
            cardDirection === 'loc_to_name' ? `
              <div class="fc-front-prompt">
                <div class="fc-big-icon">🔬</div>
                <h3>Welche Struktur leuchtet gerade im 3D-Körper?</h3>
                <p>Überlege dir den <strong>deutschen / lateinischen Namen</strong> sowie ihre Aufgabe.</p>
              </div>
            ` : `
              <div class="fc-front-prompt">
                <div class="fc-label-small">Stelle dir den genauen Ort im Körper vor:</div>
                <h2 class="fc-front-name">${esc(formatStructureTitle(currentCard, state.nomenclature))}</h2>
                ${formatStructureSubtitle(currentCard, state.nomenclature)
                  ? `<div class="fc-front-sub">${esc(formatStructureSubtitle(currentCard, state.nomenclature))}</div>`
                  : ''}
              </div>
            `
          ) : `
            <div class="fc-back-answer">
              <h2 class="fc-ans-de">${esc(currentCard.nameDe)}</h2>
              <div class="fc-ans-la">${esc(currentCard.nameLa)}</div>
              <div class="fc-desc-box">
                <div class="desc-label">📍 Ort &amp; Funktion</div>
                <p>${esc(currentCard.descriptionDe)}</p>
              </div>
            </div>
          `}
        </div>

        ${!isFlipped ? `
          <button type="button" class="btn-primary-full" id="btnFlipCard">Karte umdrehen &amp; Lösung zeigen (Leertaste)</button>
        ` : `
          <div class="srs-rating-label">Wie gut wusstest du Namen &amp; Ort?</div>
          <div class="srs-buttons-grid">
            <button type="button" class="srs-btn srs-again" data-rate="1">
              <span class="srs-num">1</span>
              <span class="srs-title">Nochmal</span>
              <span class="srs-sub">Sofort</span>
            </button>
            <button type="button" class="srs-btn srs-hard" data-rate="2">
              <span class="srs-num">2</span>
              <span class="srs-title">Schwer</span>
              <span class="srs-sub">Kurz</span>
            </button>
            <button type="button" class="srs-btn srs-good" data-rate="3">
              <span class="srs-num">3</span>
              <span class="srs-title">Gut</span>
              <span class="srs-sub">1–3 Tage</span>
            </button>
            <button type="button" class="srs-btn srs-easy" data-rate="4">
              <span class="srs-num">4</span>
              <span class="srs-title">Leicht</span>
              <span class="srs-sub">Gemeistert ✓</span>
            </button>
          </div>
        `}
      </div>
    `;

    bindSelects();

    container.querySelectorAll('.submode-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        cardDirection = btn.dataset.dir;
        loadNextCard();
      });
    });

    document.getElementById('btnFlipCard')?.addEventListener('click', flipCard);

    container.querySelectorAll('.srs-btn').forEach(btn => {
      btn.addEventListener('click', () => rateCard(Number(btn.dataset.rate)));
    });
  }

  function bindSelects() {
    document.getElementById('fcSysSelect')?.addEventListener('change', e => {
      deckSystem = e.target.value;
      loadNextCard();
    });
    document.getElementById('fcRegSelect')?.addEventListener('change', e => {
      deckRegion = e.target.value;
      loadNextCard();
    });
  }

  on('nomenclatureChanged', () => {
    if (state.mode === 'flashcards') render();
  });

  on('coreModeChanged', () => {
    if (state.mode === 'flashcards') loadNextCard();
  });

  return {
    activate() {
      loadNextCard();
    },
    deactivate() {
      clearHighlights(state.viewer);
      setXrayFocus(null, state.viewer);
    },
    onKeyDown(event) {
      if (state.mode !== 'flashcards') return;
      if (document.activeElement?.tagName === 'INPUT' || document.activeElement?.tagName === 'SELECT') return;
      if (!isFlipped && (event.key === ' ' || event.key === 'Enter')) {
        event.preventDefault();
        flipCard();
      } else if (isFlipped && ['1', '2', '3', '4'].includes(event.key)) {
        event.preventDefault();
        rateCard(Number(event.key));
      }
    }
  };
}
