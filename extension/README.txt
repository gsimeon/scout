Scout Auto-Fill Chrome Extension (Manifest V3)
==============================================

Install in Chrome (takes ~30 seconds):
1. Unzip this folder somewhere permanent on your computer.
2. Open Chrome and go to: chrome://extensions
3. Turn ON "Developer mode" (top-right toggle).
4. Click "Load unpacked" and select the unzipped folder containing manifest.json.
5. Click the puzzle-piece icon in Chrome's toolbar and pin "Scout Auto-Fill".

How to use:
- Option A (Telegram -> Browser Sync): Run /hunt, /matches, and /apply <job_id>
  (or tap Prepare / Apply) in Telegram. Open the employer's application form
  (Greenhouse, Lever, Ashby, etc.), click the Scout extension icon, and tap
  "Pull Latest Pack from Scout". It auto-matches your open tab, fills standard
  fields and custom Q&A textareas, and gives 1-click Copy cards for extras.
- Option B (Any job tab): Paste your CV once in the extension and click Save.
  On any open job application form, click "Tailor Current Tab & Fill Form".
  It calls Scout's /api/apply-pack endpoint and fills matching fields directly.
- After you submit: Click "Mark Applied" in the extension (or Telegram) to
  log the application and send a confirmation back to your Telegram chat.

Safety note:
- Scout never auto-clicks Submit. Attach your tailored PDF CV, complete any
  required dropdowns/EEO/CAPTCHA fields, review, and click Submit yourself.
- No API keys are stored inside the extension.
