const DEFAULT_SERVER_URL = '';

const serverUrlInput = document.getElementById('serverUrl');
const accessTokenInput = document.getElementById('accessToken');
const cvTextInput = document.getElementById('cvText');
const saveCvBtn = document.getElementById('saveCvBtn');
const pullLatestBtn = document.getElementById('pullLatestBtn');
const tailorFillBtn = document.getElementById('tailorFillBtn');
const fillOnlyBtn = document.getElementById('fillOnlyBtn');
const copyCoverBtn = document.getElementById('copyCoverBtn');
const copyWhyBtn = document.getElementById('copyWhyBtn');
const statusBox = document.getElementById('statusBox');
const packPreview = document.getElementById('packPreview');
const packQueueWrap = document.getElementById('packQueueWrap');
const packQueueSelect = document.getElementById('packQueueSelect');
const packRoleEl = document.getElementById('packRole');
const packBadgeEl = document.getElementById('packBadge');
const packCompanyEl = document.getElementById('packCompany');
const packHeadlineEl = document.getElementById('packHeadline');
const markAppliedBtn = document.getElementById('markAppliedBtn');
const smartAnswersWrap = document.getElementById('smartAnswersWrap');
const smartAnswersList = document.getElementById('smartAnswersList');
const packJsonInput = document.getElementById('packJsonInput');
const loadJsonBtn = document.getElementById('loadJsonBtn');

let currentPackData = null;
let packQueue = [];

function setStatus(message, tone = 'info') {
  statusBox.textContent = message;
  statusBox.className = `status${tone === 'ok' ? ' ok' : tone === 'err' ? ' err' : ''}`;
}

function setBusy(busy) {
  pullLatestBtn.disabled = busy;
  tailorFillBtn.disabled = busy;
  fillOnlyBtn.disabled = busy;
  if (markAppliedBtn) markAppliedBtn.disabled = busy || currentPackData?.status === 'applied';
  if (loadJsonBtn) loadJsonBtn.disabled = busy;
}

async function parseScoutJsonResponse(res) {
  const ct = (res.headers.get('content-type') || '').toLowerCase();
  if (res.redirected || !ct.includes('application/json')) {
    throw new Error(
      'Preview login blocked direct access. Publish the app for 1-click pull, OR paste your pack JSON below (from Copy Pack JSON or Telegram /packjson).'
    );
  }
  return res.json();
}

function normalizeServerUrl(raw) {
  const trimmed = (raw || '').trim().replace(/\/+$/, '');
  if (!trimmed) throw new Error('Enter your Scout App URL first.');
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('Scout App URL must be a valid https:// or http:// address.');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Scout App URL must start with https:// or http://.');
  }
  return parsed.origin;
}

function buildHeaders(extra = {}) {
  const headers = { ...extra };
  const token = (accessTokenInput?.value || '').trim();
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

function renderQueue(queue, activeId) {
  packQueue = Array.isArray(queue) ? queue.filter((item) => item && item.pack) : [];
  if (!packQueueWrap || !packQueueSelect) return;
  if (packQueue.length <= 1) {
    packQueueWrap.classList.add('hidden');
    return;
  }
  packQueueSelect.innerHTML = '';
  for (const item of packQueue) {
    const opt = document.createElement('option');
    opt.value = item.id || `${item.company}|${item.jobTitle}`;
    const srcTag = item.source === 'telegram' ? '[TG] ' : '';
    const statusTag = item.status === 'applied' ? ' (Applied)' : '';
    opt.textContent = `${srcTag}${item.jobTitle} · ${item.company}${statusTag}`;
    if (activeId && opt.value === activeId) {
      opt.selected = true;
    }
    packQueueSelect.appendChild(opt);
  }
  packQueueWrap.classList.remove('hidden');
}

function renderSmartAnswers(entry) {
  if (!smartAnswersWrap || !smartAnswersList) return;
  const qaItems = Array.isArray(entry?.pack?.form_fields?.smartAnswers)
    ? entry.pack.form_fields.smartAnswers.filter((qa) => qa && qa.question && qa.answer)
    : [];
  smartAnswersList.innerHTML = '';
  if (qaItems.length === 0) {
    smartAnswersWrap.classList.add('hidden');
    return;
  }
  for (const qa of qaItems) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'qa-item';
    const qEl = document.createElement('span');
    qEl.className = 'qa-q';
    qEl.textContent = qa.question;
    const aEl = document.createElement('span');
    aEl.className = 'qa-a';
    aEl.textContent = qa.answer;
    btn.appendChild(qEl);
    btn.appendChild(aEl);
    btn.addEventListener('click', async () => {
      await navigator.clipboard.writeText(qa.answer);
      setStatus(`Copied answer for: "${qa.question.slice(0, 48)}..."`, 'ok');
    });
    smartAnswersList.appendChild(btn);
  }
  smartAnswersWrap.classList.remove('hidden');
}

