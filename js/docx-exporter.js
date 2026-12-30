/* PageMark — Client-Side OOXML (.docx) Converter & Rich Clipboard Exporter for Word / Google Docs */
(function (global) {
  'use strict';

  const Store = global.PageMarkStore;
  const PdfEngine = global.PageMarkPdfEngine;

  const EMU_PER_INCH = 914400;

  function escapeXml(str) {
    return String(str || '')
      // Strip illegal XML 1.0 control characters
      .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&apos;');
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function buildStylesXml() {
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:docDefaults>
    <w:rPrDefault>
      <w:rPr>
        <w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Calibri"/>
        <w:sz w:val="22"/>
        <w:szCs w:val="22"/>
        <w:color w:val="1E293B"/>
      </w:rPr>
    </w:rPrDefault>
    <w:pPrDefault>
      <w:pPr>
        <w:spacing w:after="120" w:line="276" w:lineRule="auto"/>
      </w:pPr>
    </w:pPrDefault>
  </w:docDefaults>
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal">
    <w:name w:val="Normal"/>
    <w:qFormat/>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading1">
    <w:name w:val="heading 1"/>
    <w:basedOn w:val="Normal"/>
    <w:qFormat/>
    <w:pPr><w:keepNext/><w:spacing w:before="200" w:after="100"/></w:pPr>
    <w:rPr><w:b/><w:sz w:val="32"/><w:szCs w:val="32"/><w:color w:val="0F172A"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading2">
    <w:name w:val="heading 2"/>
    <w:basedOn w:val="Normal"/>
    <w:qFormat/>
    <w:pPr><w:keepNext/><w:spacing w:before="160" w:after="80"/></w:pPr>
    <w:rPr><w:b/><w:sz w:val="26"/><w:szCs w:val="26"/><w:color w:val="1D4ED8"/></w:rPr>
  </w:style>
</w:styles>`;
  }

  function buildParagraphXml(text, opts) {
    const o = opts || {};
    const pStyle = o.style ? `<w:pStyle w:val="${o.style}"/>` : '';
    const shading = o.highlightBg
      ? `<w:shd w:val="clear" w:color="auto" w:fill="${o.highlightBg}"/>`
      : '';
    const leftBorder = o.noteBar
      ? '<w:pBdr><w:left w:val="single" w:sz="18" w:space="8" w:color="EAB308"/></w:pBdr>'
      : '';
    const indent = o.bullet ? '<w:ind w:left="360" w:hanging="180"/>' : '';
    const pPr = (pStyle || shading || leftBorder || indent)
      ? `<w:pPr>${pStyle}${shading}${leftBorder}${indent}</w:pPr>`
      : '';
    const prefix = o.bullet ? '•  ' : '';
    const rPr = o.italic ? '<w:rPr><w:i/><w:color w:val="475569"/></w:rPr>' : '';
    return `<w:p>${pPr}<w:r>${rPr}<w:t xml:space="preserve">${escapeXml(prefix + text)}</w:t></w:r></w:p>`;
  }

  function buildPageBreakXml() {
    return '<w:p><w:r><w:br w:type="page"/></w:r></w:p>';
  }

  function buildImageParagraphXml(rId, docPrId, name, widthEmu, heightEmu) {
    return `<w:p>
  <w:pPr><w:jc w:val="center"/><w:spacing w:before="60" w:after="120"/></w:pPr>
  <w:r>
    <w:drawing>
      <wp:inline distT="0" distB="0" distL="0" distR="0"
        xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing">
        <wp:extent cx="${Math.round(widthEmu)}" cy="${Math.round(heightEmu)}"/>
        <wp:effectExtent l="0" t="0" r="0" b="0"/>
        <wp:docPr id="${docPrId}" name="${escapeXml(name)}"/>
        <wp:cNvGraphicFramePr>
          <a:graphicFrameLocks xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" noChangeAspect="1"/>
        </wp:cNvGraphicFramePr>
        <a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
          <a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">
            <pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">
              <pic:nvPicPr>
                <pic:cNvPr id="${docPrId}" name="${escapeXml(name)}"/>
                <pic:cNvPicPr/>
              </pic:nvPicPr>
              <pic:blipFill>
                <a:blip r:embed="${rId}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"/>
                <a:stretch><a:fillRect/></a:stretch>
              </pic:blipFill>
              <pic:spPr>
                <a:xfrm>
                  <a:off x="0" y="0"/>
                  <a:ext cx="${Math.round(widthEmu)}" cy="${Math.round(heightEmu)}"/>
                </a:xfrm>
                <a:prstGeom prst="rect"><a:avLst/></a:prstGeom>
              </pic:spPr>
            </pic:pic>
          </a:graphicData>
        </a:graphic>
      </wp:inline>
    </w:drawing>
  </w:r>
</w:p>`;
  }

  function buildContentTypesXml(hasJpeg) {
    const jpegDefault = hasJpeg
      ? '\n  <Default Extension="jpg" ContentType="image/jpeg"/>'
      : '';
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>${jpegDefault}
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
</Types>`;
  }

  function buildRootRelsXml() {
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;
  }

  function buildDocumentRelsXml(imageRels) {
    const extra = imageRels
      .map((ir) => `  <Relationship Id="${ir.id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="${ir.target}"/>`)
      .join('\n');
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>${extra ? '\n' + extra : ''}
</Relationships>`;
  }

  function buildDocumentXml(bodyContent) {
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document
  xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
  xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
  xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"
  xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
  xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">
  <w:body>
${bodyContent}
    <w:sectPr>
      <w:pgSz w:w="12240" w:h="15840"/>
      <w:pgMar w:top="1080" w:right="1080" w:bottom="1080" w:left="1080" w:header="720" w:footer="720" w:gutter="0"/>
    </w:sectPr>
  </w:body>
</w:document>`;
  }

  function computeFittedEmu(imgW, imgH, maxInchesW, maxInchesH) {
    const maxW = maxInchesW * EMU_PER_INCH;
    const maxH = maxInchesH * EMU_PER_INCH;
    const aspect = Math.max(0.1, imgW / Math.max(1, imgH));
    let w = maxW;
    let h = w / aspect;
    if (h > maxH) {
      h = maxH;
      w = h * aspect;
    }
    return { widthEmu: Math.round(w), heightEmu: Math.round(h) };
  }

  async function generateDocxBlob(options) {
    const opts = Object.assign({
      mode: 'editable',         // 'editable' | 'visual'
      includeTextAppendix: false,
      pageSubset: null,
      renderImageFallback: true
    }, options || {});

    const pages = opts.pageSubset && opts.pageSubset.length ? opts.pageSubset : Store.state.pages;
    const zip = new global.JSZip();
    const bodyParts = [];
    const imageRels = [];
    let imgCounter = 0;

    const addRenderedPageImage = async (page, pageNum, maxWidthPx) => {
      const canvas = await PdfEngine.renderCompositeCanvas(page, maxWidthPx || 1100, true);
      const dataUrl = canvas.toDataURL('image/jpeg', 0.84);
      const bytes = PdfEngine.dataUrlToUint8Array(dataUrl);
      imgCounter += 1;
      const fileName = `page-${pageNum}-${imgCounter}.jpg`;
      const rId = `rIdImg${imgCounter}`;
      zip.file(`word/media/${fileName}`, bytes);
      imageRels.push({ id: rId, target: `media/${fileName}` });
      const { widthEmu, heightEmu } = computeFittedEmu(canvas.width, canvas.height, 6.4, 8.6);
      bodyParts.push(buildImageParagraphXml(rId, imgCounter, `Page ${pageNum}`, widthEmu, heightEmu));
    };

    for (let i = 0; i < pages.length; i += 1) {
      const page = pages[i];
      if (i > 0) bodyParts.push(buildPageBreakXml());

      if (opts.mode === 'visual') {
        await addRenderedPageImage(page, i + 1, 1200);
        if (opts.includeTextAppendix) {
          const info = await PdfEngine.extractPageStructured(page);
          if (info.charCount > 0) {
            bodyParts.push(buildParagraphXml(`Extracted Text — Page ${i + 1}`, { style: 'Heading2' }));
            for (const block of info.blocks) {
              bodyParts.push(buildParagraphXml(block.text, { bullet: block.type === 'list' }));
            }
          }
        }
      } else {
        const info = await PdfEngine.extractPageStructured(page);
        if (info.charCount < 15 && opts.renderImageFallback) {
          // Scanned / image-only / handwritten page fallback so zero content is lost
          await addRenderedPageImage(page, i + 1, 1100);
          if (info.charCount > 0) {
            for (const block of info.blocks) {
              bodyParts.push(buildParagraphXml(block.text, { noteBar: block.type === 'note' }));
            }
          } else {
            bodyParts.push(buildParagraphXml(`Page ${i + 1} (embedded as image — no selectable text found)`, { italic: true }));
          }
        } else {
          for (const block of info.blocks) {
            if (block.type === 'heading1') {
              bodyParts.push(buildParagraphXml(block.text, { style: 'Heading1' }));
            } else if (block.type === 'heading2') {
              bodyParts.push(buildParagraphXml(block.text, { style: 'Heading2' }));
            } else if (block.type === 'list') {
              bodyParts.push(buildParagraphXml(block.text, { bullet: true }));
            } else if (block.type === 'note') {
              bodyParts.push(buildParagraphXml(block.text, { highlightBg: 'FEF9C3', noteBar: true }));
            } else {
              bodyParts.push(buildParagraphXml(block.text));
            }
          }
          if (info.blocks.length === 0) {
            bodyParts.push(buildParagraphXml(`Page ${i + 1}`, { italic: true }));
          }
        }
      }
    }

    zip.file('[Content_Types].xml', buildContentTypesXml(imageRels.length > 0));
    zip.file('_rels/.rels', buildRootRelsXml());
    zip.file('word/_rels/document.xml.rels', buildDocumentRelsXml(imageRels));
    zip.file('word/styles.xml', buildStylesXml());
    zip.file('word/document.xml', buildDocumentXml(bodyParts.join('\n')));

    return zip.generateAsync({
      type: 'blob',
      mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      compression: 'DEFLATE',
      compressionOptions: { level: 6 }
    });
  }

  async function buildRichClipboardContent(scope) {
    const pages = scope === 'current'
      ? [Store.getCurrentPage()].filter(Boolean)
      : Store.state.pages;

    const plainSections = [];
    const htmlSections = [];

    for (let i = 0; i < pages.length; i += 1) {
      const page = pages[i];
      const info = await PdfEngine.extractPageStructured(page);
      const label = scope === 'current'
        ? `Page ${Store.state.currentPageIndex + 1}`
        : `Page ${i + 1}`;
      if (pages.length > 1) {
        plainSections.push(`--- ${label} ---`);
        htmlSections.push(`<h3 style="color:#1d4ed8;margin:16px 0 6px">${escapeHtml(label)}</h3>`);
      }
      if (info.charCount === 0) {
        plainSections.push('[No selectable text on this page]');
        htmlSections.push('<p style="color:#64748b;font-style:italic">[No selectable text on this page]</p>');
        continue;
      }
      plainSections.push(info.plainText);
      for (const b of info.blocks) {
        if (b.type === 'heading1') htmlSections.push(`<h1>${escapeHtml(b.text)}</h1>`);
        else if (b.type === 'heading2') htmlSections.push(`<h2>${escapeHtml(b.text)}</h2>`);
        else if (b.type === 'list') htmlSections.push(`<ul><li>${escapeHtml(b.text)}</li></ul>`);
        else if (b.type === 'note') htmlSections.push(`<p style="background:#fef9c3;padding:6px 10px;border-left:3px solid #eab308">${escapeHtml(b.text)}</p>`);
        else htmlSections.push(`<p>${escapeHtml(b.text)}</p>`);
      }
    }
    return {
      plain: plainSections.join('\n\n'),
      html: `<!DOCTYPE html><html><body>${htmlSections.join('\n')}</body></html>`
    };
  }

  async function copyRichForDocs(scope) {
    const { plain, html } = await buildRichClipboardContent(scope);
    if (global.ClipboardItem && navigator.clipboard && navigator.clipboard.write) {
      try {
        await navigator.clipboard.write([
          new global.ClipboardItem({
            'text/html': new Blob([html], { type: 'text/html' }),
            'text/plain': new Blob([plain], { type: 'text/plain' })
          })
        ]);
        return { mode: 'rich', charCount: plain.length };
      } catch {}
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(plain);
      return { mode: 'plain', charCount: plain.length };
    }
    throw new Error('Clipboard access is unavailable');
  }

  global.PageMarkDocx = {
    escapeXml,
    generateDocxBlob,
    buildRichClipboardContent,
    copyRichForDocs,
    buildStylesXml,
    buildDocumentXml,
    buildParagraphXml
  };
})(typeof window !== 'undefined' ? window : globalThis);
