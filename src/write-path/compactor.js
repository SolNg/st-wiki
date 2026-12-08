// Công cụ chỉnh lý lưu trữ độc lập và gộp lưu trữ lịch sử trở lại (tách rời khỏi đường ghi)
//
// - compactVaultFiles: khi cần, chuyển không mất mát các sự thật cũ của trang nhân vật quá dài sang *-archive.md;
// - mergeArchivesIntoMainPages: gộp không mất mát các *-archive.md còn sót từ trước trở lại trang chính của nhân vật và dọn trang tách.

import { parsePageMarkdown, serializePageMarkdown, parseSectionBullets, formatSectionBullets} from '../engine/markdown-ast.js';

export const DEFAULT_COMPACTION_BUDGETS = Object.freeze({
defaultKeepFacts: 40,
byTier: { core: 60, major: 36, minor: 16},
byCategory: {},
byTitle: {}
});

export function resolveKeepFacts(page, budgets = {}) {
    const fm = page.frontmatter || {};
    const b = { ...DEFAULT_COMPACTION_BUDGETS, ...budgets };
    if (fm.title && b.byTitle && Number(b.byTitle[fm.title]) > 0) return Number(b.byTitle[fm.title]);
    if (fm.tier && b.byTier && Number(b.byTier[fm.tier]) > 0) return Number(b.byTier[fm.tier]);
    if (fm.category && b.byCategory && Number(b.byCategory[fm.category]) > 0) return Number(b.byCategory[fm.category]);
    return Number(b.defaultKeepFacts) || 40;
}

function archiveRelPath(relPath) {
return relPath.replace(/\.md$/, '-archive.md');
}

// Chạy một lần chỉnh lý ngân sách cho toàn kho: chuyển các sự thật cũ nhất vượt ngân sách trong "Sự thật đã biết" của trang nhân vật sang trang lưu trữ.
// Trả về { files, report}, report ghi mỗi trang đã chuyển bao nhiêu mục (chuyển 0 mục thì files tương đương tham số vào).
export function compactVaultFiles(files, budgets = {}) {
const out = {...files};
const report = [];

for (const relPath of Object.keys(files)) {
if (!relPath.startsWith('wiki/') ||!relPath.endsWith('.md') || relPath.endsWith('-archive.md')) continue;
const page = parsePageMarkdown(files[relPath]);
if (page.frontmatter.category!== 'character') continue;
const factSec = page.sections.find((s) => s.heading === 'Sự thật đã biết');
if (!factSec) continue;

const keep = resolveKeepFacts(page, budgets);
const bullets = parseSectionBullets(factSec.content || '');
if (bullets.length <= keep) continue;

const older = bullets.slice(0, bullets.length - keep);
const recent = bullets.slice(bullets.length - keep);
factSec.content = formatSectionBullets(recent);

// Trang lưu trữ: tạo mới hoặc nối thêm, chép nguyên văn (không mất mát)
const arcPath = archiveRelPath(relPath);
let arcPage;
if (out[arcPath]) {
arcPage = parsePageMarkdown(out[arcPath]);
} else {
arcPage = {
frontmatter: {
title: `${page.frontmatter.title || relPath} · Lưu trữ`,
category: 'archive',
summary: `${page.frontmatter.title || ''} - lưu trữ sự thật lịch sử (do chỉnh lý ngân sách chuyển vào, giữ nguyên văn không mất mát)`,
aliases: [], tags: [], status: '', tier: '', first_floor: '', updated_through: '', locked: false, locked_sections: [], sources: [], extra: {}
},
intro: '',
sections: [{ heading: 'Sự thật lưu trữ', content: '', locked: false}]
};
}
let arcSec = arcPage.sections.find((s) => s.heading === 'Sự thật lưu trữ');
if (!arcSec) { arcSec = { heading: 'Sự thật lưu trữ', content: '', locked: false}; arcPage.sections.push(arcSec);}
const existing = new Set(parseSectionBullets(arcSec.content || ''));
const toAdd = older.filter((b) =>!existing.has(b));
const mergedArc = [...parseSectionBullets(arcSec.content || ''), ...toAdd].map((b, i) => {
    const m = String(b).match(/\[F(\d+)/) || String(b).match(/#F(\d+)/);
    return { b, i, k: m ? Number(m[1]) : Number.MAX_SAFE_INTEGER };
});
mergedArc.sort((x, y) => (x.k - y.k) || (x.i - y.i));
arcSec.content = formatSectionBullets(mergedArc.map((x) => x.b));

out[relPath] = serializePageMarkdown(page);
out[arcPath] = serializePageMarkdown(arcPage);
report.push({ relPath, archiveRelPath: arcPath, title: page.frontmatter.title || relPath, moved: toAdd.length, kept: recent.length, budget: keep});
}

return { files: out, report};
}

/** Liệt kê mọi trang lưu trữ nhân vật còn sót từ trước trong kho (wiki/characters/*-archive.md). */
export function listLegacyArchivePaths(files = {}) {
    return Object.keys(files || {})
        .filter((rp) => rp.startsWith('wiki/characters/') && rp.endsWith('-archive.md'))
        .sort();
}

/**
 * Gộp không mất mát các *-archive.md còn sót từ trước trở lại tiểu mục "Sự thật đã biết" của trang nhân vật chính tương ứng (khử trùng và sắp theo tầng tăng dần),
 * sau đó gỡ các trang lưu trữ tách tương ứng. Trả về { files, report }.
 */
export function mergeArchivesIntoMainPages(files = {}) {
    const out = { ...files };
    const report = [];
    const floorOf = (line) => {
        const m = String(line || '').match(/\[F(\d+)/) || String(line || '').match(/#F(\d+)/);
        return m ? Number(m[1]) : Number.MAX_SAFE_INTEGER;
    };

    for (const arcPath of listLegacyArchivePaths(files)) {
        const mainPath = arcPath.replace(/-archive\.md$/, '.md');
        const arcPage = parsePageMarkdown(out[arcPath] || '');
        const arcSec = arcPage.sections.find((s) => s.heading === 'Sự thật lưu trữ') || arcPage.sections[0];
        const arcBullets = arcSec ? parseSectionBullets(arcSec.content || '') : [];

        if (!out[mainPath]) {
            // Nếu trang chính không còn tồn tại thì bỏ qua, không xóa nhầm lưu trữ mồ côi
            continue;
        }
        const mainPage = parsePageMarkdown(out[mainPath]);
        let factSec = mainPage.sections.find((s) => s.heading === 'Sự thật đã biết');
        if (!factSec) {
            factSec = { heading: 'Sự thật đã biết', content: '', locked: false };
            mainPage.sections.push(factSec);
        }
        const mainBullets = parseSectionBullets(factSec.content || '');
        const seen = new Set(mainBullets);
        const added = arcBullets.filter((b) => b && !seen.has(b));
        const merged = [...mainBullets, ...added].map((b, i) => ({ b, i, k: floorOf(b) }));
        merged.sort((x, y) => (x.k - y.k) || (x.i - y.i));
        factSec.content = formatSectionBullets(merged.map((x) => x.b));

        out[mainPath] = serializePageMarkdown(mainPage);
        delete out[arcPath];
        report.push({
            mainPath,
            archivePath: arcPath,
            title: mainPage.frontmatter.title || mainPath,
            restored: added.length,
            totalFacts: merged.length
        });
    }

    return { files: out, report };
}
