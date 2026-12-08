// Đóng gói xuất .zip Obsidian Vault chuẩn hoàn toàn trong bộ nhớ ở frontend và hợp nhất Diff khi nhập (không dịch vụ ngoài, bóc vật lý secrets)

import { zipSync, unzipSync, strToU8, strFromU8 } from '../../vendor/fflate.mjs';
import { sha256HexSync } from './mini-vcs.js';

function buildAgentsGuide(vaultMeta = {}) {
    return [
        '# ST-WikiCore Obsidian Vault',
        '',
        `> Vault ID: ${vaultMeta.vaultId || 'unknown'} | Commit: ${vaultMeta.commitId || 'HEAD'} | Compiled Through: F${vaultMeta.compiledThrough ?? 0}`,
        '',
        '## Quy ước thư mục',
        '- `raw/`: tầng truy nguồn chỉ-đọc gồm các tầng chat và tư liệu gốc bên ngoài, đừng tùy tiện sửa số tầng đã được trích dẫn.',
        '- `wiki/_meta/`: thiết luật thế giới quan (canon.md), ảnh chụp cảnh hiện tại (state.md), dòng thời gian và theo dõi phục bút.',
        '- `wiki/{characters,locations,factions,items,lore,episodes,arcs}/`: mục từ thực thể và cốt truyện, hỗ trợ `[[liên kết hai chiều]]`.',
        '- Thêm `<!-- locked -->` sau tiêu đề tiểu mục hoặc thêm `locked: true` trong Frontmatter để chặn AI chạy nền viết lại nội dung đó.',
        '',
        'Sửa xong thì đóng gói lại thành `.zip` rồi kéo vào bàn làm việc ST-WikiCore [Chờ duyệt & Cỗ máy thời gian -> Nhập Obsidian (.zip)] là tự đối chiếu và hợp nhất.'
    ].join('\n');
}

function buildLogMarkdown(history = []) {
    const lines = ['# Wiki Operation Log', ''];
    for (const c of history) {
        const dt = new Date(c.timestamp || Date.now()).toISOString().replace('T', ' ').slice(0, 19);
        const range = Array.isArray(c.floorRange) ? `F${c.floorRange[0]}-F${c.floorRange[1]}` : '';
        lines.push(`## [${dt}] ${c.source || 'commit'} | ${c.commitId} ${range}`);
        if (c.summary) lines.push(c.summary);
        lines.push('');
    }
    return lines.join('\n');
}

// Xuất HEAD hiện tại thành .zip Obsidian Vault chuẩn và trả về thông tin meta (tuyệt không chạm vào bảng secrets)
export async function exportObsidianZipWithMeta(vcs, vaultManager, { includeRaw = true, level = 3 } = {}) {
    const head = await vcs.getHeadCommit();
    if (!head) {
        throw new Error('Hiện không có commit kho ký ức nào để xuất');
    }
    const files = await vcs.readTreeFiles(head.tree);
    const history = await vcs.getHistory(head.commitId, 60);

    const zipEntries = {};
    let wikiCount = 0;
    let rawCount = 0;
    for (const [relPath, text] of Object.entries(files)) {
        // Chỉ xuất nghiêm ngặt raw/ và wiki/, chặn tận gốc cấu hình hoặc khóa bí mật lọt vào
        const isWiki = relPath.startsWith('wiki/');
        const isRaw = relPath.startsWith('raw/');
        if (!isWiki && !(includeRaw && isRaw)) continue;
        zipEntries[relPath] = strToU8(typeof text === 'string' ? text : String(text ?? ''));
        if (isWiki) wikiCount += 1;
        else if (isRaw) rawCount += 1;
    }

    const indexMd = vaultManager?.mainVault ? vaultManager.mainVault.generateIndexMarkdown() : '# Wiki Index\n';
    zipEntries['index.md'] = strToU8(String(indexMd ?? '# Wiki Index\n'));
    zipEntries['log.md'] = strToU8(buildLogMarkdown(history));
    zipEntries['AGENTS.md'] = strToU8(buildAgentsGuide({
        vaultId: head.vaultId,
        commitId: head.commitId,
        compiledThrough: head.compiledThrough
    }));
    zipEntries['wikicore-export.json'] = strToU8(JSON.stringify({
        schema: 'st-wikicore-export-v1',
        mode: includeRaw ? 'full' : 'wiki-only',
        vaultId: head.vaultId || '',
        commitId: head.commitId || '',
        compiledThrough: Number(head.compiledThrough ?? 0),
        wikiCount,
        rawCount,
        exportedAt: new Date().toISOString()
    }, null, 2));

    const packed = zipSync(zipEntries, { level });
    // Sao thành Uint8Array độc lập offset 0, tránh một số WebView di động đọc lỗi view trên ArrayBuffer dùng chung
    const bytes = packed instanceof Uint8Array ? packed.slice() : new Uint8Array(packed || 0);
    if (bytes.byteLength < 22 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) {
        throw new Error(`Sản phẩm đóng gói ZIP bất thường (${bytes.byteLength} B)`);
    }

    return {
        bytes,
        byteLength: bytes.byteLength,
        fileCount: Object.keys(zipEntries).length,
        wikiCount,
        rawCount,
        compiledThrough: Number(head.compiledThrough ?? 0),
        vaultId: head.vaultId || '',
        commitId: head.commitId || ''
    };
}

// Tương thích chữ ký cũ: xuất HEAD hiện tại thành .zip Obsidian Vault chuẩn (tuyệt không chạm vào bảng secrets)
export async function exportObsidianZip(vcs, vaultManager, options = {}) {
    const res = await exportObsidianZipWithMeta(vcs, vaultManager, options);
    return res.bytes;
}

