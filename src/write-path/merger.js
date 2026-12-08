// Đường ghi Step 2: bộ hợp nhất tất định ở tầng code (🔒 thiết luật khóa tiểu mục, witnesses chống suy diễn toàn tri, cách ly nghiêm ngặt phi sự thật, trang gốc tự động và gấp gọn khi quá dài)

import {
    createCharacterTemplate,
    createGenericEntityTemplate,
    ensureSection,
    formatSectionBullets,
    isPageLocked,
    isSectionLocked,
    parsePageMarkdown,
    parseSectionBullets,
    serializePageMarkdown
} from '../engine/markdown-ast.js';
import { normalizePageId } from '../engine/vault-manager.js';
import { estimateTokens, resolveCharacterTierConfig } from '../read-path/view-renderer.js';
import { makeBatchId, padFloor } from './extractor.js';

const CATEGORY_DIR = {
    character: 'wiki/characters',
    location: 'wiki/locations',
    faction: 'wiki/factions',
    item: 'wiki/items',
    lore: 'wiki/lore',
    episode: 'wiki/episodes',
    arc: 'wiki/arcs'
};

// Chuẩn hóa độ chi tiết địa điểm: gộp các khu vực con như "Trường X · sân đêm / Trường X sân đêm / phòng ngủ chung cư X" về địa điểm chính cấp một, tránh bùng nổ mục từ địa điểm
const SUB_LOCATION_SUFFIX_RE = /(?:[·•/／\s-]+(?:夜间|白天|清晨|傍晚|深夜)?(?:操场|教室|走廊|楼顶|天台|门口|正门|后门|玄关|客厅|卧室|厨房|浴室|卫生间|厕所|阳台|书房|地下室|地下书库|二楼|二层|一楼|一层|三楼|三层|屋顶|院子|后院|大厅|偏殿|厢房|房间|\d+年\d+班.*))$/;

const SUB_LOCATION_SUFFIX_VI_RE = /\s*[·•/／-]\s*(?:sân(?: trường| sau| tập)?|lớp học|phòng học|lớp \S+|hành lang|sân thượng|mái nhà|cổng(?: chính| sau)?|cửa(?: chính| sau)?|huyền quan|phòng khách|phòng ngủ|nhà bếp|phòng tắm|nhà vệ sinh|ban công|thư phòng|tầng hầm|thư khố ngầm|tầng (?:\d+|một|hai|ba|trệt)|đại sảnh|thiên điện|sương phòng|căn phòng|phòng|sân viện|hậu viện)(?:\s+(?:ban đêm|ban ngày|sáng sớm|chiều tối|đêm khuya|buổi tối))?$/iu;

