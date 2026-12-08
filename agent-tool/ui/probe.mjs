// Serialized by Playwright: keep every dependency inside this function.
export function probeLayout({ surface, rules, inspect = false } = {}) {
  const checks = [], diagnostics = [];
  const sources = {
    'UI-LAYOUT-CANVAS': ['browser-extension/entrypoints/workspace/editor-board.css', 'browser-extension/entrypoints/workspace/EditorBoard.tsx', 'browser-extension/lib/editor-board.ts'],
    'UI-IMAGE-PREVIEW': ['browser-extension/entrypoints/popup/image-preview.css', 'browser-extension/entrypoints/popup/ImagePreview.tsx'],
  };
  const app = document.querySelector('.app.workspace-app');
  const q = selector => app?.querySelector(selector);
  const near = (a, b) => Math.abs(a - b) <= 1;
  const px = value => parseFloat(value) || 0;
  const rect = node => {
    const box = node.getBoundingClientRect();
    return Object.fromEntries(['x', 'y', 'width', 'height', 'top', 'right', 'bottom', 'left'].map(key => [key, Math.round(box[key] * 100) / 100]));
  };
  const name = node => `${node.tagName.toLowerCase()}${[...node.classList].slice(0, 4).map(value => `.${value}`).join('')}`;
  const visible = node => {
    if (!node?.getClientRects().length) return false;
    let { left, right, top, bottom } = node.getBoundingClientRect();
    if (right <= left || bottom <= top) return false;
    for (let item = node; item; item = item.parentElement) {
      const css = getComputedStyle(item);
      if (item.hidden || css.display === 'none' || css.visibility === 'hidden' || css.visibility === 'collapse' || Number(css.opacity) === 0) return false;
      if (item === node || css.display === 'contents') continue;
      const box = item.getBoundingClientRect(), x = box.left + item.clientLeft, y = box.top + item.clientTop;
      if (/^(hidden|clip)$/.test(css.overflowX)) { left = Math.max(left, x); right = Math.min(right, x + item.clientWidth); }
      // Scrollable content can be brought into view; test its scrollport against outer clips.
      else if (/^(auto|scroll)$/.test(css.overflowX) && item.scrollWidth > item.clientWidth + 1) { left = x; right = x + item.clientWidth; }
      if (/^(hidden|clip)$/.test(css.overflowY)) { top = Math.max(top, y); bottom = Math.min(bottom, y + item.clientHeight); }
      else if (/^(auto|scroll)$/.test(css.overflowY) && item.scrollHeight > item.clientHeight + 1) { top = y; bottom = y + item.clientHeight; }
      if (right <= left || bottom <= top) return false;
    }
    return true;
  };
  const record = (ruleId, status, target, expected, actual, message, node) => {
    checks.push({ ruleId, status, target, expected, actual, sourceFiles: sources[ruleId] || [], message });
    if ((status !== 'failed' && !inspect) || diagnostics.length >= 16) return;
    for (const root of Array.isArray(node) ? node : [node]) {
      if (diagnostics.length >= 16) break;
      const ancestors = [];
      for (let item = root, depth = 0; item && depth < 5; item = item.parentElement, depth++) {
        const css = getComputedStyle(item), box = rect(item);
        ancestors.push({ target: name(item), rect: box, computedStyle: Object.fromEntries([
          'display', 'position', 'boxSizing', 'width', 'height', 'minWidth', 'minHeight', 'padding', 'margin',
          'borderWidth', 'gap', 'gridTemplateColumns', 'gridTemplateRows', 'overflowX', 'overflowY', 'visibility', 'transform', 'objectFit', 'objectPosition',
        ].map(key => [key, css[key]])), scroll: { clientWidth: item.clientWidth, clientHeight: item.clientHeight, scrollWidth: item.scrollWidth, scrollHeight: item.scrollHeight },
        clipping: { x: /hidden|clip|auto|scroll/.test(css.overflowX) && item.scrollWidth > item.clientWidth + 1, y: /hidden|clip|auto|scroll/.test(css.overflowY) && item.scrollHeight > item.clientHeight + 1 } });
      }
      diagnostics.push({ ruleId, target, ...(Array.isArray(node) && { measuredTarget: name(root) }), sourceCandidates: sources[ruleId] || [], note: 'Source candidates and measured ancestors are diagnostic evidence, not a root-cause attribution.', ancestors });
    }
  };
  const assert = (id, ok, target, expected, actual, message, node) => record(id, ok ? 'passed' : 'failed', target, expected, actual, message, node);
  const required = (id, selector) => {
    const node = q(selector);
    if (!node) record(id, 'failed', selector, 'target present', null, 'Expected target is missing.', app);
    return node;
  };
  const skip = (id, target, message) => record(id, 'skipped', target, null, null, message);
  for (const id of rules || Object.keys(sources)) {
    if (!sources[id]) { record(id, 'failed', 'rule', 'known rule ID', id, 'Unknown geometry rule.'); continue; }
    if (surface !== 'workspace') { record(id, 'failed', 'surface', 'workspace', surface ?? null, 'Unsupported surface.'); continue; }
    if (!app) { record(id, 'failed', '.app.workspace-app', 'app root present', null, 'Expected app root is missing.'); continue; }
    if (id === 'UI-LAYOUT-CANVAS') {
      if (q('.gallery-main') || q('.workspace-body[data-history="true"]') || q('main > .empty')) { skip(id, '.workspace-body', 'Gallery, project library or explicit new-project empty state has no editor board.'); continue; }
      const body = required(id, '.workspace-body'), board = required(id, '.editor-board'), toolbar = required(id, '.editor-toolbar'), zoom = required(id, '.editor-zoom');
      if (!body || !board) continue;
      const area = rect(body), frame = rect(board);
      assert(id, visible(board) && near(frame.left, area.left) && near(frame.right, area.right) && near(frame.top, area.top) && near(frame.bottom, area.bottom),
        '.editor-board', { rect: area, visible: true }, { rect: frame, visible: visible(board) }, 'The board must fill the workspace body.', board);
      if (!toolbar) continue;
      const bar = rect(toolbar), centre = (frame.left + frame.right) / 2;
      const placed = { visible: visible(toolbar), centreOffset: Math.round(((bar.left + bar.right) / 2 - centre) * 100) / 100, bottomGap: Math.round((frame.bottom - bar.bottom) * 100) / 100, inside: bar.left >= frame.left - 1 && bar.right <= frame.right + 1, overflow: toolbar.scrollWidth > toolbar.clientWidth + 1 };
      assert(id, placed.visible && near(placed.centreOffset, 0) && near(placed.bottomGap, 16) && placed.inside && !placed.overflow,
        '.editor-toolbar', { visible: true, centreOffset: 0, bottomGap: 16, inside: true, overflow: false, tolerance: 1 }, placed, 'The toolbar floats centred 16px above the board bottom, inside it, without overflow.', toolbar);
      if (zoom) {
        const box = rect(zoom), clear = box.right <= bar.left || box.left >= bar.right || box.bottom <= bar.top || box.top >= bar.bottom;
        assert(id, visible(zoom) && clear, '.editor-zoom', { visible: true, overlapsToolbar: false }, { visible: visible(zoom), overlapsToolbar: !clear, zoom: box, toolbar: bar }, 'The zoom island never overlaps the toolbar.', [zoom, toolbar]);
      }
      // The fitted view shows every node inside the board and above the toolbar.
      const nodes = [...board.querySelectorAll('[data-board-node]')];
      if (!nodes.length) record(id, 'failed', '[data-board-node]', 'board nodes present', 0, 'The board has no nodes.', board);
      for (const node of nodes) {
        const box = rect(node), target = `[data-board-node="${node.dataset.boardNode}"]`;
        const inside = box.width > 0 && box.height > 0 && box.left >= frame.left - 1 && box.right <= frame.right + 1 && box.top >= frame.top - 1 && box.bottom <= bar.top + 1;
        assert(id, visible(node) && inside, target, { visible: true, within: { left: frame.left, right: frame.right, top: frame.top, bottom: bar.top } }, { visible: visible(node), rect: box }, 'A fitted node sits inside the board, above the toolbar.', node);
      }
      // Flow lines: input → prompt, and prompt → every output group.
      const ids = nodes.map(node => node.dataset.boardNode), outputs = ids.filter(value => value.startsWith('output:')).length;
      const expected = ids.includes('prompt') ? (ids.includes('input') ? 1 : 0) + outputs : 0, drawn = board.querySelectorAll('.editor-edges path').length;
      assert(id, drawn === expected, '.editor-edges', { paths: expected }, { paths: drawn }, 'Each node after the inputs is joined by one flow line.', board.querySelector('.editor-edges') || board);
    }
    if (id === 'UI-IMAGE-PREVIEW') {
      const frames = [...app.querySelectorAll('.image-preview')].filter(visible);
      const loose = [...app.querySelectorAll('.editor-input .editor-tile img')].filter(img => visible(img) && !img.closest('.image-preview') && !img.closest('.generation-effect'));
      for (const img of loose) record(id, 'failed', name(img), 'ImagePreview wrapper', 'unwrapped image', 'Previewable canvas image bypasses the shared preview component.', img);
      if (!frames.length && !loose.length) {
        if (q('.loading-placeholder, .editor-add, .empty, .gallery-main, .workspace-body[data-history="true"]')) skip(id, '.image-preview', 'Explicit empty, loading, gallery or library state has no visible preview image.');
        else record(id, 'failed', '.image-preview', 'visible preview target or explicit non-image state', null, 'Expected preview targets are missing.', app);
      }
      frames.forEach((frame, index) => {
        const target = `.image-preview[${index}]`, img = frame.querySelector('img'), button = frame.querySelector('.image-preview-trigger');
        if (!img) { record(id, 'failed', target, 'image element present', null, 'Preview image element is missing.', frame); return; }
        if (!img.complete || !img.naturalWidth || !img.naturalHeight) { assert(id, !visible(button), target, 'button hidden while image unavailable', { imageReady: false, buttonVisible: visible(button) }, 'Unavailable images must not expose a preview button.', frame); return; }
        if (!visible(button)) { record(id, 'failed', target, 'visible preview button', null, 'Loaded preview image is missing its visible button.', frame); return; }
        const css = getComputedStyle(img), imageBox = rect(img), buttonBox = rect(button);
        const width = img.clientWidth - px(css.paddingLeft) - px(css.paddingRight), height = img.clientHeight - px(css.paddingTop) - px(css.paddingBottom);
        const contained = css.objectFit === 'contain' || css.objectFit === 'scale-down';
        const scale = Math.min(width / img.naturalWidth, height / img.naturalHeight, css.objectFit === 'scale-down' ? 1 : Infinity);
        const drawnWidth = contained ? img.naturalWidth * scale : width, drawnHeight = contained ? img.naturalHeight * scale : height;
        // On a zoomed board, rects are scaled; compare in the image's own CSS pixels.
        const zoom = img.offsetWidth ? imageBox.width / img.offsetWidth : 1;
        const right = imageBox.left + (img.clientLeft + px(css.paddingLeft) + (width + drawnWidth) / 2) * zoom;
        const bottom = imageBox.top + (img.clientTop + px(css.paddingTop) + (height + drawnHeight) / 2) * zoom;
        const local = value => Math.round(value / zoom * 100) / 100;
        const actual = { width: local(buttonBox.width), height: local(buttonBox.height), rightInset: local(right - buttonBox.right), bottomInset: local(bottom - buttonBox.bottom), zoom: Math.round(zoom * 1000) / 1000, objectFit: css.objectFit, objectPosition: css.objectPosition };
        assert(id, contained && near(actual.width, 34) && near(actual.height, 34) && near(actual.rightInset, 4) && near(actual.bottomInset, 4) && css.objectPosition === '50% 50%',
          target, { width: 34, height: 34, rightInset: 4, bottomInset: 4, objectFit: 'contain or scale-down', objectPosition: '50% 50%', tolerance: 1 }, actual, 'Measure button against the centered visible image, including contain letterboxing.', button);
      });
    }
  }
  return { checks, diagnostics };
}
