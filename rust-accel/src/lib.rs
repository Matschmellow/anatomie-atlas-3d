// High-Performance Rust -> WebAssembly Accelerator for AnatomieAtlas 3D
// Zero external crates: Flat 32-byte Pre-Order BVH, Precomputed-Edge Möller-Trumbore Raycasting,
// 3D Euclidean Neighbor Search & Stack-Allocated Levenshtein / Fuzzy String Matching.

use std::cell::RefCell;
use std::cmp::Ordering;

const LEAF_MAX_TRIS: usize = 4;
const EPSILON: f32 = 1e-7;

/// Precomputed triangle for ultra-fast Möller-Trumbore ray intersection (36 bytes)
#[derive(Clone, Copy)]
struct PreTri {
    ax: f32,
    ay: f32,
    az: f32,
    e1x: f32,
    e1y: f32,
    e1z: f32,
    e2x: f32,
    e2y: f32,
    e2z: f32,
    orig_face: u32,
}

/// Temporary build metadata used only while constructing a mesh's BVH
#[derive(Clone, Copy)]
struct BuildTri {
    min_x: f32,
    min_y: f32,
    min_z: f32,
    max_x: f32,
    max_y: f32,
    max_z: f32,
    cx: f32,
    cy: f32,
    cz: f32,
    tri: PreTri,
}

/// Cache-friendly 32-byte BVH Node in Pre-Order DFS layout:
/// - If `count > 0`: Leaf node containing `count` triangles starting at `right_or_first`.
/// - If `count == 0`: Internal node; left child is ALWAYS `node_idx + 1`, right child is `right_or_first`.
#[repr(C)]
#[derive(Clone, Copy)]
struct BvhNode {
    min_x: f32,
    min_y: f32,
    min_z: f32,
    right_or_first: u32,
    max_x: f32,
    max_y: f32,
    max_z: f32,
    count: u32,
}

struct MeshBvh {
    nodes: Vec<BvhNode>,
    tris: Vec<PreTri>,
}

struct Engine {
    meshes: Vec<Option<MeshBvh>>,
    total_nodes: u32,
    total_tris: u32,

    // Reusable input/output scratch buffers mapped directly into JS TypedArrays
    vert_scratch: Vec<f32>,
    idx_scratch: Vec<u32>,
    centroids: Vec<f32>,
    allowed_mask: Vec<u8>,
    out_indices: Vec<u32>,
    str_buf_a: [u8; 512],
    str_buf_b: [u8; 512],

    // Latest raycast hit details
    hit_x: f32,
    hit_y: f32,
    hit_z: f32,
    hit_face: u32,
}

impl Engine {
    fn new() -> Self {
        Self {
            meshes: Vec::with_capacity(1600),
            total_nodes: 0,
            total_tris: 0,
            vert_scratch: Vec::new(),
            idx_scratch: Vec::new(),
            centroids: Vec::new(),
            allowed_mask: Vec::new(),
            out_indices: vec![0; 64],
            str_buf_a: [0; 512],
            str_buf_b: [0; 512],
            hit_x: 0.0,
            hit_y: 0.0,
            hit_z: 0.0,
            hit_face: 0,
        }
    }
}

thread_local! {
    static ENGINE: RefCell<Engine> = RefCell::new(Engine::new());
}

