import { expect, test as base } from '@playwright/test';
import { signal, start } from '../lib/cli.mjs';

/** Every test gets its own server on a free port, so tests can signal in parallel. */
const test = base.extend({
  server: async ({}, use) => {
    const server = await start(0, { open: () => {} });
    await use({ url: server.url, port: Number(new URL(server.url).port), close: server.close });
    await server.close();
  },
});

const status = (page) => page.locator('#status');
const ACTIVE = 'Wake lock active';

/** Take a ticket and return it at once. */
async function finishJob(server) {
  await signal('done', server.port, await signal('ticket', server.port));
}

/** Open the full page and wait until it holds the lock and listens. */
async function openPage(page, server, path = 'en/') {
  await page.goto(server.url + path);
  await expect(status(page)).toHaveText(ACTIVE);
  await expect(page.locator('#signal-status')).toHaveText('Done signal: listening');
}

test('the page takes the wake lock with no action and keeps a session in the URL', async ({ page, server }) => {
  const problems = [];
  page.on('pageerror', (error) => problems.push(error.message));
  page.on('response', (res) => res.status() >= 400 && problems.push(`${res.status()} ${res.url()}`));
  await openPage(page, server);
  await expect(page.getByText('Nothing to do. Keep this page visible.')).toBeVisible();
  await expect(page).toHaveURL(/session=[0-9a-f-]{36}/);
  expect(problems).toEqual([]);
});

test('a done signal from the CLI releases the lock; Keep awake resumes', async ({ page, server }) => {
  await openPage(page, server);
  await finishJob(server);
  await expect(status(page)).toHaveText('Job done — screen can sleep');
  await expect(page.locator('#schedule-info')).toHaveText('Stopped by the done signal');
  await expect(page.locator('#visible-hint')).toBeHidden();
  await page.getByRole('button', { name: 'Keep awake' }).click();
  await expect(status(page)).toHaveText(ACTIVE);
  // The server replays the old signal on reconnect; it must not stop the page again.
  await expect(page.locator('#signal-status')).toHaveText('Done signal: listening');
  await expect(status(page)).toHaveText(ACTIVE);
  await finishJob(server);
  await expect(status(page)).toHaveText('Job done — screen can sleep');
});

test('the lock is held until every ticket is returned, and a new ticket takes it again', async ({ page, server }) => {
  const footer = page.locator('#signal-status');
  await openPage(page, server);
  const first = await signal('ticket', server.port);
  const second = await signal('ticket', server.port);
  await expect(footer).toHaveText('Done signal: listening, 2 pending');
  await expect(signal('done', server.port)).rejects.toThrow('Ticket required');
  await signal('done', server.port, first);
  await expect(footer).toHaveText('Done signal: listening, 1 pending');
  await expect(status(page)).toHaveText(ACTIVE);
  await signal('done', server.port, second);
  await expect(status(page)).toHaveText('Job done — screen can sleep');
  await expect(footer).toHaveText('Done signal: listening');

  const third = await signal('ticket', server.port);
  await expect(status(page)).toHaveText(ACTIVE);
  await signal('done', server.port, third);
  await expect(status(page)).toHaveText('Job done — screen can sleep');
  // Taken and returned at once: the page must still end up released.
  await finishJob(server);
  await page.waitForTimeout(300);
  await expect(status(page)).toHaveText('Job done — screen can sleep');
});

for (const locale of ['en', 'zh']) {
  test(`the ${locale} page fits a small laptop viewport, also with the timer editor open`, async ({ page, server }) => {
    await page.setViewportSize({ width: 1280, height: 585 });
    await page.goto(`${server.url}${locale}/`);
    await signal('ticket', server.port);
    await expect(page.locator('#signal-status')).toContainText('1');
    const overflow = () => page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight);
    expect(await overflow()).toBeLessThanOrEqual(0);
    await page.locator('#timer-settings summary').click();
    await expect(page.locator('#schedule-pending')).toBeVisible();
    expect(await overflow()).toBeLessThanOrEqual(0);
  });
}

test('an earlier done state does not stop a fresh page', async ({ page, server }) => {
  await finishJob(server);
  await openPage(page, server);
  await page.waitForTimeout(300);
  await expect(status(page)).toHaveText(ACTIVE);
});

test('/reset works from the address bar and the test page, but not from another site', async ({ page, server }) => {
  const isDone = async () => JSON.parse(await signal('status', server.port)).done;
  // localhost and 127.0.0.1 are different sites.
  await page.goto(`http://localhost:${server.port}/_test`);
  const blocked = page.waitForResponse(`${server.url}reset`);
  await page.evaluate((src) => { new Image().src = src; }, `${server.url}reset`);
  expect((await blocked).status()).toBe(403);
  expect(await isDone()).toBe(false);

  await page.getByRole('button', { name: '抽號碼' }).click();
  await expect(page.locator('#tickets')).toHaveText('1');
  await expect(page.locator('#state')).toHaveText('未完成');
  await page.getByRole('button', { name: '歸還最後抽的號碼' }).click();
  await expect(page.locator('#state')).toHaveText('已完成');
  await page.getByRole('button', { name: '抽號碼' }).click();
  await expect(page.locator('#state')).toHaveText('未完成');
  await page.getByRole('button', { name: 'GET /reset' }).click();
  await expect(page.locator('#state')).toHaveText('已完成');
  await page.getByRole('button', { name: '抽號碼' }).click();
  await expect(page.locator('#state')).toHaveText('未完成');

  await page.goto(`http://localhost:${server.port}/reset`).catch(() => {}); // 204: the browser stays where it is
  await expect(page.locator('#state')).toHaveText('已完成');
});

