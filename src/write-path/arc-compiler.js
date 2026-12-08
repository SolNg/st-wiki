// Bộ biên soạn lưu trữ trọn quyển: gom các tóm tắt màn đã hoàn tất (wiki/episodes/ep-XXXX-YYYY.md) thành từng quyển,
// dùng mẫu prompt ③ (chắt lọc lưu trữ trọn quyển) gọi model phụ chắt lọc thành một trang lưu trữ trọn quyển (wiki/arcs/arc-XXXX-YYYY.md).
//
// Ràng buộc thiết kế (nhất quán với nguyên tắc người dùng đã đặt):
// - Chỉ đọc tóm tắt màn, không động tới tầng gốc và trang thực thể; trang lưu trữ là tầng tổng hợp mới thêm, nội dung cũ không động một dòng.
// - Một quyển mặc định = runner.arcRemindEpisodes màn (mặc định 8 màn, khoảng 160 tầng); các màn chưa đủ một quyển thì giữ lại trước,
// chờ gom đủ mới kết quyển, không gượng ép.
// - Khoảng đã lưu trữ thì bỏ qua (xét theo khoảng trong tên file trang arc); muốn biên soạn lại một quyển thì xóa trang arc tương ứng rồi chạy lại là được.
// - Lưu trữ là một commit độc lập (xem CompileJobQueue.runArcCompilationPass), sai thì khôi phục riêng, không hại thân văn.

import { DEFAULT_PROMPTS, resolveExtractDetailPreset } from '../config/defaults.js';
import { parsePageMarkdown, serializePageMarkdown, formatSectionBullets} from '../engine/markdown-ast.js';
import { padFloor} from './extractor.js';

export const ARC_DIR = 'wiki/arcs';
export const EPISODE_DIR = 'wiki/episodes';
export const ARC_DEFAULT_EPISODES_PER_VOLUME = 8;
// Giới hạn tóm tắt mỗi màn đưa cho model lưu trữ (ký tự). Infinity = không cắt, giữ trọn tóm tắt màn (bản gốc cắt ở 800 chữ Hán).
export const ARC_EPISODE_TEXT_BUDGET = Infinity;

export function makeArcRelPath(startFloor, endFloor) {
return `${ARC_DIR}/arc-${padFloor(startFloor)}-${padFloor(endFloor)}.md`;
}

export function makeArcTitle(startFloor, endFloor) {
return `Lưu trữ trọn quyển F${startFloor}–F${endFloor}`;
}

function parseRangeFromPath(relPath, dir, prefix) {
const re = new RegExp(`^${dir.replace(/\//g, '\\/')}\\/${prefix}-(\\d+)-(\\d+)\\.md$`);
const m = String(relPath || '').match(re);
if (!m) return null;
const start = Number(m[1]);
const end = Number(m[2]);
if (!Number.isFinite(start) ||!Number.isFinite(end) || end < start) return null;
return [start, end];
}

export function parseEpisodeRangeFromPath(relPath) {
return parseRangeFromPath(relPath, EPISODE_DIR, 'ep');
}

export function parseArcRangeFromPath(relPath) {
return parseRangeFromPath(relPath, ARC_DIR, 'arc');
}

// Liệt kê mọi trang tóm tắt màn từ filesMap (relPath -> markdown), sắp theo tầng bắt đầu tăng dần.
// Thân tóm tắt lấy tiểu mục "Tóm tắt cốt truyện khách quan"; không có tiểu mục đó thì lùi về ARC_EPISODE_TEXT_BUDGET ký tự đầu của thân văn cả trang sau khi bỏ frontmatter.
export function listEpisodePages(files) {
const out = [];
for (const [relPath, markdown] of Object.entries(files || {})) {
const range = parseEpisodeRangeFromPath(relPath);
if (!range) continue;
let title = '';
let summaryText = '';
try {
const page = parsePageMarkdown(markdown || '');
title = page.frontmatter?.title || '';
const sec = (page.sections || []).find((s) => s.heading === 'Tóm tắt cốt truyện khách quan')
|| (page.sections || []).find((s) => s.heading === 'Chỉ mục sự kiện then chốt');
summaryText = String(sec?.content || '').trim();
if (!summaryText && page.intro) summaryText = String(page.intro).trim();
} catch {
// Phân tích lỗi cũng không bỏ màn này: dùng văn bản gốc làm chốt chặn
summaryText = String(markdown || '').replace(/^---[\s\S]*?---/, '').trim().slice(0, ARC_EPISODE_TEXT_BUDGET);
}
out.push({
relPath,
startFloor: range[0],
endFloor: range[1],
title,
summaryText: summaryText.slice(0, ARC_EPISODE_TEXT_BUDGET)
});
}
out.sort((a, b) => a.startFloor - b.startFloor || a.endFloor - b.endFloor);
return out;
}

// Khoảng tầng đã được trang lưu trữ có sẵn bao phủ (tính theo khoảng trong tên file).
export function listArcRanges(files) {
const out = [];
for (const relPath of Object.keys(files || {})) {
const range = parseArcRangeFromPath(relPath);
if (range) out.push({ relPath, startFloor: range[0], endFloor: range[1]});
}
out.sort((a, b) => a.startFloor - b.startFloor);
return out;
}

function isCoveredByArcs(episode, arcRanges) {
return arcRanges.some((a) => episode.startFloor >= a.startFloor && episode.endFloor <= a.endFloor);
}