fn build_bvh_recursive(
    nodes: &mut Vec<BvhNode>,
    out_tris: &mut Vec<PreTri>,
    work: &mut [BuildTri],
    depth: u32,
) -> u32 {
    let node_idx = nodes.len() as u32;

    let mut min_x = f32::INFINITY;
    let mut min_y = f32::INFINITY;
    let mut min_z = f32::INFINITY;
    let mut max_x = f32::NEG_INFINITY;
    let mut max_y = f32::NEG_INFINITY;
    let mut max_z = f32::NEG_INFINITY;

    let mut cmin_x = f32::INFINITY;
    let mut cmin_y = f32::INFINITY;
    let mut cmin_z = f32::INFINITY;
    let mut cmax_x = f32::NEG_INFINITY;
    let mut cmax_y = f32::NEG_INFINITY;
    let mut cmax_z = f32::NEG_INFINITY;

    for bt in work.iter() {
        if bt.min_x < min_x { min_x = bt.min_x; }
        if bt.min_y < min_y { min_y = bt.min_y; }
        if bt.min_z < min_z { min_z = bt.min_z; }
        if bt.max_x > max_x { max_x = bt.max_x; }
        if bt.max_y > max_y { max_y = bt.max_y; }
        if bt.max_z > max_z { max_z = bt.max_z; }

        if bt.cx < cmin_x { cmin_x = bt.cx; }
        if bt.cy < cmin_y { cmin_y = bt.cy; }
        if bt.cz < cmin_z { cmin_z = bt.cz; }
        if bt.cx > cmax_x { cmax_x = bt.cx; }
        if bt.cy > cmax_y { cmax_y = bt.cy; }
        if bt.cz > cmax_z { cmax_z = bt.cz; }
    }

    let n = work.len();
    let ext_x = cmax_x - cmin_x;
    let ext_y = cmax_y - cmin_y;
    let ext_z = cmax_z - cmin_z;
    let max_ext = ext_x.max(ext_y).max(ext_z);

    if n <= LEAF_MAX_TRIS || depth >= 26 || max_ext < 1e-6 {
        let first = out_tris.len() as u32;
        for bt in work.iter() {
            out_tris.push(bt.tri);
        }
        nodes.push(BvhNode {
            min_x,
            min_y,
            min_z,
            right_or_first: first,
            max_x,
            max_y,
            max_z,
            count: n as u32,
        });
        return node_idx;
    }

    // Reserve pre-order slot for internal node
    nodes.push(BvhNode {
        min_x,
        min_y,
        min_z,
        right_or_first: 0,
        max_x,
        max_y,
        max_z,
        count: 0,
    });

    // Split along axis of widest centroid spread using O(N) median selection
    let axis = if ext_x >= ext_y && ext_x >= ext_z {
        0
    } else if ext_y >= ext_z {
        1
    } else {
        2
    };

    let mid = n / 2;
    work.select_nth_unstable_by(mid, |a, b| {
        let (va, vb) = match axis {
            0 => (a.cx, b.cx),
            1 => (a.cy, b.cy),
            _ => (a.cz, b.cz),
        };
        va.partial_cmp(&vb).unwrap_or(Ordering::Equal)
    });

    let (left_slice, right_slice) = work.split_at_mut(mid);
    // Left child is placed immediately at `node_idx + 1`
    build_bvh_recursive(nodes, out_tris, left_slice, depth + 1);
    let right_idx = build_bvh_recursive(nodes, out_tris, right_slice, depth + 1);

    nodes[node_idx as usize].right_or_first = right_idx;
    node_idx
}

#[inline(always)]
fn ray_aabb_dist(
    node: &BvhNode,
    ox: f32,
    oy: f32,
    oz: f32,
    inv_dx: f32,
    inv_dy: f32,
    inv_dz: f32,
    max_t: f32,
) -> f32 {
    let tx1 = (node.min_x - ox) * inv_dx;
    let tx2 = (node.max_x - ox) * inv_dx;
    let mut tmin = tx1.min(tx2);
    let mut tmax = tx1.max(tx2);

    let ty1 = (node.min_y - oy) * inv_dy;
    let ty2 = (node.max_y - oy) * inv_dy;
    tmin = tmin.max(ty1.min(ty2));
    tmax = tmax.min(ty1.max(ty2));

    let tz1 = (node.min_z - oz) * inv_dz;
    let tz2 = (node.max_z - oz) * inv_dz;
    tmin = tmin.max(tz1.min(tz2));
    tmax = tmax.min(tz1.max(tz2));

    if tmax >= tmin.max(0.0) && tmin < max_t {
        tmin.max(0.0)
    } else {
        f32::INFINITY
    }
}

