// Kho phiên bản định địa chỉ theo nội dung Mini-VCS: khử trùng Blob SHA-256, cây Commit, khôi phục 50ms, tự cách ly nhánh và tự lập kho từ tầng 0

import { createCharacterTemplate, serializePageMarkdown } from '../engine/markdown-ast.js';
import { mergeIndexRanges, subtractIndexRanges } from '../engine/floors.js';

const MAX_RETAINED_SNAPSHOTS = 12;

// SHA-256 viết bằng JS thuần (bảo đảm tính hash ổn định 100% kể cả trên trình duyệt điện thoại qua HTTP mạng LAN không có crypto.subtle)
const K256 = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
]);

export function sha256HexSync(input) {
    const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : input;
    const len = bytes.length;
    const bitLen = len * 8;
    const totalLen = ((len + 9 + 63) & ~63);
    const padded = new Uint8Array(totalLen);
    padded.set(bytes);
    padded[len] = 0x80;
    const view = new DataView(padded.buffer);
    view.setUint32(totalLen - 8, Math.floor(bitLen / 0x100000000), false);
    view.setUint32(totalLen - 4, bitLen >>> 0, false);

    let h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a;
    let h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19;
    const w = new Uint32Array(64);

    for (let offset = 0; offset < totalLen; offset += 64) {
        for (let i = 0; i < 16; i++) {
            w[i] = view.getUint32(offset + i * 4, false);
        }
        for (let i = 16; i < 64; i++) {
            const s0 = ((w[i - 15] >>> 7) | (w[i - 15] << 25)) ^ ((w[i - 15] >>> 18) | (w[i - 15] << 14)) ^ (w[i - 15] >>> 3);
            const s1 = ((w[i - 2] >>> 17) | (w[i - 2] << 15)) ^ ((w[i - 2] >>> 19) | (w[i - 2] << 13)) ^ (w[i - 2] >>> 10);
            w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
        }
        let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
        for (let i = 0; i < 64; i++) {
            const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
            const ch = (e & f) ^ (~e & g);
            const temp1 = (h + S1 + ch + K256[i] + w[i]) >>> 0;
            const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
            const maj = (a & b) ^ (a & c) ^ (b & c);
            const temp2 = (S0 + maj) >>> 0;
            h = g; g = f; f = e; e = (d + temp1) >>> 0;
            d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
        }
        h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0;
        h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0;
    }

    return [h0, h1, h2, h3, h4, h5, h6, h7]
        .map((n) => n.toString(16).padStart(8, '0'))
        .join('');
}

export function hash8(str) {
    return sha256HexSync(String(str || '')).slice(0, 8);
}

export function generateId(prefix = 'id') {
    const rand = Math.random().toString(36).slice(2, 10);
    return `${prefix}_${Date.now().toString(36)}_${rand}`;
}

export function computeTreeHash(tree) {
    const entries = Object.entries(tree || {}).sort(([a], [b]) => a.localeCompare(b));
    return sha256HexSync(entries.map(([k, v]) => `${k}:${v}`).join('\n'));
}

export class MiniVCS {
    constructor(storageAdapter, vaultManager) {
        this.storage = storageAdapter;
        this.vaultManager = vaultManager;
        this.activeVaultId = null;
        this.activeHeadCommitId = null;
        this._listeners = new Set();
        this._writeDepth = 0;   // Độ sâu khóa ghi: khi createCommit đang chạy thì cấm chạy song song GC Blob mồ côi
        this._bindingDepth = 0; // Độ sâu gắn chat: khi bindChatContext đang chạy thì bộ chặn bỏ qua tiêm luôn để chống tranh chấp
    }

    isWriting() {
        return this._writeDepth > 0;
    }

    isBinding() {
        return this._bindingDepth > 0;
    }

    subscribe(fn) {
        this._listeners.add(fn);
        return () => this._listeners.delete(fn);
    }

    _emit(event) {
        for (const fn of this._listeners) {
            try {
                fn(event);
            } catch (err) {
                console.error('[ST-WikiCore] VCS listener error:', err);
            }
        }
    }

