// Đường ghi Step 0 & Step 1: tạo lát cắt lô gốc chỉ-đọc, ghép động ràng buộc tự định nghĩa + trích xuất theo JSON Schema đã khóa và kiểm tra chặt

import { DEFAULT_PROMPTS, DEFAULT_STRIP_TAGS, LOCKED_EXTRACTION_SCHEMA, resolveExtractDetailPreset } from '../config/defaults.js';
import { hash8 } from '../storage/mini-vcs.js';
import { isCompilableMessage } from '../engine/floors.js';
import { parsePageMarkdown, parseSectionBullets } from '../engine/markdown-ast.js';

export const VALID_REALITIES = new Set([
    'fact',
    'dream',
    'imagination',
    'lie',
    'rumor',
    'flashback'
]);

export const VALID_CATEGORIES = new Set([
    'character',
    'location',
    'faction',
    'item',
    'lore'
]);

export function padFloor(n) {
    return String(Math.max(0, Number(n) || 0)).padStart(4, '0');
}

export function makeBatchId(startFloor, endFloor) {
    return `F${padFloor(startFloor)}-F${padFloor(endFloor)}`;
}

export function makeRawRelPath(startFloor, endFloor) {
    return `raw/chats/f${padFloor(startFloor)}-${padFloor(endFloor)}.md`;
}

export function computeMessageUid(msg) {
    const stamp = String(msg?.send_date || msg?.timestamp || 'nodate').replace(/\s+/g, '_');
    return `${stamp}_${hash8(msg?.mes || msg?.content || '')}`;
}

