// Mode 1: 3D-Atlas & Entdecken (Catalog, Search, Dissection & Structure Detail Card)
import {
  state,
  on,
  emit,
  SYSTEM_META,
  REGION_META,
  SUBTYPE_META,
  SIDE_LABELS,
  formatStructureTitle,
  formatStructureSubtitle,
  getPartKeysForStructure,
  getFilteredStructures
} from '../state/store.js';
import { progressStore } from '../state/progressStore.js';
import { loadAnatomySystem } from '../viewer/modelLoader.js';
import {
  setHighlights,
  clearHighlights,
  setXrayFocus,
  hideDissectionParts,
  toggleIsolateStructure,
  setSystemVisibility
} from '../viewer/visibility.js';
import { flyToPartKeys } from '../viewer/camera.js';
import { isWasmReady, wasmFindNearestStructures } from '../viewer/wasmAccel.js';

function esc(s) {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function initExploreMode() {
  const listContainer = document.getElementById('catalogList');
  const countBadge = document.getElementById('catalogCount');
  const searchInput = document.getElementById('catalogSearch');
  const clearSearchBtn = document.getElementById('clearSearchBtn');
  const regionSelect = document.getElementById('filterRegion');
  const subtypeSelect = document.getElementById('filterSubtype');
  const masterySelect = document.getElementById('filterMastery');
  const sysTabs = document.querySelectorAll('[data-sys-filter]');
  const detailPanel = document.getElementById('exploreDetailContent');

  let activeSideFilter = null; // null = both, 'left', 'right'

  function populateSubtypeOptions() {
    if (!subtypeSelect) return;
    const current = state.filters.subtype;
    const sys = state.filters.system;
    let html = `<option value="all">Alle Strukturtypen</option>`;
    for (const [key, meta] of Object.entries(SUBTYPE_META)) {
      if (sys !== 'all' && meta.system !== sys) continue;
      html += `<option value="${key}" ${current === key ? 'selected' : ''}>${esc(meta.label)}</option>`;
    }
    subtypeSelect.innerHTML = html;
  }

  function renderCatalog(keepScroll = false) {
    if (!listContainer) return;
    const filtered = getFilteredStructures(progressStore);
    if (countBadge) {
      countBadge.textContent = `${filtered.length} Strukturen`;
    }

    // Update system filter tab counts
    sysTabs.forEach(btn => {
      const sysKey = btn.dataset.sysFilter;
      btn.classList.toggle('active', state.filters.system === sysKey);
    });

    if (filtered.length === 0) {
      currentFiltered = [];
      renderedCount = 0;
      listContainer.innerHTML = `
        <div class="empty-state">
          <div class="empty-icon">🔍</div>
          <p>Keine Strukturen für diesen Filter gefunden.</p>
          ${state.coreOnly ? `<button class="btn-ghost-sm" id="expandAllHintBtn">Auf Komplett-Atlas (alle 1.526 Strukturen) erweitern</button>` : ''}
        </div>
      `;
      document.getElementById('expandAllHintBtn')?.addEventListener('click', () => {
        state.coreOnly = false;
        const toggle = document.getElementById('coreOnlyToggle');
        if (toggle) toggle.checked = false;
        emit('coreModeChanged', false);
      });
      return;
    }

    // Incremental (chunked) list rendering: only build rows the user can actually see/scroll to
    const prevScroll = listContainer.scrollTop;
    const prevCount = renderedCount;
    currentFiltered = filtered;
    renderedCount = 0;
    listContainer.innerHTML = '';
    appendCatalogRows(keepScroll ? Math.max(CHUNK_SIZE, prevCount) : CHUNK_SIZE);
    listContainer.scrollTop = keepScroll ? prevScroll : 0;
  }

  const CHUNK_SIZE = 60;
  let currentFiltered = [];
  let renderedCount = 0;

  function buildRowHtml(s, selectedId) {
    const sys = SYSTEM_META[s.system];
    const reg = REGION_META[s.region];
    const mastered = progressStore.isMastered(s.id);
    const isSelected = s.id === selectedId;
    const title = formatStructureTitle(s, state.nomenclature);
    const sub = formatStructureSubtitle(s, state.nomenclature);

    return `
        <button type="button" class="catalog-item ${isSelected ? 'selected' : ''}" data-structure-id="${esc(s.id)}">
          <span class="cat-indicator" style="background:${sys.color}"></span>
          <div class="cat-body">
            <div class="cat-title-row">
              <span class="cat-title">${esc(title)}</span>
              ${mastered ? `<span class="cat-mastered" title="Gemeistert">✓</span>` : ''}
            </div>
            ${sub ? `<div class="cat-sub">${esc(sub)}</div>` : ''}
            <div class="cat-meta">
              <span class="cat-tag" style="color:${sys.accentLight};background:${sys.badgeBg}">${sys.short}</span>
              <span class="cat-region">${reg ? reg.short : ''}</span>
              ${s.paired ? `<span class="cat-paired" title="Paarig angelegt (links &amp; rechts)">L/R</span>` : ''}
            </div>
          </div>
        </button>
      `;
  }

  function appendCatalogRows(count) {
    if (!listContainer || renderedCount >= currentFiltered.length) return;
    const end = Math.min(currentFiltered.length, renderedCount + count);
    const selectedId = state.selectedStructureId;
    let html = '';
    for (let i = renderedCount; i < end; i++) html += buildRowHtml(currentFiltered[i], selectedId);
    renderedCount = end;
    listContainer.insertAdjacentHTML('beforeend', html);
  }

  // Ensure a given structure's row exists in the DOM (renders further chunks if needed)
  function ensureRowRendered(structureId) {
    const idx = currentFiltered.findIndex(s => s.id === structureId);
    if (idx >= renderedCount) appendCatalogRows(idx - renderedCount + CHUNK_SIZE);
    return idx >= 0;
  }

  // Cheap selection update: toggle classes instead of rebuilding the whole list
  function updateSelectedRow() {
    if (!listContainer) return;
    listContainer.querySelectorAll('.catalog-item.selected').forEach(el => el.classList.remove('selected'));
    const id = state.selectedStructureId;
    if (!id) return;
    ensureRowRendered(id);
    listContainer.querySelector(`[data-structure-id="${CSS.escape(id)}"]`)?.classList.add('selected');
  }

  listContainer?.addEventListener('scroll', () => {
    if (listContainer.scrollTop + listContainer.clientHeight > listContainer.scrollHeight - 400) {
      appendCatalogRows(CHUNK_SIZE);
    }
  }, { passive: true });

  function findSpatialNeighbors(structure, count = 5) {
    if (!structure.centroid) return [];
    if (isWasmReady() && typeof structure._idx === 'number') {
      const wasmRes = wasmFindNearestStructures(state.structures, structure._idx, count, state.coreOnly);
      if (wasmRes) return wasmRes;
    }
    const [cx, cy, cz] = structure.centroid;
    const pool = state.structures.filter(s =>
      s.id !== structure.id &&
      s.centroid &&
      (!state.coreOnly || s.isCore)
    );
    pool.sort((a, b) => {
      const da = Math.hypot(a.centroid[0] - cx, a.centroid[1] - cy, a.centroid[2] - cz);
      const db = Math.hypot(b.centroid[0] - cx, b.centroid[1] - cy, b.centroid[2] - cz);
      return da - db;
    });
    return pool.slice(0, count);
  }

  function renderDetailCard() {
    if (!detailPanel) return;
    const structure = state.selectedStructureId
      ? state.structureById.get(state.selectedStructureId)
      : null;

    if (!structure) {
      detailPanel.innerHTML = `
        <div class="detail-welcome">
          <div class="welcome-orb">🧬</div>
          <h3>3D-Anatomie-Atlas</h3>
          <p>Klicke direkt auf einen <strong>Knochen</strong>, <strong>Muskel</strong> oder <strong>Nerv</strong> im 3D-Körper oder wähle links einen Eintrag aus dem Katalog.</p>
          <div class="shortcut-tips">
            <div class="tip-row"><kbd>Ziehen</kbd><span>3D-Körper frei drehen</span></div>
            <div class="tip-row"><kbd>Scrollen</kbd><span>Stufenlos hineinzoomen</span></div>
            <div class="tip-row"><kbd>Alt + Klick</kbd><span>Oberflächliche Schicht abtragen</span></div>
            <div class="tip-row"><kbd>R</kbd><span>Alle Schichten wiederherstellen</span></div>
          </div>
        </div>
      `;
      return;
    }

    const sys = SYSTEM_META[structure.system];
    const reg = REGION_META[structure.region];
    const subMeta = SUBTYPE_META[structure.subtype];
    const mastered = progressStore.isMastered(structure.id);
    const isolated = state.isolatedStructureId === structure.id;
    const neighbors = findSpatialNeighbors(structure, 5);

    const sideBadge = activeSideFilter && SIDE_LABELS[activeSideFilter]
      ? ` (${SIDE_LABELS[activeSideFilter]})`
      : '';

    detailPanel.innerHTML = `
      <div class="detail-card">
        <div class="detail-header-badges">
          <span class="badge-sys" style="background:${sys.badgeBg};color:${sys.accentLight};border-color:${sys.border}">
            ${sys.icon} ${esc(sys.label)}
          </span>
          <span class="badge-neutral">${esc(reg ? reg.label : structure.region)}</span>
          ${subMeta ? `<span class="badge-neutral">${esc(subMeta.label)}</span>` : ''}
        </div>

        <div class="detail-names">
          <h2 class="detail-name-de">${esc(structure.nameDe)}${esc(sideBadge)}</h2>
          <div class="detail-name-la-row">
            <span class="detail-name-la">${esc(structure.nameLa)}</span>
            <button type="button" class="btn-icon-tiny" id="speakNameBtn" title="Namen vorlesen">🔊</button>
          </div>
          ${structure.nameEn && structure.nameEn.toLowerCase() !== structure.nameLa.toLowerCase()
            ? `<div class="detail-name-en">EN: ${esc(structure.nameEn)}</div>`
            : ''}
        </div>

        ${structure.paired ? `
          <div class="side-switcher" role="group" aria-label="Körperseite wählen">
            <button type="button" class="side-btn ${!activeSideFilter ? 'active' : ''}" data-side="both">Beide Seiten</button>
            <button type="button" class="side-btn ${activeSideFilter === 'left' ? 'active' : ''}" data-side="left">Links (.l)</button>
            <button type="button" class="side-btn ${activeSideFilter === 'right' ? 'active' : ''}" data-side="right">Rechts (.r)</button>
          </div>
        ` : ''}

        <div class="detail-desc-box">
          <div class="desc-label">📍 Ort im Körper &amp; Funktion</div>
          <p class="detail-desc-text">${esc(structure.descriptionDe)}</p>
        </div>

        <div class="detail-actions-grid">
          <button type="button" class="btn-action" id="btnZoomStructure" title="Kamera auf Struktur zentrieren">
            🎯 Heranzoomen
          </button>
          <button type="button" class="btn-action ${isolated ? 'active' : ''}" id="btnIsolateStructure" title="Nur diese Struktur zeigen (I)">
            🔬 ${isolated ? 'Isolation aufheben' : 'Isolieren'}
          </button>
          <button type="button" class="btn-action" id="btnHideStructure" title="Diese Struktur ausblenden, um tiefere Schichten zu sehen (H)">
            ✂️ Schicht ausblenden
          </button>
          <button type="button" class="btn-action btn-mastery ${mastered ? 'mastered' : ''}" id="btnToggleMastered">
            ${mastered ? '✓ Gemeistert (Gelernt)' : '☆ Als gelernt markieren'}
          </button>
        </div>

        ${neighbors.length ? `
          <div class="detail-neighbors">
            <div class="neighbors-title">Anatomische Nachbarn in 3D-Nähe</div>
            <div class="neighbors-chips">
              ${neighbors.map(n => {
                const nSys = SYSTEM_META[n.system];
                return `
                  <button type="button" class="neighbor-chip" data-neighbor-id="${esc(n.id)}">
                    <span class="chip-dot" style="background:${nSys.color}"></span>
                    <span>${esc(formatStructureTitle(n, state.nomenclature))}</span>
                  </button>
                `;
              }).join('')}
            </div>
          </div>
        ` : ''}
      </div>
    `;

    // Wire up detail card actions
    detailPanel.querySelectorAll('.side-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const s = btn.dataset.side;
        selectStructureInExplore(structure.id, s === 'both' ? null : s, true);
      });
    });

    document.getElementById('speakNameBtn')?.addEventListener('click', () => {
      if ('speechSynthesis' in window) {
        window.speechSynthesis.cancel();
        const u = new SpeechSynthesisUtterance(`${structure.nameDe}. Lateinisch: ${structure.nameLa}`);
        u.lang = 'de-DE';
        u.rate = 0.95;
        window.speechSynthesis.speak(u);
      }
    });

    document.getElementById('btnZoomStructure')?.addEventListener('click', () => {
      const pks = getPartKeysForStructure(structure, activeSideFilter);
      flyToPartKeys(pks, state.viewer, { spread: 2.1 });
    });

    document.getElementById('btnIsolateStructure')?.addEventListener('click', () => {
      toggleIsolateStructure(structure.id, state.viewer);
      renderDetailCard();
    });

    document.getElementById('btnHideStructure')?.addEventListener('click', () => {
      const pks = getPartKeysForStructure(structure, activeSideFilter);
      clearSelectionInExplore();
      hideDissectionParts(pks, state.viewer);
    });

    document.getElementById('btnToggleMastered')?.addEventListener('click', () => {
      progressStore.toggleManualLearned(structure.id);
      renderDetailCard();
      renderCatalog(true);
    });

    detailPanel.querySelectorAll('[data-neighbor-id]').forEach(chip => {
      chip.addEventListener('click', () => {
        selectStructureInExplore(chip.dataset.neighborId, null, true);
      });
    });
  }

  async function selectStructureInExplore(structureId, side = null, flyCamera = true) {
    const structure = state.structureById.get(structureId);
    if (!structure) return;

    // Ensure the structure's 3D system is loaded and visible!
    if (!state.loadedSystems.has(structure.system)) {
      await loadAnatomySystem(structure.system, state.viewer);
    }
    if (!state.systemVisible[structure.system]) {
      setSystemVisibility(structure.system, true, state.viewer);
    }

    // Ensure hidden structure is unhidden if explicitly selected
    const targetKeys = getPartKeysForStructure(structure, side);
    targetKeys.forEach(pk => state.hiddenPartKeys.delete(pk));

    state.selectedStructureId = structureId;
    activeSideFilter = side;
    state.selectedPartKey = side ? targetKeys[0] : null;

    const sys = SYSTEM_META[structure.system];
    if (state.xrayMode && !state.isolatedStructureId) {
      setXrayFocus(targetKeys, state.viewer);
    } else {
      setXrayFocus(null, state.viewer);
    }
    setHighlights(targetKeys, sys.hex, 0.55, state.viewer);

    renderDetailCard();
    updateSelectedRow();

    // Scroll selected catalog item into view gently if present
    const row = listContainer?.querySelector(`[data-structure-id="${CSS.escape(structureId)}"]`);
    row?.scrollIntoView({ block: 'nearest' });

    if (flyCamera) {
      // Frame single side when paired & no side specified so small paired parts (like incus or radial nerve) aren't framed from 2m away!
      const cameraKeys = (structure.paired && !side && structure.centroid && Math.abs(structure.centroid[0]) > 0.12)
        ? [targetKeys[0]]
        : targetKeys;
      flyToPartKeys(cameraKeys, state.viewer, { spread: 2.35 });
    }
  }

  function clearSelectionInExplore() {
    state.selectedStructureId = null;
    state.selectedPartKey = null;
    activeSideFilter = null;
    clearHighlights(state.viewer);
    setXrayFocus(null, state.viewer);
    renderDetailCard();
    updateSelectedRow();
  }

  // Event listeners for catalog controls
  listContainer?.addEventListener('click', e => {
    const btn = e.target.closest('[data-structure-id]');
    if (!btn) return;
    selectStructureInExplore(btn.dataset.structureId, null, true);
  });

  let searchDebounce = null;
  searchInput?.addEventListener('input', e => {
    state.filters.search = e.target.value;
    clearSearchBtn?.classList.toggle('hidden', !state.filters.search);
    // Debounce typing so slow CPUs don't re-filter on every keystroke
    clearTimeout(searchDebounce);
    searchDebounce = setTimeout(() => renderCatalog(), 140);
  });

  clearSearchBtn?.addEventListener('click', () => {
    state.filters.search = '';
    if (searchInput) searchInput.value = '';
    clearSearchBtn.classList.add('hidden');
    renderCatalog();
  });

  sysTabs.forEach(btn => {
    btn.addEventListener('click', () => {
      state.filters.system = btn.dataset.sysFilter;
      state.filters.subtype = 'all';
      populateSubtypeOptions();
      renderCatalog();
    });
  });

  regionSelect?.addEventListener('change', e => {
    state.filters.region = e.target.value;
    renderCatalog();
  });

  subtypeSelect?.addEventListener('change', e => {
    state.filters.subtype = e.target.value;
    renderCatalog();
  });

  masterySelect?.addEventListener('change', e => {
    state.filters.mastery = e.target.value;
    renderCatalog();
  });

  on('catalogLoaded', () => {
    populateSubtypeOptions();
    renderCatalog();
    renderDetailCard();
  });

  on('nomenclatureChanged', () => {
    renderCatalog();
    renderDetailCard();
  });

  on('coreModeChanged', () => {
    renderCatalog();
  });

  on('xrayModeChanged', () => {
    if (state.mode === 'explore' && state.selectedStructureId) {
      const s = state.structureById.get(state.selectedStructureId);
      const keys = getPartKeysForStructure(s, activeSideFilter);
      setXrayFocus(state.xrayMode ? keys : null, state.viewer);
    }
  });

  on('progressChanged', () => {
    if (state.mode === 'explore') {
      renderCatalog(true);
    }
  });

  return {
    activate() {
      setXrayFocus(
        state.xrayMode && state.selectedStructureId
          ? getPartKeysForStructure(state.structureById.get(state.selectedStructureId), activeSideFilter)
          : null,
        state.viewer
      );
      if (state.selectedStructureId) {
        const s = state.structureById.get(state.selectedStructureId);
        if (s) {
          setHighlights(getPartKeysForStructure(s, activeSideFilter), SYSTEM_META[s.system].hex, 0.55, state.viewer);
        }
      } else {
        clearHighlights(state.viewer);
      }
      renderCatalog(true);
      renderDetailCard();
    },
    onPartClicked(partKey) {
      if (!partKey) {
        clearSelectionInExplore();
        return;
      }
      const info = state.partKeyMap.get(partKey);
      if (!info) return;
      // Clicking directly on the 3D mesh selects that side (links/rechts) without violently hijacking camera angle
      selectStructureInExplore(info.structure.id, info.side, false);
    },
    selectById: selectStructureInExplore,
    clearSelection: clearSelectionInExplore
  };
}
