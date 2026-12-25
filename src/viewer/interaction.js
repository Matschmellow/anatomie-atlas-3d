// 3D Raycast Pointer Interaction, Hover Tooltip & Click Routing
import * as THREE from 'three';
import { state, emit, SYSTEM_META, SIDE_LABELS, formatStructureTitle, formatStructureSubtitle } from '../state/store.js';
import { getPickableMeshes } from './modelLoader.js';
import { setHoverPartKey, hideDissectionParts } from './visibility.js';
import { flyToPartKeys } from './camera.js';
import { wasmStats } from './wasmAccel.js';

const CLICK_MAX_DRAG_PX = 6;
const TAP_MAX_MOVE_PX = 12;
const TAP_MAX_MS = 320;

const raycaster = new THREE.Raycaster();
const pointerNDC = new THREE.Vector2();
const _boxHitPt = new THREE.Vector3();
const _aabbCandidates = [];
const _meshHits = [];

export function pickPartAtClientPos(clientX, clientY, viewer) {
  const rect = viewer.canvas.getBoundingClientRect();
  if (!rect.width || !rect.height) return null;

  const t0 = performance.now();
  pointerNDC.x = ((clientX - rect.left) / rect.width) * 2 - 1;
  pointerNDC.y = -((clientY - rect.top) / rect.height) * 2 + 1;

  raycaster.setFromCamera(pointerNDC, viewer.camera);
  const ray = raycaster.ray;
  const origin = ray.origin;

  // 1. Fast flat AABB filter over visible pickable meshes (zero scene-graph recursion)
  _aabbCandidates.length = 0;
  const meshes = getPickableMeshes();
  for (let i = 0, len = meshes.length; i < len; i++) {
    const m = meshes[i];
    if (!m.visible || m.userData.pickable === false) continue;
    const box = m.userData._worldBox;
    if (!box) continue;
    if (box.containsPoint(origin)) {
      _aabbCandidates.push({ mesh: m, tMin: 0 });
    } else if (ray.intersectBox(box, _boxHitPt) !== null) {
      _aabbCandidates.push({ mesh: m, tMin: origin.distanceTo(_boxHitPt) });
    }
  }

  // 2. Sort ~20–40 AABB candidates front-to-back and stop as soon as tMin >= bestDist!
  _aabbCandidates.sort((a, b) => a.tMin - b.tMin);

  let bestDist = Infinity;
  let bestHit = null;
  for (let i = 0, len = _aabbCandidates.length; i < len; i++) {
    const cand = _aabbCandidates[i];
    if (cand.tMin >= bestDist) break;
    _meshHits.length = 0;
    cand.mesh.raycast(raycaster, _meshHits);
    for (let j = 0; j < _meshHits.length; j++) {
      const h = _meshHits[j];
      if (h.distance < bestDist) {
        bestDist = h.distance;
        bestHit = h;
      }
    }
  }

  const elapsedUs = Math.max(1, Math.round((performance.now() - t0) * 1000));
  wasmStats.lastRaycastUs = elapsedUs;
  emit('raycastSample', elapsedUs);

  if (bestHit) {
    const partKey = bestHit.object.userData.ownerPartKey;
    if (partKey) {
      return { partKey, point: bestHit.point, distance: bestHit.distance };
    }
  }
  return null;
}