#[inline(always)]
fn intersect_pre_tri(
    tri: &PreTri,
    ox: f32,
    oy: f32,
    oz: f32,
    dx: f32,
    dy: f32,
    dz: f32,
    cull_backface: bool,
) -> f32 {
    // pvec = cross(d, e2)
    let px = dy * tri.e2z - dz * tri.e2y;
    let py = dz * tri.e2x - dx * tri.e2z;
    let pz = dx * tri.e2y - dy * tri.e2x;

    let det = tri.e1x * px + tri.e1y * py + tri.e1z * pz;
    if cull_backface {
        if det < EPSILON {
            return -1.0;
        }
    } else if det > -EPSILON && det < EPSILON {
        return -1.0;
    }

    let inv_det = 1.0 / det;
    let tx = ox - tri.ax;
    let ty = oy - tri.ay;
    let tz = oz - tri.az;

    let u = (tx * px + ty * py + tz * pz) * inv_det;
    if !(0.0..=1.0).contains(&u) {
        return -1.0;
    }

    // qvec = cross(tvec, e1)
    let qx = ty * tri.e1z - tz * tri.e1y;
    let qy = tz * tri.e1x - tx * tri.e1z;
    let qz = tx * tri.e1y - ty * tri.e1x;

    let v = (dx * qx + dy * qy + dz * qz) * inv_det;
    if v < 0.0 || u + v > 1.0 {
        return -1.0;
    }

    let t = (tri.e2x * qx + tri.e2y * qy + tri.e2z * qz) * inv_det;
    if t > EPSILON {
        t
    } else {
        -1.0
    }
}

// ============================================================================
// Exported C-ABI Functions for JavaScript WebAssembly Bridge
// ============================================================================

#[no_mangle]
pub extern "C" fn prepare_vertex_scratch(len_f32: usize) -> *mut f32 {
    ENGINE.with(|e| {
        let mut eng = e.borrow_mut();
        if eng.vert_scratch.len() < len_f32 {
            eng.vert_scratch.resize(len_f32, 0.0);
        }
        eng.vert_scratch.as_mut_ptr()
    })
}

#[no_mangle]
pub extern "C" fn prepare_index_scratch(len_u32: usize) -> *mut u32 {
    ENGINE.with(|e| {
        let mut eng = e.borrow_mut();
        if eng.idx_scratch.len() < len_u32 {
            eng.idx_scratch.resize(len_u32, 0);
        }
        eng.idx_scratch.as_mut_ptr()
    })
}

