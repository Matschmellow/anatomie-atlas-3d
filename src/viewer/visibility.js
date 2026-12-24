// Zero-Allocation Pooled Material Manager, X-Ray Ghost Context & Dissection Peeling
import * as THREE from 'three';
import { state, emit } from '../state/store.js';
import { getAllPartEntries, getSystemPartKeys } from './modelLoader.js';

const GHOST_OPACITY = 0.12;
const ghostCache = new WeakMap();          // baseMaterial -> ghostMaterial
const systemFadeCache = new Map();         // systemId -> WeakMap<baseMaterial, fadedMaterial>
// Zero-allocation pooled highlight materials keyed by `${colorHex}_${intensity}` -> WeakMap<baseMaterial, glowMaterial>
// Eliminates material.clone() & dispose() shader churn during rapid mouse hovering!
const glowPoolCache = new Map();

let xrayFocusPartKeys = null;
let quizReferenceSystems = null;
let activeHighlights = new Map();
let hoverPartKey = null;

function getGhostMaterial(baseMat) {
  let g = ghostCache.get(baseMat);
  if (!g) {
    g = baseMat.clone();
    g.transparent = true;
    g.opacity = GHOST_OPACITY;
    g.depthWrite = false;
    ghostCache.set(baseMat, g);
  }
  return g;
}

function getPooledGlowMaterial(baseMat, colorHex, intensity) {
  const poolKey = `${colorHex}_${Math.round(intensity * 100)}`;
  let wm = glowPoolCache.get(poolKey);
  if (!wm) {
    wm = new WeakMap();
    glowPoolCache.set(poolKey, wm);
  }
  let m = wm.get(baseMat);
  if (!m) {
    m = baseMat.clone();
    m.emissive = new THREE.Color(colorHex);
    m.emissiveIntensity = intensity;
    m.transparent = false;
    m.opacity = 1.0;
    m.depthWrite = true;
    wm.set(baseMat, m);
  }
  return m;
}

function getSystemFadedMaterial(systemId, baseMat, opacity) {
  let wm = systemFadeCache.get(systemId);
  if (!wm) {
    wm = new WeakMap();
    systemFadeCache.set(systemId, wm);
  }
  let m = wm.get(baseMat);
  if (!m) {
    m = baseMat.clone();
    wm.set(baseMat, m);
  }
  const wantTrans = opacity < 0.995;
  if (m.transparent !== wantTrans || Math.abs(m.opacity - opacity) > 0.002) {
    m.transparent = wantTrans;
    m.opacity = opacity;
    m.depthWrite = !wantTrans;
    m.needsUpdate = true;
  }
  return m;
}

export function syncPartAppearance(partKey) {
  const entry = getAllPartEntries().get(partKey);
  if (!entry) return;

  const { systemId } = entry;
  const meta = state.partKeyMap.get(partKey);
  const structure = meta?.structure;

  const sysVisible = state.systemVisible[systemId] !== false;
  const coreAllowed = !state.coreOnly || !structure || structure.isCore || (xrayFocusPartKeys && xrayFocusPartKeys.has(partKey));
  const notHidden = !state.hiddenPartKeys.has(partKey);
  const isolateAllowed = !state.isolatedStructureId || (structure && structure.id === state.isolatedStructureId);
  const quizSysVisible = quizReferenceSystems ? true : sysVisible;

  const isVisible = quizSysVisible && coreAllowed && notHidden && isolateAllowed;

  const hl = activeHighlights.get(partKey);
  const isHovered = hoverPartKey === partKey && !hl;
  const isQuizGhostSys = quizReferenceSystems && quizReferenceSystems.has(systemId) && !hl;
  const isXrayGhosted = !isQuizGhostSys && xrayFocusPartKeys && !xrayFocusPartKeys.has(partKey) && !hl;
  const sysOpacity = state.systemOpacity[systemId] ?? 1.0;

  for (const mesh of entry.ownMeshes) {
    mesh.visible = isVisible;
    if (!isVisible) continue;

    mesh.userData.pickable = !isQuizGhostSys;

    const base = mesh.userData.baseMaterial;
    if (!base) continue;

    if (hl || isHovered) {
      const color = hl ? hl.color : 0xfde047;
      const intensity = hl ? hl.intensity : 0.36;
      mesh.material = Array.isArray(base)
        ? base.map(m => getPooledGlowMaterial(m, color, intensity))
        : getPooledGlowMaterial(base, color, intensity);
      mesh.renderOrder = 2;
    } else if (isQuizGhostSys || isXrayGhosted) {
      mesh.material = Array.isArray(base) ? base.map(getGhostMaterial) : getGhostMaterial(base);
      mesh.renderOrder = 1;
    } else if (sysOpacity < 0.995) {
      mesh.material = Array.isArray(base)
        ? base.map(m => getSystemFadedMaterial(systemId, m, sysOpacity))
        : getSystemFadedMaterial(systemId, base, sysOpacity);
      mesh.renderOrder = 1;
    } else {
      mesh.material = base;
      mesh.renderOrder = 0;
    }
  }
}

