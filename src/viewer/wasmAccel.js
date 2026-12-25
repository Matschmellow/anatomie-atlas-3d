// JavaScript <-> Rust WebAssembly Bridge (anatomy_accel.wasm)
// Zero-copy TypedArray transfers into WASM linear memory for BVH Raycasting,
// 3D Spatial Nearest-Neighbor Search, and Levenshtein Fuzzy String Matching.

import { emit } from '../state/store.js';

let wasmExports = null;
let initPromise = null;
let nextMeshId = 0;

// Idle BVH build queue so 60-FPS rendering never stutters while indexing 1,526 meshes
const buildQueue = [];
let queueScheduled = false;

const textEncoder = new TextEncoder();

export const wasmStats = {
  ready: false,
  indexedMeshes: 0,
  bvhNodes: 0,
  bvhTriangles: 0,
  lastRaycastUs: 0
};

export function isWasmReady() {
  return Boolean(wasmExports);
}

export function initWasmAccelerator() {
  if (initPromise) return initPromise;

  initPromise = (async () => {
    try {
      const resp = await fetch('./wasm/anatomy_accel.wasm');
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);

      let instantiated;
      if (WebAssembly.instantiateStreaming) {
        try {
          instantiated = await WebAssembly.instantiateStreaming(resp, {});
        } catch {
          const fallbackResp = await fetch('./wasm/anatomy_accel.wasm');
          const bytes = await fallbackResp.arrayBuffer();
          instantiated = await WebAssembly.instantiate(bytes, {});
        }
      } else {
        const bytes = await resp.arrayBuffer();
        instantiated = await WebAssembly.instantiate(bytes, {});
      }

      wasmExports = instantiated.instance.exports;
      wasmStats.ready = true;
      emit('wasmStatusChanged', { ...wasmStats });
      flushBuildQueue();
      return true;
    } catch (err) {
      console.warn('[wasmAccel] Falling back to JS spatial accelerator:', err);
      wasmExports = null;
      wasmStats.ready = false;
      return false;
    }
  })();

  return initPromise;
}

/**
 * Enqueues a Three.BufferGeometry for non-blocking background BVH indexing in Rust WASM.
 */
export function enqueueGeometryForWasmBvh(geometry) {
  if (!geometry || geometry.userData._wasmScheduled) return;
  const pos = geometry.attributes?.position;
  if (!pos || pos.count < 3) return;

  geometry.userData._wasmScheduled = true;
  buildQueue.push(geometry);
  scheduleFlush();
}

function scheduleFlush() {
  if (queueScheduled || !wasmExports || buildQueue.length === 0) return;
  queueScheduled = true;

  const onIdle = deadline => {
    queueScheduled = false;
    flushBuildQueue(deadline);
  };
  if (typeof window.requestIdleCallback === 'function') {
    window.requestIdleCallback(onIdle, { timeout: 400 });
  } else {
    window.setTimeout(() => onIdle({ timeRemaining: () => 6 }), 12);
  }
}

function flushBuildQueue(deadline) {
  if (!wasmExports) return;
  const start = performance.now();

  while (buildQueue.length > 0) {
    const geom = buildQueue.shift();
    buildGeometryBvhImmediate(geom);

    const elapsed = performance.now() - start;
    const rem = deadline?.timeRemaining ? deadline.timeRemaining() : (8 - elapsed);
    if (rem <= 1.5 && elapsed >= 5) {
      break;
    }
  }

  wasmStats.bvhNodes = wasmExports.get_total_bvh_nodes() >>> 0;
  wasmStats.bvhTriangles = wasmExports.get_total_bvh_tris() >>> 0;
  emit('wasmStatusChanged', { ...wasmStats });

  if (buildQueue.length > 0) {
    scheduleFlush();
  }
}

