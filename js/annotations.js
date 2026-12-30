/* PageMark — Interactive Annotations Overlay (Highlighter, Pen, Shapes, Eraser, Text, Signatures, Stamps) */
(function (global) {
  'use strict';

  const Store = global.PageMarkStore;
  const PdfEngine = global.PageMarkPdfEngine;

  let uiRefs = null; // { drawCanvas, highlightCanvas, objectLayer, pageStage, textLayer, selectionBar, onChange, onRequestTextEdit }
  let activeDraft = null;
  let activePointerId = null;
  let isErasing = false;
  let erasedAny = false;
  let dragState = null;
  const imgElementCache = new Map();

  function clamp01(v) {
    return Math.max(0, Math.min(1, v));
  }

  function hexToRgba(hex, alpha) {
    const { r, g, b } = PdfEngine.hexToRgbValues(hex);
    return `rgba(${Math.round(r * 255)}, ${Math.round(g * 255)}, ${Math.round(b * 255)}, ${alpha})`;
  }

  function getCachedImage(assetId, dataUrl) {
    const existing = imgElementCache.get(assetId);
    if (existing && existing.src === dataUrl && existing.complete) return existing;
    return null;
  }

  function loadImgPromise(assetId, dataUrl) {
    const cached = getCachedImage(assetId, dataUrl);
    if (cached) return Promise.resolve(cached);
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => {
        imgElementCache.set(assetId, img);
        resolve(img);
      };
      img.onerror = reject;
      img.src = dataUrl;
    });
  }

  function strokeSmoothPath(ctx, points, W, H, color, widthPx, alpha) {
    if (!points || points.length === 0) return;
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = widthPx;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    if (alpha !== undefined) ctx.globalAlpha = alpha;
    ctx.beginPath();
    if (points.length === 1) {
      ctx.moveTo(points[0].x * W, points[0].y * H);
      ctx.lineTo(points[0].x * W + 0.5, points[0].y * H);
    } else {
      ctx.moveTo(points[0].x * W, points[0].y * H);
      for (let i = 1; i < points.length - 1; i += 1) {
        const mx = ((points[i].x + points[i + 1].x) / 2) * W;
        const my = ((points[i].y + points[i + 1].y) / 2) * H;
        ctx.quadraticCurveTo(points[i].x * W, points[i].y * H, mx, my);
      }
      const last = points[points.length - 1];
      ctx.lineTo(last.x * W, last.y * H);
    }
    ctx.stroke();
    ctx.restore();
  }

  function drawShape(ctx, a, W, H) {
    const x1 = a.x1 * W;
    const y1 = a.y1 * H;
    const x2 = a.x2 * W;
    const y2 = a.y2 * H;
    const lineW = Math.max(1.5, (a.widthNorm || 0.0045) * W);
    ctx.save();
    ctx.strokeStyle = a.color || '#dc2626';
    ctx.lineWidth = lineW;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    if (a.shape === 'rect') {
      ctx.strokeRect(Math.min(x1, x2), Math.min(y1, y2), Math.abs(x2 - x1), Math.abs(y2 - y1));
    } else if (a.shape === 'ellipse') {
      ctx.beginPath();
      ctx.ellipse((x1 + x2) / 2, (y1 + y2) / 2, Math.max(1, Math.abs(x2 - x1) / 2), Math.max(1, Math.abs(y2 - y1) / 2), 0, 0, Math.PI * 2);
      ctx.stroke();
    } else if (a.shape === 'underline' || a.shape === 'strike') {
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y1);
      ctx.stroke();
    } else if (a.shape === 'arrow') {
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      const angle = Math.atan2(y2 - y1, x2 - x1);
      const head = Math.max(10, lineW * 4);
      ctx.moveTo(x2, y2);
      ctx.lineTo(x2 - head * Math.cos(angle + Math.PI / 6), y2 - head * Math.sin(angle + Math.PI / 6));
      ctx.moveTo(x2, y2);
      ctx.lineTo(x2 - head * Math.cos(angle - Math.PI / 6), y2 - head * Math.sin(angle - Math.PI / 6));
      ctx.stroke();
    }
    ctx.restore();
  }

  function wrapCanvasText(ctx, text, maxWidth) {
    const out = [];
    const paras = String(text || '').split(/\r?\n/);
    for (const para of paras) {
      const words = para.split(/\s+/).filter(Boolean);
      if (words.length === 0) {
        out.push('');
        continue;
      }
      let cur = words[0];
      for (let i = 1; i < words.length; i += 1) {
        const next = `${cur} ${words[i]}`;
        if (ctx.measureText(next).width <= maxWidth) {
          cur = next;
        } else {
          out.push(cur);
          cur = words[i];
        }
      }
      out.push(cur);
    }
    return out;
  }

  async function drawAnnotationsToCanvas(ctx, pageRecord, W, H) {
    const list = pageRecord.annotations || [];
    // Highlights first (multiply so text stays crisp)
    ctx.save();
    ctx.globalCompositeOperation = 'multiply';
    for (const a of list) {
      if (a.type === 'highlight-rect') {
        ctx.fillStyle = hexToRgba(a.color, typeof a.opacity === 'number' ? a.opacity : 0.38);
        ctx.fillRect(a.x * W, a.y * H, a.w * W, a.h * H);
      } else if (a.type === 'highlighter') {
        strokeSmoothPath(ctx, a.points, W, H, a.color, Math.max(4, (a.widthNorm || 0.028) * W), typeof a.opacity === 'number' ? a.opacity : 0.38);
      }
    }
    ctx.restore();

    // Pen, shapes, text, signatures, stamps
    for (const a of list) {
      if (a.type === 'pen') {
        strokeSmoothPath(ctx, a.points, W, H, a.color, Math.max(1.2, (a.widthNorm || 0.0045) * W), 1);
      } else if (a.type === 'shape') {
        drawShape(ctx, a, W, H);
      } else if (a.type === 'text') {
        const fontSize = Math.max(8, (a.fontSizeNorm || 0.026) * W);
        const pad = fontSize * 0.42;
        const bx = a.x * W;
        const by = a.y * H;
        const bw = Math.max(36, (a.w || 0.34) * W);
        ctx.save();
        ctx.font = `500 ${fontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
        const lines = wrapCanvasText(ctx, a.text, Math.max(16, bw - pad * 2));
        const lh = fontSize * 1.25;
        const bh = Math.max(lh + pad * 2, lines.length * lh + pad * 2);
        if (a.bgColor) {
          ctx.fillStyle = hexToRgba(a.bgColor, 0.94);
          ctx.fillRect(bx, by, bw, bh);
          ctx.strokeStyle = 'rgba(148, 163, 184, 0.45)';
          ctx.lineWidth = Math.max(0.75, W * 0.0012);
          ctx.strokeRect(bx, by, bw, bh);
        }
        ctx.fillStyle = a.color || '#111827';
        ctx.textBaseline = 'top';
        lines.forEach((line, idx) => {
          ctx.fillText(line, bx + pad, by + pad + idx * lh);
        });
        ctx.restore();
      } else if (a.type === 'signature') {
        const asset = Store.state.assets.get(a.assetId);
        if (!asset) continue;
        try {
          const img = await loadImgPromise(a.assetId, asset.dataUrl);
          ctx.drawImage(img, a.x * W, a.y * H, a.w * W, a.h * H);
        } catch {}
      } else if (a.type === 'stamp') {
        const bx = a.x * W;
        const by = a.y * H;
        const bw = Math.max(40, a.w * W);
        const bh = Math.max(20, a.h * H);
        const color = a.color || '#dc2626';
        ctx.save();
        ctx.fillStyle = 'rgba(255, 255, 255, 0.9)';
        ctx.fillRect(bx, by, bw, bh);
        ctx.strokeStyle = color;
        ctx.lineWidth = Math.max(1.5, bh * 0.06);
        ctx.strokeRect(bx, by, bw, bh);
        ctx.fillStyle = color;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        const label = String(a.label || 'APPROVED').toUpperCase();
        const sub = String(a.sublabel || '');
        const labelSize = Math.max(7, Math.min(bh * (sub ? 0.36 : 0.46), (bw * 0.86) / Math.max(1, label.length * 0.62)));
        ctx.font = `700 ${labelSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
        ctx.fillText(label, bx + bw / 2, sub ? by + bh * 0.38 : by + bh * 0.52);
        if (sub) {
          ctx.font = `600 ${Math.max(5.5, labelSize * 0.56)}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
          ctx.fillText(sub, bx + bw / 2, by + bh * 0.72);
        }
        ctx.restore();
      }
    }
  }

  function renderActiveLayers() {
    if (!uiRefs) return;
    const page = Store.getCurrentPage();
    const { drawCanvas, highlightCanvas, objectLayer, pageStage } = uiRefs;
    const cssW = parseFloat(pageStage.style.width) || pageStage.clientWidth || 1;
    const cssH = parseFloat(pageStage.style.height) || pageStage.clientHeight || 1;
    const dpr = Math.min(global.devicePixelRatio || 1, 2.5);

    for (const c of [highlightCanvas, drawCanvas]) {
      const tw = Math.max(1, Math.round(cssW * dpr));
      const th = Math.max(1, Math.round(cssH * dpr));
      if (c.width !== tw || c.height !== th) {
        c.width = tw;
        c.height = th;
      }
      c.style.width = `${cssW}px`;
      c.style.height = `${cssH}px`;
    }

    const hCtx = highlightCanvas.getContext('2d');
    hCtx.clearRect(0, 0, highlightCanvas.width, highlightCanvas.height);

    const dCtx = drawCanvas.getContext('2d');
    dCtx.clearRect(0, 0, drawCanvas.width, drawCanvas.height);

    if (!page) {
      objectLayer.innerHTML = '';
      return;
    }

    const W = highlightCanvas.width;
    const H = highlightCanvas.height;

    const list = page.annotations || [];
    const renderItems = activeDraft ? [...list, activeDraft] : list;

    // 1. Translucent highlighter strokes & snapped highlight rects go on highlightCanvas (mix-blend-mode: multiply)
    for (const a of renderItems) {
      if (a.type === 'highlight-rect') {
        hCtx.save();
        hCtx.fillStyle = hexToRgba(a.color, typeof a.opacity === 'number' ? a.opacity : 0.42);
        hCtx.fillRect(a.x * W, a.y * H, a.w * W, a.h * H);
        hCtx.restore();
      } else if (a.type === 'highlighter') {
        strokeSmoothPath(hCtx, a.points, W, H, a.color, Math.max(4, (a.widthNorm || 0.028) * W), typeof a.opacity === 'number' ? a.opacity : 0.42);
      }
    }

    // 2. Pen strokes and shapes go on drawCanvas
    for (const a of renderItems) {
      if (a.type === 'pen') {
        strokeSmoothPath(dCtx, a.points, W, H, a.color, Math.max(1.2, (a.widthNorm || 0.0045) * W), 1);
      } else if (a.type === 'shape') {
        drawShape(dCtx, a, W, H);
      }
    }

    // 3. Interactive objects (text, signature, stamp)
    renderObjectLayer(page, cssW, cssH);
  }

  function renderObjectLayer(page, cssW, cssH) {
    const { objectLayer } = uiRefs;
    objectLayer.innerHTML = '';
    const selectedId = Store.state.selectedAnnotationId;
    const tool = Store.state.activeTool;

    for (const a of (page.annotations || [])) {
      if (a.type !== 'text' && a.type !== 'signature' && a.type !== 'stamp') continue;

      const el = document.createElement('div');
      el.className = `ann-obj ann-obj-${a.type}`;
      el.dataset.annId = a.id;
      el.style.left = `${(a.x * 100).toFixed(3)}%`;
      el.style.top = `${(a.y * 100).toFixed(3)}%`;
      el.style.width = `${(a.w * 100).toFixed(3)}%`;
      if (a.type === 'signature' || a.type === 'stamp') {
        el.style.height = `${(a.h * 100).toFixed(3)}%`;
      } else {
        el.style.minHeight = `${Math.max(24, (a.fontSizeNorm || 0.026) * cssW * 1.6)}px`;
      }

      if (a.id === selectedId) {
        el.classList.add('is-selected');
      }

      if (a.type === 'signature') {
        const asset = Store.state.assets.get(a.assetId);
        if (asset) {
          const img = document.createElement('img');
          img.src = asset.dataUrl;
          img.alt = 'Signature';
          img.draggable = false;
          el.appendChild(img);
        }
      } else if (a.type === 'text') {
        const fontPx = Math.max(10, (a.fontSizeNorm || 0.026) * cssW);
        el.style.fontSize = `${fontPx.toFixed(1)}px`;
        el.style.color = a.color || '#111827';
        el.style.padding = `${(fontPx * 0.42).toFixed(1)}px`;
        if (a.bgColor) {
          el.style.backgroundColor = hexToRgba(a.bgColor, 0.94);
          el.classList.add('has-bg');
        }
        el.textContent = a.text || '';
      } else if (a.type === 'stamp') {
        const color = a.color || '#dc2626';
        el.style.borderColor = color;
        el.style.color = color;
        const bh = Math.max(24, (a.h || 0.08) * cssH);
        const bw = Math.max(60, (a.w || 0.28) * cssW);
        const lbl = document.createElement('span');
        lbl.className = 'stamp-label';
        lbl.textContent = String(a.label || 'APPROVED').toUpperCase();
        lbl.style.fontSize = `${Math.max(8, Math.min(bh * (a.sublabel ? 0.34 : 0.44), (bw * 0.85) / Math.max(1, lbl.textContent.length * 0.65))).toFixed(1)}px`;
        el.appendChild(lbl);
        if (a.sublabel) {
          const sub = document.createElement('span');
          sub.className = 'stamp-sublabel';
          sub.textContent = a.sublabel;
          sub.style.fontSize = `${Math.max(6.5, bh * 0.20).toFixed(1)}px`;
          el.appendChild(sub);
        }
      }

      if (tool === 'select' || tool === 'text' || tool === 'eraser') {
        el.addEventListener('pointerdown', (ev) => handleObjectPointerDown(ev, a, el));
        if (a.type === 'text') {
          el.addEventListener('dblclick', (ev) => {
            ev.stopPropagation();
            if (uiRefs.onRequestTextEdit) uiRefs.onRequestTextEdit(a);
          });
        }
      }

      if (a.id === selectedId) {
        const controls = document.createElement('div');
        controls.className = 'ann-controls';

        if (a.type === 'text') {
          const editBtn = document.createElement('button');
          editBtn.type = 'button';
          editBtn.className = 'ann-ctrl-btn';
          editBtn.setAttribute('aria-label', 'Edit text note');
          editBtn.textContent = 'Edit';
          editBtn.addEventListener('pointerdown', (ev) => ev.stopPropagation());
          editBtn.addEventListener('click', (ev) => {
            ev.stopPropagation();
            if (uiRefs.onRequestTextEdit) uiRefs.onRequestTextEdit(a);
          });
          controls.appendChild(editBtn);
        }

        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'ann-ctrl-btn ann-ctrl-del';
        delBtn.setAttribute('aria-label', 'Delete item');
        delBtn.textContent = '×';
        delBtn.addEventListener('pointerdown', (ev) => ev.stopPropagation());
        delBtn.addEventListener('click', (ev) => {
          ev.stopPropagation();
          deleteAnnotationById(a.id);
        });
        controls.appendChild(delBtn);
        el.appendChild(controls);

        const handle = document.createElement('div');
        handle.className = 'ann-resize-handle';
        handle.setAttribute('aria-hidden', 'true');
        handle.addEventListener('pointerdown', (ev) => handleResizePointerDown(ev, a));
        el.appendChild(handle);
      }

      objectLayer.appendChild(el);
    }
  }

  function deleteAnnotationById(annId) {
    const page = Store.getCurrentPage();
    if (!page) return;
    const idx = page.annotations.findIndex((a) => a.id === annId);
    if (idx === -1) return;
    Store.pushHistory('Delete annotation');
    page.annotations.splice(idx, 1);
    if (Store.state.selectedAnnotationId === annId) {
      Store.state.selectedAnnotationId = null;
    }
    PdfEngine.invalidateThumb(page.id);
    renderActiveLayers();
    if (uiRefs && uiRefs.onChange) uiRefs.onChange('annotation-deleted');
  }

  function handleObjectPointerDown(ev, ann) {
    if (Store.state.activeTool === 'eraser') {
      ev.stopPropagation();
      ev.preventDefault();
      deleteAnnotationById(ann.id);
      return;
    }
    ev.stopPropagation();
    const alreadySelected = Store.state.selectedAnnotationId === ann.id;
    Store.state.selectedAnnotationId = ann.id;
    const rect = uiRefs.pageStage.getBoundingClientRect();
    dragState = {
      mode: 'move',
      annId: ann.id,
      pointerId: ev.pointerId,
      startX: ev.clientX,
      startY: ev.clientY,
      origX: ann.x,
      origY: ann.y,
      origW: ann.w,
      origH: ann.h || 0.08,
      stageW: rect.width || 1,
      stageH: rect.height || 1,
      moved: false
    };
    if (!alreadySelected) {
      renderActiveLayers();
    }
    try {
      uiRefs.pageStage.setPointerCapture?.(ev.pointerId);
    } catch {}
    ev.preventDefault();
  }

  function handleResizePointerDown(ev, ann) {
    ev.stopPropagation();
    ev.preventDefault();
    const rect = uiRefs.pageStage.getBoundingClientRect();
    dragState = {
      mode: 'resize',
      annId: ann.id,
      pointerId: ev.pointerId,
      startX: ev.clientX,
      startY: ev.clientY,
      origX: ann.x,
      origY: ann.y,
      origW: ann.w,
      origH: ann.h || 0.08,
      aspect: ann.h ? ann.w / Math.max(0.001, ann.h) : null,
      stageW: rect.width || 1,
      stageH: rect.height || 1,
      moved: false
    };
    uiRefs.pageStage.setPointerCapture?.(ev.pointerId);
  }

  function distToSegment(px, py, x1, y1, x2, y2) {
    const dx = x2 - x1;
    const dy = y2 - y1;
    const lenSq = dx * dx + dy * dy;
    if (lenSq < 1e-9) return Math.hypot(px - x1, py - y1);
    const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lenSq));
    return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
  }

  function hitTestAndErase(nx, ny) {
    const page = Store.getCurrentPage();
    if (!page) return false;
    const list = page.annotations || [];
    for (let i = list.length - 1; i >= 0; i -= 1) {
      const a = list[i];
      let hit = false;
      if (a.type === 'highlight-rect' || a.type === 'signature' || a.type === 'stamp' || a.type === 'text') {
        const h = a.h || 0.06;
        hit = nx >= a.x - 0.015 && nx <= a.x + a.w + 0.015 && ny >= a.y - 0.015 && ny <= a.y + h + 0.015;
      } else if (a.type === 'highlighter' || a.type === 'pen') {
        const tol = a.type === 'highlighter' ? Math.max(0.03, (a.widthNorm || 0.028) * 0.7) : 0.025;
        const pts = a.points || [];
        for (let p = 0; p < pts.length; p += 1) {
          if (p === pts.length - 1) {
            if (Math.hypot(nx - pts[p].x, ny - pts[p].y) <= tol) hit = true;
          } else if (distToSegment(nx, ny, pts[p].x, pts[p].y, pts[p + 1].x, pts[p + 1].y) <= tol) {
            hit = true;
          }
          if (hit) break;
        }
      } else if (a.type === 'shape') {
        const minX = Math.min(a.x1, a.x2) - 0.02;
        const maxX = Math.max(a.x1, a.x2) + 0.02;
        const minY = Math.min(a.y1, a.y2) - 0.02;
        const maxY = Math.max(a.y1, a.y2) + 0.02;
        hit = nx >= minX && nx <= maxX && ny >= minY && ny <= maxY;
      }
      if (hit) {
        if (!erasedAny) {
          Store.pushHistory('Erase');
          erasedAny = true;
        }
        page.annotations.splice(i, 1);
        PdfEngine.invalidateThumb(page.id);
        renderActiveLayers();
        return true;
      }
    }
    return false;
  }

  function normFromEvent(ev) {
    const rect = uiRefs.pageStage.getBoundingClientRect();
    return {
      x: clamp01((ev.clientX - rect.left) / Math.max(1, rect.width)),
      y: clamp01((ev.clientY - rect.top) / Math.max(1, rect.height))
    };
  }

  function attach(refs) {
    uiRefs = refs;
    const { drawCanvas, pageStage } = refs;

    drawCanvas.addEventListener('pointerdown', (ev) => {
      const page = Store.getCurrentPage();
      if (!page) return;
      const tool = Store.state.activeTool;
      if (tool === 'select') return;
      if (ev.button !== undefined && ev.button !== 0 && ev.pointerType === 'mouse') return;

      ev.preventDefault();
      const pt = normFromEvent(ev);

      if (tool === 'text') {
        const ann = {
          id: Store.makeId('txt'),
          type: 'text',
          text: 'Double-tap or Edit',
          color: Store.state.textColor,
          bgColor: Store.state.textBg ? '#fffef0' : null,
          fontSizeNorm: Store.state.textSizeNorm,
          x: clamp01(Math.min(pt.x, 0.62)),
          y: clamp01(Math.min(pt.y, 0.88)),
          w: 0.34,
          h: 0.06
        };
        if (uiRefs.onRequestTextCreate) {
          uiRefs.onRequestTextCreate(ann);
        }
        return;
      }

      if (tool === 'eraser') {
        isErasing = true;
        erasedAny = false;
        activePointerId = ev.pointerId;
        drawCanvas.setPointerCapture?.(ev.pointerId);
        hitTestAndErase(pt.x, pt.y);
        return;
      }

      activePointerId = ev.pointerId;
      drawCanvas.setPointerCapture?.(ev.pointerId);

      if (tool === 'highlight') {
        activeDraft = {
          id: Store.makeId('hl'),
          type: 'highlighter',
          color: Store.state.highlightColor,
          opacity: 0.42,
          widthNorm: Store.state.highlightWidth,
          points: [pt]
        };
      } else if (tool === 'pen') {
        activeDraft = {
          id: Store.makeId('pen'),
          type: 'pen',
          color: Store.state.penColor,
          widthNorm: Store.state.penWidth,
          points: [pt]
        };
      } else if (tool === 'shape') {
        activeDraft = {
          id: Store.makeId('shp'),
          type: 'shape',
          shape: Store.state.shapeType,
          color: Store.state.shapeColor,
          widthNorm: Store.state.shapeWidth,
          x1: pt.x,
          y1: pt.y,
          x2: pt.x,
          y2: pt.y
        };
      }
      renderActiveLayers();
    });

    drawCanvas.addEventListener('pointermove', (ev) => {
      if (activePointerId !== ev.pointerId) return;
      const pt = normFromEvent(ev);
      if (isErasing) {
        hitTestAndErase(pt.x, pt.y);
        return;
      }
      if (!activeDraft) return;
      if (activeDraft.type === 'highlighter' || activeDraft.type === 'pen') {
        const last = activeDraft.points[activeDraft.points.length - 1];
        if (Math.hypot(pt.x - last.x, pt.y - last.y) > 0.0025) {
          activeDraft.points.push(pt);
          renderActiveLayers();
        }
      } else if (activeDraft.type === 'shape') {
        activeDraft.x2 = pt.x;
        activeDraft.y2 = pt.y;
        renderActiveLayers();
      }
    });

    const finishDraw = (ev) => {
      if (activePointerId !== ev.pointerId) return;
      activePointerId = null;
      if (isErasing) {
        isErasing = false;
        if (erasedAny && uiRefs.onChange) uiRefs.onChange('erased');
        erasedAny = false;
        return;
      }
      if (!activeDraft) return;
      const page = Store.getCurrentPage();
      const draft = activeDraft;
      activeDraft = null;
      if (page) {
        const label = draft.type === 'highlighter' ? 'Highlight'
          : draft.type === 'pen' ? 'Drawing'
          : 'Shape';
        Store.pushHistory(label);
        page.annotations.push(draft);
        PdfEngine.invalidateThumb(page.id);
        renderActiveLayers();
        if (uiRefs.onChange) uiRefs.onChange('annotation-added');
      }
    };

    drawCanvas.addEventListener('pointerup', finishDraw);
    drawCanvas.addEventListener('pointercancel', finishDraw);

    // Move / resize selected objects globally
    document.addEventListener('pointermove', (ev) => {
      if (!dragState || dragState.pointerId !== ev.pointerId) return;
      const page = Store.getCurrentPage();
      if (!page) return;
      const ann = page.annotations.find((a) => a.id === dragState.annId);
      if (!ann) return;
      const dx = (ev.clientX - dragState.startX) / dragState.stageW;
      const dy = (ev.clientY - dragState.startY) / dragState.stageH;
      if (!dragState.moved && Math.hypot(dx * dragState.stageW, dy * dragState.stageH) > 2) {
        Store.pushHistory(dragState.mode === 'move' ? 'Move item' : 'Resize item');
        dragState.moved = true;
      }
      if (!dragState.moved) return;

      if (dragState.mode === 'move') {
        ann.x = clamp01(Math.min(1 - ann.w, dragState.origX + dx));
        const objH = ann.h || 0.05;
        ann.y = clamp01(Math.min(1 - objH, dragState.origY + dy));
      } else if (dragState.mode === 'resize') {
        const newW = Math.max(0.08, Math.min(1 - ann.x, dragState.origW + dx));
        ann.w = newW;
        if (ann.type === 'signature' || ann.type === 'stamp') {
          if (dragState.aspect) {
            ann.h = Math.max(0.04, Math.min(1 - ann.y, newW / dragState.aspect));
          } else {
            ann.h = Math.max(0.04, Math.min(1 - ann.y, dragState.origH + dy));
          }
        }
      }
      renderActiveLayers();
    });

    const endDrag = (ev) => {
      if (!dragState || dragState.pointerId !== ev.pointerId) return;
      const moved = dragState.moved;
      dragState = null;
      const page = Store.getCurrentPage();
      if (moved && page) {
        PdfEngine.invalidateThumb(page.id);
        if (uiRefs.onChange) uiRefs.onChange('annotation-transformed');
      }
    };
    document.addEventListener('pointerup', endDrag);
    document.addEventListener('pointercancel', endDrag);

    // Clicking empty stage deselects selected annotation
    pageStage.addEventListener('pointerdown', (ev) => {
      if (Store.state.activeTool === 'select' && Store.state.selectedAnnotationId && !ev.target.closest('.ann-obj')) {
        Store.state.selectedAnnotationId = null;
        renderActiveLayers();
      }
    });

    // Listen to native text selection to show Copy + Quick Highlight bar
    document.addEventListener('selectionchange', () => {
      updateSelectionBar();
    });
  }

  function updateSelectionBar() {
    if (!uiRefs || !uiRefs.selectionBar) return;
    const bar = uiRefs.selectionBar;
    if (Store.state.activeTool !== 'select') {
      bar.hidden = true;
      return;
    }
    const sel = global.getSelection();
    if (!sel || sel.isCollapsed || !sel.toString().trim()) {
      bar.hidden = true;
      return;
    }
    const anchor = sel.anchorNode;
    if (!anchor || !uiRefs.textLayer.contains(anchor.nodeType === 1 ? anchor : anchor.parentNode)) {
      bar.hidden = true;
      return;
    }
    bar.hidden = false;
  }

  function highlightCurrentSelection(color) {
    if (!uiRefs) return false;
    const page = Store.getCurrentPage();
    const sel = global.getSelection();
    if (!page || !sel || sel.isCollapsed || sel.rangeCount === 0) return false;
    const range = sel.getRangeAt(0);
    const stageRect = uiRefs.pageStage.getBoundingClientRect();
    const rects = Array.from(range.getClientRects()).filter((r) => r.width > 1 && r.height > 1);
    if (rects.length === 0) return false;

    // Deduplicate overlapping line fragments slightly
    const added = [];
    for (const r of rects) {
      if (r.right < stageRect.left || r.left > stageRect.right) continue;
      added.push({
        id: Store.makeId('hr'),
        type: 'highlight-rect',
        color: color || Store.state.highlightColor,
        opacity: 0.42,
        x: clamp01((r.left - stageRect.left) / stageRect.width),
        y: clamp01((r.top - stageRect.top) / stageRect.height),
        w: clamp01(r.width / stageRect.width),
        h: clamp01(r.height / stageRect.height)
      });
    }
    if (added.length === 0) return false;
    Store.pushHistory('Highlight text');
    page.annotations.push(...added);
    sel.removeAllRanges();
    uiRefs.selectionBar.hidden = true;
    PdfEngine.invalidateThumb(page.id);
    renderActiveLayers();
    if (uiRefs.onChange) uiRefs.onChange('text-highlighted');
    return true;
  }

  function rotatePoint90Cw(x, y) {
    return { x: 1 - y, y: x };
  }

  function rotatePageAnnotations(pageRecord, deltaDeg) {
    const steps = (((Math.round(deltaDeg / 90) % 4) + 4) % 4);
    if (steps === 0) return;
    for (let s = 0; s < steps; s += 1) {
      for (const a of (pageRecord.annotations || [])) {
        if (a.type === 'highlighter' || a.type === 'pen') {
          a.points = (a.points || []).map((p) => rotatePoint90Cw(p.x, p.y));
        } else if (a.type === 'shape') {
          const p1 = rotatePoint90Cw(a.x1, a.y1);
          const p2 = rotatePoint90Cw(a.x2, a.y2);
          a.x1 = p1.x; a.y1 = p1.y; a.x2 = p2.x; a.y2 = p2.y;
        } else if (a.type === 'highlight-rect' || a.type === 'signature' || a.type === 'stamp' || a.type === 'text') {
          const h = a.h || 0.06;
          const newX = 1 - (a.y + h);
          const newY = a.x;
          const newW = h;
          const newH = a.w;
          a.x = clamp01(newX);
          a.y = clamp01(newY);
          if (a.type === 'highlight-rect') {
            a.w = Math.min(1 - a.x, newW);
            a.h = Math.min(1 - a.y, newH);
          } else {
            // Keep signatures/stamps/text upright and readable at the rotated anchor location
            a.x = clamp01(Math.min(1 - a.w, a.x));
            a.y = clamp01(Math.min(1 - h, a.y));
          }
        }
      }
    }
  }

  function placeObjectOnCurrentPage(obj) {
    const page = Store.getCurrentPage();
    if (!page) return null;
    Store.pushHistory(obj.type === 'signature' ? 'Place signature' : obj.type === 'stamp' ? 'Place stamp' : 'Add text');
    page.annotations.push(obj);
    Store.state.activeTool = 'select';
    Store.state.selectedAnnotationId = obj.id;
    PdfEngine.invalidateThumb(page.id);
    renderActiveLayers();
    if (uiRefs && uiRefs.onChange) uiRefs.onChange('object-placed');
    return obj;
  }

  function syncToolClasses() {
    if (!uiRefs) return;
    const tool = Store.state.activeTool;
    uiRefs.pageStage.dataset.tool = tool;
    if (tool !== 'select') {
      uiRefs.selectionBar.hidden = true;
    }
  }

  global.PageMarkAnnotations = {
    attach,
    renderActiveLayers,
    drawAnnotationsToCanvas,
    highlightCurrentSelection,
    placeObjectOnCurrentPage,
    deleteAnnotationById,
    rotatePageAnnotations,
    syncToolClasses,
    updateSelectionBar
  };
})(typeof window !== 'undefined' ? window : globalThis);
