const { invoke } = window.__TAURI__.core;

const freeze = document.getElementById('freeze');
const hint = document.getElementById('hint');
const selectionEl = document.getElementById('selection');
const sizeEl = document.getElementById('size');
const toolbar = document.getElementById('toolbar');
const actions = document.getElementById('actions');
const faceColor = document.querySelector('.face-color');
const faceSize = document.querySelector('.face-size');
const toastEl = document.getElementById('toast');
const btnSave = document.getElementById('btn-save');
const btnCopy = document.getElementById('btn-copy');
const btnCancel = document.getElementById('btn-cancel');
const btnUndo = document.getElementById('btn-undo');
const editCanvas = document.getElementById('edit');
const textInput = document.getElementById('text-input');
const blurPreview = document.getElementById('blur-preview');

let drag = null;
let sel = null;
let busy = false;

let edit = null;
let tool = null;
let color = '#ff3b30';
let sizeKey = 'm';
let drawing = null;
let moving = null;
let zoneDrag = null;

const SIZES = {
    pencil: { s: 2, m: 4, l: 7 },
    marker: { s: 10, m: 16, l: 24 },
    shape: { s: 2, m: 4, l: 7 },
    text: { s: 16, m: 24, l: 36 },
    blur: { s: 6, m: 12, l: 20 },
};
const UNDO_LIMIT = 10;
const HANDLE_GRAB = 8;
const FRAME_GRAB = 6;
const RESIZE_CURSORS = {
    nw: 'nwse-resize', se: 'nwse-resize',
    ne: 'nesw-resize', sw: 'nesw-resize',
    n: 'ns-resize', s: 'ns-resize',
    e: 'ew-resize', w: 'ew-resize',
};

init();

async function init() {
    try {
        const buf = await invoke('get_capture');
        freeze.src = URL.createObjectURL(new Blob([buf], { type: 'image/png' }));
        await freeze.decode();
    } catch (e) {
        hint.textContent = 'Ошибка захвата: ' + e;
    }
}

function scaleX() {
    return freeze.naturalWidth / window.innerWidth;
}

function scaleY() {
    return freeze.naturalHeight / window.innerHeight;
}

function clamp(v, min, max) {
    return Math.min(Math.max(v, min), max);
}

function cssToCanvas(x, y) {
    return [(x - sel.x) * scaleX(), (y - sel.y) * scaleY()];
}

function insideSelXY(x, y) {
    return sel && x >= sel.x && x <= sel.x + sel.w && y >= sel.y && y <= sel.y + sel.h;
}

function insideSel(e) {
    return insideSelXY(e.clientX, e.clientY);
}

function widthFor(kind, key) {
    return SIZES[kind][key] * scaleX();
}

function lineWidth(kind) {
    return widthFor(kind, sizeKey);
}

function handleAt(cx, cy) {
    if (!sel || !edit) return null;
    const { x, y, w, h } = sel;
    const pts = {
        nw: [x, y], n: [x + w / 2, y], ne: [x + w, y],
        w: [x, y + h / 2], e: [x + w, y + h / 2],
        sw: [x, y + h], s: [x + w / 2, y + h], se: [x + w, y + h],
    };
    for (const [id, [hx, hy]] of Object.entries(pts)) {
        if (Math.abs(cx - hx) <= HANDLE_GRAB && Math.abs(cy - hy) <= HANDLE_GRAB) return id;
    }
    return null;
}

function nearFrame(cx, cy) {
    if (!insideSelXY(cx, cy)) return false;
    const dx = Math.min(Math.abs(cx - sel.x), Math.abs(cx - (sel.x + sel.w)));
    const dy = Math.min(Math.abs(cy - sel.y), Math.abs(cy - (sel.y + sel.h)));
    return dx <= FRAME_GRAB || dy <= FRAME_GRAB;
}

