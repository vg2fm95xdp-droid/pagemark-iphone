/* PageMark — Local Word (.docx) & Google Docs (Rich Paste / .docx / .html / .txt) to PDF Converter */
(function (global) {
  'use strict';

  const PdfEngine = global.PageMarkPdfEngine;

  const PAGE_W = 612;
  const PAGE_H = 792;
  const MARGIN_X = 56;
  const MARGIN_TOP = 60;
  const MARGIN_BOTTOM = 58;
  const CONTENT_W = PAGE_W - MARGIN_X * 2;

  function sanitizeText(str) {
    if (PdfEngine && typeof PdfEngine.sanitizeWinAnsi === 'function') {
      return PdfEngine.sanitizeWinAnsi(str);
    }
    return String(str || '').replace(/[^\x09\x0A\x0D\x20-\x7E\xA0-\xFF]/g, ' ');
  }

  function wrapParagraph(text, font, size, maxW) {
    const clean = sanitizeText(text).replace(/\r\n/g, '\n');
    const out = [];
    for (const seg of clean.split('\n')) {
      const words = seg.split(/\s+/).filter(Boolean);
      if (words.length === 0) {
        out.push('');
        continue;
      }
      let cur = words[0];
      for (let i = 1; i < words.length; i += 1) {
        const cand = `${cur} ${words[i]}`;
        if (font.widthOfTextAtSize(cand, size) <= maxW) {
          cur = cand;
        } else {
          out.push(cur);
          cur = words[i];
        }
      }
      out.push(cur);
    }
    return out;
  }

  async function normalizeImageBytes(bytes, ext) {
    const lower = String(ext || '').toLowerCase();
    if (lower === 'jpg' || lower === 'jpeg') return { bytes, kind: 'jpg' };
    if (lower === 'png') return { bytes, kind: 'png' };
    // Fallback: decode via browser canvas into JPEG
    if (typeof document === 'undefined' || typeof Blob === 'undefined') return null;
    try {
      const blob = new Blob([bytes]);
      const url = URL.createObjectURL(blob);
      const img = await new Promise((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = reject;
        el.src = url;
      });
      URL.revokeObjectURL(url);
      const c = document.createElement('canvas');
      c.width = img.naturalWidth || 1;
      c.height = img.naturalHeight || 1;
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, c.width, c.height);
      ctx.drawImage(img, 0, 0);
      const dataUrl = c.toDataURL('image/jpeg', 0.88);
      return { bytes: PdfEngine.dataUrlToUint8Array(dataUrl), kind: 'jpg' };
    } catch {
      return null;
    }
  }

  /* ---- Render Structured Blocks into a Clean Multi-Page PDF ---- */
  async function blocksToPdfBytes(blocks, title) {
    const { PDFDocument, StandardFonts, rgb } = global.PDFLib;
    const doc = await PDFDocument.create();
    doc.setTitle(sanitizeText(title || 'Converted Document'));
    doc.setProducer('PageMark PDF Editor for iPhone');
    doc.setCreator('PageMark');

    const fonts = {
      regular: await doc.embedFont(StandardFonts.Helvetica),
      bold: await doc.embedFont(StandardFonts.HelveticaBold),
      italic: await doc.embedFont(StandardFonts.HelveticaOblique),
      boldItalic: await doc.embedFont(StandardFonts.HelveticaBoldOblique)
    };

    const ink = rgb(0.10, 0.12, 0.16);
    const muted = rgb(0.42, 0.46, 0.54);
    const ruleColor = rgb(0.84, 0.86, 0.89);
    const tableFill = rgb(0.95, 0.96, 0.97);

    const pages = [];
    let page = doc.addPage([PAGE_W, PAGE_H]);
    pages.push(page);
    let y = PAGE_H - MARGIN_TOP;

    const newPage = () => {
      page = doc.addPage([PAGE_W, PAGE_H]);
      pages.push(page);
      y = PAGE_H - MARGIN_TOP;
    };

    const ensureSpace = (needed) => {
      if (y - needed < MARGIN_BOTTOM) {
        newPage();
      }
    };

    const safeBlocks = blocks && blocks.length
      ? blocks
      : [{ type: 'paragraph', text: '(Empty document)' }];

    for (const block of safeBlocks) {
      if (block.type === 'page-break') {
        if (y < PAGE_H - MARGIN_TOP - 8) newPage();
        continue;
      }

      if (block.type === 'image' && block.bytes) {
        const norm = await normalizeImageBytes(block.bytes, block.ext);
        if (!norm) continue;
        try {
          const embedded = norm.kind === 'png'
            ? await doc.embedPng(norm.bytes)
            : await doc.embedJpg(norm.bytes);
          const dims = embedded.scale(1);
          const maxH = PAGE_H - MARGIN_TOP - MARGIN_BOTTOM - 24;
          const fit = Math.min(CONTENT_W / Math.max(1, dims.width), maxH / Math.max(1, dims.height), 1);
          const dw = dims.width * fit;
          const dh = dims.height * fit;
          ensureSpace(dh + 14);
          page.drawImage(embedded, {
            x: MARGIN_X + (CONTENT_W - dw) / 2,
            y: y - dh,
            width: dw,
            height: dh
          });
          y -= dh + 14;
        } catch (err) {
          console.warn('Skipped embedded image during doc conversion:', err);
        }
        continue;
      }

      if (block.type === 'table' && Array.isArray(block.rows) && block.rows.length > 0) {
        const maxCols = Math.max(1, ...block.rows.map((r) => r.length));
        const colW = CONTENT_W / maxCols;
        const cellPad = 6;
        const fontSize = 9.5;
        const lineH = 13;

        for (let rIdx = 0; rIdx < block.rows.length; rIdx += 1) {
          const row = block.rows[rIdx];
          const font = rIdx === 0 ? fonts.bold : fonts.regular;
          const wrappedCells = [];
          let maxLines = 1;
          for (let c = 0; c < maxCols; c += 1) {
            const lines = wrapParagraph(row[c] || '', font, fontSize, Math.max(24, colW - cellPad * 2));
            wrappedCells.push(lines);
            if (lines.length > maxLines) maxLines = lines.length;
          }
          const rowH = maxLines * lineH + cellPad * 2;
          ensureSpace(rowH + 4);
          if (rIdx === 0) {
            page.drawRectangle({
              x: MARGIN_X,
              y: y - rowH,
              width: CONTENT_W,
              height: rowH,
              color: tableFill
            });
          }
          for (let c = 0; c < maxCols; c += 1) {
            const cx = MARGIN_X + c * colW;
            page.drawRectangle({
              x: cx,
              y: y - rowH,
              width: colW,
              height: rowH,
              borderColor: ruleColor,
              borderWidth: 0.6
            });
            const lines = wrappedCells[c];
            lines.forEach((ln, li) => {
              page.drawText(ln, {
                x: cx + cellPad,
                y: y - cellPad - fontSize - li * lineH + 1,
                size: fontSize,
                font,
                color: ink
              });
            });
          }
          y -= rowH;
        }
        y -= 10;
        continue;
      }

      const txt = String(block.text || '').trim();
      if (!txt) {
        y -= 8;
        continue;
      }

      let size = 11;
      let font = fonts.regular;
      let spaceBefore = 0;
      let spaceAfter = 9;
      let indent = 0;
      let bulletPrefix = '';

      if (block.type === 'heading1') {
        size = 20;
        font = fonts.bold;
        spaceBefore = 8;
        spaceAfter = 10;
      } else if (block.type === 'heading2') {
        size = 15;
        font = fonts.bold;
        spaceBefore = 6;
        spaceAfter = 8;
      } else if (block.type === 'heading3') {
        size = 12.5;
        font = fonts.bold;
        spaceBefore = 4;
        spaceAfter = 6;
      } else if (block.type === 'list') {
        size = 11;
        font = block.bold ? fonts.bold : fonts.regular;
        indent = 16;
        bulletPrefix = block.orderedIndex ? `${block.orderedIndex}.` : '-';
        spaceAfter = 5;
      } else {
        size = 11;
        if (block.bold && block.italic) font = fonts.boldItalic;
        else if (block.bold) font = fonts.bold;
        else if (block.italic) font = fonts.italic;
      }

      const lineH = size * 1.42;
      const lines = wrapParagraph(txt, font, size, CONTENT_W - indent);
      y -= spaceBefore;

      for (let i = 0; i < lines.length; i += 1) {
        ensureSpace(lineH + 2);
        if (i === 0 && bulletPrefix) {
          page.drawText(bulletPrefix, {
            x: MARGIN_X + 2,
            y: y - size,
            size,
            font: fonts.bold,
            color: muted
          });
        }
        page.drawText(lines[i], {
          x: MARGIN_X + indent,
          y: y - size,
          size,
          font,
          color: ink
        });
        y -= lineH;
      }

      if (block.type === 'heading1') {
        page.drawLine({
          start: { x: MARGIN_X, y: y + 2 },
          end: { x: PAGE_W - MARGIN_X, y: y + 2 },
          color: ruleColor,
          thickness: 0.75
        });
      }
      y -= spaceAfter;
    }

    // Subtle page numbers when > 1 page
    if (pages.length > 1) {
      pages.forEach((p, idx) => {
        const footer = `${idx + 1} / ${pages.length}`;
        const fw = fonts.regular.widthOfTextAtSize(footer, 8.5);
        p.drawText(footer, {
          x: (PAGE_W - fw) / 2,
          y: 28,
          size: 8.5,
          font: fonts.regular,
          color: muted
        });
      });
    }

    return doc.save();
  }

  /* ---- Word (.docx) Parser using JSZip + DOMParser ---- */
  function parseXmlString(xmlStr) {
    const parser = new global.DOMParser();
    return parser.parseFromString(xmlStr, 'application/xml');
  }

  function localName(node) {
    return node.localName || (node.nodeName ? node.nodeName.split(':').pop() : '');
  }

  function childElements(node) {
    return Array.from(node.childNodes || []).filter((n) => n.nodeType === 1);
  }

  function findFirstChild(node, name) {
    return childElements(node).find((c) => localName(c) === name) || null;
  }

  function collectParagraphText(pNode) {
    let text = '';
    let hasBold = false;
    let hasItalic = false;
    let maxHalfPts = 0;
    let hasPageBreak = false;
    const embedIds = [];

    const walk = (node, runBold, runItalic) => {
      for (const child of childElements(node)) {
        const tag = localName(child);
        if (tag === 'r') {
          const rPr = findFirstChild(child, 'rPr');
          let b = runBold;
          let it = runItalic;
          if (rPr) {
            const bEl = findFirstChild(rPr, 'b');
            if (bEl && bEl.getAttribute('w:val') !== '0' && bEl.getAttribute('val') !== '0') b = true;
            const iEl = findFirstChild(rPr, 'i');
            if (iEl && iEl.getAttribute('w:val') !== '0' && iEl.getAttribute('val') !== '0') it = true;
            const szEl = findFirstChild(rPr, 'sz');
            if (szEl) {
              const v = parseInt(szEl.getAttribute('w:val') || szEl.getAttribute('val') || '0', 10);
              if (v > maxHalfPts) maxHalfPts = v;
            }
          }
          walk(child, b, it);
        } else if (tag === 't') {
          const val = child.textContent || '';
          if (val.trim()) {
            if (runBold) hasBold = true;
            if (runItalic) hasItalic = true;
          }
          text += val;
        } else if (tag === 'tab') {
          text += '    ';
        } else if (tag === 'br') {
          const brType = child.getAttribute('w:type') || child.getAttribute('type');
          if (brType === 'page') hasPageBreak = true;
          else text += '\n';
        } else if (tag === 'blip') {
          const rId = child.getAttribute('r:embed') || child.getAttribute('embed');
          if (rId) embedIds.push(rId);
        } else if (tag !== 'pPr' && tag !== 'rPr') {
          walk(child, runBold, runItalic);
        }
      }
    };
    walk(pNode, false, false);
    return { text, hasBold, hasItalic, maxHalfPts, hasPageBreak, embedIds };
  }

  async function convertDocxBytesToPdfBytes(arrayBuffer, fileName) {
    const zip = await global.JSZip.loadAsync(arrayBuffer);
    const docEntry = zip.file('word/document.xml');
    if (!docEntry) {
      throw new Error('This file is not a valid Word (.docx) document.');
    }

    // Parse image relationships
    const relMap = new Map();
    const relsEntry = zip.file('word/_rels/document.xml.rels');
    if (relsEntry) {
      const relsXml = parseXmlString(await relsEntry.async('string'));
      for (const rel of Array.from(relsXml.getElementsByTagName('*'))) {
        if (localName(rel) === 'Relationship') {
          const id = rel.getAttribute('Id');
          const target = rel.getAttribute('Target');
          if (id && target) relMap.set(id, target);
        }
      }
    }

    const docXml = parseXmlString(await docEntry.async('string'));
    const body = Array.from(docXml.getElementsByTagName('*')).find((el) => localName(el) === 'body');
    if (!body) {
      throw new Error('Could not read document body from .docx file.');
    }

    const blocks = [];

    for (const node of childElements(body)) {
      const tag = localName(node);
      if (tag === 'p') {
        const pPr = findFirstChild(node, 'pPr');
        let styleVal = '';
        let isList = false;
        let pageBreakBefore = false;
        if (pPr) {
          const ps = findFirstChild(pPr, 'pStyle');
          if (ps) styleVal = String(ps.getAttribute('w:val') || ps.getAttribute('val') || '');
          if (findFirstChild(pPr, 'numPr')) isList = true;
          if (findFirstChild(pPr, 'pageBreakBefore')) pageBreakBefore = true;
        }
        if (pageBreakBefore) blocks.push({ type: 'page-break' });

        const info = collectParagraphText(node);

        for (const rId of info.embedIds) {
          const target = relMap.get(rId);
          if (!target) continue;
          const cleanTarget = target.replace(/^\/+/, '').replace(/^\.\.\//, '');
          const zipPath = cleanTarget.startsWith('word/') ? cleanTarget : `word/${cleanTarget}`;
          const imgFile = zip.file(zipPath);
          if (imgFile) {
            const bytes = await imgFile.async('uint8array');
            const ext = zipPath.split('.').pop();
            blocks.push({ type: 'image', bytes, ext });
          }
        }

        const trimmed = info.text.trim();
        if (trimmed) {
          const sl = styleVal.toLowerCase();
          let type = 'paragraph';
          if (sl.includes('title') || sl === 'heading1' || sl === 'heading 1' || info.maxHalfPts >= 36) {
            type = 'heading1';
          } else if (sl === 'heading2' || sl === 'heading 2' || sl.includes('subtitle') || info.maxHalfPts >= 28) {
            type = 'heading2';
          } else if (sl === 'heading3' || sl === 'heading 3') {
            type = 'heading3';
          } else if (isList) {
            type = 'list';
          }
          blocks.push({
            type,
            text: trimmed,
            bold: info.hasBold,
            italic: info.hasItalic
          });
        }

        if (info.hasPageBreak) {
          blocks.push({ type: 'page-break' });
        }
      } else if (tag === 'tbl') {
        const rows = [];
        for (const tr of childElements(node)) {
          if (localName(tr) !== 'tr') continue;
          const cells = [];
          for (const tc of childElements(tr)) {
            if (localName(tc) !== 'tc') continue;
            const cellTexts = [];
            for (const p of childElements(tc)) {
              if (localName(p) === 'p') {
                const t = collectParagraphText(p).text.trim();
                if (t) cellTexts.push(t);
              }
            }
            cells.push(cellTexts.join('\n'));
          }
          if (cells.length) rows.push(cells);
        }
        if (rows.length) blocks.push({ type: 'table', rows });
      }
    }

    return blocksToPdfBytes(blocks, fileName);
  }

  /* ---- Google Docs Rich HTML / Plain Text to PDF ---- */
  function extractBlocksFromHtmlElement(root) {
    const blocks = [];

    const walk = (el) => {
      for (const child of Array.from(el.childNodes || [])) {
        if (child.nodeType === 3) {
          const t = (child.textContent || '').replace(/\s+/g, ' ').trim();
          if (t) blocks.push({ type: 'paragraph', text: t });
          continue;
        }
        if (child.nodeType !== 1) continue;
        const tag = child.tagName.toUpperCase();
        if (tag === 'STYLE' || tag === 'SCRIPT' || tag === 'META' || tag === 'LINK' || tag === 'TITLE') continue;

        if (tag === 'H1') {
          const t = (child.textContent || '').trim();
          if (t) blocks.push({ type: 'heading1', text: t });
        } else if (tag === 'H2') {
          const t = (child.textContent || '').trim();
          if (t) blocks.push({ type: 'heading2', text: t });
        } else if (tag === 'H3' || tag === 'H4') {
          const t = (child.textContent || '').trim();
          if (t) blocks.push({ type: 'heading3', text: t });
        } else if (tag === 'UL' || tag === 'OL') {
          let idx = 1;
          for (const li of Array.from(child.children)) {
            if (li.tagName.toUpperCase() !== 'LI') continue;
            const t = (li.textContent || '').replace(/\s+/g, ' ').trim();
            if (t) {
              blocks.push({
                type: 'list',
                text: t,
                orderedIndex: tag === 'OL' ? idx : null
              });
              idx += 1;
            }
          }
        } else if (tag === 'TABLE') {
          const rows = [];
          for (const tr of Array.from(child.querySelectorAll('tr'))) {
            const cells = Array.from(tr.children)
              .filter((c) => c.tagName === 'TD' || c.tagName === 'TH')
              .map((c) => (c.textContent || '').replace(/\s+/g, ' ').trim());
            if (cells.length) rows.push(cells);
          }
          if (rows.length) blocks.push({ type: 'table', rows });
        } else if (tag === 'HR') {
          blocks.push({ type: 'page-break' });
        } else if (tag === 'P' || tag === 'BLOCKQUOTE' || tag === 'PRE') {
          const t = (child.textContent || '').replace(/\s+/g, ' ').trim();
          if (t) {
            const isBold = !!child.querySelector('b, strong') && (child.querySelector('b, strong').textContent || '').trim() === t;
            const isItalic = !!child.querySelector('i, em') && (child.querySelector('i, em').textContent || '').trim() === t;
            blocks.push({ type: 'paragraph', text: t, bold: isBold, italic: isItalic });
          }
        } else {
          // Container element (DIV, SECTION, ARTICLE, SPAN, BODY)
          const hasBlockChild = Array.from(child.children).some((c) =>
            /^(DIV|P|H1|H2|H3|H4|UL|OL|TABLE|SECTION|ARTICLE|BLOCKQUOTE|HR)$/.test(c.tagName.toUpperCase())
          );
          if (hasBlockChild) {
            walk(child);
          } else {
            const t = (child.textContent || '').replace(/\s+/g, ' ').trim();
            if (t) blocks.push({ type: 'paragraph', text: t });
          }
        }
      }
    };

    walk(root);
    return blocks;
  }

  function extractBlocksFromPlainText(text) {
    const blocks = [];
    const lines = String(text || '').replace(/\r\n/g, '\n').split('\n');
    for (const raw of lines) {
      const line = raw.trim();
      if (!line) continue;
      if (/^([•●◦▪■\-*]\s+)/.test(line)) {
        blocks.push({ type: 'list', text: line.replace(/^([•●◦▪■\-*]\s+)/, '') });
      } else if (/^\d+[.)]\s+/.test(line)) {
        const m = /^(\d+)[.)]\s+(.*)$/.exec(line);
        blocks.push({ type: 'list', text: m[2], orderedIndex: parseInt(m[1], 10) });
      } else {
        blocks.push({ type: 'paragraph', text: line });
      }
    }
    return blocks;
  }

  async function convertHtmlStringToPdfBytes(htmlStr, title) {
    const parser = new global.DOMParser();
    const doc = parser.parseFromString(htmlStr, 'text/html');
    const blocks = extractBlocksFromHtmlElement(doc.body || doc.documentElement);
    return blocksToPdfBytes(blocks, title);
  }

  async function convertPlainTextToPdfBytes(text, title) {
    const blocks = extractBlocksFromPlainText(text);
    return blocksToPdfBytes(blocks, title);
  }

  async function convertElementToPdfBytes(el, title) {
    const hasHtml = el && el.children && el.children.length > 0;
    const blocks = hasHtml
      ? extractBlocksFromHtmlElement(el)
      : extractBlocksFromPlainText(el ? el.innerText || el.textContent : '');
    return blocksToPdfBytes(blocks, title);
  }

  function extractGoogleDocId(urlStr) {
    const m = /docs\.google\.com\/document\/(?:u\/\d+\/)?d\/([a-zA-Z0-9_-]{10,})/.exec(String(urlStr || '').trim());
    return m ? m[1] : null;
  }

  global.PageMarkDocImporter = {
    convertDocxBytesToPdfBytes,
    convertHtmlStringToPdfBytes,
    convertPlainTextToPdfBytes,
    convertElementToPdfBytes,
    blocksToPdfBytes,
    extractGoogleDocId
  };
})(typeof window !== 'undefined' ? window : globalThis);