/// Builds a flat binary BVH for `mesh_id` from data in `vert_scratch` and `idx_scratch`.
/// If `idx_len == 0`, treats `vert_scratch` as non-indexed triangles.
/// Returns the number of BVH nodes created.
#[no_mangle]
pub extern "C" fn build_mesh_bvh(mesh_id: usize, vert_len: usize, idx_len: usize) -> u32 {
    ENGINE.with(|e| {
        let mut eng = e.borrow_mut();
        if vert_len < 9 {
            return 0;
        }
        let tri_count = if idx_len >= 3 { idx_len / 3 } else { vert_len / 9 };
        if tri_count == 0 {
            return 0;
        }

        let mut work = Vec::with_capacity(tri_count);
        {
            let verts = &eng.vert_scratch[..vert_len];
            let indices = &eng.idx_scratch[..idx_len];
            let max_v = vert_len / 3;

            for t in 0..tri_count {
                let (i0, i1, i2) = if idx_len >= 3 {
                    (
                        indices[t * 3] as usize,
                        indices[t * 3 + 1] as usize,
                        indices[t * 3 + 2] as usize,
                    )
                } else {
                    (t * 3, t * 3 + 1, t * 3 + 2)
                };

                if i0 >= max_v || i1 >= max_v || i2 >= max_v {
                    continue;
                }

                let ax = verts[i0 * 3];
                let ay = verts[i0 * 3 + 1];
                let az = verts[i0 * 3 + 2];
                let bx = verts[i1 * 3];
                let by = verts[i1 * 3 + 1];
                let bz = verts[i1 * 3 + 2];
                let cx = verts[i2 * 3];
                let cy = verts[i2 * 3 + 1];
                let cz = verts[i2 * 3 + 2];

                let min_x = ax.min(bx).min(cx);
                let min_y = ay.min(by).min(cy);
                let min_z = az.min(bz).min(cz);
                let max_x = ax.max(bx).max(cx);
                let max_y = ay.max(by).max(cy);
                let max_z = az.max(bz).max(cz);

                work.push(BuildTri {
                    min_x,
                    min_y,
                    min_z,
                    max_x,
                    max_y,
                    max_z,
                    cx: (ax + bx + cx) * (1.0 / 3.0),
                    cy: (ay + by + cy) * (1.0 / 3.0),
                    cz: (az + bz + cz) * (1.0 / 3.0),
                    tri: PreTri {
                        ax,
                        ay,
                        az,
                        e1x: bx - ax,
                        e1y: by - ay,
                        e1z: bz - az,
                        e2x: cx - ax,
                        e2y: cy - ay,
                        e2z: cz - az,
                        orig_face: t as u32,
                    },
                });
            }
        }

        if work.is_empty() {
            return 0;
        }

        let mut nodes = Vec::with_capacity((work.len() / 2).max(1));
        let mut tris = Vec::with_capacity(work.len());
        build_bvh_recursive(&mut nodes, &mut tris, &mut work, 0);

        let node_cnt = nodes.len() as u32;
        let tri_cnt = tris.len() as u32;

        if eng.meshes.len() <= mesh_id {
            eng.meshes.resize_with(mesh_id + 1, || None);
        }
        if let Some(prev) = eng.meshes[mesh_id].take() {
            eng.total_nodes = eng.total_nodes.saturating_sub(prev.nodes.len() as u32);
            eng.total_tris = eng.total_tris.saturating_sub(prev.tris.len() as u32);
        }
        eng.total_nodes += node_cnt;
        eng.total_tris += tri_cnt;
        eng.meshes[mesh_id] = Some(MeshBvh { nodes, tris });

        node_cnt
    })
}

/// Raycasts a local-space ray `(ox, oy, oz) + t * (dx, dy, dz)` against `mesh_id`'s BVH.
/// Returns closest hit `t` (`0 < t < max_t`), or `-1.0` if no intersection.
#[no_mangle]
pub extern "C" fn raycast_mesh_bvh(
    mesh_id: usize,
    ox: f32,
    oy: f32,
    oz: f32,
    dx: f32,
    dy: f32,
    dz: f32,
    max_t: f32,
    cull_backface: u32,
) -> f32 {
    ENGINE.with(|e| {
        let mut eng = e.borrow_mut();
        let bvh = match eng.meshes.get(mesh_id).and_then(|m| m.as_ref()) {
            Some(b) if !b.nodes.is_empty() => b,
            _ => return -1.0,
        };

        let inv_dx = if dx.abs() > 1e-12 { 1.0 / dx } else { f32::INFINITY.copysign(dx) };
        let inv_dy = if dy.abs() > 1e-12 { 1.0 / dy } else { f32::INFINITY.copysign(dy) };
        let inv_dz = if dz.abs() > 1e-12 { 1.0 / dz } else { f32::INFINITY.copysign(dz) };

        let nodes = &bvh.nodes;
        let tris = &bvh.tris;

        if ray_aabb_dist(&nodes[0], ox, oy, oz, inv_dx, inv_dy, inv_dz, max_t) == f32::INFINITY {
            return -1.0;
        }

        let cull = cull_backface != 0;
        let mut best_t = max_t;
        let mut best_face: u32 = u32::MAX;

        let mut stack = [0u32; 64];
        let mut sp: usize = 1;
        stack[0] = 0;

        while sp > 0 {
            sp -= 1;
            let idx = stack[sp] as usize;
            let node = &nodes[idx];

            if node.count > 0 {
                let start = node.right_or_first as usize;
                let end = start + node.count as usize;
                for tri in &tris[start..end] {
                    let t = intersect_pre_tri(tri, ox, oy, oz, dx, dy, dz, cull);
                    if t > 0.0 && t < best_t {
                        best_t = t;
                        best_face = tri.orig_face;
                    }
                }
            } else {
                let left_idx = idx + 1;
                let right_idx = node.right_or_first as usize;

                let dl = ray_aabb_dist(&nodes[left_idx], ox, oy, oz, inv_dx, inv_dy, inv_dz, best_t);
                let dr = ray_aabb_dist(&nodes[right_idx], ox, oy, oz, inv_dx, inv_dy, inv_dz, best_t);

                // Visit nearer child LAST pushed (= FIRST popped) for optimal early ray pruning!
                if dl < f32::INFINITY && dr < f32::INFINITY {
                    if dl <= dr {
                        if sp + 2 <= 64 {
                            stack[sp] = right_idx as u32;
                            stack[sp + 1] = left_idx as u32;
                            sp += 2;
                        }
                    } else if sp + 2 <= 64 {
                        stack[sp] = left_idx as u32;
                        stack[sp + 1] = right_idx as u32;
                        sp += 2;
                    }
                } else if dl < f32::INFINITY {
                    if sp < 64 {
                        stack[sp] = left_idx as u32;
                        sp += 1;
                    }
                } else if dr < f32::INFINITY && sp < 64 {
                    stack[sp] = right_idx as u32;
                    sp += 1;
                }
            }
        }

        if best_face != u32::MAX {
            eng.hit_x = ox + dx * best_t;
            eng.hit_y = oy + dy * best_t;
            eng.hit_z = oz + dz * best_t;
            eng.hit_face = best_face;
            best_t
        } else {
            -1.0
        }
    })
}