function escapeRegExp(s) {
    return String(s || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Làm sạch các thẻ đóng tự định nghĩa trong một tầng RP của Tavern (vd. <think_nya>, <UpdateVariable>, <comment>), <style>/<script> và thẻ HTML thừa
export function sanitizeRpMessageForCompile(rawText, { maxCharsPerFloor = 0, stripTags = DEFAULT_STRIP_TAGS } = {}) {
    let s = String(rawText || '');
    // 1. Luôn bóc bảng style, script và chú thích HTML
    s = s.replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '');
    s = s.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
    s = s.replace(/<!--[\s\S]*?-->/g, '');

    // 2. Bóc chính xác theo danh sách thẻ đóng tự định nghĩa do người dùng cấu hình (hỗ trợ cặp đóng <tag>...</tag>, tự đóng <tag/> và tiền tố đại diện như think*)
    const tags = Array.isArray(stripTags) && stripTags.length > 0 ? stripTags : DEFAULT_STRIP_TAGS;
    for (const rawTag of tags) {
        const clean = String(rawTag || '').trim().replace(/^<\/?|\/?>$/g, '');
        if (!clean) continue;
        const pattern = clean.endsWith('*')
            ? `${escapeRegExp(clean.slice(0, -1))}[a-zA-Z0-9_-]*`
            : escapeRegExp(clean);
        // Bóc khối cặp đóng trước (hỗ trợ thẻ think chưa đóng sót tới cuối văn bản)
        const pairRe = new RegExp(`<(${pattern})\\b[^>]*>[\\s\\S]*?<\\/\\1>`, 'gi');
        s = s.replace(pairRe, '');
        // Rồi bóc thẻ tự đóng, vd. <StatusPlaceHolderImpl/>
        const selfCloseRe = new RegExp(`<${pattern}\\b[^>]*\\/?>`, 'gi');
        s = s.replace(selfCloseRe, '');
    }

    // 3. Đổi thẻ HTML cấp khối thành xuống dòng, bóc các thẻ nội tuyến còn lại và giữ nội dung chữ
    s = s.replace(/<\/?(?:div|p|br|tr|li|section|article|header|footer|h[1-6])[^>]*>/gi, '\n');
    s = s.replace(/<[^>]+>/g, ' ');

    // 4. Dọn khoảng trắng và dòng trống thừa
    s = s.replace(/[ \t]{2,}/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
    // maxCharsPerFloor = 0 (mặc định) nghĩa là không cắt: giữ trọn nguyên văn tầng cho model phụ, tránh mất nội dung
    if (maxCharsPerFloor > 0 && s.length > maxCharsPerFloor) {
        const head = Math.floor(maxCharsPerFloor * 0.65);
        const tail = maxCharsPerFloor - head;
        s = `${s.slice(0, head)}\n… (tầng này quá dài, đã tự lược bỏ phần trình bày thừa ở giữa) …\n${s.slice(-tail)}`;
    }
    return s;
}

// Step 0: tuần tự hóa lát cắt các tầng đã chọn thành raw/chats/fXXXX-YYYY.md chỉ-đọc
export function formatRawBatchMarkdown(messages, startFloor, endFloor, { sanitize = false, stripTags = DEFAULT_STRIP_TAGS } = {}) {
    const lines = [
        `# Raw Chat Slice ${makeBatchId(startFloor, endFloor)}`,
        ''
    ];
    for (let floor = startFloor; floor <= endFloor; floor++) {
        const msg = messages[floor - 1]; // Số tầng 1-based ứng với chỉ số mảng 0-based
        if (!isCompilableMessage(msg)) continue; // Tầng /hide (is_system) cũng là hội thoại bình thường, bắt buộc biên soạn; chỉ bỏ qua tin rỗng và chú thích của Tavern
        const speaker = String(msg.name || (msg.is_user ? 'Nhân vật chính' : 'Nhân vật')).trim();
        const uid = computeMessageUid(msg);
        const rawBody = String(msg.mes || msg.content || '').trim();
        const body = sanitize ? sanitizeRpMessageForCompile(rawBody, { stripTags }) : rawBody;
        lines.push(`## F${padFloor(floor)} | ${speaker} | ${uid}`);
        lines.push(body);
        lines.push('');
    }
    return lines.join('\n');
}

export function buildEntityBriefTable(vaultManager, maxItems = 120, filesByRelPath = null) {
    const pages = vaultManager?.mainVault ? vaultManager.mainVault.listPages() : [];
    const filtered = pages.filter((p) => p.category !== '_meta' && p.category !== 'episode' && p.category !== 'arc' && p.category !== 'archive');
    if (filtered.length === 0) return '(Kho tri thức hiện chưa có thực thể nào, hãy trích xuất các thực thể cốt lõi theo cốt truyện)';

    const clip = (t, n) => {
        const x = String(t || '').replace(/\s+/g, ' ').trim();
        return x.length > n ? `${x.slice(0, n)}…` : x;
    };
    // Trang nhân vật kèm hiện trạng "Trạng thái hiện tại / Quan hệ nhân vật / Ước hẹn chưa thực hiện": model thấy được giá trị cũ mới phát hiện quan hệ đã lạc hậu và phát lệnh cập nhật
    // (lưu ý WASM listPages trả rel_path dạng snake_case, bắt buộc tương thích cả relPath và rel_path).
    const stateLines = (page) => {
        if (!filesByRelPath || page.category !== 'character') return '';
        const rel = page.relPath || page.rel_path || '';
        const content = rel ? filesByRelPath[rel] : '';
        if (!content) return '';
        try {
            const parsed = parsePageMarkdown(content);
            const out = [];
            const stateSec = parsed.sections.find((x) => x.heading === 'Trạng thái hiện tại');
            if (stateSec) {
                const items = parseSectionBullets(stateSec.content).slice(0, 3).map((b) => clip(b, 56));
                if (items.length) out.push(`Hiện trạng: ${items.join('; ')}`);
            }
            const relSec = parsed.sections.find((x) => x.heading === 'Quan hệ nhân vật');
            if (relSec) {
                const items = parseSectionBullets(relSec.content).slice(0, 5).map((b) => clip(b, 56));
                if (items.length) out.push(`Quan hệ: ${items.join('; ')}`);
            }
            const promSec = parsed.sections.find((x) => x.heading === 'Ước hẹn chưa thực hiện');
            if (promSec) {
                const items = parseSectionBullets(promSec.content).slice(0, 3).map((b) => clip(b, 56));
                if (items.length) out.push(`Ước hẹn chưa xong: ${items.join('; ')}`);
            }
            return out.length ? `\n  ${out.join('\n  ')}` : '';
        } catch { return ''; }
    };

    return filtered
        .slice(0, maxItems)
        .map((p) => {
            const aliases = p.aliases?.length ? ` | Biệt danh: ${p.aliases.join(', ')}` : '';
            const sum = p.summary ? ` — ${p.summary}` : '';
            return `- [${p.category}] ${p.title}${aliases}${sum}${stateLines(p)}`;
        })
        .join('\n');
}

export function buildExtractionMessages({ rawBatch, batchId, entityIndex, settings }) {
    const tpl = settings?.prompts?.templates?.extract || DEFAULT_PROMPTS.extract;
    const customRules = (settings?.prompts?.customRules || '').trim() || '(không có ràng buộc tự định nghĩa bổ sung)';

    // Mức chi tiết (điện tín/tự sự/chi tiết) quyết định chỉ thị độ dài ở cuối; mẫu và ràng buộc tự định nghĩa của người dùng vẫn có hiệu lực như thường
    const detailPreset = resolveExtractDetailPreset(settings);
    const userContent = tpl
        .replaceAll('{{custom_rules}}', customRules)
        .replaceAll('{{entity_index}}', entityIndex)
        .replaceAll('{{batch_id}}', batchId)
        .replaceAll('{{raw_batch}}', rawBatch) +
        `\n\nChỉ xuất một đối tượng JSON hợp lệ duy nhất, không kèm giải thích và rào code. Toàn bộ nội dung văn bản (summary, value, text, detail…) viết bằng tiếng Việt; tên riêng giữ đúng như trong nguyên văn và bảng thực thể. Chế độ viết: ${detailPreset.label}. ${detailPreset.tailInstruction}\n${detailPreset.styleRule}`;

    const systemContent = [
        'Chỉ trả về một đối tượng JSON hợp lệ duy nhất, không xuất văn bản giải thích, quá trình suy nghĩ hay rào code thừa.',
        'Ràng buộc trường:\n1. set_status chỉ cho phép alive / dead / missing / sealed, cấm ghi câu cốt truyện.\n2. field của set_state cố định chọn một trong Trạng thái / Thể trạng / Vị trí / Mục tiêu / Tiến độ, chỉ ghi trạng thái vẫn còn duy trì khi lô này kết thúc, không ghi hành động tức thời một lần.\n3. set_relation đối chiếu bảng tóm tắt thực thể, khi quan hệ rõ ràng sâu thêm hoặc thay đổi thì cập nhật thành quan hệ thực tế lúc lô này kết thúc.\n4. foreshadowing_ops đồng thời ghi các ước hẹn dài hạn giữa nhân vật, ghi rõ đối tượng liên quan, thực hiện xong thì phát resolve.\n5. Không lập new_entities cho nhóm vô danh hoặc người qua đường xuất hiện một lần.\n6. Mọi floor điền số tầng tuyệt đối trong tiêu đề nguyên văn, cấm điền số thứ tự tương đối trong lô.',
        'Khế ước JSON Schema tầng đáy:',
        LOCKED_EXTRACTION_SCHEMA
    ].join('\n\n');

    return [
        { role: 'system', content: systemContent },
        { role: 'user', content: userContent }
    ];
}

function extractJsonObjectText(rawText) {
    let s = String(rawText || '').trim();
    // Bóc đoạn suy luận <think>...</think> mà model có thể kèm theo
    s = s.replace(/<(?:think|thinking)>[\s\S]*?<\/(?:think|thinking)>/gi, '').trim();
    const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fence) {
        s = fence[1].trim();
    } else if (/^```(?:json)?/i.test(s)) {
        // Khi bị cắt cụt có thể chỉ có ```json ở đầu mà không có ``` ở cuối
        s = s.replace(/^```(?:json)?\s*/i, '').trim();
    }
    const firstBrace = s.indexOf('{');
    if (firstBrace >= 0) {
        const lastBrace = s.lastIndexOf('}');
        // Nếu đóng trọn vẹn thì lấy tới dấu } cuối cùng, nếu không thì giữ từ { tới cuối để bộ sửa cắt cụt xử lý
        s = lastBrace > firstBrace ? s.slice(firstBrace) : s.slice(firstBrace);
    }
    return s;
}

