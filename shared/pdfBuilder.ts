import { jsPDF } from 'jspdf';
import type { TailoredCV } from './types.ts';

export function sanitizePdfFileName(name: string, fallback = 'Tailored_CV'): string {
  return (
    name
      .replace(/[^a-z0-9]+/gi, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 60) || fallback
  );
}

export interface CoverLetterPdfParams {
  fullName: string;
  contactLine: string;
  jobTitle: string;
  company: string;
  coverNote: string;
  whyThisRole?: string;
  smartAnswers?: Array<{ question: string; answer: string }>;
}

export function createTailoredCvPdf(
  cv: TailoredCV,
  targetCompany: string
): { doc: jsPDF; fileName: string } {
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

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(20);
  doc.setTextColor(15, 23, 42);
  doc.text(cv.fullName || 'Candidate', marginX, y);
  y += 16;

  if (cv.headline) drawWrappedText(cv.headline, 11, 'bold', [5, 150, 105], 14);
  if (cv.contactLine) drawWrappedText(cv.contactLine, 9, 'normal', [71, 85, 105], 13);

  y += 4;
  doc.setDrawColor(203, 213, 225);
  doc.setLineWidth(0.75);
  doc.line(marginX, y, pageWidth - marginX, y);
  y += 6;

  if (cv.summary) {
    drawSectionHeading('Professional Summary');
    drawWrappedText(cv.summary, 9.75, 'normal', [30, 41, 59], 13.5);
  }

  if (Array.isArray(cv.skills) && cv.skills.length > 0) {
    drawSectionHeading('Core Skills');
    drawWrappedText(cv.skills.join('  •  '), 9.25, 'normal', [30, 41, 59], 13.5);
  }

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

      for (const extra of titleLines.slice(1)) {
        ensureSpace(12);
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(10.25);
        doc.setTextColor(15, 23, 42);
        doc.text(extra, marginX, y);
        y += 12.5;
      }

      if (item.location) drawWrappedText(item.location, 8.75, 'italic', [100, 116, 139], 12);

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
          for (const line of wrapped) {
            ensureSpace(13);
            doc.text(line, marginX + 12, y);
            y += 13;
          }
        }
      }
      y += 8;
    }
  }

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
      if (meta) drawWrappedText(meta, 9.25, 'normal', [71, 85, 105], 12.5);
      y += 4;
    }
  }

  const fileName = `${sanitizePdfFileName(cv.fullName, 'Candidate')}_${sanitizePdfFileName(targetCompany, 'Company')}_ATS_CV.pdf`;
  return { doc, fileName };
}

export function createCoverLetterPdf(
  params: CoverLetterPdfParams
): { doc: jsPDF; fileName: string } {
  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'pt',
    format: 'a4',
  });

  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const marginX = 52;
  const marginTop = 52;
  const marginBottom = 48;
  const contentWidth = pageWidth - marginX * 2;
  let y = marginTop;

  const ensureSpace = (needed: number) => {
    if (y + needed > pageHeight - marginBottom) {
      doc.addPage();
      y = marginTop;
    }
  };

  const drawParagraph = (
    text: string,
    fontSize: number,
    style: 'normal' | 'bold' | 'italic',
    color: [number, number, number],
    lineHeight: number
  ) => {
    if (!text?.trim()) return;
    doc.setFont('helvetica', style);
    doc.setFontSize(fontSize);
    doc.setTextColor(color[0], color[1], color[2]);
    const lines = doc.splitTextToSize(text.trim(), contentWidth) as string[];
    for (const line of lines) {
      ensureSpace(lineHeight);
      doc.text(line, marginX, y);
      y += lineHeight;
    }
  };

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(19);
  doc.setTextColor(15, 23, 42);
  doc.text(params.fullName || 'Candidate', marginX, y);
  y += 16;

  if (params.contactLine) {
    drawParagraph(params.contactLine, 9.25, 'normal', [71, 85, 105], 13);
  }

  y += 6;
  doc.setDrawColor(16, 185, 129);
  doc.setLineWidth(1.2);
  doc.line(marginX, y, pageWidth - marginX, y);
  y += 22;

  const dateLabel = new Date().toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });
  drawParagraph(dateLabel, 9.5, 'normal', [100, 116, 139], 14);
  y += 6;
  drawParagraph(`Hiring Team — ${params.company}`, 10.5, 'bold', [15, 23, 42], 14);
  drawParagraph(`Re: Application for ${params.jobTitle}`, 10, 'italic', [5, 150, 105], 14);
  y += 14;

  drawParagraph('Dear Hiring Team,', 10.25, 'normal', [30, 41, 59], 15);
  y += 8;
  drawParagraph(params.coverNote, 10.25, 'normal', [30, 41, 59], 15.5);

  if (params.whyThisRole?.trim() && params.whyThisRole.trim() !== params.coverNote.trim()) {
    y += 10;
    drawParagraph(params.whyThisRole, 10.25, 'normal', [30, 41, 59], 15.5);
  }

  y += 14;
  drawParagraph('Sincerely,', 10.25, 'normal', [30, 41, 59], 15);
  y += 6;
  drawParagraph(params.fullName || 'Candidate', 10.5, 'bold', [15, 23, 42], 15);

  const validQa = (params.smartAnswers ?? []).filter((qa) => qa.question && qa.answer);
  if (validQa.length > 0) {
    ensureSpace(64);
    y += 20;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9.5);
    doc.setTextColor(15, 23, 42);
    doc.text('ROLE-SPECIFIC HIGHLIGHTS & APPLICATION ANSWERS', marginX, y);
    y += 4;
    doc.setDrawColor(203, 213, 225);
    doc.setLineWidth(0.75);
    doc.line(marginX, y, pageWidth - marginX, y);
    y += 14;

    for (const qa of validQa) {
      ensureSpace(38);
      drawParagraph(qa.question, 9.75, 'bold', [15, 23, 42], 13.5);
      y += 2;
      drawParagraph(qa.answer, 9.5, 'normal', [51, 65, 85], 13.5);
      y += 10;
    }
  }

  const fileName = `${sanitizePdfFileName(params.fullName, 'Candidate')}_${sanitizePdfFileName(params.company, 'Company')}_Cover_Letter.pdf`;
  return { doc, fileName };
}
