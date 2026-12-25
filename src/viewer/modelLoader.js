// GLTF + Draco Model Loader, Static Matrix Freezer, World-AABB Cache & Rust WASM Indexer
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { state, emit } from '../state/store.js';
import { enqueueGeometryForWasmBvh } from './wasmAccel.js';
import { getQualityProfile } from '../perf/quality.js';

const dracoLoader = new DRACOLoader();
dracoLoader.setDecoderPath('./draco/');
dracoLoader.setWorkerLimit(Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 4) - 1)));
dracoLoader.preload();

const partRegistry = new Map();
const systemParts = new Map();
const modelRoots = new Map();
const inFlight = new Map();

const useSimpleMaterials = getQualityProfile().simpleMaterials;
const simpleMaterialCache = new Map(); // original material -> Lambert material

function toSimpleMaterial(mat) {
  if (!mat || mat.isMeshLambertMaterial || mat.isMeshBasicMaterial) return mat;
  let simple = simpleMaterialCache.get(mat);
  if (simple) return simple;
  simple = new THREE.MeshLambertMaterial({
    color: mat.color ? mat.color.clone() : new THREE.Color(0xdddddd),
    map: mat.map || null,
    emissive: mat.emissive ? mat.emissive.clone() : new THREE.Color(0x000000),
    emissiveIntensity: mat.emissiveIntensity ?? 1,
    transparent: mat.transparent,
    opacity: mat.opacity,
    side: mat.side,
    vertexColors: mat.vertexColors,
    alphaTest: mat.alphaTest
  });
  simple.name = mat.name;
  simpleMaterialCache.set(mat, simple);
  mat.dispose();
  return simple;
}

export function getPartEntry(partKey) {
  return partRegistry.get(partKey) || null;
}

export function getAllPartEntries() {
  return partRegistry;
}

export function getSystemPartKeys(systemId) {
  return systemParts.get(systemId) || [];
}

const pickableMeshes = [];

export function getPickTargets() {
  return Array.from(modelRoots.values());
}

export function getPickableMeshes() {
  return pickableMeshes;
}

export function ownMeshesOf(partKey) {
  const entry = partRegistry.get(partKey);
  return entry ? entry.ownMeshes : [];
}

export function getBoundsForPartKeys(partKeys) {
  const box = new THREE.Box3();
  let found = false;
  for (const pk of partKeys) {
    const entry = partRegistry.get(pk);
    if (entry && entry.bounds && !entry.bounds.isEmpty()) {
      box.union(entry.bounds);
      found = true;
    }
  }
  return found ? box : null;
}

export function loadAnatomySystem(systemId, viewer) {
  if (state.loadedSystems.has(systemId)) {
    return Promise.resolve(modelRoots.get(systemId));
  }
  if (inFlight.has(systemId)) {
    return inFlight.get(systemId);
  }

  const promise = loadSystemOnce(systemId, viewer).finally(() => {
    inFlight.delete(systemId);
  });
  inFlight.set(systemId, promise);
  return promise;
}

async function loadSystemOnce(systemId, viewer) {
  state.loadingStatus[systemId] = { loading: true, loaded: false, progress: 0 };
  emit('loadingProgress', { systemId, ...state.loadingStatus[systemId] });

  const loader = new GLTFLoader();
  loader.setDRACOLoader(dracoLoader);

  const gltf = await new Promise((resolve, reject) => {
    loader.load(
      `./models/${systemId}.glb`,
      resolve,
      xhr => {
        const pct = xhr.lengthComputable ? Math.round((xhr.loaded / xhr.total) * 100) : 50;
        state.loadingStatus[systemId] = { loading: true, loaded: false, progress: pct };
        emit('loadingProgress', { systemId, ...state.loadingStatus[systemId] });
      },
      err => {
        console.error(`[modelLoader] Failed loading ${systemId}.glb:`, err);
        state.loadingStatus[systemId] = { loading: false, loaded: false, progress: 0, error: true };
        emit('loadingProgress', { systemId, ...state.loadingStatus[systemId] });
        reject(err);
      }
    );
  });

  const root = gltf.scene;
  root.name = `system_${systemId}`;
  processLoadedSystem(root, systemId);

  const gl = viewer.renderer?.getContext?.();
  if (viewer.renderer?.compileAsync && gl?.getExtension?.('KHR_parallel_shader_compile')) {
    try {
      await viewer.renderer.compileAsync(root, viewer.camera, viewer.scene);
    } catch {
      // Non-blocking shader precompile
    }
  }

  viewer.scene.add(root);
  modelRoots.set(systemId, root);
  state.loadedSystems.add(systemId);
  state.loadingStatus[systemId] = { loading: false, loaded: true, progress: 100 };
  emit('loadingProgress', { systemId, ...state.loadingStatus[systemId] });
  emit('systemLoaded', systemId);
  viewer.invalidate(10);

  return root;
}

