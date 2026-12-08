// Bộ gắn lối vào:
// 1. Gắn ổn định vào menu đũa phép góc dưới trái của Tavern (#extensionsMenu), không xâm lấn thanh trên và không xung đột với bất kỳ plugin làm đẹp QR nào;
// 2. Tự tương thích #qr--bar gốc (chỉ gắn khi #qr--bar đang hiển thị, không cố bung thanh gốc đã bị "trợ lý QR" ẩn đi);
// 3. Cung cấp registerNativeQuickReply() ghi /wikicore vào window.quickReplyApi, hiển thị liền mạch trong menu làm đẹp của "trợ lý QR"!

export function registerNativeQuickReply() {
    if (typeof window === 'undefined') {
        return { ok: false, reason: 'Môi trường không phải trình duyệt' };
    }
    const qrApi = window.quickReplyApi;
    if (!qrApi) {
        return { ok: false, reason: 'Không phát hiện plugin Quick Reply của Tavern (có thể tự điền lệnh /wikicore vào một nút QR bất kỳ)' };
    }

    const SET_NAME = 'ST-WikiCore';
    const LABEL = 'Mở WikiCore';
    const CMD = '/wikicore';

    try {
        // 1. Ưu tiên thử thêm vào QR Set toàn cục đầu tiên hiện có (như vậy xuất hiện ngay trên thanh menu của trợ lý QR!)
        let targetSet = '';
        if (typeof qrApi.listGlobalSets === 'function') {
            const globals = qrApi.listGlobalSets() || [];
            if (globals.length > 0) targetSet = globals[0];
        }
        if (!targetSet && typeof qrApi.listSets === 'function') {
            const sets = qrApi.listSets() || [];
            if (sets.length > 0) targetSet = sets[0];
        }
        if (!targetSet && typeof qrApi.createSet === 'function') {
            qrApi.createSet(SET_NAME);
            if (typeof qrApi.addGlobalSet === 'function') qrApi.addGlobalSet(SET_NAME);
            targetSet = SET_NAME;
        }
        if (!targetSet) {
            return { ok: false, reason: 'Không tìm thấy tập QR khả dụng, hãy tạo một tập trong Quick Reply trước rồi thử lại, hoặc tự thêm lệnh /wikicore' };
        }

        // Kiểm tra đã có QR cùng tên chưa, tránh tạo trùng
        const existing = typeof qrApi.getQrByLabel === 'function' ? qrApi.getQrByLabel(targetSet, LABEL) : null;
        if (existing) {
            return { ok: true, alreadyExists: true, setName: targetSet, message: `Đã có trong tập QR "${targetSet}"` };
        }

        if (typeof qrApi.createQuickReply === 'function') {
            qrApi.createQuickReply(targetSet, LABEL, {
                message: CMD,
                title: 'Mở bàn làm việc ký ức dài hạn ST-WikiCore',
                isHidden: false
            });
            return { ok: true, setName: targetSet, message: `Đã thêm "${LABEL}" vào tập QR "${targetSet}" (tương thích trợ lý QR)` };
        }

        return { ok: false, reason: 'Phiên bản quickReplyApi của Tavern hiện tại không hỗ trợ createQuickReply, hãy tự tạo một nút QR chạy /wikicore' };
    } catch (err) {
        return { ok: false, reason: `Ghi QR gốc thất bại: ${err?.message || err}` };
    }
}

