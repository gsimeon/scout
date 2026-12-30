import {
  createCoverLetterPdf,
  createTailoredCvPdf,
  type CoverLetterPdfParams,
} from '../../shared/pdfBuilder.ts';
import type { TailoredCV } from '../../shared/types.ts';

export function downloadTailoredCvPdf(cv: TailoredCV, targetCompany: string): void {
  const { doc, fileName } = createTailoredCvPdf(cv, targetCompany);
  doc.save(fileName);
}

export function downloadCoverLetterPdf(params: CoverLetterPdfParams): void {
  const { doc, fileName } = createCoverLetterPdf(params);
  doc.save(fileName);
}
