// Tab: Trợ lý bảo trì Wiki (Agent) —— bàn làm việc kiểm tra/sửa dạng hội thoại đầy đủ
// Bố cục: thanh trên 1 dòng điều khiển phiên và quyền + khung tin nhắn hội thoại có viền độc lập (hướng dẫn khi trống + dòng bong bóng + vệt công cụ nội tuyến + bong bóng đang làm việc thời gian thực) + thẻ chờ xác nhận + thanh nhập dính đáy

import { chatCompletion } from '../write-path/api-client.js';
import {
    WikiAgentTools,
    runAgentTurn,
    createAgentSession,
    agentContextChars
} from '../agent/wiki-agent.js';
import { showToast } from './workspace-dialog.js';

const PERMISSION_LABELS = {
    readonly: 'Chỉ đọc kiểm tra',
    ask: 'Hỏi trước khi sửa',
    auto: 'Tự động ghi'
};

const QUICK_PROMPTS = [
    'Kiểm tra hiện có những nhân vật nào có quan hệ hoặc trạng thái lệch với cốt truyện mới nhất, liệt kê cho tôi xem',
    'Đối chiếu khác biệt giữa trang của một nhân vật và nguyên văn các tầng tương ứng, tìm chỗ viết sai hoặc ghi sót',
    'Liệt kê các mục từ trùng lặp, vụn vặt hoặc rõ ràng là người qua đường trong Wiki hiện tại, đưa ra gợi ý chỉnh lý'
];

function esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, (c) => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));
}

function summarizeToolArgs(callJson) {
    if (!callJson) return '';
    try {
        const obj = JSON.parse(callJson);
        const args = obj.args || {};
        if (args.page) {
            const extra = args.section ? `#${args.section}` : (args.pattern ? `/${args.pattern}` : '');
            return `${String(args.page)}${extra}`;
        }
        if (args.query) return `"${args.query}"`;
        if (args.startFloor !== undefined) return `F${args.startFloor}–F${args.endFloor ?? args.startFloor}`;
        if (args.category) return String(args.category);
    } catch { /* ignore */ }
    return '';
}

