// Pipeline truy xuất chỉ-đọc ở tiền cảnh và bộ chặn cắt cửa sổ nguyên văn kiểu bậc thang (không sửa chat gốc, tối đa tỉ lệ trúng Prompt Cache)

import { AliasMatcher } from './alias-matcher.js';
import { parsePageMarkdown, parseSectionBullets } from '../engine/markdown-ast.js';
import {
    assembleInjectionBlocks,
    estimateTokens,
    isRetrospectiveQuery,
    parseActiveCastFromState,
    renderPageForInjection,
    resolveCharacterTierConfig
} from './view-renderer.js';

// Cắt cửa sổ nguyên văn kiểu bậc thang: giữa các lần biên soạn cùng lô thì windowStart được ghim cố định, chỉ khi vượt historyCap mới dời về sau theo bước 4 tầng
export function computeSteppedWindow(chatMessages, {
    compiledThrough = 0,
    overlap = 4,
    historyCap = 28000,
    takeoverWindow = true
} = {}) {
    const msgs = Array.isArray(chatMessages) ? chatMessages : [];
    const totalFloors = msgs.length;

    if (!takeoverWindow || totalFloors === 0) {
        const totalTokens = msgs.reduce((acc, m) => acc + estimateTokens(m?.mes || m?.content || ''), 0);
        return {
            windowStart: 0,
            windowEnd: totalFloors,
            keptMessages: msgs.slice(),
            trimmedCount: 0,
            windowTokens: totalTokens,
            stepShifted: false
        };
    }

    let windowStart = compiledThrough > 0 ? Math.max(0, compiledThrough - overlap) : 0;
    if (windowStart >= totalFloors) {
        windowStart = Math.max(0, totalFloors - Math.max(1, overlap));
    }

    const tokenAt = msgs.map((m) => estimateTokens(m?.mes || m?.content || '') + 8);
    let windowTokens = 0;
    for (let i = windowStart; i < totalFloors; i++) {
        windowTokens += tokenAt[i];
    }

    let stepShifted = false;
    // Nếu vượt trần cứng, dời điểm bắt đầu về sau theo bước cố định 4 tầng (vẫn giữ bậc thang ổn định, không phá cache từng tầng một)
    while (windowTokens > historyCap && windowStart + 4 < totalFloors) {
        for (let j = windowStart; j < windowStart + 4 && j < totalFloors; j++) {
            windowTokens -= tokenAt[j];
        }
        windowStart += 4;
        stepShifted = true;
    }

    return {
        windowStart,
        windowEnd: totalFloors,
        keptMessages: msgs.slice(windowStart),
        trimmedCount: windowStart,
        windowTokens,
        stepShifted
    };
}

export class ReadPipeline {
    constructor({ vaultManager, vcs, settingsStore, onStage = null }) {
        this.vaultManager = vaultManager;
        this.vcs = vcs;
        this.settingsStore = settingsStore;
        this.aliasMatcher = new AliasMatcher();
        this.lastInspection = null;
        this._stageListener = typeof onStage === 'function' ? onStage : null;
    }

    setStageListener(listener) {
        this._stageListener = typeof listener === 'function' ? listener : null;
    }

    _emitStage(onStage, stage, detail = {}) {
        const fn = typeof onStage === 'function' ? onStage : this._stageListener;
        if (!fn) return;
        try {
            fn(stage, detail);
        } catch {
            // Lỗi trong callback gợi ý trạng thái không được ảnh hưởng pipeline gửi chính
        }
    }

    syncAliasMatcher() {
        const main = this.vaultManager?.mainVault;
        const settings = this.settingsStore.get();
        const pagesList = main ? main.listPages() : [];
        this.aliasMatcher.rebuild(pagesList, settings?.prompts?.canonicalAliases || []);
    }

