// Central reactive state store & anatomical metadata definitions

export const SYSTEM_META = {
  skeletal: {
    id: 'skeletal',
    label: 'Knochen & Skelett',
    short: 'Knochen',
    color: '#eab308',
    accentLight: '#fde047',
    hex: 0xfacc15,
    badgeBg: 'rgba(234, 179, 8, 0.16)',
    border: 'rgba(234, 179, 8, 0.4)',
    icon: '🦴'
  },
  muscular: {
    id: 'muscular',
    label: 'Muskeln',
    short: 'Muskeln',
    color: '#f43f5e',
    accentLight: '#fda4af',
    hex: 0xfb7185,
    badgeBg: 'rgba(244, 63, 94, 0.16)',
    border: 'rgba(244, 63, 94, 0.4)',
    icon: '💪'
  },
  nervous: {
    id: 'nervous',
    label: 'Nerven & Nervensystem',
    short: 'Nerven',
    color: '#38bdf8',
    accentLight: '#7dd3fc',
    hex: 0x38bdf8,
    badgeBg: 'rgba(56, 189, 248, 0.16)',
    border: 'rgba(56, 189, 248, 0.4)',
    icon: '⚡'
  }
};

export const REGION_META = {
  kopf_hals: { id: 'kopf_hals', label: 'Kopf & Hals', short: 'Kopf/Hals' },
  thorax_ruecken: { id: 'thorax_ruecken', label: 'Brustkorb & Rücken', short: 'Brust/Rücken' },
  bauch_becken: { id: 'bauch_becken', label: 'Bauch & Becken', short: 'Bauch/Becken' },
  obere_extremitaet: { id: 'obere_extremitaet', label: 'Schulter, Arm & Hand', short: 'Arm/Hand' },
  untere_extremitaet: { id: 'untere_extremitaet', label: 'Hüfte, Bein & Fuß', short: 'Bein/Fuß' }
};

export const SUBTYPE_META = {
  knochen: { label: 'Knochen', system: 'skeletal' },
  knorpel: { label: 'Knorpel', system: 'skeletal' },
  zahn: { label: 'Zahn', system: 'skeletal' },
  muskel: { label: 'Skelettmuskel', system: 'muscular' },
  sehne_faszie: { label: 'Sehne / Faszie / Band', system: 'muscular' },
  bursa: { label: 'Schleimbeutel (Bursa)', system: 'muscular' },
  hirnnerv: { label: 'Hirnnerv (I–XII)', system: 'nervous' },
  peripherer_nerv: { label: 'Peripherer Nerv / Plexus', system: 'nervous' },
  zns: { label: 'Gehirn & Rückenmark (ZNS)', system: 'nervous' },
  sinnesorgan: { label: 'Sinnesorgan-Struktur', system: 'nervous' }
};

export const SIDE_LABELS = {
  left: 'links',
  right: 'rechts'
};

export const state = {
  viewer: null,
  catalogLoaded: false,
  structures: [],
  structureById: new Map(),
  // Maps `${system}::${za_name}` -> { structure, side: 'left'|'right'|null, zaName, partKey }
  partKeyMap: new Map(),

  loadedSystems: new Set(),
  loadingStatus: {
    skeletal: { loading: false, loaded: false, progress: 0 },
    muscular: { loading: false, loaded: false, progress: 0 },
    nervous: { loading: false, loaded: false, progress: 0 }
  },

  // Active app mode: 'explore' | 'pinpoint' | 'namequiz' | 'flashcards'
  mode: 'explore',

  // Display preferences
  nomenclature: 'both', // 'both' | 'la' | 'de'
  coreOnly: true,       // true = Knochen, Skelettmuskeln, Hirn- & periphere Nerven; false = Komplett-Atlas (alle 1.526 Meshes)
  xrayMode: true,       // Ghost non-selected structures to translucent silhouette on selection

  // Per-system 3D layer controls
  systemVisible: {
    skeletal: true,
    muscular: true,
    nervous: true
  },
  systemOpacity: {
    skeletal: 1.0,
    muscular: 1.0,
    nervous: 1.0
  },

  // Selection & hover
  selectedStructureId: null,
  selectedPartKey: null, // null means all meshes of selectedStructureId (both left & right if paired)
  hoveredPartKey: null,

  // Dissection / peeled parts stack
  hiddenPartKeys: new Set(),
  hiddenHistory: [],
  isolatedStructureId: null,

  // Catalog & Quiz filters
  filters: {
    search: '',
    system: 'all',    // 'all' | 'skeletal' | 'muscular' | 'nervous'
    region: 'all',    // 'all' | region key
    subtype: 'all',   // 'all' | subtype key
    mastery: 'all'    // 'all' | 'unmastered' | 'mastered'
  }
};

