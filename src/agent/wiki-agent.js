// Trợ lý bảo trì Wiki (Agent Harness): trợ lý hội thoại có quyền hạn giới hạn trong phạm vi tra cứu, sửa nội dung Wiki.
// Ví dụ dùng: "đối chiếu quan hệ nhân vật trong trang của một nhân vật với nguyên văn F90-F130, sai thì sửa".
// Giao thức: thống nhất dùng giao thức hành động JSON, mỗi lượt xuất văn bản thuần hoặc {"tool":"...","args":{...}}.
// Quyền chia ba mức (settings.agent.permission): readonly / ask / auto, mọi thao tác ghi đều đi qua commit độc lập có thể khôi phục.

import { parsePageMarkdown, serializePageMarkdown, isPageLocked } from '../engine/markdown-ast.js';

export const AGENT_PERMISSIONS = Object.freeze(['readonly', 'ask', 'auto']);
export const AGENT_MAX_TOOL_ROUNDS = 16;
// Ngân sách theo ký tự: bản gốc 7000 chữ Hán; tiếng Việt cần ~2.3 lần ký tự cho cùng lượng nội dung
const TOOL_RESULT_BUDGET = 16000;
const PAGE_READ_BUDGET = 16000;

export const AGENT_SYSTEM_PROMPT = `Bạn là trợ lý bảo trì Wiki của WikiCore, phụ trách kiểm tra và sửa Wiki ký ức dài hạn của SillyTavern.

Định dạng trả lời: mỗi lượt chỉ làm một việc, hoặc gọi một công cụ, hoặc xuất câu trả lời cuối cùng bằng tiếng Việt.
Khi gọi công cụ chỉ xuất một đối tượng JSON duy nhất, không kèm chữ khác: {"tool":"tên công cụ","args":{...}}

Công cụ khả dụng:
- list_pages: {"tool":"list_pages","args":{"category":"character"}}, có thể bỏ category, liệt kê danh sách trang.
- search_wiki: {"tool":"search_wiki","args":{"query":"từ khóa"}}, tìm trang theo từ khóa.
- read_page: {"tool":"read_page","args":{"page":"tiêu đề hoặc đường dẫn","section":"tên tiểu mục (tùy chọn)","offset":0}}, đọc trang hoặc tiểu mục chỉ định; trang quá dài có thể truyền section hoặc offset để đọc theo trang.
- grep_page: {"tool":"grep_page","args":{"page":"tiêu đề hoặc đường dẫn","pattern":"từ khóa"}}, tìm các dòng khớp từ khóa và tiểu mục chứa chúng trong trang quá dài.
- read_raw: {"tool":"read_raw","args":{"startFloor":90,"endFloor":130}}, đọc nhật ký chat gốc của các tầng chỉ định.
- replace_text: {"tool":"replace_text","args":{"page":"tiêu đề hoặc đường dẫn","oldText":"đoạn nguyên văn","newText":"văn bản thay thế"}}, thay chính xác một chỗ.
- edit_section: {"tool":"edit_section","args":{"page":"tiêu đề hoặc đường dẫn","heading":"Sự thật đã biết","content":"thân văn mới"}}, viết lại cả tiểu mục.
- delete_bullets: {"tool":"delete_bullets","args":{"page":"tiêu đề hoặc đường dẫn","heading":"Sự thật đã biết","matchText":"văn bản khớp"}}, xóa các dòng mục có chứa văn bản đó.
- delete_page: {"tool":"delete_page","args":{"page":"tiêu đề hoặc đường dẫn","reason":"lý do xóa"}}, xóa trang người qua đường mồ côi hoặc trang mảnh trùng lặp đã xác nhận vô dụng; không được xóa trang lõi _meta hoặc trang đã khóa.

Quy tắc:
1. Đối chiếu đúng sai của sự thật chỉ dựa trên các tầng gốc đọc được bằng read_raw, không dựa vào ấn tượng để tự bịa.
2. Giữ thay đổi trong phạm vi nhỏ nhất, dùng được replace_text thì không viết lại cả tiểu mục; khi tinh gọn phải giữ nguồn [Fxxx].
3. Cần sửa nhiều chỗ thì gọi công cụ liên tiếp làm xong hết rồi mới báo cáo; câu trả lời cuối ghi rõ đã sửa trang nào, chỗ nào và căn cứ tầng nào.
4. Không tìm thấy trang hoặc nguyên văn thì nói thật, không bịa.`;

