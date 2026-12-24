// Material Ownership, X-Ray Ghost Context, Dissection Layer Peeling & Quiz Passthrough
import * as THREE from 'three';
import { state, emit } from '../state/store.js';
import { getAllPartEntries, getSystemPartKeys, ownMeshesOf } from './modelLoader.js';

const GHOST_OPACITY = 0.12;
const ghostCache = new WeakMap();          // baseMaterial -> ghostMaterial
const systemFadeCache = new Map();         // `${systemId}` -> WeakMap<baseMaterial, fadedMaterial>

// Current active visual overrides
let xrayFocusPartKeys = null;              // Set<partKey> | null
let quizReferenceSystems = null;           // Set<systemId> | null (shown as non-pickable X-ray reference!)
let activeHighlights = new Map();          // partKey -> { color: number, intensity: number }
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

function getSystemFadedMaterial(systemId, baseMat, opacity) {
  if (!systemFadeCache.has(systemId)) {
    systemFadeCache.set(systemId, new WeakMap());
  }
  const wm = systemFadeCache.get(systemId);
  let m = wm.get(baseMat);
  if (!m) {
    m = baseMat.clone();
    wm.set(baseMat, m);
  }
  m.transparent = opacity < 0.995;
  m.opacity = opacity;
  m.depthWrite = opacity >= 0.995;
  m.needsUpdate = true;
  return m;
}

function disposeOwnedMaterial(mesh) {
  if (mesh.userData._ownsClonedMat) {
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    mats.forEach(m => m.dispose());
    mesh.userData._ownsClonedMat = false;
  }
}

/**
 * Recomputes the exact visual & pickable state of a single partKey's meshes
 * based on system visibility, coreOnly filter, dissection hide/isolate,
 * quiz reference passthrough, X-ray ghost focus, system opacity, and highlights.
 */
export function syncPartAppearance(partKey) {
  const allEntries = getAllPartEntries();
  const entry = allEntries.get(partKey);
  if (!entry) return;

  const { systemId } = entry;
  const meta = state.partKeyMap.get(partKey);
  const structure = meta?.structure;

  // 1. Check visibility conditions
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

    // Non-target systems in Pinpoint Quiz are visible as translucent guides,
    // and raycast passes right through them so deep bones & nerves can be clicked!
    mesh.userData.pickable = !isQuizGhostSys;

    const base = mesh.userData.baseMaterial;
    if (!base) continue;

    if (hl || isHovered) {
      // Highlighted or hovered mesh gets a private cloned material with emissive glow
      disposeOwnedMaterial(mesh);
      const cloned = Array.isArray(base) ? base.map(m => m.clone()) : base.clone();
      const list = Array.isArray(cloned) ? cloned : [cloned];
      const color = hl ? hl.color : 0xfde047;
      const intensity = hl ? hl.intensity : 0.36;
      for (const m of list) {
        m.emissive = new THREE.Color(color);
        m.emissiveIntensity = intensity;
        m.transparent = false;
        m.opacity = 1.0;
        m.depthWrite = true;
        m.needsUpdate = true;
      }
      mesh.material = cloned;
      mesh.userData._ownsClonedMat = true;
      mesh.renderOrder = 2;
    } else if (isQuizGhostSys || isXrayGhosted) {
      disposeOwnedMaterial(mesh);
      mesh.material = Array.isArray(base) ? base.map(getGhostMaterial) : getGhostMaterial(base);
      mesh.renderOrder = 1;
    } else if (sysOpacity < 0.995) {
      disposeOwnedMaterial(mesh);
      mesh.material = Array.isArray(base)
        ? base.map(m => getSystemFadedMaterial(systemId, m, sysOpacity))
        : getSystemFadedMaterial(systemId, base, sysOpacity);
      mesh.renderOrder = 1;
    } else {
      disposeOwnedMaterial(mesh);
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

/**
 * In Pinpoint Quiz, when asking for e.g. a Nerve or a Bone, other systems
 * can be turned into translucent X-ray guides that let clicks pass right through!
 */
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
