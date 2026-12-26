'use strict';

hexo.extend.helper.register('word_stats', function (html) {
  if (!html) return { words: 0, minutes: 1 };
  const text = String(html)
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const cn = (text.match(/[\u4e00-\u9fa5]/g) || []).length;
  const en = (text.replace(/[\u4e00-\u9fa5]/g, ' ').match(/[A-Za-z0-9_]+/g) || []).length;
  const words = cn + en;
  const minutes = Math.max(1, Math.round(words / 380));
  return { words, minutes };
});

hexo.extend.helper.register('cat_color', function (name) {
  const key = String(name || '').toLowerCase();
  if (key.includes('tool')) return 'cyan';
  if (key.includes('tutorial')) return 'green';
  if (key.includes('stat')) return 'purple';
  return 'muted';
});

hexo.extend.generator.register('paper_tui_404', function (locals) {
  return {
    path: '404.html',
    data: Object.assign({}, locals, { title: '404 Not Found' }),
    layout: ['404']
  };
});
