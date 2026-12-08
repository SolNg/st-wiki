// Bảng gập trong giao diện quản lý tiện ích của SillyTavern (gắn vào #extensions_settings2 / #extensions_settings, căn chỉnh như XiaoBaiX/Trợ lý Tavern)

import { registerNativeQuickReply } from './top-pill.js';
import { showToast } from './workspace-dialog.js';

export function mountExtensionDrawer({ app, container = null }) {
    const root = document.createElement('div');
    root.id = 'st-wikicore-ext-settings';
    root.className = 'extension_container';

    root.innerHTML = `
        <div class="inline-drawer">
            <div class="inline-drawer-toggle inline-drawer-header">
                <b class="wc-ext-header-title">
                    <span>ST-WikiCore</span>
                    <span class="wc-ext-status-badge" id="wc-ext-badge">Sẵn sàng</span>
                </b>
                <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
            </div>
            <div class="inline-drawer-content wc-ext-drawer-body">
                <label class="checkbox_label wc-ext-check" for="wc-ext-enabled">
                    <input type="checkbox" id="wc-ext-enabled" />
                    <span>Bật engine ký ức dài hạn ST-WikiCore</span>
                </label>
                <label class="checkbox_label wc-ext-check" for="wc-ext-qr-toggle">
                    <input type="checkbox" id="wc-ext-qr-toggle" />
                    <span>Hiện nút lối vào WikiCore trên thanh nhanh QR</span>
                </label>
                <label class="checkbox_label wc-ext-check" for="wc-ext-statusbar-toggle">
                    <input type="checkbox" id="wc-ext-statusbar-toggle" />
                    <span>Sau khi gửi, hiện thanh tiến độ truy xuất và đồng hồ chờ phía trên ô nhập</span>
                </label>
                <div class="wc-ext-summary" id="wc-ext-summary">Đã biên soạn F0 · Mục từ 0 · Chờ duyệt 0</div>
                <div class="wc-ext-actions">
                    <button type="button" class="menu_button interactable" id="wc-ext-open-ui">Mở bàn làm việc WikiCore</button>
                    <button type="button" class="menu_button interactable" id="wc-ext-open-api">Cấu hình API model phụ</button>
                    <button type="button" class="menu_button interactable" id="wc-ext-sync-qr">Thêm vào menu QR (tương thích trợ lý QR)</button>
                </div>
                <div class="wc-ext-summary" style="margin-top:6px;margin-bottom:0;">Lệnh nhanh: <code style="font-family:monospace;">/wikicore</code> (cũng có thể mở từ menu đũa phép góc dưới trái)</div>
            </div>
        </div>
    `;

    // Chốt chặn chuyển gập (vẫn mở/đóng bình thường khi sự kiện inline-drawer toàn cục của Tavern chưa gắn vào nút chèn động)
    const toggleEl = root.querySelector('.inline-drawer-toggle');
    const contentEl = root.querySelector('.inline-drawer-content');
    const iconEl = root.querySelector('.inline-drawer-icon');

    toggleEl.addEventListener('click', (e) => {
        // Nếu jQuery của host đã xử lý việc mở thì kiểm tra sau một độ trễ ngắn; nếu không thì tự chuyển
        const wasOpen = contentEl.style.display === 'block' || contentEl.classList.contains('open');
        setTimeout(() => {
            const nowOpen = getComputedStyle(contentEl).display !== 'none';
            if (nowOpen === wasOpen) {
                contentEl.style.display = wasOpen ? 'none' : 'block';
                contentEl.classList.toggle('open', !wasOpen);
                iconEl?.classList.toggle('up', !wasOpen);
                iconEl?.classList.toggle('down', wasOpen);
            }
        }, 30);
    });

    const enabledCb = root.querySelector('#wc-ext-enabled');
    const qrCb = root.querySelector('#wc-ext-qr-toggle');
    const statusBarCb = root.querySelector('#wc-ext-statusbar-toggle');
    const badgeEl = root.querySelector('#wc-ext-badge');
    const summaryEl = root.querySelector('#wc-ext-summary');

    enabledCb.addEventListener('change', async () => {
        await app.settingsStore.setPath('enabled', enabledCb.checked);
        app.syncStatus();
    });

    qrCb.addEventListener('change', async () => {
        await app.settingsStore.setPath('showQrButton', qrCb.checked);
        app.syncStatus();
    });

    statusBarCb.addEventListener('change', async () => {
        await app.settingsStore.setPath('showSendStatusBar', statusBarCb.checked);
        app.syncStatus();
    });

    root.querySelector('#wc-ext-open-ui').addEventListener('click', () => {
        app.workspace.open();
    });

    root.querySelector('#wc-ext-open-api').addEventListener('click', () => {
        app.workspace.open('api');
    });

    root.querySelector('#wc-ext-sync-qr').addEventListener('click', () => {
        const res = registerNativeQuickReply();
        if (res.ok) {
            showToast(res.message, 'ok');
        } else {
            showToast(res.reason, 'danger');
        }
    });

    function mountIntoHost() {
        if (root.isConnected) return true;
        const target =
            container ||
            document.querySelector('#extensions_settings2') ||
            document.querySelector('#extensions_settings');
        if (!target) return false;
        target.appendChild(root);
        return true;
    }

    mountIntoHost();

    // Tương thích bảng tiện ích render bất đồng bộ (một số phiên bản Tavern chỉ tạo container sau khi extension_settings nạp trễ)
    let retries = 0;
    const retryTimer = setInterval(() => {
        if (mountIntoHost() || ++retries > 30) {
            clearInterval(retryTimer);
        }
    }, 300);

    function update({
        enabled = true,
        showQrButton = true,
        showSendStatusBar = true,
        compiledThrough = 0,
        validFloorCount = 0,
        pageCount = 0,
        pendingReviewCount = 0,
        needsColdStart = false,
        hasApi = true
    } = {}) {
        mountIntoHost();
        enabledCb.checked = Boolean(enabled);
        qrCb.checked = showQrButton !== false;
        statusBarCb.checked = showSendStatusBar !== false;

        if (!enabled) {
            badgeEl.textContent = 'Đã tắt';
            badgeEl.dataset.tone = 'idle';
        } else if (needsColdStart) {
            badgeEl.textContent = `Chờ lập kho (${validFloorCount} tầng)`;
            badgeEl.dataset.tone = 'warn';
        } else if (!hasApi) {
            badgeEl.textContent = 'Chưa cấu hình API';
            badgeEl.dataset.tone = 'warn';
        } else {
            badgeEl.textContent = `Đang chạy · F${compiledThrough}`;
            badgeEl.dataset.tone = 'ok';
        }

        summaryEl.textContent = `Tiến độ F${compiledThrough}/${validFloorCount} · Mục từ ${pageCount} · Chờ duyệt ${pendingReviewCount}`;
    }

    return {
        element: root,
        update,
        destroy: () => {
            clearInterval(retryTimer);
            root.remove();
        }
    };
}