function renderPack(entry) {
  currentPackData = entry;
  if (!entry || !entry.pack) {
    packPreview.classList.add('hidden');
    return;
  }
  packRoleEl.textContent = entry.jobTitle || 'Selected Role';
  const sourceLabel =
    entry.source === 'telegram'
      ? 'Prepared via Telegram'
      : entry.source === 'extension'
        ? 'Tailored from tab'
        : 'Prepared in Scout';
  packCompanyEl.textContent = [entry.company, sourceLabel].filter(Boolean).join(' · ');
  packHeadlineEl.textContent = entry.pack.tailored_cv?.headline || '';
  if (packBadgeEl) {
    const isApplied = entry.status === 'applied';
    packBadgeEl.textContent = isApplied ? 'Applied' : 'Ready';
    packBadgeEl.className = isApplied ? 'badge applied' : 'badge';
  }
  if (markAppliedBtn) {
    markAppliedBtn.textContent = entry.status === 'applied' ? 'Applied ✓' : 'Mark Applied';
    markAppliedBtn.disabled = entry.status === 'applied';
  }
  renderSmartAnswers(entry);
  packPreview.classList.remove('hidden');
}

function buildFillPayload(entry) {
  const pack = entry?.pack || {};
  const f = pack.form_fields || {};
  const fullName =
    [f.firstName, f.lastName].filter(Boolean).join(' ') ||
    pack.tailored_cv?.fullName ||
    '';
  const parts = fullName.trim().split(/\s+/);
  return {
    firstName: f.firstName || parts[0] || '',
    lastName: f.lastName || parts.slice(1).join(' ') || '',
    fullName,
    email: f.email || '',
    phone: f.phone || '',
    location: f.location || '',
    linkedin: f.linkedinUrl || '',
    github: f.githubUrl || '',
    portfolio: f.portfolioUrl || '',
    coverNote: pack.cover_note || '',
    whyThisRole: f.whyThisRole || pack.cover_note || '',
    smartAnswers: Array.isArray(f.smartAnswers)
      ? f.smartAnswers.filter((qa) => qa && qa.question && qa.answer)
      : [],
  };
}

