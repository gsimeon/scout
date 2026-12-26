import type { ApplicationFormFields } from '../../shared/types.ts';

export function getDirectApplyUrl(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;

    // Lever postings support jumping straight to the /apply form
    if (parsed.hostname.endsWith('lever.co')) {
      const cleanPath = parsed.pathname.replace(/\/+$/, '');
      if (!cleanPath.endsWith('/apply') && cleanPath.split('/').filter(Boolean).length >= 2) {
        parsed.pathname = `${cleanPath}/apply`;
      }
      return parsed.toString();
    }

    // Greenhouse boards jump directly to the embedded application form anchor
    if (parsed.hostname.endsWith('greenhouse.io') && !parsed.hash) {
      parsed.hash = 'app';
      return parsed.toString();
    }

    // Ashby postings accept /application
    if (parsed.hostname.endsWith('ashbyhq.com')) {
      const cleanPath = parsed.pathname.replace(/\/+$/, '');
      if (!cleanPath.endsWith('/application') && cleanPath.split('/').filter(Boolean).length >= 2) {
        parsed.pathname = `${cleanPath}/application`;
      }
      return parsed.toString();
    }

    return parsed.toString();
  } catch {
    return null;
  }
}

export function buildAutofillScript(
  fields: ApplicationFormFields | undefined,
  fullNameFallback: string,
  coverNote: string
): string {
  const safeParts = fullNameFallback.trim().split(/\s+/);
  const data = {
    firstName: fields?.firstName || safeParts[0] || '',
    lastName: fields?.lastName || safeParts.slice(1).join(' ') || '',
    fullName: [fields?.firstName, fields?.lastName].filter(Boolean).join(' ') || fullNameFallback || '',
    email: fields?.email || '',
    phone: fields?.phone || '',
    location: fields?.location || '',
    linkedin: fields?.linkedinUrl || '',
    github: fields?.githubUrl || '',
    portfolio: fields?.portfolioUrl || '',
    coverNote: coverNote || '',
    whyThisRole: fields?.whyThisRole || coverNote || '',
  };

  // Safe JSON serialization ensures user/CV text cannot break out of the data literal
  const serialized = JSON.stringify(data).replace(/</g, '\\u003c');

  return `(() => {
  const d = ${serialized};
  const setVal = (el, val) => {
    if (!el || !val || el.value) return false;
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const desc = Object.getOwnPropertyDescriptor(proto, 'value');
    if (desc && desc.set) desc.set.call(el, val);
    else el.value = val;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    el.style.outline = '2px solid #10b981';
    el.style.outlineOffset = '1px';
    return true;
  };
  const rules = [
    [/first.?name|given.?name/i, d.firstName],
    [/last.?name|family.?name|surname/i, d.lastName],
    [/^name$|full.?name|your.?name/i, d.fullName],
    [/e-?mail/i, d.email],
    [/phone|mobile|tel/i, d.phone],
    [/linkedin/i, d.linkedin],
    [/github/i, d.github],
    [/portfolio|website|personal.?url|blog/i, d.portfolio],
    [/location|city|country|address/i, d.location],
    [/cover.?letter|cover.?note|additional.?info|comments/i, d.coverNote],
    [/why.*(work|role|company|join|interest)|tell us about/i, d.whyThisRole],
  ];
  let filled = 0;
  const inputs = Array.from(document.querySelectorAll('input, textarea')).filter(
    (el) => !['hidden', 'file', 'submit', 'button', 'checkbox', 'radio'].includes((el.type || '').toLowerCase())
  );
  for (const el of inputs) {
    const label = el.labels?.[0]?.innerText || '';
    const key = [el.name, el.id, el.placeholder, el.getAttribute('aria-label'), el.getAttribute('autocomplete'), label].join(' ');
    for (const [re, val] of rules) {
      if (val && re.test(key) && setVal(el, val)) {
        filled++;
        break;
      }
    }
  }
  const resumeInput = document.querySelector('input[type="file"]');
  if (resumeInput) resumeInput.scrollIntoView({ behavior: 'smooth', block: 'center' });
  console.log('[Scout Auto-Fill] Filled ' + filled + ' field(s). Attach your tailored PDF CV, complete any required dropdowns/CAPTCHA, review, and click Submit.');
})();`;
}
