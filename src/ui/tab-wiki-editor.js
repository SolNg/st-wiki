// Tab 2: Trình biên tập kho tri thức Wiki (lọc phân loại, điểm truy xuất lai WASM, sửa hai chế độ form thẻ/mã nguồn, nhảy liên kết đôi, cửa sổ nổi tầng gốc, khóa mục/cả trang, đổi tên và gộp)

import {
    CHARACTER_STANDARD_SECTIONS,
    createCharacterTemplate,
    createGenericEntityTemplate,
    ensureSection,
    formatSectionBullets,
    isPageLocked,
    parsePageMarkdown,
    parseSectionBullets,
    serializePageMarkdown,
    setPageLocked,
    setSectionLocked
} from '../engine/markdown-ast.js';
import { normalizePageId } from '../engine/vault-manager.js';
import { sanitizeRpMessageForCompile } from '../write-path/extractor.js';
import { showToast } from './workspace-dialog.js';

const LOCK_SVG = `<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><rect x="3.5" y="7" width="9" height="6.5" rx="1.5"/><path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2"/></svg>`;
const UNLOCK_SVG = `<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><rect x="3.5" y="7" width="9" height="6.5" rx="1.5"/><path d="M5.5 7V5a2.5 2.5 0 0 1 4.6-1.3"/></svg>`;

const CATEGORIES = [
    { id: 'all', label: 'Tất cả' },
    { id: '_meta', label: 'Ảnh chụp toàn cục' },
    { id: 'character', label: 'Nhân vật' },
    { id: 'location', label: 'Địa điểm' },
    { id: 'faction', label: 'Thế lực' },
    { id: 'item', label: 'Vật phẩm' },
    { id: 'lore', label: 'Thiết lập' },
    { id: 'episode', label: 'Màn và quyển' },
    { id: 'raw', label: 'Tầng gốc' }
];

const CATEGORY_ORDER = {
    character: 1,
    _meta: 2,
    location: 3,
    faction: 4,
    item: 5,
    lore: 6,
    episode: 7,
    arc: 8
};

