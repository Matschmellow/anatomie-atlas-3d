// Three.js Scene with Hardware Quality Profiles, Dynamic Resolution & Demand-Driven Render Loop
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { getQualityProfile } from '../perf/quality.js';

export function createViewer(canvasId = 'anatomyCanvas') {
  const canvas = document.getElementById(canvasId);
  if (!canvas) throw new Error(`Canvas #${canvasId} not found`);

  const container = canvas.parentElement || canvas;
  const profile = getQualityProfile();

  const scene = new THREE.Scene();
  scene.background = null;
  scene.matrixWorldAutoUpdate = true;

  const getViewport = () => ({
    width: Math.max(container.clientWidth, 1),
    height: Math.max(container.clientHeight, 1)
  });

  const initial = getViewport();
  const deviceDpr = () => window.devicePixelRatio || 1;
  const fullDpr = () => Math.min(deviceDpr(), profile.maxDpr);
  // Motion DPR adapts downward at runtime if the GPU can't keep up while rotating
  let adaptiveMotionDpr = Math.min(deviceDpr(), profile.motionDpr);
  const motionDpr = () => Math.min(adaptiveMotionDpr, fullDpr());

  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: profile.antialias,
    alpha: true,
    // Avoid forcing hot discrete GPUs on old dual-GPU 15" Intel MacBook Pros in Eco mode
    powerPreference: profile.id === 'eco' ? 'default' : 'high-performance',
    stencil: false,
    depth: true,
    preserveDrawingBuffer: false
  });
  renderer.setPixelRatio(fullDpr());
  renderer.setSize(initial.width, initial.height, false);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = profile.toneMapping ? THREE.ACESFilmicToneMapping : THREE.NoToneMapping;
  renderer.toneMappingExposure = 1.08;
  renderer.shadowMap.enabled = false;
  renderer.info.autoReset = true;

  const camera = new THREE.PerspectiveCamera(44, initial.width / initial.height, 0.005, 50);
  camera.position.set(0, 0.92, 2.35);

  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.dampingFactor = profile.id === 'eco' ? 0.12 : 0.065; // shorter coast-out = fewer frames on slow GPUs
  controls.enablePan = true;
  controls.enableZoom = true;
  controls.enableRotate = true;
  controls.minDistance = 0.03;
  controls.maxDistance = 8.0;
  controls.maxPolarAngle = Math.PI * 0.96;
  controls.minPolarAngle = Math.PI * 0.04;
  controls.target.set(0, 0.88, 0);
  controls.touches = {
    ONE: THREE.TOUCH.ROTATE,
    TWO: THREE.TOUCH.DOLLY_PAN
  };
  controls.update();

  // Lighting rig scaled to the GPU: directional lights cost per-pixel shader loop iterations
  const lights = {};
  if (profile.lightRig === 'minimal') {
    lights.ambient = new THREE.AmbientLight(0xffffff, 0.65);
    lights.hemi = new THREE.HemisphereLight(0xdbeafe, 0x1e1b18, 0.5);
    lights.key = new THREE.DirectionalLight(0xfffaf0, 1.15);
    lights.back = new THREE.DirectionalLight(0xdbeafe, 0.75);
    lights.key.position.set(2.5, 3.2, 3.5);
    lights.back.position.set(-1.5, 2.2, -3.2);
  } else if (profile.lightRig === 'reduced') {
    lights.ambient = new THREE.AmbientLight(0xffffff, 0.7);
    lights.hemi = new THREE.HemisphereLight(0xdbeafe, 0x1e1b18, 0.5);
    lights.key = new THREE.DirectionalLight(0xfffaf0, 1.2);
    lights.fill = new THREE.DirectionalLight(0x93c5fd, 0.55);
    lights.backKey = new THREE.DirectionalLight(0xf8fafc, 0.85);
    lights.key.position.set(2.5, 3.2, 3.5);
    lights.fill.position.set(-3.0, 1.8, 2.0);
    lights.backKey.position.set(1.5, 2.2, -3.2);
  } else {
    lights.ambient = new THREE.AmbientLight(0xffffff, 0.65);
    lights.hemi = new THREE.HemisphereLight(0xdbeafe, 0x1e1b18, 0.45);
    lights.key = new THREE.DirectionalLight(0xfffaf0, 1.15);
    lights.fill = new THREE.DirectionalLight(0x93c5fd, 0.55);
    lights.rim = new THREE.DirectionalLight(0xfef08a, 0.4);
    lights.backKey = new THREE.DirectionalLight(0xf8fafc, 0.75);
    lights.key.position.set(2.5, 3.2, 3.5);
    lights.fill.position.set(-3.0, 1.8, 2.0);
    lights.rim.position.set(0, 2.5, -3.5);
    lights.backKey.position.set(1.5, 2.2, -3.2);
  }

  Object.values(lights).forEach(l => {
    l.updateMatrixWorld(true);
    l.matrixAutoUpdate = false;
    scene.add(l);
  });

  // Floor reference ring
  const ringGeo = new THREE.RingGeometry(0.28, 0.295, profile.id === 'eco' ? 40 : 64);
  ringGeo.rotateX(-Math.PI / 2);
  const ringMat = new THREE.MeshBasicMaterial({
    color: 0x38bdf8,
    transparent: true,
    opacity: 0.16,
    side: THREE.DoubleSide,
    depthWrite: false
  });
  const floorRing = new THREE.Mesh(ringGeo, ringMat);
  floorRing.position.set(0, 0.002, 0);
  floorRing.updateMatrixWorld(true);
  floorRing.matrixAutoUpdate = false;
  floorRing.userData.pickable = false;
  scene.add(floorRing);

  // Adaptive DPR & demand-driven animation loop (strictly non-reentrant!)
  let animId = null;
  let inLoop = false;
  let needsRender = true;
  let settleFrames = 20;
  let idleFrames = 0;
  let isInteracting = false;
  let lastMotionTs = 0;
  let currentDprMode = 'full';
  let pageVisible = !document.hidden;
  const frameCallbacks = new Set();

  // Frame-time monitor (only while actively rotating/dragging) → lowers motion DPR on slow GPUs
  let lastFrameTs = 0;
  let slowFrames = 0;
  let fastFrames = 0;
  const perfStats = { fps: 0, dpr: fullDpr(), drawCalls: 0, triangles: 0 };

  function applyDpr(target) {
    if (Math.abs(renderer.getPixelRatio() - target) > 0.02) {
      const { width, height } = getViewport();
      renderer.setPixelRatio(target);
      renderer.setSize(width, height, false);
    }
    perfStats.dpr = target;
  }

  function setDprMode(mode) {
    if (currentDprMode === mode) return;
    applyDpr(mode === 'motion' ? motionDpr() : fullDpr());
    currentDprMode = mode;
  }

  function scheduleLoop() {
    if (animId === null && !inLoop && pageVisible) {
      animId = requestAnimationFrame(loop);
    }
  }

  function invalidate(frames = 2) {
    needsRender = true;
    idleFrames = 0;
    settleFrames = Math.max(settleFrames, frames);
    scheduleLoop();
  }

  controls.addEventListener('start', () => {
    isInteracting = true;
    lastMotionTs = performance.now();
    lastFrameTs = 0;
    if (motionDpr() < fullDpr() - 0.05) setDprMode('motion');
    scheduleLoop();
  });

  controls.addEventListener('end', () => {
    isInteracting = false;
    lastMotionTs = performance.now();
    invalidate(profile.id === 'eco' ? 12 : 20);
  });

  controls.addEventListener('change', () => {
    lastMotionTs = performance.now();
    invalidate(profile.id === 'eco' ? 8 : 16);
  });

  function onResize() {
    const { width, height } = getViewport();
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    currentDprMode = 'full';
    renderer.setPixelRatio(fullDpr());
    renderer.setSize(width, height, false);
    perfStats.dpr = fullDpr();
    invalidate(4);
  }

  let resizeTimer = null;
  const debouncedResize = () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(onResize, 80);
  };
  const resizeObserver = new ResizeObserver(debouncedResize);
  resizeObserver.observe(container);
  window.addEventListener('resize', debouncedResize);

  // Stop the GPU entirely when the tab is hidden (saves battery & fan noise on old MacBooks)
  document.addEventListener('visibilitychange', () => {
    pageVisible = !document.hidden;
    if (!pageVisible && animId !== null) {
      cancelAnimationFrame(animId);
      animId = null;
    } else if (pageVisible) {
      invalidate(4);
    }
  });

  function trackMotionPerformance(ts) {
    if (!isInteracting) {
      lastFrameTs = 0;
      return;
    }
    if (lastFrameTs) {
      const dt = ts - lastFrameTs;
      perfStats.fps = Math.round(1000 / Math.max(dt, 1));
      if (dt > 38) {
        slowFrames++;
        fastFrames = 0;
      } else if (dt < 20) {
        fastFrames++;
        slowFrames = 0;
      }
      if (slowFrames >= 8 && adaptiveMotionDpr > profile.minDynamicDpr + 0.01) {
        adaptiveMotionDpr = Math.max(profile.minDynamicDpr, adaptiveMotionDpr - 0.15);
        slowFrames = 0;
        currentDprMode = 'motion';
        applyDpr(motionDpr());
      } else if (fastFrames >= 45 && adaptiveMotionDpr < profile.motionDpr - 0.01) {
        adaptiveMotionDpr = Math.min(profile.motionDpr, adaptiveMotionDpr + 0.1);
        fastFrames = 0;
        currentDprMode = 'motion';
        applyDpr(motionDpr());
      }
    }
    lastFrameTs = ts;
  }

  function loop(ts = performance.now()) {
    animId = null;
    if (!pageVisible) return;
    inLoop = true;

    try {
      const dampingMoving = controls.update();
      if (dampingMoving) {
        lastMotionTs = ts;
        settleFrames = Math.max(settleFrames, 2);
      }

      // Snap back to crisp full DPR once gesture + trackpad momentum + damping have settled
      if (!isInteracting && !dampingMoving && settleFrames <= 1 && currentDprMode !== 'full') {
        if (ts - lastMotionTs >= 180) {
          setDprMode('full');
          needsRender = true;
        }
      }

      frameCallbacks.forEach(cb => cb());

      const shouldRender = needsRender || settleFrames > 0;
      if (shouldRender) {
        if (settleFrames > 0) settleFrames--;
        needsRender = false;
        trackMotionPerformance(ts);
        renderer.render(scene, camera);
        perfStats.drawCalls = renderer.info.render.calls;
        perfStats.triangles = renderer.info.render.triangles;
        idleFrames = 0;
      } else {
        idleFrames++;
      }
    } finally {
      inLoop = false;
    }

    // Fully idle & at crisp resolution: park the loop (0% GPU / 0% CPU)
    if (idleFrames > 30 && frameCallbacks.size === 0 && !isInteracting && currentDprMode === 'full') {
      return;
    }
    scheduleLoop();
  }

  function start() {
    invalidate(10);
  }

  function onFrame(cb) {
    frameCallbacks.add(cb);
    invalidate(1);
    return () => frameCallbacks.delete(cb);
  }

  // Wheel / pointer on canvas wakes a parked loop so OrbitControls updates immediately
  const wake = () => invalidate(2);
  canvas.addEventListener('pointerdown', wake, { passive: true });
  canvas.addEventListener('wheel', wake, { passive: true });
  canvas.addEventListener('touchstart', wake, { passive: true });

  return {
    scene,
    camera,
    renderer,
    controls,
    lights,
    canvas,
    container,
    profile,
    perfStats,
    invalidate,
    onFrame,
    onResize,
    start
  };
}