function renderSelection() {
    selectionEl.style.left = sel.x + 'px';
    selectionEl.style.top = sel.y + 'px';
    selectionEl.style.width = sel.w + 'px';
    selectionEl.style.height = sel.h + 'px';
    selectionEl.hidden = false;

    sizeEl.textContent =
        Math.round(sel.w * scaleX()) + ' × ' + Math.round(sel.h * scaleY());
    sizeEl.hidden = false;
    const sizeTop = sel.y - sizeEl.offsetHeight - 6;
    sizeEl.style.left = clamp(sel.x, 4, window.innerWidth - sizeEl.offsetWidth - 4) + 'px';
    sizeEl.style.top = (sizeTop >= 4 ? sizeTop : sel.y + 6) + 'px';
}

function destroyEditor() {
    edit = null;
    drawing = null;
    moving = null;
    zoneDrag = null;
    editCanvas.hidden = true;
    blurPreview.hidden = true;
    textInput.hidden = true;
    selectionEl.classList.remove('final');
}

function clearSelection() {
    sel = null;
    drag = null;
    selectionEl.hidden = true;
    sizeEl.hidden = true;
    toolbar.hidden = true;
    actions.hidden = true;
    destroyEditor();
}

function recrop() {
    const w = Math.max(1, Math.round(sel.w * scaleX()));
    const h = Math.max(1, Math.round(sel.h * scaleY()));
    edit.baseCanvas.width = w;
    edit.baseCanvas.height = h;
    edit.baseCanvas.getContext('2d').drawImage(
        freeze,
        Math.round(sel.x * scaleX()), Math.round(sel.y * scaleY()), w, h,
        0, 0, w, h
    );
    editCanvas.width = w;
    editCanvas.height = h;
    editCanvas.style.left = sel.x + 'px';
    editCanvas.style.top = sel.y + 'px';
    editCanvas.style.width = sel.w + 'px';
    editCanvas.style.height = sel.h + 'px';
}

function initEditor() {
    const baseCanvas = document.createElement('canvas');
    editCanvas.hidden = false;
    edit = { ctx: editCanvas.getContext('2d'), baseCanvas, objects: [], undo: [] };
    recrop();
    selectionEl.classList.add('final');
    render();
    updateUndoBtn();
}

function applySel(s) {
    sel = s;
    recrop();
    renderSelection();
    if (!toolbar.hidden) {
        placeToolbar();
        placeActions();
    }
}

function render() {
    if (!edit) return;
    const { ctx, baseCanvas, objects } = edit;
    ctx.drawImage(baseCanvas, 0, 0);
    for (const o of objects) if (o.type === 'blur') drawBlur(o);
    for (const o of objects) if (o.type !== 'blur') drawObject(o);
    if (drawing && drawing.type !== 'blur') drawObject(drawing);
}

function pushUndo() {
    if (!edit) return;
    edit.undo.push({ objects: structuredClone(edit.objects), sel: { ...sel } });
    if (edit.undo.length > UNDO_LIMIT) edit.undo.shift();
    updateUndoBtn();
}

function undo() {
    if (!edit || !edit.undo.length) return;
    const snap = edit.undo.pop();
    edit.objects = snap.objects;
    applySel(snap.sel);
    render();
    updateUndoBtn();
}

function updateUndoBtn() {
    btnUndo.disabled = !edit || !edit.undo.length;
}

function placeToolbar() {
    toolbar.hidden = false;
    const tw = toolbar.offsetWidth;
    const th = toolbar.offsetHeight;
    const left = clamp(sel.x + sel.w - tw, 8, window.innerWidth - tw - 8);
    let top = sel.y + sel.h + 8;
    if (top + th > window.innerHeight - 8) {
        top = sel.y - th - 8;
    }
    if (top < 8) {
        top = clamp(sel.y + sel.h - th - 8, 8, window.innerHeight - th - 8);
    }
    toolbar.style.left = left + 'px';
    toolbar.style.top = top + 'px';
}

