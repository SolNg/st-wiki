// Bộ làm mới tổng hợp hồ sơ nhân vật (Profile Synthesizer):
// Tách rời hoàn toàn khỏi trích xuất dòng chảy theo từng lô —— ghi theo lô chỉ lo ghi trung thực sự kiện và nguyên văn; thành phần này định kỳ hoặc theo yêu cầu, với các nhân vật đang hoạt động,
// đọc trọn "hồ sơ cũ + sự thật đã biết toàn bộ/gần đây (gồm trang lưu trữ) + quan hệ hai chiều trên trang nhân vật khác + phục bút chưa thu hồi",
// tổng hợp lại cả khối để cho ra 4 tiểu mục góc nhìn cốt lõi mới nhất, không mâu thuẫn, không khóa xác sống:
//   1. ## Thiết lập cốt lõi (thân phận dài hạn, năng lực, sư thừa, tính cách)
//   2. ## Trạng thái hiện tại (nghiêm ngặt 3–5 mục hiện trạng vẫn còn đúng lúc này, loại bỏ sự kiện tức thời đã hết hạn)
//   3. ## Quan hệ nhân vật (dựa trên tương tác mới nhất để định hình lại độ thân thiết thực và nhãn giai đoạn, khớp với ghi chép hai chiều)
//   4. ## Ước hẹn chưa thực hiện (lời hứa xa xưa/gần đây chưa thực hiện được giữ sống độc lập, tuyệt không bị nhật ký dòng chảy cuốn trôi)
//
// Ràng buộc an toàn:
// - Tuyệt không xóa sửa ## Sự thật đã biết, ## Bí mật, ## Ranh giới nhận thức, ## Ghi chép phi sự thật và *-archive.md;
// - Tuân thủ nghiêm khóa cả trang (locked) và khóa tiểu mục (locked_sections);
// - Do CompileJobQueue.runProfileSynthesisPass ghi vào kho bằng một commit độc lập (source: 'profile-sync'), có thể khôi phục bất cứ lúc nào.
import { resolveExtractDetailPreset } from '../config/defaults.js';

import {
    ensureSection,
    formatSectionBullets,
    isPageLocked,
    isSectionLocked,
    parsePageMarkdown,
    parseSectionBullets,
    serializePageMarkdown
} from '../engine/markdown-ast.js';
import { repairTruncatedJson } from './extractor.js';
import { VALID_ENTITY_STATUSES, canonicalStateField } from './merger.js';

export const PROFILE_SYNTH_SYSTEM_PROMPT = `Bạn là viên quan chỉnh lý hồ sơ nhân vật cho kho tri thức nhập vai trường kỳ.
Dựa trên sự thật lịch sử, tương tác gần đây của nhân vật này, ghi chép quan hệ mới nhất của người khác đối với họ và các phục bút chưa thu hồi, hãy viết lại hồ sơ tổng hợp của nhân vật tính tới tầng mới nhất.
Toàn bộ nội dung viết bằng tiếng Việt; tên riêng giữ đúng như trong dữ liệu.

Chỉ xuất một đối tượng JSON hợp lệ duy nhất, không kèm giải thích hay chữ thừa:
{
  "status": "alive | dead | missing | sealed",
  "summary": "giới thiệu định vị nhân vật không quá 50 chữ, thể hiện thân phận cốt lõi mới nhất",
  "core_profile": [
    "thiết lập thân phận, xuất thân, năng lực, sư thừa hoặc tính cách có hiệu lực lâu dài, 3-6 mục"
  ],
  "current_state": [
    {
      "field": "Trạng thái | Thể trạng | Vị trí | Mục tiêu | Tiến độ",
      "value": "hiện trạng mang tính duy trì vẫn còn đúng lúc này tính tới tầng mới nhất",
      "floor": 100
    }
  ],
  "relations": [
    {
      "target": "tên chính của nhân vật đối phương",
      "stage": "nhãn giai đoạn quan hệ ngắn gọn, vd. thân mật, tri kỷ, sư đồ, kình địch",
      "value": "quan hệ thực tế và kiểu tương tác hiện tại sau khi tổng hợp các tương tác mới nhất",
      "floor": 100
    }
  ],
  "open_promises": [
    {
      "text": "ước hẹn nhỏ, lời hứa dài hạn hoặc ân tình chưa trả còn chưa thực hiện, ghi rõ đối tượng liên quan và nội dung cụ thể",
      "floor": 20
    }
  ]
}

Quy tắc:
1. Chỉ tổng hợp dựa trên sự thật được cung cấp, không bịa cốt truyện chưa xảy ra.
2. status nghiêm ngặt chọn một trong bốn, cấm viết câu cốt truyện dài.
3. current_state tối đa 5 mục, mỗi field tối đa 1 mục; hành trình đã kết thúc, nguy cơ đã thoát hoặc cảm xúc nhất thời phải loại bỏ.
4. relations phản ánh quan hệ thực ở tầng mới nhất, tham khảo ghi chép trên trang đối phương để giữ nhất quán hai chiều.
5. open_promises giữ các ước hẹn xa xưa và gần đây chưa thực hiện kèm tầng gốc, cái đã thực hiện hoặc đã hủy thì loại bỏ hết.
6. Thành tích, số lần hoặc số đếm ước hẹn trong sự kiện nhiều người có mặt phải đối chiếu chủ ngữ, tuyệt đối không ghi tiến độ của người khác vào nhân vật hiện tại.`;

