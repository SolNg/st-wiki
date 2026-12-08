// Bộ so khớp đa mẫu tất định cho tên chính / biệt danh / bảng ánh xạ tên chính bắt buộc

import { normalizePageId } from '../engine/vault-manager.js';

export class AliasMatcher {
    constructor() {
        this._entries = []; // [{ term, lowerTerm, pageId, canonicalTitle, priority }]
        this._canonicalMap = new Map(); // lowerAlias -> canonicalName
    }

    rebuild(pagesList = [], canonicalAliases = []) {
        this._entries = [];
        this._canonicalMap.clear();

        const seen = new Map(); // lowerTerm -> entry

        // 1. Ưu tiên bảng ánh xạ tên chính bắt buộc của người dùng
        for (const row of canonicalAliases || []) {
            const alias = String(row?.alias || '').trim();
            const canonical = String(row?.canonical || '').trim();
            if (!alias || !canonical) continue;
            this._canonicalMap.set(alias.toLowerCase(), canonical);
            const pid = normalizePageId(canonical);
            seen.set(alias.toLowerCase(), {
                term: alias,
                lowerTerm: alias.toLowerCase(),
                pageId: pid,
                canonicalTitle: canonical,
                priority: 2
            });
        }

        // 2. title và aliases của mọi trang trong kho (loại trừ trang trung tâm _meta)
        for (const p of pagesList || []) {
            if (!p || p.category === '_meta') continue;
            const title = String(p.title || p.page_id || '').trim();
            const pid = p.page_id || normalizePageId(title);
            if (!title || !pid) continue;

            const addTerm = (t, priority) => {
                const clean = String(t || '').trim();
                if (clean.length < 2) return; // Bỏ qua tên một ký tự để tránh kích hoạt nhầm
                const low = clean.toLowerCase();
                if (!seen.has(low) || seen.get(low).priority < priority) {
                    seen.set(low, {
                        term: clean,
                        lowerTerm: low,
                        pageId: pid,
                        canonicalTitle: title,
                        priority
                    });
                }
            };

            addTerm(title, 3);
            for (const a of p.aliases || []) {
                addTerm(a, 2);
                if (!this._canonicalMap.has(String(a).trim().toLowerCase())) {
                    this._canonicalMap.set(String(a).trim().toLowerCase(), title);
                }
            }
        }

        // Sắp theo độ dài giảm dần, ưu tiên khớp tên chính/biệt danh dài và chính xác hơn
        this._entries = Array.from(seen.values()).sort((a, b) => b.term.length - a.term.length);
    }

    resolveCanonical(name) {
        const clean = String(name || '').trim();
        if (!clean) return '';
        return this._canonicalMap.get(clean.toLowerCase()) || clean;
    }

    matchText(text) {
        const hay = String(text || '').toLowerCase();
        if (!hay || this._entries.length === 0) return [];

        const matchedByPage = new Map();
        for (const entry of this._entries) {
            if (hay.includes(entry.lowerTerm)) {
                if (!matchedByPage.has(entry.pageId)) {
                    matchedByPage.set(entry.pageId, {
                        pageId: entry.pageId,
                        canonicalTitle: entry.canonicalTitle,
                        matchedTerms: [entry.term]
                    });
                } else {
                    const prev = matchedByPage.get(entry.pageId);
                    if (!prev.matchedTerms.includes(entry.term)) {
                        prev.matchedTerms.push(entry.term);
                    }
                }
            }
        }
        return Array.from(matchedByPage.values());
    }
}
