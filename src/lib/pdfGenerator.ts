import { jsPDF } from 'jspdf';
import type { TailoredCV } from '../../shared/types.ts';

function sanitizeFileName(name: string): string {
  return name
    .replace(/[^a-z0-9]+/gi, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 60) || 'Tailored_CV';
}

export function downloadTailoredCvPdf(cv: TailoredCV, targetCompany: string): void {
  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'pt',
    format: 'a4',
  });

  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const marginX = 48;
  const marginTop = 48;
  const marginBottom = 46;
  const contentWidth = pageWidth - marginX * 2;
  let y = marginTop;

  const ensureSpace = (needed: number) => {
    if (y + needed > pageHeight - marginBottom) {
      doc.addPage();
      y = marginTop;
    }
  };

  const drawSectionHeading = (title: string) => {
    ensureSpace(34);
    y += 10;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9.5);
    doc.setTextColor(15, 23, 42);
    doc.text(title.toUpperCase(), marginX, y);
    y += 4;
    doc.setDrawColor(16, 185, 129);
    doc.setLineWidth(1);
    doc.line(marginX, y, pageWidth - marginX, y);
    y += 13;
  };

  const drawWrappedText = (
    text: string,
    fontSize: number,
    style: 'normal' | 'bold' | 'italic',
    color: [number, number, number],
    lineHeight: number,
    indent = 0
  ) => {
    if (!text) return;
    doc.setFont('helvetica', style);
    doc.setFontSize(fontSize);
    doc.setTextColor(color[0], color[1], color[2]);
    const lines = doc.splitTextToSize(text, contentWidth - indent) as string[];
    for (const line of lines) {
      ensureSpace(lineHeight);
      doc.text(line, marginX + indent, y);
      y += lineHeight;
    }
  };

  // Header
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(20);
  doc.setTextColor(15, 23, 42);
  doc.text(cv.fullName || 'Candidate', marginX, y);
  y += 16;

  if (cv.headline) {
    drawWrappedText(cv.headline, 11, 'bold', [5, 150, 105], 14);
  }

  if (cv.contactLine) {
    drawWrappedText(cv.contactLine, 9, 'normal', [71, 85, 105], 13);
  }

  y += 4;
  doc.setDrawColor(203, 213, 225);
  doc.setLineWidth(0.75);
  doc.line(marginX, y, pageWidth - marginX, y);
  y += 6;

  // Summary
  if (cv.summary) {
    drawSectionHeading('Professional Summary');
    drawWrappedText(cv.summary, 9.75, 'normal', [30, 41, 59], 13.5);
  }

  // Skills
  if (Array.isArray(cv.skills) && cv.skills.length > 0) {
    drawSectionHeading('Core Skills');
    drawWrappedText(cv.skills.join('  •  '), 9.25, 'normal', [30, 41, 59], 13.5);
  }

  // Experience
  if (Array.isArray(cv.experience) && cv.experience.length > 0) {
    drawSectionHeading('Experience');
    for (const item of cv.experience) {
      ensureSpace(44);
      const leftTitle = [item.role, item.company].filter(Boolean).join(' — ');
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(10.25);
      doc.setTextColor(15, 23, 42);

      const dateText = item.dates || '';
      const dateWidth = doc.getTextWidth(dateText);
      const maxTitleWidth = Math.max(contentWidth - dateWidth - 16, 180);
      const titleLines = doc.splitTextToSize(leftTitle, maxTitleWidth) as string[];
      doc.text(titleLines[0] || leftTitle, marginX, y);

      if (dateText) {
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(9);
        doc.setTextColor(71, 85, 105);
        doc.text(dateText, pageWidth - marginX, y, { align: 'right' });
      }
      y += 13;

      if (titleLines.length > 1) {
        for (const extra of titleLines.slice(1)) {
          ensureSpace(12);
          doc.setFont('helvetica', 'bold');
          doc.setFontSize(10.25);
          doc.setTextColor(15, 23, 42);
          doc.text(extra, marginX, y);
          y += 12.5;
        }
      }

      if (item.location) {
        drawWrappedText(item.location, 8.75, 'italic', [100, 116, 139], 12);
      }

      if (Array.isArray(item.bullets)) {
        for (const bullet of item.bullets) {
          const clean = bullet.replace(/^[-•*]\s*/, '').trim();
          if (!clean) continue;
          doc.setFont('helvetica', 'normal');
          doc.setFontSize(9.5);
          doc.setTextColor(30, 41, 59);
          const wrapped = doc.splitTextToSize(clean, contentWidth - 14) as string[];
          ensureSpace(13);
          doc.text('•', marginX + 2, y);
          for (let i = 0; i < wrapped.length; i++) {
            ensureSpace(13);
            doc.text(wrapped[i], marginX + 12, y);
            y += 13;
          }
        }
      }
      y += 8;
    }
  }

  // Education
  if (Array.isArray(cv.education) && cv.education.length > 0) {
    drawSectionHeading('Education');
    for (const edu of cv.education) {
      ensureSpace(30);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(10);
      doc.setTextColor(15, 23, 42);
      doc.text(edu.degree || 'Degree', marginX, y);
      if (edu.dates) {
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(9);
        doc.setTextColor(71, 85, 105);
        doc.text(edu.dates, pageWidth - marginX, y, { align: 'right' });
      }
      y += 13;
      const meta = [edu.institution, edu.details].filter(Boolean).join(' · ');
      if (meta) {
        drawWrappedText(meta, 9.25, 'normal', [71, 85, 105], 12.5);
      }
      y += 4;
    }
  }

  const fileName = `${sanitizeFileName(cv.fullName)}_${sanitizeFileName(targetCompany)}_ATS_CV.pdf`;
  doc.save(fileName);
}