function extractFloorNumber(line) {
    const s = String(line || '');
    const m = s.match(/\[F(\d+)/) || s.match(/[（(]F(\d+)[）)]/) || s.match(/#F(\d+)/);
    return m ? Number(m[1]) : 0;
}

function stripCiteTail(line) {
    return String(line || '').replace(/\s+cite:\S+/g, '').trim();
}

export function archivePathForCharacter(relPath) {
    return String(relPath || '').replace(/\.md$/, '-archive.md');
}

/** Chẩn đoán trang nhân vật có vấn đề "hồ sơ cũ/trạng thái bẩn" hay không, để UI hiển thị gợi ý cần làm mới và tự sắp xếp. */
export function inspectCharacterProfileHealth(relPath, files = {}) {
    const md = files[relPath];
    if (!md || !relPath.startsWith('wiki/characters/') || relPath.endsWith('-archive.md')) return null;
    const page = parsePageMarkdown(md);
    if (page.frontmatter.category !== 'character') return null;

    const factSec = page.sections.find((s) => s.heading === 'Sự thật đã biết');
    const mainFacts = factSec ? parseSectionBullets(factSec.content || '') : [];
    const arcMd = files[archivePathForCharacter(relPath)];
    let arcFacts = [];
    if (arcMd) {
        const arcPage = parsePageMarkdown(arcMd);
        const arcSec = arcPage.sections.find((s) => s.heading === 'Sự thật lưu trữ') || arcPage.sections[0];
        arcFacts = arcSec ? parseSectionBullets(arcSec.content || '') : [];
    }
    const allFacts = [...arcFacts, ...mainFacts];
    const factFloors = allFacts.map(extractFloorNumber).filter((n) => n > 0);
    const maxFloor = Math.max(Number(page.frontmatter.updated_through || 0), ...(factFloors.length ? factFloors : [0]));

    const problems = [];
    const rawStatus = String(page.frontmatter.status || '').trim().toLowerCase();
    if (rawStatus && !VALID_ENTITY_STATUSES.has(rawStatus)) {
        problems.push('trường status chứa câu cốt truyện bẩn ngoài enum');
    }
    const coreSec = page.sections.find((s) => s.heading === 'Thiết lập cốt lõi');
    const coreBullets = coreSec ? parseSectionBullets(coreSec.content || '') : [];
    if (allFacts.length >= 5 && coreBullets.length === 0) {
        problems.push('Thiết lập cốt lõi đang trống');
    }
    const stateSec = page.sections.find((s) => s.heading === 'Trạng thái hiện tại');
    const stateBullets = stateSec ? parseSectionBullets(stateSec.content || '') : [];
    if (stateBullets.length > 5) {
        problems.push(`Trạng thái hiện tại chồng chất ${stateBullets.length} khóa xác sống`);
    } else if (stateBullets.some((b) => /^(?:status|state|form|identity)\s*[：:]/i.test(b))) {
        problems.push('Trạng thái hiện tại còn khóa cũ tiếng Anh chưa chuẩn hóa');
    }
    const relSec = page.sections.find((s) => s.heading === 'Quan hệ nhân vật');
    const relBullets = relSec ? parseSectionBullets(relSec.content || '') : [];
    const synthesizedThrough = Number(page.frontmatter.extra?.synthesized_through || 0);
    const recentlySynthesized = synthesizedThrough > 0 && (maxFloor - synthesizedThrough < 60);

    // Chỉ kiểm tra quan hệ lạc hậu khi "chưa từng làm mới tổng hợp" hoặc "từ lần làm mới tổng hợp trước đã tiến thêm >=60 tầng";
    // và đối chiếu thêm: chỉ khi đối tượng quan hệ vẫn xuất hiện trong sự thật của nhân vật này sau tầng bị đứng lại mới tính là thật sự sót cập nhật (tránh báo nhầm lặp lại với người quen cũ lâu không xuất hiện).
    if (!recentlySynthesized) {
        const staleRelCount = relBullets.filter((b) => {
            const f = extractFloorNumber(b);
            if (!(f > 0 && maxFloor - f >= 120)) return false;
            const tm = String(b).match(/\[\[([^\]|]+)(?:\|[^\]]+)?\]\]/);
            if (!tm) return true;
            const targetName = tm[1].trim();
            if (!targetName) return true;
            // Nếu đối tượng này sau tầng f không còn xuất hiện lại trong sự thật của trang/lưu trữ, nghĩa là hai người thật sự lâu không gặp, không coi là lạc hậu
            const seenLater = allFacts.some((fact) => {
                const ff = extractFloorNumber(fact);
                return ff > f + 20 && fact.includes(targetName);
            });
            return seenLater;
        }).length;
        if (staleRelCount > 0) {
            problems.push(`${staleRelCount} mục quan hệ nhân vật lạc hậu quá 120 tầng`);
        }
    }

    return {
        relPath,
        title: page.frontmatter.title || relPath,
        tier: page.frontmatter.tier || 'major',
        locked: isPageLocked(page),
        totalFacts: allFacts.length,
        maxFloor,
        synthesizedThrough,
        problems,
        isStale: problems.length > 0
    };
}

