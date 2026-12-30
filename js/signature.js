/* PageMark — Signature Studio (Draw, Type, Saved Tray, & Stamps) */
(function (global) {
  'use strict';

  const Store = global.PageMarkStore;
  const Annotations = global.PageMarkAnnotations;

  const STAMPS = [
    { label: 'APPROVED', color: '#15803d', withDate: true },
    { label: 'SIGNED', color: '#1d4ed8', withDate: true },
    { label: 'REVIEWED', color: '#0369a1', withDate: true },
    { label: 'CONFIDENTIAL', color: '#dc2626', withDate: false },
    { label: 'DRAFT', color: '#b45309', withDate: false }
  ];

  const TYPE_STYLES = [
    { id: 'script', label: 'Classic Script', font: 'italic 58px "Snell Roundhand", "Brush Script MT", "Apple Chancery", Georgia, serif' },
    { id: 'editorial', label: 'Editorial', font: 'italic 50px Georgia, "Times New Roman", serif' },
    { id: 'clean', label: 'Modern', font: '600 44px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif' }
  ];

  let dialog = null;
  let canvas = null;
  let ctx = null;
  let isDrawing = false;
  let hasStroke = false;
  let lastPoint = null;
  let penColor = '#111827';
  let penWidth = 3.2;
  let currentTab = 'draw';
  let selectedTypeStyle = 'script';
  let onPlacedCallback = null;

  function formatToday() {
    return new Date().toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric'
    });
  }

  function trimCanvasToPng(sourceCanvas) {
    const w = sourceCanvas.width;
    const h = sourceCanvas.height;
    const sCtx = sourceCanvas.getContext('2d');
    const data = sCtx.getImageData(0, 0, w, h).data;
    let minX = w;
    let minY = h;
    let maxX = -1;
    let maxY = -1;

    for (let y = 0; y < h; y += 1) {
      for (let x = 0; x < w; x += 1) {
        if (data[(y * w + x) * 4 + 3] > 8) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    if (maxX === -1) return null;
    const pad = 16;
    const sx = Math.max(0, minX - pad);
    const sy = Math.max(0, minY - pad);
    const sw = Math.min(w - sx, maxX - minX + pad * 2);
    const sh = Math.min(h - sy, maxY - minY + pad * 2);

    const out = document.createElement('canvas');
    out.width = Math.max(1, sw);
    out.height = Math.max(1, sh);
    out.getContext('2d').drawImage(sourceCanvas, sx, sy, sw, sh, 0, 0, sw, sh);
    return {
      dataUrl: out.toDataURL('image/png'),
      width: out.width,
      height: out.height
    };
  }

  function setupCanvasResolution() {
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const dpr = Math.min(global.devicePixelRatio || 1, 2.5);
    const w = Math.max(260, Math.round((rect.width || 320) * dpr));
    const h = Math.max(150, Math.round((rect.height || 180) * dpr));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
      ctx = canvas.getContext('2d');
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      hasStroke = false;
    }
  }

  function clearPad() {
    if (!canvas || !ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    hasStroke = false;
    lastPoint = null;
  }

  function pointFromEvent(ev) {
    const rect = canvas.getBoundingClientRect();
    const scaleX = canvas.width / Math.max(1, rect.width);
    const scaleY = canvas.height / Math.max(1, rect.height);
    return {
      x: (ev.clientX - rect.left) * scaleX,
      y: (ev.clientY - rect.top) * scaleY
    };
  }

  function renderTypedPreview() {
    const input = dialog.querySelector('#sig-type-input');
    const preview = dialog.querySelector('#sig-type-preview');
    const name = (input.value || '').trim() || 'Your Signature';
    const style = TYPE_STYLES.find((s) => s.id === selectedTypeStyle) || TYPE_STYLES[0];
    preview.style.color = penColor;
    preview.style.font = style.font;
    preview.textContent = name;
  }

  function buildTypedSignaturePng(text) {
    const clean = (text || '').trim();
    if (!clean) return null;
    const style = TYPE_STYLES.find((s) => s.id === selectedTypeStyle) || TYPE_STYLES[0];
    const tmp = document.createElement('canvas');
    tmp.width = 900;
    tmp.height = 240;
    const tCtx = tmp.getContext('2d');
    tCtx.font = style.font;
    tCtx.fillStyle = penColor;
    tCtx.textBaseline = 'middle';
    tCtx.fillText(clean, 40, 120);
    return trimCanvasToPng(tmp);
  }

  function renderSavedTray() {
    const tray = dialog.querySelector('#sig-saved-list');
    const saved = Store.loadSavedSignatures();
    tray.innerHTML = '';
    if (saved.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'muted-text sig-empty';
      empty.textContent = 'Signatures you save will appear here for one-tap reuse.';
      tray.appendChild(empty);
      return;
    }

    for (const s of saved) {
      const card = document.createElement('div');
      card.className = 'saved-sig-card';

      const useBtn = document.createElement('button');
      useBtn.type = 'button';
      useBtn.className = 'saved-sig-use';
      useBtn.setAttribute('aria-label', `Place saved signature ${s.name}`);
      const img = document.createElement('img');
      img.src = s.dataUrl;
      img.alt = s.name;
      useBtn.appendChild(img);
      useBtn.addEventListener('click', () => {
        placeSignatureAsset(s.dataUrl, s.width, s.height);
        dialog.close();
      });

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'saved-sig-del';
      delBtn.setAttribute('aria-label', `Remove saved signature ${s.name}`);
      delBtn.textContent = '×';
      delBtn.addEventListener('click', () => {
        Store.deleteSavedSignature(s.id);
        renderSavedTray();
      });

      card.appendChild(useBtn);
      card.appendChild(delBtn);
      tray.appendChild(card);
    }
  }

  function placeSignatureAsset(dataUrl, width, height) {
    const page = Store.getCurrentPage();
    if (!page) return;
    const assetId = Store.makeId('sigimg');
    Store.state.assets.set(assetId, {
      dataUrl,
      mimeType: 'image/png',
      width: width || 300,
      height: height || 110
    });
    const eff = Store.getEffectiveSize(page);
    const aspect = (width || 300) / Math.max(1, height || 110);
    const wNorm = 0.34;
    const hNorm = Math.min(0.24, (wNorm * eff.widthPt) / Math.max(0.2, aspect * eff.heightPt));
    Annotations.placeObjectOnCurrentPage({
      id: Store.makeId('sigobj'),
      type: 'signature',
      assetId,
      x: 0.33,
      y: 0.72,
      w: wNorm,
      h: Math.max(0.055, hNorm)
    });
    if (onPlacedCallback) onPlacedCallback('Signature placed — drag to move or resize.');
  }

  function placeStamp(label, color, withDate) {
    const page = Store.getCurrentPage();
    if (!page) return;
    Annotations.placeObjectOnCurrentPage({
      id: Store.makeId('stp'),
      type: 'stamp',
      label,
      sublabel: withDate ? formatToday() : '',
      color,
      x: 0.35,
      y: 0.68,
      w: 0.30,
      h: 0.085
    });
    dialog.close();
    if (onPlacedCallback) onPlacedCallback(`${label} stamp placed — drag to move or resize.`);
  }

  function setTab(tab) {
    currentTab = tab;
    for (const btn of dialog.querySelectorAll('[data-sig-tab]')) {
      const active = btn.dataset.sigTab === tab;
      btn.setAttribute('aria-selected', String(active));
      btn.classList.toggle('is-active', active);
    }
    for (const panel of dialog.querySelectorAll('[data-sig-panel]')) {
      panel.hidden = panel.dataset.sigPanel !== tab;
    }
    const useBtn = dialog.querySelector('#btn-sig-place');
    const saveWrap = dialog.querySelector('#sig-save-wrap');
    if (tab === 'stamps') {
      useBtn.hidden = true;
      saveWrap.hidden = true;
    } else {
      useBtn.hidden = false;
      saveWrap.hidden = false;
    }
    if (tab === 'draw') {
      requestAnimationFrame(setupCanvasResolution);
    } else if (tab === 'type') {
      renderTypedPreview();
    }
  }

  function init(dialogEl, onPlaced) {
    dialog = dialogEl;
    onPlacedCallback = onPlaced;
    canvas = dialog.querySelector('#sig-canvas');
    ctx = canvas.getContext('2d');

    canvas.addEventListener('pointerdown', (ev) => {
      ev.preventDefault();
      setupCanvasResolution();
      isDrawing = true;
      lastPoint = pointFromEvent(ev);
      hasStroke = true;
      ctx.strokeStyle = penColor;
      ctx.fillStyle = penColor;
      ctx.lineWidth = penWidth * Math.min(global.devicePixelRatio || 1, 2.5);
      ctx.beginPath();
      ctx.arc(lastPoint.x, lastPoint.y, ctx.lineWidth * 0.45, 0, Math.PI * 2);
      ctx.fill();
      canvas.setPointerCapture?.(ev.pointerId);
    });

    canvas.addEventListener('pointermove', (ev) => {
      if (!isDrawing) return;
      const pt = pointFromEvent(ev);
      const midX = (lastPoint.x + pt.x) / 2;
      const midY = (lastPoint.y + pt.y) / 2;
      ctx.beginPath();
      ctx.moveTo(lastPoint.x, lastPoint.y);
      ctx.quadraticCurveTo(lastPoint.x, lastPoint.y, midX, midY);
      ctx.lineTo(pt.x, pt.y);
      ctx.stroke();
      lastPoint = pt;
    });

    const endStroke = () => {
      isDrawing = false;
      lastPoint = null;
    };
    canvas.addEventListener('pointerup', endStroke);
    canvas.addEventListener('pointercancel', endStroke);

    dialog.querySelector('#btn-sig-clear').addEventListener('click', clearPad);

    for (const btn of dialog.querySelectorAll('[data-sig-tab]')) {
      btn.addEventListener('click', () => setTab(btn.dataset.sigTab));
    }

    for (const btn of dialog.querySelectorAll('[data-sig-color]')) {
      btn.addEventListener('click', () => {
        penColor = btn.dataset.sigColor;
        for (const b of dialog.querySelectorAll('[data-sig-color]')) {
          b.setAttribute('aria-pressed', String(b === btn));
        }
        renderTypedPreview();
      });
    }

    const typeInput = dialog.querySelector('#sig-type-input');
    typeInput.addEventListener('input', renderTypedPreview);

    const styleRow = dialog.querySelector('#sig-type-styles');
    styleRow.innerHTML = '';
    for (const st of TYPE_STYLES) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'chip-btn';
      btn.textContent = st.label;
      btn.setAttribute('aria-pressed', String(st.id === selectedTypeStyle));
      btn.addEventListener('click', () => {
        selectedTypeStyle = st.id;
        for (const b of styleRow.querySelectorAll('button')) {
          b.setAttribute('aria-pressed', String(b === btn));
        }
        renderTypedPreview();
      });
      styleRow.appendChild(btn);
    }

    const stampGrid = dialog.querySelector('#sig-stamp-grid');
    stampGrid.innerHTML = '';
    const dateBtn = document.createElement('button');
    dateBtn.type = 'button';
    dateBtn.className = 'stamp-option';
    dateBtn.style.borderColor = '#334155';
    dateBtn.style.color = '#334155';
    dateBtn.innerHTML = `<strong>${formatToday()}</strong><small>Today's Date</small>`;
    dateBtn.addEventListener('click', () => placeStamp(formatToday(), '#1e293b', false));
    stampGrid.appendChild(dateBtn);

    for (const s of STAMPS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'stamp-option';
      btn.style.borderColor = s.color;
      btn.style.color = s.color;
      btn.innerHTML = `<strong>${s.label}</strong>${s.withDate ? `<small>${formatToday()}</small>` : '<small>Stamp</small>'}`;
      btn.addEventListener('click', () => placeStamp(s.label, s.color, s.withDate));
      stampGrid.appendChild(btn);
    }

    dialog.querySelector('#btn-sig-place').addEventListener('click', () => {
      let trimmed = null;
      let labelName = 'Signature';
      if (currentTab === 'draw') {
        if (!hasStroke) {
          dialog.querySelector('#sig-feedback').textContent = 'Draw your signature inside the box first.';
          return;
        }
        trimmed = trimCanvasToPng(canvas);
        labelName = 'Drawn signature';
      } else if (currentTab === 'type') {
        const val = typeInput.value.trim();
        if (!val) {
          dialog.querySelector('#sig-feedback').textContent = 'Type your name first.';
          typeInput.focus();
          return;
        }
        trimmed = buildTypedSignaturePng(val);
        labelName = val;
      }
      if (!trimmed) return;
      dialog.querySelector('#sig-feedback').textContent = '';

      if (dialog.querySelector('#sig-save-check').checked) {
        Store.saveSignatureToTray({
          name: labelName,
          dataUrl: trimmed.dataUrl,
          width: trimmed.width,
          height: trimmed.height
        });
      }
      placeSignatureAsset(trimmed.dataUrl, trimmed.width, trimmed.height);
      clearPad();
      dialog.close();
    });
  }

  function open() {
    if (!dialog) return;
    dialog.querySelector('#sig-feedback').textContent = '';
    renderSavedTray();
    dialog.showModal();
    setTab(currentTab);
    requestAnimationFrame(() => {
      setupCanvasResolution();
      clearPad();
    });
  }

  global.PageMarkSignature = { init, open, trimCanvasToPng };
})(typeof window !== 'undefined' ? window : globalThis);