function normalizeLocationName(rawName, existingLocationTitles = []) {
    let s = String(rawName || '').trim();
    if (!s) return '';
    // 1. Nếu chỉ khác địa điểm đã có ở dấu câu/khoảng trắng (vd. "Trường Thanh Vân sân đêm" và "Trường Thanh Vân·sân đêm"), gộp về địa điểm chính đã có
    const compact = s.replace(/[\s·•\-/／]+/g, '');
    for (const exist of existingLocationTitles) {
        const existCompact = exist.replace(/[\s·•\-/／]+/g, '');
        if (!existCompact) continue;
        // Nếu tên hiện tại bắt đầu bằng một địa điểm chính đã có (vd. "Trường Thanh Vân lớp 4A" chứa "Trường Thanh Vân"), gộp về địa điểm chính cha
        if (compact === existCompact || (existCompact.length >= 3 && compact.startsWith(existCompact))) {
            return exist;
        }
    }
    // 2. Bóc hậu tố khu vực con thường gặp ở cuối tên
    const stripped = s.replace(SUB_LOCATION_SUFFIX_RE, '').replace(SUB_LOCATION_SUFFIX_VI_RE, '').trim();
    if (stripped.length >= 3) {
        return stripped;
    }
    // 3. Xử lý tên dính liền không có dấu phân cách kiểu "XX小学四年2班教室 / XX公寓卧室"
    const tightStripped = s.replace(/(?:四年\d+班.*|教室|操场|卧室|厨房|客厅|玄关|浴室|走廊|卫生间)$/, '').trim();
    if (tightStripped.length >= 4) {
        return tightStripped;
    }
    return s;
}
function sanitizeFileName(name) {
    return String(name || 'unnamed')
        .trim()
        .replace(/[\\/:*?"<>|]/g, '-')
        .replace(/\s+/g, '-');
}

function buildRelPath(category, name) {
    const dir = CATEGORY_DIR[category] || 'wiki/lore';
    return `${dir}/${sanitizeFileName(name)}.md`;
}

function makeCiteTag(rawRelPath, floor) {
    if (!rawRelPath) return '';
    return floor > 0 ? ` cite:${rawRelPath}#F${padFloor(floor)}` : ` cite:${rawRelPath}`;
}

function appendUniqueBullet(sec, bulletText) {
    const items = parseSectionBullets(sec.content);
    const norm = bulletText.trim();
    if (!norm) return false;
    if (items.some((x) => x === norm)) return false;
    items.push(norm);
    sec.content = formatSectionBullets(items);
    return true;
}

// Danh sách trắng enum sống/chết/mất tích/phong ấn nghiêm ngặt: tránh model phụ nhét câu cốt truyện dài vào frontmatter.status gây trạng thái bẩn vĩnh viễn
export const VALID_ENTITY_STATUSES = new Set(['alive', 'dead', 'missing', 'sealed']);

// Hiệu chỉnh tầng tương đối trong lô: model phụ đôi khi ở f0361-0380 lại trả về 1/3/9 (tầng thứ mấy trong lô); nếu ghi thẳng sẽ làm bẩn nguồn trích dẫn và thứ tự.
// Chỉ khi floor rõ ràng rơi vào khoảng số thứ tự tương đối [1..span] và startFloor > span mới khôi phục về tầng tuyệt đối;
// giá trị vượt quá maxValidFloor quá xa thì giữ nguyên, để rp-lint chặn bằng kiểm tra FLOOR_OUT_OF_RANGE.
export function normalizeBatchFloor(rawFloor, floorRange = [1, 20]) {
    const start = Math.max(1, Number(floorRange?.[0]) || 1);
    const end = Math.max(start, Number(floorRange?.[1]) || start);
    const f = Math.floor(Number(rawFloor) || 0);
    if (f <= 0) return end;
    const span = end - start + 1;
    if (start > 1 && f >= 1 && f <= span && f < start) {
        return start + f - 1;
    }
    return f;
}

// Lọc thực thể nhóm vô danh hoặc người qua đường xuất hiện một lần (vd. "bạn học lớp 4A", "dân xếp hàng", "hai bảo vệ", "cô gái tóc đen", "mèo đen"), tránh làm bẩn kho nhân vật
const GENERIC_MOB_RE = /(?:同学|市民|群众|路人|围观者|观众|众人|成员们|安保|保安|警察|侍卫|士兵|店员|服务员|司机|医生|护士)(?:[一二三四五六七八九十两\d]+[名个人位]?)?$|^[黑红白金银蓝绿棕黄][发毛衣裙裤]的(?:少女|少年|男子|女子|女孩|男孩|女人|男人|猫|狗)$|^(?:黑猫|白猫|橘猫|流浪猫|野猫|某人|陌生人|神秘人)$/;
const GENERIC_MOB_VI_RE = new RegExp([
    '^(?:(?:một|hai|ba|bốn|năm|vài|mấy|nhiều|các|những|đám|nhóm|toán|\\d+)\\s+)?(?:(?:tên|người|vị|gã|cô|anh|ông|bà)\\s+)?(?:bạn học|bạn cùng lớp|người qua đường|khách qua đường|người dân|thị dân|dân chúng|quần chúng|đám đông|người vây xem|khán giả|người xem|mọi người|thành viên|bảo vệ|bảo an|an ninh|cảnh sát|thị vệ|hộ vệ|binh lính|lính|binh sĩ|nhân viên(?: cửa hàng)?|phục vụ|bồi bàn|tài xế|bác sĩ|y tá|tiểu nhị|tạp dịch|đệ tử vô danh|người lạ|kẻ lạ mặt|người bí ẩn|ai đó)(?:\\s+(?:lớp\\s+\\S+|số\\s+\\d+|\\d+|[a-z]))?$',
    '^(?:thiếu nữ|thiếu niên|cô gái|chàng trai|người đàn ông|người phụ nữ|cậu bé|cô bé|nam tử|nữ tử)\\s+(?:tóc|mặc|áo|váy|quần)\\s+\\S+(?:\\s+\\S+)?$',
    '^(?:con\\s+)?(?:mèo|chó)(?:\\s+(?:đen|trắng|vàng|mướp|hoang|lạc|cam))?$'
].join('|'), 'iu');

// Từ khóa quan hệ thù địch / thân thiện tiếng Việt (khớp nguyên từ)
const VI_HOSTILE_RE = /(?<![\p{L}])(?:kẻ thù|thù địch|cừu địch|cừu hận|thù hận|thù|địch|đối địch|giết|sát hại|hận|căm hận|phản bội)(?![\p{L}])/iu;
const VI_FRIENDLY_RE = /(?<![\p{L}])(?:đồng minh|minh hữu|liên minh|bạn bè|bằng hữu|bạn thân|bạn|yêu|người yêu|tin tưởng|tín nhiệm|thân mật|thân thiết)(?![\p{L}])/iu;

export function isGenericMobEntityName(name, category = 'character') {
    if (category !== 'character') return false;
    const clean = String(name || '').trim();
    if (!clean) return true;
    return GENERIC_MOB_RE.test(clean) || GENERIC_MOB_VI_RE.test(clean.normalize('NFC'));
}

// Chuẩn hóa tên field của set_state: dồn đủ loại tên khóa tiếng Anh/ghép/tạm thời do model phụ tự đặt về 5 slot chuẩn,
// tránh cùng một nhân vật có "Trạng thái hiện tại" chồng chất hàng chục khóa xác sống không ghi đè lẫn nhau.
const STATE_FIELD_ALIASES = Object.freeze({
    status: 'Trạng thái', state: 'Trạng thái', current: 'Trạng thái', current_status: 'Trạng thái', 现状: 'Trạng thái', 当前状态: 'Trạng thái',
    处境: 'Trạng thái', 当前行动: 'Trạng thái', 去向: 'Trạng thái', 精神状态: 'Trạng thái', 情绪: 'Trạng thái', 心理: 'Trạng thái',
    联系状态: 'Trạng thái', 联络记录: 'Trạng thái', 认知: 'Trạng thái', 关系认知: 'Trạng thái', 记忆: 'Trạng thái',
    身份: 'Trạng thái', identity: 'Trạng thái', form: 'Trạng thái', 形态: 'Trạng thái',
    health: 'Thể trạng', 身体: 'Thể trạng', 体况: 'Thể trạng', 伤情: 'Thể trạng', 健康: 'Thể trạng',
    location: 'Vị trí', 位置: 'Vị trí', 住所: 'Vị trí', 住处: 'Vị trí',
    goal: 'Mục tiêu', 计划: 'Mục tiêu', 志向: 'Mục tiêu', 报名: 'Mục tiêu', 考试报名: 'Mục tiêu', 研修会: 'Mục tiêu',
    progress: 'Tiến độ', 战绩: 'Tiến độ', 棋力: 'Tiến độ', 棋力档位: 'Tiến độ', 棋力升档进度: 'Tiến độ',
    升档进度: 'Tiến độ', 棋力与战绩: 'Tiến độ', '战绩/升档进度': 'Tiến độ', 资产: 'Tiến độ', 资产现金: 'Tiến độ',
    赌约: 'Tiến độ', 暂存约定: 'Tiến độ', 约定数: 'Tiến độ',
    持有牌: 'Tiến độ', 持有物: 'Tiến độ', 账册: 'Tiến độ', 同意书: 'Tiến độ', 约定: 'Tiến độ',
    // Khóa tiếng Việt (tra theo chữ thường): 5 slot chuẩn ánh xạ về chính nó + các đồng nghĩa thường gặp
    'trạng thái': 'Trạng thái', 'tình trạng': 'Trạng thái', 'hiện trạng': 'Trạng thái', 'trạng thái hiện tại': 'Trạng thái',
    'tâm trạng': 'Trạng thái', 'cảm xúc': 'Trạng thái', 'tâm lý': 'Trạng thái', 'tinh thần': 'Trạng thái', 'hành tung': 'Trạng thái',
    'thân phận': 'Trạng thái', 'danh tính': 'Trạng thái', 'hình thái': 'Trạng thái', 'nhận thức': 'Trạng thái', 'ký ức': 'Trạng thái',
    'thể trạng': 'Thể trạng', 'sức khỏe': 'Thể trạng', 'sức khoẻ': 'Thể trạng', 'thương tích': 'Thể trạng', 'vết thương': 'Thể trạng',
    'thân thể': 'Thể trạng', 'cơ thể': 'Thể trạng', 'thương thế': 'Thể trạng',
    'vị trí': 'Vị trí', 'địa điểm': 'Vị trí', 'nơi ở': 'Vị trí', 'chỗ ở': 'Vị trí', 'chỗ đứng': 'Vị trí', 'nơi': 'Vị trí',
    'mục tiêu': 'Mục tiêu', 'kế hoạch': 'Mục tiêu', 'chí hướng': 'Mục tiêu', 'dự định': 'Mục tiêu', 'đăng ký': 'Mục tiêu',
    'tiến độ': 'Tiến độ', 'thành tích': 'Tiến độ', 'chiến tích': 'Tiến độ', 'tài sản': 'Tiến độ', 'vật sở hữu': 'Tiến độ',
    'ước hẹn': 'Tiến độ', 'giao ước': 'Tiến độ', 'cá cược': 'Tiến độ', 'tu vi': 'Tiến độ', 'cảnh giới': 'Tiến độ'
});
export function canonicalStateField(field) {
    const raw = String(field || 'Trạng thái').trim().normalize('NFC');
    const mapped = STATE_FIELD_ALIASES[raw.toLowerCase()] || STATE_FIELD_ALIASES[raw];
    if (mapped) return mapped;
    // Tên khóa ghép tạm thời có dấu gạch chéo hoặc quá dài đều dồn về "Trạng thái", tránh khóa xác sống mới lan ra
    // (chữ Hán đo theo số ký tự > 6; khóa Latin/tiếng Việt đo theo số từ > 3 vì mỗi âm tiết dài nhiều ký tự)
    if (raw.includes('/')) return 'Trạng thái';
    if (/[\u3400-\u9fff]/.test(raw) ? raw.length > 6 : raw.split(/\s+/).length > 3) return 'Trạng thái';
    return raw;
}

function upsertKeyedBullet(sec, keyPrefix, fullLine) {
    const items = parseSectionBullets(sec.content);
    const idx = items.findIndex((x) => x.startsWith(keyPrefix));
    if (idx >= 0) {
        items[idx] = fullLine;
    } else {
        items.push(fullLine);
    }
    sec.content = formatSectionBullets(items);
}

function addSourceIfMissing(page, rawRelPath) {
    if (!rawRelPath) return;
    if (!Array.isArray(page.frontmatter.sources)) page.frontmatter.sources = [];
    if (!page.frontmatter.sources.includes(rawRelPath)) {
        page.frontmatter.sources.push(rawRelPath);
    }
}

export async function mergeChangeset({
    currentFiles = {},
    changeset,
    rawRelPath = '',
    rawMarkdown = '',
    floorRange = [1, 20],
    settings,
    polishFn = null,
    recompileRange = false
}) {
    const nextFiles = { ...currentFiles };
    if (rawRelPath && rawMarkdown) {
        nextFiles[rawRelPath] = rawMarkdown;
    }

    const blacklist = new Set(
        (settings?.prompts?.blacklist || []).map((x) => String(x || '').trim().toLowerCase()).filter(Boolean)
    );
    const canonicalMap = new Map();
    for (const row of settings?.prompts?.canonicalAliases || []) {
        const a = String(row?.alias || '').trim().toLowerCase();
        const c = String(row?.canonical || '').trim();
        if (a && c) canonicalMap.set(a, c);
    }

    // Dựng chỉ mục trang hiện có (tra ngược relPath theo pageId và title / aliases)
    const pageIdToPath = new Map();
    const aliasToCanonicalTitle = new Map(canonicalMap);
    const existingLocationTitles = [];

    for (const [relPath, md] of Object.entries(nextFiles)) {
        if (!relPath.startsWith('wiki/') || !relPath.endsWith('.md')) continue;
        const parsed = parsePageMarkdown(md);
        const pid = normalizePageId(relPath);
        const title = parsed.frontmatter.title || pid;
        pageIdToPath.set(pid, relPath);
        aliasToCanonicalTitle.set(title.toLowerCase(), title);
        if (parsed.frontmatter.category === 'location') {
            existingLocationTitles.push(title);
        }
        for (const a of parsed.frontmatter.aliases || []) {
            if (!aliasToCanonicalTitle.has(a.toLowerCase())) {
                aliasToCanonicalTitle.set(a.toLowerCase(), title);
            }
        }
    }
    // Sắp theo độ dài giảm dần để ưu tiên khớp địa điểm chính cấp một cụ thể hơn
    existingLocationTitles.sort((a, b) => b.length - a.length);

    const resolveName = (raw, categoryHint = '') => {
        const clean = String(raw || '').trim();
        if (!clean) return '';
        const mapped = aliasToCanonicalTitle.get(clean.toLowerCase());
        if (mapped) return mapped;
        if (categoryHint === 'location') {
            return normalizeLocationName(clean, existingLocationTitles);
        }
        return clean;
    };

    const isBlacklisted = (name) => blacklist.has(String(name || '').trim().toLowerCase());

    const protectedLogs = [];
    const changeLog = []; // Dùng cho Diff chờ duyệt và phân tích rủi ro
    const parsedCache = new Map(); // relPath -> parsedPage

    const loadOrCreateEntity = (rawName, category = 'character', meta = {}) => {
        const name = resolveName(rawName);
        if (!name || isBlacklisted(name)) return null;
        const pid = normalizePageId(name);
        let relPath = pageIdToPath.get(pid);

        if (!relPath) {
            if (isGenericMobEntityName(name, category)) {
                protectedLogs.push(`Bỏ qua tự lập trang cho thực thể người qua đường/nhóm vô danh: ${name}`);
                return null;
            }
            relPath = buildRelPath(category, name);
            const md = category === 'character'
                ? createCharacterTemplate({
                    title: name,
                    summary: meta.summary || `${name} - hồ sơ`,
                    aliases: meta.aliases || [],
                    status: 'alive',
                    firstFloor: meta.first_floor || floorRange[0],
                    updatedThrough: floorRange[1]
                })
                : createGenericEntityTemplate({
                    title: name,
                    category,
                    summary: meta.summary || `${name} - mục từ`,
                    aliases: meta.aliases || [],
                    firstFloor: meta.first_floor || floorRange[0],
                    updatedThrough: floorRange[1]
                });
            nextFiles[relPath] = md;
            pageIdToPath.set(pid, relPath);
            aliasToCanonicalTitle.set(name.toLowerCase(), name);
            for (const a of meta.aliases || []) {
                aliasToCanonicalTitle.set(a.toLowerCase(), name);
            }
            changeLog.push({ type: 'create_entity', entity: name, relPath, category });
        }

        if (!parsedCache.has(relPath)) {
            parsedCache.set(relPath, parsePageMarkdown(nextFiles[relPath], { title: name, category }));
        }
        return { name, pid, relPath, page: parsedCache.get(relPath) };
    };

    const loadExistingMeta = (relPath, fallbackTitle) => {
        if (!nextFiles[relPath]) return null;
        if (!parsedCache.has(relPath)) {
            parsedCache.set(relPath, parsePageMarkdown(nextFiles[relPath], { title: fallbackTitle, category: '_meta' }));
        }
        return parsedCache.get(relPath);
    };

    // 1. Xử lý new_entities (bỏ qua danh sách đen, địa điểm tự gộp về độ chi tiết địa điểm chính cấp một, đã tồn tại thì hợp nhất biệt danh)
    for (const ne of changeset.new_entities || []) {
        const canonical = resolveName(ne.name, ne.category);
        if (!canonical || isBlacklisted(canonical)) continue;
        const entry = loadOrCreateEntity(canonical, ne.category, ne);
        if (!entry) continue;
        if (ne.category === 'location' && !existingLocationTitles.includes(entry.name)) {
            existingLocationTitles.push(entry.name);
        }
        if (isPageLocked(entry.page)) {
            protectedLogs.push(`Cả trang đã khóa, bỏ qua hợp nhất metadata thực thể mới: ${entry.name}`);
            continue;
        }
        const aliasSet = new Set(entry.page.frontmatter.aliases || []);
        if (ne.name !== entry.name) aliasSet.add(ne.name);
        for (const a of ne.aliases || []) {
            if (a && a !== entry.name) aliasSet.add(a);
        }
        entry.page.frontmatter.aliases = Array.from(aliasSet);
        if (!entry.page.frontmatter.summary && ne.summary) {
            entry.page.frontmatter.summary = ne.summary;
        }
        addSourceIfMissing(entry.page, rawRelPath);
    }

    // 2. Xử lý events —— chống suy diễn toàn tri ở tầng code & cách ly vật lý phi sự thật
    const timelineLines = [];
    for (const ev of changeset.events || []) {
        const fl = normalizeBatchFloor(ev.floor, floorRange);
        const cite = makeCiteTag(rawRelPath, fl);
        const witnesses = Array.from(new Set((ev.witnesses || []).map(resolveName).filter((n) => n && !isBlacklisted(n))));
        const actors = Array.from(new Set((ev.actors || []).map(resolveName).filter((n) => n && !isBlacklisted(n))));
        const actorSet = new Set(actors);
        const summaryStr = String(ev.summary || '');

        if (ev.reality === 'fact') {
            // Chống suy diễn toàn tri: chỉ ghi vào witnesses thực sự có mặt lúc đó; đồng thời khi có nhiều người (>=3) và có actors rõ ràng,
            // chỉ ghi vào người trong cuộc chính hoặc nhân vật có mặt được nhắc rõ tên chính/biệt danh trong tóm tắt, tránh trang của người đứng xem không liên quan bị chuyện của người khác lấp đầy.
            const filterBystanders = witnesses.length >= 3 && actors.length > 0;
            for (const wName of witnesses) {
                if (filterBystanders && !actorSet.has(wName)) {
                    const pid = normalizePageId(wName);
                    const rp = pageIdToPath.get(pid);
                    const existAliases = rp && nextFiles[rp] ? (parsePageMarkdown(nextFiles[rp]).frontmatter.aliases || []) : [];
                    const mentioned = summaryStr.includes(wName) || existAliases.some((a) => a && summaryStr.includes(a));
                    if (!mentioned) continue;
                }
                const entry = loadOrCreateEntity(wName, 'character', { first_floor: fl });
                if (!entry) continue;
                if (isSectionLocked(entry.page, 'Sự thật đã biết')) {
                    protectedLogs.push(`Tiểu mục đã khóa, bỏ qua ghi vào [${entry.name}##Sự thật đã biết]: F${fl}`);
                    continue;
                }
                const sec = ensureSection(entry.page, 'Sự thật đã biết');
                appendUniqueBullet(sec, `[F${fl}] ${ev.summary}${cite}`);
                entry.page.frontmatter.updated_through = Math.max(Number(entry.page.frontmatter.updated_through || 0), fl);
                addSourceIfMissing(entry.page, rawRelPath);
            }
            timelineLines.push(`[F${fl}] ${ev.summary}${cite}`);
        } else {
            // dream / imagination / lie / rumor / flashback bắt buộc cách ly vào "## Ghi chép phi sự thật", tuyệt không trộn vào vùng sự thật!
            const targetNames = actors.length > 0 ? actors : witnesses;
            for (const tName of targetNames) {
                const entry = loadOrCreateEntity(tName, 'character', { first_floor: fl });
                if (!entry) continue;
                if (isSectionLocked(entry.page, 'Ghi chép phi sự thật')) {
                    protectedLogs.push(`Tiểu mục đã khóa, bỏ qua ghi vào [${entry.name}##Ghi chép phi sự thật]: F${fl}`);
                    continue;
                }
                const sec = ensureSection(entry.page, 'Ghi chép phi sự thật');
                appendUniqueBullet(sec, `[F${fl}][${ev.reality}] ${ev.summary}${cite}`);
                entry.page.frontmatter.updated_through = Math.max(Number(entry.page.frontmatter.updated_through || 0), fl);
                addSourceIfMissing(entry.page, rawRelPath);
            }
        }
    }

    // 3. Xử lý entity_ops (định vị chính xác tới tiểu mục chỉ định và được khóa 🔒 bảo vệ)
    const riskSignals = [];
    for (const op of changeset.entity_ops || []) {
        const canonical = resolveName(op.entity);
        if (!canonical || isBlacklisted(canonical)) continue;
        const entry = loadOrCreateEntity(canonical, op.category || 'character', { first_floor: op.floor || floorRange[1] });
        if (!entry) continue;
        const fl = normalizeBatchFloor(op.floor, floorRange);
        const cite = makeCiteTag(rawRelPath, fl);

        if (isPageLocked(entry.page)) {
            protectedLogs.push(`Cả trang đã khóa, bỏ qua lệnh ${op.op}: ${entry.name}`);
            continue;
        }

        // Gia cố khi biên soạn lại một khoảng: lệnh loại trạng thái ghi giá trị "tại thời điểm đó", tuyệt đối không được ghi đè trạng thái hiện tại theo tiến độ mới nhất
        if (recompileRange && (op.op === 'set_status' || op.op === 'set_state' || op.op === 'set_relation')) {
            protectedLogs.push(`Biên soạn lại khoảng: bỏ qua lệnh loại trạng thái ${op.op}: ${entry.name} (trạng thái hiện tại lấy theo tiến độ mới nhất, không bị khoảng cũ kéo lùi)`);
            continue;
        }

        if (op.op === 'set_status') {
            const oldStatus = entry.page.frontmatter.status || 'alive';
            const newStatus = op.value.toLowerCase();
            if (!VALID_ENTITY_STATUSES.has(newStatus)) {
                // Model phụ hay điền nhầm trạng thái thông thường vào set_status: âm thầm tự chuyển sang slot "Trạng thái hiện tại", không spam cảnh báo và không làm bẩn enum sống/chết
                if (!isSectionLocked(entry.page, 'Trạng thái hiện tại')) {
                    const sec = ensureSection(entry.page, 'Trạng thái hiện tại');
                    upsertKeyedBullet(sec, 'Trạng thái: ', `Trạng thái: ${op.value} (F${fl})${cite}`);
                }
            } else if (oldStatus !== newStatus) {
                entry.page.frontmatter.status = newStatus;
                changeLog.push({ type: 'status_change', entity: entry.name, oldStatus, newStatus, floor: fl });
                if (newStatus === 'dead' || newStatus === 'missing') {
                    riskSignals.push({
                        kind: 'deathOrMissing',
                        entity: entry.name,
                        detail: `${entry.name} đổi trạng thái thành ${newStatus} (trước đó: ${oldStatus})`
                    });
                }
            }
        } else if (op.op === 'set_state') {
            if (isSectionLocked(entry.page, 'Trạng thái hiện tại')) {
                protectedLogs.push(`Tiểu mục đã khóa, bỏ qua cập nhật [${entry.name}##Trạng thái hiện tại]`);
                continue;
            }
            const sec = ensureSection(entry.page, 'Trạng thái hiện tại');
            const field = canonicalStateField(op.field);
            upsertKeyedBullet(sec, `${field}: `, `${field}: ${op.value} (F${fl})${cite}`);
        } else if (op.op === 'set_core') {
            if (isSectionLocked(entry.page, 'Thiết lập cốt lõi')) {
                protectedLogs.push(`Tiểu mục đã khóa, bỏ qua cập nhật [${entry.name}##Thiết lập cốt lõi]`);
                continue;
            }
            const sec = ensureSection(entry.page, 'Thiết lập cốt lõi');
            appendUniqueBullet(sec, `${op.value}${cite}`);
        } else if (op.op === 'set_relation') {
            if (isSectionLocked(entry.page, 'Quan hệ nhân vật')) {
                protectedLogs.push(`Tiểu mục đã khóa, bỏ qua cập nhật [${entry.name}##Quan hệ nhân vật]`);
                continue;
            }
            const target = resolveName(op.target);
            if (!target) continue;
            const sec = ensureSection(entry.page, 'Quan hệ nhân vật');
            const prevItems = parseSectionBullets(sec.content);
            const prefix = `[[${target}]]: `;
            const oldLine = prevItems.find((x) => x.startsWith(prefix)) || '';
            upsertKeyedBullet(sec, prefix, `${prefix}${op.value} (F${fl})${cite}`);
            // Phát hiện rủi ro quan hệ đảo chiều địch/bạn
            const wasHostile = /敌|仇|杀|恨|背叛/.test(oldLine) || VI_HOSTILE_RE.test(oldLine);
            const wasFriendly = /盟|友|爱|信任|亲密|师/.test(oldLine) || VI_FRIENDLY_RE.test(oldLine) || /(?<![\p{L}])(?:sư phụ|sư tôn|đồ đệ|sư đồ)(?![\p{L}])/iu.test(oldLine);
            const nowHostile = /敌|仇|杀|恨|背叛|决裂/.test(op.value) || VI_HOSTILE_RE.test(op.value) || /(?<![\p{L}])đoạn tuyệt(?![\p{L}])/iu.test(op.value);
            const nowFriendly = /盟|友|爱|信任|亲密|和解/.test(op.value) || VI_FRIENDLY_RE.test(op.value) || /(?<![\p{L}])hòa giải(?![\p{L}])/iu.test(op.value);
            if ((wasFriendly && nowHostile) || (wasHostile && nowFriendly)) {
                riskSignals.push({
                    kind: 'relationFlip',
                    entity: entry.name,
                    detail: `${entry.name} và ${target} đảo chiều quan hệ: ${op.value}`
                });
            }
        } else if (op.op === 'add_hearsay') {
            if (isSectionLocked(entry.page, 'Ranh giới nhận thức')) {
                protectedLogs.push(`Tiểu mục đã khóa, bỏ qua ghi vào [${entry.name}##Ranh giới nhận thức]`);
                continue;
            }
            const sec = ensureSection(entry.page, 'Ranh giới nhận thức');
            const fromWho = op.from ? resolveName(op.from) : 'Nguồn không rõ';
            appendUniqueBullet(sec, `[F${fl}][thuật lại từ: ${fromWho}] ${op.value}${cite}`);
        } else if (op.op === 'add_secret') {
            if (isSectionLocked(entry.page, 'Bí mật')) {
                protectedLogs.push(`Tiểu mục đã khóa, bỏ qua ghi vào [${entry.name}##Bí mật]`);
                continue;
            }
            const sec = ensureSection(entry.page, 'Bí mật');
            appendUniqueBullet(sec, `[F${fl}] ${op.value}${cite}`);
            riskSignals.push({
                kind: 'secretChanged',
                entity: entry.name,
                detail: `${entry.name} thêm mới hoặc thay đổi bí mật cốt lõi: ${op.value.slice(0, 60)}`
            });
        }

        entry.page.frontmatter.updated_through = Math.max(Number(entry.page.frontmatter.updated_through || 0), fl);
        addSourceIfMissing(entry.page, rawRelPath);
    }

    // 4. Cập nhật wiki/_meta/state.md, timeline.md, foreshadowing.md và tạo trang tóm tắt màn này
    const statePage = loadExistingMeta('wiki/_meta/state.md', 'Ảnh chụp trạng thái cảnh hiện tại');
    if (recompileRange && statePage) {
        protectedLogs.push('Biên soạn lại khoảng: bỏ qua cập nhật ảnh chụp cảnh hiện tại (state.md), cảnh lấy theo tiến độ mới nhất');
    }
    if (statePage && !recompileRange && !isPageLocked(statePage)) {
        const timeSec = ensureSection(statePage, 'Thời gian và địa điểm hiện tại');
        if (!isSectionLocked(statePage, 'Thời gian và địa điểm hiện tại')) {
            const locText = (changeset.locations || []).map((l) => {
                const normLoc = resolveName(l, 'location');
                const exists = pageIdToPath.has(normalizePageId(normLoc));
                return exists ? (normLoc === l ? `[[${normLoc}]]` : `[[${normLoc}]] (${l})`) : l;
            }).join(', ') || 'Chưa rõ';
            const timeText = changeset.story_time?.end || changeset.story_time?.start || 'Tiếp nối đoạn trước';
            timeSec.content = formatSectionBullets([
                `Thời gian cốt truyện: ${timeText}`,
                `Địa điểm hiện tại: ${locText}`,
                `Phạm vi tầng: F${floorRange[0]}-F${floorRange[1]}`
            ]);
        }
        const castSec = ensureSection(statePage, 'Nhân vật có mặt hiện tại');
        if (!isSectionLocked(statePage, 'Nhân vật có mặt hiện tại') && changeset.active_cast?.length) {
            const castList = Array.from(new Set(changeset.active_cast.map(resolveName).filter((n) => n && !isBlacklisted(n))));
            castSec.content = formatSectionBullets(castList.map((n) => `[[${n}]]`));
        }
        const evSec = ensureSection(statePage, 'Sự kiện đang diễn ra');
        if (!isSectionLocked(statePage, 'Sự kiện đang diễn ra') && changeset.episode_summary) {
            evSec.content = `- ${changeset.episode_summary.slice(0, 260)}`;
        }
        statePage.frontmatter.updated_through = floorRange[1];
        addSourceIfMissing(statePage, rawRelPath);
    }

    const timelinePage = loadExistingMeta('wiki/_meta/timeline.md', 'Dòng thời gian biên niên');
    if (timelinePage && !isPageLocked(timelinePage) && timelineLines.length > 0) {
        const sec = ensureSection(timelinePage, 'Niên biểu sự kiện');
        if (!isSectionLocked(timelinePage, 'Niên biểu sự kiện')) {
            for (const line of timelineLines) appendUniqueBullet(sec, line);
        }
        timelinePage.frontmatter.updated_through = floorRange[1];
    }

    const fsPage = loadExistingMeta('wiki/_meta/foreshadowing.md', 'Theo dõi phục bút và nghi vấn chưa giải');
    if (fsPage && !recompileRange && !isPageLocked(fsPage) && (changeset.foreshadowing_ops || []).length > 0) {
        const openSec = ensureSection(fsPage, 'Phục bút chưa thu hồi');
        const resolvedSec = ensureSection(fsPage, 'Phục bút đã thu hồi');
        for (const fop of changeset.foreshadowing_ops) {
            const fFloor = normalizeBatchFloor(fop.floor, floorRange);
            const cite = makeCiteTag(rawRelPath, fFloor);
            if (fop.op === 'open' && !isSectionLocked(fsPage, 'Phục bút chưa thu hồi')) {
                appendUniqueBullet(openSec, `[${fop.id}][F${fFloor}] ${fop.text}${cite}`);
            } else if (fop.op === 'resolve') {
                if (!isSectionLocked(fsPage, 'Phục bút chưa thu hồi')) {
                    const remain = parseSectionBullets(openSec.content).filter((l) => !l.includes(`[${fop.id}]`));
                    openSec.content = formatSectionBullets(remain);
                }
                if (!isSectionLocked(fsPage, 'Phục bút đã thu hồi')) {
                    appendUniqueBullet(resolvedSec, `[${fop.id}][thu hồi ở F${fFloor}] ${fop.text}${cite}`);
                }
            }
        }
        fsPage.frontmatter.updated_through = floorRange[1];
    }

    // Tạo trang tóm tắt màn này wiki/episodes/ep-XXXX-YYYY.md
    const epRelPath = `wiki/episodes/ep-${padFloor(floorRange[0])}-${padFloor(floorRange[1])}.md`;
    const epBatchId = makeBatchId(floorRange[0], floorRange[1]);
    const epMd = serializePageMarkdown({
        frontmatter: {
            title: `Tóm tắt màn ${epBatchId}`,
            category: 'episode',
            summary: (changeset.episode_summary || `${epBatchId} - ghi chép cốt truyện`).slice(0, 100),
            tags: ['episode'],
            first_floor: floorRange[0],
            updated_through: floorRange[1],
            sources: rawRelPath ? [rawRelPath] : []
        },
        intro: '',
        sections: [
            {
                heading: 'Khái quát màn này',
                locked: false,
                content: formatSectionBullets([
                    `Khoảng thời gian: ${changeset.story_time?.start || '?'} → ${changeset.story_time?.end || '?'}`,
                    `Địa điểm liên quan: ${(changeset.locations || []).map((l) => {
                        const normLoc = resolveName(l, 'location');
                        return pageIdToPath.has(normalizePageId(normLoc)) ? `[[${normLoc}]]` : l;
                    }).join(', ') || 'Chưa ghi nhận'}`,
                    `Nhân vật có mặt: ${(changeset.active_cast || []).map((c) => `[[${resolveName(c)}]]`).join(', ') || 'Chưa ghi nhận'}`
                ])
            },
            {
                heading: 'Tóm tắt cốt truyện khách quan',
                locked: false,
                content: changeset.episode_summary || 'Lô này không có biến động tuyến chính đáng kể.'
            },
            {
                heading: 'Chỉ mục sự kiện then chốt',
                locked: false,
                content: formatSectionBullets(timelineLines)
            }
        ]
    });
    nextFiles[epRelPath] = epMd;

    // 5. Vượt ngân sách chỉ "đánh dấu", không gấp/nén ngay trên đường ghi (tách rời, xem src/write-path/compactor.js):
    // trước đây chỗ này nén mất mát sự thật cũ thành một câu lưu trữ ngay tại chỗ, lại gọi tuần tự model phụ để trau chuốt, là nguyên nhân chính khiến Step 2 chậm,
    // và việc nén diễn ra trước khi nhập kho, chi tiết đã bị nén mất thì không bao giờ tìm lại được, trái với mục tiêu ban đầu "ngữ cảnh dài không mất chi tiết".
    // Giờ việc ghi chỉ lo ghi trung thực; trang nào vượt ngân sách thì chỉ ghi vào overBudgetPages,
    // để thành phần chỉnh lý ngân sách độc lập xử lý sau khi ghi xong (chuyển sang trang lưu trữ, không xóa nguyên văn).
    const overBudgetPages = [];
    {
        const characterTiers = settings?.injection?.characterTiers;
        for (const [relPath, page] of parsedCache.entries()) {
            if (page.frontmatter.category !== 'character') continue;
            const tierCfg = resolveCharacterTierConfig(page.frontmatter.tier, characterTiers);
            const factSec = page.sections.find((s) => s.heading === 'Sự thật đã biết');
            if (!factSec) continue;
            const count = parseSectionBullets(factSec.content || '').length;
            if (count > tierCfg.foldFacts) {
                overBudgetPages.push({ relPath, title: page.frontmatter.title || relPath, factCount: count, budget: tierCfg.foldFacts });
            }
        }
    }

    // 6. Ghi lại mọi trang đã sửa (không còn tự kéo ra trang gốc rỗng cho mọi [[liên kết đôi]] tạm thời, tránh một căn phòng/sân trường bị tách thành 5 trang rỗng)
    // Trước khi ghi lại, sắp "Sự thật đã biết / Niên biểu sự kiện" theo số tầng tăng dần: khi biên soạn lại khoảng cũ, sự thật mới được nối vào cuối,
    // nếu không sắp thì trang sẽ lộn xộn kiểu 1-80, 100-620, 80-100 (sắp theo cite tầng, dòng không có mốc giữ nguyên thứ tự tương đối và xếp sau)
    const floorKeyOf = (line) => {
        const m = String(line).match(/\[F(\d+)/) || String(line).match(/#F(\d+)/);
        return m ? Number(m[1]) : Number.MAX_SAFE_INTEGER;
    };
    const sortSectionByFloor = (page, heading) => {
        const sec = page.sections.find((s) => s.heading === heading);
        if (!sec) return;
        const bullets = parseSectionBullets(sec.content || '');
        if (bullets.length < 2) return;
        const decorated = bullets.map((b, i) => ({ b, i, k: floorKeyOf(b) }));
        decorated.sort((x, y) => (x.k - y.k) || (x.i - y.i));
        sec.content = formatSectionBullets(decorated.map((d) => d.b));
    };
    for (const [relPath, page] of parsedCache.entries()) {
        sortSectionByFloor(page, 'Sự thật đã biết');
        sortSectionByFloor(page, 'Niên biểu sự kiện');
        nextFiles[relPath] = serializePageMarkdown(page);
    }

    // 6.5 Chuẩn hóa biệt danh trong liên kết đôi nội tuyến của thân văn: [[biệt danh]] -> [[tên chính]].
    // Model phụ hay viết liên kết đôi bằng biệt danh kiểu [[Tiểu Tuyết]] / [[nửa mảnh ngọc tàn]] trong thân sự thật; nếu không chuẩn hóa,
    // WASM wiki_lint chỉ khớp chính xác theo tiêu đề trang, sẽ báo hết thành BROKEN_LINK.
    // Chỉ viết lại những liên kết xác định được qua bảng biệt danh (tiêu đề trang / frontmatter aliases / bảng tên chính bắt buộc), liên kết lạ giữ nguyên.
    for (const relPath of Object.keys(nextFiles)) {
        if (!relPath.startsWith('wiki/') || !relPath.endsWith('.md')) continue;
        const before = nextFiles[relPath];
        if (!before.includes('[[')) continue;
        nextFiles[relPath] = before.replace(/\[\[([^\]|]+)(\|[^\]]*)?\]\]/g, (m, rawName, pipe) => {
            const canonical = aliasToCanonicalTitle.get(String(rawName).trim().toLowerCase());
            return canonical ? `[[${canonical}${pipe || ''}]]` : m;
        });
    }

    // Thu thập danh sách Diff của các file thay đổi
    const fileDiffs = [];
    const allPaths = new Set([...Object.keys(currentFiles), ...Object.keys(nextFiles)]);
    for (const p of allPaths) {
        const before = currentFiles[p] ?? '';
        const after = nextFiles[p] ?? '';
        if (before !== after) {
            fileDiffs.push({
                relPath: p,
                status: !before ? 'added' : (!after ? 'removed' : 'modified'),
                before,
                after
            });
        }
    }

    // Đồng bộ cảnh báo xung đột
    for (const conf of changeset.conflicts || []) {
        riskSignals.push({
            kind: 'conflictAlert',
            entity: conf.entity || 'Toàn cục',
            detail: conf.detail
        });
    }

    return {
        nextFiles,
        fileDiffs,
        protectedLogs,
        riskSignals,
        changeLog,
        overBudgetPages
    };
}

// "Dọn cũ theo tầng" trước khi biên soạn lại một khoảng: gỡ các dòng sự thật cũ có tầng trích dẫn nằm trong [startFloor, endFloor]
// khỏi mọi trang Wiki, rồi để changeset mới ghi lại.
// Chỉ nhận mốc tầng trong dòng ([F38] / #F0038 của cite / [F1-F20 lưu trữ]), dòng không khớp thì không động tới,
// vì vậy viết lại một khoảng sẽ không làm hại sự thật của khoảng khác.
// Ngoại lệ: dòng tổng hợp lưu trữ (vd. [F1-F20 lưu trữ]) chỉ bị xóa khi khoảng tầng của nó nằm trọn trong khoảng biên soạn lại,
// chồng lấn một phần thì giữ lại (không tách được dòng tổng hợp, thà giữ cũ còn hơn xóa nhầm sự thật của khoảng khác).
export function purgeFloorRangeFromFiles(files, startFloor, endFloor) {
    const out = { ...files };
    let removed = 0;
    const inRange = (n) => n >= startFloor && n <= endFloor;

    const lineFloorRefs = (line) => {
        const refs = [];
        // Hỗ trợ tầng đơn [F38], khoảng thuần [F1-F20] và khoảng lưu trữ có chữ [F1-F20 lưu trữ 5 mục]
        for (const m of line.matchAll(/\[F(\d+)(?:-F?(\d+))?(?:\s+[^\]]*)?\]/g)) {
            refs.push({ from: Number(m[1]), to: Number(m[2] || m[1]), isRange: Boolean(m[2]) });
        }
        for (const m of line.matchAll(/#F(\d+)/g)) {
            refs.push({ from: Number(m[1]), to: Number(m[1]), isRange: false });
        }
        return refs;
    };

    for (const relPath of Object.keys(out)) {
        // Trang tóm tắt màn: xóa cả trang nếu khoảng trong tên file chồng lấn khoảng biên soạn lại (sẽ được lô mới dựng lại)
        const epMatch = relPath.match(/^wiki\/episodes\/ep-(\d+)-(\d+)\.md$/);
        if (epMatch) {
            const [s, e] = [Number(epMatch[1]), Number(epMatch[2])];
            if (s <= endFloor && e >= startFloor) { delete out[relPath]; removed++; }
            continue;
        }
        if (!relPath.startsWith('wiki/') || !relPath.endsWith('.md')) continue;
        const page = parsePageMarkdown(out[relPath]);
        let touched = false;
        for (const sec of page.sections) {
            const lines = String(sec.content || '').split('\n');
            const kept = lines.filter((line) => {
                if (!line.trim()) return true;
                const refs = lineFloorRefs(line);
                if (!refs.length) return true;
                const drop = refs.some((r) => r.isRange
                    ? (r.from >= startFloor && r.to <= endFloor)
                    : inRange(r.from));
                if (drop) { removed++; touched = true; }
                return !drop;
            });
            if (kept.length !== lines.length) sec.content = kept.join('\n');
        }
        if (touched) out[relPath] = serializePageMarkdown(page);
    }
    return { files: out, removed };
}