function placeActions() {
    actions.hidden = false;
    const aw = actions.offsetWidth;
    const ah = actions.offsetHeight;
    let left = sel.x + sel.w + 8;
    if (left + aw > window.innerWidth - 8) {
        left = Math.max(8, sel.x + sel.w - aw - 8);
    }
    const top = clamp(sel.y + sel.h - ah, 8, window.innerHeight - ah - 8);
    actions.style.left = left + 'px';
    actions.style.top = top + 'px';
}

function updateZone(e) {
    const z = zoneDrag;
    const s = { ...z.sel0 };
    if (z.mode === 'move') {
        s.x = clamp(z.sel0.x + (e.clientX - z.x0), 0, window.innerWidth - s.w);
        s.y = clamp(z.sel0.y + (e.clientY - z.y0), 0, window.innerHeight - s.h);
    } else {
        const right = s.x + s.w;
        const bottom = s.y + s.h;
        const cx = clamp(e.clientX, 0, window.innerWidth);
        const cy = clamp(e.clientY, 0, window.innerHeight);
        if (z.handle.includes('w')) { s.x = Math.min(cx, right - 4); s.w = right - s.x; }
        if (z.handle.includes('e')) { s.w = Math.max(4, cx - s.x); }
        if (z.handle.includes('n')) { s.y = Math.min(cy, bottom - 4); s.h = bottom - s.y; }
        if (z.handle.includes('s')) { s.h = Math.max(4, cy - s.y); }
        // Keep annotations pinned to screen position when the crop origin moves.
        const ox = (s.x - sel.x) * scaleX();
        const oy = (s.y - sel.y) * scaleY();
        if (ox || oy) {
            for (const o of edit.objects) {
                o.dx = (o.dx || 0) - ox;
                o.dy = (o.dy || 0) - oy;
            }
        }
    }
    sel = s;
    recrop();
    renderSelection();
    placeToolbar();
    placeActions();
    render();
}

function updateCursor(e) {
    let cur = 'crosshair';
    if (sel && edit && !drag) {
        const h = handleAt(e.clientX, e.clientY);
        if (h) {
            cur = RESIZE_CURSORS[h];
        } else {
            const [cx, cy] = cssToCanvas(e.clientX, e.clientY);
            if (hitTest(cx, cy)) cur = 'move';
            else if (insideSel(e) && (nearFrame(e.clientX, e.clientY) || !tool)) cur = 'move';
        }
    }
    document.body.style.cursor = cur;
}

document.addEventListener('mousedown', (e) => {
    if (busy || e.button !== 0 || toolbar.contains(e.target) || actions.contains(e.target)) return;
    if (!freeze.naturalWidth) return;
    if (e.target === textInput) return;
    if (!textInput.hidden) {
        commitText();
        return;
    }
    if (sel && edit) {
        const h = handleAt(e.clientX, e.clientY);
        if (h) {
            pushUndo();
            zoneDrag = { mode: 'resize', handle: h, sel0: { ...sel } };
            return;
        }
        const [cx, cy] = cssToCanvas(e.clientX, e.clientY);
        const obj = hitTest(cx, cy);
        if (obj) {
            pushUndo();
            moving = { obj, x0: cx, y0: cy, dx: obj.dx || 0, dy: obj.dy || 0 };
            return;
        }
        if (insideSel(e) && (nearFrame(e.clientX, e.clientY) || !tool)) {
            pushUndo();
            zoneDrag = { mode: 'move', x0: e.clientX, y0: e.clientY, sel0: { ...sel } };
            return;
        }
        if (tool && insideSel(e)) {
            if (tool === 'text') e.preventDefault();
            startDraw(e);
            return;
        }
    }
    hint.hidden = true;
    toolbar.hidden = true;
    actions.hidden = true;
    destroyEditor();
    drag = { x0: e.clientX, y0: e.clientY };
    sel = { x: e.clientX, y: e.clientY, w: 0, h: 0 };
    renderSelection();
});