    async retrieveAndAssemble({
        queryText = '',
        recentMessages = [],
        allMessages = [],
        compiledThrough = null,
        onStage = null
    } = {}) {
        const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
        this._emitStage(onStage, 'retrieve');
        await this.vaultManager.init();

        const settings = this.settingsStore.get();
        const inj = settings.injection;
        const main = this.vaultManager.mainVault;

        // Đồng bộ cấu hình trọng số và từ điển biệt danh
        this.vaultManager.setHybridConfig({
            bm25_weight: Number(inj.bm25Weight ?? 1.0),
            vector_weight: Number(inj.vectorWeight ?? 0.6),
            graph_neighbor_boost: Number(inj.graphNeighborBoost ?? 0.20)
        });
        this.syncAliasMatcher();

        const head = await this.vcs.getHeadCommit();
        const effCompiled = compiledThrough !== null ? compiledThrough : Number(head?.compiledThrough ?? 0);

        const windowInfo = computeSteppedWindow(allMessages, {
            compiledThrough: effCompiled,
            overlap: Number(inj.overlap ?? 4),
            historyCap: Number(inj.historyCap ?? 28000),
            takeoverWindow: Boolean(inj.takeoverWindow)
        });

        const files = head ? await this.vcs.readTreeFiles(head.tree) : {};
        const canonMd = files['wiki/_meta/canon.md'] || '';
        const stateMd = files['wiki/_meta/state.md'] || '';

        // Tách câu hỏi tường minh lượt này của người dùng (userQuery) khỏi ngữ cảnh phụ 2 tầng gần nhất, tránh văn dài tầng trước làm loãng chủ đề lượt này và độ ưu tiên gọi tên
        const userQuery = String(queryText || '').trim();
        const recentTail = (recentMessages.length ? recentMessages : allMessages.slice(-2))
            .map((m) => m?.mes || m?.content || '')
            .join('\n');
        const combinedQuery = [userQuery, recentTail].filter(Boolean).join('\n').trim();
        const retrospectiveQuery = isRetrospectiveQuery(userQuery || combinedQuery);

        const candidateMap = new Map(); // pageId -> { pageId, priorityTier, reasons, score, relPath, title, category }

        const TIER_RANK = { core: 0, major: 1, minor: 2 };
        const addCandidate = (pageId, tier, reason, score = 0) => {
            const pageMeta = main.getPage(pageId);
            if (!pageMeta?.found || pageMeta.category === '_meta') return;
            const charTierCfg = pageMeta.category === 'character'
                ? resolveCharacterTierConfig(pageMeta.frontmatter?.tier, inj.characterTiers, Number(inj.maxFactsPerCharacter ?? 8))
                : null;
            const prev = candidateMap.get(pageMeta.page_id);
            if (!prev) {
                candidateMap.set(pageMeta.page_id, {
                    pageId: pageMeta.page_id,
                    relPath: pageMeta.rel_path,
                    title: pageMeta.title,
                    category: pageMeta.category,
                    charTier: charTierCfg?.tier || '',
                    charTierLabel: charTierCfg?.label || '',
                    charTokenBudget: charTierCfg?.tokenBudget || 0,
                    charTierRank: charTierCfg ? (TIER_RANK[charTierCfg.tier] ?? 1) : 1,
                    priorityTier: tier,
                    reasons: [reason],
                    score
                });
            } else {
                prev.priorityTier = Math.min(prev.priorityTier, tier);
                if (!prev.reasons.includes(reason)) prev.reasons.push(reason);
                prev.score = Math.max(prev.score, score);
            }
        };

        // Tuyến 1: từ điển biệt danh trúng trực tiếp một cách tất định
        // - Người dùng gọi tên trực tiếp trong lượt này (userQuery trúng) xếp Tier 1 ưu tiên cao nhất;
        // - Chỉ được nhắc trong ngữ cảnh tầng trước thì xếp Tier 2 (không giành suất đầu của nhân vật được chính miệng gọi tên trong lượt này).
        const directAliasHits = userQuery ? this.aliasMatcher.matchText(userQuery) : [];
        const directHitIds = new Set(directAliasHits.map((ah) => ah.pageId));
        for (const ah of directAliasHits) {
            addCandidate(ah.pageId, 1, `Gọi tên lượt này (${ah.matchedTerms.join('/')})`, 1.0);
        }
        const contextAliasHits = this.aliasMatcher.matchText(combinedQuery);
        for (const ah of contextAliasHits) {
            if (!directHitIds.has(ah.pageId)) {
                addCandidate(ah.pageId, 2, `Biệt danh tầng gần (${ah.matchedTerms.join('/')})`, 0.9);
            }
        }
        const aliasHits = directAliasHits.length ? directAliasHits : contextAliasHits;

        // Tuyến 2: nhân vật đang có mặt (Tier 2)
        const activeCast = parseActiveCastFromState(stateMd);
        const presentSet = new Set(activeCast.map((x) => x.pageId));
        for (const actor of activeCast) {
            addCandidate(actor.pageId, 2, 'Đang có mặt', 0.85);
        }

        // Tuyến 3: truy xuất lai WASM để bù chỗ (Tier 3, loại trừ tường minh trang trung tâm _meta; nếu trúng trang lưu trữ nhân vật *-archive.md,
        // thì ánh xạ ngược về trang chính của nhân vật, để trang chính trích chính xác theo chủ đề các mục xa xưa trong lưu trữ, tránh trang lưu trữ 10KB+ chiếm trọn ngân sách)
        const topK = Math.max(1, Number(inj.topK ?? 4));
        if (combinedQuery) {
            const searchRes = main.search(combinedQuery, topK * 2, {
                exclude_categories: ['_meta']
            });
            for (const h of searchRes.hits || []) {
                const hitMeta = main.getPage(h.page_id);
                if (hitMeta?.found && hitMeta.category === 'archive' && String(hitMeta.rel_path || '').endsWith('-archive.md')) {
                    const parentRel = hitMeta.rel_path.replace(/-archive\.md$/, '.md');
                    const parentPage = main.listPages().find((p) => (p.relPath || p.rel_path) === parentRel);
                    if (parentPage) {
                        addCandidate(parentPage.id || parentPage.page_id, 3, `Trúng lưu trữ xa xưa (BM25:${h.bm25_score.toFixed(2)})`, h.fused_score);
                    }
                    continue;
                }
                const reason = h.graph_boost > 0 && h.bm25_score === 0
                    ? `Mở rộng đồ thị một bước (${h.graph_boost.toFixed(3)})`
                    : `Truy xuất lai (BM25:${h.bm25_score.toFixed(2)} / Đồ thị:${h.graph_boost.toFixed(3)})`;
                addCandidate(h.page_id, 3, reason, h.fused_score);
            }
        }

        // Sắp theo bậc ưu tiên (gọi tên > có mặt > truy xuất lai) + độ quan trọng nhân vật cùng bậc (core > major > minor) rồi lấy topK
        this._emitStage(onStage, 'assemble', { candidateCount: candidateMap.size });
        const ordered = Array.from(candidateMap.values())
            .sort((a, b) => {
                if (a.priorityTier !== b.priorityTier) return a.priorityTier - b.priorityTier;
                if (a.charTierRank !== b.charTierRank) return a.charTierRank - b.charTierRank;
                if (b.score !== a.score) return b.score - a.score;
                return a.pageId.localeCompare(b.pageId);
            })
            .slice(0, topK);

        // Tập nhân vật tiêu điểm: nếu lượt này người dùng đã gọi tên trực tiếp nhân vật cụ thể thì lấy đối tượng được gọi tên làm chính (tránh nhân vật đã rời cảnh ở tầng trước đẩy chuyện cũ không liên quan lên điểm cao)
        const focusNames = directAliasHits.length > 0
            ? directAliasHits.map((h) => h.canonicalTitle || h.pageId).filter(Boolean)
            : [
                ...aliasHits.map((h) => h.canonicalTitle || h.pageId),
                ...activeCast.map((a) => a.name || a.pageId)
            ].filter(Boolean);
        // Tập khử trùng sự thật liên thẻ nhân vật: khi cùng lúc gọi lại nhiều nhân vật đồng hành, cùng một sự thật chỉ tiêm một lần vào thẻ nhân vật đầu tiên,
        // các nhân vật sau tự động để suất maxFacts cho sự kiện riêng của mình, tránh tiêu tốn Token lặp lại.
        const injectedFactKeys = new Set();
        const recallBudgetTotal = Math.max(1000, Number(inj.recallBudget ?? 6000));
        const recalledEntries = ordered.map((cand) => {
            const rawMd = files[cand.relPath] || '';
            const archiveRel = cand.category === 'character' && cand.relPath.endsWith('.md')
                ? cand.relPath.replace(/\.md$/, '-archive.md')
                : '';
            const archiveMd = archiveRel ? (files[archiveRel] || '') : '';
            // Nhân vật được chính miệng gọi tên lượt này khi kích hoạt câu hỏi kiểm kê/hồi cố lịch sử thì nới linh hoạt ngân sách đơn trang (trần không quá 70% tổng ngân sách gọi lại), tránh các mục lịch sử vớt kỹ càng bị chặt đôi
            const isDirectFocus = directHitIds.has(cand.pageId);
            const tokenBudgetOverride = (cand.category === 'character' && isDirectFocus && retrospectiveQuery)
                ? Math.min(Math.round(recallBudgetTotal * 0.7), Math.max(cand.charTokenBudget || 1600, 4200))
                : 0;
            const renderedText = renderPageForInjection(rawMd, {
                secretMode: inj.secretMode || 'gm',
                maxFactsPerCharacter: Number(inj.maxFactsPerCharacter ?? 8),
                characterTiers: inj.characterTiers,
                isPresentInScene: presentSet.has(cand.pageId),
                userQuery,
                factQuery: combinedQuery,
                focusNames,
                archiveMarkdown: archiveMd,
                excludeFactKeys: injectedFactKeys,
                tokenBudgetOverride
            });
            return {
                ...cand,
                renderedText
            };
        });

        // Tuyến 4: kênh việc chưa xong —— phục bút/ước hẹn chưa thu hồi được ưu tiên tiêm kèm theo độ liên quan (không chiếm suất số trang topK)
        const fsMd = files['wiki/_meta/foreshadowing.md'] || '';
        if (fsMd) {
            try {
                const fsPage = parsePageMarkdown(fsMd);
                const openSec = fsPage.sections.find((s) => s.heading === 'Phục bút chưa thu hồi');
                const openLoops = openSec ? parseSectionBullets(openSec.content || '') : [];
                if (openLoops.length) {
                    const relevant = openLoops.filter((l) => focusNames.some((n) => l.includes(n)));
                    const pickedLoops = (relevant.length ? relevant : openLoops.slice(-2)).slice(0, 4);
                    if (pickedLoops.length) {
                        recalledEntries.push({
                            pageId: '__open_loops__',
                            relPath: 'wiki/_meta/foreshadowing.md',
                            title: 'Việc chưa xong',
                            category: '_meta',
                            priorityTier: 2,
                            reasons: ['Phục bút/ước hẹn chưa thu hồi'],
                            score: 0,
                            renderedText: `### Việc chưa xong (phục bút và ước hẹn chưa thu hồi)\n${pickedLoops.map((l) => `- ${l}`).join('\n')}`
                        });
                    }
                }
            } catch { /* Trang phục bút phân tích lỗi không chặn việc tiêm */ }
        }

        const assembled = assembleInjectionBlocks({
            canonMarkdown: canonMd,
            stateMarkdown: stateMd,
            recalledEntries,
            injectionSettings: inj
        });

        const elapsedMs = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0;

        const inspection = {
            timestamp: Date.now(),
            elapsedMs,
            queryPreview: combinedQuery.slice(0, 160),
            secretMode: inj.secretMode || 'gm',
            depth: Number(inj.depth ?? 2),
            windowInfo: {
                windowStart: windowInfo.windowStart,
                windowEnd: windowInfo.windowEnd,
                trimmedCount: windowInfo.trimmedCount,
                windowTokens: windowInfo.windowTokens,
                stepShifted: windowInfo.stepShifted
            },
            pinnedText: assembled.pinnedText,
            pinnedTokens: assembled.pinnedTokens,
            recallText: assembled.recallText,
            recallTokens: assembled.recallTokens,
            totalInjectionTokens: assembled.totalTokens,
            estimatedContextTokens: windowInfo.windowTokens + assembled.totalTokens,
            hits: assembled.includedEntries.map(({ renderedText, ...rest }) => rest),
            finalPromptPreview: [assembled.pinnedText, assembled.recallText].filter(Boolean).join('\n\n')
        };

        return {
            inspection,
            windowInfo,
            pinnedText: assembled.pinnedText,
            recallText: assembled.recallText
        };
    }