function findAncestorPartKey(node) {
  let cur = node;
  while (cur) {
    if (cur.userData?.partKey) return cur.userData.partKey;
    cur = cur.parent;
  }
  return null;
}

function processLoadedSystem(root, systemId) {
  const registeredNodes = [];
  const pKeys = [];

  root.traverse(child => {
    const rawZa = child.userData?.za_name;
    if (!rawZa) return;

    const partKey = `${systemId}::${rawZa}`;
    const hasAncestor = findAncestorPartKey(child.parent) !== null;

    child.userData.partKey = partKey;
    child.userData.zaName = rawZa;
    child.userData.systemId = systemId;
    child.userData._hadParentStructure = hasAncestor;

    registeredNodes.push(child);
    pKeys.push(partKey);
    partRegistry.set(partKey, {
      partKey,
      systemId,
      zaName: rawZa,
      node: child,
      ownMeshes: [],
      bounds: new THREE.Box3(),
      center: new THREE.Vector3()
    });
  });

  // Flatten nested structures so per-structure visibility is 100% independent
  root.updateMatrixWorld(true);
  for (const node of registeredNodes) {
    if (node.userData._hadParentStructure) {
      root.attach(node);
    }
  }
  root.updateMatrixWorld(true);

  // Freeze static transforms & precompute world AABBs + inverse matrices + enqueue Rust WASM BVH!
  root.traverse(child => {
    child.matrixAutoUpdate = false;
    child.matrixWorldAutoUpdate = false;

    if (!child.isMesh) return;

    if (!child.userData.baseMaterial && child.material) {
      if (useSimpleMaterials) {
        child.material = Array.isArray(child.material)
          ? child.material.map(toSimpleMaterial)
          : toSimpleMaterial(child.material);
      } else if (systemId === 'nervous' && !Array.isArray(child.material)) {
        if (!child.material.userData?._nerveTuned) {
          child.material.roughness = Math.min(child.material.roughness ?? 0.5, 0.42);
          child.material.userData = { ...(child.material.userData || {}), _nerveTuned: true };
        }
      }
      child.userData.baseMaterial = child.material;
    }

    child.userData.pickable = true;
    child.frustumCulled = true;

    if (child.geometry) {
      if (!child.geometry.boundingBox) child.geometry.computeBoundingBox();
      if (!child.geometry.boundingSphere) child.geometry.computeBoundingSphere();

      // Cache world-space bounding box & inverse world matrix once (eliminates per-hover matrix math!)
      child.userData._worldBox = child.geometry.boundingBox.clone().applyMatrix4(child.matrixWorld);
      child.userData._invWorldMatrix = child.matrixWorld.clone().invert();

      // Enqueue geometry into Rust WebAssembly BVH builder
      enqueueGeometryForWasmBvh(child.geometry);
    }

    const ownerKey = findAncestorPartKey(child);
    if (ownerKey) {
      child.userData.ownerPartKey = ownerKey;
      const entry = partRegistry.get(ownerKey);
      if (entry && child.userData._worldBox) {
        entry.ownMeshes.push(child);
        entry.bounds.union(child.userData._worldBox);
        pickableMeshes.push(child);
      }
    }
  });

  for (const pk of pKeys) {
    const entry = partRegistry.get(pk);
    if (entry && !entry.bounds.isEmpty()) {
      entry.bounds.getCenter(entry.center);
    }
  }

  systemParts.set(systemId, pKeys);
}