// Bóc đuôi truy vết gốc cite:raw/...#Fxxxx khỏi văn bản mục, đồng thời lấy số tầng để hiển thị dạng viên nang gọn
function parseDisplayBullet(rawLine) {
    let text = String(rawLine || '');
    let floorNum = null;
    const citeMatch = text.match(/\s*cite:[^\s#]+(?:#F(\d+))?/i);
    if (citeMatch) {
        if (citeMatch[1]) floorNum = Number(citeMatch[1]);
        text = text.replace(/\s*cite:[^\s#]+(?:#F\d+)?/gi, '').trim();
    }
    const prefixFloor = text.match(/^\[F(\d+)\]\s*/i);
    if (prefixFloor) {
        if (floorNum === null) floorNum = Number(prefixFloor[1]);
        text = text.slice(prefixFloor[0].length).trim();
    }
    // Tiện tay render [[tên thực thể]] thành văn bản sạch dễ đọc (ở chi tiết hoặc xem trước thì giữ liên kết đôi tương tác)
    const cleanText = text.replace(/\[\[([^\]|#]+)(?:#[^\]|]+)?(?:\|([^\]]+))?\]\]/g, (_m, t, d) => d || t);
    return { cleanText, floorNum, rawLine };
}

function esc(s) {
    return String(s ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

function renderPreviewHtml(markdown) {
    const body = String(markdown || '').replace(/^---[\s\S]*?---\s*/, '');
    const lines = body.split('\n');
    const out = [];
    let inList = false;

    const formatInline = (text) => {
        let html = esc(text);
        // [[target|display]] -> nút nhảy trong trang có thể bấm
        html = html.replace(/\[\[([^\]|#]+)(?:#[^\]|]+)?(?:\|([^\]]+))?\]\]/g, (_m, target, display) => {
            const label = display || target;
            return `<button type="button" class="wc-wikilink" data-jump-page="${esc(target.trim())}">${esc(label.trim())}</button>`;
        });
        // #F0540 hoặc [F540] -> nút mở cửa sổ nổi tầng gốc
        html = html.replace(/(?:cite:[^\s#]+)?#F(\d+)/gi, (_m, num) => {
            return `<button type="button" class="wc-floor-link" data-floor-num="${Number(num)}">#F${num}</button>`;
        });
        html = html.replace(/\[F(\d+)\]/gi, (_m, num) => {
            return `<button type="button" class="wc-floor-link" data-floor-num="${Number(num)}">[F${num}]</button>`;
        });
        return html;
    };

    for (const line of lines) {
        const t = line.trim();
        if (!t) {
            if (inList) {
                out.push('</ul>');
                inList = false;
            }
            continue;
        }
        if (/^##\s+/.test(t)) {
            if (inList) {
                out.push('</ul>');
                inList = false;
            }
            const cleanH = t.replace(/^##\s+/, '').replace(/<!--\s*locked\s*-->/i, '').trim();
            const isL = /<!--\s*locked\s*-->/i.test(t);
            out.push(`<h2>${esc(cleanH)}${isL ? ' <span class="wc-tag">Đã khóa</span>' : ''}</h2>`);
        } else if (/^###\s+/.test(t)) {
            if (inList) {
                out.push('</ul>');
                inList = false;
            }
            out.push(`<h3>${esc(t.replace(/^###\s+/, ''))}</h3>`);
        } else if (/^[-*]\s+/.test(t)) {
            if (!inList) {
                out.push('<ul>');
                inList = true;
            }
            out.push(`<li>${formatInline(t.replace(/^[-*]\s+/, ''))}</li>`);
        } else {
            if (inList) {
                out.push('</ul>');
                inList = false;
            }
            out.push(`<p>${formatInline(t)}</p>`);
        }
    }
    if (inList) out.push('</ul>');
    return out.join('\n') || '<p class="wc-muted">Chưa có nội dung chính</p>';
}

export function createWikiEditorTab(app) {
    let activeCategory = 'all';
    let searchQuery = '';
    let selectedRelPath = '';
    let editorMode = 'card'; // 'card' | 'source' | 'preview'
    let batchMode = false;
    const checkedPaths = new Set();
    const expandedSections = new Set();
    let floorDialog = null;
    let itemDialog = null;
    let floorShowRaw = false;

    function bindBackdropClose(dlg) {
        dlg.addEventListener('click', (e) => {
            if (e.target !== dlg) return;
            const r = dlg.getBoundingClientRect();
            if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) {
                dlg.close();
            }
        });
    }

    function openFloorPopover(floorNum) {
        const msgs = app.getMessages();
        const msg = msgs[floorNum - 1];
        if (!floorDialog) {
            floorDialog = document.createElement('dialog');
            floorDialog.className = 'wc-root wc-floor-popover';
            floorDialog.setAttribute('closedby', 'any');
            bindBackdropClose(floorDialog);
            document.body.appendChild(floorDialog);
        }
        const renderPop = () => {
            const rawText = msg ? (msg.mes || msg.content || '') : `Không tìm thấy nguyên văn tầng thứ ${floorNum} trong hội thoại hiện tại.`;
            const stripTags = app.settingsStore.get()?.prompts?.stripTags;
            const displayText = floorShowRaw
                ? rawText
                : (msg ? sanitizeRpMessageForCompile(rawText, { maxCharsPerFloor: 16000, stripTags }) : rawText);

            floorDialog.setAttribute('data-wc-theme', app.settingsStore.get().theme || 'auto');
            floorDialog.innerHTML = `
                <div class="wc-header">
                    <h3 class="wc-title">Tầng gốc #F${floorNum}${msg ? ` · ${esc(msg.name || (msg.is_user ? 'Nhân vật chính' : 'Nhân vật'))}` : ''}</h3>
                    <div class="wc-header-actions">
                        <button type="button" class="wc-btn wc-btn-sm" data-toggle-raw>${floorShowRaw ? 'Chỉ xem cốt truyện thuần' : 'Mã nguồn gốc'}</button>
                        <button type="button" class="wc-btn wc-btn-sm" data-close-pop>Đóng</button>
                    </div>
                </div>
                <div class="wc-panel-inner" style="overflow-y:auto;flex:1 1 auto;">
                    <div class="wc-preview-box" style="white-space:pre-wrap;">${esc(displayText || '(Nội dung sau khi làm sạch trống, có thể bấm góc trên phải để xem mã nguồn gốc)')}</div>
                </div>
            `;
            floorDialog.querySelector('[data-toggle-raw]').addEventListener('click', () => {
                floorShowRaw = !floorShowRaw;
                renderPop();
            });
            floorDialog.querySelector('[data-close-pop]').addEventListener('click', () => floorDialog.close());
        };
        renderPop();
        if (!floorDialog.open) floorDialog.showModal();
    }

    function openItemDetailModal({
        container,
        files,
        parsed,
        sec,
        bullets,
        idx,
        isFactLike,
        otherChars,
        onDone
    }) {
        if (!itemDialog) {
            itemDialog = document.createElement('dialog');
            itemDialog.className = 'wc-root wc-item-modal';
            itemDialog.setAttribute('closedby', 'any');
            bindBackdropClose(itemDialog);
            document.body.appendChild(itemDialog);
        }
        const fm = parsed.frontmatter;
        const rawLine = bullets[idx] || '';
        const info = parseDisplayBullet(rawLine);
        const citePartMatch = rawLine.match(/(\s*cite:[^\s#]+(?:#F\d+)?)/i);
        const preservedCite = citePartMatch ? citePartMatch[1] : '';

        itemDialog.setAttribute('data-wc-theme', app.settingsStore.get().theme || 'auto');
        itemDialog.innerHTML = `
            <div class="wc-header">
                <h3 class="wc-title">${esc(sec.heading)} · Chi tiết mục</h3>
                <div class="wc-header-actions">
                    ${info.floorNum ? `<button type="button" class="wc-btn wc-btn-sm" data-pop-floor="${info.floorNum}">Xem lời gốc F${info.floorNum}</button>` : ''}
                    <button type="button" class="wc-btn wc-btn-sm" data-close-item>Đóng</button>
                </div>
            </div>
            <div class="wc-panel-inner" style="overflow-y:auto;flex:1 1 auto;">
                <label class="wc-field">
                    <span class="wc-label">Nội dung mục (khi lưu tự giữ dấu truy vết gốc bên dưới)</span>
                    <textarea class="wc-textarea" id="wc-item-edit-box" rows="6">${esc(rawLine.replace(/\s*cite:[^\s#]+(?:#F\d+)?/gi, '').trim())}</textarea>
                </label>
                <div class="wc-row">
                    <button type="button" class="wc-btn wc-btn-primary" id="wc-item-save-btn">Lưu sửa đổi</button>
                    ${isFactLike ? '<button type="button" class="wc-btn" id="wc-item-nonfact-btn">Chuyển vào vùng phi sự thật</button>' : ''}
                    ${otherChars.length > 0 && fm.category === 'character' ? '<button type="button" class="wc-btn" id="wc-item-transfer-btn">Chuyển cho nhân vật khác</button>' : ''}
                    <button type="button" class="wc-btn wc-btn-danger" id="wc-item-del-btn">Xóa mục</button>
                </div>
            </div>
        `;

        itemDialog.querySelector('[data-close-item]').addEventListener('click', () => itemDialog.close());
        const popFloorBtn = itemDialog.querySelector('[data-pop-floor]');
        if (popFloorBtn) {
            popFloorBtn.addEventListener('click', () => openFloorPopover(Number(popFloorBtn.dataset.popFloor)));
        }

        itemDialog.querySelector('#wc-item-save-btn').addEventListener('click', async () => {
            const edited = itemDialog.querySelector('#wc-item-edit-box').value.trim();
            if (!edited) return;
            bullets[idx] = preservedCite && !/cite:/i.test(edited) ? `${edited}${preservedCite}` : edited;
            sec.content = formatSectionBullets(bullets);
            const nextFiles = { ...files, [selectedRelPath]: serializePageMarkdown(parsed) };
            await saveManualEdit(nextFiles, `Sửa mục: ${fm.title}##${sec.heading}`);
            itemDialog.close();
            showToast('Đã cập nhật mục', 'ok');
            onDone();
        });

        const nfBtn = itemDialog.querySelector('#wc-item-nonfact-btn');
        if (nfBtn) {
            nfBtn.addEventListener('click', async () => {
                const label = window.prompt('Đánh dấu loại phi sự thật (dream / rumor / lie / imagination):', 'dream') || 'dream';
                const [moved] = bullets.splice(idx, 1);
                sec.content = formatSectionBullets(bullets);
                const nfSec = ensureSection(parsed, 'Ghi chép phi sự thật');
                const nfItems = parseSectionBullets(nfSec.content);
                nfItems.push(`[${label.trim()}] ${moved}`);
                nfSec.content = formatSectionBullets(nfItems);
                const nextFiles = { ...files, [selectedRelPath]: serializePageMarkdown(parsed) };
                await saveManualEdit(nextFiles, `Chuyển vào vùng phi sự thật: ${fm.title}`);
                itemDialog.close();
                showToast('Đã chuyển vào vùng ghi chép phi sự thật', 'ok');
                onDone();
            });
        }

        const trBtn = itemDialog.querySelector('#wc-item-transfer-btn');
        if (trBtn) {
            trBtn.addEventListener('click', async () => {
                const names = otherChars.map((c) => c.name).join(' / ');
                const targetName = window.prompt(`Chuyển cho nhân vật nào? (có thể chọn: ${names})`, otherChars[0]?.name || '');
                if (!targetName) return;
                const target = otherChars.find((c) => c.name === targetName.trim());
                if (!target) {
                    showToast('Không tìm thấy mục từ của nhân vật đích', 'danger');
                    return;
                }
                const [moved] = bullets.splice(idx, 1);
                sec.content = formatSectionBullets(bullets);
                const targetPage = parsePageMarkdown(files[target.relPath]);
                const targetSec = ensureSection(targetPage, sec.heading);
                const tBullets = parseSectionBullets(targetSec.content);
                tBullets.push(moved);
                targetSec.content = formatSectionBullets(tBullets);
                const nextFiles = {
                    ...files,
                    [selectedRelPath]: serializePageMarkdown(parsed),
                    [target.relPath]: serializePageMarkdown(targetPage)
                };
                await saveManualEdit(nextFiles, `Chuyển mục: ${fm.title} -> ${target.name}`);
                itemDialog.close();
                showToast(`Đã chuyển cho ${target.name}`, 'ok');
                onDone();
            });
        }

        itemDialog.querySelector('#wc-item-del-btn').addEventListener('click', async () => {
            bullets.splice(idx, 1);
            sec.content = formatSectionBullets(bullets);
            const nextFiles = { ...files, [selectedRelPath]: serializePageMarkdown(parsed) };
            await saveManualEdit(nextFiles, `Xóa mục: ${fm.title}##${sec.heading}`);
            itemDialog.close();
            showToast('Đã xóa mục');
            onDone();
        });

        if (!itemDialog.open) itemDialog.showModal();
    }

    async function saveManualEdit(nextFiles, summary) {
        const head = await app.vcs.getHeadCommit();
        const commit = await app.vcs.createCommit({
            vaultId: head?.vaultId || `vault_${Date.now().toString(36)}`,
            parentId: head?.commitId || null,
            filesMap: nextFiles,
            floorRange: head?.floorRange || [0, 0],
            compiledThrough: head?.compiledThrough || 0,
            source: 'manual-edit',
            summary
        });
        await app.persistMetadataPointer(app.vcs.buildMetadataPointer(commit));
        app.syncStatus();
    }

    return async function renderWikiEditor(container, payload = null) {
        const head = await app.vcs.getHeadCommit();
        const files = head ? await app.vcs.readTreeFiles(head.tree) : {};
        const main = app.vaultManager.mainVault;

        // Nếu chỉ định pageId qua nhảy từ bên ngoài (như nhảy thẳng từ khám hoặc nhảy liên kết đôi)
        if (payload?.pageId) {
            const pageInfo = main?.getPage(payload.pageId);
            if (pageInfo?.found && files[pageInfo.rel_path]) {
                selectedRelPath = pageInfo.rel_path;
            }
        }

        // Lắp ráp các mục danh sách (hỗ trợ tìm kiếm và lọc phân loại)
        let listItems = [];
        if (activeCategory === 'raw') {
            listItems = Object.keys(files)
                .filter((p) => p.startsWith('raw/'))
                .sort()
                .map((relPath) => ({
                    relPath,
                    pageId: relPath,
                    title: relPath.replace(/^raw\//, ''),
                    category: 'raw',
                    summary: `${files[relPath].length} ký tự`,
                    scoreLabel: ''
                }));
            if (searchQuery.trim()) {
                const q = searchQuery.trim().toLowerCase();
                listItems = listItems.filter((i) => i.title.toLowerCase().includes(q) || files[i.relPath].toLowerCase().includes(q));
            }
        } else if (searchQuery.trim() && main) {
            const sr = main.search(searchQuery.trim(), 20, {});
            listItems = (sr.hits || [])
                .filter((h) => activeCategory === 'all' || (activeCategory === 'episode' ? (h.category === 'episode' || h.category === 'arc') : h.category === activeCategory))
                .map((h) => ({
                    relPath: h.rel_path,
                    pageId: h.page_id,
                    title: h.title,
                    category: h.category,
                    summary: h.summary,
                    scoreLabel: `BM25 ${h.bm25_score.toFixed(1)} · đồ thị ${h.graph_boost.toFixed(3)}`
                }));
        } else {
            const pages = main ? main.listPages() : [];
            listItems = pages
                .filter((p) => {
                    if (activeCategory === 'all') return true;
                    if (activeCategory === 'episode') return p.category === 'episode' || p.category === 'arc';
                    return p.category === activeCategory;
                })
                .sort((a, b) => {
                    const oa = CATEGORY_ORDER[a.category] ?? 9;
                    const ob = CATEGORY_ORDER[b.category] ?? 9;
                    if (oa !== ob) return oa - ob;
                    return a.title.localeCompare(b.title, 'zh-CN');
                })
                .map((p) => ({
                    relPath: p.rel_path,
                    pageId: p.page_id,
                    title: p.title,
                    category: p.category,
                    summary: p.summary,
                    scoreLabel: `Liên kết đến ${p.in_degree}`
                }));
        }

        if (!selectedRelPath || !(selectedRelPath in files)) {
            selectedRelPath = listItems[0]?.relPath || Object.keys(files).find((k) => k.startsWith('wiki/')) || '';
        }

        container.innerHTML = '';

        // Lọc phân loại ở đầu + tìm kiếm thời gian thực + tạo mục từ mới
        const topBar = document.createElement('div');
        topBar.className = 'wc-section';
        topBar.innerHTML = `
            <div class="wc-row">
                <input class="wc-input wc-grow" type="search" id="wc-wiki-search" placeholder="Truy xuất lai mục từ / biệt danh / từ khóa cốt truyện (nối thẳng wikicore.wasm)" value="${esc(searchQuery)}" />
                <button type="button" class="wc-btn wc-btn-primary" id="wc-new-page-btn">Tạo mục từ mới</button>
                <button type="button" class="wc-btn" id="wc-batch-mode-btn" aria-pressed="${batchMode}">${batchMode ? 'Thoát hàng loạt' : 'Quản lý hàng loạt'}</button>
                <button type="button" class="wc-btn" id="wc-synth-profiles-btn">Làm mới chân dung</button>
                <button type="button" class="wc-btn wc-btn-danger" id="wc-wipe-btn">Dọn sạch toàn bộ</button>
            </div>
            <div class="wc-chip-bar" role="group" aria-label="Lọc phân loại mục từ">
                ${CATEGORIES.map((c) => `<button type="button" class="wc-chip" data-cat="${c.id}" aria-pressed="${activeCategory === c.id}">${c.label}</button>`).join('')}
            </div>
        `;
        const searchInput = topBar.querySelector('#wc-wiki-search');
        searchInput.addEventListener('input', (e) => {
            searchQuery = e.target.value;
            renderWikiEditor(container);
            const refreshed = container.querySelector('#wc-wiki-search');
            if (refreshed) {
                refreshed.focus();
                refreshed.setSelectionRange(searchQuery.length, searchQuery.length);
            }
        });
        topBar.querySelectorAll('[data-cat]').forEach((btn) => {
            btn.addEventListener('click', () => {
                activeCategory = btn.dataset.cat;
                renderWikiEditor(container);
            });
        });
        topBar.querySelector('#wc-new-page-btn').addEventListener('click', async () => {
            const name = window.prompt('Nhập tên chính duy nhất cho mục từ mới (vd. Tô Vãn Tình, Thanh Vân Phong):');
            if (!name || !name.trim()) return;
            const cat = window.prompt('Phân loại (character / location / faction / item / lore):', 'character') || 'lore';
            const cleanCat = ['character', 'location', 'faction', 'item', 'lore'].includes(cat.trim()) ? cat.trim() : 'lore';
            const dirMap = { character: 'characters', location: 'locations', faction: 'factions', item: 'items', lore: 'lore' };
            const rel = `wiki/${dirMap[cleanCat]}/${name.trim().replace(/[\\/:*?"<>|]/g, '-')}.md`;
            const md = cleanCat === 'character'
                ? createCharacterTemplate({ title: name.trim(), summary: 'Tạo hồ sơ nhân vật thủ công' })
                : createGenericEntityTemplate({ title: name.trim(), category: cleanCat, summary: 'Tạo mục từ thủ công' });
            const nextFiles = { ...files, [rel]: md };
            await saveManualEdit(nextFiles, `Tạo mục từ mới: ${name.trim()}`);
            selectedRelPath = rel;
            showToast(`Đã tạo mục từ: ${name.trim()}`);
            renderWikiEditor(container);
        });
        topBar.querySelector('#wc-synth-profiles-btn').addEventListener('click', async () => {
            try {
                const st = await app.jobQueue.getProfileSynthesisStatus();
                const targets = (st.staleCount > 0 ? st.candidates.filter((c) => c.isStale) : st.candidates).slice(0, 15);
                if (!targets.length) { showToast('Hiện không có chân dung nhân vật nào cần làm mới'); return; }
                const names = targets.map((c) => c.title).join(', ');
                if (!window.confirm(`Sẽ làm mới tổng hợp "Thiết lập cốt lõi / Trạng thái hiện tại / Quan hệ nhân vật / Ước hẹn chưa thực hiện" của ${targets.length} nhân vật sau:\n${names}\n\nKhông xóa một sự thật gốc nào, kết quả có thể quay lui một chạm trong Cỗ máy thời gian. Tiếp tục chứ?`)) return;
                showToast(`Đang làm mới tổng hợp chân dung ${targets.length} nhân vật…`);
                const { report } = await app.jobQueue.runProfileSynthesisPass({ relPaths: targets.map((c) => c.relPath) });
                showToast(report.length ? `Đã làm mới chân dung ${report.length} nhân vật` : 'Không có thay đổi');
                renderWikiEditor(container);
            } catch (err) {
                showToast(`Làm mới chân dung nhân vật thất bại: ${err?.message || err}`);
            }
        });
        topBar.querySelector('#wc-batch-mode-btn').addEventListener('click', () => {
            batchMode = !batchMode;
            if (!batchMode) checkedPaths.clear();
            renderWikiEditor(container);
        });
        topBar.querySelector('#wc-wipe-btn').addEventListener('click', async () => {
            const totalFiles = Object.keys(files).length;
            if (!totalFiles) { showToast('Wiki hiện tại đã trống'); return; }
            if (!window.confirm(`Dọn sạch toàn bộ sẽ xóa tất cả ${totalFiles} file của Wiki hiện tại (trang mục từ + bản lưu tầng gốc), đưa tiến độ biên soạn về 0, xóa hàng chờ duyệt và bản ghi lô.\n\nBản thân lịch sử hội thoại không bị động tới; thao tác dọn là một commit, lỡ xóa nhầm có thể vào "Cỗ máy thời gian" quay lui khôi phục.\n\nXác nhận dọn sạch và biên soạn lại từ tầng 1?`)) return;
            if (!window.confirm('Xác nhận lần nữa: thật sự muốn dọn sạch toàn bộ?')) return;
            const headNow = await app.vcs.getHeadCommit();
            const commit = await app.vcs.createCommit({
                vaultId: headNow?.vaultId || `vault_${Date.now().toString(36)}`,
                parentId: headNow?.commitId || null,
                filesMap: {},
                floorRange: [0, 0],
                compiledThrough: 0,
                source: 'manual-edit',
                summary: 'Dọn sạch toàn bộ Wiki (về 0 trước khi dựng lại)'
            });
            await app.persistMetadataPointer(app.vcs.buildMetadataPointer(commit));
            await app.jobQueue.clearAllHistory();
            checkedPaths.clear();
            batchMode = false;
            selectedRelPath = '';
            await app.syncStatus();
            showToast('Đã dọn sạch toàn bộ Wiki, tiến độ biên soạn đã về 0, có thể biên soạn lại từ tầng 1');
            renderWikiEditor(container);
        });
        container.appendChild(topBar);

        // Thanh công cụ quản lý hàng loạt (chỉ hiện ở chế độ hàng loạt)
        if (batchMode) {
            const batchBar = document.createElement('div');
            batchBar.className = 'wc-section';
            batchBar.innerHTML = `
                <div class="wc-row">
                    <span class="wc-grow" style="font-weight:600;">Đã chọn ${checkedPaths.size} mục (bấm mục trong danh sách để chọn/bỏ chọn)</span>
                    <button type="button" class="wc-btn wc-btn-sm" id="wc-batch-all">Chọn tất cả danh sách hiện tại</button>
                    <button type="button" class="wc-btn wc-btn-sm" id="wc-batch-invert">Đảo chọn</button>
                    <button type="button" class="wc-btn wc-btn-sm" id="wc-batch-none">Bỏ chọn hết</button>
                    <button type="button" class="wc-btn wc-btn-sm wc-btn-danger" id="wc-batch-del" ${checkedPaths.size ? '' : 'disabled'}>Xóa các mục đã chọn (${checkedPaths.size})</button>
                </div>
            `;
            batchBar.querySelector('#wc-batch-all').addEventListener('click', () => {
                listItems.forEach((i) => checkedPaths.add(i.relPath));
                renderWikiEditor(container);
            });
            batchBar.querySelector('#wc-batch-invert').addEventListener('click', () => {
                listItems.forEach((i) => { if (checkedPaths.has(i.relPath)) checkedPaths.delete(i.relPath); else checkedPaths.add(i.relPath); });
                renderWikiEditor(container);
            });
            batchBar.querySelector('#wc-batch-none').addEventListener('click', () => {
                checkedPaths.clear();
                renderWikiEditor(container);
            });
            batchBar.querySelector('#wc-batch-del').addEventListener('click', async () => {
                const targets = [...checkedPaths].filter((rp) => rp in files);
                if (!targets.length) return;
                if (!window.confirm(`Xác nhận xóa ${targets.length} mục đã chọn? (hoàn tất trong một commit, có thể quay lui khôi phục trong Cỗ máy thời gian)`)) return;
                const nextFiles = { ...files };
                targets.forEach((rp) => { delete nextFiles[rp]; });
                await saveManualEdit(nextFiles, `Xóa hàng loạt ${targets.length} mục: ${targets.slice(0, 3).join(', ')}${targets.length > 3 ? ' v.v.' : ''}`);
                if (targets.includes(selectedRelPath)) selectedRelPath = '';
                checkedPaths.clear();
                showToast(`Đã xóa hàng loạt ${targets.length} mục`);
                renderWikiEditor(container);
            });
            container.appendChild(batchBar);
        }

        // Vùng hai cột chính
        const layout = document.createElement('div');
        layout.className = 'wc-wiki-layout';

        // Cột trái: danh sách mục từ kẻ vạch mảnh 1px
        const sidebar = document.createElement('aside');
        sidebar.className = 'wc-wiki-sidebar';
        sidebar.innerHTML = `
            <div class="wc-section-head">
                <span class="wc-section-title">Danh mục mục từ (${listItems.length})</span>
            </div>
            <div class="wc-list" style="max-height:520px;overflow-y:auto;">
                ${listItems.map((item) => `
                    <div class="wc-list-row wc-list-row-clickable ${item.relPath === selectedRelPath ? 'wc-list-row-active' : ''}" data-select-path="${esc(item.relPath)}">
                        ${batchMode ? `<input type="checkbox" data-batch-check="${esc(item.relPath)}" ${checkedPaths.has(item.relPath) ? 'checked' : ''} style="width:18px;height:18px;flex:none;" aria-label="Chọn ${esc(item.title)}" />` : ''}
                        <div class="wc-grow">
                            <div style="font-weight:600;font-size:14px;">${esc(item.title)}</div>
                            <div class="wc-muted" style="font-size:12px;">${esc(item.summary || item.relPath)}</div>
                        </div>
                        <span class="wc-tag">${esc(item.scoreLabel || item.category)}</span>
                    </div>
                `).join('') || '<div class="wc-muted" style="padding:12px 4px;">Không có mục từ phù hợp</div>'}
            </div>
        `;
        sidebar.querySelectorAll('[data-select-path]').forEach((row) => {
            row.addEventListener('click', () => {
                if (batchMode) {
                    const rp = row.dataset.selectPath;
                    if (checkedPaths.has(rp)) checkedPaths.delete(rp); else checkedPaths.add(rp);
                    renderWikiEditor(container);
                    return;
                }
                selectedRelPath = row.dataset.selectPath;
                renderWikiEditor(container);
            });
        });
        layout.appendChild(sidebar);

        // Cột phải: trình biên tập hai chế độ không mất mát
        const pane = document.createElement('section');
        pane.className = 'wc-wiki-editor-pane';

        if (!selectedRelPath || !(selectedRelPath in files)) {
            pane.innerHTML = '<div class="wc-muted">Hãy chọn một mục từ ở bên trái, hoặc bấm "Tạo mục từ mới" ở góc trên phải.</div>';
            layout.appendChild(pane);
            container.appendChild(layout);
            return;
        }

        const rawContent = files[selectedRelPath];
        const isRawFile = selectedRelPath.startsWith('raw/');
        const parsed = isRawFile ? null : parsePageMarkdown(rawContent, { title: normalizePageId(selectedRelPath) });
        const pageLocked = parsed ? isPageLocked(parsed) : true;
        const isCharPage = Boolean(parsed && parsed.frontmatter.category === 'character' && !selectedRelPath.endsWith('-archive.md'));
        const pageMeta = !isRawFile && main ? main.getPage(normalizePageId(selectedRelPath)) : null;

        // Thanh thao tác ở đầu
        const toolbar = document.createElement('div');
        toolbar.className = 'wc-section-head';
        toolbar.innerHTML = `
            <div class="wc-grow">
                <h3 class="wc-section-title" style="font-size:16px;">${esc(parsed ? (parsed.frontmatter.title || selectedRelPath) : selectedRelPath)}</h3>
                <div class="wc-muted wc-mono" style="font-size:12px;">${esc(selectedRelPath)}</div>
            </div>
            <div class="wc-row">
                ${!isRawFile ? `
                    <div class="wc-segmented" role="group" aria-label="Chế độ biên tập">
                        <button type="button" class="wc-seg-btn" data-edmode="card" aria-pressed="${editorMode === 'card'}">Form thẻ</button>
                        <button type="button" class="wc-seg-btn" data-edmode="source" aria-pressed="${editorMode === 'source'}">Mã nguồn</button>
                        <button type="button" class="wc-seg-btn" data-edmode="preview" aria-pressed="${editorMode === 'preview'}">Xem trước</button>
                    </div>
                    ${isCharPage ? `<button type="button" class="wc-btn wc-btn-sm" id="wc-synth-one-btn" ${pageLocked ? 'disabled' : ''}>Làm mới chân dung người này</button>` : ''}
                    <button type="button" class="wc-btn wc-btn-sm ${pageLocked ? 'wc-btn-primary' : ''}" id="wc-page-lock-btn" aria-pressed="${pageLocked}">
                        ${pageLocked ? LOCK_SVG : UNLOCK_SVG}
                        <span>${pageLocked ? 'Cả trang đã khóa' : 'Khóa cả trang'}</span>
                    </button>
                ` : '<span class="wc-tag">Truy vết gốc chỉ đọc</span> <button type="button" class="wc-btn wc-btn-sm wc-btn-danger" id="wc-delete-raw-btn">Xóa bản lưu này</button>'}
            </div>
        `;

        if (!isRawFile) {
            toolbar.querySelectorAll('[data-edmode]').forEach((b) => {
                b.addEventListener('click', () => {
                    editorMode = b.dataset.edmode;
                    renderWikiEditor(container);
                });
            });
            const synthOneBtn = toolbar.querySelector('#wc-synth-one-btn');
            if (synthOneBtn) {
                synthOneBtn.addEventListener('click', async () => {
                    const who = parsed?.frontmatter?.title || selectedRelPath;
                    if (!window.confirm(`Dựa trên toàn bộ sự thật đã biết (gồm lưu trữ) và quan hệ hai chiều, làm mới tổng hợp lại "Thiết lập cốt lõi / Trạng thái hiện tại / Quan hệ nhân vật / Ước hẹn chưa thực hiện" của "${who}"?\n\nKhông xóa một sự thật gốc nào, có thể quay lui bất cứ lúc nào trong Cỗ máy thời gian.`)) return;
                    synthOneBtn.disabled = true;
                    synthOneBtn.textContent = 'Đang làm mới…';
                    try {
                        const { report } = await app.jobQueue.runProfileSynthesisPass({ relPaths: [selectedRelPath] });
                        showToast(report.length ? `Đã làm mới chân dung "${who}"` : `"${who}" không thay đổi`);
                        renderWikiEditor(container);
                    } catch (err) {
                        showToast(`Làm mới thất bại: ${err?.message || err}`);
                        synthOneBtn.disabled = false;
                        synthOneBtn.textContent = 'Làm mới chân dung người này';
                    }
                });
            }
            toolbar.querySelector('#wc-page-lock-btn').addEventListener('click', async () => {
                setPageLocked(parsed, !pageLocked);
                const nextFiles = { ...files, [selectedRelPath]: serializePageMarkdown(parsed) };
                await saveManualEdit(nextFiles, `${!pageLocked ? 'Khóa' : 'Mở khóa'} cả trang: ${parsed.frontmatter.title}`);
                showToast(!pageLocked ? 'Đã khóa cả trang (AI sẽ bỏ qua mọi việc viết lại)' : 'Đã gỡ khóa cả trang');
                renderWikiEditor(container);
            });
        }
        pane.appendChild(toolbar);

        // File gốc hiển thị thẳng toàn văn chỉ đọc
        const delRawBtn = toolbar.querySelector('#wc-delete-raw-btn');
        if (delRawBtn) {
            delRawBtn.addEventListener('click', async () => {
                if (!window.confirm(`Xác nhận xóa bản lưu gốc "${selectedRelPath}"?\nCác lát cắt thừa do cắt trùng lặp có thể dọn ở đây; sự thật đã trích xuất nhập kho sẽ không mất theo. Việc xóa là một commit, có thể quay lui trong Cỗ máy thời gian.`)) return;
                const nextFiles = { ...files };
                delete nextFiles[selectedRelPath];
                await saveManualEdit(nextFiles, `Xóa bản lưu gốc: ${selectedRelPath}`);
                selectedRelPath = '';
                showToast('Đã xóa bản lưu gốc');
                renderWikiEditor(container);
            });
        }

        if (isRawFile) {
            const rawBox = document.createElement('div');
            rawBox.className = 'wc-preview-box wc-mono';
            rawBox.style.whiteSpace = 'pre-wrap';
            rawBox.textContent = rawContent;
            pane.appendChild(rawBox);
            layout.appendChild(pane);
            container.appendChild(layout);
            return;
        }

        // Chế độ A: form thẻ (mặc định trên điện thoại)
        if (editorMode === 'card') {
            const fm = parsed.frontmatter;
            const isCharPage = fm.category === 'character';
            const metaGrid = document.createElement('div');
            metaGrid.className = isCharPage ? 'wc-grid-3' : 'wc-grid-2';
            metaGrid.innerHTML = `
                <label class="wc-field">
                    <span class="wc-label">Tóm tắt</span>
                    <input class="wc-input" id="wc-card-summary" value="${esc(fm.summary || '')}" />
                </label>
                <label class="wc-field">
                    <span class="wc-label">Trạng thái nhân vật</span>
                    <select class="wc-select" id="wc-card-status">
                        <option value="" ${!fm.status ? 'selected' : ''}>Không (không phải nhân vật)</option>
                        <option value="alive" ${fm.status === 'alive' ? 'selected' : ''}>alive (còn sống)</option>
                        <option value="dead" ${fm.status === 'dead' ? 'selected' : ''}>dead (đã chết)</option>
                        <option value="missing" ${fm.status === 'missing' ? 'selected' : ''}>missing (mất tích)</option>
                        <option value="sealed" ${fm.status === 'sealed' ? 'selected' : ''}>sealed (bị phong ấn)</option>
                    </select>
                </label>
                ${isCharPage ? `
                    <label class="wc-field">
                        <span class="wc-label">Độ quan trọng nhân vật (quyết định ngân sách tiêm)</span>
                        <select class="wc-select" id="wc-card-tier">
                            <option value="core" ${fm.tier === 'core' ? 'selected' : ''}>Nhân vật cốt lõi (ngân sách cao)</option>
                            <option value="major" ${!fm.tier || fm.tier === 'major' ? 'selected' : ''}>Nhân vật chủ yếu (ngân sách vừa)</option>
                            <option value="minor" ${fm.tier === 'minor' ? 'selected' : ''}>Vai phụ (ngân sách thấp)</option>
                        </select>
                    </label>
                ` : ''}
            `;
            pane.appendChild(metaGrid);

            // Thêm bớt thẻ biệt danh
            const aliasBlock = document.createElement('div');
            aliasBlock.className = 'wc-field';
            aliasBlock.innerHTML = `
                <span class="wc-label">Danh sách biệt danh (truy xuất BM25 trọng số cao)</span>
                <div class="wc-row">
                    <div class="wc-chip-bar wc-grow" id="wc-alias-chips">
                        ${(fm.aliases || []).map((a, idx) => `
                            <span class="wc-tag">${esc(a)} <button type="button" class="wc-btn-ghost" style="border:none;cursor:pointer;padding:0 3px;color:inherit;" data-del-alias="${idx}" aria-label="Xóa biệt danh ${esc(a)}">×</button></span>
                        `).join('') || '<span class="wc-muted">Không có biệt danh</span>'}
                    </div>
                    <input class="wc-input" id="wc-new-alias" placeholder="Thêm biệt danh" style="max-width:160px;" />
                    <button type="button" class="wc-btn wc-btn-sm" id="wc-add-alias-btn">Thêm</button>
                </div>
            `;
            aliasBlock.querySelectorAll('[data-del-alias]').forEach((btn) => {
                btn.addEventListener('click', () => {
                    fm.aliases.splice(Number(btn.dataset.delAlias), 1);
                    const nextFiles = { ...files, [selectedRelPath]: serializePageMarkdown(parsed) };
                    saveManualEdit(nextFiles, `Xóa biệt danh: ${fm.title}`).then(() => renderWikiEditor(container));
                });
            });
            aliasBlock.querySelector('#wc-add-alias-btn').addEventListener('click', async () => {
                const val = aliasBlock.querySelector('#wc-new-alias').value.trim();
                if (!val) return;
                if (!fm.aliases.includes(val)) fm.aliases.push(val);
                const nextFiles = { ...files, [selectedRelPath]: serializePageMarkdown(parsed) };
                await saveManualEdit(nextFiles, `Thêm biệt danh ${val} -> ${fm.title}`);
                renderWikiEditor(container);
            });
            pane.appendChild(aliasBlock);

            // Bảo đảm trang nhân vật có danh sách mục chuẩn để sửa từng dòng
            if (fm.category === 'character') {
                for (const h of CHARACTER_STANDARD_SECTIONS) ensureSection(parsed, h);
            }

            // Danh sách nhân vật khác có thể chuyển tới (loại trừ -archive.md bản cũ)
            const otherChars = Object.keys(files)
                .filter((p) => p.startsWith('wiki/characters/') && !p.endsWith('-archive.md') && p !== selectedRelPath)
                .map((p) => ({ relPath: p, name: parsePageMarkdown(files[p]).frontmatter.title || normalizePageId(p) }));

            const FOLD_THRESHOLD = 18;
            const VISIBLE_RECENT = 15;

            for (const sec of parsed.sections) {
                const secDiv = document.createElement('div');
                secDiv.className = 'wc-section-block';
                const bullets = parseSectionBullets(sec.content);
                const isFactLike = sec.heading === 'Sự thật đã biết' || sec.heading === 'Ranh giới nhận thức' || sec.heading === 'Bí mật';
                const secKey = `${selectedRelPath}::${sec.heading}`;
                const isLong = bullets.length > FOLD_THRESHOLD;
                const isExpanded = expandedSections.has(secKey);
                const startIdx = isLong && !isExpanded ? bullets.length - VISIBLE_RECENT : 0;
                const hiddenCount = startIdx;

                secDiv.innerHTML = `
                    <div class="wc-section-head">
                        <span class="wc-section-title">${esc(sec.heading)} (${bullets.length})</span>
                        <div class="wc-row">
                            <button type="button" class="wc-btn wc-btn-sm ${sec.locked ? 'wc-btn-primary' : ''}" data-sec-lock="${esc(sec.heading)}" aria-pressed="${sec.locked}">
                                ${sec.locked ? LOCK_SVG : UNLOCK_SVG}
                                <span>${sec.locked ? 'Đã khóa' : 'Khóa mục'}</span>
                            </button>
                            <button type="button" class="wc-btn wc-btn-sm" data-sec-add="${esc(sec.heading)}">Thêm dòng</button>
                        </div>
                    </div>
                    ${isLong ? `
                        <div class="wc-row" style="margin:4px 0 6px;">
                            <button type="button" class="wc-btn wc-btn-sm wc-btn-ghost" data-toggle-fold>
                                ${isExpanded ? `Thu gọn ${bullets.length - VISIBLE_RECENT} dòng cũ hơn (chỉ xem ${VISIBLE_RECENT} dòng gần nhất)` : `Mở ${hiddenCount} dòng lịch sử cũ hơn`}
                            </button>
                        </div>
                    ` : ''}
                    <div class="wc-list">
                        ${bullets.slice(startIdx).map((line, offset) => {
                            const i = startIdx + offset;
                            const info = parseDisplayBullet(line);
                            return `
                                <div class="wc-fact-item" data-open-detail="${i}" role="button" tabindex="0">
                                    <div class="wc-fact-body">
                                        <div class="wc-fact-clamp">${esc(info.cleanText || line)}</div>
                                        ${info.floorNum ? `
                                            <div class="wc-fact-meta">
                                                <button type="button" class="wc-floor-link" data-quick-floor="${info.floorNum}">F${info.floorNum}</button>
                                            </div>
                                        ` : ''}
                                    </div>
                                    <span class="wc-fact-chevron">Chi tiết ›</span>
                                </div>
                            `;
                        }).join('') || '<div class="wc-muted" style="padding:6px 0;">Trống</div>'}
                    </div>
                `;

                secDiv.querySelector('[data-toggle-fold]')?.addEventListener('click', () => {
                    if (expandedSections.has(secKey)) expandedSections.delete(secKey);
                    else expandedSections.add(secKey);
                    renderWikiEditor(container);
                });

                secDiv.querySelector('[data-sec-lock]').addEventListener('click', async () => {
                    setSectionLocked(parsed, sec.heading, !sec.locked);
                    const nextFiles = { ...files, [selectedRelPath]: serializePageMarkdown(parsed) };
                    await saveManualEdit(nextFiles, `${sec.locked ? 'Khóa' : 'Mở khóa'} mục: ${fm.title}##${sec.heading}`);
                    showToast(sec.locked ? `Đã khóa mục "${sec.heading}"` : `Đã mở khóa mục "${sec.heading}"`);
                    renderWikiEditor(container);
                });

                secDiv.querySelector('[data-sec-add]').addEventListener('click', async () => {
                    const text = window.prompt(`Thêm một dòng vào [${sec.heading}]:`);
                    if (!text || !text.trim()) return;
                    bullets.push(text.trim());
                    sec.content = formatSectionBullets(bullets);
                    const nextFiles = { ...files, [selectedRelPath]: serializePageMarkdown(parsed) };
                    await saveManualEdit(nextFiles, `Sửa mục: ${fm.title}##${sec.heading}`);
                    renderWikiEditor(container);
                });

                secDiv.querySelectorAll('[data-quick-floor]').forEach((btn) => {
                    btn.addEventListener('click', (e) => {
                        e.stopPropagation();
                        openFloorPopover(Number(btn.dataset.quickFloor));
                    });
                });

                secDiv.querySelectorAll('[data-open-detail]').forEach((row) => {
                    const trigger = () => {
                        openItemDetailModal({
                            container,
                            files,
                            parsed,
                            sec,
                            bullets,
                            idx: Number(row.dataset.openDetail),
                            isFactLike,
                            otherChars,
                            onDone: () => renderWikiEditor(container)
                        });
                    };
                    row.addEventListener('click', trigger);
                    row.addEventListener('keydown', (e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            trigger();
                        }
                    });
                });

                pane.appendChild(secDiv);
            }

            const saveBar = document.createElement('div');
            saveBar.className = 'wc-row';
            saveBar.innerHTML = `
                <button type="button" class="wc-btn wc-btn-primary" id="wc-card-save-meta">Lưu tóm tắt và trạng thái</button>
                <button type="button" class="wc-btn" id="wc-rename-page-btn">Đổi tên và sửa liên kết đôi toàn kho</button>
                <button type="button" class="wc-btn" id="wc-merge-page-btn">Gộp vào mục từ khác</button>
                <button type="button" class="wc-btn wc-btn-danger" id="wc-delete-page-btn">Xóa mục từ</button>
            `;
            saveBar.querySelector('#wc-card-save-meta').addEventListener('click', async () => {
                fm.summary = metaGrid.querySelector('#wc-card-summary').value.trim();
                fm.status = metaGrid.querySelector('#wc-card-status').value;
                const tierSel = metaGrid.querySelector('#wc-card-tier');
                if (tierSel) fm.tier = tierSel.value;
                const nextFiles = { ...files, [selectedRelPath]: serializePageMarkdown(parsed) };
                await saveManualEdit(nextFiles, `Cập nhật siêu dữ liệu mục từ: ${fm.title}`);
                showToast('Đã lưu và tạo ảnh chụp', 'ok');
                renderWikiEditor(container);
            });
            saveBar.querySelector('#wc-rename-page-btn').addEventListener('click', async () => {
                const oldTitle = fm.title;
                const newTitle = window.prompt('Nhập tên chính mới (sẽ tự thay dây chuyền mọi [[liên kết đôi]] toàn kho):', oldTitle);
                if (!newTitle || !newTitle.trim() || newTitle.trim() === oldTitle) return;
                const cleanNew = newTitle.trim();
                const dir = selectedRelPath.slice(0, selectedRelPath.lastIndexOf('/'));
                const newRel = `${dir}/${cleanNew.replace(/[\\/:*?"<>|]/g, '-')}.md`;
                fm.title = cleanNew;
                if (!fm.aliases.includes(oldTitle)) fm.aliases.push(oldTitle);
                const nextFiles = {};
                const linkRe = new RegExp(`\\[\\[${oldTitle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\\|[^\\]]+)?\\]\\]`, 'g');
                for (const [k, v] of Object.entries(files)) {
                    if (k === selectedRelPath) continue;
                    nextFiles[k] = k.startsWith('wiki/') ? v.replace(linkRe, `[[${cleanNew}$1]]`) : v;
                }
                nextFiles[newRel] = serializePageMarkdown(parsed);
                await saveManualEdit(nextFiles, `Đổi tên mục từ: ${oldTitle} → ${cleanNew}`);
                selectedRelPath = newRel;
                showToast(`Đã đổi tên và sửa liên kết đôi toàn kho`);
                renderWikiEditor(container);
            });
            saveBar.querySelector('#wc-merge-page-btn').addEventListener('click', async () => {
                const targetTitle = window.prompt('Nhập tên chính của mục từ đích cần gộp vào (nội dung và biệt danh của mục từ hiện tại sẽ được gộp vào trang đích):');
                if (!targetTitle || !targetTitle.trim()) return;
                const targetMeta = main?.getPage(targetTitle.trim());
                if (!targetMeta?.found || !files[targetMeta.rel_path] || targetMeta.rel_path === selectedRelPath) {
                    showToast('Không tìm thấy mục từ đích hợp lệ');
                    return;
                }
                const targetPage = parsePageMarkdown(files[targetMeta.rel_path]);
                const aliasSet = new Set([...(targetPage.frontmatter.aliases || []), fm.title, ...(fm.aliases || [])]);
                aliasSet.delete(targetPage.frontmatter.title);
                targetPage.frontmatter.aliases = Array.from(aliasSet);
                for (const sec of parsed.sections) {
                    const items = parseSectionBullets(sec.content);
                    if (!items.length) continue;
                    const dst = ensureSection(targetPage, sec.heading);
                    const merged = Array.from(new Set([...parseSectionBullets(dst.content), ...items]));
                    dst.content = formatSectionBullets(merged);
                }
                const nextFiles = { ...files };
                delete nextFiles[selectedRelPath];
                nextFiles[targetMeta.rel_path] = serializePageMarkdown(targetPage);
                await saveManualEdit(nextFiles, `Gộp mục từ: ${fm.title} → ${targetPage.frontmatter.title}`);
                selectedRelPath = targetMeta.rel_path;
                showToast(`Đã gộp vào ${targetPage.frontmatter.title}`);
                renderWikiEditor(container);
            });
            saveBar.querySelector('#wc-delete-page-btn').addEventListener('click', async () => {
                if (!window.confirm(`Xác nhận xóa mục từ "${fm.title}"? (có thể quay lui khôi phục trong Cỗ máy thời gian)`)) return;
                const nextFiles = { ...files };
                delete nextFiles[selectedRelPath];
                await saveManualEdit(nextFiles, `Xóa mục từ: ${fm.title}`);
                selectedRelPath = '';
                showToast('Đã xóa mục từ');
                renderWikiEditor(container);
            });
            pane.appendChild(saveBar);
        } else if (editorMode === 'source') {
            // Chế độ B: sửa mã nguồn Markdown
            const ta = document.createElement('textarea');
            ta.className = 'wc-textarea wc-textarea-mono';
            ta.style.minHeight = '360px';
            ta.value = rawContent;

            const actions = document.createElement('div');
            actions.className = 'wc-row';
            const saveBtn = document.createElement('button');
            saveBtn.type = 'button';
            saveBtn.className = 'wc-btn wc-btn-primary';
            saveBtn.textContent = 'Lưu mã nguồn và tạo ảnh chụp';
            saveBtn.addEventListener('click', async () => {
                const nextFiles = { ...files, [selectedRelPath]: ta.value };
                await saveManualEdit(nextFiles, `Sửa mã nguồn: ${selectedRelPath}`);
                showToast('Đã lưu mã nguồn');
                renderWikiEditor(container);
            });
            actions.appendChild(saveBtn);
            pane.append(ta, actions);
        } else {
            // Chế độ C: xem trước (hỗ trợ nhảy trong trang [[mục từ]] + cửa sổ nổi tầng gốc #F0540 + liên kết ngược)
            const preview = document.createElement('div');
            preview.className = 'wc-preview-box';
            preview.innerHTML = renderPreviewHtml(rawContent);
            preview.querySelectorAll('[data-jump-page]').forEach((btn) => {
                btn.addEventListener('click', () => {
                    const target = btn.dataset.jumpPage;
                    const targetMeta = main?.getPage(target);
                    if (targetMeta?.found && files[targetMeta.rel_path]) {
                        selectedRelPath = targetMeta.rel_path;
                        renderWikiEditor(container);
                    } else {
                        showToast(`Mục từ "${target}" chưa được tạo`);
                    }
                });
            });
            preview.querySelectorAll('[data-floor-num]').forEach((btn) => {
                btn.addEventListener('click', () => openFloorPopover(Number(btn.dataset.floorNum)));
            });
            pane.appendChild(preview);
        }

        // Vùng liên kết ngược ở cuối
        if (pageMeta?.found) {
            const backlinks = pageMeta.in_links || [];
            const blDiv = document.createElement('div');
            blDiv.className = 'wc-section-block';
            blDiv.innerHTML = `
                <span class="wc-section-title">Liên kết ngược (${backlinks.length})</span>
                <div class="wc-chip-bar">
                    ${backlinks.map((pid) => `<button type="button" class="wc-wikilink" data-bl="${esc(pid)}">[[${esc(pid)}]]</button>`).join('') || '<span class="wc-muted">Chưa có trang nào tham chiếu mục từ này</span>'}
                </div>
            `;
            blDiv.querySelectorAll('[data-bl]').forEach((btn) => {
                btn.addEventListener('click', () => {
                    const m = main?.getPage(btn.dataset.bl);
                    if (m?.found && files[m.rel_path]) {
                        selectedRelPath = m.rel_path;
                        renderWikiEditor(container);
                    }
                });
            });
            pane.appendChild(blDiv);
        }

        layout.appendChild(pane);
        container.appendChild(layout);
    };
}
