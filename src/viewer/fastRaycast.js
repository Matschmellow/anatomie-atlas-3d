// Ultra-fast zero-dependency spatial triangle grid accelerator & pickable-filter raycaster
import * as THREE from 'three';

const _inverseMatrix = new THREE.Matrix4();
const _ray = new THREE.Ray();
const _box = new THREE.Box3();
const _vA = new THREE.Vector3();
const _vB = new THREE.Vector3();
const _vC = new THREE.Vector3();
const _intersectPoint = new THREE.Vector3();
const _worldPoint = new THREE.Vector3();

const GRID_DIM = 4; // 4x4x4 = 64 spatial cells for dense meshes
const TRIANGLE_THRESHOLD = 1500;

function buildSpatialGrid(geometry) {
  if (geometry.userData._spatialGrid !== undefined) return geometry.userData._spatialGrid;

  const pos = geometry.attributes.position;
  if (!pos) {
    geometry.userData._spatialGrid = null;
    return null;
  }

  const index = geometry.index;
  const triCount = index ? Math.floor(index.count / 3) : Math.floor(pos.count / 3);
  if (triCount < TRIANGLE_THRESHOLD) {
    geometry.userData._spatialGrid = null;
    return null;
  }

  if (!geometry.boundingBox) geometry.computeBoundingBox();
  const bb = geometry.boundingBox;
  const minX = bb.min.x, minY = bb.min.y, minZ = bb.min.z;
  const sizeX = Math.max(bb.max.x - minX, 1e-6);
  const sizeY = Math.max(bb.max.y - minY, 1e-6);
  const sizeZ = Math.max(bb.max.z - minZ, 1e-6);

  const cellCount = GRID_DIM * GRID_DIM * GRID_DIM;
  const cellBoxes = new Array(cellCount);
  const cellTris = new Array(cellCount);

  const stepX = sizeX / GRID_DIM;
  const stepY = sizeY / GRID_DIM;
  const stepZ = sizeZ / GRID_DIM;

  for (let iz = 0; iz < GRID_DIM; iz++) {
    for (let iy = 0; iy < GRID_DIM; iy++) {
      for (let ix = 0; ix < GRID_DIM; ix++) {
        const cIdx = ix + iy * GRID_DIM + iz * GRID_DIM * GRID_DIM;
        cellBoxes[cIdx] = new THREE.Box3(
          new THREE.Vector3(minX + ix * stepX, minY + iy * stepY, minZ + iz * stepZ),
          new THREE.Vector3(minX + (ix + 1) * stepX, minY + (iy + 1) * stepY, minZ + (iz + 1) * stepZ)
        );
        cellTris[cIdx] = [];
      }
    }
  }

  for (let t = 0; t < triCount; t++) {
    const i0 = index ? index.getX(t * 3) : t * 3;
    const i1 = index ? index.getX(t * 3 + 1) : t * 3 + 1;
    const i2 = index ? index.getX(t * 3 + 2) : t * 3 + 2;

    const ax = pos.getX(i0), ay = pos.getY(i0), az = pos.getZ(i0);
    const bx = pos.getX(i1), by = pos.getY(i1), bz = pos.getZ(i1);
    const cx = pos.getX(i2), cy = pos.getY(i2), cz = pos.getZ(i2);

    const tMinX = Math.min(ax, bx, cx), tMaxX = Math.max(ax, bx, cx);
    const tMinY = Math.min(ay, by, cy), tMaxY = Math.max(ay, by, cy);
    const tMinZ = Math.min(az, bz, cz), tMaxZ = Math.max(az, bz, cz);

    const x0 = Math.max(0, Math.min(GRID_DIM - 1, Math.floor(((tMinX - minX) / sizeX) * GRID_DIM)));
    const x1 = Math.max(0, Math.min(GRID_DIM - 1, Math.floor(((tMaxX - minX) / sizeX) * GRID_DIM)));
    const y0 = Math.max(0, Math.min(GRID_DIM - 1, Math.floor(((tMinY - minY) / sizeY) * GRID_DIM)));
    const y1 = Math.max(0, Math.min(GRID_DIM - 1, Math.floor(((tMaxY - minY) / sizeY) * GRID_DIM)));
    const z0 = Math.max(0, Math.min(GRID_DIM - 1, Math.floor(((tMinZ - minZ) / sizeZ) * GRID_DIM)));
    const z1 = Math.max(0, Math.min(GRID_DIM - 1, Math.floor(((tMaxZ - minZ) / sizeZ) * GRID_DIM)));

    for (let iz = z0; iz <= z1; iz++) {
      for (let iy = y0; iy <= y1; iy++) {
        for (let ix = x0; ix <= x1; ix++) {
          cellTris[ix + iy * GRID_DIM + iz * GRID_DIM * GRID_DIM].push(t);
        }
      }
    }
  }

  // Filter to non-empty cells only
  const nonEmptyCells = [];
  for (let i = 0; i < cellCount; i++) {
    if (cellTris[i].length > 0) {
      nonEmptyCells.push({
        box: cellBoxes[i],
        tris: new Uint32Array(cellTris[i])
      });
    }
  }

  const grid = { cells: nonEmptyCells, triCount, stamp: new Uint32Array(triCount), curStamp: 1 };
  geometry.userData._spatialGrid = grid;
  return grid;
}