    // Điểm vào gọi hook generate_interceptor của SillyTavern (lỗi tự hạ cấp, tuyệt không chặn model chính gửi đi)
    async interceptGeneration(chat, _contextSize, _abort, type, stContext = null) {
        const isQuiet = type === 'quiet';
        try {
            const settings = this.settingsStore.get();
            if (!settings.enabled || isQuiet) {
                return { bypassed: true };
            }
            if (!Array.isArray(chat) || chat.length === 0) {
                this._emitStage(null, 'waiting', { bypassed: true });
                return { bypassed: true };
            }

            // Chống trộn kho do tranh chấp khi chuyển chat:
            // 1) Nếu đang thực hiện bindChatContext để gắn chat mới, bỏ qua tiêm một cách an toàn (phủ khe cực hẹp lúc chat mới chưa có chatMetadata.wikicore);
            // 2) Nếu metadata của chat hiện tại chỉ rõ sang một kho ký ức khác (tương thích cả khóa vault_id và vaultId), bỏ qua tiêm.
            if (typeof this.vcs?.isBinding === 'function' && this.vcs.isBinding()) {
                this._emitStage(null, 'waiting', { bypassed: true });
                return { bypassed: true, reason: 'chat-binding' };
            }
            const expectedVaultId = stContext?.chatMetadata?.wikicore?.vault_id
                || stContext?.chatMetadata?.wikicore?.vaultId;
            if (expectedVaultId && this.vcs?.activeVaultId && expectedVaultId !== this.vcs.activeVaultId) {
                this._emitStage(null, 'waiting', { bypassed: true });
                return { bypassed: true, reason: 'vault-mismatch' };
            }

            const lastUserMsg = [...chat].reverse().find((m) => m?.is_user);
            const queryText = lastUserMsg?.mes || chat[chat.length - 1]?.mes || '';

            // Tương thích tầng đã ẩn bằng /hide: nếu host đã lọc trước các tầng ẩn is_system trước khi truyền vào interceptor,
            // thì tự trừ số tầng đã ẩn, tránh computeSteppedWindow cắt nhầm lần hai phần nguyên văn gần đây chưa ẩn.
            let effectiveCompiledThrough = null;
            if (Array.isArray(stContext?.chat) && stContext.chat.length > chat.length) {
                const hiddenInHost = stContext.chat.reduce((acc, m) => acc + (m?.is_system ? 1 : 0), 0);
                if (hiddenInHost > 0 && stContext.chat.length - hiddenInHost <= chat.length + 1) {
                    const head = await this.vcs.getHeadCommit();
                    const rawCompiled = Number(head?.compiledThrough ?? 0);
                    effectiveCompiledThrough = Math.max(0, rawCompiled - hiddenInHost);
                }
            }

            const res = await this.retrieveAndAssemble({
                queryText,
                recentMessages: chat.slice(-2),
                allMessages: chat,
                compiledThrough: effectiveCompiledThrough
            });

            this.lastInspection = res.inspection;

            // Cắt bậc thang bản sao chat truyền cho pipeline sinh lần này (lưu ý: interceptor của ST truyền vào mảng tạm, tuyệt đối không sửa context.chat toàn cục của ST)
            if (settings.injection.takeoverWindow && res.windowInfo.trimmedCount > 0) {
                const kept = res.windowInfo.keptMessages;
                chat.splice(0, chat.length, ...kept);
            }

            // Nếu host có setExtensionPrompt, đặt khối thường trú lên đầu, khối động tiêm vào depth chỉ định
            if (stContext && typeof stContext.setExtensionPrompt === 'function') {
                const IN_CHAT = 1;
                const BEFORE_MAIN = 0;
                stContext.setExtensionPrompt(
                    'st_wikicore_pinned',
                    res.pinnedText,
                    BEFORE_MAIN,
                    0,
                    false
                );
                stContext.setExtensionPrompt(
                    'st_wikicore_recall',
                    res.recallText,
                    IN_CHAT,
                    Number(settings.injection.depth ?? 2),
                    false
                );
            }

            this._emitStage(null, 'waiting', {
                bypassed: false,
                hitCount: res.inspection?.hits?.length || 0,
                totalTokens: res.inspection?.totalInjectionTokens || 0,
                retrieveMs: Math.round(res.inspection?.elapsedMs || 0)
            });

            return {
                bypassed: false,
                inspection: res.inspection
            };
        } catch (err) {
            console.error('[ST-WikiCore] generate_interceptor lỗi, hạ cấp cho qua:', err);
            if (!isQuiet) {
                this._emitStage(null, 'waiting', {
                    bypassed: true,
                    degraded: true,
                    error: String(err?.message || err)
                });
            }
            return { bypassed: true, error: String(err?.message || err) };
        }
    }
}