function truncate(text, budget) {
const s = String(text || '');
return s.length > budget? `${s.slice(0, budget)}\n… (đã cắt, tổng ${s.length} chữ)`: s;
}

/** Phân tích lệnh gọi công cụ từ phản hồi của model: JSON thuần, khối code ```json, hoặc đối tượng đầu tiên chứa tool trong văn bản lẫn lộn. */
export function parseAgentToolCall(text) {
const raw = String(text || '').replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
const candidates = [];
const fence = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
if (fence) candidates.push(fence[1].trim());
candidates.push(raw);
const braceStart = raw.indexOf('{');
if (braceStart >= 0) candidates.push(raw.slice(braceStart));
for (const cand of candidates) {
try {
const obj = JSON.parse(cand);
if (obj && typeof obj.tool === 'string') return { tool: obj.tool, args: obj.args || {}};
} catch { /* try next */}
// Dung sai: cắt tới dấu } cuối cùng rồi thử lại một lần
const lastBrace = cand.lastIndexOf('}');
if (lastBrace > 0) {
try {
const obj = JSON.parse(cand.slice(0, lastBrace + 1));
if (obj && typeof obj.tool === 'string') return { tool: obj.tool, args: obj.args || {}};
} catch { /* give up on this candidate */}
}
}
return null;
}

export const AGENT_WRITE_TOOLS = Object.freeze(['replace_text', 'edit_section', 'delete_bullets', 'delete_page']);

