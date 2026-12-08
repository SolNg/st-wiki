// Định nghĩa tầng (thống nhất toàn plugin, cấm đếm bằng !is_system nữa):
// Số tầng = vị trí của tin nhắn trong mảng chat của Tavern (1-based, khớp với mesid + 1 của Tavern).
//
// Vì sao không được lọc bằng is_system:
// Cách cài đặt /hide của Tavern (hideChatMessageRange trong chats.js) chỉ đặt
// is_system của tin đích thành true, bản thân tin (name / is_user / mes) vẫn được giữ đầy đủ trong
// mảng chat và file chat. Thứ bị ẩn là "hội thoại bình thường", không phải tin hệ thống.
// Đếm bằng !is_system sẽ làm rơi mất mọi tầng ẩn, và compiledThrough (đơn vị đếm)
// lệch với chỉ số lát cắt (đơn vị vị trí mảng), lô càng chạy càng lệch.
//
// Thứ thực sự cần loại trừ chỉ gồm:
// - Tin rỗng (mes/content rỗng)
// - Tin chú thích của Tavern (/comment, extra.type === 'comment', không thuộc cốt truyện)
// Lời dẫn chuyện (/sys, extra.type === 'narrator') là nội dung cốt truyện, vẫn biên soạn.

export function isCompilableMessage(msg) {
    if (!msg || typeof msg !== 'object') return false;
    const body = String(msg.mes ?? msg.content ?? '').trim();
    if (!body) return false;
    if (msg.extra && msg.extra.type === 'comment') return false;
    return true;
}

// Tổng số tầng (tính theo vị trí mảng, compiledThrough và khoảng lô đều dùng cách tính này)
export function totalFloors(messages) {
    return Array.isArray(messages) ? messages.length : 0;
}

// Số tầng có thể biên soạn (chỉ dùng để hiển thị/thống kê quét trước, không tham gia tính compiledThrough)
export function countCompilableFloors(messages) {
    if (!Array.isArray(messages)) return 0;
    return messages.filter(isCompilableMessage).length;
}

// Tính các khoảng chỉ số 0-based liên tục cần tự động ẩn (/hide):
// - Chỉ ẩn phần đã nhập kho nằm ngoài vùng đệm overlap gần nhất (hideThrough = min(compiledThrough, total) - overlap),
// - Tự bỏ qua tầng đã ẩn (is_system === true), gộp thành các đoạn liên tục gọn gàng để tránh thao tác lặp.
export function computeAutoHideRanges(messages, { compiledThrough = 0, overlap = 4 } = {}) {
    const msgs = Array.isArray(messages) ? messages : [];
    const safeOverlap = Math.max(0, Number(overlap) || 0);
    const maxCompiled = Math.min(msgs.length, Math.max(0, Number(compiledThrough) || 0));
    const hideThroughFloor = Math.max(0, Math.min(maxCompiled - safeOverlap, msgs.length - safeOverlap));

    const ranges = [];
    let hiddenCount = 0;
    let segStart = -1;

    for (let i = 0; i < hideThroughFloor; i++) {
        const msg = msgs[i];
        const needsHide = Boolean(msg && typeof msg === 'object' && !msg.is_system);
        if (needsHide) {
            if (segStart < 0) segStart = i;
            hiddenCount += 1;
        } else if (segStart >= 0) {
            ranges.push({ startIdx: segStart, endIdx: i - 1, startFloor: segStart + 1, endFloor: i });
            segStart = -1;
        }
    }
    if (segStart >= 0) {
        ranges.push({
            startIdx: segStart,
            endIdx: hideThroughFloor - 1,
            startFloor: segStart + 1,
            endFloor: hideThroughFloor
        });
    }

    return {
        hideThroughFloor,
        hiddenCount,
        ranges
    };
}

export function formatAutoHideRanges(ranges = []) {
    return (ranges || [])
        .map((r) => (r.startIdx === r.endIdx ? `#${r.startIdx}` : `#${r.startIdx}–#${r.endIdx}`))
        .join(', ');
}