export function buildGeometryBvhImmediate(geometry) {
  if (!wasmExports || !geometry) return -1;
  if (geometry.userData._wasmMeshId !== undefined) return geometry.userData._wasmMeshId;

  const pos = geometry.attributes?.position;
  if (!pos || pos.count < 3) {
    geometry.userData._wasmMeshId = -1;
    return -1;
  }

  const vertCount = pos.count;
  const vertLen = vertCount * 3;
  const vPtr = wasmExports.prepare_vertex_scratch(vertLen) >>> 0;

  // Note: calling prepare_* may grow WASM memory, so always create views AFTER prepare_*!
  if (pos.array instanceof Float32Array && !pos.isInterleavedBufferAttribute && pos.itemSize === 3) {
    const vView = new Float32Array(wasmExports.memory.buffer, vPtr, vertLen);
    vView.set(pos.array.subarray(0, vertLen));
  } else {
    const vView = new Float32Array(wasmExports.memory.buffer, vPtr, vertLen);
    for (let i = 0; i < vertCount; i++) {
      vView[i * 3] = pos.getX(i);
      vView[i * 3 + 1] = pos.getY(i);
      vView[i * 3 + 2] = pos.getZ(i);
    }
  }

  let idxLen = 0;
  const index = geometry.index;
  if (index && index.count >= 3) {
    idxLen = index.count;
    const iPtr = wasmExports.prepare_index_scratch(idxLen) >>> 0;
    const iView = new Uint32Array(wasmExports.memory.buffer, iPtr, idxLen);
    if (index.array instanceof Uint32Array) {
      iView.set(index.array.subarray(0, idxLen));
    } else if (index.array) {
      // Uint16Array or Uint8Array -> fast bulk copy into Uint32Array
      iView.set(index.array.subarray(0, idxLen));
    } else {
      for (let k = 0; k < idxLen; k++) iView[k] = index.getX(k);
    }
  }

  const meshId = nextMeshId++;
  const nodes = wasmExports.build_mesh_bvh(meshId, vertLen, idxLen) >>> 0;
  if (nodes > 0) {
    geometry.userData._wasmMeshId = meshId;
    wasmStats.indexedMeshes += 1;
    return meshId;
  }

  geometry.userData._wasmMeshId = -1;
  return -1;
}

/**
 * Raycasts a local-space ray against a Rust WASM BVH.
 * Returns `{ t, x, y, z, faceIndex }` or `null` on miss.
 */
export function wasmRaycastMesh(meshId, ox, oy, oz, dx, dy, dz, maxT, cullBackface) {
  if (!wasmExports || meshId < 0) return null;

  const t = wasmExports.raycast_mesh_bvh(
    meshId,
    ox, oy, oz,
    dx, dy, dz,
    maxT,
    cullBackface ? 1 : 0
  );
  if (t <= 0) return null;

  return {
    t,
    x: wasmExports.get_hit_x(),
    y: wasmExports.get_hit_y(),
    z: wasmExports.get_hit_z(),
    faceIndex: wasmExports.get_hit_face() >>> 0
  };
}

/**
 * Uploads all structure 3D centroids once into Rust WASM memory for instant 3D neighbor lookup.
 */
export function uploadCentroidsToWasm(structures) {
  if (!wasmExports || !structures?.length) return;
  const n = structures.length;
  const ptr = wasmExports.prepare_centroids_buf(n) >>> 0;
  const buf = new Float32Array(wasmExports.memory.buffer, ptr, n * 3);

  for (let i = 0; i < n; i++) {
    const c = structures[i].centroid;
    if (c && c.length === 3) {
      buf[i * 3] = c[0];
      buf[i * 3 + 1] = c[1];
      buf[i * 3 + 2] = c[2];
    } else {
      buf[i * 3] = NaN;
      buf[i * 3 + 1] = NaN;
      buf[i * 3 + 2] = NaN;
    }
  }
}

export function wasmFindNearestStructures(structures, targetIndex, count = 5, coreOnly = true) {
  if (!wasmExports || targetIndex < 0 || targetIndex >= structures.length) return null;
  const n = structures.length;
  const mPtr = wasmExports.prepare_mask_buf(n) >>> 0;
  const mask = new Uint8Array(wasmExports.memory.buffer, mPtr, n);
  for (let i = 0; i < n; i++) {
    mask[i] = (!coreOnly || structures[i].isCore) ? 1 : 0;
  }

  const found = wasmExports.find_k_nearest_3d(targetIndex, count) >>> 0;
  if (!found) return [];

  const outPtr = wasmExports.get_out_indices_ptr() >>> 0;
  const outIdx = new Uint32Array(wasmExports.memory.buffer, outPtr, found);
  const res = [];
  for (let i = 0; i < found; i++) {
    const s = structures[outIdx[i]];
    if (s) res.push(s);
  }
  return res;
}

/**
 * Native stack-allocated Levenshtein edit distance in Rust WASM.
 */
export function wasmLevenshtein(strA, strB) {
  if (!wasmExports) return null;
  const bytesA = textEncoder.encode(strA).subarray(0, 255);
  const bytesB = textEncoder.encode(strB).subarray(0, 255);

  const ptrA = wasmExports.get_str_buf_a_ptr() >>> 0;
  const ptrB = wasmExports.get_str_buf_b_ptr() >>> 0;
  new Uint8Array(wasmExports.memory.buffer, ptrA, 256).set(bytesA);
  new Uint8Array(wasmExports.memory.buffer, ptrB, 256).set(bytesB);

  return wasmExports.levenshtein_ascii(bytesA.length, bytesB.length) >>> 0;
}
