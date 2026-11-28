import test from 'node:test';
import assert from 'node:assert/strict';
import { renderAiMarkdown, isSafeUrl } from './markdown.js';

test('renders bold', () => {
  assert.equal(renderAiMarkdown('**hello**'), '<p><strong>hello</strong></p>');
});

test('renders italic', () => {
  assert.equal(renderAiMarkdown('*hello*'), '<p><em>hello</em></p>');
});

test('renders inline code', () => {
  assert.equal(renderAiMarkdown('`code`'), '<p><code>code</code></p>');
});

test('renders a code fence with language', () => {
  const md = '```js\nconst x = 1\n```';
  assert.equal(
    renderAiMarkdown(md),
    '<pre><code class="language-js">const x = 1</code></pre>'
  );
});

test('renders a code fence without language', () => {
  assert.equal(renderAiMarkdown('```\nplain\n```'), '<pre><code>plain</code></pre>');
});

test('renders an unclosed code fence to the end of input', () => {
  assert.equal(renderAiMarkdown('```js\nconst x = 1'), '<pre><code class="language-js">const x = 1</code></pre>');
});

test('renders an unordered list', () => {
  assert.equal(renderAiMarkdown('- a\n- b'), '<ul><li>a</li><li>b</li></ul>');
});

test('renders an ordered list', () => {
  assert.equal(renderAiMarkdown('1. a\n2. b'), '<ol><li>a</li><li>b</li></ol>');
});

test('renders a link with a safe HTTPS URL', () => {
  assert.equal(
    renderAiMarkdown('[link](https://example.com/path)'),
    '<p><a href="https://example.com/path" rel="noopener noreferrer" target="_blank">link</a></p>'
  );
});

test('renders a link label with inline formatting', () => {
  const html = renderAiMarkdown('[**bold** label](https://example.com)');
  assert.match(html, /<a href="https:\/\/example\.com" rel="noopener noreferrer" target="_blank"><strong>bold<\/strong> label<\/a>/);
});

test('renders a link label with a code span', () => {
  const html = renderAiMarkdown('[run `verify`](https://example.com)');
  assert.match(html, /<a href="https:\/\/example\.com"[^>]*>run <code>verify<\/code><\/a>/);
});

test('drops a link with an http URL to plain text', () => {
  assert.equal(renderAiMarkdown('[link](http://example.com)'), '<p>link</p>');
});

test('drops a link with a javascript: URL to plain text', () => {
  assert.equal(renderAiMarkdown('[xss](javascript:alert(1))'), '<p>xss</p>');
});

test('drops a link with a data: URL to plain text', () => {
  assert.equal(renderAiMarkdown('[xss](data:text/html,<script>alert(1)</script>)'), '<p>xss</p>');
});

test('renders a simple table', () => {
  const md = '|a|b|\n|---|---|\n|1|2|';
  assert.equal(
    renderAiMarkdown(md),
    '<table><thead><tr><th>a</th><th>b</th></tr></thead><tbody><tr><td>1</td><td>2</td></tr></tbody></table>'
  );
});

test('escapes HTML in input', () => {
  assert.equal(
    renderAiMarkdown('<script>alert(1)</script>'),
    '<p>&lt;script&gt;alert(1)&lt;/script&gt;</p>'
  );
});

test('escapes an img onerror payload in a table cell', () => {
  const md = '|a|\n|---|\n|<img src=x onerror=alert(1)>|';
  const html = renderAiMarkdown(md);
  // The payload survives only as escaped text, never as a tag.
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.doesNotMatch(html, /<img/);
});

test('prevents event handler injection through a malformed link', () => {
  // The destination holds a space and a quote, so it is not a safe URL:
  // the whole link construct collapses to its plain label text.
  const md = '[x](https://example.com" onmouseover="alert(1)")';
  const html = renderAiMarkdown(md);
  assert.equal(html, '<p>x</p>');
  assert.doesNotMatch(html, /onmouseover/);
});

test('escapes code content instead of parsing it', () => {
  const md = '```\n<script>alert(1)</script>\n```';
  assert.equal(
    renderAiMarkdown(md),
    '<pre><code>&lt;script&gt;alert(1)&lt;/script&gt;</code></pre>'
  );
});

test('handles mixed content: bold, link, and list', () => {
  const md = '**Title**\n\n[Link](https://example.com)\n\n- Item 1\n- Item 2';
  const html = renderAiMarkdown(md);
  assert.match(html, /<strong>Title<\/strong>/);
  assert.match(html, /<a href="https:\/\/example\.com"/);
  assert.match(html, /<ul><li>Item 1<\/li><li>Item 2<\/li><\/ul>/);
});

test('renders a heading marker as a bold paragraph', () => {
  assert.equal(renderAiMarkdown('### What This Means'), '<p><strong>What This Means</strong></p>');
});

test('turns a single newline inside a paragraph into a line break', () => {
  assert.equal(renderAiMarkdown('one\ntwo'), '<p>one<br>two</p>');
});

test('renders the demo AI note shape: bold, table, list', () => {
  const md = '**Security Check Summary**\n\n| Check | Result |\n|---|---|\n| **Site Reachable** | Pass |\n\n- **Potential red flags**: no contract\n- Verify before interacting';
  const html = renderAiMarkdown(md);
  assert.match(html, /<strong>Security Check Summary<\/strong>/);
  assert.match(html, /<table>/);
  assert.match(html, /<strong>Site Reachable<\/strong>/);
  assert.match(html, /<ul><li><strong>Potential red flags<\/strong>/);
});

test('returns empty output for empty input', () => {
  assert.equal(renderAiMarkdown(''), '');
  assert.equal(renderAiMarkdown('   \n  '), '');
});

test('isSafeUrl allows https public IP and hostname', () => {
  assert.equal(isSafeUrl('https://8.8.8.8/'), true);
  assert.equal(isSafeUrl('https://example.com/'), true);
});

test('isSafeUrl rejects http, javascript:, data:, and relative URLs', () => {
  assert.equal(isSafeUrl('http://example.com/'), false);
  assert.equal(isSafeUrl('javascript:alert(1)'), false);
  assert.equal(isSafeUrl('data:text/html,<script>alert(1)</script>'), false);
  assert.equal(isSafeUrl('/relative/path'), false);
});

test('isSafeUrl rejects private IP literals and credentials', () => {
  assert.equal(isSafeUrl('https://10.0.0.1/'), false);
  assert.equal(isSafeUrl('https://127.0.0.1/'), false);
  assert.equal(isSafeUrl('https://169.254.169.254/'), false);
  assert.equal(isSafeUrl('https://[::ffff:10.0.0.1]/'), false);
  assert.equal(isSafeUrl('https://user:pass@example.com/'), false);
  assert.equal(isSafeUrl('https://localhost/'), false);
});
