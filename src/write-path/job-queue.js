// Hàng đợi biên soạn bất đồng bộ lưu bền có điểm dừng và quản lý hàng chờ duyệt (chống mất tác vụ khi chuyển nền, hỗ trợ tạm dừng/tiếp tục/hủy và WakeLock)

import { DEFAULT_PROMPTS } from '../config/defaults.js';
import {
    totalFloors,
    applyAutoHideInHost,
    applyUnhideRangesInHost,
    computeFloorBoundaryAnchor,
    extractRangesFrom,
    formatAutoHideRanges
} from '../engine/floors.js';
import { generateId, sha256HexSync } from '../storage/mini-vcs.js';
import { chatCompletion } from './api-client.js';
import {
    buildEntityBriefTable,
    buildExtractionMessages,
    formatRawBatchMarkdown,
    makeBatchId,
    makeRawRelPath,
    parseAndValidateChangeset
} from './extractor.js';
import { mergeChangeset, purgeFloorRangeFromFiles } from './merger.js';
import { compactVaultFiles, listLegacyArchivePaths, mergeArchivesIntoMainPages } from './compactor.js';
import { planArcGroups, compileArcGroup } from './arc-compiler.js';
import { listSynthesisCandidates, synthesizeCharacterProfile } from './profile-synthesizer.js';
import { evaluateReviewGate, runCombinedLint } from './rp-lint.js';
import { parsePageMarkdown, serializePageMarkdown } from '../engine/markdown-ast.js';

// Hợp nhất ba bên khi nhập mục chờ duyệt (base=bản cũ lúc sinh mục chờ duyệt, current=kho chính hiện tại, incoming=bản mới chờ duyệt):
// - current giống base (chưa ai động vào) -> dùng thẳng incoming
// - current đã bằng incoming -> bỏ qua
// - hai bên cùng sửa một trang -> hợp nhất hợp tập theo dòng trong từng tiểu mục: giữ mọi dòng của current,
//   rồi nối thêm theo tiểu mục các dòng mà incoming mới thêm so với base và current chưa có.
// Như vậy duyệt lộn thứ tự/duyệt muộn cũng không còn dùng snapshot cũ ghi đè cả trang lên nội dung mới.
export function threeWayMergeFile(base, current, incoming) {
    if (incoming === undefined) return current;
    if (current === incoming) return current;
    if (current === base || current === undefined) return incoming;
    try {
        const basePage = parsePageMarkdown(base || '');
        const curPage = parsePageMarkdown(current);
        const inPage = parsePageMarkdown(incoming);
        const baseSecs = new Map(basePage.sections.map((s) => [s.heading, s.content || '']));
        let changed = false;
        for (const inSec of inPage.sections) {
            const curSec = curPage.sections.find((s) => s.heading === inSec.heading);
            const baseLines = new Set((baseSecs.get(inSec.heading) || '').split('\n').map((l) => l.trim()));
            const addedLines = (inSec.content || '').split('\n').filter((l) => l.trim() && !baseLines.has(l.trim()));
            if (!curSec) {
                if (addedLines.length) { curPage.sections.push({ heading: inSec.heading, content: addedLines.join('\n'), locked: false }); changed = true; }
                continue;
            }
            const curLines = new Set((curSec.content || '').split('\n').map((l) => l.trim()));
            const toAppend = addedLines.filter((l) => !curLines.has(l.trim()));
            if (toAppend.length) {
                curSec.content = [curSec.content, ...toAppend].filter((x) => x !== '').join('\n');
                changed = true;
            }
        }
        // Hợp nhất các trường mảng có thể cộng dồn trong frontmatter (aliases / sources), tránh mất khi chỉ sửa metadata mà không có tiểu mục mới thêm
        for (const listKey of ['aliases', 'sources']) {
            const baseArr = new Set(Array.isArray(basePage.frontmatter?.[listKey]) ? basePage.frontmatter[listKey] : []);
            const curArr = Array.isArray(curPage.frontmatter?.[listKey]) ? [...curPage.frontmatter[listKey]] : [];
            const curSet = new Set(curArr);
            const inArr = Array.isArray(inPage.frontmatter?.[listKey]) ? inPage.frontmatter[listKey] : [];
            for (const item of inArr) {
                if (item && !baseArr.has(item) && !curSet.has(item)) {
                    curArr.push(item);
                    curSet.add(item);
                    changed = true;
                }
            }
            if (curArr.length && curPage.frontmatter) curPage.frontmatter[listKey] = curArr;
        }
        return changed ? serializePageMarkdown(curPage) : current;
    } catch { /* Phân tích lỗi thì đi đường chốt chặn theo dòng */ }
    const baseSet = new Set(String(base || '').split('\n').map((l) => l.trim()));
    const curSet = new Set(String(current).split('\n').map((l) => l.trim()));
    const extra = String(incoming).split('\n').filter((l) => l.trim() && !baseSet.has(l.trim()) && !curSet.has(l.trim()));
    return extra.length ? `${current}\n${extra.join('\n')}` : current;
}

const QUEUE_STATE_KEY = 'compile_queue_state_v1';
const REVIEWS_KEY = 'pending_reviews_v1';

export class CompileJobQueue {
    constructor({ storage, settingsStore, vcs, vaultManager, fetchImpl = globalThis.fetch, stContextProvider = null }) {
        this.storage = storage;
        this.settingsStore = settingsStore;
        this.vcs = vcs;
        this.vaultManager = vaultManager;
        this.fetchImpl = fetchImpl;
        this.stContextProvider = stContextProvider;

        this.jobs = []; // [{ id, vaultId, startFloor, endFloor, status: 'pending'|'running'|'done'|'paused'|'failed'|'review', ... }]
        this.reviews = []; // [{ id, vaultId, batchId, floorRange, createdAt, reasons, lintReport, fileDiffs, nextFiles, rawRelPath, changeset, protectedLogs }]
        this.logs = [];
        this.isRunning = false;
        this.isPaused = false;
        this.activeTaskLabel = '';
        this.activeTaskProgress = 0;
        this._abortController = null;
        this._wakeLockSentinel = null;
        this._listeners = new Set();
        this._messageProvider = null;
        this._onCommitPersisted = null;
    }

    setMessageProvider(fn) {
        this._messageProvider = fn;
    }

    setCommitPersistCallback(fn) {
        this._onCommitPersisted = fn;
    }

    subscribe(fn) {
        this._listeners.add(fn);
        return () => this._listeners.delete(fn);
    }

    _emit(type = 'update') {
        const snapshot = this.getState();
        for (const fn of this._listeners) {
            try {
                fn({ type, ...snapshot });
            } catch (err) {
                console.error('[ST-WikiCore] queue subscriber error:', err);
            }
        }
    }

    _pushLog(msg) {
        const ts = new Date().toTimeString().slice(0, 8);
        this.logs.push(`[${ts}] ${msg}`);
        if (this.logs.length > 120) this.logs.shift();
        this._emit('log');
    }

