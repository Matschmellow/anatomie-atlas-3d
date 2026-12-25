// Main Application Bootstrapper — AnatomieAtlas 3D (Knochen, Muskeln & Nerven)
import {
  state,
  on,
  emit,
  registerCatalog,
  getPartKeysForStructure
} from './state/store.js';
import { progressStore } from './state/progressStore.js';
import { installFastRaycast } from './viewer/fastRaycast.js';
import { createViewer } from './viewer/scene.js';
import { loadAnatomySystem } from './viewer/modelLoader.js';
import {
  setSystemVisibility,
  setSystemOpacityLevel,
  syncAllAppearances,
  undoLastHide,
  restoreAllDissection,
  hideDissectionParts,
  toggleIsolateStructure
} from './viewer/visibility.js';
import { setPresetView } from './viewer/camera.js';
import { initPointerInteraction } from './viewer/interaction.js';
import { initExploreMode } from './modes/exploreMode.js';
import { initPinpointQuiz } from './modes/pinpointQuiz.js';
import { initNameQuiz } from './modes/nameQuiz.js';
import { initFlashcardMode } from './modes/flashcardMode.js';
import { initModals } from './ui/modals.js';
import { initWasmAccelerator, uploadCentroidsToWasm, wasmStats } from './viewer/wasmAccel.js';
import { getQualityProfile, setQualityChoice, applyUiQualityClass } from './perf/quality.js';

installFastRaycast();
applyUiQualityClass();

let peelToolActive = false;

