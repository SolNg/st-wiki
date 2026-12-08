// Điểm vào chính của tiện ích ST-WikiCore: dò host SillyTavern / TauriTavern, khởi tạo lưu trữ và WASM, gắn generate_interceptor và UI bàn làm việc

import { SettingsStore } from './src/config/settings-store.js';
import { VaultManager } from './src/engine/vault-manager.js';
import { ReadPipeline } from './src/read-path/interceptor.js';
import { createStorageAdapter } from './src/storage/adapter.js';
import { MiniVCS } from './src/storage/mini-vcs.js';
import { createApiTab } from './src/ui/tab-api.js';
import { createInjectionTab } from './src/ui/tab-injection.js';
import { createPromptsTab } from './src/ui/tab-prompts.js';
import { createRunnerTab } from './src/ui/tab-runner.js';
import { createAgentTab } from './src/ui/tab-agent.js';
import { createReviewHistoryTab } from './src/ui/tab-review-history.js';
import { createWikiEditorTab } from './src/ui/tab-wiki-editor.js';
import { mountExtensionDrawer } from './src/ui/extension-drawer.js';
import { mountSendStatusBar } from './src/ui/send-status-bar.js';
import { mountTopPill, registerNativeQuickReply } from './src/ui/top-pill.js';
import { WorkspaceDialog, showToast } from './src/ui/workspace-dialog.js';
import { CompileJobQueue } from './src/write-path/job-queue.js';
import { totalFloors, detectFloorShift } from './src/engine/floors.js';

function getSillyTavernContext() {
    if (typeof window !== 'undefined' && typeof window.SillyTavern?.getContext === 'function') {
        return window.SillyTavern.getContext();
    }
    return null;
}