/** Liệt kê các nhân vật ứng viên phù hợp để làm mới tổng hợp hồ sơ (sắp theo mức độ bẩn + mức hoạt động của sự thật). */
export function listSynthesisCandidates(files = {}, { minFacts = 4, onlyStale = false, maxCharacters = 20 } = {}) {
    const list = [];
    for (const relPath of Object.keys(files || {})) {
        if (!relPath.startsWith('wiki/characters/') || !relPath.endsWith('.md') || relPath.endsWith('-archive.md')) continue;
        const h = inspectCharacterProfileHealth(relPath, files);
        if (!h || h.locked) continue;
        if (h.totalFacts < minFacts && !h.isStale) continue;
        if (onlyStale && !h.isStale) continue;
        list.push(h);
    }
    const tierWeight = { core: 3, major: 2, minor: 1 };
    list.sort((a, b) =>
        (b.problems.length - a.problems.length)
        || ((tierWeight[b.tier] || 1) - (tierWeight[a.tier] || 1))
        || (b.totalFacts - a.totalFacts)
        || (b.maxFloor - a.maxFloor)
    );
    return maxCharacters > 0 ? list.slice(0, maxCharacters) : list;
}

/** Thu thập toàn bộ ngữ cảnh tổng hợp của một nhân vật (hồ sơ cũ + sự thật lưu trữ và gần đây + quan hệ hai chiều của trang nhân vật khác về họ + phục bút chưa thu hồi liên quan). */
export function collectCharacterSynthesisContext(relPath, files = {}, { headFacts = 8, tailFacts = 36 } = {}) {
    const md = files[relPath];
    if (!md) throw new Error(`Không tìm thấy trang nhân vật: ${relPath}`);
    const page = parsePageMarkdown(md);
    const title = page.frontmatter.title || relPath;
    const aliases = page.frontmatter.aliases || [];
    const nameTokens = Array.from(new Set([title, ...aliases].map((x) => String(x || '').trim()).filter((x) => x.length >= 1)));

    // 1. Gộp toàn bộ sự thật đã biết của trang lưu trữ và trang chính, sắp theo tầng tăng dần
    const arcMd = files[archivePathForCharacter(relPath)];
    const arcFacts = [];
    if (arcMd) {
        const arcPage = parsePageMarkdown(arcMd);
        const arcSec = arcPage.sections.find((s) => s.heading === 'Sự thật lưu trữ') || arcPage.sections[0];
        if (arcSec) arcFacts.push(...parseSectionBullets(arcSec.content || ''));
    }
    const factSec = page.sections.find((s) => s.heading === 'Sự thật đã biết');
    const mainFacts = factSec ? parseSectionBullets(factSec.content || '') : [];
    const seenFact = new Set();
    const allFacts = [];
    for (const raw of [...arcFacts, ...mainFacts]) {
        const clean = stripCiteTail(raw);
        if (!clean || seenFact.has(clean)) continue;
        seenFact.add(clean);
        allFacts.push({ text: clean, floor: extractFloorNumber(clean) });
    }
    allFacts.sort((a, b) => (a.floor || 999999) - (b.floor || 999999));

    // Lấy mẫu đầu đuôi + giữ sống bước ngoặt tín hiệu cao ở đoạn giữa (ước hẹn/bước ngoặt quan hệ/biến động trạng thái lớn) + lấy mẫu cách đều làm chốt chặn cho đoạn giữa dài, tránh sót bước ngoặt then chốt ở giữa mạch dài
    let sampledFacts;
    if (allFacts.length <= headFacts + tailFacts + 6) {
        sampledFacts = allFacts;
    } else {
        const head = allFacts.slice(0, headFacts);
        const tail = allFacts.slice(-tailFacts);
        const middle = allFacts.slice(headFacts, allFacts.length - tailFacts);
        const keyMiddleRe = /约定|承诺|答应|保证|赌约|欠|约好|下次|拜师|同意书|决裂|和解|同居|搬|表白|亲吻|订婚|结婚|结盟|背叛|仇敌|身亡|去世|失踪|重伤|突破|晋升|离开|解除|真相|秘密|坦白|道歉/;
        // Mốc then chốt tiếng Việt (khớp nguyên từ, không phân biệt hoa thường)
        const keyMiddleViRe = /(?<![\p{L}])(?:ước hẹn|hẹn|hứa|lời hứa|đồng ý|bảo đảm|cam kết|cá cược|nợ|lần sau|bái sư|giấy đồng ý|đoạn tuyệt|hòa giải|sống chung|dọn đến|chuyển đi|tỏ tình|thổ lộ|hôn|đính hôn|kết hôn|thành thân|kết minh|liên minh|phản bội|kẻ thù|cừu địch|tử vong|qua đời|chết|mất tích|trọng thương|đột phá|tấn thăng|thăng cấp|rời đi|giải trừ|hủy bỏ|chân tướng|sự thật|bí mật|thú nhận|xin lỗi)(?![\p{L}])/iu;
        const pickedSet = new Set();
        const keyMiddle = middle.filter((f) => keyMiddleRe.test(f.text) || keyMiddleViRe.test(f.text)).slice(-16);
        for (const f of keyMiddle) pickedSet.add(f);

        // Nếu đoạn giữa dài quá 24 mục, lấy bù cách đều tối đa 6 mốc để phủ các đoạn chuyển cốt truyện không có từ khóa tường minh
        if (middle.length > 24) {
            const stride = Math.max(1, Math.floor(middle.length / 6));
            for (let i = Math.floor(stride / 2); i < middle.length && pickedSet.size < 22; i += stride) {
                pickedSet.add(middle[i]);
            }
        }
        const mergedMiddle = middle.filter((f) => pickedSet.has(f));
        sampledFacts = [...head, ...mergedMiddle, ...tail];
    }

    // 2. Thu thập tham chiếu hai chiều "Quan hệ nhân vật" về nhân vật này trên các trang nhân vật khác
    const incomingRelations = [];
    for (const [otherPath, otherMd] of Object.entries(files || {})) {
        if (otherPath === relPath || !otherPath.startsWith('wiki/characters/') || !otherPath.endsWith('.md') || otherPath.endsWith('-archive.md')) continue;
        const otherPage = parsePageMarkdown(otherMd);
        const otherTitle = otherPage.frontmatter.title || otherPath;
        const relSec = otherPage.sections.find((s) => s.heading === 'Quan hệ nhân vật');
        if (!relSec) continue;
        for (const b of parseSectionBullets(relSec.content || '')) {
            const clean = stripCiteTail(b);
            if (nameTokens.some((tok) => clean.includes(`[[${tok}]]`) || clean.startsWith(`${tok}:`))) {
                incomingRelations.push(`Góc nhìn của "${otherTitle}" về "${title}": ${clean}`);
            }
        }
    }

    // 3. Thu thập các mục phục bút chưa thu hồi toàn cục có liên quan tới nhân vật này
    const relatedLoops = [];
    const fsMd = files['wiki/_meta/foreshadowing.md'];
    if (fsMd) {
        try {
            const fsPage = parsePageMarkdown(fsMd);
            const openSec = fsPage.sections.find((s) => s.heading === 'Phục bút chưa thu hồi');
            for (const b of parseSectionBullets(openSec?.content || '')) {
                const clean = stripCiteTail(b);
                if (nameTokens.some((tok) => clean.includes(tok))) {
                    relatedLoops.push(clean);
                }
            }
        } catch { /* ignore */ }
    }

    const sectionText = (heading) => {
        const sec = page.sections.find((s) => s.heading === heading);
        const bullets = sec ? parseSectionBullets(sec.content || '').map(stripCiteTail) : [];
        return bullets.length ? bullets.map((b) => `- ${b}`).join('\n') : '(trống)';
    };

    const maxFloor = Math.max(
        Number(page.frontmatter.updated_through || 0),
        ...allFacts.map((f) => f.floor).filter((n) => n > 0),
        0
    );

    return {
        relPath,
        title,
        aliases,
        maxFloor,
        totalFacts: allFacts.length,
        currentSummary: page.frontmatter.summary || '',
        currentStatus: page.frontmatter.status || 'alive',
        existingCore: sectionText('Thiết lập cốt lõi'),
        existingState: sectionText('Trạng thái hiện tại'),
        existingRelations: sectionText('Quan hệ nhân vật'),
        existingPromises: sectionText('Ước hẹn chưa thực hiện'),
        sampledFacts,
        incomingRelations,
        relatedLoops
    };
}

