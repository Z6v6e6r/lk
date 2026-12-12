import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const flush = () => new Promise(resolve => setImmediate(resolve));
function fixture(name, channel, stall = false) {
  const timers = new Map(), requests = [], mounts = [];
  function element() {
    return { children: [], setAttribute() {},
      appendChild(child) { this.children.push(child); child.parentNode = this; },
      removeChild(child) { this.children.splice(this.children.indexOf(child), 1); child.parentNode = null; } };
  }
  const root = element(), head = element();
  const window = { location: new URL('https://padlhub.ru/?gameId=fixture&channel=' + channel), setTimeout() {} };
  const document = { head, createElement: element, querySelectorAll: () => [],
    getElementById: id => id === 'root' ? root : head.children.find(node => node.id === id) };
  let release;
  const source = fs.readFileSync('docs/tilda-' + name + '.html', 'utf8').match(/<script>([\s\S]*?)<\/script>/)[1];
  vm.runInNewContext(source, {
    window, document, URL, URLSearchParams, AbortController: stall ? undefined : AbortController,
    setTimeout(fn, ms) { timers.set(fn, ms); return fn; }, clearTimeout(fn) { timers.delete(fn); },
    fetch: async (url, init) => {
      requests.push({url, init});
      return { ok: true, json: () => stall ? new Promise(resolve => { release = resolve; }) : {version:'v42'} };
    },
  });
  return { root, head, requests, timers, mounts, release: () => release({version:'late'}),
    expire(ms) {
      const match = [...timers].find(([,delay]) => delay === ms);
      assert.ok(match); timers.delete(match[0]); match[0]();
    },
    complete(script) {
      window.LKWidgetGames = window.LKWidgetGroupSchedule = {mount: options => mounts.push(options)};
      script.onload();
    } };
}
for (const name of ['game-create','game-create-composite','finde-game','game-join','group-schedule']) {
  test(name + ' preserves a slow production script, offers reload and mounts exactly once', async () => {
    const f = fixture(name, 'prod');
    await flush();
    assert.equal(f.requests[0].init.headers, undefined);
    const [script] = f.head.children;
    assert.equal(new URL(script.src).origin, 'https://padlhub.su');
    assert.equal(new URL(script.src).searchParams.get('v'), 'v42');
    f.expire(6000);
    assert.deepEqual(f.head.children, [script]);
    assert.equal(f.root.children[0].children[0].type, 'button');
    f.complete(script); f.complete(script); script.onerror();
    assert.equal(f.mounts.length, 1);
    assert.equal(f.root.children.length, 0);
    assert.equal(f.timers.size, 0);
  });
  test(name + ' retries one failed load on the same origin and ignores stale callbacks', async () => {
    for (const channel of ['prod','dev']) {
      const f = fixture(name, channel);
      await flush();
      const [old] = f.head.children;
      old.onerror(); f.complete(old);
      const [retry] = f.head.children;
      assert.equal(f.mounts.length, 0);
      assert.notEqual(old.src, retry.src);
      assert.equal(new URL(old.src).origin, new URL(retry.src).origin);
      assert.equal(new URL(retry.src).pathname.endsWith('-dev.js'), channel === 'dev');
      retry.onerror(); retry.onload();
      assert.equal(f.head.children.length, 0);
      assert.match(f.root.innerHTML, /Не удалось/);
      assert.equal(f.mounts.length, 0);
    }
  });
  test(name + ' falls back once even when manifest JSON hangs without AbortController', async () => {
    const f = fixture(name, 'prod', true);
    await flush(); f.expire(2500); await flush();
    const [script] = f.head.children;
    f.release(); await flush();
    assert.deepEqual(f.head.children, [script]);
    assert.equal(new URL(script.src).origin, 'https://padlhub.su');
    f.complete(script);
    assert.equal(f.mounts.length, 1);
  });
}
