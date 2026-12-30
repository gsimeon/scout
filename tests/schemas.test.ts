import { describe, expect, it } from 'vitest';
import {
  applyPackSchema,
  huntSchema,
  interviewAnswerSchema,
  interviewStartSchema,
  manualJobSchema,
  markAppliedSchema,
  matchSchema,
  parseCvSchema,
  voiceTranslateSchema,
  webSearchSchema,
} from '../server/schemas.ts';

describe('Zod request schemas', () => {
  describe('huntSchema', () => {
    it('accepts empty payload and optional slug strings', () => {
      expect(huntSchema.safeParse({}).success).toBe(true);
      const parsed = huntSchema.safeParse({
        greenhouseSlugs: 'monzo,stripe',
        leverSlugs: 'unlimit',
        ashbySlugs: 'linear',
        forceRefresh: true,
      });
      expect(parsed.success).toBe(true);
    });

    it('rejects slug lists over 600 characters and non-boolean forceRefresh', () => {
      expect(huntSchema.safeParse({ greenhouseSlugs: 'a'.repeat(601) }).success).toBe(false);
      expect(huntSchema.safeParse({ forceRefresh: 'yes' }).success).toBe(false);
    });
  });

  describe('manualJobSchema', () => {
    it('accepts URL-only or description >= 40 characters', () => {
      expect(manualJobSchema.safeParse({ url: 'https://www.jobberman.com/listings/abc' }).success).toBe(true);
      expect(
        manualJobSchema.safeParse({
          description: 'Full-stack TypeScript engineer building fintech payment APIs across West Africa.',
        }).success
      ).toBe(true);
    });

    it('rejects when both URL is missing and description is under 40 chars', () => {
      expect(manualJobSchema.safeParse({}).success).toBe(false);
      expect(manualJobSchema.safeParse({ description: 'Too short' }).success).toBe(false);
    });
  });

  describe('webSearchSchema', () => {
    it('applies default regionFocus and rejects 1-character queries', () => {
      const parsed = webSearchSchema.safeParse({ query: 'Product Designer' });
      expect(parsed.success).toBe(true);
      if (parsed.success) {
        expect(parsed.data.regionFocus).toBe('nigeria_west_africa');
      }
      expect(webSearchSchema.safeParse({ query: 'a' }).success).toBe(false);
    });
  });

  describe('matchSchema', () => {
    const validCv = 'Senior TypeScript engineer with 7 years building APIs and distributed systems.';

    it('applies defaults for workModePreference, rejectionReasons, and includeRestricted', () => {
      const parsed = matchSchema.safeParse({ cvText: validCv });
      expect(parsed.success).toBe(true);
      if (parsed.success) {
        expect(parsed.data.workModePreference).toBe('remote');
        expect(parsed.data.rejectionReasons).toEqual([]);
        expect(parsed.data.includeRestricted).toBe(false);
      }
    });

    it('rejects short CVs and invalid workModePreference values', () => {
      expect(matchSchema.safeParse({ cvText: 'Too short' }).success).toBe(false);
      expect(
        matchSchema.safeParse({ cvText: validCv, workModePreference: 'freelance' }).success
      ).toBe(false);
    });

    it('caps rejectionReasons array length at 40', () => {
      const reasons = Array.from({ length: 41 }, (_, i) => `reason-${i}`);
      expect(matchSchema.safeParse({ cvText: validCv, rejectionReasons: reasons }).success).toBe(false);
    });
  });

  describe('applyPackSchema', () => {
    const validCv = 'Product designer with 6 years shipping SaaS web and mobile workflows.';

    it('accepts valid apply pack payload with default empty optional job fields', () => {
      const parsed = applyPackSchema.safeParse({
        cvText: validCv,
        job: { title: 'Staff Designer', company: 'Linear' },
        gapQuestion: 'Tell us about a systems project.',
        gapAnswer: 'Led the design system migration across 4 product squads.',
      });
      expect(parsed.success).toBe(true);
      if (parsed.success) {
        expect(parsed.data.job.location).toBe('');
        expect(parsed.data.job.description).toBe('');
      }
    });

    it('rejects missing job title or company', () => {
      expect(
        applyPackSchema.safeParse({ cvText: validCv, job: { title: '', company: 'Linear' } }).success
      ).toBe(false);
      expect(
        applyPackSchema.safeParse({ cvText: validCv, job: { title: 'Designer', company: '' } }).success
      ).toBe(false);
    });
  });

  describe('parseCvSchema', () => {
    it('accepts valid file metadata and base64 payload', () => {
      const parsed = parseCvSchema.safeParse({
        fileName: 'resume.pdf',
        mimeType: 'application/pdf',
        base64Data: 'JVBERi0xLjQK',
      });
      expect(parsed.success).toBe(true);
    });

    it('rejects empty fileName or empty base64Data', () => {
      expect(parseCvSchema.safeParse({ fileName: '', base64Data: 'abc' }).success).toBe(false);
      expect(parseCvSchema.safeParse({ fileName: 'cv.pdf', base64Data: '' }).success).toBe(false);
    });
  });

  describe('markAppliedSchema', () => {
    it('accepts optional packId and rejects overly long or empty packId', () => {
      expect(markAppliedSchema.safeParse({}).success).toBe(true);
      expect(markAppliedSchema.safeParse({ packId: 'pack_abc123' }).success).toBe(true);
      expect(markAppliedSchema.safeParse({ packId: '' }).success).toBe(false);
      expect(markAppliedSchema.safeParse({ packId: 'a'.repeat(121) }).success).toBe(false);
    });
  });

  describe('interviewStartSchema & interviewAnswerSchema', () => {
    const validCv = 'Senior TypeScript engineer with 7 years building APIs and cloud services.';
    const validJob = { title: 'Staff Engineer', company: 'Monzo' };

    it('accepts valid interview start payload with defaults', () => {
      const parsed = interviewStartSchema.safeParse({ cvText: validCv, job: validJob });
      expect(parsed.success).toBe(true);
      if (parsed.success) {
        expect(parsed.data.mode).toBe('behavioral');
        expect(parsed.data.totalQuestions).toBe(4);
      }
    });

    it('accepts text or audio interview answers and rejects empty both', () => {
      expect(
        interviewAnswerSchema.safeParse({
          cvText: validCv,
          job: validJob,
          mode: 'technical',
          question: 'How would you scale a webhook ingestion pipeline?',
          answerText: 'I would use an idempotent queue backed by retries and dead-letter monitoring.',
        }).success
      ).toBe(true);

      expect(
        interviewAnswerSchema.safeParse({
          cvText: validCv,
          job: validJob,
          mode: 'behavioral',
          question: 'Tell me about a tough trade-off you led.',
          audioBase64: 'A'.repeat(150),
          audioMimeType: 'audio/ogg',
        }).success
      ).toBe(true);

      expect(
        interviewAnswerSchema.safeParse({
          cvText: validCv,
          job: validJob,
          mode: 'behavioral',
          question: 'Tell me about a tough trade-off you led.',
        }).success
      ).toBe(false);
    });
  });

  describe('voiceTranslateSchema', () => {
    it('accepts valid base64 audio and defaults targetLanguage to English', () => {
      const parsed = voiceTranslateSchema.safeParse({
        audioBase64: 'A'.repeat(150),
        audioMimeType: 'audio/ogg',
      });
      expect(parsed.success).toBe(true);
      if (parsed.success) {
        expect(parsed.data.targetLanguage).toBe('English');
      }
    });

    it('accepts custom target language and rejects empty/too-short audio', () => {
      expect(
        voiceTranslateSchema.safeParse({
          audioBase64: 'A'.repeat(150),
          targetLanguage: 'Yoruba',
        }).success
      ).toBe(true);
      expect(voiceTranslateSchema.safeParse({ audioBase64: 'too-short' }).success).toBe(false);
    });
  });
});