// Gộp các khoảng 0-based chồng lấn hoặc nối đầu-cuối [{ startIdx, endIdx }]
export function mergeIndexRanges(ranges = []) {
    const normalized = (ranges || [])
        .map((r) => {
            const s = Math.max(0, Math.floor(Number(r?.startIdx ?? r?.[0] ?? -1)));
            const e = Math.max(s, Math.floor(Number(r?.endIdx ?? r?.[1] ?? s)));
            return s >= 0 ? { startIdx: s, endIdx: e, startFloor: s + 1, endFloor: e + 1 } : null;
        })
        .filter(Boolean)
        .sort((a, b) => (a.startIdx - b.startIdx) || (a.endIdx - b.endIdx));

    const out = [];
    for (const cur of normalized) {
        const last = out[out.length - 1];
        if (!last || cur.startIdx > last.endIdx + 1) {
            out.push({ ...cur });
        } else if (cur.endIdx > last.endIdx) {
            last.endIdx = cur.endIdx;
            last.endFloor = last.endIdx + 1;
        }
    }
    return out;
}

// Lấy các khoảng chênh lệch >= keepHiddenBeforeIdx (khi khôi phục về phiên bản sớm hơn, chỉ bỏ ẩn đoạn bị ẩn dư, không động tới tầng vẫn còn được biên soạn trước phiên bản mới, càng không động tới tầng người dùng tự /hide)
export function extractRangesFrom(ranges = [], keepHiddenBeforeIdx = 0) {
    const minIdx = Math.max(0, Math.floor(Number(keepHiddenBeforeIdx) || 0));
    const merged = mergeIndexRanges(ranges);
    const out = [];
    for (const r of merged) {
        if (r.endIdx < minIdx) continue;
        const s = Math.max(r.startIdx, minIdx);
        out.push({ startIdx: s, endIdx: r.endIdx, startFloor: s + 1, endFloor: r.endIdx + 1 });
    }
    return out;
}

// Phép trừ khoảng chính xác: trừ removeRanges khỏi sourceRanges (dùng để trừ sổ ẩn sau khi khôi phục một phần tầng, tránh sau này khôi phục nhầm cùng đoạn tầng mà người dùng tự /hide)
export function subtractIndexRanges(sourceRanges = [], removeRanges = []) {
    const src = mergeIndexRanges(sourceRanges);
    const rem = mergeIndexRanges(removeRanges);
    if (!src.length || !rem.length) return src;
    const out = [];
    for (const s of src) {
        let curStart = s.startIdx;
        const curEnd = s.endIdx;
        for (const r of rem) {
            if (r.endIdx < curStart) continue;
            if (r.startIdx > curEnd) break;
            if (r.startIdx > curStart) {
                const leftEnd = r.startIdx - 1;
                out.push({ startIdx: curStart, endIdx: leftEnd, startFloor: curStart + 1, endFloor: leftEnd + 1 });
            }
            curStart = Math.max(curStart, r.endIdx + 1);
            if (curStart > curEnd) break;
        }
        if (curStart <= curEnd) {
            out.push({ startIdx: curStart, endIdx: curEnd, startFloor: curStart + 1, endFloor: curEnd + 1 });
        }
    }
    return mergeIndexRanges(out);
}

