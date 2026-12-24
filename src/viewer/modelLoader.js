// GLTF + Draco Model Loader, Hierarchy Flattener & Spatial Bounds Registry
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { state, emit } from '../state/store.js';

const dracoLoader = new DRACOLoader();
dracoLoader.setDecoderPath('./draco/');
dracoLoader.preload();

// Registries keyed by `partKey` = `${systemId}::${za_name}`
const partRegistry = new Map(); // partKey -> { partKey, systemId, zaName, node, ownMeshes: Mesh[], bounds: Box3, center: Vector3 }
const systemParts = new Map();  // systemId -> partKey[]
const modelRoots = new Map();   // systemId -> THREE.Group
const inFlight = new Map();

export function getPartEntry(partKey) {
  return partRegistry.get(partKey) || null;
}

export function getAllPartEntries() {
  return partRegistry;
}

export function getSystemPartKeys(systemId) {
  return systemParts.get(systemId) || [];
}

export function getPickTargets() {
  return Array.from(modelRoots.values());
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

  if (viewer.renderer?.compileAsync) {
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

  // Detach nested structures to system root while preserving exact world transform,
  // so hiding/isolating a parent structure never hides nested child structures!
  root.updateMatrixWorld(true);
  for (const node of registeredNodes) {
    if (node.userData._hadParentStructure) {
      root.attach(node);
    }
  }
  root.updateMatrixWorld(true);

  // Assign every THREE.Mesh to its closest structure owner & setup base material
  root.traverse(child => {
    if (!child.isMesh) return;

    if (!child.userData.baseMaterial && child.material) {
      // Enhance nerve visibility slightly so delicate nerve fibers read crisply in 3D
      if (systemId === 'nervous' && !Array.isArray(child.material)) {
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
    }

    const ownerKey = findAncestorPartKey(child);
    if (ownerKey) {
      child.userData.ownerPartKey = ownerKey;
      const entry = partRegistry.get(ownerKey);
      if (entry) {
        entry.ownMeshes.push(child);
        const meshBox = new THREE.Box3().setFromObject(child);
        entry.bounds.union(meshBox);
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