export function buildSynthesisMessages(ctx, settings = null) {
    const customRules = (settings?.prompts?.customRules || '').trim();
    const userParts = [
        `Hãy tổng hợp chỉnh lý hồ sơ mới nhất của nhân vật [${ctx.title}]. Biệt danh: ${ctx.aliases.join(', ') || 'không có'}; tầng mới nhất: F${ctx.maxFloor}; tổng cộng ${ctx.totalFacts} sự thật liên quan.`,
        customRules ? `## Kỷ luật biên soạn tự định nghĩa\n${customRules}` : '',
        `## Hồ sơ cũ hiện có\n- Giới thiệu cũ: ${ctx.currentSummary || 'trống'}\n- status cũ: ${ctx.currentStatus}\n### Thiết lập cốt lõi cũ\n${ctx.existingCore}\n### Trạng thái hiện tại cũ\n${ctx.existingState}\n### Quan hệ nhân vật cũ\n${ctx.existingRelations}\n### Ước hẹn chưa thực hiện cũ\n${ctx.existingPromises}`,
        ctx.incomingRelations.length
            ? `## Ghi chép quan hệ mới nhất của các trang nhân vật khác về [${ctx.title}]\n${ctx.incomingRelations.map((x) => `- ${x}`).join('\n')}`
            : '',
        ctx.relatedLoops.length
            ? `## Phục bút chưa thu hồi liên quan tới [${ctx.title}]\n${ctx.relatedLoops.map((x) => `- ${x}`).join('\n')}`
            : '',
        `## Sự thật đã biết theo trình tự thời gian (${ctx.sampledFacts.length}/${ctx.totalFacts} mục)\n${ctx.sampledFacts.map((f) => `- ${f.text}`).join('\n') || 'Chưa có sự thật nào'}`,
        `Dựa trên toàn bộ căn cứ tính tới F${ctx.maxFloor}, xuất một đối tượng JSON hợp lệ duy nhất.`,
        (() => { const m = resolveExtractDetailPreset(settings); return `Chế độ viết: ${m.label}. ${m.styleRule}${m.synthHint ? ` ${m.synthHint}` : ''}`; })()
    ].filter(Boolean);

    return [
        { role: 'system', content: PROFILE_SYNTH_SYSTEM_PROMPT },
        { role: 'user', content: userParts.join('\n\n') }
    ];
}

