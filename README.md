# Rotoq Lighthouse Bot

Runs Lighthouse against rotoq's site every morning, uploads the HTML report to pagedrop.io, and creates a task in ClickUp with the scores.

## What gets created

Every morning, a new task appears in your chosen ClickUp list:

**Title:** `Daily Lighthouse report — 2026-04-24`

**Description:**
```
Daily Lighthouse report for https://www.rotoq.com/

- Performance: 54
- Accessibility: 79
- Best Practices: 56
- SEO: 92
- LCP: 1895 ms
- INP: 0 ms
- CLS: 0.002
- HTML Report (link)
```

You can close/archive tasks as you review them.

## Setup (one-time)

### 1. Push this repo to GitHub

```bash
git init
git add .
git commit -m "initial commit"
git remote add origin <your-repo-url>
git push -u origin main
```

### 2. Get a ClickUp personal API token

1. In ClickUp, click your avatar (bottom-left) → **Settings**
2. Left sidebar → **Apps**
3. Under **API Token**, click **Generate** (or copy an existing one)
4. Starts with `pk_`

### 3. Find the ClickUp list ID

Navigate to the list in ClickUp where you want the daily tasks to appear.
The URL looks like:

```
https://app.clickup.com/<team_id>/v/li/<list_id>
```

The `<list_id>` is what you need — usually a 9-digit number.

### 4. Get your pagedrop.io API key

Sign in at pagedrop.io and grab an API key from your dashboard. If pagedrop.io's
upload API differs from what's in `lighthouse.js` (the `uploadToPagedrop`
function), adjust the endpoint and headers to match their docs.

### 5. Add secrets to GitHub

In your repo: **Settings → Secrets and variables → Actions → New repository secret**

Add three secrets:
- `CLICKUP_TOKEN` → the `pk_...` token from step 2
- `CLICKUP_LIST_ID` → the list ID from step 3
- `PAGEDROP_API_KEY` → the pagedrop.io API key from step 4

### 6. Adjust the schedule (optional)

Edit `.github/workflows/daily-report.yml`. The cron expression is in UTC.

| You want                | Cron           |
|-------------------------|----------------|
| 7:57 AM UTC             | `57 7 * * *`   |
| 8:00 AM Algeria (UTC+1) | `0 7 * * *`    |
| 9:00 AM EST (UTC-5)     | `0 14 * * *`   |
| 9:00 AM IST (UTC+5:30)  | `30 3 * * *`   |

GitHub's scheduler can be delayed by a few minutes during high load — don't
rely on it for second-precise timing.

### 7. Test it

In GitHub → **Actions** tab → **Daily Lighthouse Report** → **Run workflow**.
Check the ClickUp list within a minute or two.

## Running locally

```bash
npm install
export TARGET_URL=https://www.rotoq.com/
export CLICKUP_TOKEN=pk_...
export CLICKUP_LIST_ID=123456789
export PAGEDROP_API_KEY=your-key
npm start
```

## Customising

- **Post as a comment instead of a new task:** replace the `POST /list/.../task`
  call with `POST /task/{task_id}/comment`. You'd set a single recurring task
  and every run would add a comment instead.
- **Different URL or multiple URLs:** change `TARGET_URL` in the workflow, or
  loop over an array inside `lighthouse.js`.
- **Mobile instead of desktop:** Lighthouse defaults to mobile emulation.
  To force desktop, pass a config to `lighthouse()` — see Lighthouse docs.
- **Different metrics:** the raw Lighthouse result (`lhr`) has everything.
  Add more fields to the `scores` object in `runLighthouse()`.
- **Assignees, tags, priority, custom fields:** ClickUp's create-task API
  accepts `assignees`, `tags`, `priority`, `custom_fields`. Add them to the
  body in `postToClickUp()`.