#[no_mangle]
pub extern "C" fn get_hit_x() -> f32 {
    ENGINE.with(|e| e.borrow().hit_x)
}

#[no_mangle]
pub extern "C" fn get_hit_y() -> f32 {
    ENGINE.with(|e| e.borrow().hit_y)
}

#[no_mangle]
pub extern "C" fn get_hit_z() -> f32 {
    ENGINE.with(|e| e.borrow().hit_z)
}

#[no_mangle]
pub extern "C" fn get_hit_face() -> u32 {
    ENGINE.with(|e| e.borrow().hit_face)
}

#[no_mangle]
pub extern "C" fn get_total_bvh_nodes() -> u32 {
    ENGINE.with(|e| e.borrow().total_nodes)
}

#[no_mangle]
pub extern "C" fn get_total_bvh_tris() -> u32 {
    ENGINE.with(|e| e.borrow().total_tris)
}

// ============================================================================
// 3D Spatial Nearest-Neighbor Search in Rust
// ============================================================================

#[no_mangle]
pub extern "C" fn prepare_centroids_buf(structure_count: usize) -> *mut f32 {
    ENGINE.with(|e| {
        let mut eng = e.borrow_mut();
        eng.centroids.resize(structure_count * 3, f32::NAN);
        eng.allowed_mask.resize(structure_count, 1);
        eng.centroids.as_mut_ptr()
    })
}

#[no_mangle]
pub extern "C" fn prepare_mask_buf(structure_count: usize) -> *mut u8 {
    ENGINE.with(|e| {
        let mut eng = e.borrow_mut();
        if eng.allowed_mask.len() < structure_count {
            eng.allowed_mask.resize(structure_count, 1);
        }
        eng.allowed_mask.as_mut_ptr()
    })
}

#[no_mangle]
pub extern "C" fn get_out_indices_ptr() -> *const u32 {
    ENGINE.with(|e| e.borrow().out_indices.as_ptr())
}

