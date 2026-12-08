// Thanh tiến độ gửi và đồng hồ chờ thời gian thực trên ô nhập:
// hiển thị chuỗi giai đoạn thời gian thực WikiCore truy xuất ký ức -> sắp xếp lắp ghép -> đang chờ trả lời / đang xuất, kèm số giây chờ chính xác.
// Mặc định gắn sát ngay phía trên #send_form của Tavern, không xâm lấn thanh trên, tương thích SillyTavern và TauriTavern trên điện thoại.

const ACTIVE_PHASES = new Set(['starting', 'retrieve', 'assemble', 'waiting', 'streaming']);

export function formatElapsedSeconds(ms) {
    const safeMs = Math.max(0, Number(ms) || 0);
    const totalSec = safeMs / 1000;
    if (totalSec < 60) {
        return `${totalSec.toFixed(1)}s`;
    }
    const mins = Math.floor(totalSec / 60);
    const rem = totalSec - mins * 60;
    const remStr = rem < 10 ? `0${rem.toFixed(1)}` : rem.toFixed(1);
    return `${mins}m ${remStr}s`;
}

function formatCompactTokens(tokens) {
    const n = Number(tokens) || 0;
    if (n <= 0) return '';
    return n >= 1000 ? `${(n / 1000).toFixed(1)}k` : `${n}`;
}

export function buildStatusSteps(state) {
    const { phase, usedRetrieval, meta } = state;
    if (phase === 'idle') return [];

    if (phase === 'starting') {
        return [{ label: 'Đang chuẩn bị truy xuất', status: 'active' }];
    }

    if (phase === 'retrieve') {
        return [{ label: 'Đang truy xuất ký ức', status: 'active' }];
    }

    if (phase === 'assemble') {
        return [
            { label: 'Truy xuất ký ức', status: 'done' },
            { label: 'Đang sắp xếp lắp ghép', status: 'active' }
        ];
    }

    const prefix = usedRetrieval
        ? [
            { label: 'Truy xuất ký ức', status: 'done' },
            { label: 'Sắp xếp lắp ghép', status: 'done' }
        ]
        : (meta?.degraded ? [{ label: 'Truy xuất hạ cấp', status: 'warn' }] : []);

    if (phase === 'waiting') {
        return [...prefix, { label: 'Đang chờ trả lời', status: 'active' }];
    }

    if (phase === 'streaming') {
        return [...prefix, { label: 'Đang xuất', status: 'active' }];
    }

    if (phase === 'done') {
        return [...prefix, { label: 'Trả lời xong', status: 'done' }];
    }

    if (phase === 'stopped') {
        return [...prefix, { label: meta?.reason === 'timeout' ? 'Chờ quá thời gian' : 'Đã dừng', status: 'warn' }];
    }

    return [];
}

export function buildMetaText(state) {
    const parts = [];
    if (typeof state.ttftMs === 'number' && state.ttftMs >= 0) {
        parts.push(`Chữ đầu ${formatElapsedSeconds(state.ttftMs)}`);
    }
    if (!state.meta?.bypassed && Number(state.meta?.hitCount) > 0) {
        const tokStr = formatCompactTokens(state.meta?.totalTokens);
        parts.push(tokStr ? `${state.meta.hitCount} mục·${tokStr}` : `${state.meta.hitCount} mục`);
    }
    return parts.join(' · ');
}

