// Mastery Analytics Dashboard & CC-BY-SA Attribution / Help Modals
import { state, SYSTEM_META, REGION_META, emit } from '../state/store.js';
import { progressStore } from '../state/progressStore.js';

export function initModals() {
  const progressModal = document.getElementById('progressModal');
  const licenseModal = document.getElementById('licenseModal');
  const progressBody = document.getElementById('progressModalBody');

  function openProgressModal() {
    if (!progressModal || !progressBody) return;
    renderProgressDashboard();
    progressModal.classList.remove('hidden');
  }

  function closeProgressModal() {
    progressModal?.classList.add('hidden');
  }

  function openLicenseModal() {
    licenseModal?.classList.remove('hidden');
  }

  function closeLicenseModal() {
    licenseModal?.classList.add('hidden');
  }

  function renderProgressDashboard() {
    const summary = progressStore.getSummary(state.structures, state.coreOnly);

    const sysCards = Object.entries(SYSTEM_META).map(([sysId, meta]) => {
      const s = summary.bySystem[sysId] || { total: 0, mastered: 0, learning: 0 };
      const pct = s.total ? Math.round((s.mastered / s.total) * 100) : 0;
      return `
        <div class="stat-sys-card" style="border-color:${meta.border}">
          <div class="stat-sys-head">
            <span>${meta.icon} <strong>${meta.label}</strong></span>
            <span class="stat-pct" style="color:${meta.accentLight}">${pct}%</span>
          </div>
          <div class="prog-track">
            <div class="prog-fill" style="width:${pct}%;background:${meta.color}"></div>
          </div>
          <div class="stat-sys-sub">
            <span>✓ ${s.mastered} von ${s.total} gemeistert</span>
            ${s.learning ? `<span>• ${s.learning} in Übung</span>` : ''}
          </div>
        </div>
      `;
    }).join('');

    const regRows = Object.entries(REGION_META).map(([regId, meta]) => {
      const r = summary.byRegion[regId] || { total: 0, mastered: 0 };
      const pct = r.total ? Math.round((r.mastered / r.total) * 100) : 0;
      return `
        <div class="reg-prog-row">
          <div class="reg-prog-top">
            <span>${meta.label}</span>
            <span><strong>${r.mastered}</strong> / ${r.total} (${pct}%)</span>
          </div>
          <div class="prog-track slim">
            <div class="prog-fill" style="width:${pct}%;background:#38bdf8"></div>
          </div>
        </div>
      `;
    }).join('');

    const accuracy = summary.stats.totalAnswered
      ? Math.round((summary.stats.totalCorrect / summary.stats.totalAnswered) * 100)
      : 0;

    progressBody.innerHTML = `
      <div class="kpi-strip">
        <div class="kpi-box">
          <div class="kpi-val">${summary.mastered} <small>/ ${summary.total}</small></div>
          <div class="kpi-lbl">Strukturen gemeistert (${summary.percent}%)</div>
        </div>
        <div class="kpi-box">
          <div class="kpi-val">${summary.stats.xp}</div>
          <div class="kpi-lbl">Anatomie-XP</div>
        </div>
        <div class="kpi-box">
          <div class="kpi-val">${accuracy}%</div>
          <div class="kpi-lbl">Trefferquote (${summary.stats.totalAnswered} Fragen)</div>
        </div>
        <div class="kpi-box">
          <div class="kpi-val">🔥 ${summary.stats.bestStreak}</div>
          <div class="kpi-lbl">Beste Serie</div>
        </div>
      </div>

      <h4 class="modal-sec-title">Fortschritt nach Körpersystem (${state.coreOnly ? 'Kern-Anatomie' : 'Komplett-Atlas'})</h4>
      <div class="stat-sys-grid">${sysCards}</div>

      <h4 class="modal-sec-title">Fortschritt nach Körperregion</h4>
      <div class="reg-prog-list">${regRows}</div>

      <div class="modal-backup-bar">
        <button type="button" class="btn-secondary" id="btnExportProgress">💾 Lernstand exportieren (JSON)</button>
        <label class="btn-secondary file-upload-lbl">
          📂 Lernstand importieren
          <input type="file" id="inputImportProgress" accept=".json" hidden />
        </label>
        <button type="button" class="btn-danger-ghost" id="btnResetProgress">🗑️ Lernstand zurücksetzen</button>
      </div>
    `;

    document.getElementById('btnExportProgress')?.addEventListener('click', () => {
      const blob = new Blob([progressStore.exportJSON()], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `anatomie3d-lernstand-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
    });

    document.getElementById('inputImportProgress')?.addEventListener('change', async e => {
      const file = e.target.files?.[0];
      if (!file) return;
      try {
        const text = await file.text();
        progressStore.importJSON(text);
        renderProgressDashboard();
      } catch (err) {
        alert('Import fehlgeschlagen: ' + err.message);
      }
    });

    document.getElementById('btnResetProgress')?.addEventListener('click', () => {
      if (confirm('Möchtest du deinen gesamten gespeicherten Lernstand wirklich zurücksetzen?')) {
        progressStore.resetAll();
        renderProgressDashboard();
      }
    });
  }

  document.getElementById('openProgressBtn')?.addEventListener('click', openProgressModal);
  document.getElementById('closeProgressModal')?.addEventListener('click', closeProgressModal);
  document.getElementById('openLicenseBtn')?.addEventListener('click', openLicenseModal);
  document.getElementById('closeLicenseModal')?.addEventListener('click', closeLicenseModal);

  progressModal?.addEventListener('click', e => {
    if (e.target === progressModal) closeProgressModal();
  });
  licenseModal?.addEventListener('click', e => {
    if (e.target === licenseModal) closeLicenseModal();
  });

  window.addEventListener('keydown', e => {
    if (e.key === 'Escape') {
      closeProgressModal();
      closeLicenseModal();
    }
  });
}