// Injected into the active job tab via chrome.scripting.executeScript (isolated function).
function fillActiveTabForm(d) {
  const setVal = (el, val) => {
    if (!el || !val || (typeof el.value === 'string' && el.value.trim().length > 0)) {
      return false;
    }
    const proto =
      el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const desc = Object.getOwnPropertyDescriptor(proto, 'value');
    if (desc && desc.set) {
      desc.set.call(el, val);
    } else {
      el.value = val;
    }
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    el.dispatchEvent(new Event('blur', { bubbles: true }));
    el.style.outline = '2px solid #10b981';
    el.style.outlineOffset = '1px';
    return true;
  };

  const rules = [
    [/first.?name|given.?name|fname/i, d.firstName],
    [/last.?name|family.?name|surname|lname/i, d.lastName],
    [/^name$|full.?name|your.?name|candidate.?name/i, d.fullName],
    [/e-?mail/i, d.email],
    [/phone|mobile|tel/i, d.phone],
    [/linkedin/i, d.linkedin],
    [/github/i, d.github],
    [/portfolio|website|personal.?url|blog|other.?url/i, d.portfolio],
    [/location|city|country|address|current.?location/i, d.location],
    [/cover.?letter|cover.?note|additional.?info|comments|summary/i, d.coverNote],
    [/why.*(work|role|company|join|interest)|tell us about|message to/i, d.whyThisRole],
  ];

  const isVisible = (el) => {
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 && !el.disabled && !el.readOnly;
  };

  let filled = 0;
  const inputs = Array.from(document.querySelectorAll('input, textarea')).filter((el) => {
    const type = (el.type || 'text').toLowerCase();
    return (
      !['hidden', 'file', 'submit', 'button', 'checkbox', 'radio', 'password', 'search'].includes(
        type
      ) && isVisible(el)
    );
  });

  const stopWords = new Set([
    'the', 'and', 'for', 'you', 'your', 'with', 'that', 'this', 'have', 'from', 'are', 'our',
    'what', 'how', 'why', 'please', 'share', 'about', 'can', 'will', 'any', 'tell', 'describe',
  ]);
  const tokenize = (str) =>
    (str || '')
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length >= 3 && !stopWords.has(w));

  const usedQaIndexes = new Set();
  for (const el of inputs) {
    const labelText = el.labels?.[0]?.innerText || '';
    const wrapperLabel =
      el.closest('label, .field, .application-question, [data-qa]')?.querySelector('label, .application-label')
        ?.innerText || '';
    const hint = [
      el.name,
      el.id,
      el.placeholder,
      el.getAttribute('aria-label'),
      el.getAttribute('autocomplete'),
      labelText,
      wrapperLabel,
    ]
      .filter(Boolean)
      .join(' ');

    let matched = false;
    for (const [regex, value] of rules) {
      if (value && regex.test(hint) && setVal(el, value)) {
        filled++;
        matched = true;
        break;
      }
    }

    // Best-effort custom ATS question matching using word overlap
    if (!matched && Array.isArray(d.smartAnswers) && d.smartAnswers.length > 0 && el.tagName === 'TEXTAREA') {
      const hintTokens = new Set(tokenize(`${labelText} ${wrapperLabel} ${el.placeholder || ''}`));
      if (hintTokens.size > 0) {
        let bestIdx = -1;
        let bestScore = 0;
        d.smartAnswers.forEach((qa, idx) => {
          if (usedQaIndexes.has(idx)) return;
          const qTokens = tokenize(qa.question);
          if (qTokens.length === 0) return;
          let overlap = 0;
          for (const wt of qTokens) {
            if (hintTokens.has(wt)) overlap++;
          }
          const score = overlap / Math.min(qTokens.length, hintTokens.size);
          if (overlap >= 2 && score >= 0.45 && score > bestScore) {
            bestScore = score;
            bestIdx = idx;
          }
        });
        if (bestIdx >= 0 && setVal(el, d.smartAnswers[bestIdx].answer)) {
          usedQaIndexes.add(bestIdx);
          filled++;
        }
      }
    }
  }

  const fileInput = document.querySelector('input[type="file"]');
  if (fileInput) {
    fileInput.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  return { filled, totalInputs: inputs.length, hasResumeInput: Boolean(fileInput) };
}

function readActiveTabJobContext() {
  const titleEl = document.querySelector('h1');
  const title = (titleEl?.innerText || document.title || '').trim().slice(0, 200);
  const host = window.location.hostname.replace(/^www\./, '');
  const company = host.split('.')[0] || host;
  const mainEl = document.querySelector('main, article, .content, #content') || document.body;
  const description = (mainEl?.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 5000);
  return {
    title: title || 'Open Role',
    company: company.charAt(0).toUpperCase() + company.slice(1),
    location: '',
    clean_summary: description.slice(0, 400),
    description,
    url: window.location.href,
  };
}