// Dấu vân tay mỏ neo tầng biên: sinh chữ ký nhẹ ổn định cho messages[compiledThrough - 1] (không phụ thuộc tham số sự kiện của host, phát hiện chính xác việc xóa tầng cũ ở giữa làm chỉ số lệch toàn bộ)
function fnv1aHex(str) {
    let h = 0x811c9dc5;
    const s = String(str || '');
    for (let i = 0; i < s.length; i++) {
        h ^= s.charCodeAt(i);
        h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h.toString(16).padStart(8, '0');
}

export function computeFloorBoundaryAnchor(messages, compiledThrough = 0) {
    const floor = Math.floor(Number(compiledThrough) || 0);
    if (!Array.isArray(messages) || floor <= 0 || floor > messages.length) return null;
    const msg = messages[floor - 1];
    if (!msg || typeof msg !== 'object') return null;
    const name = String(msg.name || '').trim();
    const sendDate = String(msg.send_date ?? '').trim();
    const headText = String(msg.mes ?? msg.content ?? '').replace(/\s+/g, ' ').trim().slice(0, 80);
    const sig = fnv1aHex(`${name}|${sendDate}|${headText}`);
    return { floor, sig };
}

export function detectFloorShift(messages, boundaryAnchor, compiledThrough = 0) {
    const msgs = Array.isArray(messages) ? messages : [];
    const expectedFloor = Math.max(
        Math.floor(Number(boundaryAnchor?.floor) || 0),
        Math.floor(Number(compiledThrough) || 0)
    );
    if (expectedFloor <= 0) {
        return { shifted: false, expectedFloor: 0, currentTotal: msgs.length, reason: '' };
    }
    if (msgs.length < expectedFloor) {
        return {
            shifted: true,
            expectedFloor,
            currentTotal: msgs.length,
            reason: `Hiện chỉ còn ${msgs.length} tầng, ít hơn tiến độ đã biên soạn F${expectedFloor}`
        };
    }
    if (boundaryAnchor?.floor > 0 && boundaryAnchor?.sig) {
        const currentAnchor = computeFloorBoundaryAnchor(msgs, boundaryAnchor.floor);
        if (!currentAnchor || currentAnchor.sig !== boundaryAnchor.sig) {
            return {
                shifted: true,
                expectedFloor: boundaryAnchor.floor,
                currentTotal: msgs.length,
                reason: `Dấu vân tay nội dung của tầng F${boundaryAnchor.floor} đã thay đổi (có thể đã xóa tầng cũ ở giữa khiến số tầng bị lệch toàn bộ)`
            };
        }
    }
    return { shifted: false, expectedFloor, currentTotal: msgs.length, reason: '' };
}

// Bỏ ẩn khoảng chỉ định trên host Tavern (chỉ nhắm vào tầng hiện vẫn đang is_system === true, tuyệt không đụng nhầm tầng chưa ẩn)
export async function applyUnhideRangesInHost(stContext, rawRanges = []) {
    if (!stContext || !Array.isArray(stContext.chat) || stContext.chat.length === 0) {
        return { ok: false, unhiddenCount: 0, ranges: [], method: 'no-context' };
    }

    const merged = mergeIndexRanges(rawRanges);
    const actualRanges = [];
    let unhiddenCount = 0;

    for (const r of merged) {
        const maxEnd = Math.min(stContext.chat.length - 1, r.endIdx);
        let segStart = -1;
        for (let i = r.startIdx; i <= maxEnd; i++) {
            const msg = stContext.chat[i];
            if (msg && typeof msg === 'object' && msg.is_system) {
                if (segStart < 0) segStart = i;
                unhiddenCount += 1;
            } else if (segStart >= 0) {
                actualRanges.push({ startIdx: segStart, endIdx: i - 1, startFloor: segStart + 1, endFloor: i });
                segStart = -1;
            }
        }
        if (segStart >= 0) {
            actualRanges.push({ startIdx: segStart, endIdx: maxEnd, startFloor: segStart + 1, endFloor: maxEnd + 1 });
        }
    }

    if (unhiddenCount === 0) {
        return { ok: true, unhiddenCount: 0, ranges: [], method: 'noop' };
    }

    let method = 'direct-is-system';
    let appliedByHostApi = false;

    if (typeof stContext.hideChatMessageRange === 'function') {
        try {
            for (const r of actualRanges) {
                await stContext.hideChatMessageRange(r.startIdx, r.endIdx, true);
            }
            method = 'hideChatMessageRange';
            appliedByHostApi = true;
        } catch (err) {
            console.warn('[ST-WikiCore] hideChatMessageRange(unhide) thất bại, lùi về đường hạ cấp:', err);
        }
    }

    if (!appliedByHostApi && (typeof stContext.executeSlashCommandsWithOptions === 'function' || typeof stContext.executeSlashCommands === 'function')) {
        try {
            for (const r of actualRanges) {
                const arg = r.startIdx === r.endIdx ? `${r.startIdx}` : `${r.startIdx}-${r.endIdx}`;
                if (typeof stContext.executeSlashCommandsWithOptions === 'function') {
                    await stContext.executeSlashCommandsWithOptions(`/unhide ${arg}`, { showOutput: false });
                } else {
                    await stContext.executeSlashCommands(`/unhide ${arg}`);
                }
            }
            const allCleared = actualRanges.every((r) => {
                for (let i = r.startIdx; i <= r.endIdx; i++) {
                    if (stContext.chat[i]?.is_system) return false;
                }
                return true;
            });
            if (allCleared) {
                method = 'slash-unhide';
                appliedByHostApi = true;
            }
        } catch (err) {
            console.warn('[ST-WikiCore] Lệnh /unhide thất bại, lùi về khôi phục trực tiếp:', err);
        }
    }

    if (!appliedByHostApi) {
        for (const r of actualRanges) {
            for (let i = r.startIdx; i <= r.endIdx; i++) {
                const msg = stContext.chat[i];
                if (msg && typeof msg === 'object') {
                    msg.is_system = false;
                }
                if (typeof document !== 'undefined') {
                    const mesEl = document.querySelector(`.mes[mesid="${i}"]`);
                    if (mesEl) mesEl.setAttribute('is_system', 'false');
                }
            }
        }
        try {
            if (typeof stContext.saveChat === 'function') {
                await stContext.saveChat();
            } else if (typeof stContext.saveChatConditional === 'function') {
                await stContext.saveChatConditional();
            }
        } catch (err) {
            console.warn('[ST-WikiCore] saveChat thất bại sau khi bỏ ẩn:', err);
        }
    }

    return {
        ok: true,
        unhiddenCount,
        ranges: actualRanges,
        method
    };
}

// Đặt các tầng đã tóm tắt sang trạng thái ẩn trên host Tavern (tương thích hideChatMessageRange gốc của ST / lệnh /hide / sửa thẳng is_system + saveChat)
export async function applyAutoHideInHost(stContext, { compiledThrough = 0, overlap = 4 } = {}) {
    if (!stContext || !Array.isArray(stContext.chat) || stContext.chat.length === 0) {
        return { ok: false, hiddenCount: 0, ranges: [], hideThroughFloor: 0, method: 'no-context' };
    }

    const plan = computeAutoHideRanges(stContext.chat, { compiledThrough, overlap });
    if (plan.hiddenCount === 0) {
        return { ok: true, ...plan, method: 'noop' };
    }

    let method = 'direct';
    let appliedByHostApi = false;

    // 1. Ưu tiên gọi hideChatMessageRange(start, end, unhide=false) chính thức của SillyTavern
    if (typeof stContext.hideChatMessageRange === 'function') {
        try {
            for (const r of plan.ranges) {
                await stContext.hideChatMessageRange(r.startIdx, r.endIdx, false);
            }
            method = 'hideChatMessageRange';
            appliedByHostApi = true;
        } catch (err) {
            console.warn('[ST-WikiCore] Gọi hideChatMessageRange thất bại, lùi về đường hạ cấp:', err);
        }
    }

    // 2. Kế đến thử chạy qua lệnh gạch chéo /hide start-end của Tavern (một số phiên bản hoặc TauriTavern chỉ mở điểm vào là lệnh)
    if (!appliedByHostApi && (typeof stContext.executeSlashCommandsWithOptions === 'function' || typeof stContext.executeSlashCommands === 'function')) {
        try {
            for (const r of plan.ranges) {
                const arg = r.startIdx === r.endIdx ? `${r.startIdx}` : `${r.startIdx}-${r.endIdx}`;
                if (typeof stContext.executeSlashCommandsWithOptions === 'function') {
                    await stContext.executeSlashCommandsWithOptions(`/hide ${arg}`, { showOutput: false });
                } else {
                    await stContext.executeSlashCommands(`/hide ${arg}`);
                }
            }
            // Kiểm tra chat của host có thật sự đã được đánh dấu is_system chưa
            const allMarked = plan.ranges.every((r) => {
                for (let i = r.startIdx; i <= r.endIdx; i++) {
                    if (!stContext.chat[i]?.is_system) return false;
                }
                return true;
            });
            if (allMarked) {
                method = 'slash-hide';
                appliedByHostApi = true;
            }
        } catch (err) {
            console.warn('[ST-WikiCore] Lệnh gạch chéo /hide thất bại, lùi về đánh dấu trực tiếp:', err);
        }
    }

    // 3. Chốt chặn cuối: sửa thẳng chat[i].is_system = true, đồng bộ thuộc tính DOM và gọi saveChat ghi xuống đĩa
    if (!appliedByHostApi) {
        for (const r of plan.ranges) {
            for (let i = r.startIdx; i <= r.endIdx; i++) {
                const msg = stContext.chat[i];
                if (msg && typeof msg === 'object') {
                    msg.is_system = true;
                }
                if (typeof document !== 'undefined') {
                    const mesEl = document.querySelector(`.mes[mesid="${i}"]`);
                    if (mesEl) mesEl.setAttribute('is_system', 'true');
                }
            }
        }
        try {
            if (typeof stContext.saveChat === 'function') {
                await stContext.saveChat();
            } else if (typeof stContext.saveChatConditional === 'function') {
                await stContext.saveChatConditional();
            }
        } catch (err) {
            console.warn('[ST-WikiCore] saveChat thất bại sau khi tự động ẩn:', err);
        }
        method = 'direct-is-system';
    }

    return {
        ok: true,
        ...plan,
        method
    };
}
