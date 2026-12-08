// Đường ghi Step 3: kiểm tra logic riêng của RP (người chết sống lại / tầng vượt khoảng / đụng biệt danh / bảo vệ chống co rút) và phân luồng kiểm soát rủi ro

import { parsePageMarkdown, parseSectionBullets } from '../engine/markdown-ast.js';
import { normalizePageId } from '../engine/vault-manager.js';

export function runRpLint({
    currentFiles = {},
    nextFiles = {},
    changeset = null,
    maxValidFloor = 0
} = {}) {
    const issues = [];
    const riskSignals = [];

    const addIssue = (severity, code, pageId, detail, lineNumber = 0) => {
        issues.push({ severity, code, page_id: pageId, line_number: lineNumber, detail });
    };

    // 1. Phân tích metadata mọi trang trong kho, lập bảng trạng thái và bảng biệt danh
    const statusById = new Map();
    const titleById = new Map();
    const aliasOwners = new Map(); // lowerAlias -> [{ pageId, title }]

    for (const [relPath, content] of Object.entries(nextFiles)) {
        if (!relPath.startsWith('wiki/') || !relPath.endsWith('.md')) continue;
        const pid = normalizePageId(relPath);
        const parsed = parsePageMarkdown(content);
        const fm = parsed.frontmatter;
        const title = fm.title || pid;
        titleById.set(pid, title);
        if (fm.status) {
            statusById.set(pid, fm.status.toLowerCase());
        }
        // Ghi lại mọi biệt danh để phát hiện đụng độ
        for (const a of fm.aliases || []) {
            const key = String(a || '').trim().toLowerCase();
            if (!key) continue;
            if (!aliasOwners.has(key)) aliasOwners.set(key, []);
            aliasOwners.get(key).push({ pageId: pid, title, alias: a });
        }
    }

    // Đồng thời kiểm tra nhân vật đã chết trong kho cũ (tránh lần thay đổi này âm thầm đổi người chết sang trạng thái khác hoặc cho người chết hành động luôn)
    const prevStatusById = new Map();
    for (const [relPath, content] of Object.entries(currentFiles)) {
        if (!relPath.startsWith('wiki/') || !relPath.endsWith('.md')) continue;
        const pid = normalizePageId(relPath);
        const parsed = parsePageMarkdown(content);
        if (parsed.frontmatter.status) {
            prevStatusById.set(pid, parsed.frontmatter.status.toLowerCase());
        }
    }

    // 1.5 Phát hiện quan hệ lạc hậu: sự thật của trang nhân vật đã tiến rất xa, nhưng một mục quan hệ nhân vật vẫn dừng ở tầng rất sớm.
    // Quy tắc chống báo nhầm (giữ nhất quán với profile-synthesizer):
    // - Vừa làm mới tổng hợp hồ sơ nhân vật gần đây (synthesized_through cách sự thật mới nhất < 60 tầng) thì không báo nhầm lặp lại;
    // - Đối tượng quan hệ sau tầng đứng lại chưa từng xuất hiện lại trong sự thật của trang (người quen cũ lâu không xuất hiện) thì không báo nhầm.
    for (const [relPath, content] of Object.entries(nextFiles)) {
        if (!relPath.startsWith('wiki/characters/') || !relPath.endsWith('.md')) continue;
        const pid = normalizePageId(relPath);
        const parsed = parsePageMarkdown(content);
        const factSec = parsed.sections.find((x) => x.heading === 'Sự thật đã biết');
        const relSec = parsed.sections.find((x) => x.heading === 'Quan hệ nhân vật');
        if (!factSec || !relSec) continue;
        const floorOf = (line) => {
            const s = String(line || '');
            const m = s.match(/\[F(\d+)/) || s.match(/[（(]F(\d+)[）)]/) || s.match(/#F(\d+)/);
            return m ? Number(m[1]) : null;
        };
        const factBullets = parseSectionBullets(factSec.content);
        const factFloors = factBullets.map(floorOf).filter((n) => n != null);
        if (!factFloors.length) continue;
        const maxFactFloor = Math.max(...factFloors);
        const synthThrough = Number(parsed.frontmatter?.extra?.synthesized_through || 0);
        if (synthThrough > 0 && maxFactFloor - synthThrough < 60) continue;

        for (const bullet of parseSectionBullets(relSec.content)) {
            const f = floorOf(bullet);
            if (f == null || maxFactFloor - f < 150) continue;
            const tm = String(bullet).match(/\[\[([^\]|]+)(?:\|[^\]]+)?\]\]/);
            const targetName = tm ? tm[1].trim() : '';
            if (targetName) {
                const seenAny = factBullets.some((fb) => fb.includes(targetName));
                const seenLater = factBullets.some((fb) => {
                    const ff = floorOf(fb);
                    return ff != null && ff > f + 20 && fb.includes(targetName);
                });
                // Nếu người này quả có xuất hiện trong sự thật thời kỳ đầu nhưng sau tầng f không xuất hiện lại, nghĩa là người quen cũ lâu không gặp, không báo nhầm là lạc hậu
                if (seenAny && !seenLater) continue;
            }
            addIssue('WARNING', 'STALE_RELATION', pid,
                `Quan hệ nhân vật "${bullet.slice(0, 40)}" dừng ở F${f}, nhưng sự thật của trang này đã tới F${maxFactFloor}, nên đối chiếu nguyên văn để xác minh và cập nhật đồng bộ số tầng ở cuối`);
        }
    }

    // 2. Phát hiện đụng biệt danh
    for (const [key, owners] of aliasOwners.entries()) {
        if (owners.length > 1) {
            const names = owners.map((o) => o.title).join(' / ');
            addIssue(
                'WARNING',
                'ALIAS_COLLISION',
                owners[0].pageId,
                `Biệt danh "${owners[0].alias}" đồng thời thuộc về nhiều mục từ: ${names} (hãy phân biệt trong [Prompt & ràng buộc -> Bảng ánh xạ tên chính bắt buộc] hoặc ngay trên trang mục từ)`
            );
        }
    }

    // 3. Phát hiện một trang co rút ngoài dự kiến >30%
    for (const [relPath, before] of Object.entries(currentFiles)) {
        if (!relPath.startsWith('wiki/') || !relPath.endsWith('.md')) continue;
        const after = nextFiles[relPath];
        if (after === undefined) continue;
        if (before.length >= 120) {
            const ratio = (before.length - after.length) / before.length;
            if (ratio > 0.30) {
                const pid = normalizePageId(relPath);
                const pct = Math.round(ratio * 100);
                addIssue(
                    'WARNING',
                    'UNEXPECTED_SHRINK',
                    pid,
                    `Trang ${relPath} bị co rút nội dung ${pct}% (${before.length} → ${after.length} ký tự), nghi mất thông tin`
                );
                riskSignals.push({
                    kind: 'shrinkOver30',
                    entity: titleById.get(pid) || pid,
                    detail: `${relPath} co rút ${pct}%`
                });
            }
        }
    }

    // 4. Kiểm tra sự kiện thời gian thực dựa trên changeset (người chết sống lại + tầng vượt khoảng)
    if (changeset && Array.isArray(changeset.events)) {
        for (const ev of changeset.events) {
            const fl = Number(ev.floor) || 0;
            if (maxValidFloor > 0 && (fl < 1 || fl > maxValidFloor)) {
                addIssue(
                    'ERROR',
                    'FLOOR_OUT_OF_RANGE',
                    'timeline',
                    `Số tầng sự kiện F${fl} vượt khoảng (khoảng tầng hợp lệ 1..${maxValidFloor}): ${ev.summary}`
                );
            }

            if (ev.reality === 'fact') {
                for (const actor of ev.actors || []) {
                    const pid = normalizePageId(actor);
                    const curStatus = statusById.get(pid) || prevStatusById.get(pid);
                    if (curStatus === 'dead') {
                        addIssue(
                            'ERROR',
                            'DEAD_ACTOR_REVIVED',
                            pid,
                            `Nhân vật đã chết "${actor}" (status=dead) xuất hiện ở F${fl} với tư cách người hành động trong sự thật khách quan (fact): "${ev.summary}”`
                        );
                        riskSignals.push({
                            kind: 'conflictAlert',
                            entity: actor,
                            detail: `Cảnh báo người chết sống lại: ${actor} ở F${fl} là người hành động trong fact`
                        });
                    }
                }
            }
        }
    }

    const error_count = issues.filter((i) => i.severity === 'ERROR').length;
    const warning_count = issues.filter((i) => i.severity === 'WARNING').length;
    const info_count = issues.filter((i) => i.severity === 'INFO').length;

    return {
        error_count,
        warning_count,
        info_count,
        issues,
        riskSignals
    };
}