async function getActiveTab() {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  const tab = tabs?.[0];
  if (!tab?.id || !tab.url || (!tab.url.startsWith('https://') && !tab.url.startsWith('http://'))) {
    throw new Error('Open a job application page (https://...) in the active tab first.');
  }
  return tab;
}

async function injectAndFill(entry) {
  const tab = await getActiveTab();
  const payload = buildFillPayload(entry);
  const results = await chrome.scripting.executeScript({
    target: { tabId: tab.id, allFrames: true },
    func: fillActiveTabForm,
    args: [payload],
  });

  let totalFilled = 0;
  let totalInputs = 0;
  let foundResume = false;
  for (const r of results || []) {
    if (r?.result) {
      totalFilled += r.result.filled || 0;
      totalInputs += r.result.totalInputs || 0;
      if (r.result.hasResumeInput) foundResume = true;
    }
  }

  if (totalFilled > 0) {
    setStatus(
      `Filled ${totalFilled} field(s)${foundResume ? ' and scrolled to Resume upload' : ''}. Attach your PDF, check dropdowns/CAPTCHA, then click Submit.`,
      'ok'
    );
  } else if (totalInputs === 0) {
    setStatus(
      'No empty form fields detected on this page. Click the employer "Apply" button first so the application form is open.',
      'err'
    );
  } else {
    setStatus(
      `Found ${totalInputs} input(s), but none matched empty fields. Use the Copy buttons below for custom boxes.`,
      'info'
    );
  }
}

async function tryQuietSync(origin) {
  try {
    let tabUrlParam = '';
    try {
      const tab = await getActiveTab();
      tabUrlParam = `?url=${encodeURIComponent(tab.url)}`;
    } catch {
      // Ignore non-http tabs
    }
    const res = await fetch(`${origin}/api/extension/latest-pack${tabUrlParam}`, {
      method: 'GET',
      credentials: 'include',
      headers: buildHeaders(),
    });
    const ct = (res.headers.get('content-type') || '').toLowerCase();
    if (res.redirected || !ct.includes('application/json') || !res.ok) return;
    const data = await res.json();
    const chosen = data.matchedPack || data.latest;
    if (!chosen) return;
    await chrome.storage.local.set({ latestPack: chosen, packQueue: data.queue || [chosen] });
    renderQueue(data.queue || [chosen], chosen.id);
    renderPack(chosen);
    if (data.matchedPack) {
      setStatus(`Matched your open tab: ${chosen.jobTitle} at ${chosen.company}. Click "Fill Form Again" to inject.`, 'ok');
    } else if (chosen.source === 'telegram') {
      setStatus(`Synced latest Telegram pack: ${chosen.jobTitle} at ${chosen.company}.`, 'info');
    }
  } catch {
    // Stay silent on background open-check errors
  }
}

async function loadInitialState() {
  const stored = await chrome.storage.local.get(['serverUrl', 'accessToken', 'cvText', 'latestPack', 'packQueue']);
  const origin = stored.serverUrl || DEFAULT_SERVER_URL;
  serverUrlInput.value = origin;
  if (accessTokenInput) accessTokenInput.value = stored.accessToken || '';
  cvTextInput.value = stored.cvText || '';
  if (Array.isArray(stored.packQueue) && stored.packQueue.length > 0) {
    renderQueue(stored.packQueue, stored.latestPack?.id);
  }
  if (stored.latestPack) {
    renderPack(stored.latestPack);
  }
  if (origin) {
    void tryQuietSync(origin);
  }
}

