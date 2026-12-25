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
    lightRig: 'minimal',     // ambient + hemisphere + 2 directional (front & back)
    simpleMaterials: true,   // Lambert instead of PBR (≈3× cheaper per pixel)
    toneMapping: true,       // ACES prevents highlight clipping at ~0 GPU cost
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

function detectGpuCapabilities() {
  try {
    const c = document.createElement('canvas');
    const gl = c.getContext('webgl2') || c.getContext('webgl');
    if (!gl) return { renderer: '', webgl2: false, hasAstc: false };
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const renderer = ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
    const webgl2 = typeof WebGL2RenderingContext !== 'undefined' && gl instanceof WebGL2RenderingContext;
    // Apple Silicon GPUs support hardware ASTC texture compression; Intel & old AMD Mac GPUs do not.
    // This cleanly distinguishes Apple Silicon from Intel Macs when Safari masks renderer to "Apple GPU".
    const hasAstc = Boolean(gl.getExtension('WEBGL_compressed_texture_astc'));
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return { renderer: String(renderer || ''), webgl2, hasAstc };
  } catch {
    return { renderer: '', webgl2: false, hasAstc: false };
  }
}

function autoDetectProfile() {
  const { renderer, webgl2, hasAstc } = detectGpuCapabilities();
  const r = renderer.toLowerCase();
  const cores = navigator.hardwareConcurrency || 4;
  const mem = navigator.deviceMemory || 8;

  if (!webgl2) return 'eco';

  // Safari on macOS masks UNMASKED_RENDERER_WEBGL to "Apple GPU" on BOTH Intel and Apple Silicon Macs
  if (r === 'apple gpu' || r.includes('apple gpu')) {
    if (!hasAstc) return 'eco'; // Intel or old AMD Mac running Safari
    return cores >= 8 ? 'high' : 'balanced';
  }

  // Explicit Apple Silicon (Chrome/Brave/Firefox) or modern dedicated desktop/laptop GPUs
  if (/apple m\d|rtx|radeon rx [5-9]\d{3}|radeon pro (5[5-9]\d\d|w)/.test(r) && cores >= 8) {
    return 'high';
  }

  // Old Intel iGPUs, 2013–2016 discrete Mac GPUs (GT 650M/750M, R9 M370X, Radeon Pro 450–460), software GL
  if (/intel|iris|hd graphics|uhd graphics|r9 m|radeon hd|radeon pro 4\d\d|gt [67]\d\dm|geforce gt|swiftshader|llvmpipe|software|mesa/.test(r)) {
    return 'eco';
  }

  // Mid-era discrete Mac GPUs (2017–2019 Radeon Pro 555–560X) or low core/RAM machines
  if (/radeon pro 5[0-6]\d/.test(r) || cores <= 4 || mem <= 4) {
    return 'balanced';
  }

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
