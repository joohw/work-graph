import assert from 'node:assert/strict';
import { test } from 'node:test';
import { markdownToHtml, previewDocumentHtml, previewUrl } from './preview';

test('markdownToHtml renders headings, lists, tables, code and inline styles', () => {
  const html = markdownToHtml(
    [
      '# 排行榜',
      '',
      '**平均分** 61.7，*模型* 3 个，`code`。',
      '',
      '| 排名 | 模型 | 得分 |',
      '| --- | --- | ---: |',
      '| 1 | deepseek-v4.1-flash | 100.0 |',
      '| 2 | glm-5.3 | 85.0 |',
      '',
      '- 第一项',
      '- 第二项',
      '',
      '> 引用',
      '',
      '```js',
      'return 1;',
      '```',
    ].join('\n'),
  );
  assert.match(html, /<h1>排行榜<\/h1>/);
  assert.match(html, /<strong>平均分<\/strong>/);
  assert.match(html, /<em>模型<\/em>/);
  assert.match(html, /<code>code<\/code>/);
  assert.match(html, /<table><thead><tr><th>排名<\/th><th>模型<\/th><th>得分<\/th><\/tr><\/thead>/);
  assert.match(html, /<td>deepseek-v4.1-flash<\/td>/);
  assert.match(html, /<ul><li>第一项<\/li><li>第二项<\/li><\/ul>/);
  assert.match(html, /<blockquote><p>引用<\/p><\/blockquote>/);
  assert.match(html, /<pre><code class="language-js">return 1;<\/code><\/pre>/);
});

test('markdown escapes raw HTML and rejects unsafe links', () => {
  const html = markdownToHtml('<script>alert(1)</script> [bad](javascript:alert(1)) [ok](https://example.com)');
  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(html, /href="#"/);
  assert.match(html, /href="https:\/\/example\.com"/);
});

test('previewDocumentHtml wraps fragments with styles and keeps full HTML documents intact', () => {
  const markdown = previewDocumentHtml('# Title', 'markdown');
  assert.match(markdown, /^<!doctype html>/);
  assert.match(markdown, /<h1>Title<\/h1>/);
  assert.match(markdown, /<style>/);

  const fragment = previewDocumentHtml('<p>Hello</p>', 'html');
  assert.match(fragment, /<p>Hello<\/p>/);
  assert.match(fragment, /<style>/);

  const full = previewDocumentHtml('<!doctype html><html><body>full</body></html>', 'html');
  assert.equal(full, '<!doctype html><html><body>full</body></html>');
});

test('previewUrl accepts only full http(s) URLs and trims surrounding whitespace', () => {
  assert.equal(previewUrl(' https://example.com/path '), 'https://example.com/path');
  assert.equal(previewUrl('http://localhost:3000'), 'http://localhost:3000/');
  assert.equal(previewUrl('javascript:alert(1)'), undefined);
  assert.equal(previewUrl('file:///C:/report.html'), undefined);
  assert.equal(previewUrl('example.com'), undefined);
  assert.equal(previewUrl(''), undefined);
  assert.equal(previewUrl(undefined), undefined);
});