if (packQueueSelect) {
  packQueueSelect.addEventListener('change', async () => {
    const val = packQueueSelect.value;
    const selected = packQueue.find(
      (item) => (item.id || `${item.company}|${item.jobTitle}`) === val
    );
    if (!selected) return;
    await chrome.storage.local.set({ latestPack: selected });
    renderPack(selected);
    setStatus(`Selected ${selected.jobTitle} at ${selected.company}. Click "Fill Form Again" to inject.`, 'info');
  });
}

saveCvBtn.addEventListener('click', async () => {
  await chrome.storage.local.set({
    serverUrl: serverUrlInput.value.trim(),
    accessToken: (accessTokenInput?.value || '').trim(),
    cvText: cvTextInput.value.trim(),
  });
  setStatus('Saved Scout URL, token, and CV locally in Chrome.', 'ok');
});

pullLatestBtn.addEventListener('click', async () => {
  setBusy(true);
  try {
    const origin = normalizeServerUrl(serverUrlInput.value);
    await chrome.storage.local.set({
      serverUrl: origin,
      accessToken: (accessTokenInput?.value || '').trim(),
    });
    setStatus('Pulling latest prepared pack from Scout / Telegram...');

    let tabUrlParam = '';
    try {
      const tab = await getActiveTab();
      tabUrlParam = `?url=${encodeURIComponent(tab.url)}`;
    } catch {
      // Ignore if not on an http(s) tab yet
    }

    const res = await fetch(`${origin}/api/extension/latest-pack${tabUrlParam}`, {
      method: 'GET',
      credentials: 'include',
      headers: buildHeaders(),
    });
    const data = await parseScoutJsonResponse(res);
    if (!res.ok) {
      throw new Error(data.error || `Server responded ${res.status}`);
    }
    const chosen = data.matchedPack || data.latest;
    if (!chosen) {
      throw new Error('No apply pack prepared yet. Send /apply in Telegram, run Prepare in Scout, or use Tailor Current Tab.');
    }

    const queue = Array.isArray(data.queue) && data.queue.length > 0 ? data.queue : [chosen];
    await chrome.storage.local.set({ latestPack: chosen, packQueue: queue });
    renderQueue(queue, chosen.id);
    renderPack(chosen);
    setStatus(
      `${data.matchedPack ? 'Matched open tab: ' : 'Loaded '}${chosen.jobTitle} at ${chosen.company}. Filling active tab...`
    );
    await injectAndFill(chosen);
  } catch (err) {
    setStatus(err instanceof Error ? err.message : 'Unable to pull latest pack.', 'err');
  } finally {
    setBusy(false);
  }
});

tailorFillBtn.addEventListener('click', async () => {
  setBusy(true);
  try {
    const origin = normalizeServerUrl(serverUrlInput.value);
    const cvText = cvTextInput.value.trim();
    if (cvText.length < 40) {
      throw new Error('Paste your CV text above (at least 40 characters) first.');
    }
    await chrome.storage.local.set({
      serverUrl: origin,
      accessToken: (accessTokenInput?.value || '').trim(),
      cvText,
    });

    const tab = await getActiveTab();
    setStatus('Reading current job page...');
    const [{ result: job }] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: readActiveTabJobContext,
    });

    setStatus(`Calling Scout /api/apply-pack for ${job.title}...`);
    const res = await fetch(`${origin}/api/apply-pack`, {
      method: 'POST',
      credentials: 'include',
      headers: buildHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ cvText, job }),
    });
    const pack = await parseScoutJsonResponse(res);
    if (!res.ok || !pack.tailored_cv || !pack.cover_note) {
      throw new Error(pack.error || 'Could not tailor application pack.');
    }

    const meta = pack._packMeta || {};
    const entry = {
      id: meta.id,
      status: meta.status || 'ready',
      source: meta.source || 'extension',
      jobTitle: job.title,
      company: job.company,
      jobUrl: job.url,
      pack,
      createdAt: new Date().toISOString(),
    };
    const nextQueue = [entry, ...packQueue.filter((item) => item.id !== entry.id)].slice(0, 15);
    await chrome.storage.local.set({ latestPack: entry, packQueue: nextQueue });
    renderQueue(nextQueue, entry.id);
    renderPack(entry);
    await injectAndFill(entry);
  } catch (err) {
    setStatus(err instanceof Error ? err.message : 'Tailor & fill failed.', 'err');
  } finally {
    setBusy(false);
  }
});

