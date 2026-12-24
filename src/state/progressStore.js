// Persistent learning progress, Spaced Repetition (Leitner / SM-2), and mastery analytics
import { emit } from './store.js';

const STORAGE_KEY = 'anatomie3d_progress_v1';

// Spaced repetition intervals in milliseconds for Leitner boxes 0..5
const BOX_INTERVALS_MS = [
  0,                      // Box 0: immediate / new
  10 * 60 * 1000,         // Box 1: 10 minutes
  24 * 60 * 60 * 1000,    // Box 2: 1 day
  3 * 24 * 60 * 60 * 1000,// Box 3: 3 days (considered Mastered!)
  7 * 24 * 60 * 60 * 1000,// Box 4: 7 days
  21 * 24 * 60 * 60 * 1000// Box 5: 21 days
];

class ProgressStore {
  constructor() {
    this.data = {
      items: {},
      stats: {
        totalAnswered: 0,
        totalCorrect: 0,
        currentStreak: 0,
        bestStreak: 0,
        xp: 0
      }
    };
    this.load();
  }

  load() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          this.data.items = parsed.items || {};
          this.data.stats = { ...this.data.stats, ...(parsed.stats || {}) };
        }
      }
    } catch (err) {
      console.warn('[progressStore] Failed to load progress from localStorage:', err);
    }
  }

  save() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(this.data));
    } catch (err) {
      console.warn('[progressStore] Failed to save progress:', err);
    }
    emit('progressChanged', this.data);
  }

  getItem(structureId) {
    return this.data.items[structureId] || {
      box: 0,
      correct: 0,
      wrong: 0,
      manuallyLearned: false,
      nextDue: 0,
      lastSeen: 0
    };
  }

  isMastered(structureId) {
    const item = this.data.items[structureId];
    if (!item) return false;
    return Boolean(item.manuallyLearned || item.box >= 3);
  }

  getStatus(structureId) {
    const item = this.data.items[structureId];
    if (!item) return 'new';
    if (item.manuallyLearned || item.box >= 3) return 'mastered';
    if (item.correct > 0 || item.wrong > 0 || item.box > 0) return 'learning';
    return 'new';
  }

  toggleManualLearned(structureId) {
    const cur = this.getItem(structureId);
    const nextLearned = !this.isMastered(structureId);
    this.data.items[structureId] = {
      ...cur,
      manuallyLearned: nextLearned,
      box: nextLearned ? Math.max(cur.box, 3) : 0,
      lastSeen: Date.now()
    };
    if (nextLearned) {
      this.data.stats.xp += 10;
    }
    this.save();
    return nextLearned;
  }

  /**
   * Records a quiz or flashcard attempt.
   * @param {string} structureId
   * @param {boolean} isCorrect
   * @param {number} rating 1=Again, 2=Hard, 3=Good, 4=Easy
   */
  recordAttempt(structureId, isCorrect, rating = isCorrect ? 3 : 1) {
    const now = Date.now();
    const cur = this.getItem(structureId);
    let nextBox = cur.box;

    if (!isCorrect || rating === 1) {
      nextBox = Math.max(0, cur.box - 1);
      cur.wrong += 1;
      cur.manuallyLearned = false;
      this.data.stats.currentStreak = 0;
    } else {
      const jump = rating === 4 ? 2 : 1;
      nextBox = Math.min(5, Math.max(1, cur.box + jump));
      cur.correct += 1;
      this.data.stats.totalCorrect += 1;
      this.data.stats.currentStreak += 1;
      if (this.data.stats.currentStreak > this.data.stats.bestStreak) {
        this.data.stats.bestStreak = this.data.stats.currentStreak;
      }
      this.data.stats.xp += rating === 4 ? 20 : rating === 3 ? 15 : 10;
    }

    this.data.stats.totalAnswered += 1;

    const interval = rating === 2
      ? Math.round(BOX_INTERVALS_MS[nextBox] * 0.5)
      : BOX_INTERVALS_MS[nextBox];

    this.data.items[structureId] = {
      ...cur,
      box: nextBox,
      lastSeen: now,
      nextDue: now + interval
    };

    this.save();
  }

  getDueWeight(structureId) {
    const item = this.data.items[structureId];
    if (!item) return 100; // Unseen items have high priority
    const now = Date.now();
    if (this.isMastered(structureId)) {
      return item.nextDue <= now ? 35 : 5;
    }
    if (item.wrong > item.correct) return 140; // Struggling items highest priority
    return item.nextDue <= now ? 90 : 25;
  }

  getSummary(allStructures, coreOnly = true) {
    const pool = coreOnly ? allStructures.filter(s => s.isCore) : allStructures;
    const bySystem = {
      skeletal: { total: 0, mastered: 0, learning: 0 },
      muscular: { total: 0, mastered: 0, learning: 0 },
      nervous: { total: 0, mastered: 0, learning: 0 }
    };
    const byRegion = {};

    let totalMastered = 0;
    let totalLearning = 0;

    for (const s of pool) {
      const status = this.getStatus(s.id);
      if (bySystem[s.system]) {
        bySystem[s.system].total += 1;
        if (status === 'mastered') bySystem[s.system].mastered += 1;
        else if (status === 'learning') bySystem[s.system].learning += 1;
      }
      if (!byRegion[s.region]) {
        byRegion[s.region] = { total: 0, mastered: 0, learning: 0 };
      }
      byRegion[s.region].total += 1;
      if (status === 'mastered') {
        byRegion[s.region].mastered += 1;
        totalMastered += 1;
      } else if (status === 'learning') {
        byRegion[s.region].learning += 1;
        totalLearning += 1;
      }
    }

    return {
      total: pool.length,
      mastered: totalMastered,
      learning: totalLearning,
      percent: pool.length ? Math.round((totalMastered / pool.length) * 100) : 0,
      bySystem,
      byRegion,
      stats: { ...this.data.stats }
    };
  }

  exportJSON() {
    return JSON.stringify(this.data, null, 2);
  }

  importJSON(jsonText) {
    const parsed = JSON.parse(jsonText);
    if (!parsed || typeof parsed !== 'object' || !parsed.items) {
      throw new Error('Ungültiges Lernstands-Format.');
    }
    this.data = {
      items: parsed.items,
      stats: { ...this.data.stats, ...(parsed.stats || {}) }
    };
    this.save();
  }

  resetAll() {
    this.data = {
      items: {},
      stats: {
        totalAnswered: 0,
        totalCorrect: 0,
        currentStreak: 0,
        bestStreak: 0,
        xp: 0
      }
    };
    this.save();
  }
}

export const progressStore = new ProgressStore();