test('the lock stays when the server goes away', async ({ page, server }) => {
  await openPage(page, server);
  await server.close();
  await expect(page.locator('#signal-status')).toHaveText('Done signal: server offline, retrying…');
  await expect(status(page)).toHaveText(ACTIVE);
});

test('timer: validate, apply, expire, cancel', async ({ page, server }) => {
  await page.clock.install();
  await openPage(page, server);
  await page.locator('#timer-settings summary').click();
  await page.getByLabel('Hours').fill('0');
  await page.getByLabel('Minutes').fill('0');
  await expect(page.locator('#error-text')).toHaveText('Set at least one minute.');
  await page.getByLabel('Minutes').fill('1');
  await expect(page.locator('#pending-text')).toHaveText('Press ✓ to start the timer.');
  await page.getByRole('button', { name: 'Apply timer' }).click();
  await expect(page.locator('#schedule-info')).toContainText('Awake until');
  await page.clock.fastForward('01:01');
  await expect(status(page)).toHaveText('Timer ended');
  await page.getByRole('button', { name: 'Cancel timer' }).click();
  await expect(status(page)).toHaveText(ACTIVE);
  await expect(page.locator('#schedule-info')).toHaveText('No time limit');
});

test('pop-up window shares the timer, survives the full page, and still gets the signal', async ({ page, server }) => {
  await openPage(page, server);
  const [popup] = await Promise.all([
    page.waitForEvent('popup'),
    page.getByRole('button', { name: 'Pop-up window' }).click(),
  ]);
  await expect(status(popup)).toHaveText(ACTIVE);
  await expect(page.getByText('You can close this page.')).toBeVisible();
  await page.locator('#timer-settings summary').click();
  await page.getByRole('button', { name: 'Apply timer' }).click();
  await expect(popup.locator('#schedule-info')).toHaveText(/remaining$/);
  await page.close();
  await finishJob(server);
  await expect(status(popup)).toHaveText('Job done — screen can sleep');
  await signal('ticket', server.port);
  await expect(status(popup)).toHaveText(ACTIVE);
});

test('always-on-top window opens and replaces the pop-up', async ({ page, server }) => {
  await openPage(page, server);
  const [popup] = await Promise.all([
    page.waitForEvent('popup'),
    page.getByRole('button', { name: 'Pop-up window' }).click(),
  ]);
  const closed = popup.waitForEvent('close');
  await page.getByRole('button', { name: 'Always-on-top window' }).click();
  await closed;
  await expect(status(page)).toHaveText('Always-on-top window running');
  await expect(page.locator('#pip-hint')).toBeVisible();
  const mini = () => page.evaluate(() => {
    const doc = window.documentPictureInPicture.window?.document.querySelector('iframe')?.contentDocument;
    return { status: doc?.getElementById('status')?.textContent, coverHidden: doc?.getElementById('cover-hint')?.hidden };
  });
  await expect.poll(mini).toEqual({ status: ACTIVE, coverHidden: true });
  await finishJob(server);
  await expect.poll(async () => (await mini()).status).toBe('Job done — screen can sleep');
  await page.evaluate(() => window.documentPictureInPicture.window.close());
  await expect(page.locator('#pip-hint')).toBeHidden();
});

test('the diagnostic log records requests and mini windows, and survives a reload', async ({ page, server }) => {
  await openPage(page, server);
  const [popup] = await Promise.all([
    page.waitForEvent('popup'),
    page.getByRole('button', { name: 'Pop-up window' }).click(),
  ]);
  await expect(status(popup)).toHaveText(ACTIVE);
  await page.reload();
  await expect(status(page)).toHaveText(ACTIVE);
  const log = await page.evaluate(() => window.wakeLockLog());
  expect(log.match(/^== .*:full:/gm)).toHaveLength(2);
  expect(log).toMatch(/^== .*:popup:/m);
  expect(log).toMatch(/request #1 ok \[visible/);
  expect(log).toContain('mini window popup');
  expect(log).toContain('state active');
});

test('without Picture-in-Picture the button is disabled and says why', async ({ page, server }) => {
  await page.addInitScript(() => delete window.documentPictureInPicture);
  await openPage(page, server);
  await expect(page.getByRole('button', { name: 'Always-on-top window' })).toBeDisabled();
  await expect(page.locator('#pip-unsupported')).toBeVisible();
});

test('?popup asks for the pop-up on load', async ({ page, server }) => {
  const [popup] = await Promise.all([page.waitForEvent('popup'), page.goto(server.url + 'en/?popup')]);
  await expect(status(popup)).toHaveText(ACTIVE);
});

test.describe('Traditional Chinese browser', () => {
  test.use({ locale: 'zh-TW' });

  test('root opens /zh/; the language link keeps the session and is remembered', async ({ page, server }) => {
    await page.goto(server.url);
    await expect(page).toHaveURL(/\/zh\/\?session=/);
    await expect(status(page)).toHaveText('Wake lock 已啟用');
    const session = new URL(page.url()).searchParams.get('session');
    await page.getByRole('link', { name: 'English' }).click();
    await expect(page).toHaveURL(new RegExp(`/en/\\?session=${session}`));
    await page.goto(server.url);
    await expect(page).toHaveURL(/\/en\//);
  });
});
