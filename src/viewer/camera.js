// Smart Anatomical 3D Camera Flights & Preset Views
import * as THREE from 'three';
import { getBoundsForPartKeys, getAllPartEntries } from './modelLoader.js';

const BODY_CENTER = new THREE.Vector3(0, 0.88, 0.0);

const PRESET_VIEWS = {
  front: { pos: new THREE.Vector3(0, 0.90, 2.35), target: new THREE.Vector3(0, 0.88, 0) },
  back:  { pos: new THREE.Vector3(0, 0.90, -2.35), target: new THREE.Vector3(0, 0.88, 0) },
  left:  { pos: new THREE.Vector3(-2.35, 0.90, 0), target: new THREE.Vector3(0, 0.88, 0) },
  right: { pos: new THREE.Vector3(2.35, 0.90, 0), target: new THREE.Vector3(0, 0.88, 0) },
  head:  { pos: new THREE.Vector3(0, 1.56, 0.52), target: new THREE.Vector3(0, 1.55, 0.01) },
  torso: { pos: new THREE.Vector3(0, 1.16, 1.05), target: new THREE.Vector3(0, 1.15, 0) },
  legs:  { pos: new THREE.Vector3(0, 0.48, 1.38), target: new THREE.Vector3(0, 0.48, 0) }
};

let activeFlightToken = 0;

export function animateCameraTo(viewer, targetPos, targetLookAt, durationMs = 520) {
  if (!viewer) return Promise.resolve();
  const { camera, controls } = viewer;

  const token = ++activeFlightToken;

  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches || durationMs <= 0) {
    camera.position.copy(targetPos);
    controls.target.copy(targetLookAt);
    controls.update();
    viewer.invalidate(8);
    return Promise.resolve();
  }

  const startPos = camera.position.clone();
  const startTarget = controls.target.clone();
  const startTime = performance.now();

  return new Promise(resolve => {
    function step(now) {
      if (token !== activeFlightToken) {
        resolve();
        return;
      }
      const t = Math.min((now - startTime) / durationMs, 1);
      // Smooth cubic ease-out
      const ease = 1 - Math.pow(1 - t, 3);

      camera.position.lerpVectors(startPos, targetPos, ease);
      controls.target.lerpVectors(startTarget, targetLookAt, ease);
      controls.update();
      viewer.invalidate(4);

      if (t < 1) {
        requestAnimationFrame(step);
      } else {
        resolve();
      }
    }
    requestAnimationFrame(step);
  });
}

export function setPresetView(viewId, viewer, animate = true) {
  const preset = PRESET_VIEWS[viewId] || PRESET_VIEWS.front;
  return animateCameraTo(viewer, preset.pos, preset.target, animate ? 480 : 0);
}

/**
 * Flies the camera to frame the specified partKeys from the anatomically optimal angle!
 * Automatically detects posterior (dorsal) vs anterior (ventral) vs lateral structures.
 */
export function flyToPartKeys(partKeys, viewer, options = {}) {
  if (!viewer || !partKeys || !partKeys.length) return Promise.resolve();
  const { spread = 2.35, duration = 560, keepAngle = false } = options;

  // Prefer single side for framing if paired & both sides passed, unless structure spans midline
  let framingKeys = partKeys;
  if (partKeys.length === 2 && partKeys[0].endsWith('.l') && partKeys[1].endsWith('.r')) {
    // Check if the two halves are far apart laterally (like left & right hand bones);
    // if > 0.28m apart, framing both still works nicely, or we frame slightly wider
  }

  const box = getBoundsForPartKeys(framingKeys);
  if (!box || box.isEmpty()) return Promise.resolve();

  const center = box.getCenter(new THREE.Vector3());
  const size = box.getSize(new THREE.Vector3());
  const maxDim = Math.max(size.x, size.y, size.z);

  // Clamp camera distance so tiny inner-ear bones zoom close (0.14m) while long nerves/femur fit comfortably
  const distance = THREE.MathUtils.clamp(maxDim * spread, 0.14, 2.25);

  let dir;
  if (keepAngle) {
    dir = new THREE.Vector3().subVectors(viewer.camera.position, viewer.controls.target).normalize();
  } else {
    // Determine single-side centroid to detect dorsal vs ventral vs lateral orientation accurately
    const firstEntry = getAllPartEntries().get(partKeys[0]);
    const refCenter = firstEntry && !firstEntry.bounds.isEmpty() ? firstEntry.center : center;

    const isDorsal = refCenter.z < -0.022;
    const zSign = isDorsal ? -1.0 : 1.0;

    // Add gentle lateral angle if structure sits out on the shoulder/arm/flank
    const lateralBias = Math.abs(refCenter.x) > 0.09 && partKeys.length === 1
      ? THREE.MathUtils.clamp(refCenter.x * 2.8, -0.75, 0.75)
      : (partKeys.length === 1 ? refCenter.x * 1.4 : 0.16);

    dir = new THREE.Vector3(lateralBias, 0.12, zSign).normalize();
  }

  const targetPos = center.clone().add(dir.multiplyScalar(distance));
  return animateCameraTo(viewer, targetPos, center, duration);
}