document.addEventListener('mousemove', (e) => {
    if (zoneDrag) {
        updateZone(e);
        return;
    }
    if (moving) {
        const [x, y] = cssToCanvas(e.clientX, e.clientY);
        moving.obj.dx = moving.dx + (x - moving.x0);
        moving.obj.dy = moving.dy + (y - moving.y0);
        render();
        return;
    }
    if (drawing) {
        moveDraw(e);
        return;
    }
    if (drag) {
        sel = {
            x: Math.min(drag.x0, e.clientX),
            y: Math.min(drag.y0, e.clientY),
            w: Math.abs(e.clientX - drag.x0),
            h: Math.abs(e.clientY - drag.y0),
        };
        renderSelection();
        return;
    }
    updateCursor(e);
});

document.addEventListener('mouseup', (e) => {
    if (e.button !== 0) return;
    if (zoneDrag) {
        zoneDrag = null;
        return;
    }
    if (moving) {
        moving = null;
        return;
    }
    if (drawing) {
        endDraw();
        return;
    }
    if (!drag) return;
    drag = null;
    if (!sel || sel.w < 4 || sel.h < 4) {
        clearSelection();
        return;
    }
    initEditor();
    placeToolbar();
    placeActions();
});

document.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    if (!busy) closeOverlay();
});

document.addEventListener('keydown', (e) => {
    if (busy || e.target === textInput) return;
    if (e.key === 'Escape') {
        if (zoneDrag) {
            zoneDrag = null;
            undo();
        } else if (moving) {
            moving = null;
            undo();
        } else if (drawing) {
            drawing = null;
            blurPreview.hidden = true;
            undo();
        } else if (drag) {
            drag = null;
            clearSelection();
        } else {
            closeOverlay();
        }
    } else if (e.key === 'Enter' && sel) {
        save();
    } else if (e.ctrlKey && (e.key === 'z' || e.key === 'Z')) {
        e.preventDefault();
        undo();
    } else if (e.ctrlKey && (e.key === 'c' || e.key === 'C') && sel) {
        e.preventDefault();
        copy();
    }
});

function startDraw(e) {
    const [x, y] = cssToCanvas(e.clientX, e.clientY);
    if (tool === 'text') {
        openTextInput(e.clientX, e.clientY);
        return;
    }
    pushUndo();
    drawing = {
        type: tool,
        color,
        sizeKey,
        dx: 0,
        dy: 0,
        x0: x, y0: y, x1: x, y1: y,
    };
    if (tool === 'pencil' || tool === 'marker') drawing.points = [[x, y]];
    if (tool === 'blur') showBlurPreview();
}

function moveDraw(e) {
    const [x, y] = cssToCanvas(e.clientX, e.clientY);
    drawing.x1 = x;
    drawing.y1 = y;
    if (drawing.points) drawing.points.push([x, y]);
    if (drawing.type === 'blur') {
        showBlurPreview();
    } else {
        render();
    }
}

function endDraw() {
    const d = drawing;
    drawing = null;
    blurPreview.hidden = true;
    if (d.type === 'blur') {
        const w = Math.abs(d.x1 - d.x0);
        const h = Math.abs(d.y1 - d.y0);
        if (w > 2 && h > 2) {
            edit.objects.push(d);
            render();
        } else {
            undo();
        }
        return;
    }
    if (!d.points && Math.abs(d.x1 - d.x0) < 2 && Math.abs(d.y1 - d.y0) < 2) {
        undo();
        return;
    }
    edit.objects.push(d);
    render();
}