export function createAgentTab(app) {
    let currentId = null;
    let sessions = [];
    let sessionsLoaded = false;
    let busy = false;
    let statusText = '';

    const tools = new WikiAgentTools({
        vaultManager: {
            listPages: () => (app.vaultManager.mainVault?.listPages() || []).map((pg) => ({
                ...pg,
                relPath: pg.relPath || pg.rel_path || ''
            }))
        },
        searchFn: async (query) => {
            const main = app.vaultManager.mainVault;
            if (!main) return [];
            const res = main.search(query, 10, {});
            return (res.hits || []).map((h) => {
                let page = null;
                try { page = main.getPage(h.page_id); } catch { /* ignore */ }
                return {
                    title: page?.title || h.page_id,
                    category: page?.category || '',
                    relPath: page?.rel_path || '',
                    summary: page?.summary || ''
                };
            });
        },
        getHeadFiles: () => app.vcs.getActiveFiles(),
        saveFiles: async (partial, summary) => {
            const head = await app.vcs.getHeadCommit();
            const files = await app.vcs.getActiveFiles();
            const commit = await app.vcs.createCommit({
                vaultId: head?.vaultId || `vault_${Date.now().toString(36)}`,
                parentId: head?.commitId || null,
                filesMap: { ...files, ...partial },
                floorRange: head?.floorRange || [0, 0],
                compiledThrough: head?.compiledThrough || 0,
                source: 'agent-edit',
                summary
            });
            await app.persistMetadataPointer(app.vcs.buildMetadataPointer(commit));
            app.syncStatus();
        },
        readRawRange: async (startFloor, endFloor) => {
            const files = await app.vcs.getActiveFiles();
            const picked = [];
            for (const [relPath, content] of Object.entries(files || {})) {
                const m = relPath.match(/^raw\/chats\/f(\d+)-(\d+)\.md$/i);
                if (!m) continue;
                const s = Number(m[1]);
                const e = Number(m[2]);
                if (e < startFloor || s > endFloor) continue;
                picked.push({ s, relPath, content });
            }
            picked.sort((a, b) => a.s - b.s);
            if (picked.length) {
                return picked.map((p) => `=== ${p.relPath} ===\n${p.content}`).join('\n\n');
            }
            // Khi không có bản lưu thì lùi về mảng chat hiện tại (toàn plugin thống nhất tầng 1-based: F1 = msgs[0])
            const msgs = app.getMessages ? app.getMessages() : [];
            const lines = [];
            const fromF = Math.max(1, startFloor);
            const toF = Math.min(msgs.length, endFloor);
            for (let f = fromF; f <= toF; f++) {
                const msg = msgs[f - 1];
                if (!msg) continue;
                lines.push(`## F${f} ${msg.name || ''}\n${msg.mes || ''}`);
            }
            return lines.join('\n\n');
        },
        permission: 'ask'
    });

    async function loadSessions() {
        const keys = await app.storage.keys('agent_sessions');
        sessions = [];
        for (const k of keys) {
            const s = await app.storage.get('agent_sessions', k);
            if (s && s.id) sessions.push(s);
        }
        sessions.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
        if (!sessions.length) {
            const s = createAgentSession('Phiên kiểm tra mới');
            sessions = [s];
            await persistSession(s);
        }
        if (!currentId || !sessions.some((s) => s.id === currentId)) {
            currentId = sessions[0].id;
        }
        sessionsLoaded = true;
    }

    async function persistSession(session) {
        session.updatedAt = Date.now();
        if (session.messages.length > 200) {
            session.messages = session.messages.slice(-200);
        }
        await app.storage.set('agent_sessions', session.id, session);
    }

    function currentSession() {
        return sessions.find((s) => s.id === currentId) || null;
    }

    async function callModel(messages) {
        const settings = app.settingsStore.get();
        const profile = app.settingsStore.getProfileForTask('polish') || app.settingsStore.getProfileForTask('extract');
        if (!profile) throw new Error('Chưa cấu hình API model phụ (vào tab "Kết nối API" để cấu hình)');
        const apiKey = await app.settingsStore.getApiKey(profile.id);
        return chatCompletion({
            profile,
            apiKey,
            messages,
            responseFormatJson: false,
            connectionMode: settings.api.connectionMode,
            stContext: app.getStContext ? app.getStContext() : (app.jobQueue?.stContextProvider ? app.jobQueue.stContextProvider() : null),
            useStProxy: settings.api.useStProxy,
            fetchImpl: app.fetchImpl
        });
    }

    function renderChatTimeline(session) {
        const msgs = session?.messages || [];
        if (msgs.length === 0 && !busy) {
            return `
                <div class="wc-agent-empty">
                    <div class="wc-agent-empty-title">Trợ lý kiểm tra và sửa Wiki</div>
                    <p class="wc-muted" style="margin:0;max-width:420px;line-height:1.6;">
                        Cứ nói thẳng bạn nghi chỗ nào viết sai. Tôi sẽ tự tra trang Wiki, đọc nguyên văn các tầng tương ứng để đối chiếu, rồi sửa theo quyền bạn đã đặt (mọi sửa đổi đều có thể khôi phục trong Cỗ máy thời gian).
                    </p>
                    <div class="wc-agent-starters">
                        ${QUICK_PROMPTS.map((q) => `<button type="button" class="wc-agent-starter" data-starter="${esc(q)}">${esc(q)}</button>`).join('')}
                    </div>
                </div>
            `;
        }

        // Render theo đúng thứ tự hội thoại thật: nhiều lệnh gọi công cụ liền kề gộp thành một nhóm vệt gập gọn, không cắt vụn mạch đọc hội thoại
        const blocks = [];
        let toolBuf = [];
        const flushTools = () => {
            if (!toolBuf.length) return;
            const summaryNames = toolBuf.map((t) => {
                const detail = summarizeToolArgs(t.callJson);
                return detail ? `${t.tool}(${detail})` : (t.tool || 'công cụ');
            });
            blocks.push(`
                <details class="wc-agent-trace">
                    <summary>Đã thực thi ${toolBuf.length} bước công cụ: ${esc(summaryNames.slice(0, 3).join(' → '))}${summaryNames.length > 3 ? ' …' : ''}</summary>
                    <div class="wc-agent-trace-body">
                        ${toolBuf.map((t) => `
                            <div class="wc-agent-trace-item">
                                <span class="wc-mono">${esc(t.tool || 'công cụ')}${summarizeToolArgs(t.callJson) ? ` · ${esc(summarizeToolArgs(t.callJson))}` : ''}</span>
                                <div class="wc-muted">${esc(String(t.content || '').slice(0, 220))}${String(t.content || '').length > 220 ? '…' : ''}</div>
                            </div>
                        `).join('')}
                    </div>
                </details>
            `);
            toolBuf = [];
        };

        for (const m of msgs) {
            if (m.role === 'tool') {
                toolBuf.push(m);
                continue;
            }
            flushTools();
            if (m.role === 'user') {
                blocks.push(`
                    <div class="wc-agent-bubble wc-agent-bubble-user">
                        <div class="wc-agent-bubble-body">${esc(m.content)}</div>
                    </div>
                `);
            } else if (m.role === 'assistant') {
                blocks.push(`
                    <div class="wc-agent-bubble wc-agent-bubble-assistant">
                        <div class="wc-agent-bubble-role">Trợ lý bảo trì</div>
                        <div class="wc-agent-bubble-body">${esc(m.content)}</div>
                    </div>
                `);
            }
        }
        flushTools();

        if (busy) {
            blocks.push(`
                <div class="wc-agent-bubble wc-agent-bubble-assistant wc-agent-thinking" data-agent-live-status role="status">
                    <div class="wc-agent-bubble-role">Trợ lý bảo trì · Đang làm việc</div>
                    <div class="wc-agent-bubble-body">${esc(statusText || 'Đang tra trang và đối chiếu nguyên văn…')}</div>
                </div>
            `);
        }
        return blocks.join('');
    }

    function paint(container) {
        const settings = app.settingsStore.get();
        const permission = settings.agent?.permission || 'ask';
        tools.setPermission(permission);
        const session = currentSession();
        const pending = tools.pendingWrites;
        const chars = session ? agentContextChars(session) : 0;

        container.innerHTML = `
            <div class="wc-agent-shell">
                <div class="wc-agent-topbar">
                    <div class="wc-agent-topbar-row">
                        <select class="wc-select wc-agent-sess-select" data-agent="session-select" aria-label="Chuyển phiên">
                            ${sessions.map((s) => `<option value="${esc(s.id)}" ${s.id === currentId ? 'selected' : ''}>${esc(s.title)} (${s.messages.filter((m) => m.role === 'user' || m.role === 'assistant').length})</option>`).join('')}
                        </select>
                        <select class="wc-select wc-agent-perm-select" data-agent="permission" aria-label="Quyền sửa">
                            ${Object.entries(PERMISSION_LABELS).map(([k, v]) => `<option value="${k}" ${k === permission ? 'selected' : ''}>${v}</option>`).join('')}
                        </select>
                    </div>
                    <div class="wc-agent-topbar-row">
                        <div class="wc-row" style="gap:6px;">
                            <button type="button" class="wc-btn wc-btn-sm" data-agent="new-session" ${busy ? 'disabled' : ''}>Phiên mới</button>
                            <button type="button" class="wc-btn wc-btn-sm wc-btn-ghost" data-agent="delete-session" ${busy ? 'disabled' : ''}>Xóa</button>
                        </div>
                        <span class="wc-muted wc-mono" style="font-size:12px;">Ngữ cảnh ${chars} chữ</span>
                    </div>
                </div>

                <div class="wc-agent-chat" data-agent-chat>
                    ${renderChatTimeline(session)}
                </div>

                ${pending.length ? `
                    <div class="wc-agent-pending">
                        <div class="wc-section-head">
                            <span class="wc-section-title">Sửa đổi chờ xác nhận (${pending.length})</span>
                            ${pending.length > 1 ? `
                                <div class="wc-row">
                                    <button type="button" class="wc-btn wc-btn-sm wc-btn-primary" data-agent="confirm-all">Đồng ý tất cả</button>
                                    <button type="button" class="wc-btn wc-btn-sm" data-agent="reject-all">Bỏ tất cả</button>
                                </div>
                            ` : ''}
                        </div>
                        <div class="wc-agent-pending-list">
                            ${pending.map((p) => `
                                <div class="wc-agent-pending-item">
                                    <div class="wc-grow" style="min-width:0;">
                                        <strong>${esc(p.pageTitle)}</strong>
                                        <div class="wc-muted" style="font-size:12px;word-break:break-word;">${esc(p.preview)}</div>
                                    </div>
                                    <div class="wc-row" style="flex-shrink:0;">
                                        <button type="button" class="wc-btn wc-btn-sm wc-btn-primary" data-agent="confirm-write" data-id="${esc(p.id)}">Đồng ý</button>
                                        <button type="button" class="wc-btn wc-btn-sm" data-agent="reject-write" data-id="${esc(p.id)}">Bỏ</button>
                                    </div>
                                </div>
                            `).join('')}
                        </div>
                    </div>
                ` : ''}

                <div class="wc-agent-composer">
                    <textarea class="wc-textarea wc-agent-input" rows="1" data-agent="input" placeholder="Nhập lệnh kiểm tra hoặc sửa, ví dụ: đối chiếu trang của một nhân vật với nguyên văn tương ứng…" ${busy ? 'disabled' : ''}></textarea>
                    <button type="button" class="wc-btn wc-btn-primary wc-agent-send" data-agent="send" ${busy ? 'disabled' : ''}>${busy ? 'Đang làm việc…' : 'Gửi'}</button>
                </div>
            </div>
        `;

        const chatEl = container.querySelector('[data-agent-chat]');
        if (chatEl) {
            const hasContent = (session?.messages?.length || 0) > 0 || busy;
            chatEl.scrollTop = hasContent ? chatEl.scrollHeight : 0;
        }

        const rerender = () => paint(container);
        const q = (sel) => container.querySelector(sel);

        q('[data-agent="session-select"]')?.addEventListener('change', (e) => {
            currentId = e.target.value;
            rerender();
        });
        q('[data-agent="new-session"]')?.addEventListener('click', async () => {
            const s = createAgentSession('Phiên kiểm tra mới');
            sessions.unshift(s);
            currentId = s.id;
            await persistSession(s);
            rerender();
        });
        q('[data-agent="delete-session"]')?.addEventListener('click', async () => {
            const s = currentSession();
            if (!s) return;
            if (!window.confirm(`Xóa phiên "${s.title}"? Lịch sử hội thoại sẽ bị xóa theo (không ảnh hưởng bản thân Wiki).`)) return;
            await app.storage.del('agent_sessions', s.id);
            sessions = sessions.filter((x) => x.id !== s.id);
            currentId = null;
            sessionsLoaded = false;
            await loadSessions();
            showToast('Đã xóa phiên');
            rerender();
        });
        q('[data-agent="permission"]')?.addEventListener('change', async (e) => {
            const value = e.target.value;
            await app.settingsStore.update((draft) => {
                draft.agent = draft.agent || {};
                draft.agent.permission = value;
                return draft;
            });
            tools.setPermission(value);
            showToast(`Quyền sửa: ${PERMISSION_LABELS[value]}`);
            rerender();
        });

        container.querySelectorAll('[data-starter]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const input = q('[data-agent="input"]');
                if (!input) return;
                input.value = btn.dataset.starter || '';
                input.focus();
            });
        });

        q('[data-agent="confirm-all"]')?.addEventListener('click', async () => {
            const ids = tools.pendingWrites.map((p) => p.id);
            const s = currentSession();
            let okCount = 0;
            for (const id of ids) {
                const res = await tools.confirmPendingWrite(id);
                if (res.ok) okCount++;
                if (s) s.messages.push({ role: 'tool', tool: 'Người dùng xác nhận sửa', content: res.text, ts: Date.now() });
            }
            if (s) await persistSession(s);
            showToast(`Đã ghi ${okCount}/${ids.length} chỗ sửa`);
            rerender();
        });
        q('[data-agent="reject-all"]')?.addEventListener('click', async () => {
            const ids = tools.pendingWrites.map((p) => p.id);
            const s = currentSession();
            for (const id of ids) {
                const res = tools.rejectPendingWrite(id);
                if (s) s.messages.push({ role: 'tool', tool: 'Người dùng bỏ sửa', content: res.text, ts: Date.now() });
            }
            if (s) await persistSession(s);
            showToast(`Đã bỏ ${ids.length} chỗ sửa`);
            rerender();
        });
        container.querySelectorAll('[data-agent="confirm-write"]').forEach((btn) => {
            btn.addEventListener('click', async () => {
                const res = await tools.confirmPendingWrite(btn.dataset.id);
                const s = currentSession();
                if (s) {
                    s.messages.push({ role: 'tool', tool: 'Người dùng xác nhận sửa', content: res.text, ts: Date.now() });
                    await persistSession(s);
                }
                showToast(res.text);
                rerender();
            });
        });
        container.querySelectorAll('[data-agent="reject-write"]').forEach((btn) => {
            btn.addEventListener('click', async () => {
                const res = tools.rejectPendingWrite(btn.dataset.id);
                const s = currentSession();
                if (s) {
                    s.messages.push({ role: 'tool', tool: 'Người dùng bỏ sửa', content: res.text, ts: Date.now() });
                    await persistSession(s);
                }
                showToast(res.text);
                rerender();
            });
        });

        const sendText = async (rawText) => {
            const text = String(rawText || '').trim();
            const s = currentSession();
            if (!text || !s || busy) return;
            busy = true;
            statusText = 'Đang tra trang và đối chiếu nguyên văn…';
            rerender();
            try {
                tools.setPermission(app.settingsStore.get().agent?.permission || 'ask');
                await runAgentTurn({
                    session: s,
                    userText: text,
                    callModel,
                    tools,
                    onActivity: (t) => {
                        statusText = t;
                        const liveBody = container.querySelector('[data-agent-live-status] .wc-agent-bubble-body');
                        if (liveBody) {
                            liveBody.textContent = statusText;
                        } else {
                            paint(container);
                        }
                    }
                });
                if (s.messages.filter((m) => m.role === 'user').length === 1 && s.title === 'Phiên kiểm tra mới') {
                    s.title = text.slice(0, 20);
                }
                await persistSession(s);
            } catch (err) {
                s.messages.push({ role: 'assistant', content: `Lỗi khi thực thi: ${err?.message || err}`, ts: Date.now() });
                await persistSession(s);
            } finally {
                busy = false;
                statusText = '';
                rerender();
            }
        };
        const send = () => {
            const input = q('[data-agent="input"]');
            return sendText(input?.value || '');
        };
        q('[data-agent="send"]')?.addEventListener('click', send);
        q('[data-agent="input"]')?.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) send();
        });
        return { sendText };
    }

    return async function renderAgentTab(container, payload = null) {
        if (!busy && !sessionsLoaded) {
            await loadSessions();
        }
        // Hỗ trợ một chạm mang tác vụ kiểm tra từ các tab như "Kiểm tra toàn kho" sang (tự tạo phiên mới và có thể chạy ngay)
        if (payload && typeof payload.prompt === 'string' && payload.prompt.trim()) {
            const promptText = payload.prompt.trim();
            if (busy) {
                paint(container);
                const input = container.querySelector('[data-agent="input"]');
                if (input) input.value = promptText;
                showToast('Trợ lý bảo trì đang xử lý tác vụ trước, đã điền danh sách kiểm tra vào ô nhập');
                return;
            }
            const cur = currentSession();
            if (payload.newSession && cur && cur.messages.length > 0) {
                const s = createAgentSession(payload.title || 'Kiểm tra các vấn đề phát hiện khi rà soát');
                sessions.unshift(s);
                currentId = s.id;
                await persistSession(s);
            } else if (cur && cur.messages.length === 0 && payload.title) {
                cur.title = payload.title;
                await persistSession(cur);
            }
            const api = paint(container);
            if (payload.autoSend) {
                api.sendText(promptText);
            } else {
                const input = container.querySelector('[data-agent="input"]');
                if (input) {
                    input.value = promptText;
                    input.focus();
                }
            }
            return;
        }
        paint(container);
    };
}