export function createSendStatusController({
    now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now()),
    tickIntervalMs = 100,
    waitingFallbackMs = 280,
    autoHideDoneMs = 4200,
    autoHideStopMs = 3000,
    maxRunMs = 600000,
    onChange = null
} = {}) {
    let enabled = true;
    let showSendStatusBar = true;
    let theme = 'auto';

    let runId = 0;
    let phase = 'idle';
    let startedAt = 0;
    let endedAt = null;
    let ttftMs = null;
    let usedRetrieval = false;
    let meta = {};

    let tickTimer = null;
    let fallbackTimer = null;
    let hideTimer = null;

    function clearTimers() {
        if (tickTimer !== null) {
            clearInterval(tickTimer);
            tickTimer = null;
        }
        if (fallbackTimer !== null) {
            clearTimeout(fallbackTimer);
            fallbackTimer = null;
        }
        if (hideTimer !== null) {
            clearTimeout(hideTimer);
            hideTimer = null;
        }
    }

    function clearFallbackTimer() {
        if (fallbackTimer !== null) {
            clearTimeout(fallbackTimer);
            fallbackTimer = null;
        }
    }

    function isActive() {
        return ACTIVE_PHASES.has(phase);
    }

    function isAllowed() {
        return Boolean(enabled && showSendStatusBar);
    }

    function getElapsedMs() {
        if (phase === 'idle' || startedAt <= 0) return 0;
        const end = endedAt !== null ? endedAt : now();
        return Math.max(0, end - startedAt);
    }

    function getTone() {
        if (phase === 'done') return 'ok';
        if (phase === 'stopped') return 'warn';
        if (phase === 'idle') return 'idle';
        return 'running';
    }

    function getState() {
        const elapsedMs = getElapsedMs();
        const raw = {
            runId,
            visible: phase !== 'idle',
            active: isActive(),
            phase,
            tone: getTone(),
            theme,
            startedAt,
            endedAt,
            ttftMs,
            elapsedMs,
            elapsedText: formatElapsedSeconds(elapsedMs),
            usedRetrieval,
            meta: { ...meta }
        };
        return {
            ...raw,
            steps: buildStatusSteps(raw),
            metaText: buildMetaText(raw)
        };
    }

    function emit(tickOnly = false) {
        if (typeof onChange === 'function') {
            onChange(getState(), { tickOnly });
        }
    }

    function startTickLoop(currentRunId) {
        if (tickTimer !== null) clearInterval(tickTimer);
        tickTimer = setInterval(() => {
            if (currentRunId !== runId || !isActive()) {
                clearInterval(tickTimer);
                tickTimer = null;
                return;
            }
            if (maxRunMs > 0 && getElapsedMs() >= maxRunMs) {
                finish('stopped', { reason: 'timeout' });
                return;
            }
            emit(true);
        }, tickIntervalMs);
    }

    function setConfig(cfg = {}) {
        if (typeof cfg.enabled === 'boolean') enabled = cfg.enabled;
        if (typeof cfg.showSendStatusBar === 'boolean') showSendStatusBar = cfg.showSendStatusBar;
        if (typeof cfg.theme === 'string' && cfg.theme) theme = cfg.theme;

        if (!isAllowed() && phase !== 'idle') {
            hide();
            return;
        }
        emit(false);
    }

    function start({ stage = 'starting', meta: initMeta = {} } = {}) {
        if (!isAllowed()) return false;

        // Cùng một lượt đã ở trạng thái chạy: giữ startedAt gốc để tính giờ liên tục, chỉ đẩy giai đoạn và gộp thông tin meta
        if (isActive()) {
            if (stage && stage !== 'starting') {
                setStage(stage, initMeta);
            }
            return true;
        }

        clearTimers();
        runId += 1;
        const myRunId = runId;
        phase = stage || 'starting';
        startedAt = now();
        endedAt = null;
        ttftMs = null;
        usedRetrieval = stage === 'retrieve' || stage === 'assemble';
        meta = { ...initMeta };

        startTickLoop(myRunId);

        // Nếu chỉ có GENERATION_STARTED mà host chưa đi tới interceptor (vd. chat rỗng/sinh nhanh đặc biệt), tự chuyển mượt sang đang chờ trả lời
        if (phase === 'starting' && waitingFallbackMs > 0) {
            fallbackTimer = setTimeout(() => {
                fallbackTimer = null;
                if (myRunId === runId && phase === 'starting') {
                    phase = 'waiting';
                    emit(false);
                }
            }, waitingFallbackMs);
        }

        emit(false);
        return true;
    }

    function setStage(stage, detail = {}) {
        if (!isAllowed()) return false;
        if (!stage) return false;

        // Ngắt mạch lũy đẳng ở giai đoạn streaming: sau chữ đầu tiên không kích hoạt render lặp lại
        if (stage === 'streaming' && phase === 'streaming') {
            return true;
        }

        // Nếu chưa trải qua GENERATION_STARTED, khởi động tính giờ lượt này thẳng từ bộ chặn
        if (!isActive()) {
            return start({ stage, meta: detail });
        }

        clearFallbackTimer();

        if (stage === 'retrieve' || stage === 'assemble') {
            usedRetrieval = true;
        }

        if (stage === 'streaming' && ttftMs === null) {
            ttftMs = getElapsedMs();
        }

        phase = stage;
        meta = { ...meta, ...detail };
        emit(false);
        return true;
    }

    function finish(outcome = 'done', detail = {}) {
        if (!isActive()) return false;

        clearTimers();
        const myRunId = runId;
        endedAt = now();
        phase = outcome === 'stopped' ? 'stopped' : 'done';
        meta = { ...meta, ...detail };
        emit(false);

        const delay = phase === 'stopped' ? autoHideStopMs : autoHideDoneMs;
        if (delay > 0) {
            hideTimer = setTimeout(() => {
                hideTimer = null;
                if (myRunId === runId && !isActive()) {
                    hide();
                }
            }, delay);
        }
        return true;
    }

    function hide() {
        clearTimers();
        if (phase === 'idle') return;
        phase = 'idle';
        startedAt = 0;
        endedAt = null;
        ttftMs = null;
        usedRetrieval = false;
        meta = {};
        emit(false);
    }

    function destroy() {
        clearTimers();
        phase = 'idle';
    }

    return {
        setConfig,
        start,
        setStage,
        finish,
        hide,
        reset: hide,
        destroy,
        getState,
        isActive
    };
}

