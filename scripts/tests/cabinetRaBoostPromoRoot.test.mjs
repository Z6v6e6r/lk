import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';

const require = createRequire(import.meta.url);
const source = readFileSync('src/components/subscription-storefront/SubscriptionPromoCodeDialog.tsx', 'utf8');
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
});

// communities.js mounts a separate root without the cabinet's AuthProvider.
// Stub only the entry dependencies used by the initial render. No network.
function render(actor, transport, mode = 'cabinet-ra-boost') {
  const exports = {};
  const imports = {
    react: require('react'),
    'react/jsx-runtime': require('react/jsx-runtime'),
    'react-dom': { createPortal: content => content },
    '../../context/AuthContext': { useAuth: () => ({ isAuthenticated: false }) },
    '../auth/AuthForm': { AuthForm: () => 'AUTH_FORM' },
    './zeroCheckoutSession': {
      checkoutSessionToken: () => actor,
      checkoutTransportMatches: token => Boolean(token) && token === transport,
    },
  };
  runInNewContext(outputText, { exports, document: { body: {} }, require: id => imports[id] ?? {} });
  return renderToStaticMarkup(createElement(exports.SubscriptionPromoCodeDialog, { mode, title: 'РАбуста', onClose() {} }));
}

test('standalone cabinet promo opens only for matching checkout and transport sessions', () => {
  assert.match(render('A', 'A'), /Введите промокод/);
  assert.match(render('A', 'A'), /data-cabinet-promo/);
  assert.doesNotMatch(render('A', 'A', 'orbit-preview'), /data-cabinet-promo/);
  for (const html of [render(null, null), render('A', 'B')]) {
    assert.match(html, /Войдите в личный кабинет/);
    assert.doesNotMatch(html, /Введите промокод|AUTH_FORM/);
  }
  assert.match(render('A', 'A', 'orbit-preview'), /AUTH_FORM/);
});
