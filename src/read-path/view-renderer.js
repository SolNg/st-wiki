// Bộ render góc nhìn tinh gọn: ước lượng Token, cách ly bí mật GM/POV, gắn nhãn mạnh cho phi sự thật và lắp khối <memory_archive>

import { parsePageMarkdown, parseSectionBullets } from '../engine/markdown-ast.js';
import { normalizePageId } from '../engine/vault-manager.js';

// Bộ ước lượng Token nhanh và đủ chính xác cho văn bản trộn Hán/Việt/Anh (không cần nạp bảng từ lớn của tiktoken ở frontend)
export function estimateTokens(text) {
    const s = String(text || '');
    if (!s) return 0;
    let cjk = 0;
    let other = 0;
    let viMarked = 0;
    for (let i = 0; i < s.length; i++) {
        const code = s.charCodeAt(i);
        if ((code >= 0x4e00 && code <= 0x9fff) || (code >= 0x3400 && code <= 0x4dbf) || (code >= 0x3000 && code <= 0x303f)) {
            cjk++;
        } else if ((code >= 0x00c0 && code <= 0x024f) || (code >= 0x1e00 && code <= 0x1eff) || (code >= 0x0300 && code <= 0x036f)) {
            // Chữ Latin có dấu (tiếng Việt) thường bị tokenizer BPE tách vụn, tốn token hơn ASCII
            viMarked++;
        } else {
            other++;
        }
    }
    return Math.ceil(cjk * 0.72 + viMarked * 0.55 + other * 0.28);
}

export function truncateByTokens(text, maxTokens) {
    const s = String(text || '');
    if (maxTokens <= 0) return '';
    if (estimateTokens(s) <= maxTokens) return s;
    const lines = s.split('\n');
    const kept = [];
    let used = 0;
    for (const line of lines) {
        const t = estimateTokens(line) + 1;
        if (used + t > maxTokens) break;
        kept.push(line);
        used += t;
    }
    if (kept.length === 0) {
        return s.slice(0, Math.max(20, Math.floor(maxTokens * 1.3))) + '…';
    }
    return kept.join('\n') + '\n… (đã cắt theo ngân sách)';
}

