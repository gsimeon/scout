import {
  createCoverLetterPdf,
  createTailoredCvPdf,
  type CoverLetterPdfParams,
} from '../../shared/pdfBuilder.ts';
import type { TailoredCV } from '../../shared/types.ts';

export function buildTailoredCvPdfBuffer(
  cv: TailoredCV,
  targetCompany: string
): { buffer: Buffer; fileName: string } {
  const { doc, fileName } = createTailoredCvPdf(cv, targetCompany);
  return {
    buffer: Buffer.from(doc.output('arraybuffer')),
    fileName,
  };
}

export function buildCoverLetterPdfBuffer(
  params: CoverLetterPdfParams
): { buffer: Buffer; fileName: string } {
  const { doc, fileName } = createCoverLetterPdf(params);
  return {
    buffer: Buffer.from(doc.output('arraybuffer')),
    fileName,
  };
}
