// Three.js WebGL2 Studio Scene with Adaptive Retina PixelRatio & Demand-Driven Render Loop
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

export function createViewer(canvasId = 'anatomyCanvas') {
  const canvas = document.getElementById(canvasId);
  if (!canvas) throw new Error(`Canvas #${canvasId} not found`);

  const container = canvas.parentElement || canvas;

  const scene = new THREE.Scene();
  scene.background = null;
  // Disable automatic per-frame recursive matrix recalculation for static subtrees
  scene.matrixWorldAutoUpdate = true;

  const getViewport = () => ({
    width: Math.max(container.clientWidth, 1),
    height: Math.max(container.clientHeight, 1)
  });

  const initial = getViewport();
  const fullDpr = () => Math.min(window.devicePixelRatio || 1, 2);
  const motionDpr = () => Math.min(window.devicePixelRatio || 1, 1.35);

  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: true,
    alpha: true,
    powerPreference: 'high-performance',
    stencil: false
  });
  renderer.setPixelRatio(fullDpr());
  renderer.setSize(initial.width, initial.height, false);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.08;

  const camera = new THREE.PerspectiveCamera(44, initial.width / initial.height, 0.005, 50);
  camera.position.set(0, 0.92, 2.35);

  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.dampingFactor = 0.065;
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

  // Studio 5-point anatomical lighting rig
  const lights = {
    ambient: new THREE.AmbientLight(0xffffff, 0.65),
    hemi: new THREE.HemisphereLight(0xdbeafe, 0x1e1b18, 0.45),
    key: new THREE.DirectionalLight(0xfffaf0, 1.15),
    fill: new THREE.DirectionalLight(0x93c5fd, 0.55),
    rim: new THREE.DirectionalLight(0xfef08a, 0.4),
    backKey: new THREE.DirectionalLight(0xf8fafc, 0.75)
  };
  lights.key.position.set(2.5, 3.2, 3.5);
  lights.fill.position.set(-3.0, 1.8, 2.0);
  lights.rim.position.set(0, 2.5, -3.5);
  lights.backKey.position.set(1.5, 2.2, -3.2);

  Object.values(lights).forEach(l => {
    l.updateMatrixWorld(true);
    l.matrixAutoUpdate = false;
    scene.add(l);
  });

  // Floor reference ring
  const ringGeo = new THREE.RingGeometry(0.28, 0.295, 64);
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

  // Adaptive DPR & demand-driven animation loop
  let animId = null;
  let needsRender = true;
  let settleFrames = 20;
  let isInteracting = false;
  let currentDprMode = 'full';
  const frameCallbacks = new Set();

  function setDprMode(mode) {
    if (currentDprMode === mode) return;
    const targetDpr = mode === 'motion' ? motionDpr() : fullDpr();
    if (Math.abs(renderer.getPixelRatio() - targetDpr) > 0.05) {
      const { width, height } = getViewport();
      renderer.setPixelRatio(targetDpr);
      renderer.setSize(width, height, false);
    }
    currentDprMode = mode;
  }

  controls.addEventListener('start', () => {
    isInteracting = true;
    if (fullDpr() > 1.45) setDprMode('motion');
  });

  controls.addEventListener('end', () => {
    isInteracting = false;
    invalidate(24);
  });

  function invalidate(frames = 2) {
    needsRender = true;
    settleFrames = Math.max(settleFrames, frames);
  }

  controls.addEventListener('change', () => invalidate(20));

  function onResize() {
    const { width, height } = getViewport();
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    currentDprMode = 'full';
    renderer.setPixelRatio(fullDpr());
    renderer.setSize(width, height, false);
    invalidate(4);
  }

  const resizeObserver = new ResizeObserver(onResize);
  resizeObserver.observe(container);
  window.addEventListener('resize', onResize);

  function loop() {
    animId = requestAnimationFrame(loop);
    const dampingMoving = controls.update();
    if (dampingMoving) settleFrames = Math.max(settleFrames, 2);

    // Snap back to crisp full Retina DPR as soon as drag ends and damping settles
    if (!isInteracting && settleFrames === 1 && currentDprMode !== 'full') {
      setDprMode('full');
      needsRender = true;
    }

    frameCallbacks.forEach(cb => cb());

    if (!needsRender && settleFrames <= 0) return;
    if (settleFrames > 0) settleFrames--;
    needsRender = false;

    renderer.render(scene, camera);
  }

  function start() {
    if (!animId) {
      invalidate(10);
      loop();
    }
  }

  function onFrame(cb) {
    frameCallbacks.add(cb);
    return () => frameCallbacks.delete(cb);
  }

  return {
    scene,
    camera,
    renderer,
    controls,
    lights,
    canvas,
    container,
    invalidate,
    onFrame,
    onResize,
    start
  };
}
