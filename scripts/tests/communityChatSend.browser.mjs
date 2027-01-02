// Run from the repository root with Playwright available on NODE_PATH.
// This fixture uses the real widget layout and a local submit counter. No API calls.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { build } from 'esbuild';

const { chromium } = createRequire(import.meta.url)('playwright');
const { outputFiles } = await build({
  stdin: { loader: 'tsx', resolveDir: process.cwd(), contents: `
    import { useState } from 'react';
    import { createRoot } from 'react-dom/client';
    import { CommunityChatScreen } from './src/components/cabinet/community-feed/CommunityChatScreen';
    function Chat() {
      const [draft, setDraft] = useState('');
      const [count, setCount] = useState(0);
      return <>
        <CommunityChatScreen community={{name:'Fixture',memberCount:1}} messages={[]}
          canSend={true} isSending={count > 0} draft={draft} onDraftChange={setDraft}
          onSubmit={event => {event.preventDefault(); setCount(n => n + 1)}} />
        <output hidden>{count}</output>
      </>;
    }
    createRoot(document.querySelector('main')).render(<Chat />);
  ` },
  bundle: true, write: false, jsx: 'automatic', loader: { '.css': 'empty', '.svg': 'text', '.png': 'dataurl' },
  define: { 'import.meta.env': '{}', 'process.env.NODE_ENV': '"production"' },
});
const css = readFileSync('src/MyApp.css', 'utf8');
const browser = await chromium.launch({ executablePath: process.env.LK_TEST_CHROME });
test.after(() => browser.close());

async function compose(t, touch = false) {
  const page = await browser.newPage({ viewport: { width: touch ? 390 : 1120, height: 800 }, hasTouch: touch, isMobile: touch });
  t.after(() => page.close());
  await page.route('**/*', route => route.abort());
  await page.setContent('<meta name="viewport" content="width=device-width"><style>body{margin:0}</style><main></main>');
  await page.addStyleTag({ content: css });
  await page.addScriptTag({ content: outputFiles[0].text });
  const input = page.getByPlaceholder('Введите сообщение');
  const send = page.getByRole('button', { name: 'Отправить сообщение' });
  const count = () => page.locator('output').textContent();
  await input.fill('Test message', { timeout: 4000 });
  await send.waitFor({ timeout: 4000 });
  return { page, input, send, count };
}

test('mouse press keeps the target under the pointer until release, then submits once', async t => {
  const { page, send, count } = await compose(t);
  const box = await send.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.evaluate(() => new Promise(resolve => globalThis.requestAnimationFrame(() => globalThis.requestAnimationFrame(resolve))));
  const offset = (await send.boundingBox()).y - box.y;
  assert.equal(await count(), '0');
  await page.mouse.up();
  assert.equal(offset, 0, 'button movement between pointerdown and pointerup in px');
  assert.equal(await count(), '1');
  assert.equal(await send.isDisabled(), true);
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  assert.equal(await count(), '1');
});

test('dragging away cancels a send and retains the draft', async t => {
  const { page, input, send, count } = await compose(t);
  await send.hover();
  await page.mouse.down();
  await page.mouse.move(2, 2);
  await page.mouse.up();
  assert.equal(await count(), '0');
  assert.equal(await input.inputValue(), 'Test message');
});

test('touch tap submits exactly once', async t => {
  const { send, count } = await compose(t, true);
  await send.tap();
  assert.equal(await count(), '1');
});

test('composition and line breaks do not submit, plain Enter still works', async t => {
  const { input, count } = await compose(t);
  await input.dispatchEvent('keydown', { key: 'Enter', isComposing: true });
  await input.press('Shift+Enter');
  assert.equal(await count(), '0');
  assert.match(await input.inputValue(), /\n/);
  await input.press('Enter');
  assert.equal(await count(), '1');
});

test('the native submit button remains keyboard accessible', async t => {
  const { input, send, page, count } = await compose(t);
  await input.press('Tab');
  assert.ok(await send.evaluate(button => button === button.ownerDocument.activeElement));
  await page.keyboard.press('Space');
  assert.equal(await count(), '1');
});