    async putBlob(text) {
        const content = String(text ?? '');
        const hash = sha256HexSync(content);
        const existing = await this.storage.get('blobs', hash);
        if (existing === undefined) {
            await this.storage.set('blobs', hash, content);
        }
        return hash;
    }

    async getBlob(hash) {
        if (!hash) return '';
        const text = await this.storage.get('blobs', hash);
        return typeof text === 'string' ? text : '';
    }

    async getCommit(commitId) {
        if (!commitId) return null;
        return (await this.storage.get('commits', commitId)) || null;
    }

    async getHeadCommit() {
        return await this.getCommit(this.activeHeadCommitId);
    }

    async readTreeFiles(tree) {
        // Đọc song song mọi blob: trước đây await tuần tự từng cái, khi toàn kho vài trăm file thì riêng việc đọc đĩa ở Step 2 đã chậm tuyến tính
        const entries = Object.entries(tree || {});
        const contents = await Promise.all(entries.map(([, sha]) => this.getBlob(sha)));
        const files = {};
        entries.forEach(([relPath], i) => { files[relPath] = contents[i]; });
        return files;
    }

    async getActiveFiles() {
        const head = await this.getHeadCommit();
        if (!head) return {};
        return await this.readTreeFiles(head.tree);
    }

    async getActiveFile(relPath) {
        const head = await this.getHeadCommit();
        if (!head || !head.tree?.[relPath]) return null;
        return await this.getBlob(head.tree[relPath]);
    }

    // Tính toàn bộ lịch sử của một chuỗi commit (lần ngược theo parentId từ HEAD hiện tại, tự nhiên cách ly các nhánh chat khác)
    async getHistory(commitId = this.activeHeadCommitId, limit = 100) {
        const chain = [];
        let curId = commitId;
        const seen = new Set();
        while (curId && chain.length < limit && !seen.has(curId)) {
            seen.add(curId);
            const c = await this.getCommit(curId);
            if (!c) break;
            chain.push(c);
            curId = c.parentId;
        }
        return chain;
    }

    // Liệt kê mọi Commit thuộc cùng vaultId (gồm cả điểm rẽ nhánh)
    async listVaultCommits(vaultId = this.activeVaultId) {
        const all = await this.storage.getAll('commits');
        return Object.values(all)
            .filter((c) => c && c.vaultId === vaultId)
            .sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
    }

    async createCommit({
        vaultId = this.activeVaultId,
        parentId = this.activeHeadCommitId,
        chatId = '',
        filesMap,
        floorRange = [0, 0],
        compiledThrough = 0,
        source = 'auto',
        starTag = '',
        summary = '',
        lockedMap = {},
        changeset = null,
        hiddenByWikicore = [],
        boundaryAnchor = null,
        stagingVault = null,
        activate = true
    }) {
        this._writeDepth += 1;
        try {
            const tree = {};
            const rawHashes = {};
            for (const [relPath, content] of Object.entries(filesMap || {})) {
                if (content === null || content === undefined) continue;
                const normPath = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
                const sha = await this.putBlob(content);
                tree[normPath] = sha;
                if (normPath.startsWith('raw/')) {
                    rawHashes[normPath] = sha;
                }
            }

            const commitId = generateId('cm');
            const commit = {
                commitId,
                vaultId,
                parentId: parentId || null,
                chatId: String(chatId || ''),
                timestamp: Date.now(),
                floorRange,
                compiledThrough,
                source,
                starTag,
                summary,
                tree,
                treeHash: computeTreeHash(tree),
                lockedMap,
                changeset,
                hiddenByWikicore: mergeIndexRanges(hiddenByWikicore),
                boundaryAnchor: boundaryAnchor || null
            };

            await this.storage.set('commits', commitId, commit);

            // Thăng StagingVault đã kiểm chứng thành MainVault, hoặc dựng lại MainVault trực tiếp từ filesMap và ghi snapshot nhị phân xuống đĩa
            if (activate) {
                this.activeVaultId = vaultId;
                this.activeHeadCommitId = commitId;
                await this.vaultManager.init();
                if (stagingVault) {
                    this.vaultManager.promoteStagingToMain(stagingVault);
                } else {
                    this.vaultManager.loadFilesIntoVault(this.vaultManager.mainVault, filesMap, rawHashes);
                }
                const snapBytes = this.vaultManager.mainVault.exportSnapshot();
                await this.storage.set('snapshots', commitId, snapBytes);
                await this._pruneOldSnapshots(vaultId);
                this._emit({ type: 'commit', commit });
            }

            return commit;
        } finally {
            this._writeDepth = Math.max(0, this._writeDepth - 1);
        }
    }