export function syncAllAppearances(viewer = state.viewer) {
  for (const partKey of getAllPartEntries().keys()) {
    syncPartAppearance(partKey);
  }
  viewer?.invalidate(4);
}

export function syncSystemAppearances(systemId, viewer = state.viewer) {
  for (const partKey of getSystemPartKeys(systemId)) {
    syncPartAppearance(partKey);
  }
  viewer?.invalidate(4);
}

export function setHoverPartKey(partKey, viewer = state.viewer) {
  if (hoverPartKey === partKey) return;
  const prev = hoverPartKey;
  hoverPartKey = partKey;
  if (prev) syncPartAppearance(prev);
  if (partKey) syncPartAppearance(partKey);
  viewer?.invalidate(2);
}

export function setHighlights(partKeyList, color = 0xfacc15, intensity = 0.55, viewer = state.viewer) {
  const prevKeys = Array.from(activeHighlights.keys());
  activeHighlights.clear();
  for (const pk of partKeyList) {
    activeHighlights.set(pk, { color, intensity });
  }
  const touched = new Set([...prevKeys, ...partKeyList]);
  touched.forEach(pk => syncPartAppearance(pk));
  viewer?.invalidate(4);
}

export function addTempHighlight(partKeys, color, intensity = 0.65, viewer = state.viewer) {
  for (const pk of partKeys) {
    activeHighlights.set(pk, { color, intensity });
    syncPartAppearance(pk);
  }
  viewer?.invalidate(4);
}

export function clearHighlights(viewer = state.viewer) {
  const prevKeys = Array.from(activeHighlights.keys());
  activeHighlights.clear();
  prevKeys.forEach(pk => syncPartAppearance(pk));
  viewer?.invalidate(4);
}

export function setXrayFocus(partKeysOrNull, viewer = state.viewer) {
  const next = partKeysOrNull && partKeysOrNull.length > 0 ? new Set(partKeysOrNull) : null;
  if (!xrayFocusPartKeys && !next) return;
  xrayFocusPartKeys = next;
  syncAllAppearances(viewer);
}

export function setQuizPassthroughSystems(ghostSystemIdsOrNull, viewer = state.viewer) {
  quizReferenceSystems = ghostSystemIdsOrNull && ghostSystemIdsOrNull.length
    ? new Set(ghostSystemIdsOrNull)
    : null;
  syncAllAppearances(viewer);
}

export function setSystemVisibility(systemId, visible, viewer = state.viewer) {
  state.systemVisible[systemId] = visible;
  syncSystemAppearances(systemId, viewer);
  emit('layersChanged', { systemId, visible });
}

export function setSystemOpacityLevel(systemId, opacity, viewer = state.viewer) {
  state.systemOpacity[systemId] = THREE.MathUtils.clamp(opacity, 0.05, 1.0);
  if (!state.systemVisible[systemId] && opacity > 0.05) {
    state.systemVisible[systemId] = true;
  }
  syncSystemAppearances(systemId, viewer);
  emit('layersChanged', { systemId, opacity: state.systemOpacity[systemId] });
}

export function hideDissectionParts(partKeys, viewer = state.viewer) {
  if (!partKeys || !partKeys.length) return;
  const newlyHidden = partKeys.filter(pk => !state.hiddenPartKeys.has(pk));
  if (!newlyHidden.length) return;

  newlyHidden.forEach(pk => state.hiddenPartKeys.add(pk));
  state.hiddenHistory.push(newlyHidden);

  newlyHidden.forEach(pk => syncPartAppearance(pk));
  emit('dissectionChanged', { hiddenCount: state.hiddenPartKeys.size });
  viewer?.invalidate(4);
}

export function undoLastHide(viewer = state.viewer) {
  const batch = state.hiddenHistory.pop();
  if (!batch) return;
  batch.forEach(pk => {
    state.hiddenPartKeys.delete(pk);
    syncPartAppearance(pk);
  });
  emit('dissectionChanged', { hiddenCount: state.hiddenPartKeys.size });
  viewer?.invalidate(4);
}

export function toggleIsolateStructure(structureId, viewer = state.viewer) {
  if (state.isolatedStructureId === structureId) {
    state.isolatedStructureId = null;
  } else {
    state.isolatedStructureId = structureId;
  }
  syncAllAppearances(viewer);
  emit('dissectionChanged', { isolatedStructureId: state.isolatedStructureId });
}

export function restoreAllDissection(viewer = state.viewer) {
  state.hiddenPartKeys.clear();
  state.hiddenHistory = [];
  state.isolatedStructureId = null;
  xrayFocusPartKeys = null;
  syncAllAppearances(viewer);
  emit('dissectionChanged', { hiddenCount: 0, isolatedStructureId: null });
}
