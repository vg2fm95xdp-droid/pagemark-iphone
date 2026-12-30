/* PageMark — iPhone Share Sheet, Email Sharing, Downloads, & Built-in 5-Page Sample PDF */
(function (global) {
  'use strict';

  function triggerDownload(blob, fileName) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }

  function canShareFile(file) {
    try {
      return !!(navigator.share && navigator.canShare && navigator.canShare({ files: [file] }));
    } catch {
      return false;
    }
  }

  async function shareOrDownloadFile(blob, fileName, title, text) {
    const file = new File([blob], fileName, { type: blob.type || 'application/octet-stream' });
    if (canShareFile(file)) {
      try {
        await navigator.share({
          files: [file],
          title: title || fileName,
          text: text || ''
        });
        return { method: 'share' };
      } catch (err) {
        if (err && err.name === 'AbortError') {
          return { method: 'cancelled' };
        }
        // Fallback to download below
      }
    }
    triggerDownload(blob, fileName);
    return { method: 'download' };
  }

  function openMailto(to, subject, body) {
    const params = [];
    if (subject) params.push(`subject=${encodeURIComponent(subject)}`);
    if (body) params.push(`body=${encodeURIComponent(body)}`);
    const query = params.length ? `?${params.join('&')}` : '';
    const recipient = encodeURIComponent(String(to || '').trim()).replace(/%40/g, '@');
    const href = `mailto:${recipient}${query}`;
    const a = document.createElement('a');
    a.href = href;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  async function createSamplePdfBytes() {
    const { PDFDocument, StandardFonts, rgb } = global.PDFLib;
    const doc = await PDFDocument.create();
    doc.setTitle('Project Service Agreement - Sample');
    doc.setAuthor('PageMark');

    const regular = await doc.embedFont(StandardFonts.Helvetica);
    const bold = await doc.embedFont(StandardFonts.HelveticaBold);

    const accent = rgb(0.11, 0.31, 0.85);
    const ink = rgb(0.11, 0.14, 0.21);
    const muted = rgb(0.39, 0.45, 0.55);
    const lineGray = rgb(0.84, 0.86, 0.90);

    const sections = [
      {
        title: 'Page 1: Executive Overview',
        eyebrow: 'SAMPLE DOCUMENT  |  PAGE 1 OF 5',
        lead: 'Project Service Agreement & Inspection Packet',
        paragraphs: [
          'This five-page sample PDF is built into PageMark so you can test color highlighters, signatures, adding pages, deleting pages, moving Page 5 to position 8, copy/paste text extraction, email sharing, and Word/Google Docs export right away.',
          'All processing happens locally on your iPhone. No documents, signatures, or notes are ever uploaded to a remote server.',
          'Key highlights included in this packet:'
        ],
        bullets: [
          'Highlight important clauses using translucent color markers.',
          'Draw or type your signature and drag it onto the signature line on Page 5.',
          'Open Pages to add blank/lined sheets, delete pages, or move any page cleanly.',
          'Export an editable Word (.docx) file or copy formatted text for Google Docs.'
        ]
      },
      {
        title: 'Page 2: Scope of Work',
        eyebrow: 'SAMPLE DOCUMENT  |  PAGE 2 OF 5',
        lead: 'Deliverables & Site Standards',
        paragraphs: [
          'The contractor shall complete scheduled field documentation, review technical specifications, and provide updated progress packets in PDF format prior to each weekly coordination meeting.',
          'All deliverable records must retain clear page numbering, verified dates, and legible review annotations.'
        ],
        bullets: [
          'Phase 1: Site intake verification and baseline photo logs.',
          'Phase 2: Color-coded review markups and compliance checklists.',
          'Phase 3: Final approval signatures and archived PDF distribution.'
        ]
      },
      {
        title: 'Page 3: Timeline & Milestones',
        eyebrow: 'SAMPLE DOCUMENT  |  PAGE 3 OF 5',
        lead: 'Projected Schedule',
        paragraphs: [
          'Milestones are tracked across four weekly review gates. Teams may reorganize or append supporting sheets directly inside the packet before issuing the final email copy.',
          'Target schedule summary:'
        ],
        bullets: [
          'Week 1: Kickoff brief and document setup.',
          'Week 2: Field inspection review and markup cycle.',
          'Week 3: Stakeholder revisions and supplemental attachments.',
          'Week 4: Final sign-off, Word export, and client delivery.'
        ]
      },
      {
        title: 'Page 4: Pricing & Terms',
        eyebrow: 'SAMPLE DOCUMENT  |  PAGE 4 OF 5',
        lead: 'Payment Schedule & General Conditions',
        paragraphs: [
          'Standard payment terms are Net 30 from receipt of a signed approval packet. Any scope additions require written confirmation by both parties before work begins.',
          'Please verify line items carefully and mark any questions with the pink or orange highlighter before forwarding via email.'
        ],
        bullets: [
          'Initial Mobilization Deposit: 25% upon signing.',
          'Mid-Project Review Milestone: 50% at Week 2 approval.',
          'Final Delivery & Closeout: 25% upon completed handover.'
        ]
      },
      {
        title: 'Page 5: Approval & Signature',
        eyebrow: 'SAMPLE DOCUMENT  |  PAGE 5 OF 5',
        lead: 'Authorized Acceptance',
        paragraphs: [
          'By signing below, both parties confirm that they have reviewed Pages 1 through 4 of this agreement and authorize commencement of the work described herein.',
          'Tip: Tap Sign in the bottom toolbar to add your drawn or typed signature, or stamp APPROVED with today\'s date.'
        ],
        bullets: [
          'Try adding 3 blank pages in the Pages menu (total: 8 pages).',
          'Then tap Move on Page 5 and choose position 8 to watch Pages 6–8 reflow automatically!'
        ],
        signatureBlock: true
      }
    ];

    sections.forEach((sec, idx) => {
      const page = doc.addPage([612, 792]);
      const W = 612;
      const H = 792;
      const margin = 56;

      // Subtle header accent bar
      page.drawRectangle({ x: 0, y: H - 10, width: W, height: 10, color: accent });

      page.drawText(sec.eyebrow, {
        x: margin,
        y: H - 56,
        size: 9,
        font: bold,
        color: accent
      });

      page.drawText(sec.title, {
        x: margin,
        y: H - 90,
        size: 24,
        font: bold,
        color: ink
      });

      page.drawText(sec.lead, {
        x: margin,
        y: H - 116,
        size: 13,
        font: regular,
        color: muted
      });

      page.drawLine({
        start: { x: margin, y: H - 132 },
        end: { x: W - margin, y: H - 132 },
        color: lineGray,
        thickness: 1
      });

      let y = H - 168;
      const wrap = (txt, size, maxW) => {
        const words = txt.split(' ');
        const lines = [];
        let cur = '';
        for (const w of words) {
          const cand = cur ? `${cur} ${w}` : w;
          if (regular.widthOfTextAtSize(cand, size) <= maxW) {
            cur = cand;
          } else {
            if (cur) lines.push(cur);
            cur = w;
          }
        }
        if (cur) lines.push(cur);
        return lines;
      };

      for (const p of sec.paragraphs) {
        for (const line of wrap(p, 11.5, W - margin * 2)) {
          page.drawText(line, { x: margin, y, size: 11.5, font: regular, color: ink });
          y -= 17;
        }
        y -= 12;
      }

      for (const b of sec.bullets) {
        const lines = wrap(b, 11, W - margin * 2 - 18);
        page.drawText('-', { x: margin + 2, y, size: 11, font: bold, color: accent });
        lines.forEach((line, lIdx) => {
          page.drawText(line, { x: margin + 16, y: y - lIdx * 16, size: 11, font: regular, color: ink });
        });
        y -= lines.length * 16 + 8;
      }

      if (sec.signatureBlock) {
        y = Math.min(y - 36, 260);
        page.drawRectangle({
          x: margin,
          y: y - 108,
          width: W - margin * 2,
          height: 120,
          color: rgb(0.97, 0.98, 0.99),
          borderColor: lineGray,
          borderWidth: 1
        });
        page.drawText('AUTHORIZED SIGNATURE', {
          x: margin + 18,
          y: y - 12,
          size: 8.5,
          font: bold,
          color: muted
        });
        page.drawLine({
          start: { x: margin + 18, y: y - 74 },
          end: { x: margin + 290, y: y - 74 },
          color: ink,
          thickness: 1
        });
        page.drawText('Signature', { x: margin + 18, y: y - 90, size: 9, font: regular, color: muted });
        page.drawLine({
          start: { x: margin + 320, y: y - 74 },
          end: { x: W - margin - 18, y: y - 74 },
          color: ink,
          thickness: 1
        });
        page.drawText('Date', { x: margin + 320, y: y - 90, size: 9, font: regular, color: muted });
      }

      // Footer
      page.drawLine({
        start: { x: margin, y: 52 },
        end: { x: W - margin, y: 52 },
        color: lineGray,
        thickness: 0.75
      });
      page.drawText('PageMark Sample Packet — 100% Private Local Processing', {
        x: margin,
        y: 34,
        size: 8.5,
        font: regular,
        color: muted
      });
      page.drawText(`Page ${idx + 1} of 5`, {
        x: W - margin - 52,
        y: 34,
        size: 8.5,
        font: bold,
        color: muted
      });
    });

    return doc.save();
  }

  global.PageMarkShare = {
    triggerDownload,
    canShareFile,
    shareOrDownloadFile,
    openMailto,
    createSamplePdfBytes
  };
})(typeof window !== 'undefined' ? window : globalThis);