export function parseSynthesisResult(rawText, fallbackMaxFloor = 0) {
    const obj = typeof rawText === 'string' ? repairTruncatedJson(rawText) : rawText;
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
        throw new Error('JSON trả về từ lần làm mới tổng hợp hồ sơ nhân vật không hợp lệ');
    }
    const rawStatus = String(obj.status || 'alive').trim().toLowerCase();
    const status = VALID_ENTITY_STATUSES.has(rawStatus) ? rawStatus : 'alive';
    const summary = String(obj.summary || '').trim().slice(0, 200);

    const core_profile = Array.isArray(obj.core_profile)
        ? obj.core_profile.map((x) => String(x || '').trim()).filter(Boolean).slice(0, 8)
        : [];

    // Trạng thái hiện tại khử trùng theo slot chuẩn, tối đa 5 mục, bảo đảm diệt sạch khóa xác sống
    const stateByField = new Map();
    for (const item of Array.isArray(obj.current_state) ? obj.current_state : []) {
        if (!item || typeof item !== 'object') continue;
        const val = String(item.value || '').trim();
        if (!val) continue;
        const field = canonicalStateField(item.field || 'Trạng thái');
        const floor = Math.max(0, Math.floor(Number(item.floor) || fallbackMaxFloor || 0));
        stateByField.set(field, { field, value: val, floor });
    }
    const current_state = Array.from(stateByField.values()).slice(0, 5);

    // Quan hệ nhân vật khử trùng theo target
    const relByTarget = new Map();
    for (const item of Array.isArray(obj.relations) ? obj.relations : []) {
        if (!item || typeof item !== 'object') continue;
        const target = String(item.target || '').replace(/^\[\[|\]\]$/g, '').trim();
        const val = String(item.value || '').trim();
        if (!target || !val) continue;
        const stage = String(item.stage || '').trim();
        const floor = Math.max(0, Math.floor(Number(item.floor) || fallbackMaxFloor || 0));
        relByTarget.set(target.toLowerCase(), { target, stage, value: val, floor });
    }
    const relations = Array.from(relByTarget.values());

    // Khử trùng ước hẹn chưa thực hiện
    const seenProm = new Set();
    const open_promises = [];
    for (const item of Array.isArray(obj.open_promises) ? obj.open_promises : []) {
        const text = typeof item === 'string' ? item.trim() : String(item?.text || '').trim();
        if (!text || seenProm.has(text)) continue;
        seenProm.add(text);
        const floor = typeof item === 'object' ? Math.max(0, Math.floor(Number(item?.floor) || 0)) : extractFloorNumber(text);
        open_promises.push({ text, floor });
    }

    return { status, summary, core_profile, current_state, relations, open_promises };
}