    // Chuyển hoặc khôi phục ở mức mili giây tới bất kỳ Commit lịch sử nào (ưu tiên snapshot nhị phân <5ms, nếu không thì dựng lại tức thời từ cây Blob)
    async checkoutCommit(commitId) {
        const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
        const commit = await this.getCommit(commitId);
        if (!commit) {
            throw new Error(`Commit not found: ${commitId}`);
        }
        this.activeVaultId = commit.vaultId;
        this.activeHeadCommitId = commit.commitId;

        const snapBytes = await this.storage.get('snapshots', commit.commitId);
        let loadRes;
        if (snapBytes instanceof Uint8Array && snapBytes.byteLength > 32) {
            loadRes = await this.vaultManager.loadMainFromSnapshotOrFiles(snapBytes, {}, {});
        } else {
            const files = await this.readTreeFiles(commit.tree);
            const rawHashes = {};
            for (const [k, v] of Object.entries(commit.tree)) {
                if (k.startsWith('raw/')) rawHashes[k] = v;
            }
            loadRes = await this.vaultManager.loadMainFromSnapshotOrFiles(null, files, rawHashes);
            // Tiện thể cache snapshot nhị phân của HEAD hoạt động mới
            const freshSnap = this.vaultManager.mainVault.exportSnapshot();
            await this.storage.set('snapshots', commit.commitId, freshSnap);
        }

        const elapsedMs = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0;
        this._emit({ type: 'checkout', commit, elapsedMs, loadedFromSnapshot: loadRes.loadedFromSnapshot });
        return { commit, elapsedMs, loadedFromSnapshot: loadRes.loadedFromSnapshot };
    }

    async toggleStar(commitId, starTag = '★') {
        const commit = await this.getCommit(commitId);
        if (!commit) return null;
        commit.starTag = commit.starTag ? '' : starTag;
        await this.storage.set('commits', commitId, commit);
        this._emit({ type: 'star', commit });
        return commit;
    }

    _hiddenLedgerKey(vaultId) {
        return `hidden_ledger::${String(vaultId || '')}`;
    }

    // Ghi lại các khoảng tầng plugin này đã ẩn: lưu bền độc lập vào bảng settings (theo vaultId), dọn bản sao lưu cũ cũng tuyệt không mất sổ ẩn
    async recordHiddenRanges(commitId, ranges = [], vaultIdOverride = null) {
        if (!Array.isArray(ranges) || ranges.length === 0) return null;
        const commit = commitId ? await this.getCommit(commitId) : null;
        const vaultId = vaultIdOverride || commit?.vaultId || this.activeVaultId;
        if (!vaultId) return null;

        const existing = await this.getVaultHiddenRanges(vaultId);
        const merged = mergeIndexRanges([...existing, ...ranges]);
        await this.storage.set('settings', this._hiddenLedgerKey(vaultId), merged);

        if (commit) {
            commit.hiddenByWikicore = mergeIndexRanges([...(commit.hiddenByWikicore || []), ...ranges]);
            await this.storage.set('commits', commitId, commit);
        }
        return merged;
    }

    // Đọc các khoảng đã ẩn mà plugin này ghi lại trong kho ký ức chỉ định (ưu tiên đọc sổ độc lập, tương thích tự chuyển từ trường commit của phiên bản cũ)
    async getVaultHiddenRanges(vaultId = this.activeVaultId) {
        if (!vaultId) return [];
        const saved = await this.storage.get('settings', this._hiddenLedgerKey(vaultId));
        if (Array.isArray(saved)) {
            return mergeIndexRanges(saved);
        }
        const commits = await this.listVaultCommits(vaultId);
        const all = [];
        for (const c of commits) {
            if (Array.isArray(c.hiddenByWikicore) && c.hiddenByWikicore.length) {
                all.push(...c.hiddenByWikicore);
            }
        }
        const merged = mergeIndexRanges(all);
        if (merged.length > 0) {
            await this.storage.set('settings', this._hiddenLedgerKey(vaultId), merged);
        }
        return merged;
    }