export function mountTopPill({ container = null, onClick, settingsStore }) {
    // 1. Nút thanh QR gọn (chỉ gắn khi #qr--bar đang hiển thị hoặc khi truyền tường minh container test, tuyệt không ghi đè style ẩn của trợ lý QR)
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.id = 'st-wikicore-qr-btn';
    btn.className = 'qr--button menu_button interactable wc-qr-btn';
    btn.setAttribute('aria-label', 'Mở bàn làm việc ký ức ST-WikiCore');

    const dot = document.createElement('span');
    dot.className = 'wc-pill-dot';
    dot.dataset.state = 'idle';

    const text = document.createElement('span');
    text.className = 'wc-pill-text';
    text.textContent = 'WikiCore';

    const badge = document.createElement('span');
    badge.className = 'wc-pill-badge';
    badge.hidden = true;

    btn.append(dot, text, badge);
    btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (typeof onClick === 'function') onClick();
    });

    // 2. Mục menu tiện ích đũa phép góc dưới trái của Tavern (#extensionsMenu), lối vào ổn định không xung đột
    const menuItem = document.createElement('div');
    menuItem.id = 'st-wikicore-ext-menu-item';
    menuItem.className = 'list-group-item flex-container flexGap5 interactable';
    menuItem.setAttribute('role', 'button');
    menuItem.tabIndex = 0;

    const menuDot = document.createElement('span');
    menuDot.className = 'wc-pill-dot';
    menuDot.dataset.state = 'idle';

    const menuLabel = document.createElement('span');
    menuLabel.textContent = 'Bàn làm việc ký ức ST-WikiCore';

    const menuBadge = document.createElement('span');
    menuBadge.className = 'wc-pill-badge';
    menuBadge.hidden = true;

    menuItem.append(menuDot, menuLabel, menuBadge);
    const openFromMenu = (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (typeof onClick === 'function') onClick();
    };
    menuItem.addEventListener('click', openFromMenu);
    menuItem.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') openFromMenu(e);
    });

    let visibleQr = settingsStore?.get()?.showQrButton !== false;
    let observer = null;

    function ensureMounted() {
        // A. Luôn gắn vào menu đũa phép góc dưới trái (#extensionsMenu)
        const extMenu = document.querySelector('#extensionsMenu');
        if (extMenu && menuItem.parentElement !== extMenu) {
            extMenu.appendChild(menuItem);
        }

        // B. Nút thanh QR: ưu tiên container test; trong Tavern thật chỉ gắn khi #qr--bar tồn tại và chưa bị trợ lý QR ẩn
        if (!visibleQr) {
            if (btn.isConnected) btn.remove();
            return;
        }
        if (container) {
            if (btn.parentElement !== container) container.appendChild(btn);
            return;
        }
        const qrBar = document.querySelector('#qr--bar');
        if (qrBar) {
            // Khử trùng: khi QR gốc đã có một mục "Mở WikiCore" (do registerNativeQuickReply đăng ký),
            // thì không nhét thêm nút viên thuốc vào thanh QR, tránh thanh QR có hai lối vào WikiCore
            const hasNativeQrBtn = [...qrBar.querySelectorAll('button')].some((b) => b !== btn && (b.textContent || '').includes('Mở WikiCore'));
            if (hasNativeQrBtn) {
                if (btn.isConnected) btn.remove();
                return;
            }
            const hiddenByHelper = getComputedStyle(qrBar).display === 'none' || qrBar.classList.contains('hidden');
            if (!hiddenByHelper) {
                const buttonsWrap = qrBar.querySelector('.qr--buttons') || qrBar;
                if (btn.parentElement !== buttonsWrap) buttonsWrap.appendChild(btn);
            } else if (btn.isConnected) {
                btn.remove();
            }
        }
    }

    ensureMounted();

    if (typeof MutationObserver !== 'undefined' && !container) {
        let rafPending = false;
        observer = new MutationObserver(() => {
            if (rafPending) return;
            rafPending = true;
            requestAnimationFrame(() => {
                rafPending = false;
                ensureMounted();
            });
        });
        observer.observe(document.body, { childList: true, subtree: true });
    }

    function update({
        enabled = true,
        showQrButton = true,
        needsColdStart = false,
        validFloorCount = 0,
        compiledThrough = 0,
        estimatedTokens = 0,
        pendingReviewCount = 0,
        isRunning = false,
        hasApi = true,
        theme = 'auto'
    } = {}) {
        visibleQr = showQrButton !== false;
        btn.setAttribute('data-wc-theme', theme || 'auto');

        let dotState = 'ok';
        let shortText = `WikiCore F${compiledThrough}`;
        if (!enabled) {
            dotState = 'idle';
            shortText = 'WikiCore · Đã tắt';
        } else if (needsColdStart) {
            dotState = 'warn';
            shortText = `WikiCore · Chờ lập kho (${validFloorCount})`;
        } else if (isRunning) {
            dotState = 'warn';
            shortText = 'WikiCore · Đang biên soạn';
        } else if (!hasApi) {
            dotState = 'warn';
            shortText = 'WikiCore · Cấu hình API';
        } else if (estimatedTokens > 0) {
            const tokStr = estimatedTokens >= 1000 ? `${Math.round(estimatedTokens / 1000)}k` : `${estimatedTokens}`;
            shortText = `WikiCore F${compiledThrough}·${tokStr}`;
        }

        dot.dataset.state = dotState;
        menuDot.dataset.state = dotState;
        text.textContent = shortText;
        menuLabel.textContent = `ST-WikiCore (${shortText.replace(/^WikiCore\s*·?\s*/, '') || 'Sẵn sàng'})`;

        if (pendingReviewCount > 0) {
            badge.hidden = false;
            badge.textContent = String(pendingReviewCount);
            menuBadge.hidden = false;
            menuBadge.textContent = String(pendingReviewCount);
        } else {
            badge.hidden = true;
            menuBadge.hidden = true;
        }

        ensureMounted();
    }

    return {
        element: btn,
        button: btn,
        menuItem,
        update,
        ensureMounted,
        destroy: () => {
            observer?.disconnect();
            btn.remove();
            menuItem.remove();
        }
    };
}
