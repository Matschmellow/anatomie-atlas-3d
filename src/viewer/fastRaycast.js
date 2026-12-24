// Rust-WASM BVH Raycaster + Precomputed World-AABB & Inverse-Matrix Accelerator
import * as THREE from 'three';
import {
  isWasmReady,
  buildGeometryBvhImmediate,
  wasmRaycastMesh
} from './wasmAccel.js';

const _inverseMatrix = new THREE.Matrix4();
const _ray = new THREE.Ray();
const _box = new THREE.Box3();
const _localHit = new THREE.Vector3();
const _worldPoint = new THREE.Vector3();

const WASM_TRI_MIN = 24;
const origRaycast = THREE.Mesh.prototype.raycast;

export function installFastRaycast() {
  THREE.Mesh.prototype.raycast = function rustAcceleratedRaycast(raycaster, intersects) {
    // 1. Instant skip for hidden or X-ray passthrough reference meshes
    if (!this.visible || this.userData.pickable === false || this.material === undefined) return;

    const geometry = this.geometry;
    if (!geometry) return;

    // 2. Zero-matrix-math world AABB rejection using precomputed static world box!
    const worldBox = this.userData._worldBox;
    if (worldBox) {
      if (!raycaster.ray.intersectsBox(worldBox)) return;
    } else {
      if (geometry.boundingBox === null) geometry.computeBoundingBox();
      _box.copy(geometry.boundingBox).applyMatrix4(this.matrixWorld);
      if (!raycaster.ray.intersectsBox(_box)) return;
    }

    // 3. Native Rust WebAssembly Flat-BVH Raycasting
    if (isWasmReady()) {
      const pos = geometry.attributes?.position;
      const triCount = geometry.index
        ? Math.floor(geometry.index.count / 3)
        : (pos ? Math.floor(pos.count / 3) : 0);

      if (triCount >= WASM_TRI_MIN) {
        let meshId = geometry.userData._wasmMeshId;
        if (meshId === undefined) {
          meshId = buildGeometryBvhImmediate(geometry);
        }

        if (meshId >= 0) {
          // Use precomputed inverse world matrix for static meshes (0 matrix inversions per hover!)
          const invMat = this.userData._invWorldMatrix || _inverseMatrix.copy(this.matrixWorld).invert();
          _ray.copy(raycaster.ray).applyMatrix4(invMat);

          const mat = Array.isArray(this.material) ? this.material[0] : this.material;
          const cullBackface = mat ? mat.side === THREE.FrontSide : false;

          const hit = wasmRaycastMesh(
            meshId,
            _ray.origin.x, _ray.origin.y, _ray.origin.z,
            _ray.direction.x, _ray.direction.y, _ray.direction.z,
            1e9,
            cullBackface
          );

          if (hit) {
            _localHit.set(hit.x, hit.y, hit.z);
            _worldPoint.copy(_localHit).applyMatrix4(this.matrixWorld);
            const worldDist = raycaster.ray.origin.distanceTo(_worldPoint);
            if (worldDist >= raycaster.near && worldDist <= raycaster.far) {
              intersects.push({
                distance: worldDist,
                point: _worldPoint.clone(),
                object: this,
                faceIndex: hit.faceIndex
              });
            }
          }
          return;
        }
      }
    }

    // 4. Fallback for tiny meshes (< 24 tris) or while WASM streams
    origRaycast.call(this, raycaster, intersects);
  };
}