function drawObject(o) {
    const ctx = edit.ctx;
    const ox = o.dx || 0;
    const oy = o.dy || 0;
    ctx.save();
    if (o.type === 'pencil' || o.type === 'marker') {
        ctx.strokeStyle = o.color;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.globalAlpha = o.type === 'marker' ? 0.35 : 1;
        ctx.lineWidth = widthFor(o.type, o.sizeKey);
        if (o.points.length < 2) {
            ctx.fillStyle = o.color;
            ctx.beginPath();
            ctx.arc(o.points[0][0] + ox, o.points[0][1] + oy, ctx.lineWidth / 2, 0, Math.PI * 2);
            ctx.fill();
        } else {
            ctx.beginPath();
            o.points.forEach(([x, y], i) => (i ? ctx.lineTo(x + ox, y + oy) : ctx.moveTo(x + ox, y + oy)));
            ctx.stroke();
        }
    } else if (o.type === 'text') {
        ctx.fillStyle = o.color;
        ctx.font = 'bold ' + widthFor('text', o.sizeKey) + 'px "Segoe UI", system-ui, sans-serif';
        ctx.textBaseline = 'alphabetic';
        ctx.fillText(o.value, o.x + ox, o.y + oy);
    } else {
        ctx.strokeStyle = o.color;
        ctx.lineWidth = widthFor('shape', o.sizeKey);
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        const x0 = o.x0 + ox, y0 = o.y0 + oy, x1 = o.x1 + ox, y1 = o.y1 + oy;
        if (o.type === 'rect') {
            ctx.strokeRect(Math.min(x0, x1), Math.min(y0, y1), Math.abs(x1 - x0), Math.abs(y1 - y0));
        } else if (o.type === 'ellipse') {
            ctx.beginPath();
            ctx.ellipse((x0 + x1) / 2, (y0 + y1) / 2, Math.abs(x1 - x0) / 2, Math.abs(y1 - y0) / 2, 0, 0, Math.PI * 2);
            ctx.stroke();
        } else if (o.type === 'arrow') {
            const head = Math.max(12 * scaleX(), ctx.lineWidth * 4);
            const ang = Math.atan2(y1 - y0, x1 - x0);
            ctx.beginPath();
            ctx.moveTo(x0, y0);
            ctx.lineTo(x1, y1);
            ctx.moveTo(x1, y1);
            ctx.lineTo(x1 - head * Math.cos(ang - 0.45), y1 - head * Math.sin(ang - 0.45));
            ctx.moveTo(x1, y1);
            ctx.lineTo(x1 - head * Math.cos(ang + 0.45), y1 - head * Math.sin(ang + 0.45));
            ctx.stroke();
        }
    }
    ctx.restore();
}

function drawBlur(o) {
    const ctx = edit.ctx;
    const ox = o.dx || 0;
    const oy = o.dy || 0;
    const x = Math.min(o.x0, o.x1) + ox;
    const y = Math.min(o.y0, o.y1) + oy;
    const w = Math.abs(o.x1 - o.x0);
    const h = Math.abs(o.y1 - o.y0);
    const r = widthFor('blur', o.sizeKey);
    const pad = Math.ceil(r * 2);
    const sx0 = Math.max(0, Math.floor(x - pad));
    const sy0 = Math.max(0, Math.floor(y - pad));
    const sx1 = Math.min(editCanvas.width, Math.ceil(x + w + pad));
    const sy1 = Math.min(editCanvas.height, Math.ceil(y + h + pad));
    const sw = sx1 - sx0;
    const sh = sy1 - sy0;
    if (sw < 1 || sh < 1) return;
    const tmp = document.createElement('canvas');
    tmp.width = sw;
    tmp.height = sh;
    const tctx = tmp.getContext('2d');
    tctx.filter = 'blur(' + r + 'px)';
    tctx.drawImage(edit.baseCanvas, sx0, sy0, sw, sh, 0, 0, sw, sh);
    ctx.save();
    ctx.beginPath();
    ctx.rect(x, y, w, h);
    ctx.clip();
    ctx.drawImage(tmp, sx0, sy0);
    ctx.restore();
}