/** Hàm thuần: áp kết quả làm mới tổng hợp an toàn vào trang nhân vật đích (tuân thủ nghiêm khóa cả trang và khóa tiểu mục, tuyệt không động tới sự thật đã biết và trang lưu trữ). */
export function applySynthesisToPage(oldMarkdown, synth, { maxFloor = 0 } = {}) {
    const page = parsePageMarkdown(oldMarkdown);
    if (isPageLocked(page)) {
        return { markdown: oldMarkdown, skippedLocked: true, updatedSections: [] };
    }

    const updatedSections = [];
    if (synth.status && VALID_ENTITY_STATUSES.has(synth.status)) {
        page.frontmatter.status = synth.status;
    }
    if (synth.summary) {
        page.frontmatter.summary = synth.summary;
    }
    if (maxFloor > 0) {
        page.frontmatter.updated_through = Math.max(Number(page.frontmatter.updated_through || 0), maxFloor);
        if (!page.frontmatter.extra || typeof page.frontmatter.extra !== 'object') {
            page.frontmatter.extra = {};
        }
        page.frontmatter.extra.synthesized_through = String(maxFloor);
    }

    if (synth.core_profile.length > 0 && !isSectionLocked(page, 'Thiết lập cốt lõi')) {
        const sec = ensureSection(page, 'Thiết lập cốt lõi');
        sec.content = formatSectionBullets(synth.core_profile);
        updatedSections.push('Thiết lập cốt lõi');
    }

    if (synth.current_state.length > 0 && !isSectionLocked(page, 'Trạng thái hiện tại')) {
        const sec = ensureSection(page, 'Trạng thái hiện tại');
        const lines = synth.current_state.map((s) => `${s.field}: ${s.value}${s.floor > 0 ? ` (F${s.floor})` : ''}`);
        sec.content = formatSectionBullets(lines);
        updatedSections.push('Trạng thái hiện tại');
    }

    if (synth.relations.length > 0 && !isSectionLocked(page, 'Quan hệ nhân vật')) {
        const sec = ensureSection(page, 'Quan hệ nhân vật');
        const lines = synth.relations.map((r) => {
            const stagePrefix = r.stage ? `[${r.stage}] ` : '';
            return `[[${r.target}]]: ${stagePrefix}${r.value}${r.floor > 0 ? ` (F${r.floor})` : ''}`;
        });
        sec.content = formatSectionBullets(lines);
        updatedSections.push('Quan hệ nhân vật');
    }

    if (!isSectionLocked(page, 'Ước hẹn chưa thực hiện')) {
        const existingSec = page.sections.find((s) => s.heading === 'Ước hẹn chưa thực hiện');
        if (synth.open_promises.length > 0) {
            const sec = ensureSection(page, 'Ước hẹn chưa thực hiện');
            const lines = synth.open_promises.map((p) => {
                const hasFloorTag = /^\[F\d+\]/.test(p.text);
                return hasFloorTag || p.floor <= 0 ? p.text : `[F${p.floor}] ${p.text}`;
            });
            sec.content = formatSectionBullets(lines);
            updatedSections.push('Ước hẹn chưa thực hiện');
        } else if (existingSec && existingSec.content.trim()) {
            // Khi model xác nhận rõ đã thực hiện hết thì xóa các ước hẹn cũ
            existingSec.content = '';
            updatedSections.push('Ước hẹn chưa thực hiện');
        }
    }

    return {
        markdown: serializePageMarkdown(page),
        skippedLocked: false,
        updatedSections
    };
}

/** Làm mới hồ sơ của một nhân vật (callModel do bên gọi tiêm vào, để tách rời môi trường thật và unit test). */
export async function synthesizeCharacterProfile({ relPath, files, settings, callModel }) {
    if (typeof callModel !== 'function') throw new Error('Thiếu hàm gọi model phụ');
    const ctx = collectCharacterSynthesisContext(relPath, files);
    const messages = buildSynthesisMessages(ctx, settings);
    const rawText = await callModel({ messages, context: ctx });
    const synth = parseSynthesisResult(rawText, ctx.maxFloor);
    const applied = applySynthesisToPage(files[relPath], synth, { maxFloor: ctx.maxFloor });
    return {
        relPath,
        title: ctx.title,
        maxFloor: ctx.maxFloor,
        totalFacts: ctx.totalFacts,
        synth,
        markdown: applied.markdown,
        skippedLocked: applied.skippedLocked,
        updatedSections: applied.updatedSections
    };
}
