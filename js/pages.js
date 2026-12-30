/* PageMark — Page Organizer, Move-Page Reflow, Add/Delete/Rotate/Duplicate/Split & Color Bookmarks */
(function (global) {
  'use strict';

  const Store = global.PageMarkStore;
  const PdfEngine = global.PageMarkPdfEngine;
  const Annotations = global.PageMarkAnnotations;

  let pagesDialog = null;
  let moveDialog = null;
  let addDialog = null;
  let bookmarkDialog = null;
  let filterBookmarkedOnly = false;
  let extractMode = false;
  let selectedForExtract = new Set();
  let moveFromIndex = 0;
  let moveToIndex = 0;
  let bookmarkPageIndex = 0;
  let bookmarkColorChoice = null;
  let lastMovedPageId = null;
  let callbacks = {}; // { onDocumentChanged, onJumpToPage, onStatus, onExportSubset }

  function openBookmarkDialog(pageIndex) {
    bookmarkPageIndex = pageIndex;
    const page = Store.state.pages[pageIndex];
    if (!page) return;
    bookmarkColorChoice = page.bookmark ? page.bookmark.color : Store.BOOKMARK_COLORS[0].hex;
    bookmarkDialog.querySelector('#bm-title').textContent = `Bookmark Page ${pageIndex + 1}`;
    const labelInput = bookmarkDialog.querySelector('#bm-label-input');
    labelInput.value = page.bookmark ? (page.bookmark.label || '') : '';
    renderBookmarkSwatches();
    bookmarkDialog.querySelector('#btn-bm-remove').hidden = !page.bookmark;
    bookmarkDialog.showModal();
  }

  function renderBookmarkSwatches() {
    const wrap = bookmarkDialog.querySelector('#bm-color-grid');
    wrap.innerHTML = '';
    for (const c of Store.BOOKMARK_COLORS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'bm-swatch';
      btn.setAttribute('aria-label', c.name);
      btn.setAttribute('aria-pressed', String(bookmarkColorChoice === c.hex));
      btn.style.backgroundColor = c.hex;
      btn.addEventListener('click', () => {
        bookmarkColorChoice = c.hex;
        renderBookmarkSwatches();
      });
      wrap.appendChild(btn);
    }
  }

  function openMoveDialog(fromIdx) {
    const total = Store.state.pages.length;
    if (total < 2) return;
    moveFromIndex = fromIdx;
    moveToIndex = fromIdx;
    moveDialog.querySelector('#move-title').textContent = `Move Page ${fromIdx + 1}`;
    const numInput = moveDialog.querySelector('#move-target-input');
    numInput.min = '1';
    numInput.max = String(total);
    numInput.value = String(fromIdx + 1);
    renderMovePills();
    updateMovePreview();
    moveDialog.showModal();
  }

  function renderMovePills() {
    const grid = moveDialog.querySelector('#move-position-grid');
    grid.innerHTML = '';
    const total = Store.state.pages.length;
    for (let i = 0; i < total; i += 1) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'pos-pill';
      btn.textContent = String(i + 1);
      btn.setAttribute('aria-label', i === moveFromIndex ? `Position ${i + 1} (current)` : `Move to position ${i + 1}`);
      btn.setAttribute('aria-pressed', String(i === moveToIndex));
      if (i === moveFromIndex) btn.classList.add('is-origin');
      btn.addEventListener('click', () => {
        moveToIndex = i;
        moveDialog.querySelector('#move-target-input').value = String(i + 1);
        renderMovePills();
        updateMovePreview();
      });
      grid.appendChild(btn);
    }
  }

  function updateMovePreview() {
    const total = Store.state.pages.length;
    const preview = moveDialog.querySelector('#move-reflow-preview');
    preview.textContent = Store.describeMoveReflow(moveFromIndex, moveToIndex, total);
    const confirmBtn = moveDialog.querySelector('#btn-move-confirm');
    confirmBtn.disabled = moveFromIndex === moveToIndex;
    confirmBtn.textContent = moveFromIndex === moveToIndex
      ? 'Choose a new position'
      : `Move Page ${moveFromIndex + 1} → ${moveToIndex + 1}`;
  }

  function executeMove(fromIdx, toIdx) {
    const total = Store.state.pages.length;
    if (fromIdx === toIdx || fromIdx < 0 || toIdx < 0 || fromIdx >= total || toIdx >= total) return;
    const movedPageId = Store.state.pages[fromIdx].id;
    const msg = Store.describeMoveReflow(fromIdx, toIdx, total);
    Store.pushHistory(`Move Page ${fromIdx + 1} to ${toIdx + 1}`);
    Store.movePageInArray(Store.state.pages, fromIdx, toIdx);
    Store.state.currentPageIndex = toIdx;
    lastMovedPageId = movedPageId;
    renderGrid();
    if (callbacks.onDocumentChanged) callbacks.onDocumentChanged('page-moved');
    if (callbacks.onStatus) callbacks.onStatus(msg, true);
    setTimeout(() => {
      lastMovedPageId = null;
      const el = pagesDialog.querySelector(`[data-page-id="${movedPageId}"]`);
      if (el) el.classList.remove('is-just-moved');
    }, 1800);
  }

  function deletePageAt(idx) {
    if (Store.state.pages.length <= 1) {
      if (callbacks.onStatus) callbacks.onStatus('A PDF must keep at least 1 page.', false);
      return;
    }
    Store.pushHistory(`Delete Page ${idx + 1}`);
    Store.state.pages.splice(idx, 1);
    if (Store.state.currentPageIndex >= Store.state.pages.length) {
      Store.state.currentPageIndex = Store.state.pages.length - 1;
    }
    Store.state.selectedAnnotationId = null;
    renderGrid();
    if (callbacks.onDocumentChanged) callbacks.onDocumentChanged('page-deleted');
    if (callbacks.onStatus) callbacks.onStatus(`Deleted Page ${idx + 1}.`, true);
  }

  function rotatePageAt(idx) {
    const page = Store.state.pages[idx];
    if (!page) return;
    Store.pushHistory(`Rotate Page ${idx + 1}`);
    page.rotation = ((page.rotation || 0) + 90) % 360;
    Annotations.rotatePageAnnotations(page, 90);
    PdfEngine.invalidateThumb(page.id);
    renderGrid();
    if (callbacks.onDocumentChanged) callbacks.onDocumentChanged('page-rotated');
    if (callbacks.onStatus) callbacks.onStatus(`Rotated Page ${idx + 1} clockwise.`, false);
  }

  function duplicatePageAt(idx) {
    const src = Store.state.pages[idx];
    if (!src) return;
    Store.pushHistory(`Duplicate Page ${idx + 1}`);
    const copy = Store.clonePages([src])[0];
    copy.id = Store.makeId('pg');
    copy.annotations = (copy.annotations || []).map((a) => Object.assign({}, a, { id: Store.makeId('ann') }));
    Store.state.pages.splice(idx + 1, 0, copy);
    Store.state.currentPageIndex = idx + 1;
    renderGrid();
    if (callbacks.onDocumentChanged) callbacks.onDocumentChanged('page-duplicated');
    if (callbacks.onStatus) callbacks.onStatus(`Duplicated Page ${idx + 1} as Page ${idx + 2}.`, false);
  }

  function computeInsertIndex() {
    const mode = addDialog.querySelector('#add-position-select').value;
    const cur = Store.state.currentPageIndex;
    if (mode === 'start') return 0;
    if (mode === 'before') return cur;
    if (mode === 'after') return cur + 1;
    return Store.state.pages.length;
  }

  function insertPages(newPages, description) {
    if (!newPages || newPages.length === 0) return;
    const insertAt = Math.max(0, Math.min(computeInsertIndex(), Store.state.pages.length));
    Store.pushHistory(description || `Add ${newPages.length} page(s)`);
    Store.state.pages.splice(insertAt, 0, ...newPages);
    Store.state.currentPageIndex = insertAt;
    addDialog.close();
    if (pagesDialog.open) renderGrid();
    if (callbacks.onDocumentChanged) callbacks.onDocumentChanged('pages-added');
    if (callbacks.onStatus) {
      callbacks.onStatus(
        `Added ${newPages.length} page${newPages.length === 1 ? '' : 's'} at position ${insertAt + 1}.`,
        true
      );
    }
  }

  function updateExtractBar() {
    const bar = pagesDialog.querySelector('#pages-extract-bar');
    const toggleBtn = pagesDialog.querySelector('#btn-toggle-extract');
    toggleBtn.setAttribute('aria-pressed', String(extractMode));
    toggleBtn.classList.toggle('is-active', extractMode);
    bar.hidden = !extractMode;
    if (extractMode) {
      pagesDialog.querySelector('#extract-count-label').textContent =
        `${selectedForExtract.size} page${selectedForExtract.size === 1 ? '' : 's'} selected`;
      pagesDialog.querySelector('#btn-export-selected').disabled = selectedForExtract.size === 0;
    }
  }

  function renderGrid() {
    const grid = pagesDialog.querySelector('#pages-grid');
    const summary = pagesDialog.querySelector('#pages-summary');
    const pages = Store.state.pages;
    const bmCount = pages.filter((p) => p.bookmark).length;
    summary.textContent = `${pages.length} page${pages.length === 1 ? '' : 's'}${bmCount ? ` · ${bmCount} bookmarked` : ''}`;

    const filterBtn = pagesDialog.querySelector('#btn-filter-bookmarks');
    filterBtn.setAttribute('aria-pressed', String(filterBookmarkedOnly));
    filterBtn.classList.toggle('is-active', filterBookmarkedOnly);
    filterBtn.textContent = bmCount ? `Bookmarks (${bmCount})` : 'Bookmarks';

    updateExtractBar();
    grid.innerHTML = '';

    const entries = pages
      .map((page, index) => ({ page, index }))
      .filter(({ page }) => !filterBookmarkedOnly || !!page.bookmark);

    if (entries.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'muted-text pages-empty';
      empty.textContent = 'No bookmarked pages yet. Tap the bookmark button on any page to add a color tab.';
      grid.appendChild(empty);
      return;
    }

    for (const { page, index } of entries) {
      const card = document.createElement('article');
      card.className = 'page-card';
      card.dataset.pageId = page.id;
      card.dataset.pageIndex = String(index);
      if (index === Store.state.currentPageIndex) card.classList.add('is-current');
      if (page.id === lastMovedPageId) card.classList.add('is-just-moved');
      if (extractMode && selectedForExtract.has(page.id)) card.classList.add('is-extract-selected');

      // Thumbnail trigger button
      const thumbWrap = document.createElement('button');
      thumbWrap.type = 'button';
      thumbWrap.className = 'page-thumb-btn';
      thumbWrap.setAttribute('aria-label', extractMode ? `Select Page ${index + 1} to extract` : `Open Page ${index + 1}`);

      const img = document.createElement('img');
      img.alt = `Page ${index + 1} preview`;
      img.className = 'page-thumb-img';
      img.decoding = 'async';
      thumbWrap.appendChild(img);

      if (page.bookmark) {
        const ribbon = document.createElement('span');
        ribbon.className = 'page-bm-ribbon';
        ribbon.style.backgroundColor = page.bookmark.color;
        ribbon.title = page.bookmark.label || 'Bookmarked';
        if (page.bookmark.label) ribbon.textContent = page.bookmark.label;
        thumbWrap.appendChild(ribbon);
      }

      if ((page.annotations || []).length > 0) {
        const badge = document.createElement('span');
        badge.className = 'page-ann-badge';
        badge.textContent = String(page.annotations.length);
        badge.title = `${page.annotations.length} annotation(s)`;
        thumbWrap.appendChild(badge);
      }

      thumbWrap.addEventListener('click', () => {
        if (extractMode) {
          if (selectedForExtract.has(page.id)) selectedForExtract.delete(page.id);
          else selectedForExtract.add(page.id);
          card.classList.toggle('is-extract-selected', selectedForExtract.has(page.id));
          updateExtractBar();
          return;
        }
        Store.state.currentPageIndex = index;
        pagesDialog.close();
        if (callbacks.onJumpToPage) callbacks.onJumpToPage(index);
      });

      // Async thumbnail load
      PdfEngine.renderThumbnailDataUrl(page, 220).then((url) => {
        if (img.isConnected) img.src = url;
      }).catch(() => {});

      // Meta row: drag handle + label + bookmark
      const meta = document.createElement('div');
      meta.className = 'page-card-meta';

      const handle = document.createElement('button');
      handle.type = 'button';
      handle.className = 'drag-handle';
      handle.setAttribute('aria-label', `Drag to reorder Page ${index + 1}`);
      handle.title = 'Drag to reorder';
      handle.textContent = '⋮⋮';
      attachDragReorder(handle, card, index);

      const label = document.createElement('span');
      label.className = 'page-num-label';
      label.textContent = `Page ${index + 1}`;

      const bmBtn = document.createElement('button');
      bmBtn.type = 'button';
      bmBtn.className = 'mini-icon-btn';
      bmBtn.setAttribute('aria-label', page.bookmark ? `Edit bookmark on Page ${index + 1}` : `Add bookmark to Page ${index + 1}`);
      bmBtn.innerHTML = `<svg viewBox="0 0 24 24" width="16" height="16" fill="${page.bookmark ? page.bookmark.color : 'none'}" stroke="${page.bookmark ? page.bookmark.color : 'currentColor'}" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/></svg>`;
      bmBtn.addEventListener('click', () => openBookmarkDialog(index));

      meta.appendChild(handle);
      meta.appendChild(label);
      meta.appendChild(bmBtn);

      // Action row
      const actions = document.createElement('div');
      actions.className = 'page-card-actions';

      const leftBtn = document.createElement('button');
      leftBtn.type = 'button';
      leftBtn.className = 'page-act-btn';
      leftBtn.setAttribute('aria-label', `Move Page ${index + 1} earlier`);
      leftBtn.textContent = '←';
      leftBtn.disabled = index === 0;
      leftBtn.addEventListener('click', () => executeMove(index, index - 1));

      const moveBtn = document.createElement('button');
      moveBtn.type = 'button';
      moveBtn.className = 'page-act-btn page-act-move';
      moveBtn.textContent = 'Move';
      moveBtn.disabled = pages.length < 2;
      moveBtn.addEventListener('click', () => openMoveDialog(index));

      const rightBtn = document.createElement('button');
      rightBtn.type = 'button';
      rightBtn.className = 'page-act-btn';
      rightBtn.setAttribute('aria-label', `Move Page ${index + 1} later`);
      rightBtn.textContent = '→';
      rightBtn.disabled = index === pages.length - 1;
      rightBtn.addEventListener('click', () => executeMove(index, index + 1));

      const actions2 = document.createElement('div');
      actions2.className = 'page-card-actions';

      const rotBtn = document.createElement('button');
      rotBtn.type = 'button';
      rotBtn.className = 'page-act-btn';
      rotBtn.setAttribute('aria-label', `Rotate Page ${index + 1} clockwise`);
      rotBtn.textContent = '↻';
      rotBtn.addEventListener('click', () => rotatePageAt(index));

      const dupBtn = document.createElement('button');
      dupBtn.type = 'button';
      dupBtn.className = 'page-act-btn';
      dupBtn.setAttribute('aria-label', `Duplicate Page ${index + 1}`);
      dupBtn.textContent = 'Copy';
      dupBtn.addEventListener('click', () => duplicatePageAt(index));

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'page-act-btn page-act-del';
      delBtn.setAttribute('aria-label', `Delete Page ${index + 1}`);
      delBtn.textContent = 'Del';
      delBtn.disabled = pages.length <= 1;
      delBtn.addEventListener('click', () => deletePageAt(index));

      actions.appendChild(leftBtn);
      actions.appendChild(moveBtn);
      actions.appendChild(rightBtn);
      actions2.appendChild(rotBtn);
      actions2.appendChild(dupBtn);
      actions2.appendChild(delBtn);

      card.appendChild(thumbWrap);
      card.appendChild(meta);
      card.appendChild(actions);
      card.appendChild(actions2);
      grid.appendChild(card);
    }
  }

  function attachDragReorder(handle, card, fromIdx) {
    handle.addEventListener('pointerdown', (ev) => {
      if (filterBookmarkedOnly || Store.state.pages.length < 2) return;
      ev.preventDefault();
      handle.setPointerCapture?.(ev.pointerId);
      card.classList.add('is-dragging');
      let targetIdx = fromIdx;

      const onMove = (mEv) => {
        const el = document.elementFromPoint(mEv.clientX, mEv.clientY);
        const targetCard = el ? el.closest('.page-card') : null;
        for (const c of pagesDialog.querySelectorAll('.page-card.is-drop-target')) {
          c.classList.remove('is-drop-target');
        }
        if (targetCard && targetCard !== card) {
          targetCard.classList.add('is-drop-target');
          targetIdx = parseInt(targetCard.dataset.pageIndex, 10);
        }
      };

      const onEnd = () => {
        card.classList.remove('is-dragging');
        for (const c of pagesDialog.querySelectorAll('.page-card.is-drop-target')) {
          c.classList.remove('is-drop-target');
        }
        handle.removeEventListener('pointermove', onMove);
        handle.removeEventListener('pointerup', onEnd);
        handle.removeEventListener('pointercancel', onEnd);
        if (targetIdx !== fromIdx) {
          executeMove(fromIdx, targetIdx);
        }
      };

      handle.addEventListener('pointermove', onMove);
      handle.addEventListener('pointerup', onEnd);
      handle.addEventListener('pointercancel', onEnd);
    });
  }

  function init(els, cbs) {
    pagesDialog = els.pagesDialog;
    moveDialog = els.moveDialog;
    addDialog = els.addDialog;
    bookmarkDialog = els.bookmarkDialog;
    callbacks = cbs || {};

    pagesDialog.querySelector('#btn-pages-add').addEventListener('click', () => openAddPages());
    pagesDialog.querySelector('#btn-filter-bookmarks').addEventListener('click', () => {
      filterBookmarkedOnly = !filterBookmarkedOnly;
      renderGrid();
    });
    pagesDialog.querySelector('#btn-toggle-extract').addEventListener('click', () => {
      extractMode = !extractMode;
      selectedForExtract.clear();
      renderGrid();
    });
    pagesDialog.querySelector('#btn-export-selected').addEventListener('click', async () => {
      const subset = Store.state.pages.filter((p) => selectedForExtract.has(p.id));
      if (subset.length === 0) return;
      extractMode = false;
      selectedForExtract.clear();
      updateExtractBar();
      if (callbacks.onExportSubset) await callbacks.onExportSubset(subset);
    });

    // Move Page Dialog
    const moveInput = moveDialog.querySelector('#move-target-input');
    moveInput.addEventListener('input', () => {
      const val = parseInt(moveInput.value, 10);
      if (!Number.isNaN(val)) {
        moveToIndex = Math.max(0, Math.min(val - 1, Store.state.pages.length - 1));
        renderMovePills();
        updateMovePreview();
      }
    });
    moveDialog.querySelector('#btn-move-confirm').addEventListener('click', () => {
      moveDialog.close();
      executeMove(moveFromIndex, moveToIndex);
    });

    // Add Pages Dialog
    addDialog.querySelector('#btn-add-paper').addEventListener('click', () => {
      const style = addDialog.querySelector('#add-paper-style').value;
      const count = Math.max(1, Math.min(10, parseInt(addDialog.querySelector('#add-paper-count').value, 10) || 1));
      const sizeOpt = addDialog.querySelector('#add-paper-size').value;
      const cur = Store.getCurrentPage();
      let w = 612;
      let h = 792;
      if (sizeOpt === 'a4') {
        w = 595.28;
        h = 841.89;
      } else if (sizeOpt === 'match' && cur) {
        const eff = Store.getEffectiveSize(cur);
        w = eff.widthPt;
        h = eff.heightPt;
      }
      const pages = [];
      for (let i = 0; i < count; i += 1) {
        pages.push(PdfEngine.makePaperPage(style, w, h));
      }
      insertPages(pages, `Add ${count} ${style} page${count === 1 ? '' : 's'}`);
    });

    const mergeInput = addDialog.querySelector('#input-merge-pdf');
    addDialog.querySelector('#btn-merge-pdf').addEventListener('click', () => mergeInput.click());
    mergeInput.addEventListener('change', async () => {
      const files = Array.from(mergeInput.files || []);
      mergeInput.value = '';
      if (files.length === 0) return;
      const added = [];
      try {
        for (const f of files) {
          const buf = new Uint8Array(await f.arrayBuffer());
          const { pages } = await PdfEngine.loadPdfSource(buf, f.name);
          added.push(...pages);
        }
        insertPages(added, `Merge ${added.length} PDF page${added.length === 1 ? '' : 's'}`);
      } catch (err) {
        if (callbacks.onStatus) callbacks.onStatus(`Could not merge PDF: ${err.message}`, false);
      }
    });

    const imgInput = addDialog.querySelector('#input-add-photos');
    addDialog.querySelector('#btn-add-photos').addEventListener('click', () => imgInput.click());
    const camInput = addDialog.querySelector('#input-add-camera');
    addDialog.querySelector('#btn-add-camera').addEventListener('click', () => camInput.click());

    const handleImages = async (input) => {
      const files = Array.from(input.files || []);
      input.value = '';
      if (files.length === 0) return;
      const pages = [];
      try {
        for (const f of files) {
          pages.push(await PdfEngine.createImagePageFromFile(f));
        }
        insertPages(pages, `Add ${pages.length} photo page${pages.length === 1 ? '' : 's'}`);
      } catch (err) {
        if (callbacks.onStatus) callbacks.onStatus(`Could not add photo: ${err.message}`, false);
      }
    };
    imgInput.addEventListener('change', () => handleImages(imgInput));
    camInput.addEventListener('change', () => handleImages(camInput));

    // Bookmark Dialog
    bookmarkDialog.querySelector('#btn-bm-save').addEventListener('click', () => {
      const page = Store.state.pages[bookmarkPageIndex];
      if (!page) return;
      const label = bookmarkDialog.querySelector('#bm-label-input').value.trim().slice(0, 24);
      Store.pushHistory(`Bookmark Page ${bookmarkPageIndex + 1}`);
      page.bookmark = { color: bookmarkColorChoice || Store.BOOKMARK_COLORS[0].hex, label };
      bookmarkDialog.close();
      if (pagesDialog.open) renderGrid();
      if (callbacks.onDocumentChanged) callbacks.onDocumentChanged('bookmark-updated');
      if (callbacks.onStatus) callbacks.onStatus(`Bookmarked Page ${bookmarkPageIndex + 1}.`, false);
    });
    bookmarkDialog.querySelector('#btn-bm-remove').addEventListener('click', () => {
      const page = Store.state.pages[bookmarkPageIndex];
      if (!page) return;
      Store.pushHistory(`Remove bookmark on Page ${bookmarkPageIndex + 1}`);
      page.bookmark = null;
      bookmarkDialog.close();
      if (pagesDialog.open) renderGrid();
      if (callbacks.onDocumentChanged) callbacks.onDocumentChanged('bookmark-updated');
      if (callbacks.onStatus) callbacks.onStatus(`Removed bookmark on Page ${bookmarkPageIndex + 1}.`, false);
    });
  }

  function open() {
    filterBookmarkedOnly = false;
    extractMode = false;
    selectedForExtract.clear();
    renderGrid();
    pagesDialog.showModal();
  }

  function openAddPages() {
    const pos = addDialog.querySelector('#add-position-select');
    pos.value = 'after';
    addDialog.showModal();
  }

  global.PageMarkPages = {
    init,
    open,
    openMoveDialog,
    openAddPages,
    openBookmarkDialog,
    executeMove,
    deletePageAt,
    rotatePageAt,
    duplicatePageAt
  };
})(typeof window !== 'undefined' ? window : globalThis);