fillOnlyBtn.addEventListener('click', async () => {
  if (!currentPackData) return;
  setBusy(true);
  try {
    await injectAndFill(currentPackData);
  } catch (err) {
    setStatus(err instanceof Error ? err.message : 'Could not fill active tab.', 'err');
  } finally {
    setBusy(false);
  }
});

copyCoverBtn.addEventListener('click', async () => {
  const text = currentPackData?.pack?.cover_note;
  if (!text) return;
  await navigator.clipboard.writeText(text);
  setStatus('Cover note copied to clipboard.', 'ok');
});

copyWhyBtn.addEventListener('click', async () => {
  const text =
    currentPackData?.pack?.form_fields?.whyThisRole ||
    currentPackData?.pack?.cover_note;
  if (!text) return;
  await navigator.clipboard.writeText(text);
  setStatus('"Why this role" answer copied to clipboard.', 'ok');
});

if (markAppliedBtn) {
  markAppliedBtn.addEventListener('click', async () => {
    if (!currentPackData || currentPackData.status === 'applied') return;
    setBusy(true);
    try {
      const origin = normalizeServerUrl(serverUrlInput.value);
      const res = await fetch(`${origin}/api/extension/mark-applied`, {
        method: 'POST',
        credentials: 'include',
        headers: buildHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ packId: currentPackData.id }),
      });
      const data = await parseScoutJsonResponse(res);
      if (!res.ok) {
        throw new Error(data.error || `Server responded ${res.status}`);
      }
      const updated = data.pack || { ...currentPackData, status: 'applied' };
      const nextQueue = packQueue.map((item) => (item.id === updated.id ? updated : item));
      await chrome.storage.local.set({ latestPack: updated, packQueue: nextQueue });
      renderQueue(nextQueue, updated.id);
      renderPack(updated);
      setStatus(
        data.telegramNotified
          ? 'Marked Applied and sent confirmation to your Telegram chat!'
          : 'Marked Applied in Scout!',
        'ok'
      );
    } catch (err) {
      setStatus(err instanceof Error ? err.message : 'Unable to mark pack applied.', 'err');
    } finally {
      setBusy(false);
    }
  });
}

if (loadJsonBtn) {
  loadJsonBtn.addEventListener('click', async () => {
    setBusy(true);
    try {
      const raw = (packJsonInput?.value || '').trim();
      if (!raw) throw new Error('Paste the Scout Pack JSON first.');
      let parsed;
      try {
        parsed = JSON.parse(raw);
      } catch {
        throw new Error('That text is not valid JSON. Copy the full Pack JSON from Scout or /packjson.');
      }
      const entry = parsed?.latest?.pack
        ? parsed.latest
        : parsed?.pack
          ? parsed
          : parsed?.tailored_cv && parsed?.cover_note
            ? { jobTitle: 'Saved Role', company: '', jobUrl: '', pack: parsed }
            : null;
      if (!entry) {
        throw new Error('JSON is missing pack details (tailored_cv / cover_note).');
      }
      await chrome.storage.local.set({ latestPack: entry });
      renderPack(entry);
      setStatus(`Loaded ${entry.jobTitle || 'Pack'}${entry.company ? ` at ${entry.company}` : ''}. Filling form...`);
      await injectAndFill(entry);
    } catch (err) {
      setStatus(err instanceof Error ? err.message : 'Unable to load Pack JSON.', 'err');
    } finally {
      setBusy(false);
    }
  });
}

loadInitialState();