    // Trừ khỏi sổ ẩn độc lập các khoảng đã khôi phục hiển thị (gọi sau khi khôi phục hủy phần ẩn chênh lệch, tránh sau này khôi phục nhầm cùng đoạn tầng mà người dùng tự /hide)
    async removeVaultHiddenRanges(vaultId = this.activeVaultId, removedRanges = []) {
        if (!vaultId || !Array.isArray(removedRanges) || removedRanges.length === 0) return [];
        const existing = await this.getVaultHiddenRanges(vaultId);
        const remaining = subtractIndexRanges(existing, removedRanges);
        await this.storage.set('settings', this._hiddenLedgerKey(vaultId), remaining);
        return remaining;
    }

    // Xóa sạch các khoảng đã ẩn mà plugin ghi lại trên kho ký ức này (gọi sau khi một chạm khôi phục mọi tầng do plugin ẩn)
    async clearVaultHiddenRanges(vaultId = this.activeVaultId) {
        if (!vaultId) return;
        await this.storage.set('settings', this._hiddenLedgerKey(vaultId), []);
        const commits = await this.listVaultCommits(vaultId);
        for (const c of commits) {
            if (Array.isArray(c.hiddenByWikicore) && c.hiddenByWikicore.length) {
                c.hiddenByWikicore = [];
                await this.storage.set('commits', c.commitId, c);
            }
        }
    }

