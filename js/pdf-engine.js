/* PageMark — PDF Rendering (PDF.js), Text Extraction, Search, & Flattened Export (pdf-lib) */
(function (global) {
  'use strict';

  const Store = global.PageMarkStore;
  const textCache = new Map();       // `${sourceDocId}:${sourcePageIndex}` -> structured lines
  const thumbCache = new Map();      // `${pageId}:${rotation}:${hash}` -> dataUrl

  function ensurePdfJsWorker() {
    if (global.pdfjsLib && global.pdfjsLib.GlobalWorkerOptions && !global.pdfjsLib.GlobalWorkerOptions.workerSrc) {
      global.pdfjsLib.GlobalWorkerOptions.workerSrc = './vendor/pdf.worker.min.js';
    }
  }

  function hexToRgbValues(hex) {
    const clean = String(hex || '#ffe44d').replace('#', '');
    const full = clean.length === 3
      ? clean.split('').map((c) => c + c).join('')
      : clean.padEnd(6, '0').slice(0, 6);
    const num = parseInt(full, 16);
    return {
      r: ((num >> 16) & 255) / 255,
      g: ((num >> 8) & 255) / 255,
      b: (num & 255) / 255
    };
  }

  function hexToPdfRgb(hex) {
    const { r, g, b } = hexToRgbValues(hex);
    return global.PDFLib.rgb(r, g, b);
  }

  function sanitizeWinAnsi(text) {
    // pdf-lib StandardFonts (Helvetica) only support WinAnsi encoding.
    // Replace common typographic glyphs cleanly and strip unsupported code points.
    const map = {
      '\u2018': "'", '\u2019': "'", '\u201C': '"', '\u201D': '"',
      '\u2013': '-', '\u2014': '--', '\u2026': '...', '\u2022': '*',
      '\u00A0': ' ', '\u2192': '->', '\u2190': '<-', '\u2713': '[x]',
      '\u2714': '[x]', '\u2717': '[ ]', '\u00D7': 'x', '\u20AC': 'EUR'
    };
    let out = '';
    for (const ch of String(text || '')) {
      if (map[ch] !== undefined) {
        out += map[ch];
        continue;
      }
      const code = ch.codePointAt(0);
      if (code === 10 || code === 13 || code === 9 || (code >= 32 && code <= 126) || (code >= 160 && code <= 255)) {
        out += ch;
      } else {
        out += ' ';
      }
    }
    return out;
  }

  function dataUrlToUint8Array(dataUrl) {
    const parts = String(dataUrl).split(',');
    const base64 = parts[1] || '';
    const binary = global.atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  }

  function dataUrlMime(dataUrl) {
    const match = /^data:([^;,]+)/.exec(String(dataUrl || ''));
    return match ? match[1].toLowerCase() : 'image/png';
  }

  function clearCaches() {
    textCache.clear();
    thumbCache.clear();
  }

  function invalidateThumb(pageId) {
    for (const key of thumbCache.keys()) {
      if (key.startsWith(`${pageId}:`)) thumbCache.delete(key);
    }
  }

  async function loadPdfSource(rawBytes, label) {
    ensurePdfJsWorker();
    if (!(rawBytes instanceof Uint8Array)) {
      rawBytes = new Uint8Array(rawBytes);
    }
    // CRITICAL: Keep pristine copy for pdf-lib; PDF.js detaches the buffer transferred to its worker.
    const preservedBytes = rawBytes.slice();
    const pdfjsBytes = rawBytes.slice();
    const sourceDocId = Store.makeId('src');

    const loadingTask = global.pdfjsLib.getDocument({
      data: pdfjsBytes,
      isEvalSupported: false,
      useSystemFonts: true
    });
    const pdfjsDoc = await loadingTask.promise;

    Store.state.sourceDocs.set(sourceDocId, {
      bytes: preservedBytes,
      pdfjsDoc,
      label: label || 'PDF',
      pdflibDocPromise: null
    });

    const newPages = [];
    for (let i = 0; i < pdfjsDoc.numPages; i += 1) {
      const page = await pdfjsDoc.getPage(i + 1);
      const vp = page.getViewport({ scale: 1 });
      newPages.push({
        id: Store.makeId('pg'),
        kind: 'pdf',
        sourceDocId,
        sourcePageIndex: i,
        assetId: null,
        widthPt: vp.width,
        heightPt: vp.height,
        rotation: 0,
        bookmark: null,
        annotations: []
      });
    }
    return { sourceDocId, pages: newPages, pageCount: pdfjsDoc.numPages };
  }

  function makePaperPage(kind, widthPt, heightPt) {
    return {
      id: Store.makeId('pg'),
      kind: kind || 'blank',
      sourceDocId: null,
      sourcePageIndex: null,
      assetId: null,
      widthPt: widthPt || 612,
      heightPt: heightPt || 792,
      rotation: 0,
      bookmark: null,
      annotations: []
    };
  }

  function readFileAsDataUrl(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(reader.error || new Error('Failed to read image'));
      reader.readAsDataURL(file);
    });
  }

  function loadImageElement(dataUrl) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('Could not decode image'));
      img.src = dataUrl;
    });
  }

  async function createImagePageFromFile(file, targetWidthPt, targetHeightPt) {
    const rawUrl = await readFileAsDataUrl(file);
    const img = await loadImageElement(rawUrl);
    // Normalize into compressed JPEG/PNG dataUrl capped at 2000px for crisp fast iPhone PDF export
    const maxDim = 2000;
    const scale = Math.min(1, maxDim / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
    const w = Math.max(1, Math.round((img.naturalWidth || 1) * scale));
    const h = Math.max(1, Math.round((img.naturalHeight || 1) * scale));
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(img, 0, 0, w, h);
    const isPng = file.type === 'image/png';
    const dataUrl = isPng ? c.toDataURL('image/png') : c.toDataURL('image/jpeg', 0.88);
    const assetId = Store.makeId('img');
    Store.state.assets.set(assetId, {
      dataUrl,
      mimeType: isPng ? 'image/png' : 'image/jpeg',
      width: w,
      height: h
    });
    const isLandscape = w > h;
    const pw = targetWidthPt || (isLandscape ? 792 : 612);
    const ph = targetHeightPt || (isLandscape ? 612 : 792);
    return {
      id: Store.makeId('pg'),
      kind: 'image',
      sourceDocId: null,
      sourcePageIndex: null,
      assetId,
      widthPt: pw,
      heightPt: ph,
      rotation: 0,
      bookmark: null,
      annotations: []
    };
  }

  function drawPaperPattern(ctx, kind, widthPx, heightPx, scale) {
    ctx.save();
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, widthPx, heightPx);

    const step = 24 * scale;
    const margin = 48 * scale;

    if (kind === 'lined') {
      ctx.strokeStyle = 'rgba(59, 130, 246, 0.22)';
      ctx.lineWidth = Math.max(1, 0.75 * scale);
      for (let y = margin + step; y < heightPx - margin * 0.5; y += step) {
        ctx.beginPath();
        ctx.moveTo(margin * 0.65, y);
        ctx.lineTo(widthPx - margin * 0.65, y);
        ctx.stroke();
      }
      ctx.strokeStyle = 'rgba(239, 68, 68, 0.26)';
      ctx.beginPath();
      ctx.moveTo(margin, margin * 0.5);
      ctx.lineTo(margin, heightPx - margin * 0.5);
      ctx.stroke();
    } else if (kind === 'grid') {
      ctx.strokeStyle = 'rgba(100, 116, 139, 0.18)';
      ctx.lineWidth = Math.max(1, 0.6 * scale);
      for (let x = step; x < widthPx; x += step) {
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, heightPx);
        ctx.stroke();
      }
      for (let y = step; y < heightPx; y += step) {
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(widthPx, y);
        ctx.stroke();
      }
    } else if (kind === 'dotted') {
      ctx.fillStyle = 'rgba(100, 116, 139, 0.36)';
      const dotR = Math.max(1, 1.3 * scale);
      for (let x = step; x < widthPx - step * 0.5; x += step) {
        for (let y = step; y < heightPx - step * 0.5; y += step) {
          ctx.beginPath();
          ctx.arc(x, y, dotR, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
    ctx.restore();
  }

  async function renderPageToCanvas(pageRecord, canvas, textLayerEl, scale, dpr) {
    const eff = Store.getEffectiveSize(pageRecord);
    const ratio = dpr || Math.min(global.devicePixelRatio || 1, 2.5);
    const cssW = Math.max(1, Math.round(eff.widthPt * scale));
    const cssH = Math.max(1, Math.round(eff.heightPt * scale));
    canvas.width = Math.max(1, Math.round(cssW * ratio));
    canvas.height = Math.max(1, Math.round(cssH * ratio));
    canvas.style.width = `${cssW}px`;
    canvas.style.height = `${cssH}px`;

    const ctx = canvas.getContext('2d');
    ctx.save();
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.restore();

    if (textLayerEl) {
      textLayerEl.innerHTML = '';
      textLayerEl.style.width = `${cssW}px`;
      textLayerEl.style.height = `${cssH}px`;
      textLayerEl.style.setProperty('--scale-factor', String(scale));
    }

    if (pageRecord.kind === 'pdf') {
      const src = Store.state.sourceDocs.get(pageRecord.sourceDocId);
      if (!src) return { width: cssW, height: cssH };
      const pdfPage = await src.pdfjsDoc.getPage(pageRecord.sourcePageIndex + 1);
      const totalRotation = (pdfPage.rotate + (pageRecord.rotation || 0)) % 360;
      const renderViewport = pdfPage.getViewport({ scale: scale * ratio, rotation: totalRotation });
      if (canvas.width !== Math.round(renderViewport.width) || canvas.height !== Math.round(renderViewport.height)) {
        canvas.width = Math.round(renderViewport.width);
        canvas.height = Math.round(renderViewport.height);
      }
      await pdfPage.render({
        canvasContext: ctx,
        viewport: renderViewport
      }).promise;

      if (textLayerEl) {
        const cssViewport = pdfPage.getViewport({ scale, rotation: totalRotation });
        try {
          const textContent = await pdfPage.getTextContent();
          const task = global.pdfjsLib.renderTextLayer({
            textContentSource: textContent,
            container: textLayerEl,
            viewport: cssViewport,
            textDivs: []
          });
          await task.promise;
        } catch (err) {
          console.warn('Text layer render skipped:', err);
        }
      }
      return { width: cssW, height: cssH };
    }

    if (pageRecord.kind === 'image') {
      const asset = Store.state.assets.get(pageRecord.assetId);
      if (asset) {
        const img = await loadImageElement(asset.dataUrl);
        const pad = 20 * scale * ratio;
        const availW = Math.max(10, canvas.width - pad * 2);
        const availH = Math.max(10, canvas.height - pad * 2);
        const fit = Math.min(availW / img.naturalWidth, availH / img.naturalHeight);
        const dw = img.naturalWidth * fit;
        const dh = img.naturalHeight * fit;
        const dx = (canvas.width - dw) / 2;
        const dy = (canvas.height - dh) / 2;
        ctx.save();
        ctx.translate(canvas.width / 2, canvas.height / 2);
        ctx.rotate(((pageRecord.rotation || 0) * Math.PI) / 180);
        if ((pageRecord.rotation || 0) % 180 !== 0) {
          const rFit = Math.min(availW / img.naturalHeight, availH / img.naturalWidth);
          const rdw = img.naturalWidth * rFit;
          const rdh = img.naturalHeight * rFit;
          ctx.drawImage(img, -rdw / 2, -rdh / 2, rdw, rdh);
        } else {
          ctx.drawImage(img, dx - canvas.width / 2, dy - canvas.height / 2, dw, dh);
        }
        ctx.restore();
      }
      return { width: cssW, height: cssH };
    }

    drawPaperPattern(ctx, pageRecord.kind, canvas.width, canvas.height, scale * ratio);
    return { width: cssW, height: cssH };
  }

  function annotationsDigest(pageRecord) {
    const ann = pageRecord.annotations || [];
    if (ann.length === 0) return '0';
    return `${ann.length}_${ann.map((a) => `${a.id}:${a.type}:${a.x || 0}:${a.y || 0}:${a.color || ''}`).join('|')}`;
  }

  async function renderCompositeCanvas(pageRecord, maxWidthPx, includeAnnotations) {
    const eff = Store.getEffectiveSize(pageRecord);
    const scale = maxWidthPx / Math.max(1, eff.widthPt);
    const canvas = document.createElement('canvas');
    await renderPageToCanvas(pageRecord, canvas, null, scale, 1);

    if (includeAnnotations && global.PageMarkAnnotations && pageRecord.annotations && pageRecord.annotations.length > 0) {
      const ctx = canvas.getContext('2d');
      await global.PageMarkAnnotations.drawAnnotationsToCanvas(ctx, pageRecord, canvas.width, canvas.height);
    }
    return canvas;
  }

  async function renderThumbnailDataUrl(pageRecord, maxWidthPx) {
    const key = `${pageRecord.id}:${pageRecord.rotation || 0}:${annotationsDigest(pageRecord)}:${maxWidthPx}`;
    if (thumbCache.has(key)) return thumbCache.get(key);
    const canvas = await renderCompositeCanvas(pageRecord, maxWidthPx || 220, true);
    const url = canvas.toDataURL('image/jpeg', 0.8);
    if (thumbCache.size > 120) {
      const firstKey = thumbCache.keys().next().value;
      thumbCache.delete(firstKey);
    }
    thumbCache.set(key, url);
    return url;
  }

  /* ---- Structured Text Extraction & Search ---- */
  function buildLinesFromTextItems(items, pageHeight) {
    const raw = [];
    for (const it of items) {
      if (!it.str) continue;
      const tr = it.transform || [12, 0, 0, 12, 0, 0];
      const fontSize = Math.max(6, Math.hypot(tr[0], tr[1]) || Math.abs(tr[3]) || 12);
      const x = tr[4];
      const y = pageHeight ? pageHeight - tr[5] : -tr[5];
      const w = it.width || 0;
      if (it.str.trim() === '' && !it.hasEOL) continue;
      raw.push({ str: it.str, x, y, w, fontSize, hasEOL: !!it.hasEOL });
    }
    raw.sort((a, b) => {
      const tol = Math.min(a.fontSize, b.fontSize) * 0.45;
      if (Math.abs(a.y - b.y) > tol) return a.y - b.y;
      return a.x - b.x;
    });

    const lines = [];
    let currentLine = null;
    for (const tok of raw) {
      if (!currentLine) {
        currentLine = { y: tok.y, maxFont: tok.fontSize, items: [tok] };
        continue;
      }
      const tol = Math.max(currentLine.maxFont, tok.fontSize) * 0.45;
      if (Math.abs(tok.y - currentLine.y) <= tol) {
        currentLine.items.push(tok);
        currentLine.maxFont = Math.max(currentLine.maxFont, tok.fontSize);
      } else {
        lines.push(currentLine);
        currentLine = { y: tok.y, maxFont: tok.fontSize, items: [tok] };
      }
    }
    if (currentLine) lines.push(currentLine);

    return lines.map((line) => {
      line.items.sort((a, b) => a.x - b.x);
      let text = '';
      let prevEnd = null;
      for (const it of line.items) {
        if (prevEnd !== null) {
          const gap = it.x - prevEnd;
          if (gap > it.fontSize * 0.18 && !text.endsWith(' ') && !it.str.startsWith(' ')) {
            text += ' ';
          }
        }
        text += it.str;
        prevEnd = it.x + it.w;
      }
      return {
        text: text.replace(/\s+/g, ' ').trim(),
        y: line.y,
        fontSize: line.maxFont
      };
    }).filter((l) => l.text.length > 0);
  }

  function groupLinesIntoBlocks(lines) {
    if (lines.length === 0) return [];
    const sizes = lines.map((l) => l.fontSize).sort((a, b) => a - b);
    const medianSize = sizes[Math.floor(sizes.length / 2)] || 12;

    const blocks = [];
    let para = [];
    let prevY = null;
    let prevSize = medianSize;

    const flushPara = () => {
      if (para.length === 0) return;
      blocks.push({ type: 'paragraph', text: para.join(' ') });
      para = [];
    };

    for (const line of lines) {
      const text = line.text;
      const isBullet = /^([•●◦▪■\-*]\s+|\d+[.)]\s+)/.test(text);
      const isHeading = line.fontSize >= medianSize * 1.28 && text.length <= 120;
      const isSubHeading = !isHeading && line.fontSize >= medianSize * 1.12 && text.length <= 90;
      const gap = prevY !== null ? line.y - prevY : 0;
      const bigGap = prevY !== null && gap > Math.max(prevSize, line.fontSize) * 1.65;

      if (isHeading) {
        flushPara();
        blocks.push({ type: 'heading1', text });
      } else if (isSubHeading && (bigGap || para.length === 0)) {
        flushPara();
        blocks.push({ type: 'heading2', text });
      } else if (isBullet) {
        flushPara();
        blocks.push({ type: 'list', text: text.replace(/^([•●◦▪■\-*]\s+)/, '') });
      } else {
        if (bigGap) flushPara();
        para.push(text);
      }
      prevY = line.y;
      prevSize = line.fontSize;
    }
    flushPara();
    return blocks;
  }

  async function extractPageStructured(pageRecord) {
    let lines = [];
    if (pageRecord.kind === 'pdf') {
      const cacheKey = `${pageRecord.sourceDocId}:${pageRecord.sourcePageIndex}`;
      if (textCache.has(cacheKey)) {
        lines = textCache.get(cacheKey);
      } else {
        const src = Store.state.sourceDocs.get(pageRecord.sourceDocId);
        if (src) {
          const pdfPage = await src.pdfjsDoc.getPage(pageRecord.sourcePageIndex + 1);
          const vp = pdfPage.getViewport({ scale: 1 });
          const content = await pdfPage.getTextContent();
          lines = buildLinesFromTextItems(content.items || [], vp.height);
          textCache.set(cacheKey, lines);
        }
      }
    }

    const blocks = groupLinesIntoBlocks(lines);
    const noteAnnotations = (pageRecord.annotations || []).filter((a) => a.type === 'text' && a.text && a.text.trim());
    for (const note of noteAnnotations) {
      blocks.push({ type: 'note', text: `Note: ${note.text.trim()}` });
    }
    const plainText = blocks.map((b) => (b.type === 'list' ? `• ${b.text}` : b.text)).join('\n\n');
    return {
      blocks,
      plainText,
      charCount: plainText.replace(/\s+/g, '').length
    };
  }

  async function searchDocument(query) {
    const q = String(query || '').trim().toLowerCase();
    if (!q) return [];
    const results = [];
    for (let i = 0; i < Store.state.pages.length; i += 1) {
      const page = Store.state.pages[i];
      const info = await extractPageStructured(page);
      const lower = info.plainText.toLowerCase();
      let idx = lower.indexOf(q);
      if (idx === -1) continue;
      let count = 0;
      let pos = 0;
      while ((pos = lower.indexOf(q, pos)) !== -1) {
        count += 1;
        pos += q.length;
      }
      const start = Math.max(0, idx - 32);
      const end = Math.min(info.plainText.length, idx + q.length + 52);
      const snippet = (start > 0 ? '…' : '')
        + info.plainText.slice(start, end).replace(/\s+/g, ' ')
        + (end < info.plainText.length ? '…' : '');
      results.push({ pageIndex: i, pageNumber: i + 1, count, snippet });
    }
    return results;
  }

  /* ---- PDF Export / Flattening (pdf-lib) ---- */
  function pointsToSvgPath(points, W, H) {
    if (!points || points.length === 0) return '';
    const coords = points.map((p) => ({
      x: +(p.x * W).toFixed(2),
      y: +(p.y * H).toFixed(2)
    }));
    if (coords.length === 1) {
      const p = coords[0];
      return `M ${p.x} ${p.y} L ${(p.x + 0.5).toFixed(2)} ${p.y}`;
    }
    let d = `M ${coords[0].x} ${coords[0].y}`;
    for (let i = 1; i < coords.length - 1; i += 1) {
      const midX = ((coords[i].x + coords[i + 1].x) / 2).toFixed(2);
      const midY = ((coords[i].y + coords[i + 1].y) / 2).toFixed(2);
      d += ` Q ${coords[i].x} ${coords[i].y} ${midX} ${midY}`;
    }
    const last = coords[coords.length - 1];
    d += ` L ${last.x} ${last.y}`;
    return d;
  }

  function wrapLines(text, font, fontSize, maxWidth) {
    const paragraphs = sanitizeWinAnsi(text).split(/\r?\n/);
    const lines = [];
    for (const para of paragraphs) {
      const words = para.split(/\s+/).filter(Boolean);
      if (words.length === 0) {
        lines.push('');
        continue;
      }
      let cur = words[0];
      for (let i = 1; i < words.length; i += 1) {
        const candidate = `${cur} ${words[i]}`;
        if (font.widthOfTextAtSize(candidate, fontSize) <= maxWidth) {
          cur = candidate;
        } else {
          lines.push(cur);
          cur = words[i];
        }
      }
      lines.push(cur);
    }
    return lines;
  }

  async function drawAnnotationsToPdfPage(outDoc, pdfPage, pageRecord, W, H, fonts, imgCache) {
    const { LineCapStyle, rgb, degrees } = global.PDFLib;
    const annotations = pageRecord.annotations || [];
    if (annotations.length === 0) return;

    // Note: pdf-lib drawSvgPath uses top-left origin relative to the (x, y) passed,
    // which we set to (0, H) so SVG y goes downward just like the browser canvas!
    for (const a of annotations) {
      try {
        if (a.type === 'highlight-rect') {
          pdfPage.drawRectangle({
            x: a.x * W,
            y: H - (a.y + a.h) * H,
            width: Math.max(1, a.w * W),
            height: Math.max(1, a.h * H),
            color: hexToPdfRgb(a.color),
            opacity: typeof a.opacity === 'number' ? a.opacity : 0.35
          });
        } else if (a.type === 'highlighter') {
          const d = pointsToSvgPath(a.points, W, H);
          if (!d) continue;
          const strokeW = Math.max(4, (a.widthNorm || 0.028) * W);
          pdfPage.drawSvgPath(d, {
            x: 0,
            y: H,
            borderColor: hexToPdfRgb(a.color),
            borderWidth: strokeW,
            borderOpacity: typeof a.opacity === 'number' ? a.opacity : 0.34,
            borderLineCap: LineCapStyle.Round
          });
        } else if (a.type === 'pen') {
          const d = pointsToSvgPath(a.points, W, H);
          if (!d) continue;
          const strokeW = Math.max(1, (a.widthNorm || 0.0045) * W);
          pdfPage.drawSvgPath(d, {
            x: 0,
            y: H,
            borderColor: hexToPdfRgb(a.color),
            borderWidth: strokeW,
            borderOpacity: 1,
            borderLineCap: LineCapStyle.Round
          });
        } else if (a.type === 'shape') {
          const color = hexToPdfRgb(a.color);
          const strokeW = Math.max(1, (a.widthNorm || 0.0045) * W);
          const x1 = a.x1 * W;
          const y1 = H - a.y1 * H;
          const x2 = a.x2 * W;
          const y2 = H - a.y2 * H;

          if (a.shape === 'rect') {
            pdfPage.drawRectangle({
              x: Math.min(x1, x2),
              y: Math.min(y1, y2),
              width: Math.max(1, Math.abs(x2 - x1)),
              height: Math.max(1, Math.abs(y2 - y1)),
              borderColor: color,
              borderWidth: strokeW
            });
          } else if (a.shape === 'ellipse') {
            pdfPage.drawEllipse({
              x: (x1 + x2) / 2,
              y: (y1 + y2) / 2,
              xScale: Math.max(1, Math.abs(x2 - x1) / 2),
              yScale: Math.max(1, Math.abs(y2 - y1) / 2),
              borderColor: color,
              borderWidth: strokeW
            });
          } else if (a.shape === 'underline' || a.shape === 'strike') {
            pdfPage.drawLine({
              start: { x: x1, y: y1 },
              end: { x: x2, y: y1 },
              color,
              thickness: strokeW
            });
          } else if (a.shape === 'arrow') {
            pdfPage.drawLine({
              start: { x: x1, y: y1 },
              end: { x: x2, y: y2 },
              color,
              thickness: strokeW
            });
            const angle = Math.atan2(y2 - y1, x2 - x1);
            const headLen = Math.max(10, strokeW * 4);
            for (const delta of [Math.PI / 6, -Math.PI / 6]) {
              pdfPage.drawLine({
                start: { x: x2, y: y2 },
                end: {
                  x: x2 - headLen * Math.cos(angle + delta),
                  y: y2 - headLen * Math.sin(angle + delta)
                },
                color,
                thickness: strokeW
              });
            }
          }
        } else if (a.type === 'text') {
          const boxX = a.x * W;
          const boxW = Math.max(36, (a.w || 0.34) * W);
          const fontSize = Math.max(8, (a.fontSizeNorm || 0.026) * W);
          const pad = fontSize * 0.42;
          const lines = wrapLines(a.text || '', fonts.regular, fontSize, Math.max(16, boxW - pad * 2));
          const lineHeight = fontSize * 1.25;
          const boxH = Math.max(lineHeight + pad * 2, lines.length * lineHeight + pad * 2);
          const boxY = H - a.y * H - boxH;
          if (a.bgColor) {
            pdfPage.drawRectangle({
              x: boxX,
              y: boxY,
              width: boxW,
              height: boxH,
              color: hexToPdfRgb(a.bgColor),
              opacity: 0.92,
              borderColor: rgb(0.8, 0.8, 0.82),
              borderWidth: 0.6
            });
          }
          let ty = boxY + boxH - pad - fontSize * 0.85;
          for (const line of lines) {
            pdfPage.drawText(line, {
              x: boxX + pad,
              y: ty,
              size: fontSize,
              font: fonts.regular,
              color: hexToPdfRgb(a.color || '#111827')
            });
            ty -= lineHeight;
          }
        } else if (a.type === 'signature') {
          const asset = Store.state.assets.get(a.assetId);
          if (!asset) continue;
          let embedded = imgCache.get(a.assetId);
          if (!embedded) {
            const bytes = dataUrlToUint8Array(asset.dataUrl);
            const mime = dataUrlMime(asset.dataUrl);
            embedded = mime.includes('jpeg') || mime.includes('jpg')
              ? await outDoc.embedJpg(bytes)
              : await outDoc.embedPng(bytes);
            imgCache.set(a.assetId, embedded);
          }
          pdfPage.drawImage(embedded, {
            x: a.x * W,
            y: H - (a.y + a.h) * H,
            width: Math.max(8, a.w * W),
            height: Math.max(8, a.h * H)
          });
        } else if (a.type === 'stamp') {
          const bx = a.x * W;
          const bw = Math.max(48, a.w * W);
          const bh = Math.max(24, a.h * H);
          const by = H - (a.y + a.h) * H;
          const color = hexToPdfRgb(a.color || '#dc2626');
          pdfPage.drawRectangle({
            x: bx,
            y: by,
            width: bw,
            height: bh,
            color: rgb(1, 1, 1),
            opacity: 0.88,
            borderColor: color,
            borderWidth: 2
          });
          const label = sanitizeWinAnsi((a.label || 'APPROVED').toUpperCase());
          const sub = sanitizeWinAnsi(a.sublabel || '');
          const labelSize = Math.max(8, Math.min(bh * (sub ? 0.40 : 0.48), (bw * 0.86) / Math.max(1, label.length * 0.6)));
          const lw = fonts.bold.widthOfTextAtSize(label, labelSize);
          pdfPage.drawText(label, {
            x: bx + (bw - lw) / 2,
            y: sub ? by + bh * 0.46 : by + (bh - labelSize * 0.72) / 2,
            size: labelSize,
            font: fonts.bold,
            color,
            rotate: degrees(0)
          });
          if (sub) {
            const subSize = Math.max(6, labelSize * 0.56);
            const sw = fonts.regular.widthOfTextAtSize(sub, subSize);
            pdfPage.drawText(sub, {
              x: bx + (bw - sw) / 2,
              y: by + bh * 0.16,
              size: subSize,
              font: fonts.regular,
              color
            });
          }
        }
      } catch (err) {
        console.warn('Skipped annotation during PDF export:', a.type, err);
      }
    }
  }

  function drawPaperLinesToPdfPage(pdfPage, kind, W, H) {
    const { rgb } = global.PDFLib;
    const step = 24;
    const margin = 48;
    if (kind === 'lined') {
      for (let y = H - margin - step; y > margin * 0.5; y -= step) {
        pdfPage.drawLine({
          start: { x: margin * 0.65, y },
          end: { x: W - margin * 0.65, y },
          color: rgb(0.23, 0.51, 0.96),
          opacity: 0.22,
          thickness: 0.75
        });
      }
      pdfPage.drawLine({
        start: { x: margin, y: margin * 0.5 },
        end: { x: margin, y: H - margin * 0.5 },
        color: rgb(0.94, 0.27, 0.27),
        opacity: 0.28,
        thickness: 0.85
      });
    } else if (kind === 'grid') {
      for (let x = step; x < W; x += step) {
        pdfPage.drawLine({
          start: { x, y: 0 },
          end: { x, y: H },
          color: rgb(0.39, 0.45, 0.55),
          opacity: 0.18,
          thickness: 0.55
        });
      }
      for (let y = step; y < H; y += step) {
        pdfPage.drawLine({
          start: { x: 0, y },
          end: { x: W, y },
          color: rgb(0.39, 0.45, 0.55),
          opacity: 0.18,
          thickness: 0.55
        });
      }
    } else if (kind === 'dotted') {
      for (let x = step; x < W - step * 0.5; x += step) {
        for (let y = step; y < H - step * 0.5; y += step) {
          pdfPage.drawCircle({
            x,
            y,
            size: 1.15,
            color: rgb(0.39, 0.45, 0.55),
            opacity: 0.36
          });
        }
      }
    }
  }

  async function getLoadedPdfLibDoc(src) {
    if (!src.pdflibDocPromise) {
      src.pdflibDocPromise = global.PDFLib.PDFDocument.load(src.bytes, { ignoreEncryption: true });
    }
    return src.pdflibDocPromise;
  }

  async function exportPdfBytes(pageSubset, options) {
    const opts = Object.assign({ flattenAnnotations: true }, options || {});
    const { PDFDocument, StandardFonts, degrees } = global.PDFLib;
    const outDoc = await PDFDocument.create();
    outDoc.setProducer('PageMark PDF Editor for iPhone');
    outDoc.setCreator('PageMark');
    outDoc.setTitle(Store.sanitizeBaseName(Store.state.docName));

    const fonts = {
      regular: await outDoc.embedFont(StandardFonts.Helvetica),
      bold: await outDoc.embedFont(StandardFonts.HelveticaBold)
    };
    const imgCache = new Map();

    const pagesToExport = pageSubset && pageSubset.length ? pageSubset : Store.state.pages;

    for (const pageRecord of pagesToExport) {
      const eff = Store.getEffectiveSize(pageRecord);
      const userRot = ((pageRecord.rotation || 0) % 360 + 360) % 360;
      let targetPage;
      let targetW = eff.widthPt;
      let targetH = eff.heightPt;

      if (pageRecord.kind === 'pdf') {
        const src = Store.state.sourceDocs.get(pageRecord.sourceDocId);
        if (!src) continue;
        const srcPdfDoc = await getLoadedPdfLibDoc(src);
        const srcPage = srcPdfDoc.getPage(pageRecord.sourcePageIndex);
        const srcRot = ((srcPage.getRotation().angle || 0) % 360 + 360) % 360;
        const hasAnnotations = opts.flattenAnnotations && (pageRecord.annotations || []).length > 0;
        const crop = srcPage.getCropBox ? srcPage.getCropBox() : null;
        const nonZeroOrigin = crop && (Math.abs(crop.x) > 0.5 || Math.abs(crop.y) > 0.5);

        if (userRot === 0 && srcRot === 0 && !nonZeroOrigin) {
          const [copied] = await outDoc.copyPages(srcPdfDoc, [pageRecord.sourcePageIndex]);
          targetPage = outDoc.addPage(copied);
          const sz = targetPage.getSize();
          targetW = sz.width;
          targetH = sz.height;
        } else if (!hasAnnotations && !nonZeroOrigin) {
          const [copied] = await outDoc.copyPages(srcPdfDoc, [pageRecord.sourcePageIndex]);
          copied.setRotation(degrees((srcRot + userRot) % 360));
          targetPage = outDoc.addPage(copied);
        } else {
          // Draw rotated/cropped source page upright onto a clean page so vector text stays crisp
          // and visual (0..1) annotations land at the exact same pixel positions!
          const embedded = await outDoc.embedPage(srcPage);
          const totalRot = (srcRot + userRot) % 360;
          const ew = embedded.width;
          const eh = embedded.height;
          targetW = totalRot === 90 || totalRot === 270 ? eh : ew;
          targetH = totalRot === 90 || totalRot === 270 ? ew : eh;
          targetPage = outDoc.addPage([targetW, targetH]);
          if (totalRot === 0) {
            targetPage.drawPage(embedded, { x: 0, y: 0, width: ew, height: eh });
          } else if (totalRot === 90) {
            // 90° clockwise = -90° in PDF CCW coordinates
            targetPage.drawPage(embedded, { x: 0, y: targetH, width: ew, height: eh, rotate: degrees(-90) });
          } else if (totalRot === 180) {
            targetPage.drawPage(embedded, { x: targetW, y: targetH, width: ew, height: eh, rotate: degrees(180) });
          } else if (totalRot === 270) {
            // 270° clockwise = +90° in PDF CCW coordinates
            targetPage.drawPage(embedded, { x: targetW, y: 0, width: ew, height: eh, rotate: degrees(90) });
          }
        }
      } else if (pageRecord.kind === 'image') {
        targetPage = outDoc.addPage([targetW, targetH]);
        const asset = Store.state.assets.get(pageRecord.assetId);
        if (asset) {
          const bytes = dataUrlToUint8Array(asset.dataUrl);
          const mime = dataUrlMime(asset.dataUrl);
          const embedded = mime.includes('jpeg') || mime.includes('jpg')
            ? await outDoc.embedJpg(bytes)
            : await outDoc.embedPng(bytes);
          const pad = 20;
          const availW = targetW - pad * 2;
          const availH = targetH - pad * 2;
          const dims = embedded.scale(1);
          const swapped = userRot === 90 || userRot === 270;
          const fit = swapped
            ? Math.min(availW / dims.height, availH / dims.width)
            : Math.min(availW / dims.width, availH / dims.height);
          const dw = dims.width * fit;
          const dh = dims.height * fit;
          if (userRot === 0) {
            targetPage.drawImage(embedded, {
              x: (targetW - dw) / 2,
              y: (targetH - dh) / 2,
              width: dw,
              height: dh
            });
          } else if (userRot === 90) {
            targetPage.drawImage(embedded, {
              x: (targetW - dh) / 2,
              y: (targetH + dw) / 2,
              width: dw,
              height: dh,
              rotate: degrees(-90)
            });
          } else if (userRot === 180) {
            targetPage.drawImage(embedded, {
              x: (targetW + dw) / 2,
              y: (targetH + dh) / 2,
              width: dw,
              height: dh,
              rotate: degrees(180)
            });
          } else if (userRot === 270) {
            targetPage.drawImage(embedded, {
              x: (targetW + dh) / 2,
              y: (targetH - dw) / 2,
              width: dw,
              height: dh,
              rotate: degrees(90)
            });
          }
        }
      } else {
        targetPage = outDoc.addPage([targetW, targetH]);
        drawPaperLinesToPdfPage(targetPage, pageRecord.kind, targetW, targetH);
      }

      if (opts.flattenAnnotations && targetPage) {
        await drawAnnotationsToPdfPage(outDoc, targetPage, pageRecord, targetW, targetH, fonts, imgCache);
      }
    }

    return outDoc.save();
  }

  global.PageMarkPdfEngine = {
    ensurePdfJsWorker,
    clearCaches,
    invalidateThumb,
    loadPdfSource,
    makePaperPage,
    createImagePageFromFile,
    renderPageToCanvas,
    renderCompositeCanvas,
    renderThumbnailDataUrl,
    extractPageStructured,
    searchDocument,
    exportPdfBytes,
    hexToRgbValues,
    sanitizeWinAnsi,
    dataUrlToUint8Array
  };
})(typeof window !== 'undefined' ? window : globalThis);