    _getCurrentChatId() {
        const ctx = this.stContextProvider ? this.stContextProvider() : null;
        if (!ctx) return '';
        try {
            if (typeof ctx.getCurrentChatId === 'function') {
                return String(ctx.getCurrentChatId() || '');
            }
        } catch { /* ignore */ }
        return String(ctx.chatId || ctx.chatMetadata?.chat_id || '');
    }

    _isSameChatAndVault(targetVaultId, targetChatId = '') {
        if (targetVaultId && this.vcs.activeVaultId !== targetVaultId) return false;
        if (targetChatId) {
            const nowChatId = this._getCurrentChatId();
            if (nowChatId && nowChatId !== targetChatId) return false;
        }
        return true;
    }

    getState() {
        const activeVault = this.vcs.activeVaultId;
        const vaultJobs = activeVault ? this.jobs.filter((j) => !j.vaultId || j.vaultId === activeVault) : this.jobs;
        const vaultReviews = activeVault ? this.reviews.filter((r) => !r.vaultId || r.vaultId === activeVault) : this.reviews;
        const total = vaultJobs.length;
        const completed = vaultJobs.filter((j) => j.status === 'done' || j.status === 'review').length;
        const current = vaultJobs.find((j) => j.status === 'running') || null;
        const progress = this.activeTaskLabel && this.activeTaskProgress > 0
            ? this.activeTaskProgress
            : (total > 0 ? Math.round((completed / total) * 100) : 0);
        return {
            isRunning: this.isRunning,
            isPaused: this.isPaused,
            activeTaskLabel: this.activeTaskLabel,
            jobs: vaultJobs,
            reviews: vaultReviews,
            pendingReviewCount: vaultReviews.length,
            progress,
            completedCount: completed,
            totalCount: total,
            currentJob: current,
            logs: this.logs.slice(-60)
        };
    }

    async loadPersisted() {
        const savedJobs = await this.storage.get('jobs_reviews', QUEUE_STATE_KEY);
        if (Array.isArray(savedJobs)) {
            // Tác vụ dừng ở running trước lần chuyển nền/crash trước đó tự khôi phục về pending, hỗ trợ chạy tiếp từ điểm dừng
            this.jobs = savedJobs.map((j) => (j.status === 'running' ? { ...j, status: 'pending' } : j));
        }
        const savedReviews = await this.storage.get('jobs_reviews', REVIEWS_KEY);
        if (Array.isArray(savedReviews)) {
            this.reviews = savedReviews;
        }
        this._emit('loaded');
    }

    async _persist() {
        await this.storage.set('jobs_reviews', QUEUE_STATE_KEY, this.jobs);
        await this.storage.set('jobs_reviews', REVIEWS_KEY, this.reviews);
    }

