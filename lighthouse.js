import lighthouse from 'lighthouse';
import * as chromeLauncher from 'chrome-launcher';

const TARGET_URL = process.env.TARGET_URL || 'https://www.rotoq.com/';
const CLICKUP_TOKEN = process.env.CLICKUP_TOKEN;
const CLICKUP_LIST_ID = process.env.CLICKUP_LIST_ID;

if (!CLICKUP_TOKEN || !CLICKUP_LIST_ID) {
  console.error('Missing CLICKUP_TOKEN or CLICKUP_LIST_ID environment variable');
  process.exit(1);
}

async function runLighthouse() {
  const chrome = await chromeLauncher.launch({
    chromeFlags: ['--headless=new', '--no-sandbox', '--disable-gpu'],
  });

  try {
    const result = await lighthouse(TARGET_URL, {
      logLevel: 'error',
      output: 'html',
      onlyCategories: ['performance', 'accessibility', 'best-practices', 'seo'],
      port: chrome.port,
    });

    const lhr = result.lhr;

    return {
      html: result.report, // HTML string
      scores: {
        performance: Math.round(lhr.categories.performance.score * 100),
        accessibility: Math.round(lhr.categories.accessibility.score * 100),
        bestPractices: Math.round(lhr.categories['best-practices'].score * 100),
        seo: Math.round(lhr.categories.seo.score * 100),
        lcp: Math.round(lhr.audits['largest-contentful-paint'].numericValue),
        inp: Math.round(lhr.audits['interaction-to-next-paint']?.numericValue ?? 0),
        cls: Number(lhr.audits['cumulative-layout-shift'].numericValue.toFixed(3)),
      },
    };
  } finally {
    await chrome.kill();
  }
}

// Uploads the HTML report to pagedrop.io. Public API, no auth required.
// See: https://pagedrop.io/  (POST /api/upload, body: { html, ttl })
async function uploadToPagedrop(htmlContent) {
  const response = await fetch('https://pagedrop.io/api/upload', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'User-Agent': 'rotoq-lighthouse-bot/1.0 (GitHub Actions)',
    },
    body: JSON.stringify({
      html: htmlContent,
      ttl: '3d', // options: '1h', '1d', '3d', 'once'
    }),
  });

  if (!response.ok) {
    throw new Error(`Pagedrop upload failed: ${response.status} ${await response.text()}`);
  }

  const data = await response.json();
  // Response typically includes a `url` field like https://slug.pagedrop.io
  // Fall back to other common field names just in case the schema varies.
  const url = data.url || data.shareUrl || data.link;
  if (!url) {
    throw new Error(`Pagedrop response missing URL field: ${JSON.stringify(data)}`);
  }
  return url;
}

async function postToClickUp(scores, reportUrl) {
  const date = new Date().toISOString().split('T')[0]; // YYYY-MM-DD

  const description =
    `Daily Lighthouse report for [${TARGET_URL}](${TARGET_URL})\n\n` +
    `- Performance: ${scores.performance}\n` +
    `- Accessibility: ${scores.accessibility}\n` +
    `- Best Practices: ${scores.bestPractices}\n` +
    `- SEO: ${scores.seo}\n` +
    `- LCP: ${scores.lcp} ms\n` +
    `- INP: ${scores.inp} ms\n` +
    `- CLS: ${scores.cls}\n` +
    `- [HTML Report](${reportUrl})`;

  const response = await fetch(
    `https://api.clickup.com/api/v2/list/${CLICKUP_LIST_ID}/task`,
    {
      method: 'POST',
      headers: {
        Authorization: CLICKUP_TOKEN,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        name: `Daily Lighthouse report — ${date}`,
        markdown_description: description,
      }),
    }
  );

  if (!response.ok) {
    throw new Error(`ClickUp post failed: ${response.status} ${await response.text()}`);
  }
}

(async () => {
  try {
    console.log(`Running Lighthouse for ${TARGET_URL}...`);
    const { html, scores } = await runLighthouse();

    console.log('Scores:', scores);

    console.log('Uploading HTML report to pagedrop.io...');
    const reportUrl = await uploadToPagedrop(html);

    console.log('Posting to ClickUp...');
    await postToClickUp(scores, reportUrl);

    console.log('Done.');
  } catch (err) {
    console.error('Failed:', err);
    process.exit(1);
  }
})();