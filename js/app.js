/* PageMark — Main Application Controller */
(function (global) {
  'use strict';

  const Store = global.PageMarkStore;
  const PdfEngine = global.PageMarkPdfEngine;
  const Annotations = global.PageMarkAnnotations;
  const Signature = global.PageMarkSignature;
  const Pages = global.PageMarkPages;
  const Docx = global.PageMarkDocx;
  const DocImporter = global.PageMarkDocImporter;
  const Share = global.PageMarkShare;

  const $ = (sel) => document.querySelector(sel);

  let els = {};
  let editingTextAnn = null;
  let creatingTextAnn = null;
  let copyScope = 'current';
  let toastTimer = null;
  let saveRecentsTimer = null;
  let currentRenderScale = 1;
  let renderSeq = 0;

  function announce(msg, showUndo) {
    if (els.liveStatus) {
      els.liveStatus.textContent = '';
      requestAnimationFrame(() => {
        els.liveStatus.textContent = msg;
      });
    }
    showToast(msg, !!showUndo);
  }

  function showToast(msg, withUndo) {
    clearTimeout(toastTimer);
    els.toastMsg.textContent = msg;
    els.toastUndo.hidden = !withUndo || !Store.canUndo();
    els.toast.hidden = false;
    toastTimer = setTimeout(() => {
      els.toast.hidden = true;
    }, withUndo ? 4800 : 2800);
  }

  function setupSafariLightDismissFallback() {
    if ('closedBy' in HTMLDialogElement.prototype) return;
    const isOutside = (e, dialog) => {
      const r = dialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    for (const dialog of document.querySelectorAll('dialog[closedby="any"]')) {
      let pressedOutside = false;
      dialog.addEventListener('pointerdown', (e) => {
        pressedOutside = isOutside(e, dialog);
      });
      dialog.addEventListener('pointerup', (e) => {
        if (pressedOutside && isOutside(e, dialog)) dialog.close();
      });
    }
  }

  function setupDialogReturnReset() {
    for (const dialog of document.querySelectorAll('dialog')) {
      dialog.addEventListener('close', () => {
        dialog.returnValue = '';
      });
    }
  }

  /* ---- Theme ---- */
  function updateThemeButton() {
    const pref = Store.getThemePreference();
    const label = pref === 'light' ? 'Light' : 'Dark';
    els.btnTheme.setAttribute('aria-label', `Appearance: ${label}. Tap to switch.`);
    els.btnTheme.title = `Theme: ${label}`;
    els.btnTheme.dataset.themeState = pref;
  }

  function cycleTheme() {
    const cur = Store.getThemePreference();
    const next = cur === 'dark' ? 'light' : 'dark';
    Store.setThemePreference(next);
    updateThemeButton();
    announce(`Appearance set to ${next}.`);
  }

  /* ---- Recent Documents (Home View) ---- */
  async function renderRecents() {
    const list = await Store.listRecentDocs();
    els.recentsSection.hidden = list.length === 0;
    els.recentsList.innerHTML = '';
    for (const item of list) {
      const card = document.createElement('div');
      card.className = 'recent-card';

      const openBtn = document.createElement('button');
      openBtn.type = 'button';
      openBtn.className = 'recent-open-btn';
      openBtn.setAttribute('aria-label', `Open ${item.name}`);

      if (item.thumbnailDataUrl) {
        const img = document.createElement('img');
        img.src = item.thumbnailDataUrl;
        img.alt = '';
        img.className = 'recent-thumb';
        openBtn.appendChild(img);
      } else {
        const ph = document.createElement('div');
        ph.className = 'recent-thumb recent-thumb-empty';
        ph.textContent = 'PDF';
        openBtn.appendChild(ph);
      }

      const meta = document.createElement('div');
      meta.className = 'recent-meta';
      const title = document.createElement('strong');
      title.className = 'recent-name';
      title.textContent = item.name;
      const sub = document.createElement('span');
      sub.className = 'recent-sub';
      const kb = Math.max(1, Math.round((item.sizeBytes || 0) / 1024));
      const sizeStr = kb >= 1024 ? `${(kb / 1024).toFixed(1)} MB` : `${kb} KB`;
      sub.textContent = `${item.pageCount} page${item.pageCount === 1 ? '' : 's'} · ${sizeStr}${item.bookmarkCount ? ` · ${item.bookmarkCount} ★` : ''}`;
      meta.appendChild(title);
      meta.appendChild(sub);
      openBtn.appendChild(meta);

      openBtn.addEventListener('click', async () => {
        const row = await Store.getRecentDoc(item.id);
        if (!row || !row.pdfBytes) {
          announce('Could not load saved PDF.');
          return;
        }
        await openPdfFromBytes(row.pdfBytes, row.name, row.id, row.bookmarksMeta);
      });

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'icon-btn recent-del-btn';
      delBtn.setAttribute('aria-label', `Remove ${item.name} from recents`);
      delBtn.textContent = '×';
      delBtn.addEventListener('click', async () => {
        await Store.deleteRecentDoc(item.id);
        renderRecents();
      });

      card.appendChild(openBtn);
      card.appendChild(delBtn);
      els.recentsList.appendChild(card);
    }
  }

  function scheduleSaveRecent() {
    if (!Store.state.docId || Store.state.pages.length === 0) return;
    clearTimeout(saveRecentsTimer);
    saveRecentsTimer = setTimeout(async () => {
      try {
        const pdfBytes = await PdfEngine.exportPdfBytes(Store.state.pages, { flattenAnnotations: true });
        const firstThumb = await PdfEngine.renderThumbnailDataUrl(Store.state.pages[0], 180);
        await Store.saveRecentDoc({
          id: Store.state.docId,
          name: Store.state.docName,
          pageCount: Store.state.pages.length,
          thumbnailDataUrl: firstThumb,
          pdfBytes,
          bookmarksMeta: Store.state.pages.map((p) => p.bookmark || null)
        });
      } catch (err) {
        console.warn('Auto-save skipped:', err);
      }
    }, 1200);
  }

  /* ---- Opening & Closing PDFs ---- */
  async function openPdfFromBytes(uint8Array, fileName, existingDocId, bookmarksMeta) {
    try {
      setBusy(true, 'Opening PDF…');
      Store.resetDocumentState();
      PdfEngine.clearCaches();
      const bytes = uint8Array instanceof Uint8Array ? uint8Array : new Uint8Array(uint8Array);
      const { pages } = await PdfEngine.loadPdfSource(bytes, fileName);
      if (Array.isArray(bookmarksMeta)) {
        pages.forEach((p, idx) => {
          if (bookmarksMeta[idx]) p.bookmark = bookmarksMeta[idx];
        });
      }
      Store.state.docId = existingDocId || Store.makeId('doc');
      Store.state.docName = fileName || 'Document.pdf';
      Store.state.pages = pages;
      Store.state.currentPageIndex = 0;
      Store.state.zoom = 1;
      Store.state.activeTool = 'select';
      Store.resetHistory();
      showEditorView();
      await renderCurrentPage();
      updateHeaderAndNav();
      syncToolUi();
      scheduleSaveRecent();
      announce(`Opened ${Store.state.docName} (${pages.length} page${pages.length === 1 ? '' : 's'}).`);
    } catch (err) {
      console.error(err);
      announce(`Could not open PDF: ${err.message || 'Invalid or protected file'}.`);
    } finally {
      setBusy(false);
    }
  }

  async function openImagesAsNewPdf(files) {
    try {
      setBusy(true, 'Creating PDF from photos…');
      Store.resetDocumentState();
      PdfEngine.clearCaches();
      const pages = [];
      for (const f of files) {
        pages.push(await PdfEngine.createImagePageFromFile(f));
      }
      Store.state.docId = Store.makeId('doc');
      Store.state.docName = `Photos-${new Date().toISOString().slice(0, 10)}.pdf`;
      Store.state.pages = pages;
      Store.state.currentPageIndex = 0;
      Store.state.zoom = 1;
      Store.state.activeTool = 'select';
      Store.resetHistory();
      showEditorView();
      await renderCurrentPage();
      updateHeaderAndNav();
      syncToolUi();
      scheduleSaveRecent();
      announce(`Created PDF with ${pages.length} photo page${pages.length === 1 ? '' : 's'}.`);
    } catch (err) {
      console.error(err);
      announce(`Could not import photos: ${err.message}`);
    } finally {
      setBusy(false);
    }
  }

  function showHomeView() {
    els.homeView.hidden = false;
    els.editorView.hidden = true;
    els.editorToolbar.hidden = true;
    els.toolOptionsBar.hidden = true;
    els.homeBrand.hidden = false;
    els.homeHeaderActions.hidden = false;
    els.editorHeaderLeft.hidden = true;
    els.editorHeaderActions.hidden = true;
    els.selectionBar.hidden = true;
    document.title = 'PageMark — PDF Editor for iPhone';
    renderRecents();
  }

  function showEditorView() {
    els.homeView.hidden = true;
    els.editorView.hidden = false;
    els.editorToolbar.hidden = false;
    els.homeBrand.hidden = true;
    els.homeHeaderActions.hidden = true;
    els.editorHeaderLeft.hidden = false;
    els.editorHeaderActions.hidden = false;
    document.title = `${Store.sanitizeBaseName(Store.state.docName)} — PageMark`;
  }

  function setBusy(busy, message) {
    els.busyOverlay.hidden = !busy;
    if (message) els.busyMessage.textContent = message;
  }

  /* ---- Page Rendering ---- */
  function computeFitScale(page) {
    const eff = Store.getEffectiveSize(page);
    const availW = Math.max(240, els.canvasViewport.clientWidth - 28);
    const baseFit = availW / Math.max(1, eff.widthPt);
    return Math.min(2.6, Math.max(0.35, baseFit * Store.state.zoom));
  }

  async function renderCurrentPage() {
    const page = Store.getCurrentPage();
    if (!page) return;
    const seq = ++renderSeq;
    const scale = computeFitScale(page);
    currentRenderScale = scale;
    const eff = Store.getEffectiveSize(page);
    const cssW = Math.max(1, Math.round(eff.widthPt * scale));
    const cssH = Math.max(1, Math.round(eff.heightPt * scale));
    els.pageStage.style.width = `${cssW}px`;
    els.pageStage.style.height = `${cssH}px`;

    // Bookmark ribbon indicator on the active page itself
    if (page.bookmark) {
      els.stageBookmark.hidden = false;
      els.stageBookmark.style.backgroundColor = page.bookmark.color;
      els.stageBookmark.textContent = page.bookmark.label || '';
      els.stageBookmark.setAttribute('aria-label', `Bookmarked page: ${page.bookmark.label || 'Color tab'}`);
    } else {
      els.stageBookmark.hidden = true;
    }

    await PdfEngine.renderPageToCanvas(page, els.pdfCanvas, els.textLayer, scale);
    if (seq !== renderSeq) return;
    Annotations.renderActiveLayers();
    Annotations.syncToolClasses();
    updateHeaderAndNav();
  }

  function updateHeaderAndNav() {
    const total = Store.state.pages.length;
    const cur = Store.state.currentPageIndex + 1;
    els.docTitle.textContent = Store.sanitizeBaseName(Store.state.docName);
    els.pageCounterBtn.textContent = `${cur} / ${total}`;
    els.pageCounterBtn.setAttribute('aria-label', `Page ${cur} of ${total}. Tap to organize pages.`);
    els.btnPrevPage.disabled = Store.state.currentPageIndex <= 0;
    els.btnNextPage.disabled = Store.state.currentPageIndex >= total - 1;
    els.btnUndo.setAttribute('aria-disabled', String(!Store.canUndo()));
    els.btnRedo.setAttribute('aria-disabled', String(!Store.canRedo()));
    els.zoomLabel.textContent = `${Math.round(Store.state.zoom * 100)}%`;

    const page = Store.getCurrentPage();
    const hasBm = !!(page && page.bookmark);
    els.btnQuickBookmark.setAttribute('aria-label', hasBm ? 'Edit page bookmark' : 'Bookmark this page');
    const bmIcon = els.btnQuickBookmark.querySelector('svg');
    if (bmIcon) {
      bmIcon.setAttribute('fill', hasBm ? page.bookmark.color : 'none');
      bmIcon.setAttribute('stroke', hasBm ? page.bookmark.color : 'currentColor');
    }
  }

  /* ---- Tool Selection & Contextual Options Bar ---- */
  function syncToolUi() {
    const tool = Store.state.activeTool;
    for (const btn of els.editorToolbar.querySelectorAll('[data-tool]')) {
      btn.setAttribute('aria-pressed', String(btn.dataset.tool === tool));
    }
    Annotations.syncToolClasses();
    renderToolOptionsBar();
  }

  function renderToolOptionsBar() {
    const tool = Store.state.activeTool;
    const bar = els.toolOptionsBar;
    bar.innerHTML = '';

    if (tool === 'highlight') {
      bar.hidden = false;
      for (const c of Store.HIGHLIGHT_COLORS) {
        const sw = document.createElement('button');
        sw.type = 'button';
        sw.className = 'color-swatch';
        sw.style.backgroundColor = c.hex;
        sw.setAttribute('aria-label', `${c.name} highlighter`);
        sw.setAttribute('aria-pressed', String(Store.state.highlightColor === c.hex));
        sw.addEventListener('click', () => {
          Store.state.highlightColor = c.hex;
          renderToolOptionsBar();
        });
        bar.appendChild(sw);
      }
      bar.appendChild(makeDivider());
      for (const sz of [{ label: 'S', v: 0.018 }, { label: 'M', v: 0.028 }, { label: 'L', v: 0.042 }]) {
        const b = makeOptChip(sz.label, Store.state.highlightWidth === sz.v, () => {
          Store.state.highlightWidth = sz.v;
          renderToolOptionsBar();
        }, `Marker size ${sz.label}`);
        bar.appendChild(b);
      }
    } else if (tool === 'pen') {
      bar.hidden = false;
      for (const c of Store.PEN_COLORS) {
        const sw = document.createElement('button');
        sw.type = 'button';
        sw.className = 'color-swatch';
        sw.style.backgroundColor = c.hex;
        sw.setAttribute('aria-label', `${c.name} pen`);
        sw.setAttribute('aria-pressed', String(Store.state.penColor === c.hex));
        sw.addEventListener('click', () => {
          Store.state.penColor = c.hex;
          renderToolOptionsBar();
        });
        bar.appendChild(sw);
      }
      bar.appendChild(makeDivider());
      for (const sz of [{ label: 'Thin', v: 0.0028 }, { label: 'Med', v: 0.0045 }, { label: 'Bold', v: 0.0085 }]) {
        const b = makeOptChip(sz.label, Store.state.penWidth === sz.v, () => {
          Store.state.penWidth = sz.v;
          renderToolOptionsBar();
        });
        bar.appendChild(b);
      }
    } else if (tool === 'shape') {
      bar.hidden = false;
      const shapes = [
        { id: 'rect', label: 'Box' },
        { id: 'ellipse', label: 'Circle' },
        { id: 'arrow', label: 'Arrow' },
        { id: 'underline', label: 'Line' }
      ];
      for (const sh of shapes) {
        bar.appendChild(makeOptChip(sh.label, Store.state.shapeType === sh.id, () => {
          Store.state.shapeType = sh.id;
          renderToolOptionsBar();
        }));
      }
      bar.appendChild(makeDivider());
      for (const c of Store.PEN_COLORS.slice(0, 4)) {
        const sw = document.createElement('button');
        sw.type = 'button';
        sw.className = 'color-swatch';
        sw.style.backgroundColor = c.hex;
        sw.setAttribute('aria-label', `${c.name} shape`);
        sw.setAttribute('aria-pressed', String(Store.state.shapeColor === c.hex));
        sw.addEventListener('click', () => {
          Store.state.shapeColor = c.hex;
          renderToolOptionsBar();
        });
        bar.appendChild(sw);
      }
    } else if (tool === 'text') {
      bar.hidden = false;
      const hint = document.createElement('span');
      hint.className = 'opt-hint';
      hint.textContent = 'Tap anywhere on the page to add text';
      bar.appendChild(hint);
    } else if (tool === 'eraser') {
      bar.hidden = false;
      const hint = document.createElement('span');
      hint.className = 'opt-hint';
      hint.textContent = 'Tap or swipe over any mark to remove it';
      bar.appendChild(hint);
    } else {
      bar.hidden = true;
    }
  }

  function makeDivider() {
    const s = document.createElement('span');
    s.className = 'opt-divider';
    s.setAttribute('aria-hidden', 'true');
    return s;
  }

  function makeOptChip(label, active, onClick, ariaLabel) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'opt-chip';
    b.textContent = label;
    if (ariaLabel) b.setAttribute('aria-label', ariaLabel);
    b.setAttribute('aria-pressed', String(active));
    b.addEventListener('click', onClick);
    return b;
  }

  /* ---- Text Note Dialog ---- */
  function openTextEditor(ann, isNew) {
    editingTextAnn = isNew ? null : ann;
    creatingTextAnn = isNew ? ann : null;
    els.textModalTitle.textContent = isNew ? 'Add Text Note' : 'Edit Text Note';
    els.textNoteInput.value = isNew ? '' : (ann.text || '');
    els.textNoteColor.value = ann.color || Store.state.textColor;
    els.textNoteBg.checked = !!ann.bgColor;
    const sz = ann.fontSizeNorm || Store.state.textSizeNorm || 0.026;
    els.textNoteSize.value = sz <= 0.021 ? '0.018' : sz >= 0.032 ? '0.038' : '0.026';
    els.dialogText.showModal();
    requestAnimationFrame(() => els.textNoteInput.focus());
  }

  /* ---- Search Dialog ---- */
  async function runSearch() {
    const q = els.searchInput.value.trim();
    const list = els.searchResults;
    list.innerHTML = '';
    if (!q) {
      els.searchCount.textContent = 'Enter a word or phrase to search across all pages.';
      return;
    }
    const results = await PdfEngine.searchDocument(q);
    els.searchCount.textContent = results.length
      ? `Found on ${results.length} page${results.length === 1 ? '' : 's'}.`
      : `No matches found for “${q}”.`;
    for (const r of results) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'search-result-btn';
      btn.innerHTML = `<strong>Page ${r.pageNumber} <span class="muted-text">(${r.count})</span></strong><span></span>`;
      btn.querySelector('span:last-child').textContent = r.snippet;
      btn.addEventListener('click', async () => {
        Store.state.currentPageIndex = r.pageIndex;
        els.dialogSearch.close();
        await renderCurrentPage();
      });
      list.appendChild(btn);
    }
  }

  /* ---- Copy / Extract Text Dialog ---- */
  async function loadCopyTextPanel() {
    els.copyTextOutput.value = 'Extracting text…';
    els.copyTextNotice.hidden = true;
    const isAll = copyScope === 'all';
    els.btnCopyScopeCurrent.setAttribute('aria-pressed', String(!isAll));
    els.btnCopyScopeAll.setAttribute('aria-pressed', String(isAll));

    const { plain } = await Docx.buildRichClipboardContent(copyScope);
    els.copyTextOutput.value = plain;
    if (plain.includes('[No selectable text')) {
      els.copyTextNotice.hidden = false;
      els.copyTextNotice.textContent = 'Some pages appear scanned or contain only images, so no selectable text was found on them.';
    }
  }

  /* ---- Email / Share Dialog ---- */
  function openEmailDialog() {
    const base = Store.sanitizeBaseName(Store.state.docName);
    els.emailFilename.value = `${base}-edited.pdf`;
    els.emailSubject.value = `${base} (Edited PDF)`;
    els.emailBody.value = `Hi,\n\nPlease find the updated PDF (${Store.state.pages.length} page${Store.state.pages.length === 1 ? '' : 's'}) attached.\n\nSent with PageMark`;
    els.emailStatus.textContent = '';
    els.btnEmailShare.textContent = navigator.share ? 'Email / Share PDF' : 'Save & Share PDF';
    els.dialogEmail.showModal();
  }

  async function buildCurrentPdfBlob() {
    const flatten = els.emailFlatten.checked;
    const bytes = await PdfEngine.exportPdfBytes(Store.state.pages, { flattenAnnotations: flatten });
    return new Blob([bytes], { type: 'application/pdf' });
  }

  function normalizePdfFilename(name) {
    const clean = Store.sanitizeBaseName(name || Store.state.docName);
    return `${clean}.pdf`;
  }

  /* ---- Wire Events ---- */
  function bindEvents() {
    // Home file pickers
    els.btnOpenPdfHome.addEventListener('click', () => els.inputOpenPdf.click());
    els.btnOpenPhotosHome.addEventListener('click', () => els.inputOpenImages.click());
    els.btnWordToPdf.addEventListener('click', () => els.inputOpenWord.click());
    els.btnGdocsToPdf.addEventListener('click', () => {
      els.gdocsImportStatus.textContent = '';
      els.gdocsPasteBox.innerHTML = '';
      els.gdocsUrlInput.value = '';
      updateGdocsExportLink();
      els.dialogGdocsImport.showModal();
    });

    els.inputOpenPdf.addEventListener('change', async () => {
      const f = els.inputOpenPdf.files[0];
      els.inputOpenPdf.value = '';
      if (!f) return;
      await openPdfFromBytes(new Uint8Array(await f.arrayBuffer()), f.name);
    });
    els.inputOpenImages.addEventListener('change', async () => {
      const files = Array.from(els.inputOpenImages.files || []);
      els.inputOpenImages.value = '';
      if (!files.length) return;
      await openImagesAsNewPdf(files);
    });
    els.inputOpenWord.addEventListener('change', async () => {
      const f = els.inputOpenWord.files[0];
      els.inputOpenWord.value = '';
      if (!f) return;
      await convertAndOpenDocFile(f);
    });
    els.btnGdocsPickFile.addEventListener('click', () => els.inputOpenGdocsFile.click());
    els.inputOpenGdocsFile.addEventListener('change', async () => {
      const f = els.inputOpenGdocsFile.files[0];
      els.inputOpenGdocsFile.value = '';
      if (!f) return;
      els.dialogGdocsImport.close();
      await convertAndOpenDocFile(f);
    });

    els.btnGdocsConvertPaste.addEventListener('click', async () => {
      const textCheck = (els.gdocsPasteBox.textContent || '').trim();
      if (!textCheck) {
        els.gdocsImportStatus.textContent = 'Paste content from Google Docs first.';
        els.gdocsPasteBox.focus();
        return;
      }
      try {
        setBusy(true, 'Converting Google Docs content to PDF…');
        const title = Store.sanitizeBaseName(els.gdocsTitleInput.value || 'Google-Doc');
        const pdfBytes = await DocImporter.convertElementToPdfBytes(els.gdocsPasteBox, title);
        els.dialogGdocsImport.close();
        await openPdfFromBytes(pdfBytes, `${title}.pdf`);
      } catch (err) {
        els.gdocsImportStatus.textContent = `Conversion failed: ${err.message}`;
      } finally {
        setBusy(false);
      }
    });

    function updateGdocsExportLink() {
      const docId = DocImporter.extractGoogleDocId(els.gdocsUrlInput.value);
      if (docId) {
        els.btnGdocsOpenExport.href = `https://docs.google.com/document/d/${docId}/export?format=pdf`;
        els.btnGdocsOpenExport.classList.remove('is-disabled');
        els.btnGdocsOpenExport.setAttribute('aria-disabled', 'false');
        els.gdocsImportStatus.textContent = 'Tap “Download PDF from Google Docs”, then open the saved PDF in PageMark.';
      } else {
        els.btnGdocsOpenExport.href = '#';
        els.btnGdocsOpenExport.classList.add('is-disabled');
        els.btnGdocsOpenExport.setAttribute('aria-disabled', 'true');
      }
    }
    els.gdocsUrlInput.addEventListener('input', updateGdocsExportLink);

    async function convertAndOpenDocFile(file) {
      try {
        const lower = file.name.toLowerCase();
        setBusy(true, `Converting ${file.name} to PDF…`);
        const baseName = file.name.replace(/\.(docx|html|htm|txt)$/i, '') || 'Document';
        let pdfBytes;
        if (lower.endsWith('.docx')) {
          pdfBytes = await DocImporter.convertDocxBytesToPdfBytes(await file.arrayBuffer(), baseName);
        } else if (lower.endsWith('.html') || lower.endsWith('.htm')) {
          pdfBytes = await DocImporter.convertHtmlStringToPdfBytes(await file.text(), baseName);
        } else {
          pdfBytes = await DocImporter.convertPlainTextToPdfBytes(await file.text(), baseName);
        }
        await openPdfFromBytes(pdfBytes, `${baseName}.pdf`);
      } catch (err) {
        console.error(err);
        announce(`Could not convert file: ${err.message || 'Unsupported format'}`);
      } finally {
        setBusy(false);
      }
    }

    // Drag & drop PDF, Word, or Images on Home screen
    els.homeView.addEventListener('dragover', (e) => {
      e.preventDefault();
      els.dropCard.classList.add('is-drag-over');
    });
    els.homeView.addEventListener('dragleave', () => els.dropCard.classList.remove('is-drag-over'));
    els.homeView.addEventListener('drop', async (e) => {
      e.preventDefault();
      els.dropCard.classList.remove('is-drag-over');
      const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (!file) return;
      if (file.type === 'application/pdf' || /\.pdf$/i.test(file.name)) {
        await openPdfFromBytes(new Uint8Array(await file.arrayBuffer()), file.name);
      } else if (/\.(docx|html|htm|txt)$/i.test(file.name)) {
        await convertAndOpenDocFile(file);
      } else if (file.type.startsWith('image/')) {
        await openImagesAsNewPdf(Array.from(e.dataTransfer.files).filter((f) => f.type.startsWith('image/')));
      }
    });

    // Theme
    els.btnTheme.addEventListener('click', cycleTheme);

    // Editor header
    els.btnBackHome.addEventListener('click', () => {
      scheduleSaveRecent();
      showHomeView();
    });
    els.btnUndo.addEventListener('click', async () => {
      if (!Store.canUndo()) return;
      const lbl = Store.undo();
      await renderCurrentPage();
      scheduleSaveRecent();
      announce(`Undid: ${lbl}`);
    });
    els.btnRedo.addEventListener('click', async () => {
      if (!Store.canRedo()) return;
      const lbl = Store.redo();
      await renderCurrentPage();
      scheduleSaveRecent();
      announce(`Redid: ${lbl}`);
    });
    els.btnEmailOpen.addEventListener('click', openEmailDialog);

    // Floating quick nav bar & zoom
    els.btnPrevPage.addEventListener('click', async () => {
      if (Store.state.currentPageIndex <= 0) return;
      Store.state.currentPageIndex -= 1;
      Store.state.selectedAnnotationId = null;
      await renderCurrentPage();
    });
    els.btnNextPage.addEventListener('click', async () => {
      if (Store.state.currentPageIndex >= Store.state.pages.length - 1) return;
      Store.state.currentPageIndex += 1;
      Store.state.selectedAnnotationId = null;
      await renderCurrentPage();
    });
    els.pageCounterBtn.addEventListener('click', () => Pages.open());
    els.btnQuickBookmark.addEventListener('click', () => Pages.openBookmarkDialog(Store.state.currentPageIndex));
    els.btnZoomOut.addEventListener('click', async () => {
      Store.state.zoom = Math.max(0.5, +(Store.state.zoom - 0.25).toFixed(2));
      await renderCurrentPage();
    });
    els.btnZoomIn.addEventListener('click', async () => {
      Store.state.zoom = Math.min(2.75, +(Store.state.zoom + 0.25).toFixed(2));
      await renderCurrentPage();
    });
    els.btnZoomFit.addEventListener('click', async () => {
      Store.state.zoom = 1;
      await renderCurrentPage();
    });

    // Toolbar tools
    for (const btn of els.editorToolbar.querySelectorAll('[data-tool]')) {
      btn.addEventListener('click', () => {
        Store.state.activeTool = btn.dataset.tool;
        Store.state.selectedAnnotationId = null;
        syncToolUi();
        Annotations.renderActiveLayers();
      });
    }
    els.btnToolSign.addEventListener('click', () => Signature.open());
    els.btnToolPages.addEventListener('click', () => Pages.open());
    els.btnToolCopy.addEventListener('click', () => {
      copyScope = 'current';
      els.dialogCopyText.showModal();
      loadCopyTextPanel();
    });
    els.btnToolWord.addEventListener('click', () => {
      els.wordStatus.textContent = '';
      els.dialogWord.showModal();
    });

    // More Actions popover menu
    const moreMenu = els.moreMenu;
    moreMenu.addEventListener('toggle', ({ newState }) => {
      els.btnMore.setAttribute('aria-expanded', String(newState === 'open'));
      if (newState === 'open' && !CSS.supports('position-area', 'block-end')) {
        const t = els.btnMore.getBoundingClientRect();
        const m = moreMenu.getBoundingClientRect();
        moreMenu.style.top = `${Math.max(8, t.top - m.height - 8)}px`;
        moreMenu.style.left = `${Math.max(8, Math.min(t.right - m.width, window.innerWidth - m.width - 8))}px`;
      }
    });
    els.menuSearch.addEventListener('click', () => {
      moreMenu.hidePopover?.();
      els.dialogSearch.showModal();
      requestAnimationFrame(() => els.searchInput.focus());
    });
    els.menuRotate.addEventListener('click', () => {
      moreMenu.hidePopover?.();
      Pages.rotatePageAt(Store.state.currentPageIndex);
    });
    els.menuAddPages.addEventListener('click', () => {
      moreMenu.hidePopover?.();
      Pages.openAddPages();
    });
    els.menuBookmark.addEventListener('click', () => {
      moreMenu.hidePopover?.();
      Pages.openBookmarkDialog(Store.state.currentPageIndex);
    });
    els.menuOpenAnother.addEventListener('click', () => {
      moreMenu.hidePopover?.();
      els.inputOpenPdf.click();
    });
    els.menuInstall.addEventListener('click', () => {
      moreMenu.hidePopover?.();
      els.dialogInstall.showModal();
    });

    // Selection Quick Bar (Copy & snap-highlight selected PDF text)
    els.selCopyBtn.addEventListener('click', async () => {
      const txt = window.getSelection()?.toString() || '';
      if (!txt) return;
      try {
        await navigator.clipboard.writeText(txt);
        announce('Selected text copied.');
      } catch {
        announce('Copy failed — use Extract Text button instead.');
      }
      window.getSelection()?.removeAllRanges();
      els.selectionBar.hidden = true;
    });
    for (const btn of els.selectionBar.querySelectorAll('[data-hl-color]')) {
      btn.addEventListener('click', () => {
        Annotations.highlightCurrentSelection(btn.dataset.hlColor);
      });
    }

    // Text Note Modal
    els.btnTextSave.addEventListener('click', () => {
      const val = els.textNoteInput.value.trim();
      if (!val) {
        els.textNoteInput.focus();
        return;
      }
      const color = els.textNoteColor.value;
      const bgColor = els.textNoteBg.checked ? '#fffef0' : null;
      const fontSizeNorm = parseFloat(els.textNoteSize.value) || 0.026;
      Store.state.textSizeNorm = fontSizeNorm;
      if (editingTextAnn) {
        Store.pushHistory('Edit text note');
        editingTextAnn.text = val;
        editingTextAnn.color = color;
        editingTextAnn.bgColor = bgColor;
        editingTextAnn.fontSizeNorm = fontSizeNorm;
        PdfEngine.invalidateThumb(Store.getCurrentPage().id);
        Annotations.renderActiveLayers();
        scheduleSaveRecent();
        announce('Text note updated.');
      } else if (creatingTextAnn) {
        creatingTextAnn.text = val;
        creatingTextAnn.color = color;
        creatingTextAnn.bgColor = bgColor;
        creatingTextAnn.fontSizeNorm = fontSizeNorm;
        Annotations.placeObjectOnCurrentPage(creatingTextAnn);
        syncToolUi();
        scheduleSaveRecent();
        announce('Text note placed — drag to move.');
      }
      editingTextAnn = null;
      creatingTextAnn = null;
      els.dialogText.close();
    });

    // Search Modal
    els.searchInput.addEventListener('input', runSearch);
    els.btnSearchRun.addEventListener('click', runSearch);

    // Copy Text Modal
    els.btnCopyScopeCurrent.addEventListener('click', () => {
      copyScope = 'current';
      loadCopyTextPanel();
    });
    els.btnCopyScopeAll.addEventListener('click', () => {
      copyScope = 'all';
      loadCopyTextPanel();
    });
    els.btnCopySelectedOrAll.addEventListener('click', async () => {
      const ta = els.copyTextOutput;
      const sel = ta.selectionStart !== ta.selectionEnd
        ? ta.value.slice(ta.selectionStart, ta.selectionEnd)
        : ta.value;
      try {
        await navigator.clipboard.writeText(sel);
        announce('Text copied to clipboard.');
      } catch {
        ta.select();
        announce('Long-press the selected text to copy.');
      }
    });
    els.btnCopyRichFromText.addEventListener('click', async () => {
      try {
        const res = await Docx.copyRichForDocs(copyScope);
        announce(res.mode === 'rich' ? 'Formatted text copied — ready to paste into Google Docs or Word.' : 'Plain text copied.');
      } catch {
        announce('Clipboard copy failed.');
      }
    });

    // Word / Google Docs Modal
    els.btnWordShare.addEventListener('click', async () => {
      try {
        els.wordStatus.textContent = 'Building Word (.docx) document…';
        setBusy(true, 'Converting PDF to Word (.docx)…');
        const mode = els.dialogWord.querySelector('input[name="docx-mode"]:checked').value;
        const includeAppendix = els.wordIncludeAppendix.checked;
        const blob = await Docx.generateDocxBlob({ mode, includeTextAppendix: includeAppendix });
        const name = `${Store.sanitizeBaseName(Store.state.docName)}.docx`;
        const res = await Share.shareOrDownloadFile(blob, name, name, 'Converted with PageMark');
        els.wordStatus.textContent = res.method === 'share'
          ? 'Shared! Choose Word, Google Docs, or Drive.'
          : res.method === 'download'
            ? `Saved ${name}. Upload to Google Drive or open in Word.`
            : '';
      } catch (err) {
        console.error(err);
        els.wordStatus.textContent = `Conversion failed: ${err.message}`;
      } finally {
        setBusy(false);
      }
    });
    els.btnWordDownload.addEventListener('click', async () => {
      try {
        setBusy(true, 'Creating .docx download…');
        const mode = els.dialogWord.querySelector('input[name="docx-mode"]:checked').value;
        const blob = await Docx.generateDocxBlob({ mode, includeTextAppendix: els.wordIncludeAppendix.checked });
        const name = `${Store.sanitizeBaseName(Store.state.docName)}.docx`;
        Share.triggerDownload(blob, name);
        els.wordStatus.textContent = `Downloaded ${name}.`;
        announce(`Downloaded ${name}.`);
      } catch (err) {
        els.wordStatus.textContent = `Conversion failed: ${err.message}`;
      } finally {
        setBusy(false);
      }
    });
    els.btnWordCopyDocs.addEventListener('click', async () => {
      try {
        const res = await Docx.copyRichForDocs('all');
        els.wordStatus.textContent = res.mode === 'rich'
          ? 'Copied formatted text! Tap “Open Google Docs” and paste.'
          : 'Copied plain text! Paste into Google Docs or Word.';
      } catch {
        els.wordStatus.textContent = 'Copy failed — try downloading the .docx file instead.';
      }
    });

    // Email / Share Modal
    els.btnEmailShare.addEventListener('click', async () => {
      try {
        setBusy(true, 'Preparing edited PDF…');
        const fileName = normalizePdfFilename(els.emailFilename.value);
        const blob = await buildCurrentPdfBlob();
        const res = await Share.shareOrDownloadFile(blob, fileName, els.emailSubject.value || fileName, els.emailBody.value || '');
        if (res.method === 'share') {
          els.emailStatus.textContent = 'Share sheet opened — choose Mail, Gmail, or Outlook.';
        } else if (res.method === 'download') {
          els.emailStatus.textContent = `Downloaded ${fileName}. Attach it to your email or tap “Open Mail App”.`;
        }
      } catch (err) {
        els.emailStatus.textContent = `Could not export PDF: ${err.message}`;
      } finally {
        setBusy(false);
      }
    });
    els.btnEmailMailto.addEventListener('click', async () => {
      try {
        setBusy(true, 'Saving PDF before opening Mail…');
        const fileName = normalizePdfFilename(els.emailFilename.value);
        const blob = await buildCurrentPdfBlob();
        Share.triggerDownload(blob, fileName);
        Share.openMailto(els.emailTo.value, els.emailSubject.value, els.emailBody.value);
        els.emailStatus.textContent = `Saved ${fileName} — attach it to the draft in your Mail app.`;
      } catch (err) {
        els.emailStatus.textContent = `Could not export PDF: ${err.message}`;
      } finally {
        setBusy(false);
      }
    });
    els.btnEmailDownload.addEventListener('click', async () => {
      try {
        setBusy(true, 'Exporting PDF…');
        const fileName = normalizePdfFilename(els.emailFilename.value);
        const blob = await buildCurrentPdfBlob();
        Share.triggerDownload(blob, fileName);
        els.emailStatus.textContent = `Saved ${fileName}.`;
        announce(`Saved ${fileName}.`);
      } catch (err) {
        els.emailStatus.textContent = `Could not export PDF: ${err.message}`;
      } finally {
        setBusy(false);
      }
    });

    // Toast Undo
    els.toastUndo.addEventListener('click', async () => {
      if (!Store.canUndo()) return;
      const lbl = Store.undo();
      await renderCurrentPage();
      scheduleSaveRecent();
      announce(`Undid: ${lbl}`);
    });

    // Keyboard shortcuts
    document.addEventListener('keydown', async (ev) => {
      if (document.querySelector('dialog[open]')) return;
      if (els.editorView.hidden) return;
      if (ev.target && /INPUT|TEXTAREA|SELECT/.test(ev.target.tagName)) return;
      if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === 'z') {
        ev.preventDefault();
        if (ev.shiftKey) Store.redo();
        else Store.undo();
        await renderCurrentPage();
        scheduleSaveRecent();
      } else if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === 'f') {
        ev.preventDefault();
        els.dialogSearch.showModal();
        requestAnimationFrame(() => els.searchInput.focus());
      } else if (ev.key === 'Delete' || ev.key === 'Backspace') {
        if (Store.state.selectedAnnotationId) {
          ev.preventDefault();
          Annotations.deleteAnnotationById(Store.state.selectedAnnotationId);
        }
      }
    });

    // Re-render page on viewport resize (debounced)
    let resizeTimer = null;
    window.addEventListener('resize', () => {
      if (els.editorView.hidden) return;
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        renderCurrentPage();
      }, 140);
    });
  }

  function registerServiceWorker() {
    if ('serviceWorker' in navigator && location.protocol !== 'file:') {
      navigator.serviceWorker.register('./sw.js').catch((err) => {
        console.warn('SW registration skipped:', err);
      });
    }
  }

  function init() {
    els = {
      homeView: $('#home-view'),
      editorView: $('#editor-view'),
      homeBrand: $('#home-brand'),
      homeHeaderActions: $('#home-header-actions'),
      editorHeaderLeft: $('#editor-header-left'),
      editorHeaderActions: $('#editor-header-actions'),
      docTitle: $('#doc-title'),
      btnTheme: $('#btn-theme'),
      dropCard: $('#drop-card'),
      inputOpenPdf: $('#input-open-pdf'),
      inputOpenImages: $('#input-open-images'),
      inputOpenWord: $('#input-open-word'),
      inputOpenGdocsFile: $('#input-open-gdocs-file'),
      btnOpenPdfHome: $('#btn-open-pdf-home'),
      btnOpenPhotosHome: $('#btn-open-photos-home'),
      btnWordToPdf: $('#btn-word-to-pdf'),
      btnGdocsToPdf: $('#btn-gdocs-to-pdf'),
      dialogGdocsImport: $('#dialog-gdocs-import'),
      gdocsTitleInput: $('#gdocs-title-input'),
      gdocsPasteBox: $('#gdocs-paste-box'),
      btnGdocsConvertPaste: $('#btn-gdocs-convert-paste'),
      btnGdocsPickFile: $('#btn-gdocs-pick-file'),
      gdocsUrlInput: $('#gdocs-url-input'),
      btnGdocsOpenExport: $('#btn-gdocs-open-export'),
      gdocsImportStatus: $('#gdocs-import-status'),
      recentsSection: $('#recents-section'),
      recentsList: $('#recents-list'),
      btnBackHome: $('#btn-back-home'),
      btnUndo: $('#btn-undo'),
      btnRedo: $('#btn-redo'),
      btnEmailOpen: $('#btn-email-open'),
      canvasViewport: $('#canvas-viewport'),
      pageStage: $('#page-stage'),
      pdfCanvas: $('#pdf-canvas'),
      textLayer: $('#text-layer'),
      highlightCanvas: $('#highlight-canvas'),
      drawCanvas: $('#draw-canvas'),
      objectLayer: $('#object-layer'),
      stageBookmark: $('#stage-bookmark'),
      selectionBar: $('#selection-bar'),
      selCopyBtn: $('#btn-sel-copy'),
      btnPrevPage: $('#btn-prev-page'),
      btnNextPage: $('#btn-next-page'),
      pageCounterBtn: $('#btn-page-counter'),
      btnQuickBookmark: $('#btn-quick-bookmark'),
      btnZoomOut: $('#btn-zoom-out'),
      btnZoomIn: $('#btn-zoom-in'),
      btnZoomFit: $('#btn-zoom-fit'),
      zoomLabel: $('#zoom-label'),
      toolOptionsBar: $('#tool-options-bar'),
      editorToolbar: $('#editor-toolbar'),
      btnToolSign: $('#btn-tool-sign'),
      btnToolPages: $('#btn-tool-pages'),
      btnToolCopy: $('#btn-tool-copy'),
      btnToolWord: $('#btn-tool-word'),
      btnMore: $('#btn-more-actions'),
      moreMenu: $('#more-menu'),
      menuSearch: $('#menu-search'),
      menuRotate: $('#menu-rotate'),
      menuAddPages: $('#menu-add-pages'),
      menuBookmark: $('#menu-bookmark'),
      menuOpenAnother: $('#menu-open-another'),
      menuInstall: $('#menu-install'),
      dialogSignature: $('#dialog-signature'),
      dialogPages: $('#dialog-pages'),
      dialogMovePage: $('#dialog-move-page'),
      dialogAddPages: $('#dialog-add-pages'),
      dialogBookmark: $('#dialog-bookmark'),
      dialogText: $('#dialog-text'),
      textModalTitle: $('#text-modal-title'),
      textNoteInput: $('#text-note-input'),
      textNoteSize: $('#text-note-size'),
      textNoteColor: $('#text-note-color'),
      textNoteBg: $('#text-note-bg'),
      btnTextSave: $('#btn-text-save'),
      dialogSearch: $('#dialog-search'),
      searchInput: $('#search-input'),
      btnSearchRun: $('#btn-search-run'),
      searchCount: $('#search-count'),
      searchResults: $('#search-results'),
      dialogCopyText: $('#dialog-copy-text'),
      btnCopyScopeCurrent: $('#btn-copy-scope-current'),
      btnCopyScopeAll: $('#btn-copy-scope-all'),
      copyTextNotice: $('#copy-text-notice'),
      copyTextOutput: $('#copy-text-output'),
      btnCopySelectedOrAll: $('#btn-copy-selected-or-all'),
      btnCopyRichFromText: $('#btn-copy-rich-from-text'),
      dialogWord: $('#dialog-word'),
      wordIncludeAppendix: $('#word-include-appendix'),
      btnWordShare: $('#btn-word-share'),
      btnWordDownload: $('#btn-word-download'),
      btnWordCopyDocs: $('#btn-word-copy-docs'),
      wordStatus: $('#word-status'),
      dialogEmail: $('#dialog-email'),
      emailFilename: $('#email-filename'),
      emailFlatten: $('#email-flatten'),
      emailTo: $('#email-to'),
      emailSubject: $('#email-subject'),
      emailBody: $('#email-body'),
      btnEmailShare: $('#btn-email-share'),
      btnEmailMailto: $('#btn-email-mailto'),
      btnEmailDownload: $('#btn-email-download'),
      emailStatus: $('#email-status'),
      dialogInstall: $('#dialog-install'),
      liveStatus: $('#live-status'),
      toast: $('#toast'),
      toastMsg: $('#toast-msg'),
      toastUndo: $('#toast-undo'),
      busyOverlay: $('#busy-overlay'),
      busyMessage: $('#busy-message')
    };

    Store.applyTheme(Store.getThemePreference());
    updateThemeButton();
    setupSafariLightDismissFallback();
    setupDialogReturnReset();

    Annotations.attach({
      drawCanvas: els.drawCanvas,
      highlightCanvas: els.highlightCanvas,
      objectLayer: els.objectLayer,
      pageStage: els.pageStage,
      textLayer: els.textLayer,
      selectionBar: els.selectionBar,
      onChange: () => {
        updateHeaderAndNav();
        scheduleSaveRecent();
      },
      onRequestTextCreate: (ann) => openTextEditor(ann, true),
      onRequestTextEdit: (ann) => openTextEditor(ann, false)
    });

    Signature.init(els.dialogSignature, (msg) => {
      syncToolUi();
      scheduleSaveRecent();
      announce(msg, true);
    });

    Pages.init({
      pagesDialog: els.dialogPages,
      moveDialog: els.dialogMovePage,
      addDialog: els.dialogAddPages,
      bookmarkDialog: els.dialogBookmark
    }, {
      onDocumentChanged: async () => {
        await renderCurrentPage();
        scheduleSaveRecent();
      },
      onJumpToPage: async () => {
        await renderCurrentPage();
      },
      onStatus: (msg, withUndo) => announce(msg, withUndo),
      onExportSubset: async (subset) => {
        try {
          setBusy(true, `Extracting ${subset.length} page(s)…`);
          const bytes = await PdfEngine.exportPdfBytes(subset, { flattenAnnotations: true });
          const blob = new Blob([bytes], { type: 'application/pdf' });
          const name = `${Store.sanitizeBaseName(Store.state.docName)}-extract-${subset.length}p.pdf`;
          const res = await Share.shareOrDownloadFile(blob, name, name, 'Extracted pages');
          announce(res.method === 'download' ? `Saved ${name}.` : `Shared ${name}.`);
        } catch (err) {
          announce(`Extract failed: ${err.message}`);
        } finally {
          setBusy(false);
        }
      }
    });

    Store.subscribe((ev) => {
      if (ev === 'history') updateHeaderAndNav();
    });

    bindEvents();
    showHomeView();
    registerServiceWorker();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

  // Expose minimal debugging handle for programmatic checks
  global.PageMarkApp = {
    openPdfFromBytes,
    renderCurrentPage,
    openEmailDialog,
    getStateSummary: () => ({
      docName: Store.state.docName,
      pageCount: Store.state.pages.length,
      currentPage: Store.state.currentPageIndex + 1,
      activeTool: Store.state.activeTool,
      annotationsOnCurrent: (Store.getCurrentPage()?.annotations || []).length,
      bookmarks: Store.state.pages.map((p, i) => (p.bookmark ? { page: i + 1, color: p.bookmark.color, label: p.bookmark.label } : null)).filter(Boolean)
    })
  };
})(typeof window !== 'undefined' ? window : globalThis);