export function parseActiveCastFromState(stateMarkdown) {
    if (!stateMarkdown) return [];
    const parsed = parsePageMarkdown(stateMarkdown);
    const castSec = parsed.sections.find((s) => s.heading.includes('在场') || s.heading.toLowerCase().includes('có mặt'));
    if (!castSec) return [];
    const names = [];
    const linkRe = /\[\[([^\]|#]+)(?:#[^\]|]+)?(?:\|[^\]]+)?\]\]/g;
    let m;
    while ((m = linkRe.exec(castSec.content)) !== null) {
        const n = m[1].trim();
        if (n && !names.includes(n)) names.push(n);
    }
    if (names.length === 0) {
        for (const item of parseSectionBullets(castSec.content)) {
            const clean = item.replace(/（.*?）|\(.*?\)/g, '').trim();
            if (clean && !names.includes(clean)) names.push(clean);
        }
    }
    return names.map((name) => ({ name, pageId: normalizePageId(name) }));
}

export const DEFAULT_TIER_BUDGETS = Object.freeze({
    core: { label: 'Nhân vật cốt lõi', tokenBudget: 3500, maxFacts: 15, foldFacts: 36 },
    major: { label: 'Nhân vật chủ yếu', tokenBudget: 1600, maxFacts: 8, foldFacts: 20 },
    minor: { label: 'Vai phụ', tokenBudget: 600, maxFacts: 4, foldFacts: 10 }
});

export function resolveCharacterTierConfig(rawTier, characterTiers = null, fallbackMaxFacts = 8) {
    const key = ['core', 'major', 'minor'].includes(String(rawTier || '').toLowerCase())
        ? String(rawTier).toLowerCase()
        : 'major';
    const def = DEFAULT_TIER_BUDGETS[key];
    const custom = characterTiers?.[key] || {};
    return {
        tier: key,
        label: custom.label || def.label,
        tokenBudget: Math.max(150, Number(custom.tokenBudget ?? def.tokenBudget)),
        maxFacts: Math.max(1, Number(custom.maxFacts ?? (key === 'major' ? fallbackMaxFacts : def.maxFacts))),
        foldFacts: Math.max(6, Number(custom.foldFacts ?? def.foldFacts))
    };
}

/** Bóc hậu tố cite:raw/... chỉ dùng để truy nguồn trong Wiki, giảm Token đường dẫn vô ích cho model chính. */
export function stripCiteSuffix(bullet) {
    return String(bullet || '').replace(/\s+cite:\S+/g, '').trim();
}

/** Sinh dấu vân tay khử trùng liên trang cho mục sự thật (bỏ qua hậu tố cite và khác biệt khoảng trắng), tránh khi cùng lúc gọi lại nhiều nhân vật đồng hành lại gửi một việc hai ba lần. */
export function normalizeFactDedupKey(bullet) {
    const clean = stripCiteSuffix(bullet).replace(/\s+/g, '').trim();
    if (!clean) return '';
    return clean.slice(0, 48);
}

const QUERY_STOP_GRAMS = new Set([
    '我们', '你们', '他们', '她们', '自己', '这里', '那里', '这个', '那个', '什么', '怎么', '为什么',
    '多少', '一些', '一下', '一起', '已经', '现在', '刚才', '今天', '昨天', '明天', '以前', '之后',
    '时候', '因为', '所以', '但是', '不过', '如果', '虽然', '还是', '或者', '而且', '然后', '接着',
    '就是', '不是', '没有', '可以', '应该', '需要', '想要', '知道', '觉得', '看到', '看见', '看着',
    '听到', '听见', '问了', '询问', '告诉', '说道', '回答', '笑着', '轻轻', '微微', '慢慢', '突然',
    '陷入', '沉思', '回到', '回来', '家里', '里面', '外面', '一边', '分别', '都是', '都有', '记得',
    '还记', '得的', '的吗', '一下', '一场', '几次', '几场', '下过', '过的', '和我', '跟我', '一起'
]);

// Hư từ / đại từ / trợ từ tiếng Việt: dùng làm ranh giới cắt cụm thực từ (tương đương FUNC_CHAR_RE của tiếng Trung)
const VI_STOP_WORDS = new Set([
    'tôi', 'ta', 'tao', 'mình', 'bạn', 'cậu', 'anh', 'em', 'chị', 'cô', 'chú', 'ông', 'bà', 'nó', 'họ', 'hắn', 'nàng', 'ngươi', 'chúng', 'người',
    'các', 'những', 'mọi', 'này', 'kia', 'đó', 'ấy', 'đây', 'nọ', 'là', 'thì', 'mà', 'và', 'với', 'của', 'cho', 'có', 'không', 'chẳng', 'chưa',
    'đã', 'đang', 'sẽ', 'được', 'bị', 'rồi', 'nữa', 'cũng', 'vẫn', 'còn', 'lại', 'ra', 'vào', 'lên', 'xuống', 'đi', 'đến', 'tới', 'từ', 'ở',
    'trong', 'ngoài', 'trên', 'dưới', 'khi', 'lúc', 'nếu', 'vì', 'nên', 'nhưng', 'hay', 'hoặc', 'thế', 'sao', 'gì', 'nào', 'ai', 'đâu', 'bao',
    'nhiêu', 'mấy', 'như', 'thật', 'rất', 'quá', 'lắm', 'hơn', 'nhất', 'một', 'cái', 'chiếc', 'việc', 'chuyện', 'điều', 'nhé', 'nhỉ', 'à', 'ạ',
    'ơi', 'vậy', 'thôi', 'nói', 'hỏi', 'biết', 'nhớ', 'thấy', 'muốn', 'phải', 'cần', 'nhìn', 'nghe', 'bảo', 'đều', 'hết', 'chỉ', 'cả', 'sau',
    'trước', 'rằng', 'để', 'bởi', 'tại', 'về', 'theo', 'qua', 'lần', 'nhau', 'tự', 'vừa', 'mới', 'luôn', 'từng', 'tất', 'đấy', 'kìa', 'chứ'
]);

// Ký tự Latin mở rộng đặc trưng tiếng Việt (có dấu / đ): dùng để nhận diện mệnh đề tiếng Việt
const VI_MARK_RE = /[\u00c0-\u024f\u1e00-\u1eff]/;
const CJK_RE = /[\u3400-\u9fff]/;

// Tạo regex khớp nguyên từ cho tiếng Việt (\b của JS không nhận ký tự có dấu nên phải dùng lookaround \p{L})
function viWordAlternation(words, flags = 'iu') {
    const body = words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\s+')).join('|');
    return new RegExp(`(?<![\\p{L}\\p{N}])(?:${body})(?![\\p{L}\\p{N}])`, flags);
}

const RETROSPECTIVE_QUERY_RE = /几[次场回盘个项件段]|多少[次场回盘个项件]|分别|哪些|所有|全部|一共|历次|过往|曾经|以前.*都|记得.*吗|都[有是]什么|清单|盘点|汇总/;
const RETROSPECTIVE_QUERY_VI_RE = viWordAlternation([
    'mấy lần', 'mấy trận', 'mấy món', 'mấy việc', 'bao nhiêu lần', 'bao nhiêu', 'những gì', 'những ai', 'những lần', 'các lần',
    'tất cả', 'toàn bộ', 'tổng cộng', 'đã từng', 'trước đây', 'trước kia', 'lần lượt', 'liệt kê', 'kể lại', 'tổng kết', 'điểm lại',
    'còn nhớ', 'có nhớ', 'danh sách'
]);

const FOLLOWUP_CONTINUATION_RE = /约定|承诺|要求|条件|赌约|封存|暂存|留着|兑现|答应|赔|交换|回礼|规矩|提醒|补充|追问|结果|后来/;
const FOLLOWUP_CONTINUATION_VI_RE = viWordAlternation([
    'ước hẹn', 'hẹn', 'hứa', 'lời hứa', 'cam kết', 'yêu cầu', 'điều kiện', 'cá cược', 'đánh cược', 'niêm phong', 'cất giữ', 'giữ lại',
    'thực hiện', 'đồng ý', 'nhận lời', 'đền', 'bồi thường', 'trao đổi', 'đáp lễ', 'quy tắc', 'quy củ', 'nhắc nhở', 'bổ sung', 'hỏi tiếp',
    'kết quả', 'sau đó', 'về sau'
]);

function isFollowupContinuation(text) {
    const s = String(text || '');
    return FOLLOWUP_CONTINUATION_RE.test(s) || FOLLOWUP_CONTINUATION_VI_RE.test(s);
}

export function isRetrospectiveQuery(queryText) {
    const s = String(queryText || '');
    return RETROSPECTIVE_QUERY_RE.test(s) || RETROSPECTIVE_QUERY_VI_RE.test(s) || /nhớ[^.?!\n]{0,40}không/iu.test(s);
}

// So khớp thuật ngữ: chữ Hán khớp chuỗi con như cũ; thuật ngữ Latin/tiếng Việt khớp nguyên từ (tránh "an" khớp vào "thanh")
function termMatches(textLower, term) {
    if (!term) return false;
    if (CJK_RE.test(term.term)) return textLower.includes(term.term);
    if (!term.re) {
        const esc = term.term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        term.re = new RegExp(`(?<![\\p{L}\\p{N}])${esc}(?![\\p{L}\\p{N}])`, 'u');
    }
    return term.re.test(textLower);
}

function lowerForMatch(text) {
    return String(text || '').normalize('NFC').toLowerCase();
}

function extractFloorNumFromBullet(bullet) {
    const m = String(bullet || '').match(/^\[F(\d+)/);
    return m ? Number(m[1]) : 0;
}

// Chữ "keo dính" ngữ pháp bạch thoại: n-gram trượt chứa các chữ này (vd. "的是什么" "和我下过" "问小爱") là mảnh nối cú pháp, không nên coi là cụm thực từ để cho trọng số cao
const FUNC_CHAR_RE = /[的了着过吗呢吧啊呀么是在有和跟把被让给这那我你他她它都还也就又才只很太几多什哪怎别]/;

function extractWeightedTerms(text, { maxTerms = 240, excludeTerms = null } = {}) {
    const raw = String(text || '').trim();
    if (!raw) return [];
    const seen = new Map();
    // Tách mệnh đề theo dấu câu; mệnh đề tiêu điểm chứa từ nghi vấn/hồi cố có trọng số cao hơn, tránh phần dẫn dắt cảnh phía trước làm loãng câu hỏi thực sự phía sau
    const clauses = raw.normalize('NFC').split(/[，,。！？!?；;\n]+|\.(?=\s|$)/).map((s) => s.trim()).filter(Boolean);
    const questionClauseRe = /[吗呢么？?]|几[次场回盘个项]|多少|分别|哪些|什么|记得|约定|曾经|以前|怎么/;
    const questionClauseViRe = viWordAlternation([
        'không', 'chưa', 'chăng', 'sao', 'gì', 'nào', 'đâu', 'bao nhiêu', 'mấy', 'nhớ', 'ước hẹn', 'hứa', 'đã từng', 'trước đây', 'thế nào', 'ra sao'
    ]);
    const excludeLower = excludeTerms && excludeTerms.size > 0
        ? new Set(Array.from(excludeTerms).map((x) => lowerForMatch(x)))
        : null;

    for (let ci = clauses.length - 1; ci >= 0; ci--) {
        const clause = clauses[ci];
        const isFocusClause = questionClauseRe.test(clause) || questionClauseViRe.test(clause) || ci === clauses.length - 1;
        const clauseWeight = isFocusClause ? 1.45 : 0.8;

        // Nhánh tiếng Việt: cắt theo âm tiết, dùng hư từ làm ranh giới, sinh n-gram 1–4 âm tiết (len = số âm tiết)
        if (VI_MARK_RE.test(clause)) {
            const syllables = (lowerForMatch(clause).match(/[\p{L}\p{N}]+/gu) || []).filter((w) => !CJK_RE.test(w));
            const runs = [];
            let cur = [];
            for (const w of syllables) {
                if (VI_STOP_WORDS.has(w)) {
                    if (cur.length) runs.push(cur);
                    cur = [];
                } else {
                    cur.push(w);
                }
            }
            if (cur.length) runs.push(cur);
            for (const run of runs) {
                for (let n = Math.min(4, run.length); n >= 1; n--) {
                    for (let i = 0; i + n <= run.length; i++) {
                        const g = run.slice(i, i + n).join(' ');
                        if (n === 1 && g.length < 3) continue;
                        if (excludeLower?.has(g)) continue;
                        const prev = seen.get(g);
                        if (!prev) {
                            seen.set(g, { term: g, len: n, isPhrase: n >= 2, clauseWeight, lenMul: n >= 4 ? 2.8 : (n === 3 ? 1.8 : (n === 2 ? 1.0 : 0.6)) });
                        } else if (clauseWeight > prev.clauseWeight) {
                            prev.clauseWeight = clauseWeight;
                        }
                        if (seen.size >= maxTerms) break;
                    }
                    if (seen.size >= maxTerms) break;
                }
                if (seen.size >= maxTerms) break;
            }
            if (seen.size >= maxTerms) break;
            // Mệnh đề trộn chữ Hán vẫn chạy tiếp nhánh tiếng Trung bên dưới cho phần chữ Hán
            if (!CJK_RE.test(clause)) continue;
        }
        // Trước tiên cắt theo chữ chức năng bạch thoại để lấy đoạn thực từ thuần, loại triệt để cụm rác vắt ngang từ kiểu "的是什么 / 分别都是 / 看着忙碌"
        const contentRuns = clause
            .replace(VI_MARK_RE.test(clause) ? /[^\u4e00-\u9fa5]+/g : /[^\u4e00-\u9fa5a-zA-Z0-9]+/g, ' ')
            .split(/\s+/)
            .flatMap((seg) => seg.split(FUNC_CHAR_RE))
            .map((s) => s.trim())
            .filter((s) => s.length >= 2);

        for (const seg of contentRuns) {
            if (/^[a-zA-Z0-9]{2,}$/.test(seg)) {
                const low = seg.toLowerCase();
                if (!excludeTerms?.has(low) && !seen.has(low)) {
                    seen.set(low, { term: low, len: low.length, isPhrase: low.length >= 4, clauseWeight });
                }
                continue;
            }
            for (let len = 4; len >= 2; len--) {
                if (seg.length < len) continue;
                for (let i = 0; i + len <= seg.length; i++) {
                    const g = seg.slice(i, i + len);
                    if (!/^[\u4e00-\u9fa5a-zA-Z0-9]+$/.test(g)) continue;
                    if (len === 2 && QUERY_STOP_GRAMS.has(g)) continue;
                    if (excludeTerms?.has(g)) continue;
                    const prev = seen.get(g);
                    if (!prev) {
                        seen.set(g, { term: g, len, isPhrase: len >= 3, clauseWeight });
                    } else if (clauseWeight > prev.clauseWeight) {
                        prev.clauseWeight = clauseWeight;
                    }
                    if (seen.size >= maxTerms) break;
                }
                if (seen.size >= maxTerms) break;
            }
            if (seen.size >= maxTerms) break;
        }
        if (seen.size >= maxTerms) break;
    }
    // Sắp nghiêm ngặt theo độ dài từ giảm dần (4-gram -> 3-gram -> 2-gram), bảo đảm khớp cụm dài nhất được ưu tiên khi khử trùng về sau
    return Array.from(seen.values()).sort((a, b) => (b.len - a.len) || (b.clauseWeight - a.clauseWeight));
}

// Chọn lọc độ liên quan ở cấp sự thật: hỗ trợ chọn chung "sự thật đã biết trang chính + sự thật lịch sử trang lưu trữ" + khử trùng liên trang + chấm IDF trong kho ngữ liệu + mở rộng khi kiểm kê + bù cặp tầng liền kề.
export function selectFactsForInjection(bullets, {
    maxFacts = 8,
    userQuery = '',
    factQuery = '',
    focusNames = [],
    selfNames = [],
    archiveBullets = [],
    excludeFactKeys = null,
    allowRetrospectiveExpand = true
} = {}) {
    const isExcluded = (b) => {
        if (!excludeFactKeys || excludeFactKeys.size === 0) return false;
        const k = normalizeFactDedupKey(b);
        return Boolean(k && excludeFactKeys.has(k));
    };
    const rawMain = Array.isArray(bullets) ? bullets : [];
    const rawArc = Array.isArray(archiveBullets) ? archiveBullets : [];
    const filteredMain = rawMain.filter((b) => !isExcluded(b));
    const mainList = filteredMain.length > 0 ? filteredMain : rawMain.slice(-Math.min(2, maxFacts));
    const arcList = rawArc.filter((b) => !isExcluded(b));

    const normSet = (arr) => new Set((arr || []).map((x) => String(x || '').trim()).filter(Boolean));
    const selfSet = normSet(selfNames);
    const otherNames = Array.from(normSet(focusNames)).filter((n) => !selfSet.has(n));

    // Tách lời nhập trực tiếp lượt này của người dùng khỏi ngữ cảnh phụ, tránh văn dài của tầng trước làm loãng từ khóa của câu hỏi hiện tại
    // Loại trừ tên chính/biệt danh của chính mình, tránh việc trang nhân vật hiện tại tự nhắc tên mình tần suất cao làm loãng từ khóa chủ đề thực sự
    const primaryQuery = String(userQuery || factQuery || '').trim();
    const contextOnlyQuery = userQuery && factQuery && factQuery !== userQuery
        ? String(factQuery).slice(0, 400)
        : '';
    const primaryTerms = extractWeightedTerms(primaryQuery, { maxTerms: 240, excludeTerms: selfSet });
    const contextTerms = contextOnlyQuery
        ? extractWeightedTerms(contextOnlyQuery, { maxTerms: 80, excludeTerms: selfSet }).filter(
            (ct) => !primaryTerms.some((pt) => pt.term === ct.term)
        )
        : [];
    const retrospective = Boolean(allowRetrospectiveExpand && primaryTerms.length > 0 && isRetrospectiveQuery(primaryQuery));

    // Tính IDF thời gian thực trên toàn bộ kho sự thật của nhân vật hiện tại, đồng thời lọc bỏ các tổ hợp trượt giả có df=0 trong kho sự thật
    const allPool = [...arcList, ...mainList];
    const allPoolLower = allPool.map((x) => lowerForMatch(x));
    const totalDocs = Math.max(1, allPool.length);
    const dfMap = new Map();
    const activePrimaryTerms = [];
    for (const t of primaryTerms) {
        let df = 0;
        for (let i = 0; i < allPool.length; i++) {
            if (termMatches(allPoolLower[i], t)) df++;
        }
        if (df > 0) {
            dfMap.set(t.term, df);
            activePrimaryTerms.push(t);
        }
    }
    const activeContextTerms = [];
    for (const t of contextTerms) {
        let df = 0;
        for (let i = 0; i < allPool.length; i++) {
            if (termMatches(allPoolLower[i], t)) df++;
        }
        if (df > 0) {
            dfMap.set(t.term, df);
            activeContextTerms.push(t);
        }
    }

    const computeIdf = (term) => {
        const df = dfMap.get(term) || 0;
        if (df === 0) return 0;
        // Từ chung xuất hiện ở hơn 55% sự thật bị hạ trọng số về gần 0; làm trơn df để tránh tạp từ ngẫu nhiên df=1 bị thổi phồng át cả từ chủ đề cốt lõi df=20
        if (totalDocs >= 10 && df / totalDocs > 0.55) return 0.12;
        return Math.log((totalDocs + 12) / (df + 6)) + 0.85;
    };

    const scoreBullet = (b, idx, total, isArchive) => {
        const s = String(b || '');
        const clean = stripCiteSuffix(s);
        const cleanLower = lowerForMatch(clean);
        const recency = total > 0 ? (idx / total) : 0;
        const selfHit = selfSet.size > 0 && Array.from(selfSet).some((n) => clean.includes(n));
        let otherHits = 0;
        for (const n of otherNames) {
            if (clean.includes(n)) otherHits++;
        }

        // Tính điểm chủ đề có trọng số IDF cho truy vấn chính và ngữ cảnh phụ (ưu tiên cụm nhiều chữ và mệnh đề nghi vấn, không bị chặn trần thô bạo)
        let primaryTopicScore = 0;
        let primaryHitCount = 0;
        let primaryPhraseHits = 0;
        const matchedPrimary = [];
        for (const t of activePrimaryTerms) {
            if (!termMatches(cleanLower, t)) continue;
            // Nếu đã khớp cụm dài hơn, tránh các 2-gram con bên trong cộng dồn lặp gây điểm ảo
            if (matchedPrimary.some((longer) => termMatches(longer, t))) continue;
            const idf = computeIdf(t.term);
            const lenMul = t.lenMul ?? (t.len >= 4 ? 2.8 : (t.len === 3 ? 1.8 : 1.0));
            primaryTopicScore += idf * lenMul * (t.clauseWeight || 1);
            primaryHitCount += 1;
            if (t.isPhrase) primaryPhraseHits += 1;
            matchedPrimary.push(t.term);
        }

        let contextTopicScore = 0;
        for (const t of activeContextTerms) {
            if (!termMatches(cleanLower, t)) continue;
            const idf = computeIdf(t.term);
            contextTopicScore += idf * (t.isPhrase ? 0.45 : 0.25);
        }
        // Khi bản thân lời nhập lượt này đã có từ chủ đề rõ ràng, ép mạnh trọng số ngữ cảnh còn sót của tầng trước, tránh cốt truyện đã rời cảnh của màn trước chiếm suất của câu hỏi hiện tại
        contextTopicScore = Math.min(primaryTopicScore > 0 ? 0.5 : 2.5, contextTopicScore);

        // Hai người thật sự cùng khung hình chỉ là điểm cộng phụ vừa phải, không còn đè bẹp từ khóa chủ đề người dùng nêu rõ trong lượt này
        // Lưu ý: tóm tắt thường dùng đại từ "cô ấy/anh ấy" (她/他) hoặc tên gọi tắt để chỉ nhân vật chính của trang, nên không trừ điểm chỉ vì không có tên chính đầy đủ
        const coOccurrence = (selfHit && otherHits >= 1) || otherHits >= 2;
        const recencyWeight = primaryTopicScore > 0 ? (retrospective ? 0.15 : 0.45) : 1.0;
        let score = isArchive ? 0 : recency * recencyWeight;
        score += primaryTopicScore;
        score += contextTopicScore;
        if (otherHits > 0) score += Math.min(2.4, otherHits * 1.1);
        if (coOccurrence) score += 1.2;
        if (selfSet.size === 0 && otherHits === 1) score += 0.4;
        if (primaryTopicScore > 0 && selfHit) score += 0.35;

        return {
            b: s,
            idx,
            floor: extractFloorNumFromBullet(clean),
            isArchive,
            score,
            otherHits,
            gramHits: primaryHitCount,
            primaryTopicScore,
            primaryPhraseHits
        };
    };

    const mainScored = mainList.map((b, idx) => scoreBullet(b, idx, mainList.length, false));
    const arcScored = arcList.map((b, idx) => scoreBullet(b, idx, arcList.length, true));

    // Mở rộng tự thích ứng cho truy vấn kiểm kê/hồi cố lịch sử: khi số mục liên quan cao nhiều hơn giới hạn thường thì giải phóng thêm suất động
    const strongHitThreshold = 2.6;
    const strongHitsCount = mainScored.filter((x) => x.primaryTopicScore >= strongHitThreshold).length
        + arcScored.filter((x) => x.primaryTopicScore >= strongHitThreshold).length;
    const effectiveMaxFacts = retrospective && strongHitsCount > maxFacts
        ? Math.min(24, Math.max(maxFacts * 2, Math.min(strongHitsCount + 2, 22)))
        : maxFacts;

    // 1. Vớt các sự thật xa xưa liên quan cao từ trang lưu trữ (bắt buộc khớp rõ từ khóa lượt này, tránh bình thường nhét sổ cũ không liên quan vào)
    const maxArchiveRecall = Math.max(1, Math.min(retrospective ? 6 : 3, Math.floor(effectiveMaxFacts * 0.4)));
    const arcPicked = arcScored.length > 0 && primaryTerms.length > 0
        ? arcScored
            .filter((x) => x.primaryTopicScore >= 2.2 || x.gramHits >= 2 || (x.otherHits >= 1 && x.gramHits >= 1))
            .sort((a, b) => (b.score - a.score) || (b.idx - a.idx))
            .slice(0, maxArchiveRecall)
        : [];

    if (mainList.length + arcPicked.length <= effectiveMaxFacts) {
        const seen = new Set();
        const merged = [];
        for (const x of [...arcPicked.sort((a, b) => a.idx - b.idx).map((i) => i.b), ...mainList]) {
            if (!seen.has(x)) { seen.add(x); merged.push(x); }
        }
        return merged;
    }

    const mainBudget = Math.max(1, effectiveMaxFacts - arcPicked.length);
    // Bình thường giữ chốt 2 sự thật mới nhất; khi truy vấn kiểm kê/hồi cố chỉ giữ chốt 1 trạng thái mới nhất, dồn suất cho các mục lịch sử khớp
    const recentReserve = Math.min(retrospective ? 1 : 2, mainBudget, mainScored.length);
    const reservedSet = new Set();
    for (let i = mainScored.length - recentReserve; i < mainScored.length; i++) {
        if (i >= 0) reservedSet.add(i);
    }

    // Bù cặp tầng liền kề: chỉ khi mục trước thật sự khớp cụm thực từ nhiều chữ, mục sau ở tầng sát kề (<=3) và chứa từ nối ước hẹn/thực hiện/kết quả thì mới bù, tránh kéo theo tình tiết xen ngang không liên quan
    if (activePrimaryTerms.length > 0) {
        for (let i = 0; i < mainScored.length - 1; i++) {
            const cur = mainScored[i];
            if (cur.primaryTopicScore < strongHitThreshold || cur.primaryPhraseHits <= 0) continue;
            const next = mainScored[i + 1];
            const floorGap = (cur.floor > 0 && next.floor > 0) ? (next.floor - cur.floor) : 1;
            if (floorGap >= 0 && floorGap <= 3 && isFollowupContinuation(next.b) && next.primaryTopicScore > 0) {
                next.score = Math.max(next.score, cur.score * 0.9);
            }
        }
    }

    const mainPicked = [
        ...mainScored.filter((x) => reservedSet.has(x.idx)),
        ...mainScored
            .filter((x) => !reservedSet.has(x.idx))
            .sort((a, b) => (b.score - a.score) || (b.idx - a.idx))
            .slice(0, Math.max(0, mainBudget - reservedSet.size))
    ].sort((a, b) => a.idx - b.idx);

    const seen = new Set();
    const out = [];
    for (const x of [...arcPicked.sort((a, b) => a.idx - b.idx).map((i) => i.b), ...mainPicked.map((i) => i.b)]) {
        if (!seen.has(x)) { seen.add(x); out.push(x); }
    }
    return out;
}

export function renderPageForInjection(markdown, {
    secretMode = 'gm',
    maxFactsPerCharacter = 8,
    characterTiers = null,
    isPresentInScene = true,
    userQuery = '',
    factQuery = '',
    focusNames = [],
    archiveMarkdown = '',
    excludeFactKeys = null,
    tokenBudgetOverride = 0
} = {}) {
    const parsed = parsePageMarkdown(markdown);
    const fm = parsed.frontmatter;
    const isChar = fm.category === 'character';
    const tierCfg = isChar ? resolveCharacterTierConfig(fm.tier, characterTiers, maxFactsPerCharacter) : null;
    const effectiveMaxFacts = tierCfg ? tierCfg.maxFacts : maxFactsPerCharacter;
    const effectiveTokenBudget = tierCfg
        ? Math.max(tierCfg.tokenBudget, Number(tokenBudgetOverride) || 0)
        : (Number(tokenBudgetOverride) || 0);

    let archiveBullets = [];
    if (isChar && archiveMarkdown) {
        try {
            const arcPage = parsePageMarkdown(archiveMarkdown);
            const arcSec = arcPage.sections.find((s) => s.heading === 'Sự thật lưu trữ') || arcPage.sections[0];
            if (arcSec) archiveBullets = parseSectionBullets(arcSec.content || '');
        } catch { /* Trang lưu trữ phân tích lỗi không ảnh hưởng trang chính */ }
    }

    const headerBits = [`### ${fm.title || 'Mục từ chưa đặt tên'}`];
    const metaBadges = [];
    if (fm.category) metaBadges.push(`Phân loại:${fm.category}`);
    if (tierCfg) metaBadges.push(`Mức quan trọng:${tierCfg.label}`);
    if (fm.status) metaBadges.push(`Trạng thái:${fm.status}`);
    if (fm.aliases?.length) metaBadges.push(`Biệt danh:${fm.aliases.join('/')}`);
    if (metaBadges.length) headerBits.push(`[${metaBadges.join(' | ')}]`);

    const outLines = [headerBits.join(' ')];
    if (fm.summary) {
        outLines.push(`> Tóm tắt: ${fm.summary}`);
    }

    for (const sec of parsed.sections) {
        const body = (sec.content || '').trim();
        if (!body) continue;

        // Tiểu mục bí mật tuân thủ nghiêm ngặt chế độ phục bút GM / chế độ POV nghiêm ngặt
        if (sec.heading === 'Bí mật') {
            if (secretMode === 'pov') {
                continue; // Chế độ POV nghiêm ngặt: bóc bỏ vật lý
            }
            outLines.push(`#### Bí mật`);
            outLines.push('[Cơ mật tầng tự sự: bản thân nhân vật chưa biết, tuyệt đối không được nói toạc ra trong lời thoại hay tâm lý]');
            outLines.push(stripCiteSuffix(body));
            continue;
        }

        // Ở chế độ POV nghiêm ngặt, ranh giới nhận thức riêng tư của nhân vật không có mặt sẽ không được lộ ra
        if (secretMode === 'pov' && !isPresentInScene && sec.heading === 'Ranh giới nhận thức') {
            continue;
        }

        // Gắn nhãn mạnh cho ghi chép phi sự thật
        if (sec.heading === 'Ghi chép phi sự thật') {
            outLines.push(`#### Ghi chép phi sự thật`);
            outLines.push('[Không phải sự thật khách quan: giấc mơ/tưởng tượng/lời nói dối/tin đồn, tuyệt đối không trích dẫn như sự kiện có thật]');
            outLines.push(stripCiteSuffix(body));
            continue;
        }

        // Sự thật đã biết được chọn theo giới hạn cấp bậc của nhân vật: "ưu tiên độ liên quan IDF + mở rộng tự thích ứng khi kiểm kê + bù cặp tầng kề + vớt chính xác mục xa xưa trong lưu trữ + khử trùng liên trang + chốt giữ mục mới nhất"
        if (isChar && sec.heading === 'Sự thật đã biết' && effectiveMaxFacts > 0) {
            const bullets = parseSectionBullets(body);
            const sliced = selectFactsForInjection(bullets, {
                maxFacts: effectiveMaxFacts,
                userQuery,
                factQuery,
                focusNames,
                selfNames: [fm.title, ...(fm.aliases || [])],
                archiveBullets,
                excludeFactKeys
            });
            if (sliced.length > 0) {
                const totalPool = bullets.length + archiveBullets.length;
                outLines.push(`#### Sự thật đã biết`);
                if (totalPool > sliced.length) {
                    outLines.push(`(toàn bộ lịch sử có ${totalPool} mục${archiveBullets.length ? `, gồm ${archiveBullets.length} mục lưu trữ` : ''}; đã chọn lọc theo độ liên quan ${sliced.length} mục)`);
                }
                for (const b of sliced) {
                    outLines.push(`- ${stripCiteSuffix(b)}`);
                    if (excludeFactKeys instanceof Set) {
                        const k = normalizeFactDedupKey(b);
                        if (k) excludeFactKeys.add(k);
                    }
                }
            }
            continue;
        }

        if (isChar && sec.heading === 'Ước hẹn chưa thực hiện') {
            outLines.push(`#### Ước hẹn chưa thực hiện (lời hứa và ước hẹn nhỏ chưa thực hiện)`);
            outLines.push(body);
            continue;
        }

        outLines.push(`#### ${sec.heading}`);
        outLines.push(stripCiteSuffix(body));
    }

    let rendered = outLines.join('\n').trim();
    // Trang nhân vật áp nghiêm ngặt ngân sách Token đơn trang riêng của cấp quan trọng tương ứng (khi truy vấn hồi cố có gọi tên thì bên gọi được nới linh hoạt)
    if (effectiveTokenBudget > 0 && estimateTokens(rendered) > effectiveTokenBudget) {
        rendered = truncateByTokens(rendered, effectiveTokenBudget);
    }
    return rendered;
}

export function assembleInjectionBlocks({
    canonMarkdown = '',
    stateMarkdown = '',
    recalledEntries = [],
    injectionSettings
}) {
    const pinnedBudget = Number(injectionSettings?.pinnedBudget ?? 3500);
    const recallBudget = Number(injectionSettings?.recallBudget ?? 4000);
    const tag = String(injectionSettings?.wrapperTag || 'memory_archive').replace(/[^a-zA-Z0-9_-]/g, '') || 'memory_archive';
    const instruction = String(injectionSettings?.wrapperInstruction || '').trim();

    // 1. Khối thường trú ổn định (canon + state, đặt ở đầu để tối đa tỉ lệ trúng Prompt Cache)
    const pinnedParts = [];
    if (canonMarkdown.trim()) {
        pinnedParts.push('## [Thiết lập thường trú · Canon]\n' + canonMarkdown.replace(/^---[\s\S]*?---\s*/, '').trim());
    }
    if (stateMarkdown.trim()) {
        pinnedParts.push('## [Ảnh chụp cảnh hiện tại · State]\n' + stateMarkdown.replace(/^---[\s\S]*?---\s*/, '').trim());
    }
    const pinnedRaw = pinnedParts.join('\n\n');
    const pinnedText = pinnedRaw
        ? `<${tag}_pinned>\n${truncateByTokens(pinnedRaw, pinnedBudget)}\n</${tag}_pinned>`
        : '';
    const pinnedTokens = estimateTokens(pinnedText);

    // 2. Khối gọi lại động (cắt theo ngân sách)
    const includedEntries = [];
    let usedRecallTokens = estimateTokens(instruction) + 24;
    const recallBodyParts = [];

    for (const entry of recalledEntries) {
        const rendered = entry.renderedText;
        if (!rendered) continue;
        const tok = estimateTokens(rendered);
        if (usedRecallTokens + tok > recallBudget) {
            const remaining = recallBudget - usedRecallTokens;
            if (remaining >= 120) {
                const clipped = truncateByTokens(rendered, remaining);
                recallBodyParts.push(clipped);
                includedEntries.push({ ...entry, tokens: estimateTokens(clipped), truncated: true });
                usedRecallTokens += estimateTokens(clipped);
            }
            break;
        }
        recallBodyParts.push(rendered);
        includedEntries.push({ ...entry, tokens: tok, truncated: false });
        usedRecallTokens += tok;
    }

    const recallText = recallBodyParts.length > 0
        ? [
            `<${tag}>`,
            instruction ? `[Kỷ luật sử dụng hồ sơ] ${instruction}` : '',
            recallBodyParts.join('\n\n'),
            `</${tag}>`
        ].filter(Boolean).join('\n')
        : '';
    const recallTokens = estimateTokens(recallText);

    return {
        pinnedText,
        pinnedTokens,
        recallText,
        recallTokens,
        includedEntries,
        totalTokens: pinnedTokens + recallTokens
    };
}
