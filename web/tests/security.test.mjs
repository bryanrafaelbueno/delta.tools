// Unit tests for frontend escaping helpers.
// Requires a Node version with TypeScript type stripping (Node >= 22.6 with
// --experimental-strip-types, or Node >= 23.6 by default).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { escapeHtml } from '../src/ui/escape.ts';
import { renderIcon } from '../src/ui/icon-render.ts';

test('escapeHtml escapes HTML metacharacters', () => {
  assert.equal(escapeHtml(`<img src=x onerror="alert('x')">`), '&lt;img src=x onerror=&quot;alert(&#39;x&#39;)&quot;&gt;');
  assert.equal(escapeHtml('Tom & Jerry'), 'Tom &amp; Jerry');
  assert.equal(escapeHtml('<b>'), '&lt;b&gt;');
  assert.equal(escapeHtml(null), '');
  assert.equal(escapeHtml(42), '42');
});

test('renderIcon escapes raw-HTML icons instead of injecting them', () => {
  const out = renderIcon(`<img src=x onerror="alert(1)">`, undefined, 20);
  assert.ok(!out.includes('<img'), 'raw <img> tag must not be emitted');
  assert.ok(out.includes('&lt;img src=x onerror=&quot;alert(1)&quot;&gt;'));
});

test('renderIcon escapes URL/color attributes', () => {
  const out = renderIcon('https://example.com/x.svg"><img src=x onerror=alert(1)>', '" onmouseover="alert(2)', 20);
  assert.ok(!out.includes('"><img'));
  assert.ok(!out.includes('onmouseover="alert(2)'));
  assert.ok(out.includes('data-src="https://example.com/x.svg&quot;&gt;&lt;img'));
  assert.ok(out.includes('data-color="&quot; onmouseover=&quot;alert(2)'));
});

test('renderIcon still renders legitimate URL icons', () => {
  const out = renderIcon('https://api.iconify.design/mdi/puzzle.svg?color=%2300d4aa', '#00d4aa', 22);
  assert.ok(out.includes('class="svg-icon"'));
  assert.ok(out.includes('data-src="https://api.iconify.design/mdi/puzzle.svg?color=%2300d4aa"'));
  assert.ok(out.includes('data-color="#00d4aa"'));
  assert.ok(out.includes('width:22px;height:22px'));
});