const origRaycast = THREE.Mesh.prototype.raycast;

export function installFastRaycast() {
  THREE.Mesh.prototype.raycast = function acceleratedAnatomyRaycast(raycaster, intersects) {
    // Skip invisible or non-pickable X-ray reference meshes immediately!
    if (!this.visible || this.userData.pickable === false || this.material === undefined) return;

    const geometry = this.geometry;
    if (!geometry) return;

    if (geometry.boundingSphere === null) geometry.computeBoundingSphere();
    if (geometry.boundingBox === null) geometry.computeBoundingBox();

    // Fast world-space bounding sphere check
    _box.copy(geometry.boundingBox).applyMatrix4(this.matrixWorld);
    if (!raycaster.ray.intersectsBox(_box)) return;

    const grid = buildSpatialGrid(geometry);
    if (!grid) {
      // Small mesh (<1,500 tris): native Three.js raycast is already ~0.02 ms
      origRaycast.call(this, raycaster, intersects);
      return;
    }

    // Transform ray to local mesh space
    _inverseMatrix.copy(this.matrixWorld).invert();
    _ray.copy(raycaster.ray).applyMatrix4(_inverseMatrix);

    if (!_ray.intersectsBox(geometry.boundingBox)) return;

    const pos = geometry.attributes.position;
    const index = geometry.index;
    const backfaceCulling = this.material.side === THREE.FrontSide;

    grid.curStamp = (grid.curStamp + 1) >>> 0 || 1;
    const stampVal = grid.curStamp;
    const stampArr = grid.stamp;

    let bestDist = Infinity;
    let bestHit = null;

    for (let c = 0; c < grid.cells.length; c++) {
      const cell = grid.cells[c];
      if (!_ray.intersectsBox(cell.box)) continue;

      const tris = cell.tris;
      for (let k = 0; k < tris.length; k++) {
        const t = tris[k];
        if (stampArr[t] === stampVal) continue;
        stampArr[t] = stampVal;

        const i0 = index ? index.getX(t * 3) : t * 3;
        const i1 = index ? index.getX(t * 3 + 1) : t * 3 + 1;
        const i2 = index ? index.getX(t * 3 + 2) : t * 3 + 2;

        _vA.fromBufferAttribute(pos, i0);
        _vB.fromBufferAttribute(pos, i1);
        _vC.fromBufferAttribute(pos, i2);

        const hitPt = _ray.intersectTriangle(_vA, _vB, _vC, backfaceCulling, _intersectPoint);
        if (!hitPt) continue;

        _worldPoint.copy(hitPt).applyMatrix4(this.matrixWorld);
        const dist = raycaster.ray.origin.distanceTo(_worldPoint);
        if (dist < raycaster.near || dist > raycaster.far) continue;

        if (dist < bestDist) {
          bestDist = dist;
          bestHit = {
            distance: dist,
            point: _worldPoint.clone(),
            object: this,
            faceIndex: t
          };
        }
      }
    }

    if (bestHit) {
      intersects.push(bestHit);
    }
  };
}
