import lighthouse from 'lighthouse';
import * as chromeLauncher from 'chrome-launcher';
import { writeFileSync, mkdirSync } from 'fs';
import { join } from 'path';

const TARGET_URL = process.env.TARGET_URL || 'https://rotoq360.com/';
const CLICKUP_TOKEN = process.env.CLICKUP_TOKEN;
const CLICKUP_CHANNEL_ID = process.env.CLICKUP_CHANNEL_ID;
const CLICKUP_WORKSPACE_ID = process.env.CLICKUP_WORKSPACE_ID;
// GitHub repo info is injected by Actions. Needed to build the public report URLs.
const GITHUB_REPOSITORY = process.env.GITHUB_REPOSITORY || ''; // "owner/repo"
const [REPO_OWNER, REPO_NAME] = GITHUB_REPOSITORY.split('/');

if (!CLICKUP_TOKEN || !CLICKUP_CHANNEL_ID || !CLICKUP_WORKSPACE_ID) {
  console.error('Missing CLICKUP_TOKEN, CLICKUP_CHANNEL_ID, or CLICKUP_WORKSPACE_ID environment variable');
  process.exit(1);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function runLighthouse(formFactor) {
  const chrome = await chromeLauncher.launch({
    chromeFlags: ['--headless=new', '--no-sandbox', '--disable-gpu'],
  });

  try {
    const result = await lighthouse(TARGET_URL, {
      logLevel: 'error',
      output: 'html',
      onlyCategories: ['performance', 'accessibility', 'best-practices', 'seo'],
      formFactor,
      // Desktop needs explicit screen + throttling settings, otherwise it
      // inherits mobile defaults (slow 4G + 4x CPU slowdown).
      screenEmulation:
        formFactor === 'desktop'
          ? { mobile: false, width: 1350, height: 940, deviceScaleFactor: 1, disabled: false }
          : undefined,
      throttling:
        formFactor === 'desktop'
          ? {
              rttMs: 40,
              throughputKbps: 10240,
              cpuSlowdownMultiplier: 1,
              requestLatencyMs: 0,
              downloadThroughputKbps: 0,
              uploadThroughputKbps: 0,
            }
          : undefined,
      port: chrome.port,
    });

    const lhr = result.lhr;

    if (lhr.runtimeError) {
      throw new Error(
        `Lighthouse ${formFactor} run failed: ${lhr.runtimeError.message} (code: ${lhr.runtimeError.code})`
      );
    }

    const lcpValue = lhr.audits['largest-contentful-paint']?.numericValue;
    const clsValue = lhr.audits['cumulative-layout-shift']?.numericValue;
    const inpValue = lhr.audits['interaction-to-next-paint']?.numericValue;

    return {
      html: result.report,
      scores: {
        performance: Math.round(lhr.categories.performance.score * 100),
        accessibility: Math.round(lhr.categories.accessibility.score * 100),
        bestPractices: Math.round(lhr.categories['best-practices'].score * 100),
        seo: Math.round(lhr.categories.seo.score * 100),
        lcp: Number.isFinite(lcpValue) ? Math.round(lcpValue) : 'n/a',
        inp: Number.isFinite(inpValue) ? Math.round(inpValue) : 0,
        cls: Number.isFinite(clsValue) ? Number(clsValue.toFixed(3)) : 'n/a',
      },
    };
  } finally {
    await chrome.kill();
  }
}

async function runLighthouseWithRetry(formFactor) {
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const result = await runLighthouse(formFactor);
      const looksBroken =
        result.scores.performance === 0 || result.scores.lcp === 'n/a';
      if (looksBroken && attempt === 1) {
        console.log(
          `${formFactor} run looked broken (perf=${result.scores.performance}, lcp=${result.scores.lcp}). Retrying once...`
        );
        await sleep(5000);
        continue;
      }
      return result;
    } catch (err) {
      if (attempt === 1) {
        console.log(`${formFactor} run threw: ${err.message}. Retrying once...`);
        await sleep(5000);
        continue;
      }
      throw err;
    }
  }
}

// Save the HTML report to the local reports/ folder. The GitHub Actions workflow
// commits this folder and GitHub Pages serves it, giving us permanent public URLs.
function saveReport(htmlContent, formFactor, date) {
  const dir = 'reports';
  mkdirSync(dir, { recursive: true });
  const filename = `${date}-${formFactor}.html`;
  const filepath = join(dir, filename);
  writeFileSync(filepath, htmlContent);

  // Public URL once GitHub Pages serves it.
  const publicUrl = `https://${REPO_OWNER}.github.io/${REPO_NAME}/reports/${filename}`;
  return { filepath, publicUrl };
}

function formatScoresBlock(label, scores, reportUrl) {
  return (
    `**${label}**\n` +
    `- Performance: ${scores.performance}\n` +
    `- Accessibility: ${scores.accessibility}\n` +
    `- Best Practices: ${scores.bestPractices}\n` +
    `- SEO: ${scores.seo}\n` +
    `- LCP: ${scores.lcp} ms\n` +
    `- INP: ${scores.inp} ms\n` +
    `- CLS: ${scores.cls}\n` +
    `- [HTML Report](${reportUrl})`
  );
}

async function postToClickUp(mobileResult, desktopResult) {
  const content =
    `**Daily Lighthouse report for [${TARGET_URL}](${TARGET_URL})**\n\n` +
    formatScoresBlock('📱 Mobile', mobileResult.scores, mobileResult.reportUrl) +
    `\n\n` +
    formatScoresBlock('💻 Desktop', desktopResult.scores, desktopResult.reportUrl);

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
    const date = new Date().toISOString().split('T')[0]; // YYYY-MM-DD

    console.log(`Running Lighthouse (mobile) for ${TARGET_URL}...`);
    const mobile = await runLighthouseWithRetry('mobile');
    console.log('Mobile scores:', mobile.scores);

    const mobileSaved = saveReport(mobile.html, 'mobile', date);
    console.log(`Mobile report saved to ${mobileSaved.filepath}`);
    console.log(`Mobile public URL: ${mobileSaved.publicUrl}`);

    console.log(`Running Lighthouse (desktop) for ${TARGET_URL}...`);
    const desktop = await runLighthouseWithRetry('desktop');
    console.log('Desktop scores:', desktop.scores);

    const desktopSaved = saveReport(desktop.html, 'desktop', date);
    console.log(`Desktop report saved to ${desktopSaved.filepath}`);
    console.log(`Desktop public URL: ${desktopSaved.publicUrl}`);

    console.log('Posting to ClickUp...');
    await postToClickUp(
      { scores: mobile.scores, reportUrl: mobileSaved.publicUrl },
      { scores: desktop.scores, reportUrl: desktopSaved.publicUrl }
    );

    console.log('Done.');
  } catch (err) {
    console.error('Failed:', err);
    process.exit(1);
  }
})();