// Phân giải liên kết hỏng có nhận biết biệt danh: WASM wiki_lint chỉ khớp [[liên kết đôi]] chính xác theo tiêu đề trang,
// nhưng thân văn hay dùng biệt danh, tên mụ hoặc tên gọi tắt (vd. Tiểu Tuyết->Lâm Tuyết, Hàn->Thẩm Hàn, nửa mảnh ngọc tàn->ngọc bội Tàn Nguyệt).
// Nếu đích có thể được xác định qua tiêu đề trang, aliases, bảng tên chính bắt buộc, quy tắc tên mụ hoặc hậu tố duy nhất thì không tính là liên kết hỏng;
// liên kết hỏng không xác định được chỉ làm gợi ý, hạ xuống WARNING, không tính vào ERROR.
export function buildLinkResolver(nextFiles = {}, canonicalAliases = []) {
    const titles = [];
    const aliasToTitle = new Map(); // lowerAlias -> title
    for (const [relPath, content] of Object.entries(nextFiles)) {
        if (!relPath.startsWith('wiki/') || !relPath.endsWith('.md')) continue;
        const parsed = parsePageMarkdown(content);
        const title = parsed.frontmatter.title || normalizePageId(relPath);
        titles.push(title);
        aliasToTitle.set(title.toLowerCase(), title);
        for (const a of parsed.frontmatter.aliases || []) {
            const key = String(a || '').trim().toLowerCase();
            if (key && !aliasToTitle.has(key)) aliasToTitle.set(key, title);
        }
    }
    for (const row of canonicalAliases || []) {
        const a = String(row?.alias || '').trim().toLowerCase();
        const c = String(row?.canonical || '').trim();
        if (a && c) aliasToTitle.set(a, c);
    }
    return { titles, aliasToTitle };
}