// Bộ sửa tự đóng JSON bị cắt cụt: cứu phần tiền tố hợp lệ khi đầu ra của model chạm max_tokens và bị cắt ở cuối
export function repairTruncatedJson(rawText) {
    let s = extractJsonObjectText(rawText);
    if (!s) throw new Error('Model trả về nội dung rỗng (hãy kiểm tra API Key, ID model và cấu hình Max Tokens)');

    // Thử phân tích trực tiếp trước (có dung sai nhỏ là bỏ dấu phẩy thừa ở cuối)
    try {
        return JSON.parse(s);
    } catch {
        // Nếu cuối có thừa chữ không phải JSON, cắt tới dấu } cuối cùng rồi thử lại
        const lastBrace = s.lastIndexOf('}');
        if (lastBrace > 0) {
            try {
                return JSON.parse(s.slice(0, lastBrace + 1));
            } catch {
                // Tiếp tục đi theo nhánh sửa cắt cụt
            }
        }
    }

    // Quét chuỗi và ngăn xếp lồng nhau, ghi lại vị trí biên an toàn cuối cùng và tự bổ sung các dấu ngoặc đóng còn thiếu
    let inStr = false;
    let escaped = false;
    const stack = [];
    for (let i = 0; i < s.length; i++) {
        const ch = s[i];
        if (inStr) {
            if (escaped) {
                escaped = false;
            } else if (ch === '\\') {
                escaped = true;
            } else if (ch === '"') {
                inStr = false;
            }
            continue;
        }
        if (ch === '"') {
            inStr = true;
        } else if (ch === '{' || ch === '[') {
            stack.push(ch);
        } else if (ch === '}' && stack[stack.length - 1] === '{') {
            stack.pop();
        } else if (ch === ']' && stack[stack.length - 1] === '[') {
            stack.pop();
        }
    }

    // Ưu tiên lùi về cuối một đối tượng đầy đủ `},`, tránh giữ đối tượng đuôi khuyết trường; thứ đến `],` / `",`, cuối cùng chốt chặn bằng cách bổ sung nửa câu
    const candidates = [];
    let cutObj = s;
    for (let tries = 0; tries < 4; tries++) {
        const idx = cutObj.lastIndexOf('},');
        if (idx <= 0) break;
        cutObj = cutObj.slice(0, idx + 1);
        candidates.push(cutObj);
    }
    let cutAny = s;
    for (let tries = 0; tries < 4; tries++) {
        const idx = Math.max(cutAny.lastIndexOf('],'), cutAny.lastIndexOf('",'));
        if (idx <= 0) break;
        cutAny = cutAny.slice(0, idx + 1);
        candidates.push(cutAny);
    }
    let trimmed = s;
    if (inStr) {
        trimmed = trimmed.replace(/\\+$/, '') + '"';
    }
    candidates.push(trimmed);

    for (const cand of candidates) {
        // Tính lại ngăn xếp chưa đóng của chuỗi ứng viên này rồi đóng lại
        let cInStr = false;
        let cEsc = false;
        const cStack = [];
        for (let i = 0; i < cand.length; i++) {
            const ch = cand[i];
            if (cInStr) {
                if (cEsc) cEsc = false;
                else if (ch === '\\') cEsc = true;
                else if (ch === '"') cInStr = false;
                continue;
            }
            if (ch === '"') cInStr = true;
            else if (ch === '{' || ch === '[') cStack.push(ch);
            else if (ch === '}' && cStack[cStack.length - 1] === '{') cStack.pop();
            else if (ch === ']' && cStack[cStack.length - 1] === '[') cStack.pop();
        }
        let fixed = cand.trim().replace(/,\s*$/, '');
        if (cInStr) fixed = fixed.replace(/\\+$/, '') + '"';
        // Dọn mảnh "key": treo lơ lửng ở cuối
        fixed = fixed.replace(/,\s*"[^"]*"\s*:\s*$/, '');
        fixed = fixed.replace(/,\s*$/, '');
        for (let j = cStack.length - 1; j >= 0; j--) {
            fixed += cStack[j] === '{' ? '}' : ']';
        }
        try {
            const parsed = JSON.parse(fixed);
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                return parsed;
            }
        } catch {
            // Thử điểm cắt an toàn sớm hơn tiếp theo
        }
    }

    const sample = String(rawText || '').slice(0, 180).replace(/\s+/g, ' ');
    throw new Error(
        `JSON do model phụ trả về không đầy đủ hoặc sai định dạng (nguyên nhân thường gặp: nguyên văn các tầng trong một lô quá dài khiến đầu ra chạm Max Tokens và bị cắt, nên đặt độ rộng mỗi lô 5–10 tầng hoặc nâng Max Tokens lên 8192). Đoạn trả về: ${sample}`
    );
}

