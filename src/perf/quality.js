// Hardware-adaptive quality profiles (Eco / Ausgewogen / Hoch) for old Intel MacBooks & weak GPUs
const STORAGE_KEY = 'anatomie3d.quality';

export const QUALITY_PROFILES = {
  eco: {
    id: 'eco',
    label: 'Eco (alte Laptops)',
    antialias: false,
    maxDpr: 1.0,
    motionDpr: 0.75,
    minDynamicDpr: 0.6,
    lightRig: 'minimal',     // 1 hemisphere + 2 directional
    simpleMaterials: true,   // Lambert instead of PBR (≈3× cheaper per pixel)
    toneMapping: false,
    uiEffects: false,        // no backdrop blur / shadows / animations
    sequentialLoading: true,
    hoverThrottleMs: 60
  },
  balanced: {
    id: 'balanced',
    label: 'Ausgewogen',
    antialias: false,
    maxDpr: 1.5,
    motionDpr: 1.0,
    minDynamicDpr: 0.75,
    lightRig: 'reduced',
    simpleMaterials: false,
    toneMapping: true,
    uiEffects: false,
    sequentialLoading: true,
    hoverThrottleMs: 30
  },
  high: {
    id: 'high',
    label: 'Hoch',
    antialias: true,
    maxDpr: 2.0,
    motionDpr: 1.35,
    minDynamicDpr: 1.0,
    lightRig: 'studio',
    simpleMaterials: false,
    toneMapping: true,
    uiEffects: true,
    sequentialLoading: false,
    hoverThrottleMs: 0
  }
};

function detectGpuString() {
  try {
    const c = document.createElement('canvas');
    const gl = c.getContext('webgl2') || c.getContext('webgl');
    if (!gl) return { renderer: '', webgl2: false };
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const renderer = ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
    const webgl2 = typeof WebGL2RenderingContext !== 'undefined' && gl instanceof WebGL2RenderingContext;
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return { renderer: String(renderer || ''), webgl2 };
  } catch {
    return { renderer: '', webgl2: false };
  }
}

function autoDetectProfile() {
  const { renderer, webgl2 } = detectGpuString();
  const r = renderer.toLowerCase();
  const cores = navigator.hardwareConcurrency || 4;
  const mem = navigator.deviceMemory || 8;

  // Apple Silicon / modern dedicated GPUs → high
  if (/apple m\d|apple gpu|rtx|radeon rx [5-9]\d{3}|radeon pro (5[5-9]|w)/.test(r) && cores >= 8) return 'high';
  // Old Intel iGPUs (MacBook Pro 2013–2017: Iris, Iris Pro, HD 4000–630), software renderers, no WebGL2
  if (!webgl2 || /intel|iris|hd graphics|uhd graphics|swiftshader|llvmpipe|software|mesa/.test(r)) return 'eco';
  // Old discrete Mac GPUs (Radeon Pro 450–560, R9 M370X, GeForce GT 750M)
  if (/radeon pro 4\d\d|radeon pro 5[0-4]\d|r9 m|gt 7\d\dm|geforce gt/.test(r)) return 'balanced';
  if (cores <= 4 || mem <= 4) return 'balanced';
  return 'high';
}

let cachedProfile = null;
let detectedId = null;

export function getStoredQualityChoice() {
  try {
    return localStorage.getItem(STORAGE_KEY) || 'auto';
  } catch {
    return 'auto';
  }
}

export function getQualityProfile() {
  if (cachedProfile) return cachedProfile;
  const choice = getStoredQualityChoice();
  detectedId = autoDetectProfile();
  const id = QUALITY_PROFILES[choice] ? choice : detectedId;
  cachedProfile = { ...QUALITY_PROFILES[id], choice, detectedId };
  return cachedProfile;
}

export function setQualityChoice(choice) {
  try {
    localStorage.setItem(STORAGE_KEY, choice);
  } catch { /* ignore */ }
  // Renderer/material settings are baked at startup → reload for a clean GPU state
  window.location.reload();
}

export function applyUiQualityClass() {
  const p = getQualityProfile();
  const root = document.documentElement;
  root.classList.toggle('perf-lite', !p.uiEffects);
  root.dataset.quality = p.id;
}