export function resolveLinkTarget(target, resolver) {
    const clean = String(target || '').trim();
    if (!clean) return null;
    const lower = clean.toLowerCase();
    if (resolver.aliasToTitle.has(lower)) return resolver.aliasToTitle.get(lower);
    // Quy tắc tên mụ: "Tiểu Tuyết"/"小雪" -> tiêu đề hoặc biệt danh kết thúc bằng "Tuyết" hoặc bằng đúng "Tuyết"
    if (clean.length >= 2 && clean.startsWith('小')) {
        const core = clean.slice(1).toLowerCase();
        if (resolver.aliasToTitle.has(core)) return resolver.aliasToTitle.get(core);
        const hits = resolver.titles.filter((ttl) => ttl.toLowerCase().endsWith(core));
        if (hits.length === 1) return hits[0];
    }
    // Tiền tố thân mật tiếng Việt: "Tiểu Tuyết" / "A Tuyết" / "bé Tuyết" -> tiêu đề kết thúc bằng nguyên từ "Tuyết"
    const viPet = clean.normalize('NFC').match(/^(?:tiểu|a|bé|tiểu thư|cô bé)\s+(.+)$/iu);
    if (viPet) {
        const core = viPet[1].trim().toLowerCase();
        if (resolver.aliasToTitle.has(core)) return resolver.aliasToTitle.get(core);
        const hits = resolver.titles.filter((ttl) => {
            const t = ttl.normalize('NFC').toLowerCase();
            return t === core || t.endsWith(' ' + core);
        });
        if (hits.length === 1) return hits[0];
    }
    // Quy tắc tên gọi tắt: đích là hậu tố duy nhất của một tiêu đề nào đó
    // (chữ Hán khớp hậu tố chuỗi; tên Latin/tiếng Việt phải khớp trọn âm tiết, tránh "uyết" khớp vào "Lâm Tuyết")
    const isCjkTarget = /[\u3400-\u9fff]/.test(clean);
    const suffixHits = resolver.titles.filter((ttl) => ttl.length > clean.length && (isCjkTarget
        ? ttl.toLowerCase().endsWith(lower)
        : ttl.normalize('NFC').toLowerCase().endsWith(' ' + lower.normalize('NFC'))));
    if (suffixHits.length === 1) return suffixHits[0];
    return null;
}

