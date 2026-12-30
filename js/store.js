/* PageMark — State Store, Undo/Redo, Saved Signatures, & IndexedDB Recents */
(function (global) {
  'use strict';

  const DB_NAME = 'pagemark-db';
  const DB_VERSION = 1;
  const RECENTS_STORE = 'recents';
  const MAX_RECENTS = 10;
  const MAX_HISTORY = 40;
  const SIG_STORAGE_KEY = 'pagemark_saved_signatures';
  const THEME_STORAGE_KEY = 'pagemark_theme';

  let idCounter = 1;
  function makeId(prefix) {
    if (global.crypto && typeof global.crypto.randomUUID === 'function') {
      return `${prefix}_${global.crypto.randomUUID().slice(0, 12)}`;
    }
    idCounter += 1;
    return `${prefix}_${Date.now().toString(36)}_${idCounter.toString(36)}`;
  }

  function clonePages(pages) {
    if (typeof global.structuredClone === 'function') {
      return global.structuredClone(pages);
    }
    return JSON.parse(JSON.stringify(pages));
  }

  const BOOKMARK_COLORS = [
    { id: 'coral', name: 'Red', hex: '#ef4444' },
    { id: 'orange', name: 'Orange', hex: '#f97316' },
    { id: 'amber', name: 'Yellow', hex: '#eab308' },
    { id: 'green', name: 'Green', hex: '#22c55e' },
    { id: 'blue', name: 'Blue', hex: '#3b82f6' },
    { id: 'purple', name: 'Purple', hex: '#8b5cf6' }
  ];

  const HIGHLIGHT_COLORS = [
    { name: 'Yellow', hex: '#ffe44d' },
    { name: 'Mint', hex: '#5eead4' },
    { name: 'Sky', hex: '#60a5fa' },
    { name: 'Pink', hex: '#f472b6' },
    { name: 'Orange', hex: '#fb923c' },
    { name: 'Lavender', hex: '#c084fc' }
  ];

  const PEN_COLORS = [
    { name: 'Black', hex: '#111827' },
    { name: 'Blue', hex: '#1d4ed8' },
    { name: 'Red', hex: '#dc2626' },
    { name: 'Green', hex: '#15803d' },
    { name: 'Orange', hex: '#ea580c' },
    { name: 'Purple', hex: '#6d28d9' }
  ];

  const state = {
    docId: null,
    docName: 'Untitled.pdf',
    isDirty: false,
    currentPageIndex: 0,
    zoom: 1,
    activeTool: 'select',       // 'select' | 'highlight' | 'pen' | 'shape' | 'text' | 'eraser'
    highlightColor: HIGHLIGHT_COLORS[0].hex,
    highlightWidth: 0.028,      // normalized to page width
    penColor: PEN_COLORS[1].hex,
    penWidth: 0.0045,
    shapeType: 'rect',          // 'rect' | 'ellipse' | 'arrow' | 'underline' | 'strike'
    shapeColor: PEN_COLORS[2].hex,
    shapeWidth: 0.0045,
    textColor: '#111827',
    textBg: true,
    textSizeNorm: 0.026,
    selectedAnnotationId: null,
    pages: [],
    sourceDocs: new Map(),      // sourceDocId -> { bytes: Uint8Array, pdfjsDoc, pdflibDocPromise }
    assets: new Map(),          // assetId -> { dataUrl, mimeType, width, height }
    history: [],
    historyIndex: -1,
    listeners: new Set()
  };

  function emit(eventName, detail) {
    for (const fn of state.listeners) {
      try {
        fn(eventName, detail);
      } catch (err) {
        console.error('Store listener error:', err);
      }
    }
  }

  function subscribe(fn) {
    state.listeners.add(fn);
    return () => state.listeners.delete(fn);
  }

  function pushHistory(label) {
    const snapshot = {
      label: label || 'Edit',
      pages: clonePages(state.pages),
      currentPageIndex: state.currentPageIndex
    };
    if (state.historyIndex < state.history.length - 1) {
      state.history = state.history.slice(0, state.historyIndex + 1);
    }
    state.history.push(snapshot);
    if (state.history.length > MAX_HISTORY) {
      state.history.shift();
    }
    state.historyIndex = state.history.length - 1;
    state.isDirty = true;
    emit('history', { canUndo: canUndo(), canRedo: canRedo(), label: snapshot.label });
  }

  function resetHistory() {
    state.history = [{
      label: 'Initial',
      pages: clonePages(state.pages),
      currentPageIndex: state.currentPageIndex
    }];
    state.historyIndex = 0;
    state.isDirty = false;
    emit('history', { canUndo: false, canRedo: false, label: 'Initial' });
  }

  function canUndo() {
    return state.historyIndex > 0;
  }

  function canRedo() {
    return state.historyIndex >= 0 && state.historyIndex < state.history.length - 1;
  }

  function undo() {
    if (!canUndo()) return null;
    state.historyIndex -= 1;
    const snap = state.history[state.historyIndex];
    state.pages = clonePages(snap.pages);
    state.currentPageIndex = Math.max(0, Math.min(snap.currentPageIndex, state.pages.length - 1));
    state.selectedAnnotationId = null;
    emit('document', { reason: 'undo', pageIndex: state.currentPageIndex });
    emit('history', { canUndo: canUndo(), canRedo: canRedo(), label: snap.label });
    return snap.label;
  }

  function redo() {
    if (!canRedo()) return null;
    state.historyIndex += 1;
    const snap = state.history[state.historyIndex];
    state.pages = clonePages(snap.pages);
    state.currentPageIndex = Math.max(0, Math.min(snap.currentPageIndex, state.pages.length - 1));
    state.selectedAnnotationId = null;
    emit('document', { reason: 'redo', pageIndex: state.currentPageIndex });
    emit('history', { canUndo: canUndo(), canRedo: canRedo(), label: snap.label });
    return snap.label;
  }

  function getCurrentPage() {
    return state.pages[state.currentPageIndex] || null;
  }

  function getEffectiveSize(page) {
    if (!page) return { widthPt: 612, heightPt: 792 };
    const r = ((page.rotation || 0) % 360 + 360) % 360;
    if (r === 90 || r === 270) {
      return { widthPt: page.heightPt, heightPt: page.widthPt };
    }
    return { widthPt: page.widthPt, heightPt: page.heightPt };
  }

  function movePageInArray(pages, fromIndex, toIndex) {
    const clampedFrom = Math.max(0, Math.min(fromIndex, pages.length - 1));
    const clampedTo = Math.max(0, Math.min(toIndex, pages.length - 1));
    if (clampedFrom === clampedTo) return false;
    const [moved] = pages.splice(clampedFrom, 1);
    pages.splice(clampedTo, 0, moved);
    return true;
  }

  function describeMoveReflow(fromIndex, toIndex, total) {
    const from = fromIndex + 1;
    const to = toIndex + 1;
    if (from === to) return `Page ${from} stays at position ${to}.`;
    if (from < to) {
      const shiftedStart = from + 1;
      const shiftedEnd = to;
      if (shiftedStart === shiftedEnd) {
        return `Page ${from} moves to position ${to}. Page ${shiftedStart} shifts to ${from}.`;
      }
      return `Page ${from} moves to position ${to}. Pages ${shiftedStart}–${shiftedEnd} shift to ${shiftedStart - 1}–${shiftedEnd - 1}.`;
    }
    const shiftedStart = to;
    const shiftedEnd = from - 1;
    if (shiftedStart === shiftedEnd) {
      return `Page ${from} moves to position ${to}. Page ${shiftedStart} shifts to ${to + 1}.`;
    }
    return `Page ${from} moves to position ${to}. Pages ${shiftedStart}–${shiftedEnd} shift to ${shiftedStart + 1}–${shiftedEnd + 1}.`;
  }

  /* ---- Saved Signatures (localStorage) ---- */
  function loadSavedSignatures() {
    try {
      const raw = global.localStorage.getItem(SIG_STORAGE_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  function saveSignatureToTray(sig) {
    const list = loadSavedSignatures();
    const entry = {
      id: sig.id || makeId('sig'),
      name: sig.name || 'Signature',
      dataUrl: sig.dataUrl,
      width: sig.width || 300,
      height: sig.height || 120,
      createdAt: Date.now()
    };
    const next = [entry, ...list].slice(0, 10);
    try {
      global.localStorage.setItem(SIG_STORAGE_KEY, JSON.stringify(next));
    } catch (err) {
      console.warn('Could not save signature to localStorage:', err);
    }
    return entry;
  }

  function deleteSavedSignature(sigId) {
    const next = loadSavedSignatures().filter((s) => s.id !== sigId);
    try {
      global.localStorage.setItem(SIG_STORAGE_KEY, JSON.stringify(next));
    } catch (err) {
      console.warn('Could not update saved signatures:', err);
    }
    return next;
  }

  /* ---- Theme preference ---- */
  function getThemePreference() {
    try {
      const val = global.localStorage.getItem(THEME_STORAGE_KEY);
      if (val === 'light' || val === 'dark' || val === 'system') return val;
    } catch {}
    return 'system';
  }

  function setThemePreference(pref) {
    try {
      global.localStorage.setItem(THEME_STORAGE_KEY, pref);
    } catch {}
    applyTheme(pref);
  }

  function applyTheme(pref) {
    const root = global.document.documentElement;
    if (pref === 'light' || pref === 'dark') {
      root.setAttribute('data-theme', pref);
      root.style.colorScheme = pref;
    } else {
      root.removeAttribute('data-theme');
      root.style.colorScheme = 'light dark';
    }
    emit('theme', { theme: pref });
  }

  /* ---- IndexedDB Recents ---- */
  function openDb() {
    return new Promise((resolve, reject) => {
      if (!global.indexedDB) {
        reject(new Error('IndexedDB not supported'));
        return;
      }
      const req = global.indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = (ev) => {
        const db = ev.target.result;
        if (!db.objectStoreNames.contains(RECENTS_STORE)) {
          const os = db.createObjectStore(RECENTS_STORE, { keyPath: 'id' });
          os.createIndex('updatedAt', 'updatedAt', { unique: false });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error('IndexedDB open error'));
    });
  }

  async function saveRecentDoc(entry) {
    try {
      const db = await openDb();
      await new Promise((resolve, reject) => {
        const tx = db.transaction(RECENTS_STORE, 'readwrite');
        const store = tx.objectStore(RECENTS_STORE);
        store.put({
          id: entry.id,
          name: entry.name,
          updatedAt: Date.now(),
          pageCount: entry.pageCount,
          sizeBytes: entry.pdfBytes ? entry.pdfBytes.byteLength : 0,
          thumbnailDataUrl: entry.thumbnailDataUrl || '',
          pdfBytes: entry.pdfBytes ? entry.pdfBytes.slice() : null,
          bookmarksMeta: Array.isArray(entry.bookmarksMeta) ? entry.bookmarksMeta : []
        });
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      await pruneRecents(db);
      db.close();
      return true;
    } catch (err) {
      console.warn('Could not save recent document:', err);
      return false;
    }
  }

  async function pruneRecents(db) {
    return new Promise((resolve) => {
      const tx = db.transaction(RECENTS_STORE, 'readwrite');
      const store = tx.objectStore(RECENTS_STORE);
      const req = store.getAll();
      req.onsuccess = () => {
        const items = (req.result || []).sort((a, b) => b.updatedAt - a.updatedAt);
        for (const extra of items.slice(MAX_RECENTS)) {
          store.delete(extra.id);
        }
        resolve();
      };
      req.onerror = () => resolve();
    });
  }

  async function listRecentDocs() {
    try {
      const db = await openDb();
      const rows = await new Promise((resolve, reject) => {
        const tx = db.transaction(RECENTS_STORE, 'readonly');
        const store = tx.objectStore(RECENTS_STORE);
        const req = store.getAll();
        req.onsuccess = () => resolve(req.result || []);
        req.onerror = () => reject(req.error);
      });
      db.close();
      return rows
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .map((r) => ({
          id: r.id,
          name: r.name,
          updatedAt: r.updatedAt,
          pageCount: r.pageCount,
          sizeBytes: r.sizeBytes || (r.pdfBytes ? r.pdfBytes.byteLength : 0),
          thumbnailDataUrl: r.thumbnailDataUrl || '',
          bookmarkCount: (r.bookmarksMeta || []).filter(Boolean).length
        }));
    } catch {
      return [];
    }
  }

  async function getRecentDoc(id) {
    try {
      const db = await openDb();
      const row = await new Promise((resolve, reject) => {
        const tx = db.transaction(RECENTS_STORE, 'readonly');
        const req = tx.objectStore(RECENTS_STORE).get(id);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => reject(req.error);
      });
      db.close();
      return row;
    } catch {
      return null;
    }
  }

  async function deleteRecentDoc(id) {
    try {
      const db = await openDb();
      await new Promise((resolve, reject) => {
        const tx = db.transaction(RECENTS_STORE, 'readwrite');
        tx.objectStore(RECENTS_STORE).delete(id);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      db.close();
      return true;
    } catch {
      return false;
    }
  }

  function resetDocumentState() {
    for (const src of state.sourceDocs.values()) {
      if (src.pdfjsDoc && typeof src.pdfjsDoc.destroy === 'function') {
        src.pdfjsDoc.destroy().catch(() => {});
      }
    }
    state.sourceDocs.clear();
    state.assets.clear();
    state.pages = [];
    state.docId = null;
    state.docName = 'Untitled.pdf';
    state.currentPageIndex = 0;
    state.selectedAnnotationId = null;
    state.isDirty = false;
    state.history = [];
    state.historyIndex = -1;
    emit('document', { reason: 'close' });
  }

  function sanitizeBaseName(fileName) {
    const clean = String(fileName || 'Document')
      .replace(/\.pdf$/i, '')
      .replace(/[\\/:*?"<>|]+/g, ' ')
      .trim();
    return clean || 'Document';
  }

  global.PageMarkStore = {
    state,
    makeId,
    clonePages,
    BOOKMARK_COLORS,
    HIGHLIGHT_COLORS,
    PEN_COLORS,
    subscribe,
    emit,
    pushHistory,
    resetHistory,
    canUndo,
    canRedo,
    undo,
    redo,
    getCurrentPage,
    getEffectiveSize,
    movePageInArray,
    describeMoveReflow,
    loadSavedSignatures,
    saveSignatureToTray,
    deleteSavedSignature,
    getThemePreference,
    setThemePreference,
    applyTheme,
    saveRecentDoc,
    listRecentDocs,
    getRecentDoc,
    deleteRecentDoc,
    resetDocumentState,
    sanitizeBaseName
  };
})(typeof window !== 'undefined' ? window : globalThis);