export function initPointerInteraction(viewer, handlers) {
  const { canvas } = viewer;
  const tooltipEl = document.getElementById('hoverTooltip');

  let pointerDown = null;
  let touchStart = null;
  let isOrbiting = false;
  let pendingMove = null;
  let moveRaf = null;

  viewer.controls.addEventListener('start', () => {
    isOrbiting = true;
    hideTooltip();
  });
  viewer.controls.addEventListener('end', () => {
    isOrbiting = false;
  });

  function hideTooltip() {
    if (tooltipEl) tooltipEl.classList.add('hidden');
  }

  function updateTooltip(partKey, clientX, clientY) {
    if (!tooltipEl) return;
    // In Name Quiz ("Wie heißt das?"), don't leak the mystery answer on hover!
    if (state.mode === 'namequiz' && handlers.shouldHideHoverLabel?.(partKey)) {
      tooltipEl.innerHTML = `<span class="tt-mystery">❓ Gesuchte Struktur im 3D-Modell</span>`;
      positionTooltip(clientX, clientY);
      tooltipEl.classList.remove('hidden');
      return;
    }
    // In Pinpoint Quiz ("Wo liegt ...?"), don't reveal names on hover before clicking!
    if (state.mode === 'pinpoint' && handlers.isPinpointActive?.()) {
      const info = state.partKeyMap.get(partKey);
      const sys = info ? SYSTEM_META[info.structure.system] : null;
      tooltipEl.innerHTML = `<span class="tt-quiz-aim">${sys ? sys.icon + ' ' + sys.short : ''} — Klicken zum Auswählen <small>(Alt+Klick: Schicht ausblenden)</small></span>`;
      positionTooltip(clientX, clientY);
      tooltipEl.classList.remove('hidden');
      return;
    }

    const info = state.partKeyMap.get(partKey);
    if (!info) {
      hideTooltip();
      return;
    }
    const { structure, side } = info;
    const sys = SYSTEM_META[structure.system];
    const title = formatStructureTitle(structure, state.nomenclature, side);
    const sub = formatStructureSubtitle(structure, state.nomenclature);

    tooltipEl.innerHTML = `
      <div class="tt-top">
        <span class="tt-dot" style="background:${sys.color}"></span>
        <span class="tt-sys">${sys.short}</span>
      </div>
      <div class="tt-title">${escapeHtml(title)}</div>
      ${sub ? `<div class="tt-sub">${escapeHtml(sub)}</div>` : ''}
    `;
    positionTooltip(clientX, clientY);
    tooltipEl.classList.remove('hidden');
  }

  function positionTooltip(clientX, clientY) {
    if (!tooltipEl) return;
    const pad = 16;
    const maxX = window.innerWidth - 280;
    const maxY = window.innerHeight - 90;
    const x = Math.min(clientX + pad, maxX);
    const y = Math.min(clientY + pad, maxY);
    tooltipEl.style.transform = `translate3d(${Math.max(8, x)}px, ${Math.max(8, y)}px, 0)`;
  }

  canvas.addEventListener('pointerdown', e => {
    if (e.button !== 0) {
      pointerDown = null;
      return;
    }
    pointerDown = { x: e.clientX, y: e.clientY, type: e.pointerType, altKey: e.altKey };
  });

  canvas.addEventListener('pointerleave', () => {
    setHoverPartKey(null, viewer);
    hideTooltip();
  });

  const hoverThrottleMs = viewer.profile?.hoverThrottleMs || 0;
  let lastPickTs = 0;
  let lastTooltipKey = null;
  let throttleTimer = null;

  function processPendingMove() {
    moveRaf = null;
    if (!pendingMove) return;
    const now = performance.now();
    if (hoverThrottleMs && now - lastPickTs < hoverThrottleMs) {
      // Re-schedule once the throttle window passes (keeps last mouse position)
      if (!throttleTimer) {
        throttleTimer = setTimeout(() => {
          throttleTimer = null;
          if (!moveRaf) moveRaf = requestAnimationFrame(processPendingMove);
        }, hoverThrottleMs - (now - lastPickTs));
      }
      return;
    }
    lastPickTs = now;
    const { x, y } = pendingMove;
    pendingMove = null;

    const hit = pickPartAtClientPos(x, y, viewer);
    if (hit) {
      setHoverPartKey(hit.partKey, viewer);
      canvas.style.cursor = 'pointer';
      if (hit.partKey === lastTooltipKey && tooltipEl && !tooltipEl.classList.contains('hidden')) {
        positionTooltip(x, y);
      } else {
        lastTooltipKey = hit.partKey;
        updateTooltip(hit.partKey, x, y);
      }
    } else {
      setHoverPartKey(null, viewer);
      canvas.style.cursor = 'grab';
      lastTooltipKey = null;
      hideTooltip();
    }
  }

  canvas.addEventListener('pointermove', e => {
    if (e.pointerType && e.pointerType !== 'mouse') return;
    if (isOrbiting && pointerDown) return;

    pendingMove = { x: e.clientX, y: e.clientY };
    if (moveRaf) return;
    moveRaf = requestAnimationFrame(processPendingMove);
  });


  canvas.addEventListener('click', e => {
    const down = pointerDown;
    pointerDown = null;
    if (down && down.type !== 'mouse') return;
    if (down && Math.hypot(e.clientX - down.x, e.clientY - down.y) > CLICK_MAX_DRAG_PX) return;

    const hit = pickPartAtClientPos(e.clientX, e.clientY, viewer);

    // Alt + Click = instant Dissection Peel (hides superficial structure to expose deeper muscles/nerves!)
    if ((e.altKey || handlers.isPeelToolActive?.()) && hit) {
      hideDissectionParts([hit.partKey], viewer);
      setHoverPartKey(null, viewer);
      hideTooltip();
      return;
    }

    handlers.onPartClicked?.(hit ? hit.partKey : null, hit);
  });

  canvas.addEventListener('dblclick', e => {
    const hit = pickPartAtClientPos(e.clientX, e.clientY, viewer);
    if (hit) {
      flyToPartKeys([hit.partKey], viewer, { spread: 1.9, keepAngle: true });
    }
  });

  canvas.addEventListener('touchstart', e => {
    if (e.touches.length !== 1) {
      touchStart = null;
      return;
    }
    const t = e.touches[0];
    touchStart = { x: t.clientX, y: t.clientY, time: e.timeStamp };
  }, { passive: true });

  canvas.addEventListener('touchend', e => {
    const start = touchStart;
    touchStart = null;
    if (!start || e.changedTouches.length !== 1) return;
    const t = e.changedTouches[0];
    if (Math.hypot(t.clientX - start.x, t.clientY - start.y) > TAP_MAX_MOVE_PX) return;
    if (e.timeStamp - start.time > TAP_MAX_MS) return;

    const hit = pickPartAtClientPos(t.clientX, t.clientY, viewer);
    if (handlers.isPeelToolActive?.() && hit) {
      hideDissectionParts([hit.partKey], viewer);
      return;
    }
    handlers.onPartClicked?.(hit ? hit.partKey : null, hit);
  }, { passive: true });
}

function escapeHtml(s) {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}
