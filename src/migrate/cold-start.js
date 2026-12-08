// Trình hướng dẫn khởi động nguội cho bản lưu cũ: dò thẻ tóm tắt/mỏ neo sẵn có của XiaoBaiX, quét trước thực thể ứng viên, sinh manh mối đối chiếu và kế hoạch chạy lô có thể tiếp tục từ điểm dừng

import { padFloor } from '../write-path/extractor.js';
import { isCompilableMessage } from '../engine/floors.js';

// Tự dò thẻ tóm tắt lịch sử của XiaoBaiX (hoặc plugin tóm tắt tương tự) trong chat_metadata của SillyTavern và nội dung tin nhắn
export function detectLegacyXiaoBaiXData({ chatMetadata = {}, messages = [] } = {}) {
    const cards = [];

    // 1. Kiểm tra các khóa gắn tóm tắt/mỏ neo thường gặp trong chat_metadata
    const candidateKeys = ['xiaobaix', 'xbx', 'summary', 'summaries', 'memory_cards', 'anchors', 'chat_summary'];
    for (const key of candidateKeys) {
        const val = chatMetadata?.[key];
        if (!val) continue;
        if (Array.isArray(val)) {
            val.forEach((item, idx) => {
                const text = typeof item === 'string' ? item : (item?.content || item?.summary || item?.text || JSON.stringify(item));
                if (text && text.trim()) {
                    cards.push({
                        id: `${key}-${idx + 1}`,
                        floor: Number(item?.floor || item?.mesId || 0),
                        source: `chat_metadata.${key}`,
                        text: text.trim()
                    });
                }
            });
        } else if (typeof val === 'object') {
            const list = val.cards || val.summaries || val.anchors || val.items || [];
            if (Array.isArray(list)) {
                list.forEach((item, idx) => {
                    const text = typeof item === 'string' ? item : (item?.content || item?.summary || item?.text || JSON.stringify(item));
                    if (text && text.trim()) {
                        cards.push({
                            id: `${key}-${idx + 1}`,
                            floor: Number(item?.floor || item?.mesId || 0),
                            source: `chat_metadata.${key}`,
                            text: text.trim()
                        });
                    }
                });
            }
        }
    }

    // 2. Quét các khối tóm tắt ẩn trong tin nhắn (vd. <summary>...</summary> hoặc <memory_card>...</memory_card>)
    const tagRe = /<(?:summary|memory_card|xbx_summary|story_summary)[^>]*>([\s\S]*?)<\/(?:summary|memory_card|xbx_summary|story_summary)>/gi;
    (messages || []).forEach((msg, idx) => {
        const text = String(msg?.mes || msg?.content || '');
        let m;
        while ((m = tagRe.exec(text)) !== null) {
            const body = m[1].trim();
            if (body) {
                cards.push({
                    id: `inline-f${idx + 1}`,
                    floor: idx + 1,
                    source: `F${padFloor(idx + 1)} tóm tắt nhúng`,
                    text: body
                });
            }
        }
    });

    return cards;
}

// Quét nhanh không cần LLM: người nói tần suất cao và thực thể danh từ riêng ứng viên trong chat cũ
export function prescanCandidateEntities(messages = [], { characterName = '', userName = '' } = {}) {
    const speakerCount = new Map();
    const mentionCount = new Map();

    // Trích danh xưng trong ngoặc hoặc các đoạn tên người/địa danh tần suất cao (heuristic nhẹ, chỉ để xem trước xác nhận trong trình hướng dẫn)
    const bracketRe = /「([^」]{2,8})」|【([^】]{2,8})】|\[\[([^\]]{2,16})\]\]/g;

    for (const msg of messages || []) {
        if (!isCompilableMessage(msg)) continue; // Tầng /hide là hội thoại bình thường, phải tham gia quét trước; chỉ bỏ qua tin rỗng và chú thích của Tavern
        const name = String(msg.name || '').trim();
        if (name) speakerCount.set(name, (speakerCount.get(name) || 0) + 1);

        const body = String(msg.mes || msg.content || '');
        let m;
        while ((m = bracketRe.exec(body)) !== null) {
            const term = (m[1] || m[2] || m[3] || '').trim();
            if (term.length >= 2 && term.length <= 12) {
                mentionCount.set(term, (mentionCount.get(term) || 0) + 1);
            }
        }
    }

    const candidates = [];
    const seen = new Set();

    const add = (name, category, hits) => {
        const clean = String(name || '').trim();
        if (!clean || seen.has(clean)) return;
        seen.add(clean);
        candidates.push({ name: clean, category, hits });
    };

    if (characterName) add(characterName, 'character', speakerCount.get(characterName) || 1);
    if (userName) add(userName, 'character', speakerCount.get(userName) || 1);

    for (const [name, cnt] of Array.from(speakerCount.entries()).sort((a, b) => b[1] - a[1])) {
        add(name, 'character', cnt);
    }
    for (const [term, cnt] of Array.from(mentionCount.entries()).sort((a, b) => b[1] - a[1]).slice(0, 20)) {
        if (cnt >= 2) add(term, 'lore', cnt);
    }

    return candidates;
}