export async function bootstrapWikiCoreApp({
    stContextOverride = null,
    pillContainer = null,
    extDrawerContainer = null,
    statusBarContainer = null,
    fetchImpl = globalThis.fetch,
    forceMemoryStorage = false
} = {}) {
    const getCtx = () => stContextOverride || getSillyTavernContext();

    // 1. Khởi tạo bộ chuyển đổi lưu trữ đa nền tảng (ưu tiên extension.store của TauriTavern, nếu không thì IndexedDB) và cấu hình
    const storage = await createStorageAdapter({ forceMemory: forceMemoryStorage });
    const settingsStore = new SettingsStore(storage);
    await settingsStore.load();

    // 2. Khởi tạo engine wikicore.wasm đơn luồng và Mini-VCS định địa chỉ theo nội dung
    const vaultManager = new VaultManager();
    await vaultManager.init();
    const vcs = new MiniVCS(storage, vaultManager);

    const getMessages = () => {
        const ctx = getCtx();
        return Array.isArray(ctx?.chat) ? ctx.chat : [];
    };

    const getChatMetadata = () => {
        const ctx = getCtx();
        if (!ctx) return {};
        if (!ctx.chatMetadata || typeof ctx.chatMetadata !== 'object') {
            ctx.chatMetadata = {};
        }
        return ctx.chatMetadata;
    };

    const getCharacterInfo = () => {
        const ctx = getCtx();
        const ch = ctx?.characters?.[ctx?.characterId];
        return {
            characterName: ch?.name || ctx?.name2 || 'Nhân vật',
            characterDescription: ch?.description || '',
            userName: ctx?.name1 || 'Nhân vật chính'
        };
    };

    const persistMetadataPointer = async (pointer) => {
        const ctx = getCtx();
        if (!ctx) return;
        if (!ctx.chatMetadata || typeof ctx.chatMetadata !== 'object') {
            ctx.chatMetadata = {};
        }
        ctx.chatMetadata.wikicore = pointer;
        if (typeof ctx.saveMetadata === 'function') {
            try {
                await ctx.saveMetadata();
            } catch (err) {
                console.warn('[ST-WikiCore] saveMetadata thất bại:', err);
            }
        }
    };

    // 3. Khởi tạo pipeline truy xuất chỉ-đọc và hàng đợi biên soạn lưu bền có điểm dừng
    const readPipeline = new ReadPipeline({ vaultManager, vcs, settingsStore });
    const jobQueue = new CompileJobQueue({
        storage,
        settingsStore,
        vcs,
        vaultManager,
        fetchImpl,
        stContextProvider: getCtx
    });
    jobQueue.setMessageProvider(getMessages);
    jobQueue.setCommitPersistCallback(async (commit) => {
        await persistMetadataPointer(vcs.buildMetadataPointer(commit));
    });
    await jobQueue.loadPersisted();
    jobQueue.bindVisibilityRecovery();

    let needsColdStart = false;
    let chatBindGen = 0; // Khóa thế hệ khi chuyển chat: khi chuyển chat liên tục nhanh thì bỏ các lần gắn đã hết hạn, chống dựng lại WASM song song giẫm chân nhau

    const app = {
        storage,
        settingsStore,
        vaultManager,
        vcs,
        readPipeline,
        jobQueue,
        fetchImpl,
        getMessages,
        getChatMetadata,
        getCharacterInfo,
        getStContext: () => (jobQueue.stContextProvider ? jobQueue.stContextProvider() : null),
        persistMetadataPointer,
        workspace: null,
        topPill: null,
        extDrawer: null,
        sendStatusBar: null,
        async syncStatus() {
            const settings = settingsStore.get();
            const head = await vcs.getHeadCommit();
            const msgs = getMessages();
            const validFloors = totalFloors(msgs); // Kể cả tầng /hide: cách tính tầng thống nhất theo vị trí trong mảng chat
            const compiledThrough = Number(head?.compiledThrough ?? 0);
            const qState = jobQueue.getState();
            const hasApi = await settingsStore.hasConfiguredApi();
            const estTokens = readPipeline.lastInspection?.estimatedContextTokens || 0;
            const pageCount = vaultManager.mainVault ? vaultManager.mainVault.stats().page_count : 0;

            needsColdStart = !head && validFloors > 0;

            const backendShort = {
                tauritavern: 'TT',
                indexeddb: 'IDB',
                memory: 'MEM'
            }[storage.getBackendName()] || 'DB';

            app.topPill?.update({
                enabled: settings.enabled,
                showQrButton: settings.showQrButton,
                needsColdStart,
                validFloorCount: validFloors,
                compiledThrough,
                estimatedTokens: estTokens,
                pendingReviewCount: qState.pendingReviewCount,
                isRunning: qState.isRunning,
                hasApi,
                theme: settings.theme
            });

            app.extDrawer?.update({
                enabled: settings.enabled,
                showQrButton: settings.showQrButton,
                showSendStatusBar: settings.showSendStatusBar !== false,
                compiledThrough,
                validFloorCount: validFloors,
                pageCount,
                pendingReviewCount: qState.pendingReviewCount,
                needsColdStart,
                hasApi
            });

            app.sendStatusBar?.updateConfig({
                enabled: settings.enabled,
                showSendStatusBar: settings.showSendStatusBar !== false,
                theme: settings.theme
            });

            app.workspace?.setReviewCount(qState.pendingReviewCount);
            app.workspace?.setHeaderMeta(
                `${backendShort} · F${compiledThrough}/${validFloors}`
            );
            app.workspace?.applyTheme(settings.theme);
        },
        async handleChatChanged() {
            const myGen = ++chatBindGen;
            app.sendStatusBar?.reset();
            const msgs = getMessages();
            const validFloors = totalFloors(msgs); // Kể cả tầng /hide: cách tính tầng thống nhất theo vị trí trong mảng chat
            const charInfo = getCharacterInfo();
            const chatMetadata = getChatMetadata();
            const res = await vcs.bindChatContext({
                chatMetadata,
                validFloorCount: validFloors,
                autoInitThreshold: Number(settingsStore.get().runner.batchSize || 20),
                characterName: charInfo.characterName,
                characterDescription: charInfo.characterDescription,
                userName: charInfo.userName,
                persistMetadata: async (pointer) => {
                    if (myGen !== chatBindGen) return;
                    await persistMetadataPointer(pointer);
                }
            });
            if (myGen !== chatBindGen) {
                return { status: 'stale-superseded' };
            }
            needsColdStart = res.status === 'needs-cold-start';
            await app.syncStatus();
            if (myGen !== chatBindGen) {
                return { status: 'stale-superseded' };
            }
            app.workspace?.refreshActiveTab();
            return res;
        }
    };

    // 4. Gắn bàn làm việc <dialog> gốc và 6 tab chức năng lớn
    const workspace = new WorkspaceDialog({
        settingsStore,
        tabRenderers: {
            runner: createRunnerTab(app),
            wiki: createWikiEditorTab(app),
            api: createApiTab(app),
            prompts: createPromptsTab(app),
            injection: createInjectionTab(app),
            review: createReviewHistoryTab(app),
            agent: createAgentTab(app)
        }
    });
    app.workspace = workspace;

    const topPill = mountTopPill({
        container: pillContainer,
        settingsStore,
        onClick: () => workspace.open()
    });
    app.topPill = topPill;

    const extDrawer = mountExtensionDrawer({
        app,
        container: extDrawerContainer
    });
    app.extDrawer = extDrawer;

    const sendStatusBar = mountSendStatusBar({
        container: statusBarContainer,
        settingsStore
    });
    app.sendStatusBar = sendStatusBar;
    readPipeline.setStageListener((stage, detail) => {
        sendStatusBar.setStage(stage, detail);
    });

    // Phản hồi thay đổi của hàng đợi và kho phiên bản:
    // - sự kiện 'log' chỉ đi đường nối log cục bộ không reflow, tuyệt không dựng lại DOM cả trang (trị tận gốc thẻ trùng lặp khi song song, kẹt cuộn và log nhảy lên đầu)
    // - các thay đổi trạng thái khác được gộp chống rung rồi mới đồng bộ trạng thái và làm mới tab đang mở
    let refreshTimer = null;
    const scheduleUiRefresh = () => {
        if (refreshTimer) return;
        refreshTimer = setTimeout(() => {
            refreshTimer = null;
            app.syncStatus();
            if (workspace.dialog?.open && (workspace.activeTab === 'runner' || workspace.activeTab === 'review')) {
                workspace.refreshActiveTab();
            }
        }, 80);
    };
    jobQueue.subscribe((ev) => {
        if (ev?.type === 'log') {
            if (workspace.dialog?.open && workspace.activeTab === 'runner') {
                workspace.notifyTabLog(ev);
            }
            return;
        }
        scheduleUiRefresh();
    });
    vcs.subscribe(() => {
        app.syncStatus();
    });

    // 5. Đăng ký hook toàn cục generate_interceptor của SillyTavern và lệnh gạch chéo /wikicore (tương thích gọi trực tiếp từ trợ lý QR)
    globalThis.stWikiCoreGenerateInterceptor = async function stWikiCoreGenerateInterceptor(chat, contextSize, abort, type) {
        if (type !== 'quiet' && settingsStore.get().enabled) {
            sendStatusBar.start({ stage: 'starting' });
        }
        const res = await readPipeline.interceptGeneration(chat, contextSize, abort, type, getCtx());
        await app.syncStatus();
        return res;
    };

    const ctxForCmd = getCtx();
    try {
        if (ctxForCmd?.SlashCommandParser?.addCommandObject && ctxForCmd?.SlashCommand?.fromProps) {
            ctxForCmd.SlashCommandParser.addCommandObject(ctxForCmd.SlashCommand.fromProps({
                name: 'wikicore',
                callback: () => {
                    workspace.open();
                    return '';
                },
                helpString: 'Mở bàn làm việc ký ức dài hạn ST-WikiCore',
                returns: 'Mở hộp thoại bàn làm việc'
            }));
        } else if (typeof ctxForCmd?.registerSlashCommand === 'function') {
            ctxForCmd.registerSlashCommand('wikicore', () => {
                workspace.open();
                return '';
            }, [], 'Mở bàn làm việc ký ức dài hạn ST-WikiCore', true, true);
        }
    } catch (err) {
        console.warn('[ST-WikiCore] Bỏ qua đăng ký lệnh gạch chéo /wikicore:', err);
    }

    // Nếu người dùng bật lối vào QR và Tavern đã nạp quickReplyApi, lần đầu tự động âm thầm đăng ký bổ sung mục QR gốc (tương thích menu làm đẹp của trợ lý QR)
    if (settingsStore.get().showQrButton !== false) {
        setTimeout(() => {
            try { registerNativeQuickReply(); } catch { /* ignore */ }
        }, 1200);
    }

    // 6. Gắn ngữ cảnh chat hiện tại và bus sự kiện của Tavern
    await app.handleChatChanged();

    const ctx = getCtx();
    if (ctx?.eventSource && ctx?.eventTypes) {
        const es = ctx.eventSource;
        const et = ctx.eventTypes;
        const onChatChange = () => app.handleChatChanged().catch((e) => console.error('[ST-WikiCore] CHAT_CHANGED err:', e));
        const onMsgMutate = () => {
            app.syncStatus();
            jobQueue.checkAutoTrigger(getMessages()).catch((e) => console.error('[ST-WikiCore] auto trigger err:', e));
        };
        const onGenStart = (type, _options, dryRun) => {
            if (dryRun || type === 'quiet') return;
            sendStatusBar.start({ stage: 'starting' });
        };
        const onStreamToken = () => {
            if (sendStatusBar.getState().active) {
                sendStatusBar.setStage('streaming');
            }
        };
        const onGenEnded = () => {
            sendStatusBar.finish('done');
        };
        const onGenStopped = () => {
            sendStatusBar.finish('stopped');
        };
        const onMsgReceived = () => {
            sendStatusBar.finish('done');
            onMsgMutate();
        };

        const onMsgDeleted = async () => {
            try {
                const head = await vcs.getHeadCommit();
                const compiledThrough = Number(head?.compiledThrough ?? 0);
                const msgs = getMessages();
                const shift = detectFloorShift(msgs, head?.boundaryAnchor, compiledThrough);
                if (shift.shifted) {
                    const hint = `Phát hiện có thể đã xóa tầng cũ đã biên soạn (${shift.reason}), nên biên soạn lại khoảng bị ảnh hưởng ở "Tổng quan & Điều phối" hoặc vào Cỗ máy thời gian để khôi phục.`;
                    jobQueue._pushLog(`⚠ ${hint}`);
                    showToast(hint, 'warn');
                }
            } catch { /* ignore */ }
            onMsgMutate();
        };

        if (et.CHAT_CHANGED) es.on(et.CHAT_CHANGED, onChatChange);
        if (et.GENERATION_STARTED) es.on(et.GENERATION_STARTED, onGenStart);
        if (et.STREAM_TOKEN_RECEIVED) es.on(et.STREAM_TOKEN_RECEIVED, onStreamToken);
        if (et.GENERATION_ENDED) es.on(et.GENERATION_ENDED, onGenEnded);
        if (et.GENERATION_STOPPED) es.on(et.GENERATION_STOPPED, onGenStopped);
        if (et.MESSAGE_RECEIVED) es.on(et.MESSAGE_RECEIVED, onMsgReceived);
        if (et.MESSAGE_EDITED) es.on(et.MESSAGE_EDITED, onMsgMutate);
        if (et.MESSAGE_DELETED) es.on(et.MESSAGE_DELETED, onMsgDeleted);
        if (et.MESSAGE_SWIPED) es.on(et.MESSAGE_SWIPED, onMsgMutate);
    }

    // Chốt chặn: nếu người dùng bấm nút dừng sinh của Tavern mà host không phát GENERATION_STOPPED, bảo đảm đồng hồ bấm giờ dừng kịp thời
    if (typeof document !== 'undefined') {
        document.addEventListener('click', (e) => {
            const stopBtn = e.target?.closest?.('#mes_stop');
            if (stopBtn && sendStatusBar.getState().active) {
                sendStatusBar.finish('stopped');
            }
        }, true);
    }

    globalThis.__ST_WIKICORE_APP__ = app;
    return app;
}

// Tự gắn trong môi trường SillyTavern / TauriTavern thật (trang sandbox có thể tiếp quản khởi động bằng window.__ST_WIKICORE_MANUAL_BOOT__ = true)
if (typeof window !== 'undefined' && !window.__ST_WIKICORE_MANUAL_BOOT__) {
    const start = () => {
        bootstrapWikiCoreApp().catch((err) => {
            console.error('[ST-WikiCore] Khởi tạo thất bại (đã hạ cấp an toàn, không ảnh hưởng chương trình chính):', err);
        });
    };
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', start, { once: true });
    } else {
        start();
    }
}
