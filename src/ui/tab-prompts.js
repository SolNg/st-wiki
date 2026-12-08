// Tab 4: Prompt và quy tắc ràng buộc (một chạm điền preset thể loại, ràng buộc biên soạn tự định nghĩa, trình sửa Prompt theo giai đoạn + rào JSON Schema chỉ-đọc, danh sách đen và bảng ánh xạ tên chính bắt buộc)

import { DEFAULT_PROMPTS, DEFAULT_STRIP_TAGS, EXTRACT_DETAIL_PRESETS, GENRE_PRESETS, LOCKED_EXTRACTION_SCHEMA, resolveExtractDetailPreset } from '../config/defaults.js';
import { showToast } from './workspace-dialog.js';

function esc(s) {
    return String(s ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

const TEMPLATE_META = [
    { id: 'extract', label: '① Trích xuất sự kiện và thay đổi', vars: '{{custom_rules}}, {{entity_index}}, {{batch_id}}, {{raw_batch}}' },
    { id: 'polish', label: '② Trau chuốt tiểu mục trạng thái (chưa dùng · dự phòng)', vars: '{{custom_rules}}, {{entity_name}}, {{facts_to_fold}}' },
    { id: 'arc', label: '③ Chắt lọc lưu trữ trọn quyển (kích hoạt bằng "Kết quyển lưu trữ" ở trang chạy)', vars: '{{custom_rules}}, {{arc_range}}, {{episodes_text}}' }
];

export function createPromptsTab(app) {
    let activeTpl = 'extract';

    return async function renderPrompts(container) {
        const settings = app.settingsStore.get();
        const p = settings.prompts;

        container.innerHTML = '';

        // 1. Preset thể loại và ràng buộc biên soạn toàn cục tự định nghĩa
        const rulesSec = document.createElement('section');
        rulesSec.className = 'wc-section';
        rulesSec.innerHTML = `
            <div class="wc-section-head">
                <h3 class="wc-section-title">Preset thể loại và ràng buộc biên soạn toàn cục tự định nghĩa</h3>
                <div class="wc-row">
                    <select class="wc-select" id="wc-genre-select" style="width:auto;min-width:200px;">
                        ${Object.values(GENRE_PRESETS).map((g) => `<option value="${g.id}" ${p.genrePreset === g.id ? 'selected' : ''}>${esc(g.label)}</option>`).join('')}
                    </select>
                    <button type="button" class="wc-btn wc-btn-sm" id="wc-apply-genre">Một chạm điền preset</button>
                </div>
            </div>
            <label class="wc-field">
                <span class="wc-label">Kỷ luật biên soạn riêng cho ván này (ghép vào với độ ưu tiên cao ở mỗi lần trích xuất)</span>
                <textarea class="wc-textarea" id="wc-custom-rules" rows="5">${esc(p.customRules || '')}</textarea>
            </label>
            <div class="wc-row">
                <button type="button" class="wc-btn wc-btn-primary" id="wc-save-rules">Lưu ràng buộc tự định nghĩa</button>
            </div>
        `;
        rulesSec.querySelector('#wc-apply-genre').addEventListener('click', async () => {
            const presetId = rulesSec.querySelector('#wc-genre-select').value;
            const preset = GENRE_PRESETS[presetId];
            if (!preset) return;
            await app.settingsStore.update((draft) => {
                draft.prompts.genrePreset = presetId;
                draft.prompts.customRules = preset.customRules;
                return draft;
            });
            showToast(`Đã áp dụng preset: ${preset.label}`);
            renderPrompts(container);
        });
        rulesSec.querySelector('#wc-save-rules').addEventListener('click', async () => {
            const val = rulesSec.querySelector('#wc-custom-rules').value;
            await app.settingsStore.setPath('prompts.customRules', val);
            showToast('Đã lưu ràng buộc biên soạn tự định nghĩa');
        });
        container.appendChild(rulesSec);

        // 1.5 Preset độ chi tiết trích xuất (mức chi tiết do prompt quyết định: có sẵn ba mức, đồng thời vẫn giữ toàn quyền tự do với ràng buộc/mẫu tự định nghĩa bên dưới)
        const detailSec = document.createElement('section');
        detailSec.className = 'wc-section';
        detailSec.innerHTML = `
            <div class="wc-section-head">
                <h3 class="wc-section-title">Chế độ viết khi tổng hợp (Gọn / Đầy đủ)</h3>
            </div>
            <div class="wc-muted" style="margin-bottom:8px;">Áp dụng cho mọi bước tổng hợp: trích xuất lô, tổng hợp chân dung nhân vật và tóm tắt trọn quyển. Ký ức chèn vào chat không bị cắt theo token, nên muốn tiết kiệm token thì chọn Gọn. Muốn cá nhân hóa thêm: "Kỷ luật biên soạn riêng cho ván này" ở trên và các mẫu theo giai đoạn bên dưới vẫn sửa tự do được, sẽ có hiệu lực cùng mức đã chọn.</div>
            ${Object.values(EXTRACT_DETAIL_PRESETS).map((d) => `
                <label class="wc-row" style="align-items:flex-start;gap:8px;padding:6px 0;cursor:pointer;">
                    <input type="radio" name="wc-detail-preset" value="${d.id}" ${resolveExtractDetailPreset(settings).id === d.id ? 'checked' : ''} style="width:18px;height:18px;margin-top:2px;" />
                    <span><strong>${esc(d.label)}</strong><br /><span class="wc-muted">${esc(d.desc)}</span></span>
                </label>
            `).join('')}
        `;
        detailSec.querySelectorAll('[name="wc-detail-preset"]').forEach((radio) => {
            radio.addEventListener('change', async () => {
                await app.settingsStore.setPath('prompts.detailPreset', radio.value);
                showToast(`Đã chuyển chế độ viết: ${EXTRACT_DETAIL_PRESETS[radio.value]?.label || radio.value} (có hiệu lực từ lần tổng hợp tiếp theo)`);
            });
        });
        container.appendChild(detailSec);

        // 2. Trình sửa mẫu Prompt theo giai đoạn + rào giao thức JSON Schema chỉ-đọc ở dưới cùng
        const curTplMeta = TEMPLATE_META.find((t) => t.id === activeTpl) || TEMPLATE_META[0];
        const tplSec = document.createElement('section');
        tplSec.className = 'wc-section';
        tplSec.innerHTML = `
            <div class="wc-section-head">
                <h3 class="wc-section-title">Mẫu Prompt theo giai đoạn</h3>
                <button type="button" class="wc-btn wc-btn-sm" id="wc-reset-tpl">Khôi phục mẫu mặc định</button>
            </div>
            <div class="wc-segmented" role="group" aria-label="Chuyển giai đoạn Prompt">
                ${TEMPLATE_META.map((t) => `<button type="button" class="wc-seg-btn" data-tpl="${t.id}" aria-pressed="${activeTpl === t.id}">${t.label}</button>`).join('')}
            </div>
            <div class="wc-muted wc-mono">Biến khả dụng: ${esc(curTplMeta.vars)}</div>
            ${activeTpl === 'polish' ? '<div class="wc-muted" style="margin:4px 0;">Gợi ý: hiện chưa có luồng nào gọi mẫu này (chức năng dự phòng), sửa nó tạm thời không ảnh hưởng hiệu quả biên soạn.</div>' : ''}
            <textarea class="wc-textarea wc-textarea-mono" id="wc-tpl-editor" style="min-height:190px;">${esc(p.templates?.[activeTpl] || DEFAULT_PROMPTS[activeTpl])}</textarea>
            <div class="wc-row">
                <button type="button" class="wc-btn wc-btn-primary" id="wc-save-tpl">Lưu mẫu của giai đoạn hiện tại</button>
            </div>
            ${activeTpl === 'extract' ? `
                <div class="wc-field">
                    <span class="wc-label">Rào giao thức JSON Schema khóa ở tầng đáy (chỉ-đọc, bảo đảm bộ hợp nhất bằng code phân tích ổn định)</span>
                    <textarea class="wc-textarea wc-textarea-mono" readonly style="min-height:140px;opacity:0.78;">${esc(LOCKED_EXTRACTION_SCHEMA)}</textarea>
                </div>
            ` : ''}
        `;
        tplSec.querySelectorAll('[data-tpl]').forEach((b) => {
            b.addEventListener('click', () => {
                activeTpl = b.dataset.tpl;
                renderPrompts(container);
            });
        });
        tplSec.querySelector('#wc-save-tpl').addEventListener('click', async () => {
            const val = tplSec.querySelector('#wc-tpl-editor').value;
            await app.settingsStore.setPath(`prompts.templates.${activeTpl}`, val);
            showToast('Đã lưu mẫu');
        });
        tplSec.querySelector('#wc-reset-tpl').addEventListener('click', async () => {
            await app.settingsStore.setPath(`prompts.templates.${activeTpl}`, DEFAULT_PROMPTS[activeTpl]);
            showToast('Đã khôi phục mẫu mặc định');
            renderPrompts(container);
        });
        container.appendChild(tplSec);

        // 3. Lọc thẻ đóng tự định nghĩa (lọc chuỗi suy nghĩ, cập nhật biến trạng thái, tóm tắt nhỏ kèm theo preset…, tránh lọt vào model phụ và Wiki)
        const stripSec = document.createElement('section');
        stripSec.className = 'wc-section';
        const stripTags = Array.isArray(p.stripTags) ? p.stripTags : DEFAULT_STRIP_TAGS;
        stripSec.innerHTML = `
            <div class="wc-section-head">
                <h3 class="wc-section-title">Lọc thẻ đóng tự định nghĩa (tự bóc trước khi đưa vào model phụ)</h3>
                <button type="button" class="wc-btn wc-btn-sm" id="wc-reset-tags">Khôi phục thẻ mặc định</button>
            </div>
            <div class="wc-muted">Điền tên thẻ (vd. <span class="wc-mono">think_nya</span>, <span class="wc-mono">UpdateVariable</span>, <span class="wc-mono">comment</span>, hỗ trợ đại diện tiền tố như <span class="wc-mono">think*</span>), tự bóc các khối cặp đóng và thẻ tự đóng của nó.</div>
            <div class="wc-row">
                <div class="wc-chip-bar wc-grow">
                    ${stripTags.map((t, idx) => `
                        <span class="wc-tag wc-mono">&lt;${esc(t)}&gt; <button type="button" class="wc-btn-ghost" style="border:none;cursor:pointer;padding:0 3px;color:inherit;" data-del-tag="${idx}" aria-label="Gỡ thẻ ${esc(t)}">×</button></span>
                    `).join('') || '<span class="wc-muted">Không có thẻ lọc</span>'}
                </div>
                <input class="wc-input" id="wc-add-tag-input" placeholder="Tên thẻ (vd. think_nya)" style="max-width:190px;" />
                <button type="button" class="wc-btn wc-btn-sm wc-btn-primary" id="wc-add-tag-btn">Thêm thẻ lọc</button>
            </div>
        `;
        stripSec.querySelectorAll('[data-del-tag]').forEach((b) => {
            b.addEventListener('click', async () => {
                await app.settingsStore.update((draft) => {
                    const arr = Array.isArray(draft.prompts.stripTags) ? draft.prompts.stripTags : [...DEFAULT_STRIP_TAGS];
                    arr.splice(Number(b.dataset.delTag), 1);
                    draft.prompts.stripTags = arr;
                    return draft;
                });
                renderPrompts(container);
            });
        });
        stripSec.querySelector('#wc-add-tag-btn').addEventListener('click', async () => {
            const raw = stripSec.querySelector('#wc-add-tag-input').value.trim().replace(/^<\/?|\/?>$/g, '');
            if (!raw) return;
            await app.settingsStore.update((draft) => {
                const arr = Array.isArray(draft.prompts.stripTags) ? draft.prompts.stripTags : [...DEFAULT_STRIP_TAGS];
                if (!arr.includes(raw)) arr.push(raw);
                draft.prompts.stripTags = arr;
                return draft;
            });
            showToast(`Đã thêm thẻ lọc <${raw}>`, 'ok');
            renderPrompts(container);
        });
        stripSec.querySelector('#wc-reset-tags').addEventListener('click', async () => {
            await app.settingsStore.setPath('prompts.stripTags', [...DEFAULT_STRIP_TAGS]);
            showToast('Đã khôi phục thẻ lọc mặc định');
            renderPrompts(container);
        });
        container.appendChild(stripSec);

        // 4. Bảng can thiệp từ điển (danh sách đen + bảng ánh xạ tên chính bắt buộc, responsive bằng @container)
        const dictSec = document.createElement('section');
        dictSec.className = 'wc-section';
        const blacklist = p.blacklist || [];
        const aliases = p.canonicalAliases || [];

        dictSec.innerHTML = `
            <div class="wc-section-head">
                <h3 class="wc-section-title">Can thiệp từ điển: danh sách đen cấm lập trang và ánh xạ tên chính bắt buộc</h3>
            </div>
            <div class="wc-field">
                <span class="wc-label">Danh sách đen cấm lập trang</span>
                <div class="wc-row">
                    <div class="wc-chip-bar wc-grow">
                        ${blacklist.map((w, idx) => `
                            <span class="wc-tag">${esc(w)} <button type="button" class="wc-btn-ghost" style="border:none;cursor:pointer;padding:0 3px;color:inherit;" data-del-bl="${idx}" aria-label="Gỡ ${esc(w)}">×</button></span>
                        `).join('') || '<span class="wc-muted">Không có từ trong danh sách đen</span>'}
                    </div>
                    <input class="wc-input" id="wc-add-bl-input" placeholder="vd. Người qua đường Giáp" style="max-width:170px;" />
                    <button type="button" class="wc-btn wc-btn-sm" id="wc-add-bl-btn">Thêm vào danh sách đen</button>
                </div>
            </div>
            <div class="wc-field">
                <span class="wc-label">Bảng ánh xạ tên chính bắt buộc (biệt danh → tên chính)</span>
                <div class="wc-row">
                    <input class="wc-input wc-grow" id="wc-map-alias" placeholder="Biệt danh / tên thân mật (vd. Tuyết nhi)" />
                    <input class="wc-input wc-grow" id="wc-map-canonical" placeholder="Tên chính quy về (vd. Lâm Tuyết)" />
                    <button type="button" class="wc-btn wc-btn-sm wc-btn-primary" id="wc-add-map-btn">Thêm ánh xạ</button>
                </div>
                <div class="wc-table-wrap" tabindex="0" role="region" aria-label="Bảng ánh xạ tên chính bắt buộc">
                    <table class="wc-table">
                        <thead>
                            <tr>
                                <th>Biệt danh / danh xưng</th>
                                <th>Tên chính quy về</th>
                                <th>Thao tác</th>
                            </tr>
                        </thead>
                        <tbody>
                            ${aliases.map((row, idx) => `
                                <tr>
                                    <td data-label="Biệt danh">${esc(row.alias)}</td>
                                    <td data-label="Tên chính quy về" style="font-weight:600;">${esc(row.canonical)}</td>
                                    <td data-label="Thao tác"><button type="button" class="wc-btn wc-btn-sm wc-btn-danger" data-del-map="${idx}">Xóa</button></td>
                                </tr>
                            `).join('') || '<tr><td colspan="3" class="wc-muted">Chưa có mục ánh xạ bắt buộc nào</td></tr>'}
                        </tbody>
                    </table>
                </div>
            </div>
        `;

        dictSec.querySelectorAll('[data-del-bl]').forEach((b) => {
            b.addEventListener('click', async () => {
                await app.settingsStore.update((draft) => {
                    draft.prompts.blacklist.splice(Number(b.dataset.delBl), 1);
                    return draft;
                });
                renderPrompts(container);
            });
        });
        dictSec.querySelector('#wc-add-bl-btn').addEventListener('click', async () => {
            const val = dictSec.querySelector('#wc-add-bl-input').value.trim();
            if (!val) return;
            await app.settingsStore.update((draft) => {
                if (!draft.prompts.blacklist.includes(val)) draft.prompts.blacklist.push(val);
                return draft;
            });
            renderPrompts(container);
        });
        dictSec.querySelector('#wc-add-map-btn').addEventListener('click', async () => {
            const alias = dictSec.querySelector('#wc-map-alias').value.trim();
            const canonical = dictSec.querySelector('#wc-map-canonical').value.trim();
            if (!alias || !canonical) return;
            await app.settingsStore.update((draft) => {
                draft.prompts.canonicalAliases.push({ alias, canonical });
                return draft;
            });
            app.readPipeline.syncAliasMatcher();
            renderPrompts(container);
        });
        dictSec.querySelectorAll('[data-del-map]').forEach((b) => {
            b.addEventListener('click', async () => {
                await app.settingsStore.update((draft) => {
                    draft.prompts.canonicalAliases.splice(Number(b.dataset.delMap), 1);
                    return draft;
                });
                app.readPipeline.syncAliasMatcher();
                renderPrompts(container);
            });
        });

        container.appendChild(dictSec);
    };
}
