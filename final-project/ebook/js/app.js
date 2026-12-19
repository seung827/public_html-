/* 쿠팡 FC 분석 보고서 eBook — 페이지 넘김 엔진 (외부 라이브러리 없음) */
(function () {
  'use strict';

  var D = window.EBOOK_DATA;
  var N = D.pageCount;
  var RATIO = 595.304 / 841.89;           // A4 가로/세로
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var clamp = function (v, a, b) { return Math.min(b, Math.max(a, v)); };
  var reduceMotion = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);

  var app = $('#app'), stage = $('#stage'), zoomLayer = $('#zoomLayer'),
      shiftLayer = $('#shiftLayer'), book = $('#book');

  /* ---------- state ---------- */
  var mode = 'spread';      // 'spread' (2쪽) | 'single' (1쪽)
  var W = 0, H = 0;         // 페이지 크기(px)
  var leaves = [];
  var f = 0;                // 넘겨진(왼쪽으로 간) 장 수
  var maxF = 0;
  var cur = 1;              // 현재 페이지(펼침면에서는 왼쪽 페이지)
  var zoom = 1, panX = 0, panY = 0;
  var els = {};             // 책 내부 보조 요소
  var faceByPage = {};
  var raf = 0;

  /* ---------- helpers ---------- */
  function el(tag, cls) { var e = document.createElement(tag); if (cls) e.className = cls; return e; }
  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function pageSrc(p) { return 'assets/pages/page-' + pad2(p) + '.jpg'; }
  function thumbSrc(p) { return 'assets/thumbs/t-' + pad2(p) + '.jpg'; }
  function ease(t) { return t < .5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2; }
  function pageToF(p) { return mode === 'spread' ? Math.floor(p / 2) : p - 1; }
  function fToPage(v) { return mode === 'spread' ? (v === 0 ? 1 : 2 * v) : v + 1; }

  var toastTimer;
  function toast(msg) {
    var t = $('#toast'); t.textContent = msg; t.classList.add('show');
    clearTimeout(toastTimer); toastTimer = setTimeout(function () { t.classList.remove('show'); }, 2600);
  }

  /* ---------- page images ---------- */
  function makeFace(side, page) {
    var face = el('div', 'face ' + side + (page ? '' : ' blank'));
    var shade = el('div', 'shade');
    var obj = { el: face, shade: shade, page: page, img: null };
    obj.load = function () {
      if (!page || obj.img) return;
      var img = new Image();
      img.alt = page + '페이지. ' + (D.alts[page - 1] || '');
      img.draggable = false;
      img.onload = function () { img.classList.add('ready'); };
      img.src = pageSrc(page);
      if (img.complete) img.classList.add('ready');
      // 뒷면이 넘어오기 전에 미리 디코딩해 두어 넘김 도중 빈 화면이 보이지 않게 한다
      if (img.decode) img.decode().then(function () { img.classList.add('ready'); }, function () {});
      face.insertBefore(img, shade);
      obj.img = img;
    };
    face.appendChild(shade);
    if (page) { (faceByPage[page] = faceByPage[page] || []).push(obj); }
    return obj;
  }

  function loadAround() {
    for (var p = cur - 3; p <= cur + 5; p++) {
      if (p >= 1 && p <= N && faceByPage[p]) faceByPage[p].forEach(function (o) { o.load(); });
    }
  }

  var warm = [];
  function warmAll() {
    var c = navigator.connection;
    if (c && c.saveData) return;
    var i = 1;
    (function next() {
      if (i > N) return;
      var im = new Image(); im.src = pageSrc(i++); warm.push(im);
      setTimeout(next, 120);
    })();
  }

  /* ---------- build book ---------- */
  function build() {
    book.textContent = '';
    faceByPage = {}; leaves = [];
    els.bedL = el('div', 'bed bed-l'); els.bedR = el('div', 'bed bed-r');
    els.stackL = el('div', 'stack stack-l'); els.stackR = el('div', 'stack stack-r');
    els.halfL = el('div', 'half half-l'); els.castL = el('div', 'cast cast-l'); els.halfL.appendChild(els.castL);
    els.halfR = el('div', 'half half-r'); els.castR = el('div', 'cast cast-r'); els.halfR.appendChild(els.castR);
    book.appendChild(els.bedL); book.appendChild(els.bedR);
    book.appendChild(els.stackL); book.appendChild(els.stackR);
    book.appendChild(els.halfL); book.appendChild(els.halfR);

    var count = mode === 'spread' ? Math.ceil(N / 2) : N;
    for (var i = 0; i < count; i++) {
      var fp = mode === 'spread' ? 2 * i + 1 : i + 1;
      var bp = mode === 'spread' ? 2 * i + 2 : 0;
      var leaf = el('div', 'leaf');
      var front = makeFace('front', fp);
      var back = makeFace('back', bp && bp <= N ? bp : 0);
      leaf.appendChild(front.el); leaf.appendChild(back.el);
      book.appendChild(leaf);
      leaves.push({ i: i, el: leaf, front: front, back: back, angle: 0, target: 0, anim: null });
    }
    maxF = mode === 'spread' ? count : N - 1;
    book.classList.toggle('single', mode === 'single');
    book.parentNode.classList.toggle('single', mode === 'single');
  }

  /* ---------- layout ---------- */
  function layout(force) {
    var r = stage.getBoundingClientRect();
    var sw = r.width, sh = r.height;
    if (sw < 40 || sh < 40) return;
    var newMode = (sw / sh) >= 1.2 ? 'spread' : 'single';
    var cols = newMode === 'spread' ? 2 : 1;
    var pad = sw < 700 ? 4 : 12;
    var nw = Math.floor(Math.min((sw - pad * 2) / cols, (sh - pad * 2) * RATIO));
    nw = Math.max(nw, 120);
    var nh = Math.round(nw / RATIO);

    var modeChanged = newMode !== mode || !leaves.length;
    if (modeChanged) {
      var keep = cur;
      mode = newMode;
      build();
      W = nw; H = nh; applySize();
      f = clamp(pageToF(keep), 0, maxF);
      leaves.forEach(function (l) { l.angle = l.i < f ? 180 : 0; l.target = l.angle; });
      cur = fToPage(f);
      loadAround(); updateUI(); renderAll();
    } else if (nw !== W || nh !== H || force) {
      W = nw; H = nh; applySize(); renderAll();
    }
    clampPan(); applyZoom();
  }

  function applySize() {
    var cols = mode === 'spread' ? 2 : 1;
    shiftLayer.style.width = (W * cols) + 'px';
    shiftLayer.style.height = H + 'px';
    shiftLayer.style.marginLeft = (-W * cols / 2) + 'px';
    shiftLayer.style.marginTop = (-H / 2) + 'px';
    book.style.setProperty('--pw', W + 'px');
    book.style.setProperty('--ph', H + 'px');
    book.style.setProperty('--lx', (mode === 'spread' ? W : 0) + 'px');
    book.style.setProperty('--persp', Math.round(W * (mode === 'spread' ? 3.2 : 3.6)) + 'px');
  }

  /* ---------- rendering (angle-driven) ---------- */
  function renderAll() {
    if (!leaves.length) return;
    var n = leaves.length, spread = mode === 'spread';
    var topRight = n, topLeft = -1, sumR = 0, sumL = 0, dom = null, domS = 0, maxA = 0, minA = 180;

    leaves.forEach(function (l) {
      if (l.angle < 179.9 && l.i < topRight) topRight = l.i;
      if (l.angle > 0.1 && l.i > topLeft) topLeft = l.i;
      sumR += 1 - l.angle / 180; sumL += l.angle / 180;
      if (l.angle > maxA) maxA = l.angle;
      if (l.angle < minA) minA = l.angle;
    });

    leaves.forEach(function (l) {
      var a = l.angle, s = Math.sin(a * Math.PI / 180), z, vis = true, op = 1;
      if (a <= 0.01) { z = 100 - l.i; vis = l.i <= topRight + 1; }
      else if (a >= 179.99) { z = 100 + l.i; vis = l.i >= topLeft - 1; }
      else {
        z = 200 + (a > 90 ? l.i : (n - l.i));
        if (s > domS) { domS = s; dom = l; }
      }
      if (!spread) {                      // 단일 페이지 모드: 넘어간 장은 사라짐
        if (a > 90) op = clamp(1 - (a - 90) / 50, 0, 1);
        if (a >= 140) vis = false;
      }
      l.el.style.transform = a ? 'rotateY(' + (-a).toFixed(2) + 'deg)' : 'none';
      l.el.style.zIndex = z;
      l.el.style.visibility = vis ? 'visible' : 'hidden';
      l.el.style.opacity = op < 1 ? op.toFixed(2) : '';
      var sh = (s * 0.6).toFixed(3);
      l.front.shade.style.opacity = sh; l.back.shade.style.opacity = sh;
    });

    /* 책 위치: 표지(오른쪽만)·마지막(왼쪽만)일 때 가운데 정렬 */
    var shift = 0;
    if (spread) {
      shift += -W / 2 * (1 - leaves[0].angle / 180);
      var last = leaves[n - 1];
      if (N % 2 === 0) shift += W / 2 * (last.angle / 180);
    }
    shiftLayer.style.transform = 'translateX(' + shift.toFixed(1) + 'px)';

    /* 배경(그림자/쪽 두께) */
    els.bedR.style.opacity = clamp((180 - minA) / 140, 0, 1).toFixed(2);
    els.bedL.style.opacity = spread ? clamp(maxA / 140, 0, 1).toFixed(2) : 0;
    els.bedL.style.display = spread ? '' : 'none';
    els.stackR.style.width = Math.min(11, sumR * (spread ? .8 : .35)).toFixed(1) + 'px';
    els.stackL.style.width = spread ? Math.min(11, sumL * .8).toFixed(1) + 'px' : '0px';

    /* 넘어가는 장이 드리우는 그림자 */
    if (dom) {
      var a2 = dom.angle, c = Math.cos(a2 * Math.PI / 180), o = (Math.pow(domS, .8) * .95).toFixed(3);
      if (c >= 0) {
        els.castR.style.opacity = o;
        els.castR.style.transform = 'translateX(' + (c * W).toFixed(1) + 'px)';
        els.castL.style.opacity = 0;
      } else {
        els.castL.style.opacity = spread ? o : 0;
        els.castL.style.transform = 'translateX(' + (c * W).toFixed(1) + 'px)';
        els.castR.style.opacity = 0;
      }
    } else { els.castR.style.opacity = 0; els.castL.style.opacity = 0; }
  }

  function tick(now) {
    var active = false;
    leaves.forEach(function (l) {
      var an = l.anim;
      if (!an) return;
      var t = (now - an.start) / an.dur;
      if (t < 0) { active = true; return; }
      var k = Math.min(1, t);
      l.angle = an.from + (an.to - an.from) * ease(k);
      if (k >= 1) { l.angle = an.to; l.anim = null; } else active = true;
    });
    renderAll();
    raf = active ? requestAnimationFrame(tick) : 0;
  }
  function kick() { if (!raf) raf = requestAnimationFrame(tick); }

  /* ---------- navigation ---------- */
  function goF(nf, instant) {
    nf = clamp(nf, 0, maxF);
    f = nf;
    var now = performance.now();
    leaves.forEach(function (l) { l.target = l.i < nf ? 180 : 0; });

    var fwd = leaves.filter(function (l) { return l.target === 180 && l.angle < 180 && !(l.anim && l.anim.to === 180); })
                    .sort(function (a, b) { return a.i - b.i; });
    var back = leaves.filter(function (l) { return l.target === 0 && l.angle > 0 && !(l.anim && l.anim.to === 0); })
                     .sort(function (a, b) { return b.i - a.i; });
    var many = fwd.length + back.length > 1;
    var base = reduceMotion || instant ? 0 : (many ? 640 : 900);
    var step = many ? 75 : 0;

    function start(l, rank) {
      if (instant || reduceMotion) { l.angle = l.target; l.anim = null; return; }
      var dist = Math.abs(l.target - l.angle) / 180;
      l.anim = { from: l.angle, to: l.target, start: now + rank * step, dur: Math.max(380, base * Math.max(.55, dist)) };
    }
    fwd.forEach(start); back.forEach(start);
    // 방향이 바뀌어 진행 중이던 애니메이션이 있는 장 정리
    leaves.forEach(function (l) { if (l.anim && l.anim.to !== l.target) { l.anim = null; start(l, 0); } });

    cur = fToPage(f);
    updateUI(); loadAround();
    if (instant || reduceMotion) renderAll(); else kick();
    clampPan(); applyZoom();
  }

  function goPage(p, instant) { goF(pageToF(clamp(Math.round(p) || 1, 1, N)), instant); }
  function next() { if (f < maxF) goF(f + 1); }
  function prev() { if (f > 0) goF(f - 1); }

  function visiblePages() {
    if (mode === 'single') return [cur];
    var L = f > 0 ? 2 * f : 0, R = 2 * f + 1;
    var out = [];
    if (L >= 1 && L <= N) out.push(L);
    if (R <= N) out.push(R);
    return out;
  }
  function pageLabel() {
    var v = visiblePages();
    return v.length === 2 ? v[0] + '–' + v[1] : String(v[0]);
  }

  /* ---------- UI sync ---------- */
  var pageInput = $('#pageInput'), slider = $('#slider'), sliderTip = $('#sliderTip');
  function updateUI() {
    if (document.activeElement !== pageInput) pageInput.value = pageLabel();
    pageInput.style.width = (pageLabel().length > 3 ? 64 : 44) + 'px';
    slider.value = cur;
    slider.style.setProperty('--pct', ((cur - 1) / (N - 1) * 100) + '%');
    $('#btnPrev').disabled = f <= 0;
    $('#btnNext').disabled = f >= maxF;
    $('#edgePrev').disabled = f <= 0;
    $('#edgeNext').disabled = f >= maxF;
    document.title = pageLabel() + '쪽 · ' + D.title + ' | eBook';
    try { history.replaceState(null, '', '#p=' + cur); } catch (e) { /* file:// 등 */ }
    markActive();
  }

  /* ---------- TOC & thumbnails ---------- */
  var tocBtns = [], thumbBtns = [];
  function buildToc() {
    var ol = $('#tocList');
    D.toc.forEach(function (it, idx) {
      var li = el('li', 'l' + it.level);
      var b = el('button'); b.type = 'button';
      b.innerHTML = '<span class="t"></span><span class="p"></span>';
      b.firstChild.textContent = it.title; b.lastChild.textContent = it.page;
      b.addEventListener('click', function () { goPage(it.page); closeDrawer(); });
      li.appendChild(b); ol.appendChild(li); tocBtns.push({ li: li, page: it.page, idx: idx });
    });
    var grid = $('#thumbGrid');
    for (var p = 1; p <= N; p++) (function (p) {
      var b = el('button'); b.type = 'button'; b.setAttribute('aria-label', p + '페이지로 이동');
      var im = new Image(); im.loading = 'lazy'; im.alt = ''; im.src = thumbSrc(p);
      var s = el('span'); s.textContent = p;
      b.appendChild(im); b.appendChild(s);
      b.addEventListener('click', function () { goPage(p); closeDrawer(); });
      grid.appendChild(b); thumbBtns[p] = b;
    })(p);
  }
  function markActive() {
    var vis = visiblePages();
    var maxP = 0;
    tocBtns.forEach(function (t) { if (t.page <= cur && t.page > maxP) maxP = t.page; });
    var done = false;
    tocBtns.forEach(function (t) {
      var on = !done && t.page === maxP; if (on) done = true;
      t.li.classList.toggle('active', on);
      if (on) t.li.firstChild.setAttribute('aria-current', 'true'); else t.li.firstChild.removeAttribute('aria-current');
    });
    thumbBtns.forEach(function (b, p) { if (b) b.classList.toggle('active', vis.indexOf(p) >= 0); });
  }

  var drawer = $('#drawer'), scrim = $('#scrim'), btnToc = $('#btnToc');
  function openDrawer() {
    drawer.classList.add('open'); drawer.setAttribute('aria-hidden', 'false'); btnToc.setAttribute('aria-expanded', 'true');
    scrim.hidden = false; requestAnimationFrame(function () { scrim.classList.add('show'); });
    showUI(true);
    var a = $('#tocList .active button') || $('#tocList button'); if (a && a.scrollIntoView) a.scrollIntoView({ block: 'center' });
  }
  function closeDrawer() {
    drawer.classList.remove('open'); drawer.setAttribute('aria-hidden', 'true'); btnToc.setAttribute('aria-expanded', 'false');
    scrim.classList.remove('show'); setTimeout(function () { if (!drawer.classList.contains('open')) scrim.hidden = true; }, 260);
    showUI();
  }
  function drawerOpen() { return drawer.classList.contains('open'); }
  btnToc.addEventListener('click', function () { drawerOpen() ? closeDrawer() : openDrawer(); });
  $('#btnCloseDrawer').addEventListener('click', closeDrawer);
  scrim.addEventListener('click', closeDrawer);
  function selectTab(which) {
    var toc = which === 'toc';
    $('#tabToc').setAttribute('aria-selected', toc); $('#tabThumbs').setAttribute('aria-selected', !toc);
    $('#panelToc').hidden = !toc; $('#panelThumbs').hidden = toc;
  }
  $('#tabToc').addEventListener('click', function () { selectTab('toc'); });
  $('#tabThumbs').addEventListener('click', function () { selectTab('thumbs'); });

  /* ---------- buttons / pager ---------- */
  $('#btnPrev').addEventListener('click', prev);
  $('#btnNext').addEventListener('click', next);
  $('#edgePrev').addEventListener('click', prev);
  $('#edgeNext').addEventListener('click', next);

  pageInput.addEventListener('focus', function () { pageInput.select(); });
  pageInput.addEventListener('keydown', function (e) {
    if (e.key === 'Enter') {
      var m = pageInput.value.match(/\d+/);
      if (m) goPage(parseInt(m[0], 10)); else toast('1 ~ ' + N + ' 사이의 페이지 번호를 입력하세요.');
      pageInput.blur();
    } else if (e.key === 'Escape') { pageInput.blur(); }
    e.stopPropagation();
  });
  pageInput.addEventListener('blur', function () { pageInput.value = pageLabel(); });

  var sliderWrap = slider.parentNode;
  function showTip() {
    var v = +slider.value, pct = (v - 1) / (N - 1);
    sliderTip.textContent = v + '쪽';
    sliderTip.style.left = (9 + pct * (slider.clientWidth - 18)) + 'px';
    slider.style.setProperty('--pct', (pct * 100) + '%');
    sliderWrap.classList.add('active');
  }
  slider.addEventListener('input', showTip);
  slider.addEventListener('change', function () { goPage(+slider.value); sliderWrap.classList.remove('active'); });
  slider.addEventListener('blur', function () { sliderWrap.classList.remove('active'); });
  slider.addEventListener('pointerup', function () { setTimeout(function () { sliderWrap.classList.remove('active'); }, 400); });

  /* ---------- zoom / pan ---------- */
  var zoomPct = $('#btnZoomReset');
  function applyZoom() {
    zoomLayer.style.transform = 'translate(' + panX.toFixed(1) + 'px,' + panY.toFixed(1) + 'px) scale(' + zoom.toFixed(3) + ')';
    zoomPct.textContent = Math.round(zoom * 100) + '%';
    stage.classList.toggle('zoomed', zoom > 1.001);
  }
  function clampPan() {
    if (zoom <= 1.001) { panX = 0; panY = 0; return; }
    var r = stage.getBoundingClientRect();
    var cols = mode === 'spread' && f > 0 && !(N % 2 === 0 && f === maxF) ? 2 : 1;
    var lx = Math.max(0, (W * cols * zoom - r.width) / 2) + 60;
    var ly = Math.max(0, (H * zoom - r.height) / 2) + 60;
    panX = clamp(panX, -lx, lx); panY = clamp(panY, -ly, ly);
  }
  function setZoomAt(z1, mx, my) {
    z1 = clamp(z1, 1, 4);
    if (Math.abs(z1 - zoom) < 0.0005) return;
    var qx = (mx - panX) / zoom, qy = (my - panY) / zoom;
    panX = mx - z1 * qx; panY = my - z1 * qy;
    zoom = z1 <= 1.001 ? 1 : z1;
    clampPan(); applyZoom();
  }
  function zoomBy(factor) { setZoomAt(zoom * factor, 0, 0); }
  $('#btnZoomIn').addEventListener('click', function () { zoomBy(1.25); });
  $('#btnZoomOut').addEventListener('click', function () { zoomBy(0.8); });
  zoomPct.addEventListener('click', function () { zoom = 1; panX = panY = 0; applyZoom(); });

  stage.addEventListener('wheel', function (e) {
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      var r = stage.getBoundingClientRect();
      var mx = e.clientX - (r.left + r.width / 2), my = e.clientY - (r.top + r.height / 2);
      setZoomAt(zoom * Math.exp(-e.deltaY * 0.01), mx, my);
    } else if (zoom > 1.001) {
      e.preventDefault(); panX -= e.deltaX; panY -= e.deltaY; clampPan(); applyZoom();
    }
  }, { passive: false });

  /* ---------- pointer gestures (drag-flip / pan / pinch / tap) ---------- */
  var ptrs = new Map(), g = null, pinch = null;
  function dist(a, b) { return Math.hypot(a.x - b.x, a.y - b.y); }

  stage.addEventListener('pointerdown', function (e) {
    if (e.target.closest('.edge-nav')) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (document.activeElement && document.activeElement.blur && document.activeElement !== document.body) document.activeElement.blur();
    try { stage.setPointerCapture(e.pointerId); } catch (err) { /* noop */ }
    ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
    showUI();
    if (ptrs.size === 2) {
      var v = Array.from(ptrs.values());
      pinch = { d0: Math.max(10, dist(v[0], v[1])), z0: zoom };
      cancelFlipDrag();
      g = null; return;
    }
    if (ptrs.size > 2) return;
    g = { id: e.pointerId, x0: e.clientX, y0: e.clientY, t0: performance.now(), mode: null, px: panX, py: panY, prog: 0 };
  });

  stage.addEventListener('pointermove', function (e) {
    if (!ptrs.has(e.pointerId)) return;
    ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pinch && ptrs.size >= 2) {
      var v = Array.from(ptrs.values());
      var r = stage.getBoundingClientRect();
      var mx = (v[0].x + v[1].x) / 2 - (r.left + r.width / 2), my = (v[0].y + v[1].y) / 2 - (r.top + r.height / 2);
      setZoomAt(pinch.z0 * dist(v[0], v[1]) / pinch.d0, mx, my);
      return;
    }
    if (!g || g.id !== e.pointerId) return;
    var dx = e.clientX - g.x0, dy = e.clientY - g.y0;
    if (!g.mode) {
      if (Math.hypot(dx, dy) < 8) return;
      if (zoom > 1.001) { g.mode = 'pan'; stage.classList.add('dragging'); }
      else if (Math.abs(dx) > Math.abs(dy)) {
        var dir = dx < 0 ? 1 : -1, idx = dir > 0 ? f : f - 1;
        if (idx < 0 || idx >= leaves.length || (dir > 0 && f >= maxF)) { g.mode = 'none'; return; }
        g.mode = 'flip'; g.dir = dir; g.leaf = leaves[idx]; g.leaf.anim = null;
        stage.classList.add('dragging');
      } else g.mode = 'none';
    }
    if (g.mode === 'pan') {
      panX = g.px + dx; panY = g.py + dy; clampPan(); applyZoom();
    } else if (g.mode === 'flip') {
      var span = W * (mode === 'spread' ? 1.15 : 0.9);
      var prog = g.dir > 0 ? clamp(-dx / span, 0, 1) : clamp(dx / span, 0, 1);
      g.prog = prog; g.dx = dx;
      g.leaf.angle = g.dir > 0 ? prog * 180 : 180 - prog * 180;
      renderAll();
    }
  });

  function cancelFlipDrag() {
    if (g && g.mode === 'flip') goF(f);
    stage.classList.remove('dragging');
  }

  function endPointer(e, cancelled) {
    ptrs.delete(e.pointerId);
    if (pinch && ptrs.size < 2) { pinch = null; g = null; return; }
    if (!g || g.id !== e.pointerId) return;
    var dt = Math.max(1, performance.now() - g.t0);
    if (g.mode === 'flip') {
      var v = Math.abs(g.dx || 0) / dt;
      var commit = !cancelled && (g.prog > 0.25 || (v > 0.45 && g.prog > 0.04));
      goF(commit ? f + g.dir : f);
    } else if (!g.mode && !cancelled && dt < 600) {
      handleTap(e.clientX);
    }
    stage.classList.remove('dragging');
    g = null;
  }
  stage.addEventListener('pointerup', function (e) { endPointer(e, false); });
  stage.addEventListener('pointercancel', function (e) { endPointer(e, true); });
  stage.addEventListener('contextmenu', function (e) { e.preventDefault(); });
  stage.addEventListener('dragstart', function (e) { e.preventDefault(); });

  function handleTap(x) {
    var r = stage.getBoundingClientRect(), rel = (x - r.left) / r.width;
    if (zoom > 1.001) { toggleUI(); return; }
    if (mode === 'spread') {
      if (f === 0) { next(); return; }
      if (N % 2 === 0 && f === maxF) { prev(); return; }
      if (rel < 0.45) prev(); else if (rel > 0.55) next(); else toggleUI();
    } else {
      if (rel < 0.33) prev(); else if (rel > 0.67) next(); else toggleUI();
    }
  }

  /* ---------- fullscreen / UI auto-hide ---------- */
  var uiTimer = 0;
  function isFs() { return document.body.classList.contains('fs'); }
  function realFs() { return document.fullscreenElement || document.webkitFullscreenElement; }
  function showUI(keep) {
    app.classList.remove('ui-hidden');
    clearTimeout(uiTimer);
    if (isFs() && !keep) {
      uiTimer = setTimeout(function () {
        if (!drawerOpen() && document.activeElement !== pageInput && !sliderWrap.classList.contains('active')) app.classList.add('ui-hidden');
      }, 3000);
    }
  }
  function toggleUI() {
    if (!isFs()) return;
    if (app.classList.contains('ui-hidden')) showUI(); else { clearTimeout(uiTimer); app.classList.add('ui-hidden'); }
  }
  function setFsClass(on) {
    document.body.classList.toggle('fs', on);
    $('#icFs use').setAttribute('href', on ? '#i-min' : '#i-max');
    $('#btnFs').setAttribute('aria-label', on ? '전체 화면 종료' : '전체 화면');
    app.classList.remove('ui-hidden');
    requestAnimationFrame(function () { layout(true); showUI(); });
  }
  function toggleFs() {
    var root = document.documentElement;
    if (realFs()) {
      (document.exitFullscreen || document.webkitExitFullscreen).call(document);
    } else if (isFs()) {
      setFsClass(false);                           // iOS 등 의사(pseudo) 전체 화면 종료
    } else if (root.requestFullscreen || root.webkitRequestFullscreen) {
      var p = (root.requestFullscreen || root.webkitRequestFullscreen).call(root);
      if (p && p.catch) p.catch(function () { setFsClass(true); });
    } else {
      setFsClass(true);
    }
  }
  function onFsChange() { setFsClass(!!realFs()); }
  document.addEventListener('fullscreenchange', onFsChange);
  document.addEventListener('webkitfullscreenchange', onFsChange);
  $('#btnFs').addEventListener('click', toggleFs);
  document.addEventListener('pointermove', function (e) { if (e.pointerType === 'mouse' && isFs()) showUI(); });

  /* ---------- music ---------- */
  var audio = null, musicOn = false, fadeT = 0, TARGET_VOL = 0.7;
  var btnMusic = $('#btnMusic');
  function setMusicUI(on) {
    btnMusic.setAttribute('aria-pressed', on ? 'true' : 'false');
    btnMusic.setAttribute('aria-label', on ? '배경음악 정지' : '배경음악 재생');
    btnMusic.title = (on ? '배경음악 정지' : '배경음악 재생') + ' (M)';
  }
  function fade(to, ms, done) {
    clearInterval(fadeT);
    var from = audio.volume, t0 = performance.now();
    fadeT = setInterval(function () {
      var k = Math.min(1, (performance.now() - t0) / ms);
      try { audio.volume = clamp(from + (to - from) * k, 0, 1); } catch (e) { /* iOS: volume 읽기 전용 */ }
      if (k >= 1) { clearInterval(fadeT); if (done) done(); }
    }, 40);
  }
  function playMusic() {
    if (!audio) {
      audio = new Audio('assets/audio/bgm.mp3');
      audio.loop = true; audio.preload = 'auto';
      audio.addEventListener('error', function () { musicOn = false; setMusicUI(false); toast('배경음악 파일(assets/audio/bgm.mp3)을 불러올 수 없습니다.'); });
    }
    try { audio.volume = 0; } catch (e) { /* noop */ }
    var p = audio.play();
    musicOn = true; setMusicUI(true);
    var ok = function () { fade(TARGET_VOL, 1500); };
    if (p && p.then) p.then(ok).catch(function () { musicOn = false; setMusicUI(false); toast('브라우저가 자동 재생을 막았습니다. 음악 버튼을 다시 눌러 주세요.'); });
    else ok();
  }
  function stopMusic() {
    musicOn = false; setMusicUI(false);
    if (audio) fade(0, 600, function () { audio.pause(); });
  }
  function toggleMusic() { musicOn ? stopMusic() : playMusic(); }
  btnMusic.addEventListener('click', toggleMusic);

  /* ---------- keyboard ---------- */
  document.addEventListener('keydown', function (e) {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    var t = e.target;
    if (t && t.tagName === 'INPUT') return;
    if (!$('#intro').classList.contains('hide')) { if (e.key === 'Enter') startReading(false); return; }
    switch (e.key) {
      case 'ArrowRight': case 'PageDown': case ' ': if (t && t.tagName === 'BUTTON' && e.key === ' ') return; e.preventDefault(); next(); break;
      case 'ArrowLeft': case 'PageUp': e.preventDefault(); prev(); break;
      case 'Home': e.preventDefault(); goPage(1); break;
      case 'End': e.preventDefault(); goPage(N); break;
      case '+': case '=': zoomBy(1.25); break;
      case '-': case '_': zoomBy(0.8); break;
      case '0': zoom = 1; panX = panY = 0; applyZoom(); break;
      case 'f': case 'F': toggleFs(); break;
      case 'm': case 'M': toggleMusic(); break;
      case 't': case 'T': drawerOpen() ? closeDrawer() : openDrawer(); break;
      case 'Escape': if (drawerOpen()) closeDrawer(); break;
      default: return;
    }
    showUI();
  });
  window.addEventListener('hashchange', function () {
    var m = location.hash.match(/p=(\d+)/); if (m && +m[1] !== cur) goPage(+m[1]);
  });

  /* ---------- intro ---------- */
  var intro = $('#intro');
  function startReading(withMusic) {
    if (intro.classList.contains('hide')) return;
    intro.classList.add('hide'); intro.setAttribute('aria-hidden', 'true');
    if (withMusic) playMusic();
    showUI();
    stage.setAttribute('tabindex', '-1');
    try { stage.focus({ preventScroll: true }); } catch (e) { /* noop */ }
  }
  $('#introStart').addEventListener('click', function () { startReading(false); });
  $('#introMusic').addEventListener('click', function () { startReading(true); });

  /* ---------- init ---------- */
  function init() {
    $('#pageTotal').textContent = N;
    slider.max = N;
    buildToc();
    var m = location.hash.match(/p=(\d+)/) || location.search.match(/[?&]page=(\d+)/);
    cur = m ? clamp(+m[1], 1, N) : 1;
    layout(true);
    goPage(cur, true);
    if ('ResizeObserver' in window) new ResizeObserver(function () { layout(); }).observe(stage);
    window.addEventListener('resize', function () { layout(); });
    window.addEventListener('orientationchange', function () { setTimeout(layout, 250); });
    setTimeout(warmAll, 1200);
    $('#introStart').focus();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