export function runCombinedLint({ stagingVault, currentFiles, nextFiles, changeset = null, maxValidFloor = 0, canonicalAliases = [] }) {
    const wasmLint = stagingVault.runLint(true);
    const rpLint = runRpLint({ currentFiles, nextFiles, changeset, maxValidFloor });

    // Hậu xử lý liên kết hỏng: phân giải được qua biệt danh thì xóa luôn; không phân giải được thì hạ xuống WARNING (trỏ tới trang chưa lập không phải lỗi chí mạng,
    // và kiểm tra chạy trên toàn kho, liên kết hỏng lịch sử nếu tính ERROR sẽ lăn cầu tuyết chặn đứng mọi lô mới)
    const resolver = buildLinkResolver(nextFiles, canonicalAliases);
    const issues = [];
    for (const iss of [...wasmLint.issues, ...rpLint.issues]) {
        if (iss.code !== 'BROKEN_LINK') { issues.push(iss); continue; }
        const m = String(iss.detail || '').match(/target page '([^']+)'/) || String(iss.detail || '').match(/\[\[(.+?)\]\]/);
        const target = m ? m[1] : '';
        const resolved = target ? resolveLinkTarget(target, resolver) : null;
        if (resolved) continue; // Tới được qua biệt danh/tên mụ/tên gọi tắt, không tính là vấn đề
        issues.push({ ...iss, severity: 'WARNING', detail: `${iss.detail} (trỏ tới trang chưa lập, đã hạ thành gợi ý, không chặn nhập kho)` });
    }

    const count = (sev) => issues.filter((i) => i.severity === sev).length;
    return {
        total_pages: wasmLint.total_pages,
        total_raw_sources: wasmLint.total_raw_sources,
        error_count: count('ERROR'),
        warning_count: count('WARNING'),
        info_count: count('INFO'),
        issues,
        wasmLint,
        rpLint,
        riskSignals: rpLint.riskSignals
    };
}

export function evaluateReviewGate({ combinedLint, mergerRiskSignals = [], settings }) {
    const policy = settings?.review?.policy || 'risk';
    const flags = settings?.review?.riskFlags || {};
    const allRisks = [...(mergerRiskSignals || []), ...(combinedLint?.riskSignals || [])];

    // Phân biệt "lỗi logic chí mạng gây chặn" với "gợi ý liên kết hỏng thông thường trong đồ thị":
    // BROKEN_LINK cực kỳ phổ biến trong RP dài (AI nhắc tới danh từ chưa lập trang), không dùng làm điều kiện bắt buộc chặn để duyệt, tránh liên kết hỏng lịch sử lăn cầu tuyết chặn đứng các lô sau!
    const blockingErrors = (combinedLint?.issues || []).filter(
        (iss) => iss.severity === 'ERROR' && iss.code !== 'BROKEN_LINK'
    );

    const reasons = [];

    if (policy === 'always') {
        reasons.push('Chính sách duyệt hiện tại là "mọi lô đều cần người duyệt"');
    } else if (policy === 'auto') {
        // Chế độ nhập kho im lặng hoàn toàn tự động: chỉ chặn khi thiết lập sụp đổ nghiêm trọng như "người chết sống lại", vấn đề thông thường cho qua nhập kho luôn
        const deadErrs = blockingErrors.filter((e) => e.code === 'DEAD_ACTOR_REVIVED');
        for (const de of deadErrs) {
            reasons.push(`Cảnh báo người chết sống lại: ${de.detail}`);
        }
    } else {
        // Chế độ risk mặc định: chỉ chặn ERROR logic chí mạng (người chết sống lại/tầng vượt khoảng/thiếu file nguồn) hoặc thay đổi rủi ro cao mà người dùng đã đánh dấu
        if (blockingErrors.length > 0) {
            const first = blockingErrors[0];
            reasons.push(`Có ${blockingErrors.length} lỗi logic (${first.code}: ${first.detail.slice(0, 48)})`);
        }
        for (const r of allRisks) {
            if (flags[r.kind] !== false) {
                reasons.push(r.detail);
            }
        }
    }

    return {
        needsReview: reasons.length > 0,
        reasons: Array.from(new Set(reasons)),
        allRisks,
        blockingErrorCount: blockingErrors.length
    };
}
