// Client API tương thích OpenAI: kết nối trực tiếp, kéo /models, kiểm tra kết nối, tái dùng proxy/Profile của Tavern, timeout có thử lại và Embedding tùy chọn

export function normalizeBaseUrl(rawUrl) {
    let url = String(rawUrl || '').trim();
    if (!url) return '';
    url = url.replace(/\/+$/, '');
    // Nếu người dùng điền endpoint đầy đủ (vd. .../chat/completions hoặc .../models), tự bóc đường dẫn ở đuôi
    url = url.replace(/\/(chat\/completions|models|embeddings)$/i, '');
    // Nếu đường dẫn không có đoạn số phiên bản (vd. /v1 /v2 /v3 /openai/v1), mặc định bổ sung /v1
    try {
        const parsed = new URL(url);
        const path = parsed.pathname.replace(/\/+$/, '');
        if (!path || path === '') {
            return `${url}/v1`;
        }
        return url;
    } catch {
        return url;
    }
}

function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
}

async function fetchWithTimeout(fetchImpl, url, init, timeoutMs = 60000, externalSignal = null) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error(`Yêu cầu quá thời gian (${timeoutMs}ms)`)), timeoutMs);
    const onExternalAbort = () => controller.abort(externalSignal.reason || new Error('Đã hủy'));
    if (externalSignal) {
        if (externalSignal.aborted) {
            clearTimeout(timer);
            throw new Error('Tác vụ đã bị hủy');
        }
        externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
    try {
        return await fetchImpl(url, { ...init, signal: controller.signal });
    } finally {
        clearTimeout(timer);
        if (externalSignal) externalSignal.removeEventListener('abort', onExternalAbort);
    }
}

async function dispatchHttp({ url, method = 'GET', headers = {}, body = undefined, useStProxy = false, timeoutMs = 60000, fetchImpl = globalThis.fetch, signal = null }) {
    if (typeof fetchImpl !== 'function') {
        throw new Error('Môi trường hiện tại thiếu cài đặt fetch');
    }

    // Nếu người dùng bật proxy qua backend Tavern để vượt CORS trên điện thoại (SillyTavern chuẩn có /proxy/:url)
    let targetUrl = url;
    const reqHeaders = { ...headers };
    if (useStProxy && typeof window !== 'undefined' && !url.startsWith('/')) {
        try {
            const stHeaders = typeof window.SillyTavern?.getContext === 'function'
                ? window.SillyTavern.getContext()?.getRequestHeaders?.()
                : null;
            if (stHeaders && typeof stHeaders === 'object') {
                Object.assign(reqHeaders, stHeaders);
            }
            targetUrl = `/proxy/${encodeURIComponent(url)}`;
        } catch {
            targetUrl = url;
        }
    }

    const res = await fetchWithTimeout(fetchImpl, targetUrl, {
        method,
        headers: reqHeaders,
        body: body !== undefined ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined
    }, timeoutMs, signal);

    const text = await res.text();
    let json = null;
    try {
        json = text ? JSON.parse(text) : null;
    } catch {
        json = null;
    }

    if (!res.ok) {
        const detail = json?.error?.message || json?.message || text.slice(0, 240) || `HTTP ${res.status}`;
        const err = new Error(`Yêu cầu API thất bại (${res.status}): ${detail}`);
        err.status = res.status;
        const retryAfterRaw = typeof res.headers?.get === 'function' ? res.headers.get('retry-after') : null;
        if (retryAfterRaw) {
            const sec = Number(retryAfterRaw);
            if (Number.isFinite(sec) && sec > 0) {
                err.retryAfterMs = Math.min(30000, Math.round(sec * 1000));
            } else {
                const dateMs = Date.parse(retryAfterRaw);
                if (Number.isFinite(dateMs) && dateMs > Date.now()) {
                    err.retryAfterMs = Math.min(30000, dateMs - Date.now());
                }
            }
        }
        throw err;
    }

    return { status: res.status, text, json };
}

