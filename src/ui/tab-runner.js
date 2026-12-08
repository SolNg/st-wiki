// Tab 1: Tổng quan và điều phối lô
// Phân tầng thông tin (đen trắng tối giản kiểu Apple):
//   1. Thanh trên 4 chỉ số cốt lõi (tiến độ / tồn đọng / mục từ / trạng thái chạy)
//   2. Thanh trực tiếp và nhật ký chạy độc lập ở đầu (khi có tác vụ tự mở tiến độ và nhật ký, nối thêm tăng dần và tự bám đáy thông minh, không dựng lại DOM cả trang)
//   3. Thẻ chính điều phối biên soạn (chỉ lộ chuyển chế độ + biên soạn theo khoảng; tham số ít dùng và hướng dẫn khởi động nguội thu vào khối gập)
//   4. Danh sách bảo trì định kỳ kho tri thức (làm mới chân dung nhân vật + lưu trữ trọn quyển gộp thành danh sách hai dòng kẻ mảnh 1px)

import {
    detectLegacyXiaoBaiXData,
    prescanCandidateEntities,
    startColdStartWizard
} from '../migrate/cold-start.js';
import { showToast } from './workspace-dialog.js';
import { totalFloors } from '../engine/floors.js';

function esc(s) {
    return String(s ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

function smartScrollBottom(el, force = false) {
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    if (force || distanceFromBottom <= 48) {
        el.scrollTop = el.scrollHeight;
    }
}

export function createRunnerTab(app) {
    let showColdWizard = false;
    let showLogPanel = false;
    let showAdvanced = false;
    let showJobHistory = false;
    let userRangeStart = null;
    let userRangeEnd = null;
    // Token chống chạy chồng: bất kỳ renderRunner bất đồng bộ nào đã hết hạn tuyệt đối không ghi ngược DOM, chặn triệt để thẻ trùng lặp và kẹt cuộn
    let renderSeq = 0;
    let arcStatusCache = { commitId: null, at: 0, status: null };
    let synthStatusCache = { commitId: null, at: 0, status: null };

    async function renderRunner(container) {
        const mySeq = ++renderSeq;
        const settings = app.settingsStore.get();
        const head = await app.vcs.getHeadCommit();
        if (mySeq !== renderSeq) return;
        const qState = app.jobQueue.getState();
        const messages = app.getMessages();
        const validFloors = totalFloors(messages);
        const compiledThrough = Number(head?.compiledThrough ?? 0);
        const backlog = Math.max(0, validFloors - compiledThrough);
        const stats = app.vaultManager.mainVault ? app.vaultManager.mainVault.stats() : { page_count: 0 };
        const hasApi = await app.settingsStore.hasConfiguredApi();
        if (mySeq !== renderSeq) return;
        const needsColdStart = !head && validFloors > 0;

        // Lấy trước song song trạng thái lưu trữ trọn quyển, chân dung nhân vật và trang lưu trữ bản cũ, đợi await xong hết rồi gắn DOM nguyên tử một lần
        let arcStatus = null;
        let synthStatus = null;
        let legacyArchiveCount = 0;
        if (head) {
            const now = Date.now();
            const needArc = !(arcStatusCache.commitId === head.commitId && now - arcStatusCache.at < 60000 && arcStatusCache.status);
            const needSynth = !(synthStatusCache.commitId === head.commitId && now - synthStatusCache.at < 60000 && synthStatusCache.status);
            const [arcRes, synthRes, legacyArcRes] = await Promise.all([
                needArc ? app.jobQueue.getArcStatus().catch(() => null) : Promise.resolve(arcStatusCache.status),
                needSynth ? app.jobQueue.getProfileSynthesisStatus().catch(() => null) : Promise.resolve(synthStatusCache.status),
                app.jobQueue.getLegacyArchiveStatus().catch(() => ({ count: 0 }))
            ]);
            if (mySeq !== renderSeq) return;
            arcStatus = arcRes;
            synthStatus = synthRes;
            legacyArchiveCount = Number(legacyArcRes?.count || 0);
            if (needArc && arcStatus) arcStatusCache = { commitId: head.commitId, at: now, status: arcStatus };
            if (needSynth && synthStatus) synthStatusCache = { commitId: head.commitId, at: now, status: synthStatus };
        }

        if (qState.isRunning) {
            showLogPanel = true;
        }

        const frag = document.createDocumentFragment();

        // Băng rôn hướng dẫn (chỉ hiện khi thiếu điều kiện tiên quyết)
        if (!hasApi) {
            const banner = document.createElement('div');
            banner.className = 'wc-banner';
            banner.dataset.tone = 'warn';
            banner.innerHTML = `
                <div>
                    <strong>Chưa cấu hình API model phụ</strong>
                    <div class="wc-muted">Cấu hình xong endpoint và model là có thể biên soạn hoặc làm mới chân dung.</div>
                </div>
                <button type="button" class="wc-btn wc-btn-primary" data-action="go-api">Đi cấu hình</button>
            `;
            banner.querySelector('[data-action="go-api"]').addEventListener('click', () => {
                app.workspace.selectTab('api');
            });
            frag.appendChild(banner);
        }

        if (needsColdStart) {
            const coldBanner = document.createElement('div');
            coldBanner.className = 'wc-banner';
            coldBanner.dataset.tone = 'warn';
            coldBanner.innerHTML = `
                <div>
                    <strong>Phát hiện ${validFloors} tầng hội thoại có sẵn chưa được dựng kho</strong>
                    <div class="wc-muted">Có thể nhập thẻ tóm tắt cũ và chạy theo lô, có điểm dừng để chạy tiếp.</div>
                </div>
                <button type="button" class="wc-btn wc-btn-primary" data-action="open-cold">Hướng dẫn khởi động nguội</button>
            `;
            coldBanner.querySelector('[data-action="open-cold"]').addEventListener('click', () => {
                showColdWizard = true;
                renderRunner(container);
            });
            frag.appendChild(coldBanner);
        }

        // 1. Thanh trạng thái 4 ô gọn
        const runStatusText = qState.isRunning
            ? (qState.activeTaskLabel ? `${qState.progress}%` : `Đang chạy ${qState.progress}%`)
            : (qState.isPaused ? 'Đã tạm dừng' : 'Rảnh');
        const metrics = document.createElement('div');
        metrics.className = 'wc-metrics-bar';
        metrics.innerHTML = `
            <div class="wc-metric">
                <span class="wc-metric-label">Tiến độ biên soạn</span>
                <span class="wc-metric-val">F${compiledThrough} / ${validFloors}</span>
            </div>
            <div class="wc-metric">
                <span class="wc-metric-label">Tồn đọng chờ biên soạn</span>
                <span class="wc-metric-val">${backlog} tầng</span>
            </div>
            <div class="wc-metric">
                <span class="wc-metric-label">Tổng số mục từ</span>
                <span class="wc-metric-val">${stats.page_count || 0}</span>
            </div>
            <div class="wc-metric">
                <span class="wc-metric-label">Trạng thái hiện tại</span>
                <span class="wc-metric-val" data-runner-status>${esc(runStatusText)}</span>
            </div>
        `;
        frag.appendChild(metrics);

        // 2. Thẻ "Diễn biến thực thi & Nhật ký chạy" độc lập ghim đầu (đang chạy thì tự mở, nhìn là thấy ngay, nhật ký tăng dần bám đáy không bao giờ nhảy lên đầu)
        const latestLogLine = qState.logs.length ? qState.logs[qState.logs.length - 1] : 'Chưa có nhật ký thực thi';
        const activitySec = document.createElement('section');
        activitySec.className = 'wc-section wc-activity-card';
        activitySec.innerHTML = `
            <div class="wc-section-head">
                <div class="wc-row" style="gap:8px;min-width:0;flex:1;">
                    <h3 class="wc-section-title">${qState.isRunning ? 'Đang thực thi tác vụ' : 'Nhật ký chạy'}</h3>
                    <span class="wc-tag ${qState.isRunning ? 'wc-tag-warn' : ''}" data-runner-task-tag>
                        ${esc(qState.activeTaskLabel || (qState.isRunning ? `Đang biên soạn ${qState.progress}%` : (qState.isPaused ? 'Đã tạm dừng' : 'Rảnh')))}
                    </span>
                </div>
                <div class="wc-row">
                    ${qState.isRunning && !qState.activeTaskLabel ? '<button type="button" class="wc-btn wc-btn-sm" id="wc-pause-btn">Tạm dừng</button>' : ''}
                    ${qState.isPaused ? '<button type="button" class="wc-btn wc-btn-sm wc-btn-primary" id="wc-resume-btn">Tiếp tục</button>' : ''}
                    ${(qState.isRunning || qState.pendingCount > 0) && !qState.activeTaskLabel ? '<button type="button" class="wc-btn wc-btn-sm wc-btn-danger" id="wc-cancel-btn">Hủy</button>' : ''}
                    <button type="button" class="wc-btn wc-btn-sm wc-btn-ghost" id="wc-toggle-log-btn">${showLogPanel ? 'Thu gọn nhật ký' : 'Mở nhật ký'}</button>
                </div>
            </div>
            ${qState.isRunning ? `
                <div class="wc-progress" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${qState.progress}">
                    <div class="wc-progress-fill" data-runner-progress style="width:${Math.max(4, qState.progress)}%"></div>
                </div>
            ` : ''}
            ${!showLogPanel ? `<div class="wc-log-preview wc-mono" data-runner-lastlog>${esc(latestLogLine)}</div>` : ''}
            <div class="wc-log-box" data-runner-logbox aria-live="polite" ${showLogPanel ? '' : 'hidden'}>${esc(qState.logs.join('\n') || 'Đang chờ nhật ký tác vụ…')}</div>
        `;
        activitySec.querySelector('#wc-toggle-log-btn').addEventListener('click', () => {
            showLogPanel = !showLogPanel;
            renderRunner(container);
        });
        activitySec.querySelector('#wc-pause-btn')?.addEventListener('click', () => {
            app.jobQueue.pause();
            showToast('Đã tạm dừng');
        });
        activitySec.querySelector('#wc-resume-btn')?.addEventListener('click', () => {
            app.jobQueue.resume();
            showToast('Đã tiếp tục');
        });
        activitySec.querySelector('#wc-cancel-btn')?.addEventListener('click', async () => {
            await app.jobQueue.cancelAll();
            showToast('Đã hủy các lô còn lại');
        });
        frag.appendChild(activitySec);

        // Hướng dẫn khởi động nguội cho dữ liệu có sẵn (mở khi cần)
        if (showColdWizard) {
            const chatMeta = app.getChatMetadata();
            const legacyCards = detectLegacyXiaoBaiXData({ chatMetadata: chatMeta, messages });
            const charInfo = app.getCharacterInfo();
            const candidates = prescanCandidateEntities(messages, charInfo);

            const wizard = document.createElement('section');
            wizard.className = 'wc-section';
            wizard.innerHTML = `
                <div class="wc-section-head">
                    <h3 class="wc-section-title">Hướng dẫn khởi động nguội cho hội thoại có sẵn</h3>
                    <button type="button" class="wc-btn wc-btn-sm wc-btn-ghost" data-action="close-cold">Thu gọn</button>
                </div>
                <div class="wc-grid-2">
                    <div class="wc-field">
                        <span class="wc-label">Phát hiện thẻ tóm tắt cũ: ${legacyCards.length} mục</span>
                        <label class="wc-check-row">
                            <input type="checkbox" id="wc-cold-legacy" ${legacyCards.length > 0 ? 'checked' : ''} />
                            <span>Nhập làm đối chiếu xung đột chỉ đọc</span>
                        </label>
                    </div>
                    <div class="wc-field">
                        <span class="wc-label">Thực thể ứng viên quét trước (${candidates.length})</span>
                        <div class="wc-chip-bar">
                            ${candidates.slice(0, 10).map((c) => `<span class="wc-tag">${esc(c.name)} (${c.hits})</span>`).join('') || '<span class="wc-muted">Chưa có</span>'}
                        </div>
                    </div>
                </div>
                <div class="wc-grid-3">
                    <label class="wc-field">
                        <span class="wc-label">Tầng bắt đầu</span>
                        <input class="wc-input" type="number" id="wc-cold-start" min="1" max="${Math.max(1, validFloors)}" value="1" />
                    </label>
                    <label class="wc-field">
                        <span class="wc-label">Tầng kết thúc</span>
                        <input class="wc-input" type="number" id="wc-cold-end" min="1" max="${Math.max(1, validFloors)}" value="${Math.max(1, validFloors)}" />
                    </label>
                    <label class="wc-field">
                        <span class="wc-label">Độ dài mỗi lô</span>
                        <input class="wc-input" type="number" id="wc-cold-step" min="2" max="50" value="${settings.runner.batchSize}" />
                    </label>
                </div>
                <div class="wc-row">
                    <button type="button" class="wc-btn wc-btn-primary" data-action="start-cold">Khởi tạo và bắt đầu biên soạn theo lô</button>
                </div>
            `;
            wizard.querySelector('[data-action="close-cold"]').addEventListener('click', () => {
                showColdWizard = false;
                renderRunner(container);
            });
            wizard.querySelector('[data-action="start-cold"]').addEventListener('click', async () => {
                const startFloor = Number(wizard.querySelector('#wc-cold-start').value) || 1;
                const endFloor = Number(wizard.querySelector('#wc-cold-end').value) || validFloors;
                const batchSize = Number(wizard.querySelector('#wc-cold-step').value) || settings.runner.batchSize;
                const importLegacy = wizard.querySelector('#wc-cold-legacy').checked;
                try {
                    await startColdStartWizard({
                        vcs: app.vcs,
                        jobQueue: app.jobQueue,
                        messages,
                        chatMetadata: chatMeta,
                        characterName: charInfo.characterName,
                        characterDescription: charInfo.characterDescription,
                        userName: charInfo.userName,
                        importLegacyCards: importLegacy,
                        startFloor,
                        endFloor,
                        batchSize,
                        persistMetadata: app.persistMetadataPointer
                    });
                    showColdWizard = false;
                    showLogPanel = true;
                    showToast(`Khởi động nguội đã vào hàng đợi F${startFloor}–F${endFloor}`);
                    app.syncStatus();
                    renderRunner(container);
                } catch (err) {
                    showToast(`Khởi động nguội thất bại: ${err.message}`);
                }
            });
            frag.appendChild(wizard);
        }

        // 3. Thẻ chính ①: điều phối biên soạn (thao tác hay dùng hiện thẳng, tham số ít dùng thu vào khối gập gốc)
        const autoStart = Math.min(Math.max(1, validFloors), compiledThrough + 1);
        const autoEnd = Math.max(autoStart, Math.min(validFloors || autoStart, autoStart + settings.runner.batchSize - 1));
        const defaultStart = userRangeStart ?? autoStart;
        const defaultEnd = userRangeEnd ?? autoEnd;

        const compileSection = document.createElement('section');
        compileSection.className = 'wc-section';
        compileSection.innerHTML = `
            <div class="wc-section-head">
                <h3 class="wc-section-title">Điều phối biên soạn</h3>
                <label class="wc-check-row" style="min-height:32px;">
                    <input type="checkbox" id="wc-enabled-toggle" ${settings.enabled ? 'checked' : ''} />
                    <span>Bật động cơ ký ức</span>
                </label>
            </div>
            <div class="wc-segmented" role="group" aria-label="Chế độ chạy">
                <button type="button" class="wc-seg-btn" data-mode="auto" aria-pressed="${settings.runner.mode === 'auto'}">Tự động tăng dần</button>
                <button type="button" class="wc-seg-btn" data-mode="manual" aria-pressed="${settings.runner.mode === 'manual'}">Chỉ thủ công</button>
                <button type="button" class="wc-seg-btn" data-mode="frozen" aria-pressed="${settings.runner.mode === 'frozen'}">Đóng băng chỉ đọc</button>
            </div>
            <div class="wc-range-bar">
                <label class="wc-field wc-grow">
                    <span class="wc-label">F bắt đầu (F1 ứng với tầng #0 của Tavern)</span>
                    <input class="wc-input" type="number" id="wc-range-start" min="0" value="${defaultStart}" />
                </label>
                <label class="wc-field wc-grow">
                    <span class="wc-label">F kết thúc</span>
                    <input class="wc-input" type="number" id="wc-range-end" min="1" value="${defaultEnd}" />
                </label>
                <button type="button" class="wc-btn wc-btn-primary wc-range-go" id="wc-run-range-btn" ${qState.isRunning || !hasApi ? 'disabled' : ''}>Chạy biên soạn</button>
            </div>
            <label class="wc-check-row" style="min-height:36px;">
                <input type="checkbox" id="wc-auto-hide-compiled" ${settings.runner.autoHideCompiledFloors !== false ? 'checked' : ''} />
                <span>Sau khi tóm tắt nhập kho, tự ẩn các tầng đã biên soạn (giữ nguyên văn ${Number(settings.injection?.overlap ?? 4)} tầng gần nhất làm đệm)</span>
            </label>
            <details class="wc-disclosure" id="wc-adv-details" ${showAdvanced ? 'open' : ''}>
                <summary>Tham số điều phối nâng cao và khởi động nguội</summary>
                <div class="wc-disclosure-body">
                    <div class="wc-grid-3">
                        <label class="wc-field">
                            <span class="wc-label">Độ dài mỗi lô N</span>
                            <input class="wc-input" type="number" id="wc-batch-size" min="2" max="100" value="${settings.runner.batchSize}" />
                        </label>
                        <label class="wc-field">
                            <span class="wc-label">Đệm chống Roll lại</span>
                            <input class="wc-input" type="number" id="wc-buffer-size" min="0" max="20" value="${settings.runner.bufferSize}" />
                        </label>
                        <label class="wc-field">
                            <span class="wc-label">Ngưỡng số màn để kết quyển</span>
                            <input class="wc-input" type="number" id="wc-arc-remind" min="2" max="30" value="${settings.runner.arcRemindEpisodes}" />
                        </label>
                    </div>
                    <div class="wc-row" style="justify-content:space-between;">
                        <label class="wc-check-row" style="min-height:36px;">
                            <input type="checkbox" id="wc-wakelock" ${settings.runner.wakeLock ? 'checked' : ''} />
                            <span>Giữ màn hình sáng khi chạy lô</span>
                        </label>
                        <div class="wc-row">
                            <button type="button" class="wc-btn wc-btn-sm" id="wc-hide-compiled-now" ${compiledThrough <= 0 ? 'disabled' : ''}>Ẩn ngay các tầng đã biên soạn</button>
                            <button type="button" class="wc-btn wc-btn-sm" id="wc-unhide-plugin-btn" ${compiledThrough <= 0 ? 'disabled' : ''}>Khôi phục các tầng do plugin ẩn</button>
                            <button type="button" class="wc-btn wc-btn-sm" data-action="toggle-cold">Mở hướng dẫn khởi động nguội</button>
                        </div>
                    </div>
                </div>
            </details>
            ${qState.jobs.length > 0 ? `
                <details class="wc-disclosure" id="wc-jobs-details" ${showJobHistory ? 'open' : ''}>
                    <summary>Bản ghi các lô gần đây (${qState.jobs.length} mục)</summary>
                    <div class="wc-disclosure-body">
                        <div class="wc-table-wrap">
                            <table class="wc-table">
                                <thead>
                                    <tr><th>Khoảng</th><th>Trạng thái</th><th>Ghi chú</th></tr>
                                </thead>
                                <tbody>
                                    ${qState.jobs.slice(-8).reverse().map((j) => `
                                        <tr>
                                            <td data-label="Khoảng" class="wc-mono">${esc(j.batchId)}</td>
                                            <td data-label="Trạng thái"><span class="wc-tag ${j.status === 'done' ? 'wc-tag-ok' : (j.status === 'failed' ? 'wc-tag-danger' : 'wc-tag-warn')}">${esc(j.status)}</span></td>
                                            <td data-label="Ghi chú">${esc(j.error || j.summary || 'Đang xếp hàng')}</td>
                                        </tr>
                                    `).join('')}
                                </tbody>
                            </table>
                        </div>
                    </div>
                </details>
            ` : ''}
        `;

        compileSection.querySelector('#wc-enabled-toggle').addEventListener('change', async (e) => {
            await app.settingsStore.setPath('enabled', e.target.checked);
            app.syncStatus();
        });
        compileSection.querySelectorAll('[data-mode]').forEach((btn) => {
            btn.addEventListener('click', async () => {
                await app.settingsStore.setPath('runner.mode', btn.dataset.mode);
                renderRunner(container);
            });
        });
        compileSection.querySelector('#wc-range-start').addEventListener('input', (e) => {
            const raw = e.target.value.trim();
            userRangeStart = raw === '' ? null : Math.max(1, Number(raw) === 0 ? 1 : Number(raw));
        });
        compileSection.querySelector('#wc-range-end').addEventListener('input', (e) => {
            userRangeEnd = Number(e.target.value) || null;
        });
        compileSection.querySelector('#wc-run-range-btn').addEventListener('click', async () => {
            const rawS = Number(compileSection.querySelector('#wc-range-start').value);
            const s = rawS === 0 ? 1 : (rawS || 1);
            const e = Number(compileSection.querySelector('#wc-range-end').value) || s;
            if (!head) {
                showToast('Hãy khởi tạo kho ký ức hoặc chạy hướng dẫn khởi động nguội trước');
                return;
            }
            try {
                showLogPanel = true;
                await app.jobQueue.enqueueRange({ startFloor: s, endFloor: e, source: 'manual', autoStart: true });
                showToast(`Đã vào hàng đợi F${s}–F${e}`);
            } catch (err) {
                showToast(`Vào hàng đợi thất bại: ${err.message}`);
            }
        });
        compileSection.querySelector('#wc-adv-details').addEventListener('toggle', (e) => {
            showAdvanced = e.currentTarget.open;
        });
        compileSection.querySelector('#wc-jobs-details')?.addEventListener('toggle', (e) => {
            showJobHistory = e.currentTarget.open;
        });
        compileSection.querySelector('[data-action="toggle-cold"]').addEventListener('click', () => {
            showColdWizard = !showColdWizard;
            renderRunner(container);
        });
        const bindNum = (sel, path) => {
            compileSection.querySelector(sel).addEventListener('change', async (e) => {
                const v = Math.max(0, Number(e.target.value) || 0);
                await app.settingsStore.setPath(path, v);
                showToast('Đã lưu tham số');
            });
        };
        bindNum('#wc-batch-size', 'runner.batchSize');
        bindNum('#wc-buffer-size', 'runner.bufferSize');
        bindNum('#wc-arc-remind', 'runner.arcRemindEpisodes');
        compileSection.querySelector('#wc-auto-hide-compiled').addEventListener('change', async (e) => {
            await app.settingsStore.setPath('runner.autoHideCompiledFloors', e.target.checked);
            showToast(e.target.checked ? 'Đã bật: sau khi tóm tắt nhập kho sẽ tự ẩn các tầng đã biên soạn' : 'Đã tắt: không tự ẩn tầng sau khi biên soạn nữa');
        });
        compileSection.querySelector('#wc-hide-compiled-now').addEventListener('click', async () => {
            const res = await app.jobQueue.hideCompiledFloorsNow();
            if (!res.ok) {
                showToast(res.reason || 'Ẩn thất bại');
                return;
            }
            if (res.hiddenCount === 0) {
                showToast('Các tầng đã biên soạn và vượt quá đệm đều đã ở trạng thái ẩn');
            } else {
                showToast(`Đã ẩn ${res.hiddenCount} tầng (giữ nguyên văn ${res.overlap} tầng gần nhất làm đệm)`);
            }
        });
        compileSection.querySelector('#wc-unhide-plugin-btn').addEventListener('click', async () => {
            const res = await app.jobQueue.unhideAllByWikicore();
            if (!res.ok) {
                showToast(res.reason || 'Khôi phục thất bại');
                return;
            }
            if (res.unhiddenCount === 0) {
                showToast(res.reason || 'Không có tầng nào do plugin ẩn cần khôi phục');
            } else {
                showToast(`Đã khôi phục ${res.unhiddenCount} tầng do plugin này ẩn (không ảnh hưởng các tầng bạn tự /hide)`);
            }
        });
        compileSection.querySelector('#wc-wakelock').addEventListener('change', async (e) => {
            await app.settingsStore.setPath('runner.wakeLock', e.target.checked);
        });
        frag.appendChild(compileSection);

        // 4. Thẻ chính ②: bảo trì định kỳ kho tri thức (làm mới tổng hợp chân dung nhân vật + lưu trữ trọn quyển gộp vào một danh sách gọn chia vạch 1px)
        const staleCount = synthStatus?.staleCount || 0;
        const candCount = synthStatus?.totalCandidates || 0;
        const staleNames = (synthStatus?.candidates || [])
            .filter((c) => c.isStale)
            .slice(0, 4)
            .map((c) => c.title)
            .join(', ');
        const synthSummary = !head
            ? 'Chưa dựng kho'
            : candCount === 0
                ? 'Chưa có nhân vật hoạt động (tích lũy ≥4 sự thật là có thể làm mới)'
                : staleCount > 0
                    ? `${candCount} nhân vật hoạt động, có ${staleCount} người cần cập nhật (${staleNames}${staleCount > 4 ? ' v.v.' : ''})`
                    : `${candCount} nhân vật hoạt động đều đã đồng bộ chân dung với tiến độ mới nhất`;

        const arcReady = arcStatus?.readyGroups?.length || 0;
        const arcTotal = arcStatus?.totalEpisodes || 0;
        const arcArchived = arcStatus?.archivedCount || 0;
        const arcUnarchived = Math.max(0, arcTotal - arcArchived);
        const arcPer = arcStatus?.episodesPerArc || Number(settings.runner.arcRemindEpisodes || 8);
        const arcSummary = !head
            ? 'Chưa dựng kho'
            : arcTotal === 0
                ? 'Chưa có tóm tắt màn'
                : `Tổng ${arcTotal} màn · Đã lưu trữ ${arcArchived} · Chờ lưu trữ ${arcUnarchived} (mỗi ${arcPer} màn kết một quyển)`;

        const maintSection = document.createElement('section');
        maintSection.className = 'wc-section';
        maintSection.innerHTML = `
            <div class="wc-section-head">
                <h3 class="wc-section-title">Bảo trì kho tri thức</h3>
                <span class="wc-muted">Mỗi thao tác là một commit phiên bản riêng, có thể quay lui bất cứ lúc nào</span>
            </div>
            <div class="wc-maint-list">
                <div class="wc-maint-row">
                    <div class="wc-maint-info">
                        <div class="wc-row" style="gap:8px;">
                            <strong>Làm mới tổng hợp chân dung nhân vật</strong>
                            <span class="wc-tag ${staleCount ? 'wc-tag-warn' : 'wc-tag-ok'}">${staleCount ? `Chờ chỉnh lý ${staleCount} người` : 'Đã đồng bộ'}</span>
                        </div>
                        <div class="wc-muted">${esc(synthSummary)}</div>
                    </div>
                    <div class="wc-row">
                        <button type="button" class="wc-btn wc-btn-primary wc-btn-sm" id="wc-synth-stale-btn" ${qState.isRunning || !staleCount || !hasApi ? 'disabled' : ''}>Làm mới bản lỗi thời${staleCount ? ` (${Math.min(staleCount, 15)})` : ''}</button>
                        <button type="button" class="wc-btn wc-btn-sm" id="wc-synth-all-btn" ${qState.isRunning || !candCount || !hasApi ? 'disabled' : ''}>Làm mới toàn bộ</button>
                    </div>
                </div>
                <div class="wc-maint-row">
                    <div class="wc-maint-info">
                        <div class="wc-row" style="gap:8px;">
                            <strong>Lưu trữ trọn quyển</strong>
                            <span class="wc-tag ${arcReady ? '' : 'wc-tag-warn'}">${arcReady ? `Có thể kết ${arcReady} quyển` : 'Chưa đủ một quyển'}</span>
                        </div>
                        <div class="wc-muted">${esc(arcSummary)}</div>
                    </div>
                    <div class="wc-row">
                        <button type="button" class="wc-btn wc-btn-primary wc-btn-sm" id="wc-arc-btn" ${qState.isRunning || !arcReady || !hasApi ? 'disabled' : ''}>Kết quyển lưu trữ${arcReady ? ` (${arcReady})` : ''}</button>
                    </div>
                </div>
                ${legacyArchiveCount > 0 ? `
                    <div class="wc-maint-row">
                        <div class="wc-maint-info">
                            <div class="wc-row" style="gap:8px;">
                                <strong>Gộp lại trang lưu trữ bản cũ</strong>
                                <span class="wc-tag">${legacyArchiveCount} trang</span>
                            </div>
                            <div class="wc-muted">Gộp không mất mát các trang *-archive.md tách ra từ lần chỉnh lý ngân sách trước về trang chính của nhân vật tương ứng (gộp xong mục này tự ẩn)</div>
                        </div>
                        <div class="wc-row">
                            <button type="button" class="wc-btn wc-btn-sm" id="wc-merge-arc-btn" ${qState.isRunning ? 'disabled' : ''}>Gộp lại một chạm</button>
                        </div>
                    </div>
                ` : ''}
            </div>
        `;

        const triggerSynth = async (onlyStale) => {
            const st = await app.jobQueue.getProfileSynthesisStatus();
            const list = onlyStale ? st.candidates.filter((c) => c.isStale) : st.candidates;
            const picked = list.slice(0, 15);
            if (!picked.length) { showToast('Hiện không có chân dung nhân vật nào cần làm mới'); return; }
            const names = picked.map((c) => c.title).join(', ');
            if (!window.confirm(`Sẽ làm mới "Thiết lập cốt lõi / Trạng thái hiện tại / Quan hệ nhân vật / Ước hẹn chưa thực hiện" cho ${picked.length} nhân vật sau (gọi model phụ ${picked.length} lần):\n${names}\n\nKhông xóa một sự thật gốc nào, có thể quay lui trong Cỗ máy thời gian. Bắt đầu chứ?`)) return;
            synthStatusCache = { commitId: null, at: 0, status: null };
            showLogPanel = true;
            try {
                const { report } = await app.jobQueue.runProfileSynthesisPass({
                    relPaths: picked.map((c) => c.relPath)
                });
                synthStatusCache = { commitId: null, at: 0, status: null };
                showToast(report.length ? `Đã làm mới chân dung ${report.length} nhân vật` : 'Không có thay đổi');
            } catch (err) {
                showToast(`Làm mới chân dung thất bại: ${err?.message || err}`);
            }
            renderRunner(container);
        };
        maintSection.querySelector('#wc-synth-stale-btn').addEventListener('click', () => triggerSynth(true));
        maintSection.querySelector('#wc-synth-all-btn').addEventListener('click', () => triggerSynth(false));
        maintSection.querySelector('#wc-arc-btn').addEventListener('click', async () => {
            const status = await app.jobQueue.getArcStatus();
            if (!status.readyGroups.length) { showToast('Chưa có tóm tắt màn nào đủ một quyển'); return; }
            const ranges = status.readyGroups.map((g) => `F${g.startFloor}–F${g.endFloor}`).join(', ');
            if (!window.confirm(`Sẽ chắt lọc lưu trữ trọn quyển cho các khoảng sau (gọi model phụ ${status.readyGroups.length} lần):\n${ranges}\n\nXác nhận kết quyển?`)) return;
            arcStatusCache = { commitId: null, at: 0, status: null };
            showLogPanel = true;
            try {
                const { report } = await app.jobQueue.runArcCompilationPass();
                arcStatusCache = { commitId: null, at: 0, status: null };
                showToast(report.length ? `Lưu trữ trọn quyển hoàn tất (${report.length} quyển)` : 'Chưa có khoảng nào có thể kết quyển');
            } catch (err) {
                showToast(`Lưu trữ trọn quyển thất bại: ${err?.message || err}`);
            }
            renderRunner(container);
        });
        maintSection.querySelector('#wc-merge-arc-btn')?.addEventListener('click', async () => {
            if (!window.confirm(`Xác nhận gộp không mất mát toàn bộ sự thật trong ${legacyArchiveCount} trang lưu trữ bản cũ *-archive.md về trang chính của nhân vật tương ứng, và dọn các trang tách lưu trữ? (một commit riêng, có thể quay lui trong Cỗ máy thời gian)`)) return;
            synthStatusCache = { commitId: null, at: 0, status: null };
            try {
                const { report } = await app.jobQueue.runMergeArchivesPass();
                const total = report.reduce((acc, r) => acc + r.restored, 0);
                showToast(report.length ? `Đã gộp lại ${report.length} nhân vật (khôi phục ${total} sự thật)` : 'Không cần gộp');
            } catch (err) {
                showToast(`Gộp thất bại: ${err?.message || err}`);
            }
            renderRunner(container);
        });
        frag.appendChild(maintSection);

        // Thay nguyên tử cả container, chặn triệt để thẻ trùng lặp do chạy chồng
        if (mySeq !== renderSeq) return;
        container.replaceChildren(frag);

        // Sau lần render đầu, cuộn khung nhật ký đang mở xuống đáy
        const logBox = container.querySelector('[data-runner-logbox]');
        if (logBox && !logBox.hidden) {
            smartScrollBottom(logBox, true);
        }
    }

    // Cập nhật nhật ký tăng dần không dựng lại: khi nhận sự kiện log chỉ làm mới văn bản nhật ký, thanh tiến độ và từ trạng thái, giữ vị trí cuộn của người dùng/tự bám đáy
    renderRunner.onLogUpdate = (container, ev) => {
        if (!container) return;
        const logs = Array.isArray(ev?.logs) ? ev.logs : app.jobQueue.getState().logs;
        const logBox = container.querySelector('[data-runner-logbox]');
        if (logBox) {
            const shouldStick = (logBox.scrollHeight - logBox.scrollTop - logBox.clientHeight) <= 48;
            logBox.textContent = logs.join('\n') || 'Đang chờ nhật ký tác vụ…';
            if (!logBox.hidden && shouldStick) {
                logBox.scrollTop = logBox.scrollHeight;
            }
        }
        const lastPreview = container.querySelector('[data-runner-lastlog]');
        if (lastPreview && logs.length) {
            lastPreview.textContent = logs[logs.length - 1];
        }
        const taskTag = container.querySelector('[data-runner-task-tag]');
        if (taskTag && ev?.activeTaskLabel) {
            taskTag.textContent = ev.activeTaskLabel;
        }
        const progFill = container.querySelector('[data-runner-progress]');
        if (progFill && typeof ev?.progress === 'number') {
            progFill.style.width = `${Math.max(4, ev.progress)}%`;
        }
        const statusVal = container.querySelector('[data-runner-status]');
        if (statusVal && ev?.isRunning) {
            statusVal.textContent = `${ev.progress ?? 0}%`;
        }
    };

    return renderRunner;
}