    // Chat mới ở tầng 0 tự khởi tạo Vault (sinh khung ban đầu theo name/description của thẻ nhân vật hiện tại và tên người dùng)
    async initializeNewVault({
        characterName = 'Nhân vật',
        characterDescription = '',
        userName = 'Nhân vật chính',
        worldNotes = ''
    } = {}) {
        const vaultId = generateId('vault');
        const safeChar = String(characterName || 'Nhân vật').trim() || 'Nhân vật';
        const safeUser = String(userName || 'Nhân vật chính').trim() || 'Nhân vật chính';
        const shortDesc = String(characterDescription || '').trim().slice(0, 1500);

        const canonMd = serializePageMarkdown({
            frontmatter: {
                title: 'Thế giới quan và thiết luật đã định',
                category: '_meta',
                summary: `${safeChar} và ${safeUser} - thiết lập cốt lõi và sự thật bất khả vi phạm`,
                aliases: ['canon', 'thế giới quan'],
                tags: ['_meta', 'canon'],
                updated_through: 0
            },
            intro: '',
            sections: [
                {
                    heading: 'Thế giới quan cốt lõi',
                    locked: false,
                    content: worldNotes
                        ? `- ${worldNotes.trim()}`
                        : `- Nhân vật cốt lõi của ván này: [[${safeChar}]] và [[${safeUser}]].`
                },
                {
                    heading: 'Thiết luật bất khả vi phạm',
                    locked: false,
                    content: '- Tuyệt đối không để nhân vật vắng mặt tự động biết được sự kiện riêng tư.\n- Giấc mơ, tưởng tượng, tin đồn và lời nói dối tuyệt không được trích dẫn như sự thật khách quan.'
                }
            ]
        });

        const stateMd = serializePageMarkdown({
            frontmatter: {
                title: 'Ảnh chụp trạng thái cảnh hiện tại',
                category: '_meta',
                summary: 'Thời gian cốt truyện, địa điểm và nhân vật có mặt hiện tại',
                aliases: ['state', 'trạng thái hiện tại'],
                tags: ['_meta', 'state'],
                updated_through: 0
            },
            intro: '',
            sections: [
                { heading: 'Thời gian và địa điểm hiện tại', locked: false, content: '- Thời gian cốt truyện: bắt đầu mở màn\n- Địa điểm hiện tại: chưa xác định' },
                { heading: 'Nhân vật có mặt hiện tại', locked: false, content: `- [[${safeChar}]]\n- [[${safeUser}]]` },
                { heading: 'Sự kiện đang diễn ra', locked: false, content: '- Câu chuyện vừa mới bắt đầu.' }
            ]
        });

        const timelineMd = serializePageMarkdown({
            frontmatter: {
                title: 'Dòng thời gian biên niên',
                category: '_meta',
                summary: 'Chỉ mục sự kiện then chốt theo tầng và thời gian cốt truyện',
                tags: ['_meta', 'timeline'],
                updated_through: 0
            },
            intro: '',
            sections: [{ heading: 'Niên biểu sự kiện', locked: false, content: '' }]
        });

        const foreshadowMd = serializePageMarkdown({
            frontmatter: {
                title: 'Theo dõi phục bút và nghi vấn chưa giải',
                category: '_meta',
                summary: 'Phục bút chưa thu hồi và manh mối đã hé lộ',
                tags: ['_meta', 'foreshadowing'],
                updated_through: 0
            },
            intro: '',
            sections: [
                { heading: 'Phục bút chưa thu hồi', locked: false, content: '' },
                { heading: 'Phục bút đã thu hồi', locked: false, content: '' }
            ]
        });

        const charMd = createCharacterTemplate({
            title: safeChar,
            summary: shortDesc ? shortDesc.split('\n')[0].slice(0, 200) : `${safeChar} - hồ sơ nhân vật ban đầu`,
            status: 'alive',
            tier: 'core',
            firstFloor: 0,
            updatedThrough: 0,
            coreSetting: shortDesc || 'Sẽ bổ sung khi cốt truyện triển khai.'
        });

        const userMd = createCharacterTemplate({
            title: safeUser,
            summary: `${safeUser} (nhân vật người chơi) - hồ sơ cơ bản`,
            status: 'alive',
            tier: 'core',
            firstFloor: 0,
            updatedThrough: 0,
            coreSetting: 'Nhân vật do người chơi điều khiển, cập nhật liên tục theo tiến triển cốt truyện.'
        });

        const filesMap = {
            'wiki/_meta/canon.md': canonMd,
            'wiki/_meta/state.md': stateMd,
            'wiki/_meta/timeline.md': timelineMd,
            'wiki/_meta/foreshadowing.md': foreshadowMd,
            [`wiki/characters/${safeChar}.md`]: charMd
        };
        if (safeUser !== safeChar) {
            filesMap[`wiki/characters/${safeUser}.md`] = userMd;
        }

        const commit = await this.createCommit({
            vaultId,
            parentId: null,
            filesMap,
            floorRange: [0, 0],
            compiledThrough: 0,
            source: 'auto',
            summary: `Khởi tạo kho ký ức (${safeChar} / ${safeUser})`,
            activate: true
        });
        return commit;
    }

    // Sinh con trỏ nhẹ ghi vào chat_metadata.wikicore (nghiêm ngặt <2KB)
    buildMetadataPointer(commit = null) {
        const c = commit;
        return {
            vault_id: c?.vaultId || this.activeVaultId || '',
            head_commit: c?.commitId || this.activeHeadCommitId || '',
            compiled_through: Number(c?.compiledThrough ?? 0)
        };
    }

