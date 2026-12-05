import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse, bodyHtml, bodyText, linkProblems, shell } from '../src/format.js';

const sample = [
  '## New canisters',
  'Hi Ann, **FA326** is back in stock. See [the product page](https://hindsightsolutions.com/fa326).',
  '',
  '- Ships in 2 days',
  '- Same formula',
  '',
  '![FA326 canister](https://hindsightsolutions.com/img/can-fa326.jpg)',
  '[Order canisters](https://hindsightsolutions.com/shop)',
].join('\n');

test('headings, bold, links, lists, pictures and buttons', () => {
  assert.deepEqual(parse(sample).map((b) => b.type), ['heading', 'para', 'list', 'image', 'button']);
  const h = bodyHtml(sample);
  assert.match(h, /<h2[^>]*>New canisters<\/h2>/);
  assert.match(h, /<strong>FA326<\/strong>/);
  assert.match(h, /<a href="https:\/\/hindsightsolutions.com\/fa326"[^>]*>the product page<\/a>/);
  assert.equal((h.match(/<li /g) || []).length, 2);
  assert.match(h, /<img src="https:\/\/hindsightsolutions.com\/img\/can-fa326.jpg" alt="FA326 canister"/);
  assert.match(h, /bgcolor="#3DBFA6"[\s\S]*Order canisters/);
});

test('the text part reads well without HTML', () => {
  const t = bodyText(sample);
  assert.match(t, /^NEW CANISTERS\n\nHi Ann, FA326 is back in stock\. See the product page \(https:\/\/hindsightsolutions.com\/fa326\)\./);
  assert.match(t, /- Ships in 2 days\n- Same formula/);
  assert.match(t, /Order canisters: https:\/\/hindsightsolutions.com\/shop/);
  assert.doesNotMatch(t, /\*\*|##|!\[/);
});

test('nothing typed becomes HTML, and unsafe links are refused', () => {
  const h = bodyHtml('<script>alert(1)</script> [x](javascript:alert(1)) "quoted"');
  assert.doesNotMatch(h, /<script|href="javascript/);
  assert.match(h, /&lt;script&gt;/);
  assert.deepEqual(linkProblems(sample), []);
  assert.equal(linkProblems('[Buy](http://example.com)').length, 1);
  assert.equal(linkProblems('![pic](http://example.com/a.png)').length, 1);
  assert.equal(linkProblems('See [this](javascript:alert(1)) now').length, 1);
  assert.deepEqual(linkProblems('Mail [us](mailto:hello@example.com)'), []);
  assert.match(linkProblems('![can](https://example.com/can.webp)')[0], /Outlook/);
});

test('the shell carries the logo, the address and the unsubscribe link', () => {
  const h = shell('<p>Hi</p>', { logoUrl: 'https://mail.example.test/email/logo.png', footer: { lines: ['Hindsight Solutions', '1 Test Street'], website: 'https://hindsightsolutions.com', reason: 'You get this because you are a customer.', unsubscribeUrl: 'https://mail.example.test/api/unsubscribe?t=a&b' } });
  assert.match(h, /<img src="https:\/\/mail.example.test\/email\/logo.png"[^>]*alt="Hindsight Solutions"/);
  assert.match(h, /1 Test Street/);
  assert.match(h, /href="https:\/\/mail.example.test\/api\/unsubscribe\?t=a&amp;b"[^>]*>Unsubscribe</);
  assert.match(h, /bgcolor="#0A1513"/);
  assert.match(shell('<p>Hi</p>'), /<span[^>]*>Hindsight Solutions<\/span>/);
});