export async function fetchModels({ baseUrl, apiKey = '', useStProxy = false, timeoutMs = 20000, fetchImpl = globalThis.fetch }) {
    const base = normalizeBaseUrl(baseUrl);
    if (!base) throw new Error('Hãy điền API Base URL trước');

    const headers = { Accept: 'application/json' };
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

    const { json } = await dispatchHttp({
        url: `${base}/models`,
        method: 'GET',
        headers,
        useStProxy,
        timeoutMs,
        fetchImpl
    });

    const list = Array.isArray(json?.data) ? json.data : (Array.isArray(json?.models) ? json.models : []);
    const ids = list
        .map((item) => (typeof item === 'string' ? item : item?.id || item?.name))
        .filter(Boolean)
        .sort((a, b) => a.localeCompare(b));

    return Array.from(new Set(ids));
}

export async function testConnection({ baseUrl, apiKey = '', model, useStProxy = false, timeoutMs = 25000, fetchImpl = globalThis.fetch }) {
    const base = normalizeBaseUrl(baseUrl);
    if (!base) throw new Error('Hãy điền API Base URL trước');
    if (!model) throw new Error('Hãy chọn hoặc điền ID model trước');

    const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const headers = { 'Content-Type': 'application/json' };
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

    const { json } = await dispatchHttp({
        url: `${base}/chat/completions`,
        method: 'POST',
        headers,
        body: {
            model,
            temperature: 0,
            max_tokens: 64,
            messages: [
                { role: 'system', content: 'Chỉ xuất đối tượng JSON hợp lệ: {"ok":true}' },
                { role: 'user', content: 'ping' }
            ]
        },
        useStProxy,
        timeoutMs,
        fetchImpl
    });

    const latencyMs = Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0);
    const content = json?.choices?.[0]?.message?.content ?? '';
    let jsonValid = false;
    try {
        const cleaned = content.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
        const parsed = JSON.parse(cleaned);
        jsonValid = Boolean(parsed && typeof parsed === 'object');
    } catch {
        jsonValid = false;
    }

    return {
        ok: true,
        latencyMs,
        jsonValid,
        replyPreview: content.slice(0, 120),
        modelUsed: json?.model || model
    };
}