export function mountSendStatusBar({ container = null, settingsStore = null } = {}) {
    const bar = document.createElement('div');
    bar.id = 'st-wikicore-send-status';
    bar.className = 'wc-send-status';
    bar.setAttribute('role', 'status');
    bar.setAttribute('aria-live', 'polite');
    bar.hidden = true;

    const mainWrap = document.createElement('div');
    mainWrap.className = 'wc-send-status-main';

    const dotEl = document.createElement('span');
    dotEl.className = 'wc-send-dot';
    dotEl.dataset.tone = 'idle';

    const brandEl = document.createElement('span');
    brandEl.className = 'wc-send-brand';
    brandEl.textContent = 'WikiCore';

    const sepEl = document.createElement('span');
    sepEl.className = 'wc-send-sep';
    sepEl.textContent = ': ';

    const stepsEl = document.createElement('span');
    stepsEl.className = 'wc-send-steps';

    const metaEl = document.createElement('span');
    metaEl.className = 'wc-send-meta';
    metaEl.hidden = true;

    mainWrap.append(dotEl, brandEl, sepEl, stepsEl, metaEl);

    const rightWrap = document.createElement('div');
    rightWrap.className = 'wc-send-status-right';

    const timerEl = document.createElement('span');
    timerEl.className = 'wc-send-timer';
    timerEl.textContent = '0.0s';

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'wc-send-close';
    closeBtn.setAttribute('aria-label', 'Thu gọn gợi ý trạng thái');
    closeBtn.title = 'Thu gọn';
    closeBtn.textContent = '×';

    rightWrap.append(timerEl, closeBtn);
    bar.append(mainWrap, rightWrap);

    function ensureMounted() {
        if (container) {
            bar.classList.remove('wc-send-status-floating');
            if (bar.parentElement !== container) {
                container.appendChild(bar);
            }
            return true;
        }

        // Ưu tiên gắn sát ngay phía trên form nhập #send_form của Tavern (độc lập với #qr--bar, tương thích trợ lý QR)
        const sendForm = document.querySelector('#send_form');
        if (sendForm && sendForm.parentElement) {
            bar.classList.remove('wc-send-status-floating');
            if (bar.parentElement !== sendForm.parentElement || bar.nextElementSibling !== sendForm) {
                sendForm.parentElement.insertBefore(bar, sendForm);
            }
            return true;
        }

        const formSheld = document.querySelector('#form_sheld');
        if (formSheld) {
            bar.classList.remove('wc-send-status-floating');
            if (bar.parentElement !== formSheld) {
                formSheld.prepend(bar);
            }
            return true;
        }

        const textarea = document.querySelector('#send_textarea, textarea[id*="send"]');
        const fallbackAnchor = textarea?.closest('form') || textarea?.parentElement;
        if (fallbackAnchor && fallbackAnchor.parentElement) {
            bar.classList.remove('wc-send-status-floating');
            if (bar.parentElement !== fallbackAnchor.parentElement || bar.nextElementSibling !== fallbackAnchor) {
                fallbackAnchor.parentElement.insertBefore(bar, fallbackAnchor);
            }
            return true;
        }

        // Chốt chặn cuối: nổi nhẹ ở đáy, bảo đảm mọi host đã độ hoặc vỏ di động đều thấy ổn định số giây chờ
        bar.classList.add('wc-send-status-floating');
        if (bar.parentElement !== document.body && document.body) {
            document.body.appendChild(bar);
        }
        return Boolean(bar.isConnected);
    }

    let lastRenderSig = '';

    function render(state, { tickOnly = false } = {}) {
        bar.setAttribute('data-wc-theme', state.theme || 'auto');

        if (!state.visible) {
            bar.hidden = true;
            lastRenderSig = '';
            return;
        }

        ensureMounted();
        bar.hidden = false;
        timerEl.textContent = state.elapsedText;

        if (tickOnly) return;

        const sig = `${state.phase}|${state.tone}|${state.metaText}|${state.steps.map((s) => `${s.label}:${s.status}`).join(',')}`;
        if (sig === lastRenderSig) return;
        lastRenderSig = sig;

        bar.dataset.phase = state.phase;
        bar.dataset.tone = state.tone;
        dotEl.dataset.tone = state.tone;

        const frag = document.createDocumentFragment();
        state.steps.forEach((step, idx) => {
            if (idx > 0) {
                const arrow = document.createElement('span');
                arrow.className = 'wc-send-arrow';
                arrow.textContent = '→';
                frag.appendChild(arrow);
            }
            const chip = document.createElement('span');
            chip.className = 'wc-send-step';
            chip.dataset.status = step.status;
            chip.textContent = step.label;
            frag.appendChild(chip);
        });
        stepsEl.replaceChildren(frag);

        if (state.metaText) {
            metaEl.textContent = state.metaText;
            metaEl.hidden = false;
        } else {
            metaEl.textContent = '';
            metaEl.hidden = true;
        }
    }

    const controller = createSendStatusController({
        onChange: render
    });

    const initial = settingsStore?.get?.();
    if (initial) {
        controller.setConfig({
            enabled: initial.enabled !== false,
            showSendStatusBar: initial.showSendStatusBar !== false,
            theme: initial.theme || 'auto'
        });
    }

    closeBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        controller.hide();
    });

    // Sau khi hoàn tất, chạm nhẹ vào cả thanh trạng thái là thu gọn ngay; đang chạy thì chạm không đóng nhầm
    bar.addEventListener('click', () => {
        const cur = controller.getState();
        if (cur.visible && !cur.active) {
            controller.hide();
        }
    });

    return {
        element: bar,
        controller,
        ensureMounted,
        updateConfig: (cfg) => controller.setConfig(cfg),
        start: (opts) => controller.start(opts),
        setStage: (stage, detail) => controller.setStage(stage, detail),
        finish: (outcome, detail) => controller.finish(outcome, detail),
        hide: () => controller.hide(),
        reset: () => controller.reset(),
        getState: () => controller.getState(),
        destroy: () => {
            controller.destroy();
            bar.remove();
        }
    };
}
