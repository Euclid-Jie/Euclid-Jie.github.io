(function () {
  'use strict';

  // 1. Homepage live search & category filter
  var searchInput = document.getElementById('post-search');
  var rows = Array.prototype.slice.call(document.querySelectorAll('[data-post-row]'));
  var catBtns = Array.prototype.slice.call(document.querySelectorAll('[data-cat-filter]'));
  var countEl = document.getElementById('post-visible-count');
  var emptyEl = document.getElementById('post-empty-state');
  var activeCat = 'all';

  function applyFilter() {
    if (!rows.length) return;
    var q = (searchInput ? searchInput.value : '').trim().toLowerCase();
    var visible = 0;
    rows.forEach(function (row) {
      var cat = (row.getAttribute('data-cat') || '').toLowerCase();
      var hay = (row.getAttribute('data-search') || '').toLowerCase();
      var okCat = activeCat === 'all' || cat === activeCat;
      var okQuery = !q || hay.indexOf(q) !== -1;
      var show = okCat && okQuery;
      row.hidden = !show;
      if (show) visible += 1;
    });
    if (countEl) countEl.textContent = visible + ' / ' + rows.length + ' 篇';
    if (emptyEl) emptyEl.hidden = visible !== 0;
  }

  if (searchInput) {
    searchInput.addEventListener('input', applyFilter);
    document.addEventListener('keydown', function (e) {
      if (e.key === '/' && document.activeElement !== searchInput &&
          !/INPUT|TEXTAREA|SELECT/.test((document.activeElement || {}).tagName || '')) {
        e.preventDefault();
        searchInput.focus();
      } else if (e.key === 'Escape' && document.activeElement === searchInput) {
        searchInput.value = '';
        searchInput.blur();
        applyFilter();
      }
    });
  }

  catBtns.forEach(function (btn) {
    btn.addEventListener('click', function () {
      activeCat = (btn.getAttribute('data-cat-filter') || 'all').toLowerCase();
      catBtns.forEach(function (b) {
        b.setAttribute('aria-pressed', b === btn ? 'true' : 'false');
      });
      applyFilter();
    });
  });

  // 2. Wrap prose tables for horizontal scroll on small viewports
  document.querySelectorAll('.prose > table').forEach(function (tbl) {
    var wrap = document.createElement('div');
    wrap.className = 'table-scroll';
    tbl.parentNode.insertBefore(wrap, tbl);
    wrap.appendChild(tbl);
  });

  // 3. Enhance Hexo code blocks with TUI header bar + copy button
  document.querySelectorAll('.prose figure.highlight').forEach(function (fig) {
    var lang = 'text';
    fig.classList.forEach(function (cls) {
      if (cls !== 'highlight') lang = cls;
    });

    var table = fig.querySelector('table');
    if (table) {
      var scroller = document.createElement('div');
      scroller.className = 'code-scroll';
      table.parentNode.insertBefore(scroller, table);
      scroller.appendChild(table);
    }

    var bar = document.createElement('div');
    bar.className = 'code-bar';

    var label = document.createElement('span');
    label.textContent = lang;
    bar.appendChild(label);

    var copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'code-copy';
    copyBtn.textContent = 'COPY';
    copyBtn.addEventListener('click', function () {
      var codeCell = fig.querySelector('td.code pre') || fig.querySelector('pre');
      var text = codeCell ? codeCell.innerText : '';
      if (!navigator.clipboard) return;
      navigator.clipboard.writeText(text).then(function () {
        copyBtn.textContent = 'COPIED';
        copyBtn.classList.add('copied');
        setTimeout(function () {
          copyBtn.textContent = 'COPY';
          copyBtn.classList.remove('copied');
        }, 1600);
      });
    });
    bar.appendChild(copyBtn);
    fig.insertBefore(bar, fig.firstChild);
  });

  // 4. Reading progress in bottom TUI bar & TOC active heading highlight
  var progEl = document.getElementById('read-progress');
  var tocLinks = Array.prototype.slice.call(document.querySelectorAll('.toc-list a[href^="#"]'));
  var headings = tocLinks.map(function (a) {
    var id = decodeURIComponent(a.getAttribute('href').slice(1));
    return { link: a, el: document.getElementById(id) };
  }).filter(function (item) { return item.el; });

  function onScroll() {
    if (progEl) {
      var doc = document.documentElement;
      var max = doc.scrollHeight - doc.clientHeight;
      var pct = max > 0 ? Math.min(100, Math.max(0, Math.round((window.scrollY / max) * 100))) : 100;
      progEl.textContent = pct + '%';
    }
    if (headings.length) {
      var y = window.scrollY + 90;
      var current = headings[0];
      for (var i = 0; i < headings.length; i++) {
        if (headings[i].el.offsetTop <= y) current = headings[i];
      }
      headings.forEach(function (h) {
        h.link.classList.toggle('active', h === current);
      });
    }
  }

  if (progEl || headings.length) {
    window.addEventListener('scroll', onScroll, { passive: true });
    onScroll();
  }

  // 5. Back to top button
  var topBtn = document.getElementById('tui-top-btn');
  if (topBtn) {
    topBtn.addEventListener('click', function () {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });
  }
})();