function showBlurPreview() {
    const d = drawing;
    blurPreview.style.left = (Math.min(d.x0, d.x1) / scaleX() + sel.x) + 'px';
    blurPreview.style.top = (Math.min(d.y0, d.y1) / scaleY() + sel.y) + 'px';
    blurPreview.style.width = (Math.abs(d.x1 - d.x0) / scaleX()) + 'px';
    blurPreview.style.height = (Math.abs(d.y1 - d.y0) / scaleY()) + 'px';
    blurPreview.hidden = false;
}

function distToSegment(px, py, x0, y0, x1, y1) {
    const dx = x1 - x0;
    const dy = y1 - y0;
    const len2 = dx * dx + dy * dy;
    let t = len2 ? ((px - x0) * dx + (py - y0) * dy) / len2 : 0;
    t = clamp(t, 0, 1);
    const cx = x0 + t * dx;
    const cy = y0 + t * dy;
    return Math.hypot(px - cx, py - cy);
}

function hitTest(x, y) {
    if (!edit) return null;
    const tol = 5 * scaleX();
    const ctx = edit.ctx;
    for (let i = edit.objects.length - 1; i >= 0; i--) {
        const o = edit.objects[i];
        const ox = o.dx || 0;
        const oy = o.dy || 0;
        if (o.type === 'blur' || o.type === 'rect') {
            const x0 = Math.min(o.x0, o.x1) + ox;
            const y0 = Math.min(o.y0, o.y1) + oy;
            if (x >= x0 && x <= x0 + Math.abs(o.x1 - o.x0) && y >= y0 && y <= y0 + Math.abs(o.y1 - o.y0)) return o;
        } else if (o.type === 'ellipse') {
            const cx = (o.x0 + o.x1) / 2 + ox;
            const cy = (o.y0 + o.y1) / 2 + oy;
            const rx = Math.abs(o.x1 - o.x0) / 2 || 1;
            const ry = Math.abs(o.y1 - o.y0) / 2 || 1;
            if (((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1) return o;
        } else if (o.type === 'text') {
            ctx.font = 'bold ' + widthFor('text', o.sizeKey) + 'px "Segoe UI", system-ui, sans-serif';
            const w = ctx.measureText(o.value).width;
            const h = widthFor('text', o.sizeKey);
            if (x >= o.x + ox && x <= o.x + ox + w && y >= o.y + oy - h * 0.8 && y <= o.y + oy + h * 0.25) return o;
        } else if (o.type === 'arrow') {
            if (distToSegment(x, y, o.x0 + ox, o.y0 + oy, o.x1 + ox, o.y1 + oy) <= tol + widthFor('shape', o.sizeKey) / 2) return o;
        } else if (o.points) {
            const reach = tol + widthFor(o.type, o.sizeKey) / 2;
            for (let p = 0; p < o.points.length; p++) {
                const [ax, ay] = o.points[p];
                const [bx, by] = o.points[p + 1] || o.points[p];
                if (distToSegment(x, y, ax + ox, ay + oy, bx + ox, by + oy) <= reach) return o;
            }
        }
    }
    return null;
}

function openTextInput(cssX, cssY) {
    const px = SIZES.text[sizeKey];
    const top = clamp(cssY - px / 2, 4, window.innerHeight - px - 12);
    const left = clamp(cssX, 4, window.innerWidth - 160);
    textInput.style.left = left + 'px';
    textInput.style.top = top + 'px';
    textInput.style.color = color;
    textInput.style.fontSize = px + 'px';
    textInput.textContent = '';
    textInput.hidden = false;
    requestAnimationFrame(() => textInput.focus());
}

function commitText() {
    if (textInput.hidden) return;
    const value = textInput.textContent;
    let rect = null;
    let baseline = null;
    if (value.trim()) {
        const range = document.createRange();
        range.selectNodeContents(textInput);
        rect = range.getBoundingClientRect();
        // Zero-height inline-block aligned to baseline reports the DOM text baseline.
        const marker = document.createElement('span');
        marker.style.cssText = 'display:inline-block;width:0;height:0;vertical-align:baseline;overflow:hidden;';
        textInput.appendChild(marker);
        baseline = marker.getBoundingClientRect().top;
        marker.remove();
    }
    textInput.hidden = true;
    if (!value.trim() || !edit || !rect || baseline == null) return;
    pushUndo();
    const [cx, cy] = cssToCanvas(rect.left, baseline);
    edit.objects.push({
        type: 'text',
        value,
        x: cx,
        y: cy,
        color,
        sizeKey,
        dx: 0,
        dy: 0,
    });
    render();
}

textInput.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') {
        e.preventDefault();
        commitText();
    } else if (e.key === 'Escape') {
        textInput.hidden = true;
    }
});