    // Gắn ngữ cảnh chat (tự xử lý khôi phục khi đã gắn, kế thừa chat nhánh, tự lập kho từ tầng 0, bản lưu cũ thì nhắc chờ lập kho)
    async bindChatContext({
        chatMetadata = {},
        validFloorCount = 0,
        autoInitThreshold = 20,
        characterName = 'Nhân vật',
        characterDescription = '',
        userName = 'Nhân vật chính',
        persistMetadata = null
    }) {
        this._bindingDepth += 1;
        try {
            const ptr = chatMetadata?.wikicore;
            if (ptr && ptr.head_commit) {
                const existing = await this.getCommit(ptr.head_commit);
                if (existing) {
                    const res = await this.checkoutCommit(existing.commitId);
                    return {
                        status: 'bound',
                        commit: res.commit,
                        loadedFromSnapshot: res.loadedFromSnapshot,
                        elapsedMs: res.elapsedMs
                    };
                }
            }

            // Chưa gắn kho ký ức: phân biệt ván mới mở và bản lưu cũ
            if (validFloorCount <= autoInitThreshold) {
                const commit = await this.initializeNewVault({
                    characterName,
                    characterDescription,
                    userName
                });
                const nextPtr = this.buildMetadataPointer(commit);
                if (chatMetadata && typeof chatMetadata === 'object') {
                    chatMetadata.wikicore = nextPtr;
                }
                if (typeof persistMetadata === 'function') {
                    await persistMetadata(nextPtr);
                }
                return {
                    status: 'auto-initialized',
                    commit,
                    pointer: nextPtr
                };
            }

            // Bản lưu cũ (vd. 564 tầng): không mù quáng tốn phí chạy lô, chuyển sang trạng thái rỗng chờ lập kho và nhắc dùng trình hướng dẫn khởi động nguội
            this.activeVaultId = null;
            this.activeHeadCommitId = null;
            await this.vaultManager.init();
            this.vaultManager.mainVault.clear();
            this._emit({ type: 'needs-cold-start', validFloorCount });
            return {
                status: 'needs-cold-start',
                validFloorCount
            };
        } finally {
            this._bindingDepth = Math.max(0, this._bindingDepth - 1);
        }
    }

    // Xóa các bản sao lưu chỉ định (bản ghi commit + snapshot nhị phân của nó). HEAD hiện tại không bao giờ bị xóa;
    // blob định địa chỉ theo nội dung được nhiều commit dùng chung, không dọn ở đây, bảo đảm các phiên bản còn lại nguyên vẹn.
    async deleteCommits(commitIds) {
        let deleted = 0;
        for (const id of commitIds || []) {
            if (!id || id === this.activeHeadCommitId) continue;
            const c = await this.getCommit(id);
            if (!c) continue;
            await this.storage.del('commits', id);
            await this.storage.del('snapshots', id);
            deleted++;
        }
        if (deleted > 0) this._emit({ type: 'commits-deleted', deleted });
        return deleted;
    }

    // Thu gom rác Blob mồ côi kiểu đánh dấu-quét:
    // nếu đang có createCommit ghi dở hoặc đang gắn chat mới, từ chối chạy luôn, tránh xóa nhầm blob mới chưa kịp ghi vào commit tree.
    async gcOrphanBlobs({ extraProtectedHashes = [] } = {}) {
        if (this._writeDepth > 0 || this._bindingDepth > 0) {
            throw new Error('Kho ký ức đang ghi hoặc đang chuyển, hãy dọn các khối lưu trữ mồ côi sau');
        }
        const reachable = new Set(extraProtectedHashes || []);
        const commitKeys = await this.storage.keys('commits');
        for (const cid of commitKeys) {
            const c = await this.storage.get('commits', cid);
            if (c?.tree && typeof c.tree === 'object') {
                for (const h of Object.values(c.tree)) {
                    if (h) reachable.add(String(h));
                }
            }
        }
        const blobKeys = await this.storage.keys('blobs');
        let removedCount = 0;
        let removedBytes = 0;
        for (const bk of blobKeys) {
            if (reachable.has(bk)) continue;
            try {
                const val = await this.storage.get('blobs', bk);
                if (typeof val === 'string') {
                    removedBytes += val.length * 2;
                } else if (val instanceof Uint8Array) {
                    removedBytes += val.byteLength;
                }
            } catch { /* ignore */ }
            await this.storage.del('blobs', bk);
            removedCount += 1;
        }
        return {
            removedCount,
            removedBytes,
            remainingCount: Math.max(0, blobKeys.length - removedCount)
        };
    }

    async _pruneOldSnapshots(vaultId) {
        const commits = await this.listVaultCommits(vaultId);
        const keep = new Set(commits.slice(0, MAX_RETAINED_SNAPSHOTS).map((c) => c.commitId));
        const snapKeys = await this.storage.keys('snapshots');
        for (const key of snapKeys) {
            const c = await this.getCommit(key);
            if (c && c.vaultId === vaultId && !keep.has(key)) {
                await this.storage.del('snapshots', key);
            }
        }
    }
}