async function bootstrap() {
  // 0. Kick off Rust WebAssembly BVH & Search Engine immediately in parallel!
  const wasmReadyPromise = initWasmAccelerator();
  const quality = getQualityProfile();

  // 1. Initialize 3D WebGL Viewer (hardware-adaptive quality profile)
  const viewer = createViewer('anatomyCanvas');
  state.viewer = viewer;
  viewer.start();

  const qualitySelect = document.getElementById('qualitySelect');
  if (qualitySelect) {
    qualitySelect.value = quality.choice in { auto: 1, eco: 1, balanced: 1, high: 1 } ? quality.choice : 'auto';
    const autoOpt = qualitySelect.querySelector('option[value="auto"]');
    if (autoOpt) autoOpt.textContent = `⚙️ Auto (${quality.id === 'eco' ? 'Eco' : quality.id === 'balanced' ? 'Ausgewogen' : 'Hoch'})`;
    qualitySelect.addEventListener('change', e => setQualityChoice(e.target.value));
  }

  // 2. Initialize UI Modes & Modals
  const explore = initExploreMode();
  const pinpoint = initPinpointQuiz();
  const nameQuiz = initNameQuiz();
  const flashcards = initFlashcardMode();
  initModals();

  const wasmBadge = document.getElementById('rustWasmBadge');
  const wasmBadgeText = document.getElementById('rustWasmText');

  function updateWasmBadge() {
    if (!wasmBadge || !wasmBadgeText) return;
    if (!wasmStats.ready) {
      wasmBadge.classList.add('hidden');
      return;
    }
    wasmBadge.classList.remove('hidden');
    const us = wasmStats.lastRaycastUs;
    wasmBadgeText.textContent = us > 0
      ? (us >= 1000 ? `WASM • ${(us / 1000).toFixed(1)} ms` : `WASM • ${us} µs`)
      : `WASM aktiv`;
    wasmBadge.title = `Nativer Rust-WebAssembly-BVH-Kern aktiv: ${wasmStats.indexedMeshes} 3D-Meshes (${wasmStats.bvhTriangles.toLocaleString('de-DE')} Dreiecke in ${wasmStats.bvhNodes.toLocaleString('de-DE')} BVH-Knoten indiziert)`;
  }

  on('wasmStatusChanged', updateWasmBadge);
  on('raycastSample', updateWasmBadge);

  const modeControllers = {
    explore,
    pinpoint,
    namequiz: nameQuiz,
    flashcards
  };

  // 3. Pointer interaction routing
  initPointerInteraction(viewer, {
    isPeelToolActive: () => peelToolActive,
    isPinpointActive: () => state.mode === 'pinpoint' && pinpoint.isActiveRound(),
    shouldHideHoverLabel: () => state.mode === 'namequiz' && nameQuiz.shouldHideHoverLabel(),
    onPartClicked: (partKey, hit) => {
      if (state.mode === 'explore') {
        explore.onPartClicked(partKey, hit);
      } else if (state.mode === 'pinpoint') {
        pinpoint.onPartClicked(partKey, hit);
      }
    }
  });

  // 4. Wire Top Navigation & Mode Tabs
  const modeButtons = document.querySelectorAll('[data-mode-btn]');
  const leftDrawer = document.getElementById('leftCatalogDrawer');
  const rightPanels = {
    explore: document.getElementById('panelExplore'),
    pinpoint: document.getElementById('panelPinpoint'),
    namequiz: document.getElementById('panelNameQuiz'),
    flashcards: document.getElementById('panelFlashcards')
  };

  function switchMode(nextMode) {
    if (state.mode === nextMode) return;
    const prevCtrl = modeControllers[state.mode];
    prevCtrl?.deactivate?.();

    state.mode = nextMode;
    peelToolActive = false;
    document.getElementById('btnPeelTool')?.classList.remove('active');

    modeButtons.forEach(btn => {
      btn.classList.toggle('active', btn.dataset.modeBtn === nextMode);
    });

    if (leftDrawer) {
      leftDrawer.classList.toggle('collapsed', nextMode !== 'explore');
    }

    Object.entries(rightPanels).forEach(([k, el]) => {
      if (el) el.classList.toggle('hidden', k !== nextMode);
    });

    modeControllers[nextMode]?.activate?.();
    setTimeout(() => viewer.onResize(), 50);
  }

  modeButtons.forEach(btn => {
    btn.addEventListener('click', () => switchMode(btn.dataset.modeBtn));
  });

  document.getElementById('toggleCatalogDrawerBtn')?.addEventListener('click', () => {
    leftDrawer?.classList.toggle('collapsed');
    setTimeout(() => viewer.onResize(), 220);
  });

  // 5. Nomenclature Switcher (DE+LA / LA / DE)
  const nomSelect = document.getElementById('nomenclatureSelect');
  nomSelect?.addEventListener('change', e => {
    state.nomenclature = e.target.value;
    emit('nomenclatureChanged', state.nomenclature);
  });

  // 6. Core Anatomy vs Complete Atlas Toggle
  const coreToggle = document.getElementById('coreOnlyToggle');
  coreToggle?.addEventListener('change', e => {
    state.coreOnly = e.target.checked;
    syncAllAppearances(viewer);
    emit('coreModeChanged', state.coreOnly);
    updateTopProgressPill();
  });

  // 7. 3D Layer Controls (Skeletal, Muscular, Nervous visibility + opacity sliders)
  for (const sysId of ['skeletal', 'muscular', 'nervous']) {
    const check = document.getElementById(`layerCheck_${sysId}`);
    const slider = document.getElementById(`layerOpacity_${sysId}`);
    const pctLbl = document.getElementById(`layerPct_${sysId}`);

    check?.addEventListener('change', async e => {
      const vis = e.target.checked;
      if (vis && !state.loadedSystems.has(sysId)) {
        await loadAnatomySystem(sysId, viewer);
      }
      setSystemVisibility(sysId, vis, viewer);
    });

    slider?.addEventListener('input', async e => {
      const val = Number(e.target.value) / 100;
      if (pctLbl) pctLbl.textContent = `${e.target.value}%`;
      if (!state.loadedSystems.has(sysId)) {
        await loadAnatomySystem(sysId, viewer);
      }
      if (check && !check.checked) check.checked = true;
      setSystemOpacityLevel(sysId, val, viewer);
    });
  }

  on('layersChanged', ({ systemId }) => {
    if (systemId) {
      const check = document.getElementById(`layerCheck_${systemId}`);
      if (check) check.checked = Boolean(state.systemVisible[systemId]);
    }
  });

  // 8. Dissection & Camera Floating Toolbar
  const xrayBtn = document.getElementById('btnXrayToggle');
  xrayBtn?.addEventListener('click', () => {
    state.xrayMode = !state.xrayMode;
    xrayBtn.classList.toggle('active', state.xrayMode);
    emit('xrayModeChanged', state.xrayMode);
  });

  const peelBtn = document.getElementById('btnPeelTool');
  peelBtn?.addEventListener('click', () => {
    peelToolActive = !peelToolActive;
    peelBtn.classList.toggle('active', peelToolActive);
  });

  document.getElementById('btnUndoHide')?.addEventListener('click', () => {
    undoLastHide(viewer);
  });

  document.getElementById('btnRestoreAll')?.addEventListener('click', () => {
    restoreAllDissection(viewer);
    if (state.mode === 'explore') {
      explore.clearSelection();
    }
  });

  on('dissectionChanged', () => {
    const badge = document.getElementById('hiddenCountBadge');
    const count = state.hiddenPartKeys.size;
    if (badge) {
      badge.textContent = count > 0 ? String(count) : '';
      badge.classList.toggle('hidden', count === 0);
    }
  });

  document.querySelectorAll('[data-cam-view]').forEach(btn => {
    btn.addEventListener('click', () => {
      setPresetView(btn.dataset.camView, viewer, true);
    });
  });

  // 9. Global Keyboard Shortcuts
  window.addEventListener('keydown', e => {
    const tag = document.activeElement?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

    if (state.mode === 'namequiz') nameQuiz.onKeyDown(e);
    if (state.mode === 'flashcards') flashcards.onKeyDown(e);
    if (state.mode === 'pinpoint' && e.key === 'Enter') pinpoint.onEnterKey();

    if (e.key === 'r' || e.key === 'R') {
      restoreAllDissection(viewer);
    } else if (e.key === 'z' || e.key === 'Z') {
      undoLastHide(viewer);
    } else if ((e.key === 'h' || e.key === 'H') && state.mode === 'explore' && state.selectedStructureId) {
      const s = state.structureById.get(state.selectedStructureId);
      if (s) {
        const pks = state.selectedPartKey ? [state.selectedPartKey] : getPartKeysForStructure(s);
        explore.clearSelection();
        hideDissectionParts(pks, viewer);
      }
    } else if ((e.key === 'i' || e.key === 'I') && state.mode === 'explore' && state.selectedStructureId) {
      toggleIsolateStructure(state.selectedStructureId, viewer);
      explore.activate();
    }
  });

  // 10. Loading Overlay & Progress Bar Updates
  const loadingBar = document.getElementById('modelLoadingPill');
  const loadingText = document.getElementById('modelLoadingText');

  let bootLoadingAll = true;

  on('loadingProgress', () => {
    const statuses = state.loadingStatus;
    const active = Object.entries(statuses).filter(([, v]) => v.loading);
    if (!active.length) {
      if (!bootLoadingAll || state.loadedSystems.size >= 3) {
        loadingBar?.classList.add('hidden');
      }
      return;
    }
    const labels = { skeletal: 'Skelett', muscular: 'Muskeln', nervous: 'Nerven' };
    const msg = active.map(([k, v]) => `${labels[k]} (${v.progress}%)`).join(' • ');
    if (loadingText) loadingText.textContent = `3D-Modelle laden: ${msg}`;
    loadingBar?.classList.remove('hidden');
  });

  function updateTopProgressPill() {
    const el = document.getElementById('topMasteryText');
    if (!el || !state.catalogLoaded) return;
    const sum = progressStore.getSummary(state.structures, state.coreOnly);
    el.textContent = `${sum.mastered}/${sum.total} (${sum.percent}%)`;
  }

  on('progressChanged', updateTopProgressPill);

  // 11. Fetch German + Latin Catalog AND Progressively Load All 3 Anatomical 3D Systems!
  try {
    const catResp = await fetch('./data/anatomy_catalog_de.json');
    if (!catResp.ok) throw new Error(`Katalog HTTP ${catResp.status}`);
    const catalogJson = await catResp.json();
    registerCatalog(catalogJson);
    updateTopProgressPill();

    wasmReadyPromise.then(ok => {
      if (ok) {
        uploadCentroidsToWasm(state.structures);
        updateWasmBadge();
      }
    });
  } catch (err) {
    console.error('[main] Failed to load anatomy_catalog_de.json:', err);
  }

  await loadAnatomySystem('skeletal', viewer);
  syncAllAppearances(viewer);

  if (quality.sequentialLoading) {
    // Old CPUs: decode one Draco model at a time and yield to the UI in between
    const idle = () => new Promise(resolve => {
      if (typeof window.requestIdleCallback === 'function') {
        window.requestIdleCallback(() => resolve(), { timeout: 500 });
      } else {
        window.setTimeout(resolve, 40);
      }
    });
    await idle();
    await loadAnatomySystem('muscular', viewer);
    syncAllAppearances(viewer);
    await idle();
    await loadAnatomySystem('nervous', viewer);
    syncAllAppearances(viewer);
  } else {
    await Promise.all([
      loadAnatomySystem('muscular', viewer).then(() => syncAllAppearances(viewer)),
      loadAnatomySystem('nervous', viewer).then(() => syncAllAppearances(viewer))
    ]);
  }
  bootLoadingAll = false;
  loadingBar?.classList.add('hidden');
}

bootstrap();