document.querySelectorAll('.tb-drop').forEach((wrap) => {
    wrap.addEventListener('mouseenter', () => {
        const menu = wrap.querySelector('.drop');
        const top = wrap.getBoundingClientRect().top;
        menu.classList.toggle('below', top - menu.offsetHeight - 8 < 8);
    });
});

document.querySelectorAll('#toolbar [data-tool]').forEach((btn) => {
    btn.addEventListener('click', () => {
        const t = btn.dataset.tool;
        tool = tool === t ? null : t;
        document.querySelectorAll('#toolbar [data-tool]')
            .forEach((b) => b.classList.toggle('active', b.dataset.tool === tool));
    });
});

document.querySelectorAll('#toolbar .swatch').forEach((btn) => {
    btn.addEventListener('click', () => {
        color = btn.dataset.color;
        faceColor.style.background = color;
        if (!textInput.hidden) textInput.style.color = color;
        document.querySelectorAll('#toolbar .swatch')
            .forEach((b) => b.classList.toggle('active', b === btn));
    });
});

document.querySelectorAll('#toolbar [data-size]').forEach((btn) => {
    btn.addEventListener('click', () => {
        sizeKey = btn.dataset.size;
        faceSize.className = 'face-size dot ' + sizeKey;
        if (!textInput.hidden) textInput.style.fontSize = SIZES.text[sizeKey] + 'px';
        document.querySelectorAll('#toolbar [data-size]')
            .forEach((b) => b.classList.toggle('active', b === btn));
    });
});

btnUndo.addEventListener('click', undo);
btnSave.addEventListener('click', save);
btnCopy.addEventListener('click', copy);
btnCancel.addEventListener('click', closeOverlay);

async function cropBytes() {
    let canvas;
    if (edit) {
        canvas = editCanvas;
    } else {
        const sx = scaleX();
        const sy = scaleY();
        const w = Math.max(1, Math.round(sel.w * sx));
        const h = Math.max(1, Math.round(sel.h * sy));
        canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        canvas.getContext('2d').drawImage(
            freeze,
            Math.round(sel.x * sx), Math.round(sel.y * sy), w, h,
            0, 0, w, h
        );
    }
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
    return new Uint8Array(await blob.arrayBuffer());
}

function setBusy(value) {
    busy = value;
    btnSave.disabled = value;
    btnCopy.disabled = value;
    btnCancel.disabled = value;
}

function toast(text) {
    toastEl.textContent = text;
    toastEl.hidden = false;
}

async function save() {
    if (!sel || busy) return;
    setBusy(true);
    try {
        const path = await invoke('save_png', await cropBytes());
        toast('Сохранено: ' + path);
        setTimeout(closeOverlay, 1200);
    } catch (e) {
        toast('Ошибка сохранения: ' + e);
        setBusy(false);
    }
}

async function copy() {
    if (!sel || busy) return;
    setBusy(true);
    try {
        await invoke('copy_png', await cropBytes());
        toast('Скопировано в буфер обмена');
        setTimeout(closeOverlay, 700);
    } catch (e) {
        toast('Ошибка копирования: ' + e);
        setBusy(false);
    }
}

function closeOverlay() {
    invoke('close_overlay');
}