    bindVisibilityRecovery() {
        if (typeof document === 'undefined') return;
        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'visible' && !this.isRunning && !this.isPaused) {
                const hasPending = this.jobs.some((j) => j.status === 'pending');
                if (hasPending) {
                    this._pushLog('Trở lại tiền cảnh, đang tự chạy tiếp các lô biên soạn bị gián đoạn…');
                    this.processQueue();
                }
            }
        });
    }

    async _acquireWakeLockIfNeeded() {
        const enabled = this.settingsStore.get()?.runner?.wakeLock;
        if (!enabled || typeof navigator === 'undefined' || !navigator.wakeLock) return;
        try {
            this._wakeLockSentinel = await navigator.wakeLock.request('screen');
        } catch {
            // Trình duyệt không hỗ trợ hoặc không có quyền thì âm thầm bỏ qua
        }
    }

    async _releaseWakeLock() {
        if (this._wakeLockSentinel) {
            try {
                await this._wakeLockSentinel.release();
            } catch {
                // ignore
            }
            this._wakeLockSentinel = null;
        }
    }

    // Kiểm tra xem có kích hoạt biên soạn tăng dần tự động ở nền không
    async checkAutoTrigger(messages) {
        const settings = this.settingsStore.get();
        if (!settings.enabled || settings.runner.mode !== 'auto') return false;
        if (!this.vcs.activeHeadCommitId) return false;

        const head = await this.vcs.getHeadCommit();
        const compiledThrough = Number(head?.compiledThrough ?? 0);
        const validCount = totalFloors(messages); // Cách tính tầng = vị trí trong mảng chat; tầng /hide cũng phải tính vào, nếu không compiledThrough lệch với chỉ số lát cắt
        const batchSize = Math.max(2, Number(settings.runner.batchSize ?? 20));
        const bufferSize = Math.max(0, Number(settings.runner.bufferSize ?? 4));

        if (validCount - compiledThrough < batchSize + bufferSize) {
            return false;
        }

        const startFloor = compiledThrough + 1;
        const endFloor = compiledThrough + batchSize;
        const alreadyQueued = this.jobs.some(
            (j) =>
                j.vaultId === this.vcs.activeVaultId &&
                (j.status === 'pending' || j.status === 'running') &&
                j.startFloor === startFloor
        );
        if (alreadyQueued) return false;

        const hasApi = await this.settingsStore.hasConfiguredApi();
        if (!hasApi) {
            this._pushLog('Phát hiện có tồn đọng chờ biên soạn, nhưng chưa cấu hình API model phụ, bỏ qua tự kích hoạt.');
            return false;
        }

        await this.enqueueRange({ startFloor, endFloor, source: 'auto' });
        return true;
    }

    // Chạy lô cho khoảng bất kỳ (tự cắt theo batchSize và lưu bền, hỗ trợ chạy tiếp từ điểm dừng)
    async enqueueRange({ startFloor, endFloor, batchSize = null, source = 'manual', autoStart = true }) {
        const settings = this.settingsStore.get();
        const step = Math.max(1, Number(batchSize ?? settings.runner.batchSize ?? 20));
        const s = Math.max(1, Number(startFloor) || 1);
        const e = Math.max(s, Number(endFloor) || s);

        const curVaultId = this.vcs.activeVaultId;
        const curChatId = this._getCurrentChatId();
        const newJobs = [];
        for (let cur = s; cur <= e; cur += step) {
            const batchEnd = Math.min(e, cur + step - 1);
            newJobs.push({
                id: generateId('job'),
                vaultId: curVaultId,
                chatId: curChatId,
                startFloor: cur,
                endFloor: batchEnd,
                batchId: makeBatchId(cur, batchEnd),
                source,
                status: 'pending',
                error: '',
                createdAt: Date.now()
            });
        }

        this.jobs.push(...newJobs);
        this.isPaused = false;
        await this._persist();
        this._pushLog(`Đã thêm ${newJobs.length} lô biên soạn (F${s}–F${e})`);
        this._emit('enqueued');

        if (autoStart && !this.isRunning) {
            this.processQueue();
        }
        return newJobs;
    }

    pause() {
        this.isPaused = true;
        if (this._abortController) {
            this._abortController.abort(new Error('Người dùng tạm dừng'));
        }
        this._pushLog('Đã tạm dừng các lô tiếp theo');
        this._emit('paused');
    }

    resume() {
        this.isPaused = false;
        for (const j of this.jobs) {
            if (j.status === 'paused') j.status = 'pending';
        }
        this._pushLog('Tiếp tục thực thi các lô đang chờ');
        this.processQueue();
    }

    async cancelAll() {
        this.isPaused = false;
        if (this._abortController) {
            this._abortController.abort(new Error('Người dùng hủy'));
        }
        this.jobs = this.jobs.filter((j) => j.status === 'done' || j.status === 'review');
        await this._persist();
        this._pushLog('Đã hủy toàn bộ các lô chưa hoàn tất');
        this._emit('cancelled');
    }

    async processQueue() {
        if (this.isRunning || this.isPaused) return;
        this.isRunning = true;
        await this._acquireWakeLockIfNeeded();
        this._emit('start');

        try {
            while (!this.isPaused) {
                const activeVaultId = this.vcs.activeVaultId;
                const activeChatId = this._getCurrentChatId();
                // Tuyệt đối không lấy tác vụ xuyên chat: chỉ thực thi các lô đang chờ thuộc kho ký ức đang hoạt động và chat hiện tại
                const nextJob = this.jobs.find((j) =>
                    j.status === 'pending'
                    && (!j.vaultId || j.vaultId === activeVaultId)
                    && (!j.chatId || !activeChatId || j.chatId === activeChatId)
                );
                if (!nextJob) break;

                nextJob.status = 'running';
                await this._persist();
                this._emit('job-start');

                this._abortController = new AbortController();
                try {
                    const messages = typeof this._messageProvider === 'function' ? this._messageProvider() : [];
                    const result = await this.executeSingleBatch({
                        startFloor: nextJob.startFloor,
                        endFloor: nextJob.endFloor,
                        messages,
                        source: nextJob.source,
                        expectedVaultId: nextJob.vaultId || activeVaultId,
                        expectedChatId: nextJob.chatId || activeChatId,
                        signal: this._abortController.signal
                    });

                    nextJob.status = result.queuedForReview ? 'review' : 'done';
                    nextJob.elapsedMs = result.elapsedMs;
                    nextJob.summary = result.summary;
                    await this._persist();
                    if (result.switchedContext) break;
                } catch (err) {
                    if (this.isPaused) {
                        nextJob.status = 'paused';
                        await this._persist();
                        break;
                    }
                    nextJob.status = 'failed';
                    nextJob.error = String(err?.message || err);
                    await this._persist();
                    this._pushLog(`Lô ${nextJob.batchId} thất bại: ${nextJob.error}`);
                    break;
                } finally {
                    this._abortController = null;
                }
            }
        } finally {
            this.isRunning = false;
            await this._releaseWakeLock();
            this._emit('idle');
        }
    }

    // Bộ thực thi biên soạn bốn giai đoạn cốt lõi (cũng có thể tiêm customChangeset hoặc mock fetchImpl trong unit test để test trực tiếp)
    async executeSingleBatch({
        startFloor,
        endFloor,
        messages = [],
        source = 'auto',
        customChangeset = null,
        expectedVaultId = null,
        expectedChatId = '',
        signal = null
    }) {
        const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
        const settings = this.settingsStore.get();
        const batchId = makeBatchId(startFloor, endFloor);
        const rawRelPath = makeRawRelPath(startFloor, endFloor);

        await this.vaultManager.init();
        const head = await this.vcs.getHeadCommit();
        if (!head) {
            throw new Error('Hiện chưa khởi tạo kho ký ức, hãy khởi tạo hoặc chạy trình hướng dẫn khởi động nguội trước');
        }
        const targetVaultId = expectedVaultId || head.vaultId;
        const targetChatId = expectedChatId || this._getCurrentChatId();
        if (!this._isSameChatAndVault(targetVaultId, targetChatId)) {
            throw new Error('Chat hiện tại đã đổi, hủy thực thi tác vụ biên soạn của chat cũ để tránh trộn kho');
        }

        // Step 0: cắt ra raw/chats/fXXXX-YYYY.md chỉ-đọc, đồng thời lọc làm sạch văn bản theo thẻ đóng tự định nghĩa để model phụ trích xuất
        this._pushLog(`[${batchId}] Step 0: tạo lát cắt nguyên văn chỉ-đọc ${rawRelPath}`);
        const stripTags = settings?.prompts?.stripTags;
        const rawMarkdown = formatRawBatchMarkdown(messages, startFloor, endFloor, { sanitize: false });
        const cleanedBatchForLlm = formatRawBatchMarkdown(messages, startFloor, endFloor, { sanitize: true, stripTags });

        // Step 1: API phụ trích xuất có cấu trúc (hoặc dùng changeset do unit test tiêm vào)
        const tStep1 = typeof performance !== 'undefined' ? performance.now() : Date.now();
        let changeset = customChangeset;
        if (!changeset) {
            this._pushLog(`[${batchId}] Step 1: gọi model phụ trích xuất JSON thay đổi có cấu trúc (sau làm sạch ${cleanedBatchForLlm.length} ký tự)`);
            const headFilesForBrief = await this.vcs.getActiveFiles().catch(() => null);
            const entityIndex = buildEntityBriefTable(this.vaultManager, 120, headFilesForBrief);
            const promptMessages = buildExtractionMessages({
                rawBatch: cleanedBatchForLlm,
                batchId,
                entityIndex,
                settings
            });
            const extractProfile = this.settingsStore.getProfileForTask('extract');
            const apiKey = await this.settingsStore.getApiKey(extractProfile?.id);
            const rawJsonText = await chatCompletion({
                profile: extractProfile,
                apiKey,
                messages: promptMessages,
                responseFormatJson: true,
                connectionMode: settings.api.connectionMode,
                stContext: this.stContextProvider ? this.stContextProvider() : null,
                useStProxy: settings.api.useStProxy,
                fetchImpl: this.fetchImpl,
                signal
            });
            changeset = parseAndValidateChangeset(rawJsonText, batchId);
        }
        const step1Sec = (((typeof performance !== 'undefined' ? performance.now() : Date.now()) - tStep1) / 1000).toFixed(1);

        // Step 2: hợp nhất tất định ở tầng code (gồm bảo vệ khóa 🔒, witnesses chống suy diễn toàn tri, cách ly vật lý phi sự thật;
        // trong lúc chạy lô hàng loạt dùng gấp gọn tất định cục bộ cấp mili giây, tránh gọi lại API tuần tự cho nhiều nhân vật gây tuyết lở thời gian)
        const tStep2 = typeof performance !== 'undefined' ? performance.now() : Date.now();
        this._pushLog(`[${batchId}] Step 2: hợp nhất tất định bằng code và kiểm tra chống toàn tri (Step 1 mất ${step1Sec}s)`);
        let currentFiles = await this.vcs.readTreeFiles(head.tree);

        // Biên soạn lại khoảng: khoảng đích đã nằm trong compiledThrough (từng biên soạn), trước tiên gỡ theo mốc tầng các
        // sự thật cũ của khoảng đó rồi mới hợp nhất changeset mới, nếu không sự thật sai cũ không bao giờ mất, cũ mới còn tích tụ trùng lặp.
        // Chỉ gỡ các dòng có tầng trích dẫn nằm trong khoảng, sự thật của khoảng khác không động một dòng.
        const isRecompileRange = endFloor <= Number(head.compiledThrough || 0);
        if (isRecompileRange) {
            const purged = purgeFloorRangeFromFiles(currentFiles, startFloor, endFloor);
            if (purged.removed > 0) {
                this._pushLog(`[${batchId}] Biên soạn lại khoảng: đã gỡ trước ${purged.removed} dòng có mốc tầng của khoảng cũ, rồi mới ghi kết quả mới`);
                currentFiles = purged.files;
            }
        }

        // Step 2 bắt buộc là hợp nhất bằng code thuần: không truyền polishFn nữa, phần model phụ trau chuốt/gấp gọn đã tách sang thành phần chỉnh lý ngân sách độc lập
        const polishFn = null;

        const merged = await mergeChangeset({
            currentFiles,
            changeset,
            rawRelPath,
            rawMarkdown,
            floorRange: [startFloor, endFloor],
            settings,
            polishFn,
            recompileRange: isRecompileRange
        });

        for (const pLog of merged.protectedLogs) {
            this._pushLog(`[${batchId}] 🔒 ${pLog}`);
        }
        const step2Ms = Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - tStep2);

        // Step 3: kiểm tra kép trên kho bóng (C++ wiki_lint + JS rp_lint) và phân luồng kiểm soát rủi ro
        this._pushLog(`[${batchId}] Step 3: kiểm tra kép trên kho bóng StagingVault (Step 2 mất ${step2Ms}ms)`);
        const staging = this.vaultManager.createStagingVault();
        const rawHashes = {};
        for (const [k, v] of Object.entries(merged.nextFiles)) {
            if (k.startsWith('raw/')) rawHashes[k] = sha256HexSync(v);
        }
        this.vaultManager.loadFilesIntoVault(staging, merged.nextFiles, rawHashes);

        const combinedLint = runCombinedLint({
            stagingVault: staging,
            currentFiles,
            nextFiles: merged.nextFiles,
            changeset,
            maxValidFloor: Math.max(endFloor, messages.length),
            canonicalAliases: settings?.prompts?.canonicalAliases || []
        });

        const gate = evaluateReviewGate({
            combinedLint,
            mergerRiskSignals: merged.riskSignals,
            settings
        });

        const elapsedMs = Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0);
        const compiledThrough = Math.max(Number(head.compiledThrough || 0), endFloor);

        // Kiểm tra cứng trước khi ghi: nếu trong lúc biên soạn đã chuyển chat, tuyệt không kích hoạt kho cũ, tuyệt không ghi chatMetadata của chat mới, tuyệt không ẩn tầng của chat mới;
        // niêm phong an toàn thành quả vào hàng chờ duyệt của vault gốc, chuyển về chat gốc rồi một chạm là nhập, không phí tiền API.
        const switchedContext = !this._isSameChatAndVault(targetVaultId, targetChatId);
        if (gate.needsReview || switchedContext) {
            // Tuyệt không dời HEAD của kho chính! Hủy instance bóng, lưu vào hàng chờ duyệt của kho gốc chờ người xác nhận
            staging.dispose();
            const reasons = switchedContext
                ? ['Trong lúc biên soạn phát hiện đã chuyển chat, để tránh trộn kho đã niêm phong an toàn vào hàng chờ duyệt của chat gốc', ...(gate.reasons || [])]
                : gate.reasons;
            const reviewItem = {
                id: generateId('rev'),
                vaultId: head.vaultId,
                chatId: targetChatId,
                parentCommitId: head.commitId,
                batchId,
                floorRange: [startFloor, endFloor],
                compiledThrough,
                source,
                createdAt: Date.now(),
                reasons,
                lintReport: combinedLint,
                fileDiffs: merged.fileDiffs,
                protectedLogs: merged.protectedLogs,
                changeset
            };
            this.reviews.unshift(reviewItem);
            await this._persist();
            this._pushLog(`[${batchId}] ${switchedContext ? 'Phát hiện chat đã chuyển, đã niêm phong an toàn vào hàng chờ duyệt của kho gốc (không thay đổi chat hiện tại)' : `Trúng quy tắc duyệt, đã chuyển vào [Hàng chờ duyệt] (${reasons[0]})`}`);
            this._emit('review-added');
            return {
                queuedForReview: true,
                switchedContext,
                reviewItem,
                lintReport: combinedLint,
                protectedLogs: merged.protectedLogs,
                elapsedMs,
                summary: switchedContext ? 'Đã chuyển chat, chuyển an toàn sang chờ duyệt' : `Chờ người duyệt: ${reasons[0]}`
            };
        }

        // Không có rủi ro cao & 0 ERROR & vẫn ở cùng chat: tự thăng StagingVault -> MainVault, sinh Commit mới và snapshot nhị phân
        const boundaryAnchor = computeFloorBoundaryAnchor(messages, compiledThrough);
        const commit = await this.vcs.createCommit({
            vaultId: head.vaultId,
            parentId: head.commitId,
            chatId: targetChatId,
            filesMap: merged.nextFiles,
            floorRange: [startFloor, endFloor],
            compiledThrough,
            source,
            summary: `${batchId}: ${(changeset.episode_summary || 'Biên soạn tăng dần và nhập kho').slice(0, 160)}`,
            changeset,
            boundaryAnchor,
            stagingVault: staging,
            activate: true
        });

        if (this._isSameChatAndVault(targetVaultId, targetChatId)) {
            if (typeof this._onCommitPersisted === 'function') {
                await this._onCommitPersisted(commit);
            }
            await this._autoHideAfterCompile(commit, batchId, { targetVaultId, targetChatId });
        }
        this._pushLog(`[${batchId}] Biên soạn xong và tự nhập kho (${elapsedMs}ms, thay đổi ${merged.fileDiffs.length} file)`);
        return {
            queuedForReview: false,
            commit,
            lintReport: combinedLint,
            protectedLogs: merged.protectedLogs,
            elapsedMs,
            summary: commit.summary
        };
    }

    // Người duyệt thông qua một thay đổi chờ duyệt (hỗ trợ chọn theo file và nội dung file sau khi tinh chỉnh trong dòng)
    // Ràng buộc an toàn:
    // 1. Bắt buộc duyệt theo thứ tự tầng: cùng kho còn lô chờ duyệt sớm hơn thì từ chối nhập, tránh snapshot cũ ghi đè nội dung mới
    // 2. Nhập lấy "kho chính hiện tại" làm nền, hợp nhất ba bên theo từng file (xem threeWayMergeFile), tuyệt không ghi đè cả kho
    // 3. Sau khi nhập/bác bỏ thì đồng bộ trạng thái tác vụ lô tương ứng, tránh trong Tổng quan treo mãi trạng thái review
    async approveReview(reviewId, approvedDiffsMap = null, { force = false } = {}) {
        const idx = this.reviews.findIndex((r) => r.id === reviewId);
        if (idx < 0) throw new Error('Mục chờ duyệt không tồn tại');
        const rev = this.reviews[idx];
        if (rev.vaultId && this.vcs.activeVaultId && rev.vaultId !== this.vcs.activeVaultId) {
            throw new Error('Mục chờ duyệt này thuộc kho ký ức của chat khác, hãy chuyển về chat tương ứng rồi mới duyệt nhập');
        }

        if (!force) {
            const earlier = this.reviews.filter((r) => r.id !== reviewId
                && (!r.vaultId || !rev.vaultId || r.vaultId === rev.vaultId)
                && Number(r.floorRange?.[0] ?? Infinity) < Number(rev.floorRange?.[0] ?? Infinity));
            if (earlier.length) {
                throw new Error(`Hãy duyệt các lô sớm hơn trước ${earlier.map((r) => r.batchId).join(', ')}, duyệt lộn thứ tự sẽ khiến nội dung cũ ghi đè nội dung mới`);
            }
        }

        const head = await this.vcs.getHeadCommit();
        const baseFiles = head ? await this.vcs.readTreeFiles(head.tree) : {};
        const finalFiles = { ...baseFiles };
        const conflictPaths = [];

        if (approvedDiffsMap && typeof approvedDiffsMap === 'object') {
            // Chế độ chọn của UI: approvedDiffsMap là toàn văn file sau khi người dùng xác nhận (lấy lúc sinh mục chờ duyệt làm nền).
            // Vẫn phải hợp nhất ba bên với kho chính hiện tại, không được ghi đè thẳng lên phiên bản mới hơn trong kho chính.
            const diffByPath = new Map((rev.fileDiffs || []).map((d) => [d.relPath, d]));
            for (const [relPath, content] of Object.entries(approvedDiffsMap)) {
                if (content === null) { delete finalFiles[relPath]; continue; }
                const d = diffByPath.get(relPath);
                const merged = d ? threeWayMergeFile(d.before, baseFiles[relPath], content) : content;
                if (d && baseFiles[relPath] !== undefined && baseFiles[relPath] !== d.before && merged !== content) conflictPaths.push(relPath);
                finalFiles[relPath] = merged;
            }
        } else if (Array.isArray(rev.fileDiffs) && rev.fileDiffs.length) {
            for (const d of rev.fileDiffs) {
                const merged = threeWayMergeFile(d.before, baseFiles[d.relPath], d.after);
                if (baseFiles[d.relPath] !== undefined && baseFiles[d.relPath] !== d.before && merged !== d.after) conflictPaths.push(d.relPath);
                if (merged === undefined) delete finalFiles[d.relPath];
                else finalFiles[d.relPath] = merged;
            }
        } else if (rev.nextFiles) {
            // Mục chờ duyệt bản cũ (lưu snapshot cả kho): hợp nhất ba bên từng file làm chốt chặn, tránh Object.assign cả kho ghi đè
            for (const [relPath, content] of Object.entries(rev.nextFiles)) {
                if (baseFiles[relPath] === content) continue;
                finalFiles[relPath] = threeWayMergeFile(undefined, baseFiles[relPath], content);
            }
        }

        if (conflictPaths.length) {
            this._pushLog(`[${rev.batchId}] Có ${conflictPaths.length} file đã rẽ nhánh so với kho chính hiện tại, đã nhập theo hợp tập tiểu mục: ${conflictPaths.join(', ')}`);
        }

        const nextCompiled = Math.max(Number(head?.compiledThrough || 0), Number(rev.compiledThrough || 0));
        const curMsgs = typeof this._messageProvider === 'function' ? this._messageProvider() : [];
        const boundaryAnchor = computeFloorBoundaryAnchor(curMsgs, nextCompiled) || head?.boundaryAnchor || null;
        const commit = await this.vcs.createCommit({
            vaultId: rev.vaultId || head?.vaultId,
            parentId: head?.commitId || rev.parentCommitId,
            chatId: rev.chatId || this._getCurrentChatId(),
            filesMap: finalFiles,
            floorRange: rev.floorRange,
            compiledThrough: nextCompiled,
            source: rev.source || 'auto',
            summary: `[Đã duyệt] ${rev.batchId}: ${(rev.changeset?.episode_summary || 'Người duyệt nhập kho').slice(0, 150)}`,
            changeset: rev.changeset,
            boundaryAnchor,
            activate: true
        });

        this.reviews.splice(idx, 1);
        const job = this.jobs.find((j) => j.batchId === rev.batchId && j.status === 'review');
        if (job) { job.status = 'done'; job.summary = `Đã duyệt nhập ${rev.batchId}`; }
        await this._persist();
        if (typeof this._onCommitPersisted === 'function') {
            await this._onCommitPersisted(commit);
        }
        await this._autoHideAfterCompile(commit, rev.batchId, {
            targetVaultId: commit.vaultId,
            targetChatId: commit.chatId || this._getCurrentChatId()
        });
        this._pushLog(`Đã duyệt nhập ${rev.batchId}`);
        this._emit('review-resolved');
        return commit;
    }

    // Sau khi biên soạn/duyệt ghi xong, theo công tắc tự ẩn các tầng cũ đã tóm tắt nằm ngoài vùng đệm overlap (tương ứng /hide của Tavern) và ghi sổ
    async _autoHideAfterCompile(commit, label = '', { targetVaultId = null, targetChatId = '' } = {}) {
        const settings = this.settingsStore.get();
        if (settings?.runner?.autoHideCompiledFloors === false) return null;
        if (!this._isSameChatAndVault(targetVaultId || commit?.vaultId, targetChatId || commit?.chatId || '')) {
            return null;
        }
        const compiledThrough = Number(commit?.compiledThrough ?? 0);
        if (compiledThrough <= 0) return null;
        const stContext = this.stContextProvider ? this.stContextProvider() : null;
        if (!stContext || !Array.isArray(stContext.chat)) return null;
        const overlap = Math.max(0, Number(settings?.injection?.overlap ?? 4));
        try {
            const res = await applyAutoHideInHost(stContext, { compiledThrough, overlap });
            if (res.ok && res.hiddenCount > 0) {
                if (commit?.commitId) {
                    await this.vcs.recordHiddenRanges(commit.commitId, res.ranges);
                }
                const rangeText = formatAutoHideRanges(res.ranges);
                const prefix = label ? `[${label}] ` : '';
                this._pushLog(`${prefix}Đã tự động ẩn ${res.hiddenCount} tầng (Tavern ${rangeText}, giữ vùng đệm nguyên văn ${overlap} tầng gần nhất)`);
            }
            return res;
        } catch (err) {
            this._pushLog(`Bỏ qua tự động ẩn tầng đã biên soạn: ${err?.message || err}`);
            return null;
        }
    }

    // Một chạm thủ công ẩn các tầng đã tóm tắt theo tiến độ biên soạn hiện tại (giữ nguyên văn overlap tầng gần nhất)
    async hideCompiledFloorsNow() {
        const head = await this.vcs.getHeadCommit();
        const compiledThrough = Number(head?.compiledThrough ?? 0);
        if (compiledThrough <= 0) {
            return { ok: false, hiddenCount: 0, ranges: [], reason: 'Chưa có tầng nào được biên soạn' };
        }
        const stContext = this.stContextProvider ? this.stContextProvider() : null;
        if (!stContext || !Array.isArray(stContext.chat)) {
            return { ok: false, hiddenCount: 0, ranges: [], reason: 'Không phát hiện ngữ cảnh chat của Tavern' };
        }
        const overlap = Math.max(0, Number(this.settingsStore.get()?.injection?.overlap ?? 4));
        const res = await applyAutoHideInHost(stContext, { compiledThrough, overlap });
        if (res.ok && res.hiddenCount > 0) {
            await this.vcs.recordHiddenRanges(head.commitId, res.ranges);
            this._pushLog(`Ẩn thủ công các tầng đã biên soạn: tổng ${res.hiddenCount} tầng (Tavern ${formatAutoHideRanges(res.ranges)}, giữ vùng đệm ${overlap} tầng gần nhất)`);
        }
        return { ...res, overlap };
    }

    // Khi Cỗ máy thời gian khôi phục về phiên bản sớm hơn, tự hủy phần ẩn chênh lệch của plugin vượt quá compiledThrough-overlap mới, tránh cả Wiki lẫn nguyên văn đều thành điểm mù
    async unhideAfterRollback(targetCommit) {
        if (!targetCommit?.vaultId) return { ok: true, unhiddenCount: 0, ranges: [] };
        const stContext = this.stContextProvider ? this.stContextProvider() : null;
        if (!stContext || !Array.isArray(stContext.chat)) return { ok: false, unhiddenCount: 0, ranges: [] };
        const pluginHidden = await this.vcs.getVaultHiddenRanges(targetCommit.vaultId);
        if (!pluginHidden.length) return { ok: true, unhiddenCount: 0, ranges: [] };
        const overlap = Math.max(0, Number(this.settingsStore.get()?.injection?.overlap ?? 4));
        const keepHiddenBeforeIdx = Math.max(0, Number(targetCommit.compiledThrough || 0) - overlap);
        const deltaRanges = extractRangesFrom(pluginHidden, keepHiddenBeforeIdx);
        if (!deltaRanges.length) return { ok: true, unhiddenCount: 0, ranges: [] };
        const res = await applyUnhideRangesInHost(stContext, deltaRanges);
        if (res.ok && res.unhiddenCount > 0) {
            // Trừ các khoảng đã khôi phục khỏi sổ ẩn độc lập của plugin, tránh sau này người dùng tự /hide khoảng đó lại bị plugin khôi phục nhầm
            await this.vcs.removeVaultHiddenRanges(targetCommit.vaultId, res.ranges);
            this._pushLog(`Liên động khôi phục: đã tự hiển thị lại nguyên văn ${res.unhiddenCount} tầng (Tavern ${formatAutoHideRanges(res.ranges)})`);
        }
        return res;
    }

    // Một chạm hoàn tác mọi thao tác ẩn do plugin này gây ra trong chat hiện tại (tuyệt không động tới tầng người dùng tự /hide)
    async unhideAllByWikicore() {
        const vaultId = this.vcs.activeVaultId;
        if (!vaultId) return { ok: false, unhiddenCount: 0, ranges: [], reason: 'Chat hiện tại chưa gắn kho ký ức' };
        const stContext = this.stContextProvider ? this.stContextProvider() : null;
        if (!stContext || !Array.isArray(stContext.chat)) {
            return { ok: false, unhiddenCount: 0, ranges: [], reason: 'Không phát hiện ngữ cảnh chat của Tavern' };
        }
        const pluginHidden = await this.vcs.getVaultHiddenRanges(vaultId);
        if (!pluginHidden.length) {
            return { ok: true, unhiddenCount: 0, ranges: [], reason: 'Plugin này chưa từng ẩn tầng nào của chat hiện tại' };
        }
        const res = await applyUnhideRangesInHost(stContext, pluginHidden);
        await this.vcs.clearVaultHiddenRanges(vaultId);
        if (res.ok && res.unhiddenCount > 0) {
            this._pushLog(`Đã khôi phục toàn bộ ${res.unhiddenCount} tầng do plugin này ẩn (Tavern ${formatAutoHideRanges(res.ranges)})`);
        }
        return res;
    }

    // Chỉnh lý ngân sách độc lập (tách hoàn toàn khỏi việc ghi theo lô): chuyển không mất mát các sự thật cũ nhất của trang nhân vật vượt ngân sách sang trang lưu trữ,
    // ghi vào kho bằng một commit độc lập. budgets hỗ trợ byTitle chỉ đích danh / byTier / byCategory / defaultKeepFacts.
    async runCompactionPass({ budgets = {} } = {}) {
        const head = await this.vcs.getHeadCommit();
        if (!head) return { report: [], commit: null };
        const files = await this.vcs.readTreeFiles(head.tree);
        const { files: nextFiles, report } = compactVaultFiles(files, budgets);
        if (!report.length) {
            this._pushLog('Chỉnh lý ngân sách: không có trang nào vượt ngân sách, không thay đổi gì');
            return { report, commit: null };
        }
        const commit = await this.vcs.createCommit({
            vaultId: head.vaultId,
            parentId: head.commitId,
            filesMap: nextFiles,
            floorRange: [0, Number(head.compiledThrough || 0)],
            compiledThrough: Number(head.compiledThrough || 0),
            source: 'compaction',
            summary: `Chỉnh lý ngân sách: ${report.map((r) => `${r.title} chuyển lưu trữ ${r.moved} mục`).join('; ').slice(0, 150)}`,
            activate: true
        });
        if (typeof this._onCommitPersisted === 'function') {
            await this._onCommitPersisted(commit);
        }
        this._pushLog(`Chỉnh lý ngân sách xong: ${report.length} trang đã chỉnh lý (chuyển không mất mát, có thể khôi phục riêng commit này)`);
        this._emit('compaction-done');
        return { report, commit };
    }

    // Kiểm tra có trang lưu trữ nhân vật *-archive.md do bản cũ tách ra không
    async getLegacyArchiveStatus() {
        const head = await this.vcs.getHeadCommit();
        if (!head) return { count: 0, paths: [] };
        const files = await this.vcs.readTreeFiles(head.tree);
        const paths = listLegacyArchivePaths(files);
        return { count: paths.length, paths };
    }

    // Gộp không mất mát *-archive.md của bản cũ trở lại "Sự thật đã biết" của trang nhân vật chính tương ứng, ghi bằng commit độc lập có thể khôi phục bất cứ lúc nào
    async runMergeArchivesPass() {
        const head = await this.vcs.getHeadCommit();
        if (!head) return { report: [], commit: null };
        const files = await this.vcs.readTreeFiles(head.tree);
        const { files: nextFiles, report } = mergeArchivesIntoMainPages(files);
        if (!report.length) {
            this._pushLog('Gộp lưu trữ: hiện không có trang lưu trữ bản cũ nào để gộp');
            return { report, commit: null };
        }
        const totalRestored = report.reduce((acc, r) => acc + r.restored, 0);
        const commit = await this.vcs.createCommit({
            vaultId: head.vaultId,
            parentId: head.commitId,
            filesMap: nextFiles,
            floorRange: head.floorRange || [0, Number(head.compiledThrough || 0)],
            compiledThrough: Number(head.compiledThrough || 0),
            source: 'merge-archive',
            summary: `Gộp trang lưu trữ cũ về trang chính: ${report.length} nhân vật (khôi phục ${totalRestored} mục)`,
            activate: true
        });
        if (typeof this._onCommitPersisted === 'function') {
            await this._onCommitPersisted(commit);
        }
        this._pushLog(`Đã gộp ${report.length} trang lưu trữ cũ không mất mát về trang nhân vật chính (tổng ${totalRestored} mục, có thể khôi phục trong Cỗ máy thời gian)`);
        this._emit('compaction-done');
        return { report, commit };
    }

    // Lưu trữ trọn quyển (tách hoàn toàn khỏi việc ghi theo lô): giao các tóm tắt màn đã đủ một quyển cho model phụ (mẫu ③),
    // chắt lọc thành một trang wiki/arcs/arc-XXXX-YYYY.md, ghi vào kho bằng một commit độc lập.
    // Chỉ đọc tóm tắt màn, không động tới trang thực thể và tầng gốc; khoảng đã lưu trữ tự bỏ qua, sai có thể khôi phục riêng commit này.
    async getArcStatus({ episodesPerArc = null } = {}) {
        const head = await this.vcs.getHeadCommit();
        if (!head) return { totalEpisodes: 0, archivedCount: 0, readyGroups: [], pendingEpisodes: [] };
        const settings = this.settingsStore.get();
        const perArc = Math.max(2, Number(episodesPerArc ?? settings?.runner?.arcRemindEpisodes ?? 8));
        const files = await this.vcs.readTreeFiles(head.tree);
        const plan = planArcGroups(files, { episodesPerArc: perArc });
        return { ...plan, episodesPerArc: perArc };
    }

    async runArcCompilationPass({ episodesPerArc = null } = {}) {
        const head = await this.vcs.getHeadCommit();
        if (!head) throw new Error('Hiện chưa khởi tạo kho ký ức, hãy khởi tạo hoặc chạy trình hướng dẫn khởi động nguội trước');
        const settings = this.settingsStore.get();
        const perArc = Math.max(2, Number(episodesPerArc ?? settings?.runner?.arcRemindEpisodes ?? 8));
        const files = await this.vcs.readTreeFiles(head.tree);
        const plan = planArcGroups(files, { episodesPerArc: perArc });
        if (!plan.readyGroups.length) {
            const msg = plan.totalEpisodes === 0
                ? 'Lưu trữ trọn quyển: chưa có tóm tắt màn nào, hãy chạy vài lô biên soạn rồi quay lại kết quyển'
                : `Lưu trữ trọn quyển: có ${plan.pendingEpisodes.length} màn chưa lưu trữ, chưa đủ một quyển (${perArc} màn), gom thêm đã`;
            this._pushLog(msg);
            return { report: [], commit: null, plan };
        }
        if (!(await this.settingsStore.hasConfiguredApi())) {
            throw new Error('Lưu trữ trọn quyển cần API model phụ, hãy cấu hình ở tab API trước rồi kết quyển');
        }
        const extractProfile = this.settingsStore.getProfileForTask('extract');
        const apiKey = await this.settingsStore.getApiKey(extractProfile?.id);
        const nextFiles = { ...files };
        const report = [];
        const wasRunning = this.isRunning;
        this.isRunning = true;
        this.activeTaskLabel = `Lưu trữ trọn quyển (0/${plan.readyGroups.length})`;
        this.activeTaskProgress = 1;
        this._emit('state');
        try {
            for (let gi = 0; gi < plan.readyGroups.length; gi++) {
                const group = plan.readyGroups[gi];
                this.activeTaskLabel = `Lưu trữ trọn quyển (${gi + 1}/${plan.readyGroups.length}) · F${group.startFloor}–F${group.endFloor}`;
                this.activeTaskProgress = Math.round(((gi + 0.5) / plan.readyGroups.length) * 100);
                this._pushLog(`[Lưu trữ trọn quyển] Đang chắt lọc F${group.startFloor}–F${group.endFloor} (${group.episodes.length} màn)…`);
                const built = await compileArcGroup({
                    group,
                    settings,
                    callModel: async ({ messages }) => chatCompletion({
                        profile: extractProfile,
                        apiKey,
                        messages,
                        responseFormatJson: false,
                        connectionMode: settings.api.connectionMode,
                        stContext: this.stContextProvider ? this.stContextProvider() : null,
                        useStProxy: settings.api.useStProxy,
                        fetchImpl: this.fetchImpl
                    })
                });
                nextFiles[built.relPath] = built.markdown;
                report.push({ relPath: built.relPath, startFloor: group.startFloor, endFloor: group.endFloor, episodes: group.episodes.length });
                this.activeTaskProgress = Math.round(((gi + 1) / plan.readyGroups.length) * 100);
                this._pushLog(`[Lưu trữ trọn quyển] F${group.startFloor}–F${group.endFloor} đã tạo`);
            }
            const commit = await this.vcs.createCommit({
                vaultId: head.vaultId,
                parentId: head.commitId,
                filesMap: nextFiles,
                floorRange: [report[0].startFloor, report[report.length - 1].endFloor],
                compiledThrough: Number(head.compiledThrough || 0),
                source: 'arc',
                summary: `Lưu trữ trọn quyển: ${report.map((r) => `F${r.startFloor}–F${r.endFloor}`).join(', ')}`,
                activate: true
            });
            if (typeof this._onCommitPersisted === 'function') {
                await this._onCommitPersisted(commit);
            }
            this._pushLog(`Lưu trữ trọn quyển xong: ${report.length} quyển đã nhập kho (có thể vào Cỗ máy thời gian khôi phục riêng lần này)`);
            this._emit('arc-done');
            return { report, commit, plan };
        } finally {
            this.isRunning = wasRunning;
            this.activeTaskLabel = '';
            this.activeTaskProgress = 0;
            this._emit('state');
        }
    }

    // Làm mới tổng hợp hồ sơ nhân vật (tách triệt để khỏi việc ghi dòng chảy theo từng lô):
    // đọc trọn sự thật đã biết toàn bộ/gần đây của nhân vật (gồm trang lưu trữ) + quan hệ hai chiều của nhân vật khác về họ + phục bút chưa thu hồi,
    // viết lại cả khối "Thiết lập cốt lõi / Trạng thái hiện tại / Quan hệ nhân vật / Ước hẹn chưa thực hiện", tự dọn khóa xác sống, status bẩn và quan hệ hóa thạch,
    // tuyệt không sửa sự thật gốc, ghi vào kho bằng một commit độc lập (source: 'profile-sync'), có thể khôi phục bất cứ lúc nào.
    async getProfileSynthesisStatus({ minFacts = 4 } = {}) {
        const head = await this.vcs.getHeadCommit();
        if (!head) return { candidates: [], staleCount: 0, totalCandidates: 0 };
        const files = await this.vcs.readTreeFiles(head.tree);
        const candidates = listSynthesisCandidates(files, { minFacts, onlyStale: false, maxCharacters: 0 });
        const staleCount = candidates.filter((c) => c.isStale).length;
        return { candidates, staleCount, totalCandidates: candidates.length };
    }

    async runProfileSynthesisPass({
        relPaths = null,
        minFacts = 4,
        maxCharacters = 15,
        onlyStale = false,
        callModelOverride = null,
        onProgress = null
    } = {}) {
        const head = await this.vcs.getHeadCommit();
        if (!head) throw new Error('Hiện chưa khởi tạo kho ký ức, hãy khởi tạo hoặc chạy trình hướng dẫn khởi động nguội trước');
        const settings = this.settingsStore.get();
        const files = await this.vcs.readTreeFiles(head.tree);

        let targetPaths;
        if (Array.isArray(relPaths) && relPaths.length > 0) {
            targetPaths = relPaths.filter((p) => typeof files[p] === 'string');
        } else {
            const cands = listSynthesisCandidates(files, { minFacts, onlyStale, maxCharacters });
            targetPaths = cands.map((c) => c.relPath);
        }
        if (!targetPaths.length) {
            this._pushLog('Làm mới hồ sơ nhân vật: không có trang nhân vật đang hoạt động nào cần làm mới');
            return { report: [], commit: null };
        }

        let callModel = callModelOverride;
        if (!callModel) {
            if (!(await this.settingsStore.hasConfiguredApi())) {
                throw new Error('Làm mới tổng hợp hồ sơ nhân vật cần API model phụ, hãy cấu hình ở tab API trước rồi chạy');
            }
            const profile = this.settingsStore.getProfileForTask('polish') || this.settingsStore.getProfileForTask('extract');
            const apiKey = await this.settingsStore.getApiKey(profile?.id);
            callModel = async ({ messages }) => chatCompletion({
                profile,
                apiKey,
                messages,
                responseFormatJson: true,
                connectionMode: settings.api.connectionMode,
                stContext: this.stContextProvider ? this.stContextProvider() : null,
                useStProxy: settings.api.useStProxy,
                fetchImpl: this.fetchImpl
            });
        }

        const nextFiles = { ...files };
        const report = [];
        const wasRunning = this.isRunning;
        this.isRunning = true;
        this.activeTaskLabel = `Làm mới hồ sơ nhân vật (0/${targetPaths.length})`;
        this.activeTaskProgress = 1;
        this._emit('state');
        try {
            for (let i = 0; i < targetPaths.length; i++) {
                const rp = targetPaths[i];
                const shortName = rp.split('/').pop().replace(/\.md$/, '');
                this.activeTaskLabel = `Làm mới hồ sơ nhân vật (${i + 1}/${targetPaths.length}) · ${shortName}`;
                this.activeTaskProgress = Math.round(((i + 0.5) / targetPaths.length) * 100);
                if (typeof onProgress === 'function') {
                    try { onProgress({ index: i, total: targetPaths.length, relPath: rp }); } catch { /* ignore */ }
                }
                this._pushLog(`[Tổng hợp hồ sơ] (${i + 1}/${targetPaths.length}) Đang tổng hợp chỉnh lý ${shortName} …`);
                // Truyền nextFiles được cập nhật thời gian thực, để nhân vật làm mới sau (vd. nhân vật chính) thấy được quan hệ hai chiều của đối phương vừa làm mới xong
                const res = await synthesizeCharacterProfile({
                    relPath: rp,
                    files: nextFiles,
                    settings,
                    callModel
                });
                if (!res.skippedLocked) {
                    nextFiles[rp] = res.markdown;
                    report.push({
                        relPath: rp,
                        title: res.title,
                        maxFloor: res.maxFloor,
                        updatedSections: res.updatedSections,
                        promisesCount: res.synth.open_promises.length,
                        relationsCount: res.synth.relations.length
                    });
                    this.activeTaskProgress = Math.round(((i + 1) / targetPaths.length) * 100);
                    this._pushLog(`[Tổng hợp hồ sơ] ${res.title} đã làm mới (${res.updatedSections.join('/')}, ước hẹn chưa thực hiện ${res.synth.open_promises.length} mục)`);
                } else {
                    this._pushLog(`[Tổng hợp hồ sơ] Bỏ qua trang đã khóa cả trang: ${res.title}`);
                }
            }

            if (!report.length) {
                return { report, commit: null };
            }
            const commit = await this.vcs.createCommit({
                vaultId: head.vaultId,
                parentId: head.commitId,
                filesMap: nextFiles,
                floorRange: head.floorRange || [0, Number(head.compiledThrough || 0)],
                compiledThrough: Number(head.compiledThrough || 0),
                source: 'profile-sync',
                summary: `Làm mới tổng hợp hồ sơ nhân vật: ${report.map((r) => r.title).slice(0, 5).join(', ')}${report.length > 5 ? ` và ${report.length} người khác` : ''}`,
                activate: true
            });
            if (typeof this._onCommitPersisted === 'function') {
                await this._onCommitPersisted(commit);
            }
            this._pushLog(`Làm mới tổng hợp hồ sơ nhân vật xong: đã cập nhật tổng ${report.length} nhân vật (commit độc lập, có thể khôi phục trong Cỗ máy thời gian)`);
            this._emit('profile-sync-done');
            return { report, commit };
        } finally {
            this.isRunning = wasRunning;
            this.activeTaskLabel = '';
            this.activeTaskProgress = 0;
            this._emit('state');
        }
    }

    // Đi kèm dọn dẹp toàn bộ: xóa sạch mọi bản ghi lô và hàng chờ duyệt (dùng khi dựng lại toàn bộ)
    async clearAllHistory() {
        this.jobs = [];
        this.reviews = [];
        await this._persist();
        this._emit('state');
    }

    async rejectReview(reviewId) {
        const idx = this.reviews.findIndex((r) => r.id === reviewId);
        if (idx < 0) return false;
        const [removed] = this.reviews.splice(idx, 1);
        const job = this.jobs.find((j) => j.batchId === removed.batchId && j.status === 'review');
        if (job) { job.status = 'failed'; job.summary = `Đã bác bỏ ${removed.batchId}, có thể biên soạn lại khoảng này`; }
        await this._persist();
        this._pushLog(`Đã bác bỏ lô chờ duyệt${removed.batchId}`);
        this._emit('review-resolved');
        return true;
    }
}