export async function chatCompletion({
    profile,
    apiKey = '',
    messages,
    responseFormatJson = false,
    connectionMode = 'direct',
    stContext = null,
    useStProxy = false,
    fetchImpl = globalThis.fetch,
    signal = null
}) {
    // Chế độ 2 / 3: tái dùng API chính của Tavern hoặc Connection Profile của Tavern
    if (connectionMode === 'st_main' || connectionMode === 'st_profile') {
        const ctx = stContext || (typeof window !== 'undefined' ? window.SillyTavern?.getContext?.() : null);
        if (connectionMode === 'st_profile' && ctx?.ConnectionManagerRequestService?.sendRequest) {
            const resp = await ctx.ConnectionManagerRequestService.sendRequest(
                profile?.stProfileId || '',
                messages,
                profile?.maxTokens || 4096
            );
            return typeof resp === 'string' ? resp : (resp?.content || resp?.choices?.[0]?.message?.content || '');
        }
        if (typeof ctx?.generateQuietPrompt === 'function') {
            const flatPrompt = messages.map((m) => `[${m.role}]\n${m.content}`).join('\n\n');
            const out = await ctx.generateQuietPrompt(flatPrompt, false, false);
            return String(out || '');
        }
        throw new Error('Host hiện tại không mở giao diện sinh của SillyTavern, hãy chuyển sang chế độ "Kết nối trực tiếp tương thích OpenAI tự định nghĩa"');
    }

    // Chế độ 1: kết nối trực tiếp tương thích OpenAI tự định nghĩa
    const base = normalizeBaseUrl(profile?.baseUrl);
    if (!base) throw new Error('Chưa cấu hình API Base URL');
    if (!profile?.model) throw new Error('Chưa cấu hình ID model');

    const headers = { 'Content-Type': 'application/json' };
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

    const maxRetries = Math.max(0, Number(profile?.retries ?? 2));
    const timeoutMs = Math.max(10000, Number(profile?.timeoutMs ?? 300000));
    const isReasoner = /(?:reasoner|deepseek-r1|\bo1\b|\bo3\b)/i.test(String(profile.model || ''));

    const payload = {
        model: profile.model,
        max_tokens: Math.max(512, Number(profile.maxTokens ?? 65536)),
        messages
    };
    // Model suy luận (vd. deepseek-reasoner) không hỗ trợ một số tham số lấy mẫu và ràng buộc json_object, tự bỏ qua để tránh trả rỗng/400
    if (!isReasoner) {
        payload.temperature = Number(profile.temperature ?? 0.2);
        if (responseFormatJson) {
            payload.response_format = { type: 'json_object' };
        }
    }

    let lastErr = null;
    let maxTokenStepDowns = 0;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
        try {
            const { json, text } = await dispatchHttp({
                url: `${base}/chat/completions`,
                method: 'POST',
                headers,
                body: payload,
                useStProxy,
                timeoutMs,
                fetchImpl,
                signal
            });
            const choice = json?.choices?.[0];
            const content = choice?.message?.content;
            const finishReason = choice?.finish_reason || '';
            if (typeof content !== 'string' || !content.trim()) {
                const hasReasoning = Boolean(choice?.message?.reasoning_content);
                if (hasReasoning && finishReason === 'length') {
                    throw new Error('Chuỗi suy nghĩ của model suy luận đã dùng hết Max Tokens khiến phần thân rỗng: hãy tăng Max Tokens lên 8192+ hoặc đổi sang deepseek-chat');
                }
                const preview = (text || '').slice(0, 160);
                throw new Error(`Endpoint trả về thân rỗng (finish_reason=${finishReason || 'unknown'}, đoạn gốc: ${preview || 'phản hồi rỗng'})`);
            }
            return content;
        } catch (err) {
            lastErr = err;
            // Max Tokens mặc định cao (65536) cho tiếng Việt; nhiều model/gateway giới hạn đầu ra thấp hơn và trả 400.
            // Khi lỗi nhắc tới max_tokens thì tự hạ xuống (lấy con số giới hạn trong thông báo nếu có, không thì chia đôi) rồi thử lại, không tính vào số lần thử lại.
            if ((err.status === 400 || err.status === 422) && maxTokenStepDowns < 5 && payload.max_tokens > 4096
                && /max[_ ]?(?:completion[_ ]?)?tokens|maximum|too large|exceed|context length|output tokens/i.test(String(err.message || ''))) {
                const nums = (String(err.message).match(/\d{4,7}/g) || []).map(Number).filter((n) => n >= 1024 && n < payload.max_tokens);
                const limit = nums.length ? Math.max(...nums) : Math.floor(payload.max_tokens / 2);
                payload.max_tokens = Math.max(4096, limit);
                maxTokenStepDowns++;
                attempt--;
                continue;
            }
            // Nếu một số gateway tương thích không hỗ trợ response_format, ngay lỗi đầu tiên bỏ trường đó rồi thử lại
            if (payload.response_format && (err.status === 400 || err.status === 422)) {
                delete payload.response_format;
                continue;
            }
            // Lỗi cấu hình xác thực/đường dẫn rõ ràng thì thoát sớm, tránh chờ thử lại vô nghĩa
            if (err.status === 401 || err.status === 403 || err.status === 404) {
                throw err;
            }
            if (signal?.aborted || attempt >= maxRetries) {
                throw err;
            }
            const delayMs = err.status === 429
                ? (err.retryAfterMs || Math.min(20000, 2500 * Math.pow(2, attempt)))
                : (600 * Math.pow(2, attempt));
            await sleep(delayMs);
        }
    }
    throw lastErr || new Error('Lỗi gọi API không xác định');
}

export async function createEmbedding({
    profile,
    apiKey = '',
    input,
    useStProxy = false,
    fetchImpl = globalThis.fetch
}) {
    const base = normalizeBaseUrl(profile?.baseUrl);
    if (!base || !profile?.model) return null;

    const headers = { 'Content-Type': 'application/json' };
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

    const { json } = await dispatchHttp({
        url: `${base}/embeddings`,
        method: 'POST',
        headers,
        body: { model: profile.model, input },
        useStProxy,
        timeoutMs: Number(profile.timeoutMs ?? 30000),
        fetchImpl
    });

    const vec = json?.data?.[0]?.embedding;
    return Array.isArray(vec) ? new Float32Array(vec) : null;
}