// Cắt các màn chưa lưu trữ theo thứ tự thành từng quyển: mỗi quyển episodesPerArc màn; các màn đuôi chưa đủ một quyển nằm trong pending chờ gom đủ.
// Trả về { readyGroups: [{ episodes, startFloor, endFloor}], pendingEpisodes, archivedCount}.
export function planArcGroups(files, { episodesPerArc = ARC_DEFAULT_EPISODES_PER_VOLUME} = {}) {
const perArc = Math.max(2, Number(episodesPerArc) || ARC_DEFAULT_EPISODES_PER_VOLUME);
const episodes = listEpisodePages(files);
const arcs = listArcRanges(files);
const archivedCount = episodes.filter((ep) => isCoveredByArcs(ep, arcs)).length;
const unarchived = episodes.filter((ep) =>!isCoveredByArcs(ep, arcs));
const readyGroups = [];
for (let i = 0; i + perArc <= unarchived.length; i += perArc) {
const group = unarchived.slice(i, i + perArc);
readyGroups.push({
episodes: group,
startFloor: group[0].startFloor,
endFloor: group[group.length - 1].endFloor
});
}
const consumed = readyGroups.length * perArc;
return {
readyGroups,
pendingEpisodes: unarchived.slice(consumed),
archivedCount,
totalEpisodes: episodes.length
};
}

// Ghép thông điệp của mẫu ③: {{custom_rules}} / {{arc_range}} / {{episodes_text}}.
// Đầu ra lưu trữ là văn xuôi (không phải JSON), nên không thêm ràng buộc response_format.
export function buildArcMessages({ arcRange, episodes, settings}) {
const tpl = settings?.prompts?.templates?.arc || DEFAULT_PROMPTS.arc;
const customRules = (settings?.prompts?.customRules || '').trim() || '(không có ràng buộc tự định nghĩa bổ sung)';
const rangeText = `F${arcRange[0]}–F${arcRange[1]} (gồm ${episodes.length} màn)`;
const episodesText = episodes
.map((ep, idx) => `### Màn thứ ${idx + 1} (F${ep.startFloor}–F${ep.endFloor}${ep.title ? ` · ${ep.title}` : ''})\n${ep.summaryText || '(màn này không có tóm tắt)'}`)
.join('\n\n');
const userContent = tpl
.replaceAll('{{custom_rules}}', customRules)
.replaceAll('{{arc_range}}', rangeText)
.replaceAll('{{episodes_text}}', episodesText);
// Chế độ viết Gọn / Đầy đủ luôn nối vào cuối, kể cả khi người dùng tự sửa mẫu
const mode = resolveExtractDetailPreset(settings);
return [{ role: 'user', content: `${userContent}\n\nChế độ viết: ${mode.label}, ${mode.arcLength}.\n${mode.styleRule}`}];
}

// Làm sạch văn trả về của model lưu trữ: bỏ đoạn suy luận <think> và rào ```, lấy thân văn.
export function cleanArcText(rawText) {
let s = String(rawText || '').trim();
s = s.replace(/<(?:think|thinking)>[\s\S]*?<\/(?:think|thinking)>/gi, '').trim();
const fence = s.match(/```(?:markdown|md)?\s*([\s\S]*?)```/i);
if (fence) s = fence[1].trim();
else if (/^```/i.test(s)) s = s.replace(/^```[^\n]*\n?/i, '').replace(/\s*```$/i, '').trim();
return s;
}

// Sinh một trang Markdown lưu trữ trọn quyển: tóm tắt là thân văn của model được ghi nguyên vào kho (không nén lần hai),
// kèm danh sách các tóm tắt màn nguồn, tiện tra ngược và biên soạn lại.
export function buildArcPageMarkdown({ startFloor, endFloor, summary, episodes}) {
const cleanSummary = cleanArcText(summary);
if (!cleanSummary) throw new Error('Nội dung lưu trữ trọn quyển rỗng, không thể ghi vào kho');
const title = makeArcTitle(startFloor, endFloor);
return serializePageMarkdown({
frontmatter: {
title,
category: 'arc',
summary: cleanSummary.replace(/\s+/g, ' ').slice(0, 250),
tags: ['arc'],
first_floor: startFloor,
updated_through: endFloor,
sources: (episodes || []).map((ep) => ep.relPath)
},
intro: '',
sections: [
{
heading: 'Tóm tắt lưu trữ trọn quyển',
locked: false,
content: cleanSummary
},
{
heading: 'Các màn nguồn',
locked: false,
content: formatSectionBullets((episodes || []).map((ep) => {
const link = ep.title? `[[${ep.title}]]`: ep.relPath;
return `${link} (F${ep.startFloor}–F${ep.endFloor})`;
}))
}
]
});
}

// Biên soạn một quyển: ghép thông điệp -> gọi model -> ghi trang. callModel do bên gọi tiêm vào
// (môi trường thật đi qua chatCompletion; unit test tiêm stub), chữ ký ({ messages}) => rawText.
export async function compileArcGroup({ group, settings, callModel}) {
if (typeof callModel!== 'function') throw new Error('Thiếu hàm gọi model phụ');
const messages = buildArcMessages({ arcRange: [group.startFloor, group.endFloor], episodes: group.episodes, settings});
const rawText = await callModel({ messages});
const summary = cleanArcText(rawText);
if (!summary) throw new Error(`Lưu trữ trọn quyển F${group.startFloor}–F${group.endFloor} model trả về rỗng`);
const relPath = makeArcRelPath(group.startFloor, group.endFloor);
return {
relPath,
markdown: buildArcPageMarkdown({
startFloor: group.startFloor,
endFloor: group.endFloor,
summary,
episodes: group.episodes
}),
summary
};
}