/**
* Bộ thực thi công cụ: deps do host tiêm vào.
* deps = {
* vaultManager, // listPages()/getPageByTitle()/resolvePage()
* searchFn(query) -> [{title, category, summary, score}], // có thể rỗng
* readRawRange(startFloor, endFloor) -> Promise<string>, // đọc văn bản tầng gốc
* saveFiles(filesMap, summary) -> Promise<void>, // một commit phiên bản
* permission: 'readonly'|'ask'|'auto',
*}
*/
export class WikiAgentTools {
constructor(deps) {
this.deps = deps;
// Các thao tác ghi đang treo ở mức ask: {id, tool, args, pageTitle, preview}
this.pendingWrites = [];
this._pendingSeq = 0;
}

setPermission(p) {
this.deps.permission = AGENT_PERMISSIONS.includes(p)? p: 'ask';
}

_resolvePage(pageRef) {
const vm = this.deps.vaultManager;
if (!vm ||!pageRef) return null;
const pages = (vm.listPages() || []).map((x) => ({ ...x, relPath: x.relPath || x.rel_path || '' }));
        const ref = String(pageRef || '').trim();
        if (!ref) return null;
        return pages.find((x) => x.title === ref || x.relPath === ref || x.id === ref)
            || pages.find((x) => x.title && (ref.includes(x.title) || x.title.includes(ref)))
            || null;
}

async _headFiles() {
return this.deps.getHeadFiles? await this.deps.getHeadFiles(): null;
}

/** Lấy nội dung mới nhất của một trang: nếu ở chế độ ask đã có sửa đổi treo chưa xác nhận thì chồng tiếp lên đó, tránh nhiều chỗ sửa trên cùng trang ghi đè lẫn nhau. */
_latestContentFor(relPath, headFiles) {
for (let i = this.pendingWrites.length - 1; i >= 0; i--) {
if (this.pendingWrites[i].relPath === relPath) return this.pendingWrites[i].newContent;
}
return headFiles?.[relPath];
}

async run(tool, args = {}) {
switch (tool) {
case 'list_pages': return this._listPages(args);
case 'search_wiki': return this._search(args);
case 'read_page': return this._readPage(args);
case 'grep_page': return this._grepPage(args);
case 'read_raw': return this._readRaw(args);
case 'replace_text':
case 'edit_section':
case 'delete_bullets':
case 'delete_page':
return this._write(tool, args);
default:
return { ok: false, text: `Công cụ không xác định: ${tool}`};
}
}

_listPages(args) {
const pages = this.deps.vaultManager?.listPages() || [];
const cat = String(args.category || '').trim();
const rows = pages
.filter((p) =>!cat || p.category === cat)
.slice(0, 120)
.map((p) => `- ${p.title} (${p.category}, ${p.relPath || p.rel_path || ''})${p.summary? `: ${p.summary}`: ''}`);
return { ok: true, text: rows.length? rows.join('\n'): '(không có trang nào thỏa điều kiện)'};
}

async _search(args) {
const query = String(args.query || '').trim();
if (!query) return { ok: false, text: 'search_wiki cần query'};
if (!this.deps.searchFn) return { ok: false, text: 'Môi trường hiện tại chưa kết nối tìm kiếm'};
const hits = await this.deps.searchFn(query);
const rows = (hits || []).slice(0, 10).map((h) => `- ${h.title} (${h.category}${h.relPath ? `, ${h.relPath}` : ''})${h.summary? `: ${h.summary}`: ''}`);
return { ok: true, text: rows.length? rows.join('\n'): '(không có kết quả)'};
}

async _readPage(args) {
        const page = this._resolvePage(String(args.page || ''));
        if (!page) return { ok: false, text: `Không tìm thấy trang: ${args.page}` };
        const files = await this._headFiles();
        const content = this._latestContentFor(page.relPath, files) ?? '';
        if (!content) return { ok: false, text: `Trang "${page.title}" tạm thời không đọc được nội dung` };

        const sectionName = String(args.section || '').trim();
        const offset = Math.max(0, Math.floor(Number(args.offset) || 0));

        // Đọc chính xác theo tiểu mục chỉ định (giải quyết vấn đề nửa sau của trang nhân vật quá dài bị ngân sách PAGE_READ_BUDGET cắt mất)
        if (sectionName) {
            const parsed = parsePageMarkdown(content);
            const sec = parsed.sections.find((s) => s.heading === sectionName)
                || parsed.sections.find((s) => s.heading.includes(sectionName));
            if (!sec) {
                const toc = parsed.sections.map((s) => `${s.heading}(${(s.content || '').length} chữ)`).join(', ');
                return { ok: false, text: `Trang "${page.title}" không có tiểu mục "${sectionName}". Các tiểu mục hiện có: ${toc || 'không có'}` };
            }
            const body = String(sec.content || '');
            const slice = body.slice(offset, offset + PAGE_READ_BUDGET);
            const hasMore = offset + slice.length < body.length;
            const tailHint = hasMore
                ? `\n… (đã hiển thị ${offset}–${offset + slice.length} / tổng ${body.length} chữ, có thể dùng offset=${offset + slice.length} hoặc grep_page để đọc tiếp)`
                : '';
            return {
                ok: true,
                text: `# ${page.title} · ## ${sec.heading} (${page.relPath}, tổng ${body.length} chữ)\n\n${slice}${tailHint}`
            };
        }

        // Khi không chỉ định tiểu mục mà toàn văn vượt ngân sách, đưa mục lục tiểu mục trước rồi mới đưa đoạn phân trang, hướng dẫn đọc theo tiểu mục hoặc tìm trong trang khi cần
        if (content.length > PAGE_READ_BUDGET || offset > 0) {
            const parsed = parsePageMarkdown(content);
            const tocLines = parsed.sections.map((s) => {
                const len = (s.content || '').length;
                const linesCount = (s.content || '').split('\n').filter((l) => l.trim().startsWith('- ')).length;
                return `${s.heading}(${linesCount} mục/${len} chữ)`;
            });
            const header = `# ${page.title} (${page.relPath}, toàn văn tổng ${content.length} chữ)\nMục lục tiểu mục: ${tocLines.join(' | ') || 'không có'}\n\n`;
            const bodyBudget = Math.max(4000, PAGE_READ_BUDGET - header.length);
            const slice = content.slice(offset, offset + bodyBudget);
            const hasMore = offset + slice.length < content.length;
            const tailHint = hasMore
                ? `\n… (đã hiển thị ${offset}–${offset + slice.length} / tổng ${content.length} chữ; hãy dùng read_page(section="tên tiểu mục"), offset=${offset + slice.length} hoặc grep_page để đọc kỹ phần còn lại)`
                : '';
            return { ok: true, text: `${header}${slice}${tailHint}` };
        }

        return { ok: true, text: `# ${page.title} (${page.relPath})\n\n${content}` };
    }

