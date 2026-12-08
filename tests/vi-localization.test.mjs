// Kiểm thử bản Việt hóa: changeset tiếng Việt chạy qua merger -> lint -> WASM BM25 -> chọn sự thật -> render tiêm.
// Chạy: node tests/vi-localization.test.mjs
import assert from 'node:assert/strict';
import { createDefaultSettings } from '../src/config/defaults.js';
import { chatCompletion } from '../src/write-path/api-client.js';
import { VaultManager } from '../src/engine/vault-manager.js';
import { createStorageAdapter } from '../src/storage/adapter.js';
import { MiniVCS } from '../src/storage/mini-vcs.js';
import { parsePageMarkdown, parseSectionBullets } from '../src/engine/markdown-ast.js';
import { mergeChangeset, canonicalStateField, isGenericMobEntityName } from '../src/write-path/merger.js';
import { runRpLint, buildLinkResolver, resolveLinkTarget } from '../src/write-path/rp-lint.js';
import {
    selectFactsForInjection,
    renderPageForInjection,
    isRetrospectiveQuery,
    estimateTokens,
    parseActiveCastFromState
} from '../src/read-path/view-renderer.js';

const section = (md, heading) => {
    const sec = parsePageMarkdown(md).sections.find((s) => s.heading === heading);
    return sec ? parseSectionBullets(sec.content) : null;
};

