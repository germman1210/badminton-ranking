/* 積分走勢圖：單一數列折線圖（SVG），可用手指拖曳或滑鼠移動查看每場的積分 */
(function (root) {
  'use strict';

  const NS = 'http://www.w3.org/2000/svg';
  const HEIGHT = 180;
  const PAD = { top: 16, right: 46, bottom: 26, left: 42 };
  let observer = null;

  function svgEl(name, attrs, parent) {
    const node = document.createElementNS(NS, name);
    for (const key in attrs) node.setAttribute(key, attrs[key]);
    if (parent) parent.appendChild(node);
    return node;
  }

  /** 取漂亮的刻度間距（5、10、20、25、50、100…） */
  function niceStep(range, targetTicks) {
    const raw = range / targetTicks;
    const mag = Math.pow(10, Math.floor(Math.log10(raw)));
    const norm = raw / mag;
    const step = norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 2.5 ? 2.5 : norm <= 5 ? 5 : 10;
    return step * mag;
  }

  /**
   * points: [{ rating, title, detail }]，第一個是起始積分
   */
  function draw(container, points) {
    container.textContent = '';
    const width = Math.max(260, container.clientWidth);
    const n = points.length;
    const values = points.map((p) => p.rating);

    let lo = Math.min(...values);
    let hi = Math.max(...values);
    if (hi - lo < 20) {
      const mid = (hi + lo) / 2;
      lo = mid - 10;
      hi = mid + 10;
    }
    const step = niceStep(hi - lo, 4);
    lo = Math.floor(lo / step) * step;
    hi = Math.ceil(hi / step) * step;

    const innerW = width - PAD.left - PAD.right;
    const innerH = HEIGHT - PAD.top - PAD.bottom;
    const x = (i) => PAD.left + (n === 1 ? innerW / 2 : (i / (n - 1)) * innerW);
    const y = (v) => PAD.top + (1 - (v - lo) / (hi - lo)) * innerH;

    const last = n - 1;
    const svg = svgEl('svg', {
      viewBox: `0 0 ${width} ${HEIGHT}`,
      width,
      height: HEIGHT,
      class: 'rc-svg',
      role: 'img',
      tabindex: '0',
      'aria-label': `積分走勢：從 ${Math.round(values[0])} 到 ${Math.round(values[last])}，共 ${last} 場，` +
        `最高 ${Math.round(Math.max(...values))}、最低 ${Math.round(Math.min(...values))}。可用左右方向鍵逐場查看。`,
    }, container);

    // 格線與 Y 軸刻度
    for (let v = lo; v <= hi + 1e-9; v += step) {
      svgEl('line', { x1: PAD.left, x2: width - PAD.right, y1: y(v), y2: y(v), class: 'rc-grid' }, svg);
      const tick = svgEl('text', { x: PAD.left - 8, y: y(v), class: 'rc-tick', 'text-anchor': 'end', dy: '0.35em' }, svg);
      tick.textContent = Math.round(v);
    }

    // X 軸：起始與最後一場
    const startLabel = svgEl('text', { x: x(0), y: HEIGHT - 6, class: 'rc-tick', 'text-anchor': 'start' }, svg);
    startLabel.textContent = '起始';
    const endLabel = svgEl('text', { x: x(last), y: HEIGHT - 6, class: 'rc-tick', 'text-anchor': 'end' }, svg);
    endLabel.textContent = `第 ${last} 場`;

    // 折線
    const d = points.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.rating).toFixed(1)}`).join('');
    svgEl('path', { d, class: 'rc-line' }, svg);

    // 終點與數值
    svgEl('circle', { cx: x(last), cy: y(values[last]), r: 4, class: 'rc-dot' }, svg);
    const endValue = svgEl('text', { x: x(last) + 10, y: y(values[last]), dy: '0.35em', class: 'rc-end' }, svg);
    endValue.textContent = Math.round(values[last]);

    // 互動：十字線 + 提示框
    const cross = svgEl('line', { y1: PAD.top, y2: PAD.top + innerH, class: 'rc-cross', visibility: 'hidden' }, svg);
    const focusDot = svgEl('circle', { r: 4, class: 'rc-dot', visibility: 'hidden' }, svg);
    svgEl('rect', { x: 0, y: 0, width, height: HEIGHT, class: 'rc-hit' }, svg);

    const tip = document.createElement('div');
    tip.className = 'rc-tip';
    tip.hidden = true;
    container.appendChild(tip);

    let current = -1;

    function show(i) {
      current = i;
      const px = x(i);
      const py = y(values[i]);
      cross.setAttribute('x1', px);
      cross.setAttribute('x2', px);
      cross.setAttribute('visibility', 'visible');
      focusDot.setAttribute('cx', px);
      focusDot.setAttribute('cy', py);
      focusDot.setAttribute('visibility', 'visible');

      tip.textContent = '';
      const value = document.createElement('strong');
      value.textContent = Math.round(values[i]);
      const title = document.createElement('span');
      title.textContent = points[i].title;
      tip.append(value, title);
      if (points[i].detail) {
        const detail = document.createElement('span');
        detail.textContent = points[i].detail;
        tip.append(detail);
      }
      tip.hidden = false;

      const scale = svg.getBoundingClientRect().width / width || 1;
      const tipW = tip.offsetWidth;
      const tipH = tip.offsetHeight;
      const left = Math.max(0, Math.min(container.clientWidth - tipW, px * scale - tipW / 2));
      let top = py * scale - tipH - 12;
      if (top < 0) top = py * scale + 12;
      tip.style.left = `${left}px`;
      tip.style.top = `${top}px`;
    }

    function hide() {
      current = -1;
      cross.setAttribute('visibility', 'hidden');
      focusDot.setAttribute('visibility', 'hidden');
      tip.hidden = true;
    }

    function indexAt(evt) {
      const rect = svg.getBoundingClientRect();
      const px = (evt.clientX - rect.left) * (width / rect.width);
      const i = Math.round(((px - PAD.left) / innerW) * (n - 1));
      return Math.max(0, Math.min(last, i));
    }

    svg.addEventListener('pointerdown', (e) => show(indexAt(e)));
    svg.addEventListener('pointermove', (e) => show(indexAt(e)));
    svg.addEventListener('pointerleave', (e) => {
      if (e.pointerType === 'mouse') hide();
    });
    svg.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
        e.preventDefault();
        const start = current < 0 ? last : current;
        show(Math.max(0, Math.min(last, start + (e.key === 'ArrowRight' ? 1 : -1))));
      } else if (e.key === 'Escape') {
        hide();
      }
    });
    svg.addEventListener('blur', hide);
  }

  /** 畫圖並在寬度改變時重畫 */
  function mount(container, points) {
    if (observer) observer.disconnect();
    let lastWidth = 0;
    const redraw = () => {
      const w = container.clientWidth;
      if (w && w !== lastWidth) {
        lastWidth = w;
        draw(container, points);
      }
    };
    redraw();
    if ('ResizeObserver' in root) {
      observer = new ResizeObserver(redraw);
      observer.observe(container);
    }
  }

  root.RatingChart = { mount };
})(globalThis);
