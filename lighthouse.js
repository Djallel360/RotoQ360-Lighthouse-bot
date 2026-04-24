import lighthouse from 'lighthouse';
import * as chromeLauncher from 'chrome-launcher';
import { spawnSync } from 'child_process';

const TARGET_URL = process.env.TARGET_URL || 'https://rotoq360.com/';
const CLICKUP_TOKEN = process.env.CLICKUP_TOKEN;
const CLICKUP_CHANNEL_ID = process.env.CLICKUP_CHANNEL_ID;
const CLICKUP_WORKSPACE_ID = process.env.CLICKUP_WORKSPACE_ID;

if (!CLICKUP_TOKEN || !CLICKUP_CHANNEL_ID || !CLICKUP_WORKSPACE_ID) {
  console.error('Missing CLICKUP_TOKEN, CLICKUP_CHANNEL_ID, or CLICKUP_WORKSPACE_ID environment variable');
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

// Upload HTML to pagedrop.io by shelling out to curl. Node's fetch gets blocked
// by TLS fingerprinting; curl is what their docs explicitly recommend.
function uploadToPagedrop(htmlContent) {
  const payload = JSON.stringify({
    html: htmlContent,
    ttl: '3d', // options: '1h', '1d', '3d', 'once'
  });

  const result = spawnSync(
    'curl',
    [
      '-s', // silent (no progress bar)
      '-X', 'POST',
      'https://pagedrop.io/api/upload',
      '-H', 'Content-Type: application/json',
      '--data-binary', '@-', // read body from stdin
    ],
    {
      input: payload,
      encoding: 'utf8',
      maxBuffer: 50 * 1024 * 1024, // Lighthouse reports can be a few MB
    }
  );

  if (result.status !== 0) {
    throw new Error(`curl exited with status ${result.status}: ${result.stderr}`);
  }

  let data;
  try {
    data = JSON.parse(result.stdout);
  } catch {
    throw new Error(`Failed to parse pagedrop response: ${result.stdout}`);
  }

  if (data.error || data.success === false) {
    throw new Error(`Pagedrop upload failed: ${JSON.stringify(data)}`);
  }

  const url = data.url || data.data?.url || data.shareUrl || data.link;
  if (!url) {
    throw new Error(`Pagedrop response missing URL: ${JSON.stringify(data)}`);
  }
  return url;
}

async function postToClickUp(scores, reportUrl) {
  const content =
    `**Daily Lighthouse report for [${TARGET_URL}](${TARGET_URL})**\n` +
    `- Performance: ${scores.performance}\n` +
    `- Accessibility: ${scores.accessibility}\n` +
    `- Best Practices: ${scores.bestPractices}\n` +
    `- SEO: ${scores.seo}\n` +
    `- LCP: ${scores.lcp} ms\n` +
    `- INP: ${scores.inp} ms\n` +
    `- CLS: ${scores.cls}\n` +
    `- [HTML Report](${reportUrl})`;

  const response = await fetch(
    `https://api.clickup.com/api/v3/workspaces/${CLICKUP_WORKSPACE_ID}/chat/channels/${CLICKUP_CHANNEL_ID}/messages`,
    {
      method: 'POST',
      headers: {
        Authorization: CLICKUP_TOKEN,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        type: 'message',
        content,
        content_format: 'text/md',
      }),
    }
  );

  if (!response.ok) {
    throw new Error(`ClickUp chat post failed: ${response.status} ${await response.text()}`);
  }
}

(async () => {
  try {
    console.log(`Running Lighthouse for ${TARGET_URL}...`);
    const { html, scores } = await runLighthouse();

    console.log('Scores:', scores);

    console.log('Uploading HTML report to pagedrop.io (via curl)...');
    const reportUrl = uploadToPagedrop(html);
    console.log(`Report uploaded: ${reportUrl}`);

    console.log('Posting to ClickUp...');
    await postToClickUp(scores, reportUrl);

    console.log('Done.');
  } catch (err) {
    console.error('Failed:', err);
    process.exit(1);
  }
})();