export function parseAndValidateChangeset(rawText, fallbackBatchId = '') {
    const obj = typeof rawText === 'string'
        ? repairTruncatedJson(rawText)
        : rawText;

    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
        throw new Error('Kết quả model phụ trả về không phải đối tượng JSON hợp lệ');
    }

    const toStrArr = (v) => (Array.isArray(v) ? v.map((x) => String(x || '').trim()).filter(Boolean) : []);

    const events = Array.isArray(obj.events)
        ? obj.events
            .filter((e) => e && typeof e === 'object' && e.summary)
            .map((e) => {
                const rawReality = String(e.reality || 'fact').trim().toLowerCase();
                return {
                    floor: Number(e.floor) || 0,
                    // Mọi reality không xác định tuyệt đối không coi là fact, hạ xuống rumor để giữ chốt chống ảo giác
                    reality: VALID_REALITIES.has(rawReality) ? rawReality : 'rumor',
                    actors: toStrArr(e.actors),
                    witnesses: toStrArr(e.witnesses),
                    summary: String(e.summary || '').trim(),
                    importance: Math.min(5, Math.max(1, Number(e.importance) || 3))
                };
            })
        : [];

    const entity_ops = Array.isArray(obj.entity_ops)
        ? obj.entity_ops
            .filter((op) => op && typeof op === 'object' && op.entity && op.op)
            .map((op) => ({
                entity: String(op.entity).trim(),
                category: VALID_CATEGORIES.has(String(op.category || '').toLowerCase())
                    ? String(op.category).toLowerCase()
                    : 'character',
                op: String(op.op).trim().toLowerCase(),
                field: String(op.field || '').trim(),
                target: String(op.target || '').trim(),
                from: String(op.from || '').trim(),
                value: String(op.value || '').trim(),
                floor: Number(op.floor) || 0
            }))
        : [];

    const new_entities = Array.isArray(obj.new_entities)
        ? obj.new_entities
            .filter((ne) => ne && typeof ne === 'object' && ne.name)
            .map((ne) => ({
                name: String(ne.name).trim(),
                category: VALID_CATEGORIES.has(String(ne.category || '').toLowerCase())
                    ? String(ne.category).toLowerCase()
                    : 'lore',
                aliases: toStrArr(ne.aliases),
                summary: String(ne.summary || '').trim(),
                first_floor: Number(ne.first_floor) || 0
            }))
        : [];

    const foreshadowing_ops = Array.isArray(obj.foreshadowing_ops)
        ? obj.foreshadowing_ops
            .filter((f) => f && typeof f === 'object' && (f.text || f.id))
            .map((f) => ({
                op: String(f.op || 'open').toLowerCase() === 'resolve' ? 'resolve' : 'open',
                id: String(f.id || `fs-${Date.now().toString(36).slice(-4)}`).trim(),
                text: String(f.text || '').trim(),
                floor: Number(f.floor) || 0
            }))
        : [];

    const conflicts = Array.isArray(obj.conflicts)
        ? obj.conflicts.map((c) => (typeof c === 'string'
            ? { entity: '', floor: 0, detail: c }
            : {
                entity: String(c?.entity || '').trim(),
                floor: Number(c?.floor) || 0,
                detail: String(c?.detail || c?.message || '').trim()
            })).filter((c) => c.detail)
        : [];

    return {
        batch_id: String(obj.batch_id || fallbackBatchId).trim(),
        story_time: {
            start: String(obj.story_time?.start || '').trim(),
            end: String(obj.story_time?.end || '').trim()
        },
        locations: toStrArr(obj.locations),
        episode_summary: String(obj.episode_summary || '').trim(),
        active_cast: toStrArr(obj.active_cast),
        events,
        entity_ops,
        new_entities,
        foreshadowing_ops,
        conflicts
    };
}
