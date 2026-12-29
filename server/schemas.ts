import { z } from 'zod';

export const regionFocusSchema = z.enum([
  'nigeria_west_africa',
  'all_africa',
  'africa_friendly_remote',
  'worldwide',
]);

export const jobCategorySchema = z.enum([
  'all',
  'software-dev',
  'design',
  'writing',
  'customer-support',
  'marketing',
  'sales',
  'product',
  'data',
  'ops',
]);

export const huntSchema = z.object({
  greenhouseSlugs: z.string().max(600).optional(),
  leverSlugs: z.string().max(600).optional(),
  ashbySlugs: z.string().max(600).optional(),
  query: z.string().max(120).optional(),
  category: jobCategorySchema.optional(),
  regionFocus: regionFocusSchema.optional(),
  forceRefresh: z.boolean().optional(),
});

export const manualJobSchema = z
  .object({
    url: z.string().max(1200).optional(),
    title: z.string().max(220).optional(),
    company: z.string().max(160).optional(),
    location: z.string().max(200).optional(),
    description: z.string().max(12000).optional(),
  })
  .refine(
    (data) => Boolean((data.url && data.url.trim().length > 0) || (data.description && data.description.trim().length >= 40)),
    {
      message: 'Provide a job posting URL or paste at least 40 characters of the job description.',
    }
  );

export const webSearchSchema = z.object({
  query: z.string().trim().min(2, 'Enter a role or keyword (at least 2 characters).').max(120),
  regionFocus: regionFocusSchema.default('nigeria_west_africa'),
  category: jobCategorySchema.optional(),
});

export const matchSchema = z.object({
  cvText: z.string().min(40, 'Please provide your CV text (at least 40 characters).').max(30000),
  workModePreference: z.enum(['remote', 'hybrid', 'any']).default('remote'),
  rejectionReasons: z.array(z.string().max(200)).max(40).default([]),
  includeRestricted: z.boolean().optional().default(false),
});

export const applyPackSchema = z.object({
  cvText: z.string().min(40).max(30000),
  job: z.object({
    title: z.string().min(1).max(220),
    company: z.string().min(1).max(160),
    location: z.string().max(200).default(''),
    clean_summary: z.string().max(1200).default(''),
    description: z.string().max(6000).default(''),
    url: z.string().max(1000).default(''),
  }),
  gapQuestion: z.string().max(600).optional(),
  gapAnswer: z.string().max(3000).optional(),
});

export const parseCvSchema = z.object({
  fileName: z.string().min(1).max(255),
  mimeType: z.string().max(120).optional(),
  base64Data: z.string().min(1).max(12_000_000),
});

export const markAppliedSchema = z.object({
  packId: z.string().trim().min(1).max(120).optional(),
});