const listeners = new Map();

export function on(event, callback) {
  if (!listeners.has(event)) listeners.set(event, new Set());
  listeners.get(event).add(callback);
  return () => listeners.get(event)?.delete(callback);
}

export function emit(event, payload) {
  const subs = listeners.get(event);
  if (!subs) return;
  subs.forEach(cb => {
    try {
      cb(payload);
    } catch (err) {
      console.error(`[store] Error in listener for ${event}:`, err);
    }
  });
}

export function registerCatalog(catalogData) {
  state.structures = catalogData.structures || [];
  state.structureById.clear();
  state.partKeyMap.clear();

  for (let idx = 0; idx < state.structures.length; idx++) {
    const s = state.structures[idx];
    s._idx = idx;
    // Precompute normalized lowercase search string for instant filtering
    s._search = normalizeSearch(`${s.nameDe} ${s.nameLa} ${s.nameEn} ${s.descriptionDe}`);
    state.structureById.set(s.id, s);

    for (const zaName of s.meshes) {
      let side = null;
      if (zaName.endsWith('.l')) side = 'left';
      else if (zaName.endsWith('.r')) side = 'right';
      const partKey = `${s.system}::${zaName}`;
      state.partKeyMap.set(partKey, {
        structure: s,
        side,
        zaName,
        partKey
      });
    }
  }

  state.catalogLoaded = true;
  emit('catalogLoaded', state.structures);
}

export function normalizeSearch(str) {
  return (str || '')
    .toLowerCase()
    .replace(/ä/g, 'ae')
    .replace(/ö/g, 'oe')
    .replace(/ü/g, 'ue')
    .replace(/ß/g, 'ss')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();
}

export function formatStructureTitle(structure, nomenclature = state.nomenclature, side = null) {
  if (!structure) return '';
  const sideSuffix = side && SIDE_LABELS[side] ? ` (${SIDE_LABELS[side]})` : '';
  if (nomenclature === 'la') {
    return `${structure.nameLa}${sideSuffix}`;
  }
  if (nomenclature === 'de') {
    return `${structure.nameDe}${sideSuffix}`;
  }
  return `${structure.nameDe}${sideSuffix}`;
}

export function formatStructureSubtitle(structure, nomenclature = state.nomenclature) {
  if (!structure) return '';
  if (nomenclature === 'la') return structure.nameDe;
  if (nomenclature === 'de') return '';
  return structure.nameLa;
}

export function getPartKeysForStructure(structure, sideFilter = null) {
  if (!structure) return [];
  return structure.meshes
    .filter(za => {
      if (!sideFilter) return true;
      if (sideFilter === 'left') return za.endsWith('.l');
      if (sideFilter === 'right') return za.endsWith('.r');
      return true;
    })
    .map(za => `${structure.system}::${za}`);
}

export function getFilteredStructures(progressStore, customFilters = null) {
  const f = customFilters || state.filters;
  const q = f.search ? normalizeSearch(f.search) : '';
  const rawQ = (f.search || '').toLowerCase().trim();

  return state.structures.filter(s => {
    if (state.coreOnly && !s.isCore) return false;
    if (f.system !== 'all' && s.system !== f.system) return false;
    if (f.region !== 'all' && s.region !== f.region) return false;
    if (f.subtype && f.subtype !== 'all' && s.subtype !== f.subtype) return false;

    if (f.mastery && f.mastery !== 'all' && progressStore) {
      const mastered = progressStore.isMastered(s.id);
      if (f.mastery === 'mastered' && !mastered) return false;
      if (f.mastery === 'unmastered' && mastered) return false;
    }

    if (q) {
      const matchesNorm = s._search.includes(q);
      const matchesRaw =
        s.nameDe.toLowerCase().includes(rawQ) ||
        s.nameLa.toLowerCase().includes(rawQ) ||
        s.nameEn.toLowerCase().includes(rawQ);
      if (!matchesNorm && !matchesRaw) return false;
    }
    return true;
  });
}