function unpackZipForImport(zipBytes) {
    const u8 = zipBytes instanceof Uint8Array ? zipBytes : new Uint8Array(zipBytes);
    const entries = unzipSync(u8);

    // Tự bóc một lớp thư mục bọc ngoài cùng nếu có (vd. "nhanvat-vault/wiki/...")
    const rawPaths = Object.keys(entries).filter((p) => !p.endsWith('/') && !p.includes('__MACOSX/'));
    let stripPrefix = '';
    if (rawPaths.length > 0) {
        const firstSegs = new Set(rawPaths.map((p) => p.split('/')[0]));
        if (firstSegs.size === 1) {
            const candidate = Array.from(firstSegs)[0];
            if (!['wiki', 'raw', 'index.md', 'log.md', 'AGENTS.md', 'wikicore-export.json'].includes(candidate)) {
                stripPrefix = `${candidate}/`;
            }
        }
    }

    let manifest = null;
    const incomingFiles = {};
    let incomingRawCount = 0;
    let incomingWikiCount = 0;

    for (const p of rawPaths) {
        const rel = (stripPrefix && p.startsWith(stripPrefix) ? p.slice(stripPrefix.length) : p)
            .replace(/\\/g, '/')
            .replace(/^\/+/, '');
        if (rel === 'wikicore-export.json') {
            try { manifest = JSON.parse(strFromU8(entries[p])); } catch { /* ignore */ }
            continue;
        }
        if (!rel.startsWith('wiki/') && !rel.startsWith('raw/')) {
            continue; // Bỏ qua các file không thuộc cây nguồn như index.md / log.md / AGENTS.md / .obsidian
        }
        if (rel.includes('/.')) continue;
        incomingFiles[rel] = strFromU8(entries[p]);
        if (rel.startsWith('raw/')) incomingRawCount += 1;
        else if (rel.startsWith('wiki/')) incomingWikiCount += 1;
    }

    const importMode = manifest?.mode === 'wiki-only' || incomingRawCount === 0 ? 'wiki-only' : 'full';
    return { incomingFiles, incomingRawCount, incomingWikiCount, manifest, importMode };
}

// Diễn tập tính toán trước khi nhập: nhận diện có phải "gói chỉ Wiki" không, mặc định tự giữ tầng nguyên văn raw/ của HEAD hiện tại, và trả về diff chính xác để hộp thoại xác nhận hiển thị
export async function previewObsidianZipImport(zipBytes, vcs, { preserveExistingRaw = 'auto' } = {}) {
    const { incomingFiles, incomingRawCount, incomingWikiCount, manifest, importMode } = unpackZipForImport(zipBytes);
    const head = await vcs.getHeadCommit();
    const oldTree = head?.tree || {};
    const finalFiles = { ...incomingFiles };

    const shouldPreserveRaw = preserveExistingRaw === true
        || (preserveExistingRaw === 'auto' && incomingRawCount === 0);

    let preservedRawCount = 0;
    if (shouldPreserveRaw && head) {
        const existingRawPaths = Object.keys(oldTree).filter((p) => p.startsWith('raw/') && !(p in finalFiles));
        if (existingRawPaths.length > 0) {
            const oldFiles = await vcs.readTreeFiles(head.tree);
            for (const rp of existingRawPaths) {
                if (typeof oldFiles[rp] === 'string') {
                    finalFiles[rp] = oldFiles[rp];
                    preservedRawCount += 1;
                }
            }
        }
    }

    const diff = { added: [], modified: [], removed: [] };
    for (const [rel, content] of Object.entries(finalFiles)) {
        const h = sha256HexSync(content);
        if (!oldTree[rel]) diff.added.push(rel);
        else if (oldTree[rel] !== h) diff.modified.push(rel);
    }
    for (const oldRel of Object.keys(oldTree)) {
        if (!(oldRel in finalFiles)) {
            diff.removed.push(oldRel);
        }
    }

    return {
        head,
        finalFiles,
        diff,
        manifest,
        importMode,
        incomingWikiCount,
        incomingRawCount,
        preservedRawCount
    };
}

// Giải nén .zip Obsidian, nhận diện file thêm/sửa/xóa (gói chỉ Wiki mặc định tự giữ nguyên văn raw/ hiện có của HEAD), qua kiểm tra StagingVault rồi sinh import Commit
export async function importObsidianZip(zipBytes, vcs, vaultManager, { preserveExistingRaw = 'auto' } = {}) {
    const preview = await previewObsidianZipImport(zipBytes, vcs, { preserveExistingRaw });
    const { head, finalFiles, diff, preservedRawCount, importMode } = preview;

    // Kiểm tra kho bóng
    await vaultManager.init();
    const staging = vaultManager.createStagingVault();
    const rawHashes = {};
    for (const [rel, content] of Object.entries(finalFiles)) {
        if (rel.startsWith('raw/')) rawHashes[rel] = sha256HexSync(content);
    }
    vaultManager.loadFilesIntoVault(staging, finalFiles, rawHashes);
    const lintReport = staging.runLint(true);

    const commit = await vcs.createCommit({
        vaultId: head?.vaultId || vcs.activeVaultId || `vault_${Date.now().toString(36)}`,
        parentId: head?.commitId || null,
        filesMap: finalFiles,
        floorRange: head?.floorRange || [0, 0],
        compiledThrough: head?.compiledThrough || 0,
        source: 'import',
        summary: `Nhập Obsidian ZIP (+${diff.added.length} / ~${diff.modified.length} / -${diff.removed.length}${preservedRawCount ? `, giữ ${preservedRawCount} file raw cũ` : ''})`,
        stagingVault: staging,
        activate: true
    });

    return { commit, diff, lintReport, preservedRawCount, importMode };
}
