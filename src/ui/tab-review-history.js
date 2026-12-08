// Tab 6: hàng chờ duyệt (Diff đỏ xanh), khám toàn kho (wiki_lint + rp_lint + phiếu xung đột XiaoBaiX), Cỗ máy thời gian phiên bản (quay lui <50ms) và trao đổi Obsidian .zip / cấu hình đã ẩn thông tin nhạy cảm

import { buildLegacyConflictChecklist, detectLegacyXiaoBaiXData } from '../migrate/cold-start.js';
import { exportObsidianZipWithMeta, importObsidianZip, previewObsidianZipImport } from '../storage/obsidian-zip.js';
import { runCombinedLint } from '../write-path/rp-lint.js';
import { showToast } from './workspace-dialog.js';

function esc(s) {
    return String(s ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

function renderLineDiff(before, after) {
    const oldLines = String(before || '').split('\n');
    const newLines = String(after || '').split('\n');
    const oldSet = new Set(oldLines);
    const newSet = new Set(newLines);
    const rows = [];

    for (const l of oldLines) {
        if (!newSet.has(l) && l.trim() !== '') {
            rows.push(`<div class="wc-diff-line wc-diff-del">- ${esc(l)}</div>`);
        }
    }
    for (const l of newLines) {
        if (!oldSet.has(l) && l.trim() !== '') {
            rows.push(`<div class="wc-diff-line wc-diff-add">+ ${esc(l)}</div>`);
        }
    }
    return rows.join('') || '<div class="wc-diff-line wc-muted">(chỉ thay đổi khoảng trắng hoặc thứ tự)</div>';
}

function formatBytes(n) {
    const b = Math.max(0, Number(n) || 0);
    if (b < 1024) return `${b} B`;
    if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KB`;
    return `${(b / (1024 * 1024)).toFixed(2)} MB`;
}

// Giữ sống lâu Blob URL của lần xuất gần nhất (tuyệt đối không revoke sớm sau 1s, tránh WebView điện thoại / hộp lưu hệ thống đọc bất đồng bộ ra file rỗng 0B)
let activeDownloadUrl = '';
let activeRevokeTimer = null;

function replaceActiveBlobUrl(blob) {
    if (activeRevokeTimer) {
        clearTimeout(activeRevokeTimer);
        activeRevokeTimer = null;
    }
    if (activeDownloadUrl) {
        try { URL.revokeObjectURL(activeDownloadUrl); } catch { /* ignore */ }
        activeDownloadUrl = '';
    }
    activeDownloadUrl = URL.createObjectURL(blob);
    // Thu hồi dự phòng sau 10 phút, trong lúc đó trình tải xuống hệ thống có thể đọc bất cứ lúc nào hoặc bấm tải lại thủ công
    activeRevokeTimer = setTimeout(() => {
        activeRevokeTimer = null;
        if (activeDownloadUrl) {
            try { URL.revokeObjectURL(activeDownloadUrl); } catch { /* ignore */ }
            activeDownloadUrl = '';
        }
    }, 10 * 60 * 1000);
    return activeDownloadUrl;
}

function triggerDownload(blob, filename) {
    const url = replaceActiveBlobUrl(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.rel = 'noopener';
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    setTimeout(() => a.remove(), 200);
    return url;
}

function blobToDataUrl(blob) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(reader.error || new Error('Đọc dữ liệu file thất bại'));
        reader.readAsDataURL(blob);
    });
}

async function triggerDataUrlDownload(blob, filename) {
    const dataUrl = await blobToDataUrl(blob);
    const a = document.createElement('a');
    a.href = dataUrl;
    a.download = filename;
    a.rel = 'noopener';
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    setTimeout(() => a.remove(), 200);
}

function canShareFile(blob, filename) {
    try {
        if (typeof navigator === 'undefined' || typeof navigator.share !== 'function' || typeof File === 'undefined') {
            return false;
        }
        const file = new File([blob], filename, { type: blob.type || 'application/zip' });
        return typeof navigator.canShare === 'function' ? navigator.canShare({ files: [file] }) : true;
    } catch {
        return false;
    }
}

export function buildLintAgentPrompt(issues = [], { maxItems = 15 } = {}) {
    const picked = (Array.isArray(issues) ? issues : []).filter(Boolean);
    if (!picked.length) return '';
    const slice = picked.slice(0, maxItems);
    const lines = [
        'Hãy giúp tôi kiểm tra từng mục các vấn đề phát hiện khi khám toàn kho dưới đây. Trước tiên dùng công cụ đọc mục từ tương ứng, khi cần thì tra nguyên văn tầng tương ứng để xác minh, rồi sửa theo quyền hiện tại:',
        '- Mục từ cô lập hoặc không có liên kết đến: nếu xác minh là người qua đường xuất hiện một lần hoặc trang mảnh vụn trùng lặp, gọi thẳng delete_page để xóa; nếu là mục từ hợp lệ, bổ sung tham chiếu [[liên kết đôi]] ở trang nhân vật hoặc sự kiện liên quan.',
        '- Lâu không cập nhật hoặc quan hệ tụt hậu: đối chiếu nguyên văn các tầng sau để xác minh quan hệ mới nhất; khi cập nhật nội dung nhất định phải đồng bộ cập nhật số tầng ở cuối thành tầng mới nhất đã xác minh.',
        '- Liên kết gãy, người chết sống lại hoặc xung đột thiết lập: tra nguyên văn xác nhận sự thật trước, rồi mới sửa mục từ.',
        '',
        'Danh sách cần kiểm tra:'
    ];
    slice.forEach((iss, i) => {
        const sev = iss.severity || 'WARNING';
        const code = iss.code || 'ISSUE';
        const page = iss.page_id || 'Mục từ không rõ';
        const detail = String(iss.detail || '').trim();
        lines.push(`${i + 1}. [${sev}][${code}] Mục từ "${page}": ${detail}`);
    });
    if (picked.length > slice.length) {
        lines.push(`(Trên đây hiển thị ${slice.length} mục đầu, đã chọn tổng ${picked.length} mục; xử lý xong đợt này hãy tổng kết các mục đã sửa và cần giữ lại)`);
    }
    return lines.join('\n');
}

export function createReviewHistoryTab(app) {
    let lastLintReport = null;
    let lastLintMeta = { vaultId: null, commitId: null, checkedAt: 0 };
    let dismissedIssueKeys = new Set();
    let lastExportArtifact = null; // { filename, blob, url, byteLength, fileCount, wikiCount, rawCount }

    const issueKey = (iss) => `${iss?.severity || ''}|${iss?.code || ''}|${iss?.page_id || ''}|${String(iss?.detail || '').slice(0, 60)}`;

    return async function renderReviewHistory(container) {
        const settings = app.settingsStore.get();
        const revPolicy = settings.review.policy;
        const flags = settings.review.riskFlags;
        const qState = app.jobQueue.getState();
        const head = await app.vcs.getHeadCommit();
        const history = head ? await app.vcs.getHistory(head.commitId, 40) : [];

        // Sau khi chuyển kho ký ức của hội thoại, tự xóa báo cáo khám và danh sách bỏ qua của hội thoại cũ
        const curVaultId = head?.vaultId || app.vcs.activeVaultId || null;
        if (lastLintMeta.vaultId && curVaultId && lastLintMeta.vaultId !== curVaultId) {
            lastLintReport = null;
            lastLintMeta = { vaultId: null, commitId: null, checkedAt: 0 };
            dismissedIssueKeys = new Set();
        }

        container.innerHTML = '';

        // 1. Chính sách kiểm soát rủi ro chặn duyệt
        const policySec = document.createElement('section');
        policySec.className = 'wc-section';
        policySec.innerHTML = `
            <div class="wc-section-head">
                <h3 class="wc-section-title">Chính sách kiểm soát rủi ro chặn duyệt</h3>
            </div>
            <div class="wc-segmented" role="group" aria-label="Chính sách duyệt">
                <button type="button" class="wc-seg-btn" data-rpol="auto" aria-pressed="${revPolicy === 'auto'}">Tự động nhập kho im lặng hoàn toàn</button>
                <button type="button" class="wc-seg-btn" data-rpol="risk" aria-pressed="${revPolicy === 'risk'}">Chỉ chặn thay đổi rủi ro cao</button>
                <button type="button" class="wc-seg-btn" data-rpol="always" aria-pressed="${revPolicy === 'always'}">Mỗi lô đều cần duyệt thủ công</button>
            </div>
            ${revPolicy === 'risk' ? `
                <div class="wc-row">
                    <label class="wc-check-row"><input type="checkbox" data-rflag="deathOrMissing" ${flags.deathOrMissing ? 'checked' : ''} /><span>Tử vong/mất tích</span></label>
                    <label class="wc-check-row"><input type="checkbox" data-rflag="secretChanged" ${flags.secretChanged ? 'checked' : ''} /><span>Bí mật cốt lõi thay đổi</span></label>
                    <label class="wc-check-row"><input type="checkbox" data-rflag="relationFlip" ${flags.relationFlip ? 'checked' : ''} /><span>Quan hệ đảo chiều thù/bạn</span></label>
                    <label class="wc-check-row"><input type="checkbox" data-rflag="shrinkOver30" ${flags.shrinkOver30 ? 'checked' : ''} /><span>Một trang co lại >30%</span></label>
                    <label class="wc-check-row"><input type="checkbox" data-rflag="conflictAlert" ${flags.conflictAlert ? 'checked' : ''} /><span>Cảnh báo xung đột thiết lập</span></label>
                </div>
            ` : ''}
        `;
        policySec.querySelectorAll('[data-rpol]').forEach((b) => {
            b.addEventListener('click', async () => {
                await app.settingsStore.setPath('review.policy', b.dataset.rpol);
                renderReviewHistory(container);
            });
        });
        policySec.querySelectorAll('[data-rflag]').forEach((cb) => {
            cb.addEventListener('change', (e) => {
                app.settingsStore.setPath(`review.riskFlags.${cb.dataset.rflag}`, e.target.checked);
            });
        });
        container.appendChild(policySec);

        // 2. Danh sách chờ duyệt Diff đỏ xanh
        const revSec = document.createElement('section');
        revSec.className = 'wc-section';
        revSec.innerHTML = `
            <div class="wc-section-head">
                <h3 class="wc-section-title">Hàng đợi thay đổi chờ duyệt (${qState.reviews.length})</h3>
            </div>
            ${qState.reviews.length === 0 ? '<div class="wc-muted">Hiện không có thay đổi rủi ro cao nào chờ duyệt.</div>' : ''}
        `;

        // Hiển thị theo tầng từ sớm đến muộn: duyệt có thứ tự bắt buộc (xem approveReview), thứ tự giao diện phải khớp với nó,
        // không được dùng thứ tự ngược unshift của hàng đợi để dụ người dùng duyệt lô muộn trước
        const sortedReviews = [...qState.reviews].sort((a, b) => Number(a.floorRange?.[0] ?? 0) - Number(b.floorRange?.[0] ?? 0));
        for (const rev of sortedReviews) {
            const box = document.createElement('div');
            box.className = 'wc-section-block';
            box.innerHTML = `
                <div class="wc-section-head">
                    <div>
                        <strong class="wc-mono">${esc(rev.batchId)}</strong>
                        <span class="wc-tag wc-tag-warn" style="margin-left:6px;">${esc((rev.reasons || []).join('; '))}</span>
                    </div>
                    <div class="wc-row">
                        <button type="button" class="wc-btn wc-btn-sm wc-btn-primary" data-approve="${esc(rev.id)}">Hợp nhất các thay đổi đã chọn</button>
                        <button type="button" class="wc-btn wc-btn-sm wc-btn-danger" data-reject="${esc(rev.id)}">Bác bỏ cả lô</button>
                    </div>
                </div>
                <div class="wc-row">
                    <button type="button" class="wc-btn wc-btn-sm" data-expand-diffs>Mở ${(rev.fileDiffs || []).length} thay đổi file (mặc định thu gọn, tránh treo máy khi nhiều mục chờ duyệt)</button>
                </div>
                <div class="wc-list" data-diff-list hidden></div>
            `;

            // Render lười: Diff và khung sửa toàn văn chỉ tạo DOM khi người dùng mở mục chờ duyệt này.
            // Trước đây render một lần toàn văn mọi file của mọi mục chờ duyệt, tích hơn chục mục là đủ làm trang điện thoại đơ.
            let diffsRendered = false;
            box.querySelector('[data-expand-diffs]').addEventListener('click', (ev) => {
                const list = box.querySelector('[data-diff-list]');
                if (!diffsRendered) {
                    diffsRendered = true;
                    list.innerHTML = (rev.fileDiffs || []).map((d, idx) => `
                        <div class="wc-section-block" style="border-top:none;padding-top:8px;">
                            <div class="wc-row">
                                <label class="wc-check-row" style="min-height:34px;">
                                    <input type="checkbox" class="wc-diff-pick" data-rel="${esc(d.relPath)}" checked />
                                    <span class="wc-mono" style="font-size:13px;">${esc(d.relPath)}</span>
                                    <span class="wc-tag">${esc(d.status)}</span>
                                </label>
                                <button type="button" class="wc-btn wc-btn-sm" data-toggle-edit="${idx}">Tinh chỉnh trong dòng</button>
                            </div>
                            <div class="wc-diff-view">${renderLineDiff(d.before, d.after)}</div>
                            <textarea class="wc-textarea wc-textarea-mono wc-diff-edit" data-rel="${esc(d.relPath)}" hidden style="min-height:130px;">${esc(d.after)}</textarea>
                        </div>
                    `).join('');
                    list.querySelectorAll('[data-toggle-edit]').forEach((btn) => {
                        btn.addEventListener('click', () => {
                            const idx = Number(btn.dataset.toggleEdit);
                            const ta = list.querySelectorAll('.wc-diff-edit')[idx];
                            if (ta) ta.hidden = !ta.hidden;
                        });
                    });
                }
                list.hidden = !list.hidden;
                ev.currentTarget.textContent = list.hidden ? `Mở ${(rev.fileDiffs || []).length} thay đổi file` : 'Thu gọn thay đổi file';
            });

            box.querySelector('[data-approve]').addEventListener('click', async () => {
                // Khi chưa mở Diff thì truyền null = hợp nhất cả lô theo merge ba bên; mở rồi mới hợp nhất theo lựa chọn/tinh chỉnh
                const checks = box.querySelectorAll('.wc-diff-pick');
                let approvedMap = null;
                if (checks.length) {
                    approvedMap = {};
                    const editors = box.querySelectorAll('.wc-diff-edit');
                    checks.forEach((cb, i) => {
                        if (cb.checked) {
                            approvedMap[cb.dataset.rel] = editors[i].value;
                        }
                    });
                }
                try {
                    await app.jobQueue.approveReview(rev.id, approvedMap);
                } catch (err) {
                    showToast(String(err?.message || err));
                    return;
                }
                app.syncStatus();
                showToast(`Đã hợp nhất lô chờ duyệt ${rev.batchId}`);
                renderReviewHistory(container);
            });

            box.querySelector('[data-reject]').addEventListener('click', async () => {
                await app.jobQueue.rejectReview(rev.id);
                app.syncStatus();
                showToast(`Đã bác bỏ ${rev.batchId}`);
                renderReviewHistory(container);
            });

            revSec.appendChild(box);
        }
        container.appendChild(revSec);

        // 3. Khám toàn kho một chạm (wiki_lint + rp_lint + phiếu kiểm tra XiaoBaiX, bấm nhảy thẳng sang tab 2 hoặc một chạm chuyển cho Trợ lý bảo trì kiểm tra sửa)
        const lintSec = document.createElement('section');
        lintSec.className = 'wc-section';
        const rawLintIssues = lastLintReport?.issues || [];
        const lintIssues = rawLintIssues.filter((iss) => !dismissedIssueKeys.has(issueKey(iss)));
        const visibleErrCount = lintIssues.filter((iss) => iss.severity === 'ERROR').length;
        const visibleWarnCount = lintIssues.filter((iss) => iss.severity === 'WARNING').length;
        const visibleInfoCount = lintIssues.filter((iss) => iss.severity === 'INFO').length;
        const defaultPickedCount = visibleErrCount + visibleWarnCount;
        const lintOutdated = Boolean(lastLintReport && head?.commitId && lastLintMeta.commitId && lastLintMeta.commitId !== head.commitId);
        const checkedTimeStr = lastLintMeta.checkedAt
            ? new Date(lastLintMeta.checkedAt).toLocaleTimeString('zh-CN', { hour12: false })
            : '';

        lintSec.innerHTML = `
            <div class="wc-section-head">
                <h3 class="wc-section-title">Khám sức khỏe toàn kho</h3>
                <div class="wc-row">
                    ${lastLintReport ? '<button type="button" class="wc-btn wc-btn-sm wc-btn-ghost" id="wc-clear-lint-btn">Xóa danh sách</button>' : ''}
                    <button type="button" class="wc-btn wc-btn-primary wc-btn-sm" id="wc-run-lint-btn">${lintOutdated ? 'Khám lại toàn kho' : 'Khám toàn kho một chạm'}</button>
                </div>
            </div>
            ${lintOutdated ? `
                <div class="wc-banner" data-tone="warn" style="padding:10px 12px;font-size:13px;">
                    <span>Kho tri thức đã có commit mới (vd. Trợ lý bảo trì vừa ghi sửa đổi), bên dưới vẫn là ảnh chụp khám cũ lúc ${esc(checkedTimeStr)}, hãy bấm "Khám lại toàn kho" ở góc trên phải để làm mới.</span>
                </div>
            ` : ''}
            ${lastLintReport ? `
                <div class="wc-row" style="justify-content:space-between;">
                    <div class="wc-row">
                        <span class="wc-tag ${visibleErrCount ? 'wc-tag-danger' : 'wc-tag-ok'}">ERROR ${visibleErrCount}</span>
                        <span class="wc-tag ${visibleWarnCount ? 'wc-tag-warn' : ''}">WARNING ${visibleWarnCount}</span>
                        <span class="wc-tag">INFO ${visibleInfoCount}</span>
                        ${checkedTimeStr ? `<span class="wc-muted" style="font-size:12px;">Kiểm tra lúc ${esc(checkedTimeStr)}</span>` : ''}
                    </div>
                    ${lintIssues.length ? `
                        <div class="wc-row">
                            <button type="button" class="wc-btn wc-btn-sm" id="wc-lint-toggle-all">Chọn tất/Đảo chọn</button>
                            <button type="button" class="wc-btn wc-btn-sm" id="wc-lint-prefill-agent">Điền vào ô nhập của trợ lý</button>
                            <button type="button" class="wc-btn wc-btn-primary wc-btn-sm" id="wc-lint-send-agent">Giao cho Trợ lý bảo trì kiểm tra (${defaultPickedCount || lintIssues.length})</button>
                        </div>
                    ` : ''}
                </div>
                <div class="wc-table-wrap" tabindex="0" role="region" aria-label="Bảng vấn đề khám">
                    <table class="wc-table">
                        <thead>
                            <tr>
                                <th>Chọn</th>
                                <th>Mức</th>
                                <th>Mã</th>
                                <th>Mục từ</th>
                                <th>Chi tiết</th>
                                <th>Thao tác</th>
                            </tr>
                        </thead>
                        <tbody>
                            ${lintIssues.map((iss, idx) => {
                                const autoCheck = iss.severity === 'ERROR' || iss.severity === 'WARNING' || defaultPickedCount === 0;
                                return `
                                    <tr>
                                        <td data-label="Chọn"><input type="checkbox" class="wc-lint-pick" data-lint-idx="${idx}" ${autoCheck ? 'checked' : ''} aria-label="Chọn vấn đề khám thứ ${idx + 1}" /></td>
                                        <td data-label="Mức"><span class="wc-tag ${iss.severity === 'ERROR' ? 'wc-tag-danger' : (iss.severity === 'WARNING' ? 'wc-tag-warn' : '')}">${esc(iss.severity)}</span></td>
                                        <td data-label="Mã" class="wc-mono">${esc(iss.code)}</td>
                                        <td data-label="Mục từ"><button type="button" class="wc-wikilink" data-lint-jump="${esc(iss.page_id)}">${esc(iss.page_id)}</button></td>
                                        <td data-label="Chi tiết">${esc(iss.detail)}</td>
                                        <td data-label="Thao tác">
                                            <div class="wc-row" style="gap:4px;">
                                                <button type="button" class="wc-btn wc-btn-sm" data-lint-one-agent="${idx}">Giao trợ lý</button>
                                                <button type="button" class="wc-btn wc-btn-sm wc-btn-ghost" data-lint-dismiss="${idx}">Bỏ qua</button>
                                            </div>
                                        </td>
                                    </tr>
                                `;
                            }).join('') || '<tr><td colspan="6" class="wc-muted">Khám đạt, hiện không có vấn đề cần xử lý.</td></tr>'}
                        </tbody>
                    </table>
                </div>
            ` : '<div class="wc-muted">Bấm nút bên phải để chạy khám đồ thị, khám logic RP và đối chiếu với tóm tắt cũ; vấn đề phát hiện được có thể giao thẳng cho Trợ lý bảo trì xác minh và sửa.</div>'}
        `;
        lintSec.querySelector('#wc-clear-lint-btn')?.addEventListener('click', () => {
            lastLintReport = null;
            lastLintMeta = { vaultId: null, commitId: null, checkedAt: 0 };
            dismissedIssueKeys = new Set();
            renderReviewHistory(container);
        });
        lintSec.querySelector('#wc-run-lint-btn').addEventListener('click', async () => {
            await app.vaultManager.init();
            if (!app.vaultManager.mainVault) return;
            const headNow = await app.vcs.getHeadCommit();
            const curFiles = await app.vcs.getActiveFiles();
            // Trước khi khám bảo đảm dùng shadow index độc lập mới nhất, tránh trong bộ nhớ còn sót trang cũ hoặc quan hệ liên kết cũ trước khi sửa
            const freshVault = app.vaultManager.createStagingVault();
            let combined;
            try {
                const rawHashes = {};
                for (const [k, v] of Object.entries(curFiles)) {
                    if (k.startsWith('raw/')) rawHashes[k] = headNow?.tree?.[k] || '';
                }
                app.vaultManager.loadFilesIntoVault(freshVault, curFiles, rawHashes);
                combined = runCombinedLint({
                    stagingVault: freshVault,
                    currentFiles: curFiles,
                    nextFiles: curFiles,
                    maxValidFloor: app.getMessages().length,
                    canonicalAliases: app.settingsStore.get()?.prompts?.canonicalAliases || []
                });
            } finally {
                freshVault.dispose();
            }
            const legacyCards = detectLegacyXiaoBaiXData({
                chatMetadata: app.getChatMetadata(),
                messages: app.getMessages()
            });
            const legacyChecks = buildLegacyConflictChecklist(legacyCards, curFiles);
            combined.issues.push(...legacyChecks);
            combined.info_count += legacyChecks.length;
            dismissedIssueKeys = new Set();
            lastLintReport = combined;
            lastLintMeta = {
                vaultId: headNow?.vaultId || app.vcs.activeVaultId || null,
                commitId: headNow?.commitId || null,
                checkedAt: Date.now()
            };
            showToast(`Khám xong: ${combined.error_count} lỗi / ${combined.warning_count} cảnh báo / ${combined.info_count} gợi ý`);
            renderReviewHistory(container);
        });
        lintSec.querySelectorAll('[data-lint-dismiss]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const iss = lintIssues[Number(btn.dataset.lintDismiss)];
                if (iss) {
                    dismissedIssueKeys.add(issueKey(iss));
                    renderReviewHistory(container);
                }
            });
        });
        const getPickedLintIssues = () => {
            const checks = [...lintSec.querySelectorAll('.wc-lint-pick:checked')];
            return checks.map((cb) => lintIssues[Number(cb.dataset.lintIdx)]).filter(Boolean);
        };
        const syncLintSendLabel = () => {
            const sendBtn = lintSec.querySelector('#wc-lint-send-agent');
            if (!sendBtn) return;
            const n = lintSec.querySelectorAll('.wc-lint-pick:checked').length;
            sendBtn.textContent = `Giao cho Trợ lý bảo trì kiểm tra (${n})`;
            sendBtn.disabled = n === 0;
        };
        lintSec.querySelectorAll('.wc-lint-pick').forEach((cb) => {
            cb.addEventListener('change', syncLintSendLabel);
        });
        lintSec.querySelector('#wc-lint-toggle-all')?.addEventListener('click', () => {
            const cbs = [...lintSec.querySelectorAll('.wc-lint-pick')];
            const allChecked = cbs.length > 0 && cbs.every((c) => c.checked);
            cbs.forEach((c) => { c.checked = !allChecked; });
            syncLintSendLabel();
        });
        const dispatchLintToAgent = (items, { autoSend = true } = {}) => {
            if (!items.length) {
                showToast('Hãy chọn ít nhất một vấn đề khám');
                return;
            }
            const prompt = buildLintAgentPrompt(items);
            const title = items.length === 1
                ? `Kiểm tra: ${String(items[0].page_id || items[0].code || 'Mục khám').slice(0, 14)}`
                : `Kiểm tra khám (${items.length} mục)`;
            app.workspace.selectTab('agent', {
                payload: {
                    prompt,
                    autoSend,
                    newSession: true,
                    title
                }
            });
        };
        lintSec.querySelector('#wc-lint-send-agent')?.addEventListener('click', () => {
            dispatchLintToAgent(getPickedLintIssues(), { autoSend: true });
        });
        lintSec.querySelector('#wc-lint-prefill-agent')?.addEventListener('click', () => {
            dispatchLintToAgent(getPickedLintIssues(), { autoSend: false });
        });
        lintSec.querySelectorAll('[data-lint-one-agent]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const iss = lintIssues[Number(btn.dataset.lintOneAgent)];
                if (iss) dispatchLintToAgent([iss], { autoSend: true });
            });
        });
        lintSec.querySelectorAll('[data-lint-jump]').forEach((btn) => {
            btn.addEventListener('click', () => {
                app.workspace.selectTab('wiki', { payload: { pageId: btn.dataset.lintJump } });
            });
        });
        container.appendChild(lintSec);

        // 4. Cỗ máy thời gian phiên bản và nhập/xuất Obsidian .zip / cấu hình đã ẩn thông tin nhạy cảm
        const histSec = document.createElement('section');
        histSec.className = 'wc-section';
        histSec.innerHTML = `
            <div class="wc-section-head">
                <h3 class="wc-section-title">Cỗ máy thời gian phiên bản và sao lưu</h3>
                <div class="wc-row">
                    <button type="button" class="wc-btn wc-btn-sm" id="wc-export-zip">Xuất Obsidian (.zip)</button>
                    <button type="button" class="wc-btn wc-btn-sm" id="wc-export-wiki-only">Chỉ xuất Wiki (.zip)</button>
                    <button type="button" class="wc-btn wc-btn-sm" id="wc-import-zip">Nhập Obsidian (.zip)</button>
                    <button type="button" class="wc-btn wc-btn-sm" id="wc-export-cfg">Xuất cấu hình ẩn danh</button>
                    <button type="button" class="wc-btn wc-btn-sm" id="wc-import-cfg">Nhập cấu hình</button>
                    <input type="file" id="wc-zip-file" accept=".zip" hidden />
                    <input type="file" id="wc-cfg-file" accept=".json" hidden />
                </div>
            </div>
            <div id="wc-export-ready-box" hidden></div>
            <div class="wc-list">
                ${history.map((c) => {
                    const isHead = head && c.commitId === head.commitId;
                    const dt = new Date(c.timestamp || 0).toLocaleString('zh-CN', { hour12: false });
                    const range = Array.isArray(c.floorRange) ? `F${c.floorRange[0]}–F${c.floorRange[1]}` : '';
                    return `
                        <div class="wc-list-row wc-history-row">
                            <div class="wc-grow wc-history-info">
                                <div class="wc-row">
                                    <span class="wc-mono" style="font-size:13px;font-weight:600;">${esc(c.commitId.slice(0, 14))}</span>
                                    <span class="wc-tag">${esc(c.source)}</span>
                                    <span class="wc-tag">${esc(range)}</span>
                                    ${isHead ? '<span class="wc-tag wc-tag-ok">HEAD hiện tại</span>' : ''}
                                    ${c.starTag ? `<span class="wc-tag wc-tag-warn">${esc(c.starTag)}</span>` : ''}
                                </div>
                                <div style="margin-top:4px;font-size:14px;overflow-wrap:anywhere;">${esc(c.summary || 'Không có tóm tắt')}</div>
                                <div class="wc-muted" style="font-size:12px;">${esc(dt)}</div>
                            </div>
                            <div class="wc-row wc-history-actions">
                                <button type="button" class="wc-btn wc-btn-sm" data-star="${esc(c.commitId)}">${c.starTag ? 'Bỏ gắn sao' : 'Gắn sao'}</button>
                                <button type="button" class="wc-btn wc-btn-sm ${isHead ? '' : 'wc-btn-primary'}" data-rollback="${esc(c.commitId)}" ${isHead ? 'disabled' : ''}>Quay lui về đây</button>
                                <button type="button" class="wc-btn wc-btn-sm wc-btn-danger" data-del-commit="${esc(c.commitId)}" ${isHead ? 'disabled' : ''}>Xóa bản sao lưu</button>
                            </div>
                        </div>
                    `;
                }).join('') || '<div class="wc-muted" style="padding:10px 0;">Chưa có lịch sử phiên bản</div>'}
            </div>
        `;

        histSec.querySelectorAll('[data-del-commit]').forEach((b) => {
            b.addEventListener('click', async () => {
                if (!window.confirm('Xác nhận xóa bản sao lưu này? Sau khi xóa sẽ không thể quay lui về phiên bản này (phiên bản hiện tại không bị ảnh hưởng).')) return;
                const n = await app.vcs.deleteCommits([b.dataset.delCommit]);
                showToast(n > 0 ? 'Đã xóa bản sao lưu' : 'Xóa thất bại (không thể xóa HEAD hiện tại)');
                renderReviewHistory(container);
            });
        });
        const cleanBtn = document.createElement('div');
        cleanBtn.className = 'wc-row';
        cleanBtn.style.marginTop = '10px';
        cleanBtn.innerHTML = `
            <button type="button" class="wc-btn wc-btn-danger" id="wc-clean-backups">Dọn các bản sao lưu cũ chưa gắn sao (giữ phiên bản hiện tại và bản gắn sao)</button>
            <button type="button" class="wc-btn" id="wc-gc-blobs">Dọn khối lưu trữ mồ côi (GC)</button>
        `;
        histSec.appendChild(cleanBtn);
        cleanBtn.querySelector('#wc-clean-backups').addEventListener('click', async () => {
            if (app.jobQueue.getState().isRunning || app.vcs.isWriting()) {
                showToast('Đang có tác vụ biên soạn hoặc ghi, hãy tạm dừng hoặc chờ xong rồi mới dọn bản sao lưu và khối lưu trữ', 'warn');
                return;
            }
            const headNow = await app.vcs.getHeadCommit();
            if (!headNow) return;
            const all = await app.vcs.listVaultCommits(headNow.vaultId);
            const pendingParentIds = new Set((app.jobQueue.reviews || []).map((r) => r.parentCommitId).filter(Boolean));
            const targets = all
                .filter((c) => c.commitId !== headNow.commitId && !c.starTag && !pendingParentIds.has(c.commitId))
                .map((c) => c.commitId);
            if (!targets.length) { showToast('Không có bản sao lưu cũ nào để dọn'); return; }
            if (!window.confirm(`Sẽ xóa ${targets.length} bản sao lưu cũ chưa gắn sao, chỉ giữ phiên bản hiện tại, bản gắn sao và các phụ thuộc chờ duyệt, đồng thời tự thu hồi khối lưu trữ mồ côi. Xác nhận?`)) return;
            try {
                const n = await app.vcs.deleteCommits(targets);
                const gc = await app.vcs.gcOrphanBlobs();
                showToast(`Đã dọn ${n} bản sao lưu cũ, thu hồi ${gc.removedCount} khối mồ côi (${formatBytes(gc.removedBytes)})`);
                renderReviewHistory(container);
            } catch (err) {
                showToast(`Dọn thất bại: ${err?.message || err}`, 'danger');
            }
        });
        cleanBtn.querySelector('#wc-gc-blobs').addEventListener('click', async () => {
            if (app.jobQueue.getState().isRunning || app.vcs.isWriting()) {
                showToast('Đang có tác vụ biên soạn hoặc ghi, hãy tạm dừng hoặc chờ xong rồi mới chạy GC', 'warn');
                return;
            }
            try {
                const gc = await app.vcs.gcOrphanBlobs();
                if (gc.removedCount === 0) {
                    showToast(`Hiện không có khối lưu trữ mồ côi (tổng ${gc.remainingCount} khối hợp lệ)`);
                } else {
                    showToast(`GC xong: đã thu hồi ${gc.removedCount} khối mồ côi (giải phóng khoảng ${formatBytes(gc.removedBytes)})`);
                }
            } catch (err) {
                showToast(`Bỏ qua GC: ${err?.message || err}`, 'warn');
            }
        });
        histSec.querySelectorAll('[data-star]').forEach((b) => {
            b.addEventListener('click', async () => {
                await app.vcs.toggleStar(b.dataset.star);
                renderReviewHistory(container);
            });
        });
        histSec.querySelectorAll('[data-rollback]').forEach((b) => {
            b.addEventListener('click', async () => {
                const res = await app.vcs.checkoutCommit(b.dataset.rollback);
                await app.persistMetadataPointer(app.vcs.buildMetadataPointer(res.commit));
                const unhideRes = await app.jobQueue.unhideAfterRollback(res.commit);
                app.syncStatus();
                const unhideNote = unhideRes?.unhiddenCount > 0 ? `, đã khôi phục hiển thị nguyên văn ${unhideRes.unhiddenCount} tầng` : '';
                showToast(`Đã quay lui về ${res.commit.commitId.slice(0, 12)} (mất ${res.elapsedMs.toFixed(1)}ms${unhideNote})`);
                renderReviewHistory(container);
            });
        });

        const exportReadyBox = histSec.querySelector('#wc-export-ready-box');
        const renderExportReadyBox = () => {
            if (!exportReadyBox) return;
            if (!lastExportArtifact) {
                exportReadyBox.hidden = true;
                exportReadyBox.innerHTML = '';
                return;
            }
            const art = lastExportArtifact;
            const shareable = canShareFile(art.blob, art.filename);
            const allowDataUrl = art.byteLength <= 8 * 1024 * 1024;
            exportReadyBox.hidden = false;
            exportReadyBox.className = 'wc-banner wc-row';
            exportReadyBox.style.justifyContent = 'space-between';
            exportReadyBox.innerHTML = `
                <div class="wc-grow" style="font-size:13px;">
                    <strong>Đã đóng gói xong: ${esc(art.filename)}</strong>
                    <div class="wc-muted" style="font-size:12px;margin-top:2px;">
                        Kích thước thực ${esc(formatBytes(art.byteLength))} · Tổng ${art.fileCount} file (Wiki ${art.wikiCount} / nguyên văn ${art.rawCount}). Nếu trên điện thoại tải thẳng ra 0B, hãy bấm "Chia sẻ hệ thống" hoặc "Tải tương thích" bên phải.
                    </div>
                </div>
                <div class="wc-row" style="flex-shrink:0;">
                    <a class="wc-btn wc-btn-sm" href="${esc(art.url)}" download="${esc(art.filename)}" rel="noopener" style="text-decoration:none;">Tải lại</a>
                    ${shareable ? '<button type="button" class="wc-btn wc-btn-sm wc-btn-primary" id="wc-export-share">Chia sẻ hệ thống</button>' : ''}
                    ${allowDataUrl ? '<button type="button" class="wc-btn wc-btn-sm" id="wc-export-dataurl">Tải tương thích (chống 0B)</button>' : ''}
                </div>
            `;
            exportReadyBox.querySelector('#wc-export-share')?.addEventListener('click', async () => {
                try {
                    const file = new File([art.blob], art.filename, { type: 'application/zip' });
                    await navigator.share({ files: [file], title: art.filename });
                } catch (err) {
                    if (err?.name !== 'AbortError') {
                        showToast(`Chia sẻ hệ thống thất bại: ${err?.message || err}`, 'danger');
                    }
                }
            });
            exportReadyBox.querySelector('#wc-export-dataurl')?.addEventListener('click', async (ev) => {
                const btn = ev.currentTarget;
                btn.disabled = true;
                const oldText = btn.textContent;
                btn.textContent = 'Đang chuyển đổi…';
                try {
                    await triggerDataUrlDownload(art.blob, art.filename);
                    showToast(`Đã kích hoạt tải xuống qua chế độ tương thích (${formatBytes(art.byteLength)})`);
                } catch (err) {
                    showToast(`Tải tương thích thất bại: ${err?.message || err}`, 'danger');
                } finally {
                    btn.disabled = false;
                    btn.textContent = oldText;
                }
            });
        };
        renderExportReadyBox();

        const runZipExport = async ({ includeRaw = true, triggerBtn }) => {
            if (triggerBtn) triggerBtn.disabled = true;
            const prevLabel = triggerBtn ? triggerBtn.textContent : '';
            if (triggerBtn) triggerBtn.textContent = 'Đang đóng gói…';
            try {
                const packed = await exportObsidianZipWithMeta(app.vcs, app.vaultManager, { includeRaw });
                const charName = (app.getCharacterInfo().characterName || 'vault').replace(/[\\/:*?"<>|]/g, '-');
                const suffix = includeRaw ? 'vault' : 'wiki-only';
                const filename = `${charName}-F${packed.compiledThrough}-${suffix}.zip`;
                const blob = new Blob([packed.bytes], { type: 'application/zip' });
                if (blob.size !== packed.byteLength || blob.size < 22) {
                    throw new Error(`Kích thước Blob tạo ra bất thường (${blob.size} B)`);
                }
                const url = triggerDownload(blob, filename);
                lastExportArtifact = {
                    filename,
                    blob,
                    url,
                    byteLength: packed.byteLength,
                    fileCount: packed.fileCount,
                    wikiCount: packed.wikiCount,
                    rawCount: packed.rawCount
                };
                renderExportReadyBox();
                showToast(`Đã đóng gói ${formatBytes(packed.byteLength)} (${packed.fileCount} file)`);
            } catch (err) {
                showToast(`Xuất thất bại: ${err.message}`, 'danger');
            } finally {
                if (triggerBtn) {
                    triggerBtn.disabled = false;
                    triggerBtn.textContent = prevLabel;
                }
            }
        };

        histSec.querySelector('#wc-export-zip').addEventListener('click', (e) => {
            runZipExport({ includeRaw: true, triggerBtn: e.currentTarget });
        });
        histSec.querySelector('#wc-export-wiki-only').addEventListener('click', (e) => {
            runZipExport({ includeRaw: false, triggerBtn: e.currentTarget });
        });
        const zipInput = histSec.querySelector('#wc-zip-file');
        histSec.querySelector('#wc-import-zip').addEventListener('click', () => zipInput.click());
        zipInput.addEventListener('change', async () => {
            const file = zipInput.files?.[0];
            zipInput.value = '';
            if (!file) return;
            try {
                const buf = new Uint8Array(await file.arrayBuffer());
                const preview = await previewObsidianZipImport(buf, app.vcs, { preserveExistingRaw: 'auto' });
                const totalIncoming = preview.incomingWikiCount + preview.incomingRawCount;
                if (totalIncoming === 0) {
                    showToast('Không phát hiện thư mục wiki/ hoặc raw/ trong ZIP này, đã hủy nhập', 'danger');
                    return;
                }
                const lines = [
                    `Xác nhận nhập "${file.name}"?`,
                    `Xem trước thay đổi: thêm +${preview.diff.added.length} / sửa ~${preview.diff.modified.length} / xóa -${preview.diff.removed.length}`
                ];
                if (preview.preservedRawCount > 0) {
                    lines.push(`Đã nhận diện là gói xuất chỉ có Wiki, tự giữ lại ${preview.preservedRawCount} bản nguyên văn hội thoại raw/ trong kho hiện tại (không mất nguồn gốc truy vết).`);
                }
                if (preview.diff.removed.length > 0) {
                    const sampleRemoved = preview.diff.removed.slice(0, 6).join('\n  - ');
                    lines.push(`Các file sẽ bị gỡ bỏ (${preview.diff.removed.length} file):\n  - ${sampleRemoved}${preview.diff.removed.length > 6 ? '\n  - …' : ''}`);
                }
                if (!window.confirm(lines.join('\n\n'))) return;

                const res = await importObsidianZip(buf, app.vcs, app.vaultManager, { preserveExistingRaw: 'auto' });
                await app.persistMetadataPointer(app.vcs.buildMetadataPointer(res.commit));
                app.syncStatus();
                showToast(`Nhập thành công: +${res.diff.added.length} / ~${res.diff.modified.length} / -${res.diff.removed.length}${res.preservedRawCount ? ` (đã giữ lại ${res.preservedRawCount} bản raw)` : ''}`);
                renderReviewHistory(container);
            } catch (err) {
                showToast(`Nhập thất bại: ${err.message}`, 'danger');
            }
        });

        histSec.querySelector('#wc-export-cfg').addEventListener('click', () => {
            const text = app.settingsStore.exportSanitizedConfig();
            triggerDownload(new Blob([text], { type: 'application/json' }), 'st-wikicore-config-sanitized.json');
            showToast('Đã xuất cấu hình ẩn danh (không chứa bất kỳ API Key nào)');
        });
        const cfgInput = histSec.querySelector('#wc-cfg-file');
        histSec.querySelector('#wc-import-cfg').addEventListener('click', () => cfgInput.click());
        cfgInput.addEventListener('change', async () => {
            const file = cfgInput.files?.[0];
            if (!file) return;
            try {
                await app.settingsStore.importSanitizedConfig(await file.text());
                app.syncStatus();
                showToast('Đã nhập cấu hình ẩn danh');
                renderReviewHistory(container);
            } catch (err) {
                showToast(`Nhập cấu hình thất bại: ${err.message}`);
            }
        });

        container.appendChild(histSec);
    };
}
