// Three.js WebGL2 Studio Scene, Lighting, OrbitControls & Demand-Driven Render Loop
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

export function createViewer(canvasId = 'anatomyCanvas') {
  const canvas = document.getElementById(canvasId);
  if (!canvas) throw new Error(`Canvas #${canvasId} not found`);

  const container = canvas.parentElement || canvas;

  const scene = new THREE.Scene();
  scene.background = null; // Let sleek CSS studio radial gradient shine behind alpha canvas!

  const getViewport = () => ({
    width: Math.max(container.clientWidth, 1),
    height: Math.max(container.clientHeight, 1)
  });

  const initial = getViewport();

  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: true,
    alpha: true,
    powerPreference: 'high-performance'
  });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(initial.width, initial.height, false);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.08;

  // Real human scale: Y = 0.006m (feet) to 1.708m (head)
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
  lights.backKey.position.set(1.5, 2.2, -3.2); // Ensures dorsal muscles/spine are richly lit too!

  Object.values(lights).forEach(l => scene.add(l));

  // Subtle anatomical floor reference ring at y = 0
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
  floorRing.userData.pickable = false;
  scene.add(floorRing);

  // Demand-driven animation loop
  let animId = null;
  let needsRender = true;
  let settleFrames = 20;
  const frameCallbacks = new Set();

  function invalidate(frames = 2) {
    needsRender = true;
    settleFrames = Math.max(settleFrames, frames);
  }

  controls.addEventListener('change', () => invalidate(24));

  function onResize() {
    const { width, height } = getViewport();
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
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
