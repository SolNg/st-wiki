// Tab 5: ngân sách tiêm và kính soi thời gian thực (chế độ GM/POV, cửa sổ bậc thang và thanh trượt ngân sách, trọng số truy xuất, mô phỏng truy xuất 10ms và chi tiết lượt trước)

import { DEFAULT_TIER_BUDGETS } from '../read-path/view-renderer.js';
import { showToast } from './workspace-dialog.js';

function esc(s) {
    return String(s ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

export function createInjectionTab(app) {
    let simQuery = '';
    let activeInspect = null;

    return async function renderInjection(container) {
        const settings = app.settingsStore.get();
        const inj = settings.injection;
        const viewInspect = activeInspect || app.readPipeline.lastInspection;

        container.innerHTML = '';

        // 1. Chế độ bí mật và nhận thức + ngân sách cửa sổ nguyên văn kiểu bậc thang
        const modeSec = document.createElement('section');
        modeSec.className = 'wc-section';
        modeSec.innerHTML = `
            <div class="wc-section-head">
                <h3 class="wc-section-title">Chế độ bí mật và ranh giới nhận thức</h3>
            </div>
            <div class="wc-segmented" role="group" aria-label="Chế độ tiêm bí mật">
                <button type="button" class="wc-seg-btn" data-smode="gm" aria-pressed="${inj.secretMode === 'gm'}">Chế độ phục bút GM (tiêm bí mật kèm cảnh báo mạnh cấm tiết lộ)</button>
                <button type="button" class="wc-seg-btn" data-smode="pov" aria-pressed="${inj.secretMode === 'pov'}">Chế độ POV nhân vật nghiêm ngặt (bóc vật lý bí mật)</button>
            </div>
            <label class="wc-check-row">
                <input type="checkbox" id="wc-takeover-win" ${inj.takeoverWindow ? 'checked' : ''} />
                <span>Tiếp quản cắt cửa sổ nguyên văn kiểu bậc thang (trong cùng lô ghim cố định windowStart, bảo vệ Prompt Cache)</span>
            </label>
            <div class="wc-grid-2">
                <label class="wc-field">
                    <span class="wc-label"><span>Số tầng đệm chồng lấn overlap</span><span class="wc-label-value" id="wc-val-overlap">${inj.overlap} tầng</span></span>
                    <input class="wc-range" type="range" id="wc-rng-overlap" min="0" max="12" step="1" value="${inj.overlap}" />
                </label>
                <label class="wc-field">
                    <span class="wc-label"><span>Trần cứng cửa sổ nguyên văn historyCap</span><span class="wc-label-value" id="wc-val-hcap">${inj.historyCap} tok</span></span>
                    <input class="wc-range" type="range" id="wc-rng-hcap" min="4000" max="60000" step="1000" value="${inj.historyCap}" />
                </label>
                <label class="wc-field">
                    <span class="wc-label"><span>Ngân sách ảnh chụp thường trú (canon+state)</span><span class="wc-label-value" id="wc-val-pinned">${inj.pinnedBudget} tok</span></span>
                    <input class="wc-range" type="range" id="wc-rng-pinned" min="800" max="12000" step="200" value="${inj.pinnedBudget}" />
                </label>
                <label class="wc-field">
                    <span class="wc-label"><span>Tổng ngân sách gọi lại động recallBudget</span><span class="wc-label-value" id="wc-val-recall">${inj.recallBudget} tok</span></span>
                    <input class="wc-range" type="range" id="wc-rng-recall" min="1000" max="24000" step="200" value="${inj.recallBudget}" />
                </label>
                <label class="wc-field">
                    <span class="wc-label"><span>Số trang gọi lại động topK</span><span class="wc-label-value" id="wc-val-topk">${inj.topK} trang</span></span>
                    <input class="wc-range" type="range" id="wc-rng-topk" min="1" max="12" step="1" value="${inj.topK}" />
                </label>
                <label class="wc-field">
                    <span class="wc-label"><span>Độ sâu tiêm depth</span><span class="wc-label-value" id="wc-val-depth">depth ${inj.depth}</span></span>
                    <input class="wc-range" type="range" id="wc-rng-depth" min="0" max="10" step="1" value="${inj.depth}" />
                </label>
            </div>
            <div class="wc-muted" style="margin-top:8px;line-height:1.7;">
                Giải thích thuật ngữ:<br />
                · Đệm chồng lấn: tầng đã biên soạn vẫn kèm thêm nguyên văn vài tầng cuối, để khỏi bị cắt giữa chừng câu chuyện.<br />
                · Trần cứng cửa sổ nguyên văn: nguyên văn gần nhất giữ tối đa bao nhiêu token, vượt thì cắt từng đoạn từ phía trước.<br />
                · Ngân sách ảnh chụp thường trú: phần thiết lập thế giới quan + cảnh hiện tại được kèm theo mỗi lượt, lớn tối đa bao nhiêu.<br />
                · Tổng ngân sách gọi lại động: ký ức tìm lại theo chủ đề mỗi lượt, tổng cộng lớn tối đa bao nhiêu.<br />
                · Số trang gọi lại động: mỗi lượt kèm vào tối đa mấy trang mục từ.<br />
                · Độ sâu tiêm: gói ký ức này chèn ở vị trí thứ mấy đếm ngược lên trong hội thoại, 0 là sát tin nhắn mới nhất.
            </div>
        `;

        modeSec.querySelectorAll('[data-smode]').forEach((b) => {
            b.addEventListener('click', async () => {
                await app.settingsStore.setPath('injection.secretMode', b.dataset.smode);
                renderInjection(container);
            });
        });
        modeSec.querySelector('#wc-takeover-win').addEventListener('change', (e) => {
            app.settingsStore.setPath('injection.takeoverWindow', e.target.checked);
        });

        const bindRange = (rngId, valId, path, suffix, isFloat = false) => {
            const el = modeSec.querySelector(rngId);
            const valEl = modeSec.querySelector(valId);
            el.addEventListener('input', () => {
                valEl.textContent = `${el.value}${suffix}`;
            });
            el.addEventListener('change', async () => {
                await app.settingsStore.setPath(path, isFloat ? parseFloat(el.value) : Number(el.value));
            });
        };
        // 0. Preset một chạm (áp đại khái trước, rồi dùng các thanh trượt bên dưới tinh chỉnh)
        const presetSec = document.createElement('section');
        presetSec.className = 'wc-section';
        presetSec.innerHTML = `
            <div class="wc-section-head">
                <h3 class="wc-section-title">Preset một chạm (chưa rõ các thuật ngữ bên dưới thì dùng cái này trước)</h3>
            </div>
            <div class="wc-row">
                <button type="button" class="wc-btn" data-inj-preset="eco">Tiết kiệm token</button>
                <button type="button" class="wc-btn" data-inj-preset="balanced">Cân bằng (mặc định)</button>
                <button type="button" class="wc-btn" data-inj-preset="detail">Ưu tiên chi tiết</button>
            </div>
            <div class="wc-muted" style="margin-top:6px;">Tiết kiệm token: mỗi lượt kèm ít ký ức nhất, rẻ nhất nhưng dễ quên chuyện hơn. Cân bằng: cài đặt xuất xưởng. Ưu tiên chi tiết: kèm nhiều ký ức nhất, đầy đủ nhất, hợp nhất với cốt truyện dài, đổi lại mỗi lượt đắt hơn.</div>
        `;
        const INJ_PRESETS = {
            eco: { pinnedBudget: 2000, recallBudget: 2000, topK: 3, historyCap: 16000, overlap: 2, maxFactsPerCharacter: 5 },
            balanced: { pinnedBudget: 3500, recallBudget: 4000, topK: 4, historyCap: 28000, overlap: 4, maxFactsPerCharacter: 8 },
            detail: { pinnedBudget: 6000, recallBudget: 10000, topK: 8, historyCap: 45000, overlap: 6, maxFactsPerCharacter: 14 }
        };
        presetSec.querySelectorAll('[data-inj-preset]').forEach((b) => {
            b.addEventListener('click', async () => {
                const cfg = INJ_PRESETS[b.dataset.injPreset];
                await app.settingsStore.update((draft) => {
                    Object.assign(draft.injection, cfg);
                    return draft;
                });
                showToast(`Đã áp dụng preset: ${b.textContent}`);
                renderInjection(container);
            });
        });
        container.appendChild(presetSec);

        bindRange('#wc-rng-overlap', '#wc-val-overlap', 'injection.overlap', ' tầng');
        bindRange('#wc-rng-hcap', '#wc-val-hcap', 'injection.historyCap', ' tok');
        bindRange('#wc-rng-pinned', '#wc-val-pinned', 'injection.pinnedBudget', ' tok');
        bindRange('#wc-rng-recall', '#wc-val-recall', 'injection.recallBudget', ' tok');
        bindRange('#wc-rng-topk', '#wc-val-topk', 'injection.topK', ' trang');
        bindRange('#wc-rng-depth', '#wc-val-depth', 'injection.depth', '');
        container.appendChild(modeSec);

        // 1.5 Ngân sách phân cấp ba bậc theo độ quan trọng nhân vật (có thể chỉ định từng nhân vật là cốt lõi/chủ yếu/phụ trong [Kho tri thức Wiki])
        const tiers = inj.characterTiers || DEFAULT_TIER_BUDGETS;
        const tierList = [
            { key: 'core', title: 'Nhân vật cốt lõi (nhân vật chính / nữ chính)', data: { ...DEFAULT_TIER_BUDGETS.core, ...(tiers.core || {}) } },
            { key: 'major', title: 'Nhân vật chủ yếu (vai phụ quan trọng thường trực, mặc định)', data: { ...DEFAULT_TIER_BUDGETS.major, ...(tiers.major || {}) } },
            { key: 'minor', title: 'Vai phụ (tần suất thấp / nhân vật hỗ trợ)', data: { ...DEFAULT_TIER_BUDGETS.minor, ...(tiers.minor || {}) } }
        ];
        const tierSec = document.createElement('section');
        tierSec.className = 'wc-section';
        tierSec.innerHTML = `
            <div class="wc-section-head">
                <h3 class="wc-section-title">Ngân sách phân cấp nhân vật (then chốt ngân sách cao · không then chốt ngân sách thấp)</h3>
                <button type="button" class="wc-btn wc-btn-sm" id="wc-reset-tiers">Khôi phục phân cấp mặc định</button>
            </div>
            <div class="wc-muted">Trong form thẻ ở [Kho tri thức Wiki] có thể chuyển cấp "cốt lõi / chủ yếu / phụ" cho từng nhân vật; khi gửi tin sẽ theo giới hạn này chọn lọc các sự thật liên quan nhất gửi cho model chính (không cắt bớt hay tách sự thật lịch sử trong trang nhân vật).</div>
            <div class="wc-list">
                ${tierList.map((t) => `
                    <div class="wc-section-block" style="border-top:none;padding:10px 0;">
                        <div style="font-weight:600;font-size:14px;margin-bottom:6px;">${esc(t.title)}</div>
                        <div class="wc-grid-2">
                            <label class="wc-field">
                                <span class="wc-label">Giới hạn tiêm mỗi trang (Token)</span>
                                <input class="wc-input" type="number" min="200" max="16000" step="100" data-tier="${t.key}" data-field="tokenBudget" value="${t.data.tokenBudget}" />
                            </label>
                            <label class="wc-field">
                                <span class="wc-label">Số sự thật chọn lọc để tiêm (mục)</span>
                                <input class="wc-input" type="number" min="1" max="50" step="1" data-tier="${t.key}" data-field="maxFacts" value="${t.data.maxFacts}" />
                            </label>
                        </div>
                    </div>
                `).join('')}
            </div>
        `;
        tierSec.querySelectorAll('input[data-tier]').forEach((inp) => {
            inp.addEventListener('change', async () => {
                const tk = inp.dataset.tier;
                const fld = inp.dataset.field;
                const val = Math.max(1, Number(inp.value) || 1);
                await app.settingsStore.update((draft) => {
                    if (!draft.injection.characterTiers) {
                        draft.injection.characterTiers = structuredClone(DEFAULT_TIER_BUDGETS);
                    }
                    if (!draft.injection.characterTiers[tk]) {
                        draft.injection.characterTiers[tk] = { ...DEFAULT_TIER_BUDGETS[tk] };
                    }
                    draft.injection.characterTiers[tk][fld] = val;
                    return draft;
                });
                showToast('Đã lưu ngân sách phân cấp nhân vật', 'ok');
            });
        });
        tierSec.querySelector('#wc-reset-tiers').addEventListener('click', async () => {
            await app.settingsStore.setPath('injection.characterTiers', structuredClone(DEFAULT_TIER_BUDGETS));
            showToast('Đã khôi phục ngân sách phân cấp nhân vật mặc định');
            renderInjection(container);
        });
        container.appendChild(tierSec);

        // 2. Trọng số truy xuất và chỉ thị meta bao gói
        const weightSec = document.createElement('section');
        weightSec.className = 'wc-section';
        weightSec.innerHTML = `
            <div class="wc-section-head">
                <h3 class="wc-section-title">Trọng số truy xuất và chỉ thị bao gói</h3>
            </div>
            <div class="wc-muted" style="margin-bottom:8px;">Trọng số BM25: khi tìm ký ức theo từ khóa, độ khớp từ khóa chiếm tỉ trọng bao nhiêu. Một bước đồ thị liên kết đôi: khi nhắc tới ai đó, mức độ kéo theo luôn người/địa điểm liên quan trực tiếp tới họ. Giới hạn sự thật mỗi trang nhân vật: nhân vật chưa được phân cấp riêng thì một trang kèm tối đa mấy sự thật (nhân vật đã phân cấp theo phân cấp ở trên).</div>
            <div class="wc-grid-3">
                <label class="wc-field">
                    <span class="wc-label"><span>Trọng số BM25</span><span class="wc-label-value" id="wc-val-bm25">${inj.bm25Weight}</span></span>
                    <input class="wc-range" type="range" id="wc-rng-bm25" min="0" max="2" step="0.1" value="${inj.bm25Weight}" />
                </label>
                <label class="wc-field">
                    <span class="wc-label"><span>Cộng điểm một bước đồ thị liên kết đôi</span><span class="wc-label-value" id="wc-val-gboost">${inj.graphNeighborBoost}</span></span>
                    <input class="wc-range" type="range" id="wc-rng-gboost" min="0" max="0.6" step="0.05" value="${inj.graphNeighborBoost}" />
                </label>
                <label class="wc-field">
                    <span class="wc-label"><span>Giới hạn sự thật mỗi trang nhân vật</span><span class="wc-label-value" id="wc-val-maxfacts">${inj.maxFactsPerCharacter} mục</span></span>
                    <input class="wc-range" type="range" id="wc-rng-maxfacts" min="2" max="20" step="1" value="${inj.maxFactsPerCharacter}" />
                </label>
            </div>
            <div class="wc-grid-2">
                <label class="wc-field">
                    <span class="wc-label">Tên thẻ bao XML</span>
                    <input class="wc-input" id="wc-wrap-tag" value="${esc(inj.wrapperTag)}" />
                </label>
                <label class="wc-field">
                    <span class="wc-label">Chỉ thị meta chống nhắc lại (đoạn giải thích đặt ở đầu hồ sơ ký ức khi tiêm)</span>
                    <textarea class="wc-textarea" id="wc-wrap-inst" rows="5">${esc(inj.wrapperInstruction)}</textarea>
                </label>
            </div>
        `;
        const bindWRange = (rngId, valId, path, suffix, isFloat = true) => {
            const el = weightSec.querySelector(rngId);
            const valEl = weightSec.querySelector(valId);
            el.addEventListener('input', () => { valEl.textContent = `${el.value}${suffix}`; });
            el.addEventListener('change', async () => {
                await app.settingsStore.setPath(path, isFloat ? parseFloat(el.value) : Number(el.value));
            });
        };
        bindWRange('#wc-rng-bm25', '#wc-val-bm25', 'injection.bm25Weight', '');
        bindWRange('#wc-rng-gboost', '#wc-val-gboost', 'injection.graphNeighborBoost', '');
        bindWRange('#wc-rng-maxfacts', '#wc-val-maxfacts', 'injection.maxFactsPerCharacter', ' mục', false);
        weightSec.querySelector('#wc-wrap-tag').addEventListener('change', (e) => app.settingsStore.setPath('injection.wrapperTag', e.target.value.trim() || 'memory_archive'));
        weightSec.querySelector('#wc-wrap-inst').addEventListener('change', (e) => app.settingsStore.setPath('injection.wrapperInstruction', e.target.value));
        container.appendChild(weightSec);

        // 3. Kính soi tiêm thời gian thực (mô phỏng truy xuất 10ms / xem lần tiêm thật của lượt trước)
        const inspectSec = document.createElement('section');
        inspectSec.className = 'wc-section';
        inspectSec.innerHTML = `
            <div class="wc-section-head">
                <h3 class="wc-section-title">Kính soi tiêm thời gian thực</h3>
                ${viewInspect ? `<span class="wc-tag wc-tag-ok">Mất ${viewInspect.elapsedMs.toFixed(2)}ms · Tổng tiêm ${viewInspect.totalInjectionTokens} tok</span>` : ''}
            </div>
            <div class="wc-row">
                <input class="wc-input wc-grow" id="wc-sim-query" placeholder="Nhập câu thoại thử bất kỳ (vd. Lâm sư tỷ, ngọc bội Tàn Nguyệt còn ở Tàng Kinh Các không?)" value="${esc(simQuery)}" />
                <button type="button" class="wc-btn wc-btn-primary" id="wc-sim-run-btn">Mô phỏng truy xuất</button>
                <button type="button" class="wc-btn" id="wc-last-real-btn">Lần tiêm thật lượt trước</button>
            </div>
            ${viewInspect ? `
                <div class="wc-metrics-bar">
                    <div class="wc-metric">
                        <span class="wc-metric-label">Điểm đầu cửa sổ bậc thang</span>
                        <span class="wc-metric-val">F${viewInspect.windowInfo.windowStart}–F${viewInspect.windowInfo.windowEnd}</span>
                    </div>
                    <div class="wc-metric">
                        <span class="wc-metric-label">Ảnh chụp thường trú</span>
                        <span class="wc-metric-val">${viewInspect.pinnedTokens} tok</span>
                    </div>
                    <div class="wc-metric">
                        <span class="wc-metric-label">Gọi lại động</span>
                        <span class="wc-metric-val">${viewInspect.recallTokens} tok</span>
                    </div>
                    <div class="wc-metric">
                        <span class="wc-metric-label">Ước lượng tổng ngữ cảnh</span>
                        <span class="wc-metric-val">${viewInspect.estimatedContextTokens} tok</span>
                    </div>
                </div>
                <div class="wc-table-wrap" tabindex="0" role="region" aria-label="Danh sách trang trúng">
                    <table class="wc-table">
                        <thead>
                            <tr>
                                <th>Mục từ trúng</th>
                                <th>Phân loại</th>
                                <th>Lý do trúng</th>
                                <th>Token</th>
                            </tr>
                        </thead>
                        <tbody>
                            ${viewInspect.hits.map((h) => `
                                <tr>
                                    <td data-label="Mục từ trúng" style="font-weight:600;">${esc(h.title)}${h.charTierLabel ? ` <span class="wc-tag">${esc(h.charTierLabel)}</span>` : ''}</td>
                                    <td data-label="Phân loại">${esc(h.category)}</td>
                                    <td data-label="Lý do trúng">${esc((h.reasons || []).join(' + '))}</td>
                                    <td data-label="Token" class="wc-mono">${h.tokens}${h.charTokenBudget ? ` / ${h.charTokenBudget}` : ''}</td>
                                </tr>
                            `).join('') || '<tr><td colspan="4" class="wc-muted">Không có mục từ gọi lại động</td></tr>'}
                        </tbody>
                    </table>
                </div>
                <div class="wc-field">
                    <span class="wc-label">Xem trước văn bản tiêm đã lắp ghép cuối cùng (chế độ ${esc(viewInspect.secretMode.toUpperCase())} · depth ${viewInspect.depth})</span>
                    <div class="wc-log-box" style="max-height:260px;">${esc(viewInspect.finalPromptPreview || '(trống)')}</div>
                </div>
            ` : '<div class="wc-muted">Nhập câu thoại thử rồi bấm "Mô phỏng truy xuất" để xem ngay trong vài mili giây lý do trúng và văn bản tiêm cuối cùng.</div>'}
        `;

        inspectSec.querySelector('#wc-sim-run-btn').addEventListener('click', async () => {
            simQuery = inspectSec.querySelector('#wc-sim-query').value;
            const res = await app.readPipeline.retrieveAndAssemble({
                queryText: simQuery,
                allMessages: app.getMessages()
            });
            activeInspect = res.inspection;
            renderInjection(container);
        });
        inspectSec.querySelector('#wc-last-real-btn').addEventListener('click', () => {
            if (!app.readPipeline.lastInspection) {
                showToast('Chưa bắt được lần gửi thật nào, có thể bấm mô phỏng truy xuất trước');
                return;
            }
            activeInspect = app.readPipeline.lastInspection;
            renderInjection(container);
        });

        container.appendChild(inspectSec);
    };
}