#[no_mangle]
pub extern "C" fn find_k_nearest_3d(target_idx: usize, k: usize) -> u32 {
    ENGINE.with(|e| {
        let mut eng = e.borrow_mut();
        let n = eng.centroids.len() / 3;
        if target_idx >= n || k == 0 {
            return 0;
        }
        let tx = eng.centroids[target_idx * 3];
        let ty = eng.centroids[target_idx * 3 + 1];
        let tz = eng.centroids[target_idx * 3 + 2];
        if tx.is_nan() {
            return 0;
        }

        let k_clamped = k.min(64);
        let mut best: Vec<(f32, u32)> = Vec::with_capacity(n);

        for i in 0..n {
            if i == target_idx || eng.allowed_mask.get(i).copied().unwrap_or(0) == 0 {
                continue;
            }
            let cx = eng.centroids[i * 3];
            if cx.is_nan() {
                continue;
            }
            let dx = cx - tx;
            let dy = eng.centroids[i * 3 + 1] - ty;
            let dz = eng.centroids[i * 3 + 2] - tz;
            let d2 = dx * dx + dy * dy + dz * dz;
            best.push((d2, i as u32));
        }

        if best.len() > k_clamped {
            best.select_nth_unstable_by(k_clamped, |a, b| {
                a.0.partial_cmp(&b.0).unwrap_or(Ordering::Equal)
            });
            best.truncate(k_clamped);
        }
        best.sort_unstable_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(Ordering::Equal));

        for (slot, &(_, idx)) in best.iter().enumerate() {
            eng.out_indices[slot] = idx;
        }
        best.len() as u32
    })
}

// ============================================================================
// Stack-Allocated UTF-8 Levenshtein Distance for Quiz Fuzzy Matching
// ============================================================================

#[no_mangle]
pub extern "C" fn get_str_buf_a_ptr() -> *mut u8 {
    ENGINE.with(|e| e.borrow_mut().str_buf_a.as_mut_ptr())
}

#[no_mangle]
pub extern "C" fn get_str_buf_b_ptr() -> *mut u8 {
    ENGINE.with(|e| e.borrow_mut().str_buf_b.as_mut_ptr())
}

#[no_mangle]
pub extern "C" fn levenshtein_ascii(len_a: usize, len_b: usize) -> u32 {
    ENGINE.with(|e| {
        let eng = e.borrow();
        let m = len_a.min(255);
        let n = len_b.min(255);
        if m == 0 {
            return n as u32;
        }
        if n == 0 {
            return m as u32;
        }
        let a = &eng.str_buf_a[..m];
        let b = &eng.str_buf_b[..n];

        let mut dp = [0u16; 256];
        for (i, val) in dp.iter_mut().enumerate().take(m + 1) {
            *val = i as u16;
        }

        for &bj in b.iter() {
            let mut prev = dp[0];
            dp[0] += 1;
            for i in 1..=m {
                let tmp = dp[i];
                let cost = if a[i - 1] == bj { 0 } else { 1 };
                let ins = dp[i] + 1;
                let del = dp[i - 1] + 1;
                let sub = prev + cost;
                dp[i] = ins.min(del).min(sub);
                prev = tmp;
            }
        }
        dp[m] as u32
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_bvh_raycast_and_levenshtein() {
        // Two triangles in z = 0 plane
        let verts: [f32; 18] = [
            0.0, 0.0, 0.0,  1.0, 0.0, 0.0,  0.0, 1.0, 0.0,
            2.0, 0.0, -1.0, 3.0, 0.0, -1.0, 2.0, 1.0, -1.0,
        ];
        let ptr = prepare_vertex_scratch(verts.len());
        unsafe {
            std::ptr::copy_nonoverlapping(verts.as_ptr(), ptr, verts.len());
        }
        let nodes = build_mesh_bvh(0, verts.len(), 0);
        assert!(nodes >= 1);

        let t_hit = raycast_mesh_bvh(0, 0.25, 0.25, 2.0, 0.0, 0.0, -1.0, 100.0, 0);
        assert!((t_hit - 2.0).abs() < 1e-4);
        assert_eq!(get_hit_face(), 0);

        let t_miss = raycast_mesh_bvh(0, -1.0, -1.0, 2.0, 0.0, 0.0, -1.0, 100.0, 0);
        assert!(t_miss < 0.0);

        let s1 = b"musculus biceps brachii";
        let s2 = b"musculus bizeps brachi";
        unsafe {
            std::ptr::copy_nonoverlapping(s1.as_ptr(), get_str_buf_a_ptr(), s1.len());
            std::ptr::copy_nonoverlapping(s2.as_ptr(), get_str_buf_b_ptr(), s2.len());
        }
        assert_eq!(levenshtein_ascii(s1.len(), s2.len()), 2);
    }
}
