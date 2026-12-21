import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
const source = fs.readFileSync('src/utils/apiClient.ts', 'utf8');
const helpers = fs.readFileSync('src/utils/supportPhotos.ts', 'utf8');
const compile = source => ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
const helperContext = { exports: {}, URL }; vm.runInNewContext(compile(helpers), helperContext);
const normalizeSupportPhotos = helperContext.exports.normalizeSupportPhotos;
test('photo normalizer accepts bounded raster/HTTPS and drops script, SVG, credentials and internal refs', () => {
  const input = ['https://synthetic.invalid/photo.jpg', 'data:image/jpeg;base64,/9j/2w==',
    'javascript:alert(1)', 'data:image/svg+xml;base64,PHN2Zz4=', ['https://u:p', 'synthetic.invalid/a'].join('@'), 'cup-media:v1:private'];
  const normalized = normalizeSupportPhotos(input.map((url, i) => ({ id: `photo-${i}`, type: 'IMAGE', url })));
  assert.equal(normalized.length, 2);
  assert.equal(normalizeSupportPhotos(Array.from({ length: 11 }, () => ({ type: 'IMAGE', url: input[0] }))).length, 10);
});
test('private photos use one authenticated POST and never fall back to a text event', async () => {
  const start = source.indexOf('export async function apiCreateSupportDialogEvent');
  const end = source.indexOf('async function writePadelGameRecord', start);
  const trim = source.indexOf('function trimTrailingSlashes(');
  const body = compile(source.slice(trim, source.indexOf('\n}', trim) + 2) + '\n' + source.slice(start, end));
  for (const SUPPORT_API_BASE of ['', 'https://synthetic.invalid/api/']) {
    for (const images of [0, 1, 10]) {
      const calls = [];
      const record = route => async (path, options) => {
        calls.push({ route, path, options });
        return { data: { ok: true, message: { id: 'fixture' } }, status: 201 };
      };
      const context = { exports: {}, SUPPORT_API_BASE, SUPPORT_WEB_CONNECTOR: 'WEB_LK', normalizeSupportPhotos,
        normalizePhoneForChat: x => x, MESSAGE_DELIVERY_UNCONFIRMED: 'unconfirmed',
        request: record('private'), requestSupportWithFallback: record('text'),
        extractSupportDialogEventResponse: x => x };
      vm.runInNewContext(body, context);
      const input = { phone: 'fixture-phone', stationId: 'station', userId: 'actor', text: images === 1 ? '' : 'synthetic text',
        attachments: Array.from({ length: images }, (_, i) => ({ id: `photo-${i}`, type: 'IMAGE', url: 'data:image/jpeg;base64,/9j/2w==' })) };
      if (images) {
        for (const bad of [{ stationId: null }, { connector: 'OTHER' }]) {
          assert.equal((await context.exports.apiCreateSupportDialogEvent({ ...input, ...bad })).status, 400);
        }
        assert.equal(calls.length, 0);
      }
      const result = await context.exports.apiCreateSupportDialogEvent(input);
      if (images && !SUPPORT_API_BASE) {
        assert.equal(result.status, 400);
        assert.equal(calls.length, 0);
        continue;
      }
      assert.equal(result.error, null);
      assert.equal(calls.length, 1);
      const [{ route, path, options }] = calls;
      const payload = JSON.parse(options.body);
      assert.equal(options.retries, 0);
      assert.equal(options.method, 'POST');
      assert.equal(payload.text, input.text);
      assert.equal(payload.attachments.length, images);
      if (images) {
        assert.equal(route, 'private');
        assert.equal(path, 'https://synthetic.invalid/api/support/dialogs/photo-events');
        assert.equal(options.auth, true);
        assert.equal(options.redirect, 'error');
        assert.equal(payload.expectedClientId, input.userId);
        assert.equal(payload.stationId, input.stationId);
        assert.equal(payload.phone, undefined);
      } else {
        assert.equal(route, 'text');
        assert.equal(path, '/support/dialogs/events');
        assert.equal(payload.kind, 'TEXT');
      }
    }
  }
});