export function formatLegacyCardsAsRawMarkdown(cards = []) {
    const lines = [
        '# Legacy XiaoBaiX Summary Cards (Read-Only Reference)',
        '',
        '> Ghi chú: nội dung dưới đây lấy từ các thẻ tóm tắt bản cũ dò được trong chat cũ, chỉ được lưu làm manh mối đối chiếu chỉ-đọc, không ghi đè trực tiếp nguyên văn khách quan.',
        ''
    ];
    for (const c of cards) {
        lines.push(`## ${c.id} | F${padFloor(c.floor)} | ${c.source}`);
        lines.push(c.text);
        lines.push('');
    }
    return lines.join('\n');
}

// Sinh "Phiếu kiểm tra xung đột thẻ XiaoBaiX vs nguyên văn"
export function buildLegacyConflictChecklist(legacyCards = [], vaultFiles = {}) {
    if (!legacyCards.length) return [];
    const checklist = [];
    const fullWikiText = Object.entries(vaultFiles)
        .filter(([k]) => k.startsWith('wiki/'))
        .map(([, v]) => v)
        .join('\n');

    for (const card of legacyCards.slice(0, 50)) {
        const hasDeathKeyword = /死亡|身亡|陨落|去世|战死/.test(card.text)
            || /(?<![\p{L}])(?:tử vong|đã chết|bị giết|qua đời|vẫn lạc|tử trận|hy sinh|hi sinh)(?![\p{L}])/iu.test(card.text);
        const hasDreamKeyword = /梦境|噩梦|幻觉|误以为|传闻|谎称/.test(card.text)
            || /(?<![\p{L}])(?:giấc mơ|mộng cảnh|ác mộng|ảo giác|tưởng nhầm|lầm tưởng|tin đồn|lời đồn|nói dối|bịa đặt)(?![\p{L}])/iu.test(card.text);
        if (hasDeathKeyword || hasDreamKeyword) {
            checklist.push({
                severity: 'INFO',
                code: 'LEGACY_CARD_CHECK',
                page_id: 'state',
                line_number: card.floor || 0,
                detail: `[Manh mối đối chiếu XiaoBaiX ${card.id}] có mô tả ${hasDeathKeyword ? 'chết/vẫn lạc' : ''}${hasDeathKeyword && hasDreamKeyword ? ' và ' : ''}${hasDreamKeyword ? 'mộng cảnh/tin đồn' : ''}, hãy kiểm tra có khớp với sự thật trong nguyên văn không: "${card.text.slice(0, 80)}”`
            });
        } else if (fullWikiText && card.text.length > 20 && !fullWikiText.includes(card.text.slice(0, 12))) {
            checklist.push({
                severity: 'INFO',
                code: 'LEGACY_CARD_UNMATCHED',
                page_id: 'timeline',
                line_number: card.floor || 0,
                detail: `[Manh mối đối chiếu XiaoBaiX ${card.id}] mô tả trong thẻ chưa trúng trực tiếp trong Wiki hiện tại, nên kiểm tra: "${card.text.slice(0, 70)}”`
            });
        }
    }
    return checklist;
}

// Khởi động nguội lập kho cho bản lưu cũ: khởi tạo khung -> tùy chọn lưu trữ manh mối XiaoBaiX -> sinh hàng đợi chạy lô có thể tiếp tục từ điểm dừng
export async function startColdStartWizard({
    vcs,
    jobQueue,
    messages = [],
    chatMetadata = {},
    characterName = 'Nhân vật',
    characterDescription = '',
    userName = 'Nhân vật chính',
    importLegacyCards = true,
    startFloor = 1,
    endFloor = null,
    batchSize = 20,
    persistMetadata = null
}) {
    const validFloors = messages.length;
    const targetEnd = Math.min(validFloors, Number(endFloor) || validFloors);
    const legacyCards = importLegacyCards ? detectLegacyXiaoBaiXData({ chatMetadata, messages }) : [];

    // 1. Khởi tạo kho nền cho khởi động nguội
    let commit = await vcs.initializeNewVault({
        characterName,
        characterDescription,
        userName
    });

    // 2. Nếu chọn nhập thẻ tóm tắt cũ làm manh mối đối chiếu, ghi vào raw/legacy_xiaobaix/cards.md chỉ-đọc
    if (legacyCards.length > 0) {
        const files = await vcs.readTreeFiles(commit.tree);
        files['raw/legacy_xiaobaix/cards.md'] = formatLegacyCardsAsRawMarkdown(legacyCards);
        commit = await vcs.createCommit({
            vaultId: commit.vaultId,
            parentId: commit.commitId,
            filesMap: files,
            floorRange: [0, 0],
            compiledThrough: 0,
            source: 'cold-start',
            summary: `Khởi động nguội: khởi tạo và lưu trữ ${legacyCards.length} thẻ đối chiếu XiaoBaiX`,
            activate: true
        });
    }

    const ptr = vcs.buildMetadataPointer(commit);
    if (chatMetadata && typeof chatMetadata === 'object') {
        chatMetadata.wikicore = ptr;
    }
    if (typeof persistMetadata === 'function') {
        await persistMetadata(ptr);
    }

    // 3. Đưa vào hàng đợi các tác vụ biên soạn theo lô (hỗ trợ tiếp tục từ điểm dừng, tạm dừng và khôi phục)
    const jobs = targetEnd >= startFloor
        ? await jobQueue.enqueueRange({
            startFloor,
            endFloor: targetEnd,
            batchSize,
            source: 'cold-start',
            autoStart: true
        })
        : [];

    return {
        commit,
        legacyCards,
        jobs
    };
}
