import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const rulesPath = path.resolve(process.cwd(), 'firestore.rules');
const blueprintPath = path.resolve(process.cwd(), 'firebase-blueprint.json');
const rulesText = fs.readFileSync(rulesPath, 'utf8');
const blueprint = JSON.parse(fs.readFileSync(blueprintPath, 'utf8')) as {
  entities: Record<
    string,
    {
      properties: Record<string, { maxLength?: number; enum?: string[]; minLength?: number }>;
      required: string[];
    }
  >;
  firestore: Record<string, { schema: { $ref: string } }>;
};

describe('firestore.rules static security invariants', () => {
  it('uses rules_version 2 and enforces a global default-deny catch-all', () => {
    expect(rulesText).toMatch(/rules_version\s*=\s*'2';/);
    expect(rulesText).toMatch(/match\s*\/\{document=\*\*\}\s*\{\s*allow read, write: if false;\s*\}/);
  });

  it('contains no open read/write wildcards', () => {
    expect(rulesText).not.toMatch(/allow\s+(read|write|get|list|create|update|delete)\s*:\s*if\s+true\s*;/);
  });

  it('restricts writes to verified owners and prevents client admin creation', () => {
    expect(rulesText).toContain('request.auth.token.email_verified == true');
    expect(rulesText).toMatch(/match\s*\/admins\/\{adminId\}\s*\{[\s\S]*allow list:\s*if false;[\s\S]*allow write:\s*if false;/);
    expect(rulesText).toContain("data.role == 'user'");
  });

  it('guards list queries with ownerId == userId and avoids isValidId on list', () => {
    const listLines = rulesText.split('\n').filter((line) => line.includes('allow list:'));
    expect(listLines.length).toBeGreaterThanOrEqual(4);
    for (const line of listLines) {
      expect(line).not.toContain('isValidId(');
      if (!line.includes('if false;')) {
        expect(line).toContain('resource.data.ownerId == userId');
      }
    }
  });

  it('prevents clients from spoofing server-verified job badges', () => {
    expect(rulesText).toContain("incoming().verificationStatus != 'verified'");
    expect(rulesText).toContain('incoming().verificationStatus == existing().verificationStatus');
    expect(rulesText).toContain('incoming().isSafe == existing().isSafe');
  });

  it('keeps blueprint max lengths synchronized with firestore.rules', () => {
    const appProps = blueprint.entities.ApplicationRecord.properties;
    expect(rulesText).toContain(`data.jobTitle.size() <= ${appProps.jobTitle.maxLength}`);
    expect(rulesText).toContain(`data.company.size() <= ${appProps.company.maxLength}`);
    expect(rulesText).toContain(`data.jobUrl.size() <= ${appProps.jobUrl.maxLength}`);
    expect(rulesText).toContain(`isOptionalString(data, 'notes', ${appProps.notes.maxLength})`);

    const privProps = blueprint.entities.UserPrivateData.properties;
    expect(rulesText).toContain(`data.cvText.size() <= ${privProps.cvText.maxLength}`);
    expect(rulesText).toContain(`isOptionalString(data, 'email', ${privProps.email.maxLength})`);
    expect(rulesText).toContain(`data.translationTargetLanguage.size() <= ${privProps.translationTargetLanguage.maxLength}`);
  });
});