async function run() {
    console.log('[VI] Bắt đầu kiểm thử bản Việt hóa...');
    const settings = createDefaultSettings();

    // 1. Chuẩn hóa slot set_state và lọc người qua đường
    for (const [input, want] of [
        ['Trạng thái', 'Trạng thái'], ['Thể trạng', 'Thể trạng'], ['Vị trí', 'Vị trí'], ['Mục tiêu', 'Mục tiêu'], ['Tiến độ', 'Tiến độ'],
        ['sức khỏe', 'Thể trạng'], ['Địa điểm', 'Vị trí'], ['kế hoạch', 'Mục tiêu'], ['status', 'Trạng thái'],
        ['tình hình chiến đấu hiện nay của hắn', 'Trạng thái'], ['Linh lực', 'Linh lực']
    ]) {
        assert.equal(canonicalStateField(input), want, `canonicalStateField(${input})`);
    }
    for (const n of ['Bảo vệ', 'hai bảo vệ', 'Người qua đường', 'Mèo đen', 'cô gái tóc đen', 'Bạn học lớp 4A']) {
        assert.equal(isGenericMobEntityName(n), true, `"${n}" phải bị coi là người qua đường`);
    }
    for (const n of ['Lâm Tuyết', 'Triệu Thiết Trụ', 'Bảo Ngọc']) {
        assert.equal(isGenericMobEntityName(n), false, `"${n}" là tên riêng, không được lọc`);
    }

    // 2. Merger với changeset tiếng Việt
    const changeset = {
        batch_id: 'F0001-F0020',
        story_time: { start: 'Thiên Lịch năm ba, mùa thu · giờ Tuất', end: 'canh ba' },
        locations: ['Tàng Kinh Các'],
        episode_summary: 'Lâm Tuyết trao nửa mảnh ngọc bội Tàn Nguyệt cho Nhân vật chính ở Tàng Kinh Các và hai người bí mật kết minh.',
        active_cast: ['Nhân vật chính', 'Lâm Tuyết'],
        events: [
            { floor: 4, reality: 'fact', actors: ['Lâm Tuyết', 'Nhân vật chính'], witnesses: ['Lâm Tuyết', 'Nhân vật chính'], summary: 'Lâm Tuyết trao nửa mảnh [[ngọc bội Tàn Nguyệt]] và kết minh với Nhân vật chính', importance: 5 },
            { floor: 7, reality: 'dream', actors: ['Nhân vật chính'], witnesses: ['Nhân vật chính'], summary: 'Mơ thấy Thanh Vân Phong sụp đổ dưới huyết nguyệt', importance: 3 },
            { floor: 9, reality: 'fact', actors: ['Lâm Tuyết'], witnesses: ['Lâm Tuyết'], summary: 'Lâm Tuyết luyện kiếm một mình ở hậu sơn', importance: 2 }
        ],
        entity_ops: [
            { entity: 'Lâm Tuyết', category: 'character', op: 'set_state', field: 'Vị trí', value: 'tầng hai [[Tàng Kinh Các]]', floor: 8 },
            { entity: 'Lâm Tuyết', category: 'character', op: 'set_state', field: 'địa điểm', value: 'hậu sơn', floor: 9 },
            { entity: 'Lâm Tuyết', category: 'character', op: 'set_relation', target: 'Nhân vật chính', value: 'Đồng minh bí mật', floor: 4 },
            { entity: 'Lâm Tuyết', category: 'character', op: 'add_hearsay', from: 'Đệ tử tuần sơn', value: 'Nghe nói Tàng Kinh Các nửa đêm có tiếng động lạ', floor: 10 }
        ],
        new_entities: [
            { name: 'ngọc bội Tàn Nguyệt', category: 'item', aliases: ['nửa mảnh ngọc tàn'], summary: 'Tín vật khắc ám văn huyết nguyệt', first_floor: 4 },
            { name: 'Người qua đường', category: 'character', aliases: [], summary: 'phải bị danh sách đen chặn', first_floor: 5 },
            { name: 'hai bảo vệ', category: 'character', aliases: [], summary: 'nhóm vô danh', first_floor: 6 }
        ],
        foreshadowing_ops: [{ op: 'open', id: 'fs-001', text: 'Lai lịch ám văn huyết nguyệt trên ngọc bội', floor: 4 }],
        conflicts: []
    };
    // Khởi tạo kho thật (mẫu trang _meta tiếng Việt) rồi mới merge
    const storage = await createStorageAdapter({ forceMemory: true });
    const vmInit = new VaultManager();
    await vmInit.init();
    const vcs = new MiniVCS(storage, vmInit);
    await vcs.initializeNewVault({ characterName: 'Lâm Tuyết', characterDescription: 'Kiếm tu ngoại môn Thanh Vân Tông.', userName: 'Nhân vật chính' });
    const initFiles = await vcs.getActiveFiles();
    for (const p of ['wiki/_meta/state.md', 'wiki/_meta/timeline.md', 'wiki/_meta/foreshadowing.md', 'wiki/_meta/canon.md']) {
        assert.ok(initFiles[p], `Kho mới phải có ${p}`);
        assert.ok(!/[\u4e00-\u9fff]/.test(initFiles[p]), `${p} không được còn chữ Hán`);
    }
    const merged = await mergeChangeset({
        currentFiles: initFiles,
        changeset,
        rawRelPath: 'raw/chats/f0001-0020.md',
        rawMarkdown: '# nguyên văn',
        floorRange: [1, 20],
        settings
    });
    const files = merged.nextFiles;
    const lxPath = Object.keys(files).find((p) => p.startsWith('wiki/characters/') && p.includes('Lâm'));
    assert.ok(lxPath, 'Phải tạo trang nhân vật Lâm Tuyết');
    const lx = files[lxPath];
    for (const h of ['Trạng thái hiện tại', 'Thiết lập cốt lõi', 'Quan hệ nhân vật', 'Sự thật đã biết', 'Ranh giới nhận thức', 'Bí mật', 'Ghi chép phi sự thật']) {
        assert.ok(section(lx, h) !== null, `Trang nhân vật phải có mục "${h}"`);
    }
    const state = section(lx, 'Trạng thái hiện tại');
    assert.equal(state.filter((l) => l.startsWith('Vị trí: ')).length, 1, '"Vị trí" và "địa điểm" phải gộp về cùng một dòng');
    assert.ok(state.some((l) => l.startsWith('Vị trí: hậu sơn (F9)')), 'Dòng vị trí phải được giá trị mới nhất ghi đè');
    assert.ok(section(lx, 'Quan hệ nhân vật').some((l) => l.startsWith('[[Nhân vật chính]]: ') && l.includes('Đồng minh bí mật')), 'Quan hệ phải theo định dạng [[X]]: ...');
    assert.ok(section(lx, 'Ranh giới nhận thức').some((l) => l.includes('[thuật lại từ: Đệ tử tuần sơn]')), 'Tin đồn phải vào Ranh giới nhận thức kèm nguồn');
    assert.ok(section(lx, 'Sự thật đã biết').some((l) => l.includes('ngọc bội Tàn Nguyệt')), 'Nhân chứng phải ghi nhận sự thật');
    const heroPath = Object.keys(files).find((p) => p.startsWith('wiki/characters/') && p.includes('chính'));
    assert.ok(section(files[heroPath], 'Ghi chép phi sự thật').some((l) => l.includes('[dream]')), 'Giấc mơ phải tách vào Ghi chép phi sự thật');
    assert.ok(!section(files[heroPath], 'Sự thật đã biết').some((l) => l.includes('sụp đổ')), 'Giấc mơ không được lẫn vào sự thật');
    assert.ok(!Object.keys(files).some((p) => /Người-qua-đường|hai-bảo-vệ/i.test(p)), 'Không được tạo trang cho người qua đường');
    const stateMeta = files['wiki/_meta/state.md'];
    assert.ok(stateMeta, 'Phải có trang _meta/state.md');
    const cast = parseActiveCastFromState(stateMeta).map((c) => c.name);
    assert.ok(cast.includes('Lâm Tuyết') && cast.includes('Nhân vật chính'), 'Phải đọc được danh sách nhân vật có mặt từ trang state tiếng Việt');

    // 3. Lint + phân giải liên kết kiểu tiếng Việt
    const lint = runRpLint({ currentFiles: {}, nextFiles: files, changeset, maxValidFloor: 20 });
    assert.ok(!lint.issues.some((i) => i.severity === 'ERROR'), `Changeset sạch không được có lỗi ERROR: ${JSON.stringify(lint.issues.filter((i) => i.severity === 'ERROR'))}`);
    const resolver = buildLinkResolver(files, []);
    assert.equal(resolveLinkTarget('Tiểu Tuyết', resolver), 'Lâm Tuyết');
    assert.equal(resolveLinkTarget('Tuyết', resolver), 'Lâm Tuyết');
    assert.equal(resolveLinkTarget('uyết', resolver), null, 'Không được khớp nửa âm tiết');

    // 4. WASM BM25 tìm được trang theo từ khóa tiếng Việt (kể cả chữ thường)
    const vm = new VaultManager();
    await vm.init();
    vm.loadFilesIntoVault(vm.mainVault, files);
    const hits = vm.mainVault.search('ngọc bội tàn nguyệt', 5);
    const hitText = JSON.stringify(hits);
    assert.ok(/Tàn Nguyệt|t%C3%A0n|tàn-nguyệt|ngọc/i.test(hitText), `BM25 phải trả về trang ngọc bội: ${hitText.slice(0, 300)}`);

    // 5. Chọn sự thật theo chủ đề + nhận diện câu hỏi hồi cố
    const facts = section(lx, 'Sự thật đã biết').concat([
        '[F11] Lâm Tuyết uống trà một mình', '[F12] Lâm Tuyết đọc sách ở thư phòng', '[F13] Thanh Vân Phong có mưa thu'
    ]);
    const picked = selectFactsForInjection(facts, { maxFacts: 3, userQuery: 'Ngọc bội Tàn Nguyệt giờ ở đâu rồi?', selfNames: ['Lâm Tuyết'] });
    assert.ok(picked.some((f) => f.includes('ngọc bội Tàn Nguyệt')), `Phải chọn được sự thật về ngọc bội: ${picked.join(' | ')}`);
    assert.equal(isRetrospectiveQuery('Lâm Tuyết đã hứa với ta mấy lần rồi?'), true);
    assert.equal(isRetrospectiveQuery('Cô ấy còn nhớ chuyện ở dược viên không?'), true);
    assert.equal(isRetrospectiveQuery('Hôm nay trời đẹp quá'), false);
    assert.ok(estimateTokens('Lâm Tuyết trao ngọc bội') > estimateTokens('Lam Tuyet trao ngoc boi'), 'Chữ có dấu phải được ước lượng tốn token hơn');

    // 6. Render tiêm: nhãn tiếng Việt, chế độ POV bóc mục bí mật
    const withSecret = lx.replace('## Bí mật', '## Bí mật\n- Âm thầm giữ mật lệnh Huyết Nguyệt Giáo');
    const gm = renderPageForInjection(withSecret, { secretMode: 'gm', userQuery: 'ngọc bội' });
    const pov = renderPageForInjection(withSecret, { secretMode: 'pov', userQuery: 'ngọc bội' });
    assert.ok(gm.includes('mật lệnh Huyết Nguyệt Giáo') && gm.includes('[Cơ mật tầng tự sự'), 'GM phải giữ bí mật kèm cảnh báo');
    assert.ok(!pov.includes('mật lệnh Huyết Nguyệt Giáo'), 'POV phải bóc bí mật');


    // Mặc định token cho tiếng Việt + tự hạ max_tokens khi gateway từ chối
    const defs = createDefaultSettings();
    assert.equal(defs.api.profiles[0].maxTokens, 65536, 'Max Tokens mặc định 65536');
    assert.equal(defs.injection.historyCap, 64000, 'historyCap mặc định 64000');
    const seen = [];
    const fakeFetch = async (url, init) => {
        const body = JSON.parse(init.body);
        seen.push(body.max_tokens);
        if (body.max_tokens > 16384) {
            return new Response(JSON.stringify({ error: { message: 'max_tokens must be less than or equal to 16384' } }), { status: 400 });
        }
        return new Response(JSON.stringify({ choices: [{ message: { content: '{\"ok\":true}' }, finish_reason: 'stop' }] }), { status: 200 });
    };
    const out = await chatCompletion({ profile: { ...defs.api.profiles[0], baseUrl: 'http://x.test/v1', model: 'm', retries: 0 }, messages: [{ role: 'user', content: 'x' }], fetchImpl: fakeFetch });
    assert.equal(out, '{\"ok\":true}');
    assert.deepEqual(seen, [65536, 16384], 'Phải hạ đúng về giới hạn 16384 trong thông báo lỗi, không tính vào số lần thử lại');

    console.log('[VI] ALL VIETNAMESE LOCALIZATION TESTS PASSED ✓');
}

run().catch((err) => {
    console.error('[VI] TEST FAILED:', err);
    process.exit(1);
});