    async _grepPage(args) {
        const page = this._resolvePage(String(args.page || ''));
        if (!page) return { ok: false, text: `Không tìm thấy trang: ${args.page}` };
        const pattern = String(args.pattern || args.query || '').trim();
        if (!pattern) return { ok: false, text: 'grep_page cần tham số pattern' };
        const files = await this._headFiles();
        const content = this._latestContentFor(page.relPath, files) ?? '';
        if (!content) return { ok: false, text: `Trang "${page.title}" tạm thời không đọc được nội dung` };

        const needle = pattern.toLowerCase();
        const lines = content.split('\n');
        let currentHeading = 'Frontmatter/Phần đầu';
        const hits = [];
        for (let i = 0; i < lines.length; i++) {
            const line = lines[i];
            const hm = line.match(/^##\s+(.+?)\s*$/);
            if (hm) currentHeading = hm[1].replace(/<!--\s*locked\s*-->/gi, '').trim();
            if (line.toLowerCase().includes(needle)) {
                hits.push(`[L${i + 1} · ${currentHeading}] ${line.trim()}`);
            }
        }
        if (!hits.length) {
            return { ok: true, text: `Trang "${page.title}" không có nội dung nào chứa "${pattern}"` };
        }
        const shown = hits.slice(0, 30);
        const tail = hits.length > shown.length ? `\n… (tổng cộng khớp ${hits.length} dòng, đã hiển thị ${shown.length} dòng đầu)` : '';
        return {
            ok: true,
            text: truncate(`Trang "${page.title}" khớp "${pattern}" tổng ${hits.length} dòng:\n${shown.join('\n')}${tail}`, TOOL_RESULT_BUDGET)
        };
    }

async _readRaw(args) {
const start = Math.max(0, Math.floor(Number(args.startFloor) || 0));
const end = Math.max(start, Math.floor(Number(args.endFloor) || start));
if (end - start > 200) return { ok: false, text: 'Mỗi lần đọc tối đa 200 tầng, hãy thu hẹp phạm vi'};
if (!this.deps.readRawRange) return { ok: false, text: 'Môi trường hiện tại không đọc được tầng gốc'};
const text = await this.deps.readRawRange(start, end);
if (!text) return { ok: false, text: `F${start}-F${end} không có bản ghi gốc nào đọc được`};
return { ok: true, text: truncate(text, TOOL_RESULT_BUDGET)};
}

/** Tính kết quả ghi (chưa ghi xuống đĩa): trả về {files, preview} hoặc {error}. */
_computeWrite(tool, args, currentContent) {
const page = this._resolvePage(String(args.page || ''));
if (!page) return { error: `Không tìm thấy trang: ${args.page}`};
if (isPageLocked(parsePageMarkdown(currentContent || ''))) return { error: `Trang "${page.title}" đã khóa, từ chối sửa` };
return { page};
}

async _write(tool, args) {
const permission = this.deps.permission || 'ask';
if (permission === 'readonly') {
return { ok: false, text: 'Hiện đang ở quyền "Chỉ đọc", trợ lý bảo trì không thể sửa Wiki. Hãy bảo người dùng đổi quyền rồi thử lại.'};
}
const files0 = await this._headFiles();
        const probe = this._resolvePage(String(args.page || ''));
        if (!probe) return { ok: false, text: `Không tìm thấy trang: ${args.page}` };
        const baseContent = this._latestContentFor(probe.relPath, files0);
        if (typeof baseContent !== 'string') {
            return { ok: false, text: `Không đọc được nội dung hiện tại của trang: ${probe.relPath}` };
        }
        const { page, error } = this._computeWrite(tool, args, baseContent);
        if (error) return { ok: false, text: error };
        if (tool === 'delete_page' && (page.relPath.startsWith('wiki/_meta/') || !page.relPath.startsWith('wiki/'))) {
            return { ok: false, text: `Cấm xóa trang metadata lõi: ${page.relPath}` };
        }
        const built = buildEditedContent(tool, args, baseContent);
if (built.error) return { ok: false, text: built.error};
const preview = built.preview;
if (permission === 'ask') {
const pending = {
id: `pw${++this._pendingSeq}`,
tool,
args: JSON.parse(JSON.stringify(args || {})),
pageTitle: page.title,
relPath: page.relPath,
newContent: built.newContent,
preview
};
this.pendingWrites.push(pending);
return {
ok: true,
pending: pending.id,
text: `Sửa đổi đã được thêm vào danh sách chờ xác nhận (${page.title}): ${preview}. Người dùng sẽ xác nhận gộp một lần sau khi lượt này kết thúc, bạn đừng dừng lại chờ —— hãy tiếp tục hoàn tất phần tra/sửa còn lại, làm xong hết rồi tổng hợp mọi sửa đổi chờ xác nhận trong câu trả lời cuối cùng.`
};
}
await this.deps.saveFiles({ [page.relPath]: built.newContent}, `Trợ lý bảo trì: ${preview}`);
return { ok: true, text: `Đã sửa và lưu (${page.title}): ${preview}. Sửa đổi này là một commit phiên bản độc lập, có thể khôi phục trong Cỗ máy thời gian.`};
}

/** Mức ask: sau khi người dùng xác nhận, áp lại sửa đổi này dựa trên HEAD mới nhất hiện tại rồi ghi xuống, tránh nhiều sửa đổi chờ xác nhận trên cùng trang ghi đè lẫn nhau. */
async confirmPendingWrite(id) {
const idx = this.pendingWrites.findIndex((p) => p.id === id);
if (idx < 0) return { ok: false, text: 'Sửa đổi chờ xác nhận này không còn tồn tại'};
const [pending] = this.pendingWrites.splice(idx, 1);
const headFiles = await this._headFiles();
const currentContent = headFiles?.[pending.relPath];
let contentToSave = pending.newContent;
if (typeof currentContent === 'string') {
const lockCheck = this._computeWrite(pending.tool, pending.args, currentContent);
if (lockCheck.error) return { ok: false, text: `Ghi sau xác nhận thất bại: ${lockCheck.error}` };
const reapplied = buildEditedContent(pending.tool, pending.args, currentContent);
if (reapplied.error) {
return { ok: false, text: `Nội dung trang đã thay đổi, không thể phát lại sửa đổi này một cách an toàn (${reapplied.error})` };
}
contentToSave = reapplied.newContent;
}
await this.deps.saveFiles({ [pending.relPath]: contentToSave}, `Trợ lý bảo trì: ${pending.preview}`);
return { ok: true, text: `Đã sửa theo xác nhận "${pending.pageTitle}": ${pending.preview}`};
}

rejectPendingWrite(id) {
const idx = this.pendingWrites.findIndex((p) => p.id === id);
if (idx < 0) return { ok: false, text: 'Sửa đổi chờ xác nhận này không còn tồn tại'};
const [pending] = this.pendingWrites.splice(idx, 1);
return { ok: true, text: `Đã bỏ sửa đổi đối với "${pending.pageTitle}": ${pending.preview}`};
}
}

/** Hàm thuần: theo công cụ ghi, tính ra phiên bản mới của nội dung trang + bản xem trước người đọc được (có thể unit test). */
export function buildEditedContent(tool, args, oldContent) {
const parsed = parsePageMarkdown(oldContent);
if (tool === 'delete_page') {
    const reason = String(args.reason || 'Dọn mục từ mồ côi hoặc trùng lặp').trim();
    return { newContent: null, preview: `Xóa trang mục từ: ${reason}` };
}
if (tool === 'replace_text') {
const oldText = String(args.oldText || '');
const newText = String(args.newText || '');
if (!oldText) return { error: 'replace_text cần oldText'};
if (!oldContent.includes(oldText)) return { error: `Không tìm thấy đoạn nguyên văn này trong trang, không thể thay thế: "${oldText.slice(0, 60)}…"`};
if (oldContent.split(oldText).length > 2) return { error: 'Đoạn nguyên văn này xuất hiện nhiều lần trong trang, hãy đưa oldText dài hơn để định vị chính xác'};
// Kiểm tra bảo vệ tiểu mục đã khóa: tuyệt không cho replace_text vượt khóa tiểu mục để viết lại nội dung đã khóa
const hitPos = oldContent.indexOf(oldText);
const hitEnd = hitPos + oldText.length;
const fmEnd = oldContent.startsWith('---') ? oldContent.indexOf('\n---', 3) : -1;
if (fmEnd > 0 && hitPos < fmEnd + 4 && /\blocked(_sections)?\s*:/i.test(oldText)) {
return { error: 'Từ chối sửa metadata khóa của trang qua replace_text' };
}
for (const sec of parsed.sections || []) {
if (!sec.locked) continue;
const headingToken = `## ${sec.heading}`;
const secStart = oldContent.indexOf(headingToken);
if (secStart < 0) continue;
const nextHeading = oldContent.indexOf('\n## ', secStart + headingToken.length);
const secEnd = nextHeading >= 0 ? nextHeading : oldContent.length;
if (hitPos < secEnd && hitEnd > secStart) {
return { error: `Tiểu mục "${sec.heading}" đã khóa, từ chối sửa` };
}
}
return {
newContent: oldContent.replace(oldText, newText),
preview: `Đổi "${oldText.slice(0, 50)}…" thành "${newText.slice(0, 50)}…"`
};
}
const heading = String(args.heading || '').trim();
if (!heading) return { error: `${tool} cần heading`};
const sec = parsed.sections.find((s) => s.heading === heading);
if (!sec) return { error: `Trang không có tiểu mục "${heading}"`};
if (sec.locked) return { error: `Tiểu mục "${heading}" đã khóa, từ chối sửa`};
if (tool === 'edit_section') {
const content = String(args.content || '');
sec.content = content;
return {
newContent: serializePageMarkdown(parsed),
preview: `Viết lại tiểu mục "${heading}" (nội dung mới ${content.length} chữ)`
};
}
if (tool === 'delete_bullets') {
const matchText = String(args.matchText || '').trim();
if (!matchText) return { error: 'delete_bullets cần matchText'};
const lines = String(sec.content || '').split('\n');
const kept = lines.filter((l) =>!(l.trim().startsWith('- ') && l.includes(matchText)));
const removed = lines.length - kept.length;
if (!removed) return { error: `"${heading}" không có mục nào chứa "${matchText.slice(0, 40)}"`};
sec.content = kept.join('\n');
return {
newContent: serializePageMarkdown(parsed),
preview: `Xóa khỏi "${heading}" ${removed} mục chứa "${matchText.slice(0, 40)}"`
};
}
return { error: `Công cụ ghi không xác định: ${tool}`};
}

/**
* Chạy một lượt tin nhắn người dùng: lắp ngữ cảnh → vòng lặp nhiều lượt model/công cụ → trả về {reply, activities}.
* callModel(messages) -> Promise<string> do host tiêm vào (gắn với profile model phụ).
* session.messages là mảng có thể thay đổi, hàm này sẽ nối thêm các bản ghi user/assistant/tool vào đó.
*/
export async function runAgentTurn({ session, userText, callModel, tools, onActivity = null, maxRounds = AGENT_MAX_TOOL_ROUNDS}) {
session.messages.push({ role: 'user', content: String(userText || ''), ts: Date.now()});
const activities = [];
const note = (text) => {
activities.push(text);
if (onActivity) { try { onActivity(text);} catch { /* Callback UI không ảnh hưởng luồng chính */}}
};
for (let round = 0; round < maxRounds; round++) {
const messages = buildAgentMessages(session);
const raw = await callModel(messages);
const call = parseAgentToolCall(raw);
if (!call) {
const reply = String(raw || '').replace(/<think>[\s\S]*?<\/think>/gi, '').trim() || '(trợ lý không trả về nội dung)';
session.messages.push({ role: 'assistant', content: reply, ts: Date.now()});
return { reply, activities};
}
note(`Gọi công cụ ${call.tool}`);
const result = await tools.run(call.tool, call.args || {});
session.messages.push({
role: 'tool',
content: result.text,
tool: call.tool,
callJson: JSON.stringify({ tool: call.tool, args: call.args || {} }),
pending: result.pending || null,
ts: Date.now()
});
note(result.ok? `Công cụ ${call.tool} hoàn tất`: `Công cụ ${call.tool} không thành công: ${result.text.slice(0, 60)}`);
}
const reply = 'Lượt tra/sửa này hơi nhiều bước, tôi tạm dừng ở đây. Những gì đã tra được đều nằm trong phiên, bạn có thể bảo tôi làm tiếp.';
session.messages.push({ role: 'assistant', content: reply, ts: Date.now()});
return { reply, activities};
}

/** Lắp messages gửi model: system prompt + lịch sử phiên (khôi phục lệnh gọi công cụ của assistant và giữ nghiêm thứ tự xen kẽ user/assistant). */
export function buildAgentMessages(session) {
const rawMsgs = [{ role: 'system', content: AGENT_SYSTEM_PROMPT }];
for (const m of session.messages) {
if (m.role === 'user') {
rawMsgs.push({ role: 'user', content: m.content });
} else if (m.role === 'assistant') {
rawMsgs.push({ role: 'assistant', content: m.content });
} else if (m.role === 'tool') {
if (m.callJson) rawMsgs.push({ role: 'assistant', content: m.callJson });
rawMsgs.push({ role: 'user', content: `[Công cụ ${m.tool || 'tool'} trả về]\n${m.content}` });
}
}
// Gộp các tin nhắn liền kề cùng vai trò, bảo đảm tương thích các backend API kiểm tra nghiêm thứ tự xen kẽ user/assistant
const messages = [];
for (const msg of rawMsgs) {
const prev = messages[messages.length - 1];
if (prev && prev.role === msg.role && msg.role !== 'system') {
prev.content = `${prev.content}\n\n${msg.content}`;
} else {
messages.push({ ...msg });
}
}
return messages;
}

/** Số ký tự ngữ cảnh của phiên (dùng cho chức năng "xem số ký tự ngữ cảnh" của UI): system prompt + toàn bộ tin nhắn. */
export function agentContextChars(session) {
let total = AGENT_SYSTEM_PROMPT.length;
for (const m of session.messages) total += String(m.content || '').length;
return total;
}

export function createAgentSession(title = '') {
const now = Date.now();
return {
id: `s${now.toString(36)}${Math.floor(Math.random() * 1e4).toString(36)}`,
title: title || `Phiên${new Date(now).toLocaleString()}`,
createdAt: now,
updatedAt: now,
messages: []
};
}
