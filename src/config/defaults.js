// ST-WikiCore: toàn bộ tham số mặc định, thư viện preset theo thể loại và các mẫu Prompt theo từng giai đoạn

export const GENRE_PRESETS = {
    general: {
        id: 'general',
        label: 'Chung / Đa thể loại',
        customRules: [
            '1. Thời gian và địa điểm giữ đúng cách gọi của nguyên văn (lịch pháp, canh giờ, ngày giờ hiện đại, niên hiệu giả tưởng…), không tự quy đổi sang hệ khác.',
            '2. Độc thoại nội tâm, giấc mơ, ảo cảnh, tin nhắn riêng hay truyền âm chỉ thuộc phạm vi biết của người trong cuộc; tuyệt đối không ghi thành sự thật đã biết của nhân vật vắng mặt hoặc không nghe thấy.',
            '3. Phân biệt sự thật khách quan với lời khai, lời nói dối, tin đồn và suy đoán (lie / rumor / imagination); lời người khác thuật lại ghi vào "Ranh giới nhận thức" kèm nguồn.',
            '4. Theo dõi các biến động có tính duy trì: thương thế/thể trạng, năng lực/cấp bậc, vật phẩm then chốt và quyền sở hữu, quan hệ/thiện cảm, phe phái/lập trường.',
            '5. Nghi điểm, bí ẩn và ước hẹn chưa giải quyết đăng ký bằng foreshadowing_ops, giải xong mới đóng.',
            '6. Nhân vật trùng tên kèm hậu tố phân biệt; người qua đường vô danh xuất hiện một lần không lập mục từ.'
        ].join('\n')
    },
    xianxia: {
        id: 'xianxia',
        label: 'Kỳ ảo trường thiên / Tiên hiệp',
        customRules: [
            '1. Niên kỷ thời gian giữ nguyên lịch pháp và canh giờ của nguyên văn (vd. "Thiên lịch năm thứ ba, mùa thu · giờ Tuất"), không tự ý đổi sang dương lịch hiện đại.',
            '2. Độc thoại nội tâm, truyền âm nhập mật và ảo cảnh trong mộng tuyệt đối không được ghi thành sự thật đã biết của nhân vật khác không có mặt hoặc không nghe thấy.',
            '3. Theo dõi trọng điểm biến động về cảnh giới tu vi, trạng thái linh lực/thương thế, quyền sở hữu pháp bảo tín vật và lập trường tông môn trận doanh.',
            '4. Tạp dịch, đệ tử qua đường chỉ xuất hiện một lần và không có tên thì không lập mục từ riêng, chỉ nhắc lướt qua trong sự kiện hoặc tóm tắt màn tương ứng.'
        ].join('\n')
    },
    urban: {
        id: 'urban',
        label: 'Đô thị đời thường / Tình cảm',
        customRules: [
            '1. Thời gian chính xác tới ngày/thứ và buổi (vd. "tối thứ Tư"), địa điểm chính xác tới nơi chốn cụ thể.',
            '2. Ghi trọng điểm thay đổi thiện cảm, bước ngoặt quan hệ ẩn sau vi biểu cảm/ẩn ý; tâm sự chưa nói ra xếp vào tiểu mục "Bí mật".',
            '3. Phạm vi biết chuyện của tin nhắn, cuộc gọi, SMS chỉ gồm hai bên gửi-nhận; lời người khác thuật lại ghi vào "Ranh giới nhận thức" kèm nguồn thuật lại.',
            '4. Người qua đường xuất hiện một lần như phục vụ, tài xế… không lập mục từ.'
        ].join('\n')
    },
    mystery: {
        id: 'mystery',
        label: 'Huyền nghi nhiều phục bút / Trinh thám',
        customRules: [
            '1. Phân biệt nghiêm ngặt vật chứng khách quan (fact), lời khai nhân chứng (có thể là lie hoặc rumor) và suy luận phỏng đoán của nhân vật chính (imagination).',
            '2. Động cơ thật đằng sau lời nói dối, che giấu của bất kỳ nhân vật nào phải ghi riêng vào vùng "Bí mật" hoặc "Ghi chép phi sự thật" của nhân vật đó, tuyệt đối không trộn vào sự thật khách quan đã biết.',
            '3. Mọi nghi điểm chưa giải, mâu thuẫn dòng thời gian, vật khả nghi phải đăng ký mã phục bút bằng foreshadowing_ops, khi giải xong mới đóng.',
            '4. Ghi trọng điểm vị trí có mặt chính xác của từng nhân vật tại các mốc thời gian then chốt (bằng chứng ngoại phạm).'
        ].join('\n')
    },
    ensemble: {
        id: 'ensemble',
        label: 'Quần tượng đa phe / Quyền mưu',
        customRules: [
            '1. Mỗi lần mật mưu chính trị, trao đổi tình báo phải đối chiếu nghiêm ngặt witnesses (nhân chứng có mặt), tuyệt không cho phép phe đối địch hoặc nhân vật ở xa tự động biết được cuộc nói chuyện trong mật thất.',
            '2. Theo dõi trọng điểm biến động phạm vi khống chế của các thế lực, điều ước kết minh/phản bội, binh lực/tài nguyên và con bài con tin.',
            '3. Nhân vật trùng tên hoặc chỉ có danh xưng quan chức phải kèm hậu tố thế lực để phân biệt (vd. "Lý Thanh-Thanh Vân Tông").',
            '4. Lời đồn cung đình, tình báo giả thống nhất đánh dấu rumor hoặc lie, đồng thời ghi lại nguồn phát tán.'
        ].join('\n')
    }
};

export const LOCKED_EXTRACTION_SCHEMA = `{
  "batch_id": "F0001-F0020",
  "story_time": { "start": "thời gian cốt truyện bắt đầu", "end": "thời gian cốt truyện kết thúc" },
  "locations": ["địa điểm 1"],
  "episode_summary": "tóm tắt cốt truyện khách quan của màn này, độ dài theo chế độ viết",
  "active_cast": ["nhân vật có mặt trong cảnh hiện tại khi lô này kết thúc"],
  "events": [
    {
      "floor": 12,
      "reality": "fact | dream | imagination | lie | rumor | flashback",
      "actors": ["tên chính của người hành động"],
      "witnesses": ["tên chính của nhân vật thực sự có mặt chứng kiến sự kiện lúc đó"],
      "summary": "mô tả sự kiện ngắn gọn, khách quan",
      "importance": 4
    }
  ],
  "entity_ops": [
    { "entity": "tên chính của nhân vật", "category": "character", "op": "set_state | set_status | set_core | set_relation | add_hearsay | add_secret", "field": "chỉ dùng cho set_state: Trạng thái/Thể trạng/Vị trí/Mục tiêu/Tiến độ", "target": "chỉ dùng cho set_relation: đối tượng quan hệ", "from": "chỉ dùng cho add_hearsay: người thuật lại", "value": "giá trị cập nhật; set_status chỉ điền alive/dead/missing/sealed", "floor": 12 }
  ],
  "new_entities": [
    { "name": "tên chính duy nhất", "category": "character | location | faction | item | lore", "aliases": ["biệt danh"], "summary": "tóm tắt một câu", "first_floor": 12 }
  ],
  "foreshadowing_ops": [
    { "op": "open | resolve", "id": "fs-001", "text": "nội dung phục bút", "floor": 12 }
  ],
  "conflicts": [
    { "entity": "tên thực thể", "floor": 12, "detail": "giải thích điểm mâu thuẫn với thiết lập đã có hoặc với đoạn trước" }
  ]
}`;

// Chế độ viết khi tổng hợp: chỉ hai mức Gọn / Đầy đủ. Chế độ quyết định độ dài lẫn văn phong của mọi bước tổng hợp
// (trích xuất lô, tổng hợp chân dung nhân vật, tóm tắt lưu trữ trọn quyển); không động đến trường và enum của JSON Schema đã khóa.
// Tiếng Việt tốn token hơn chữ Hán khá nhiều, nên chế độ Gọn ép văn phong ghi chú để bù lại, thay cho việc cắt theo trần token.
export const COMPACT_STYLE_RULE = 'Văn phong GỌN (tiết kiệm token): viết kiểu ghi chú, câu rút gọn; lược hư từ không mang nghĩa (thì, là, mà, được, bị, những, các, của, rằng, việc, một cách) khi không gây mơ hồ; dùng ký hiệu → (dẫn tới/chuyển thành), + (và), / (hoặc); không rào đón, không bình luận, không lặp chủ ngữ. BẮT BUỘC giữ: đã/đang/sẽ/chưa/không/vẫn (thời điểm và phủ định), tên riêng, thuật ngữ Hán-Việt, con số, số tầng [Fxxx] và [[liên kết đôi]].';
export const FULL_STYLE_RULE = 'Văn phong ĐẦY ĐỦ: văn xuôi tiếng Việt tự nhiên, rõ nghĩa, ưu tiên đủ chi tiết hơn tiết kiệm token; vẫn khách quan, không bình luận, không bịa.';

export const EXTRACT_DETAIL_PRESETS = {
    compact: {
        id: 'compact',
        label: 'Gọn · Tiết kiệm token',
        desc: 'Viết kiểu ghi chú, lược hư từ, mỗi mục một ý then chốt. Ký ức chèn vào chat chính ngắn nhất, đỡ tốn token nhất.',
        styleRule: COMPACT_STYLE_RULE,
        tailInstruction: 'events chọn lọc 3–12 mục, mỗi mục ≤ 40 từ, chỉ ghi hành động then chốt + kết quả. episode_summary 200–350 từ.',
        arcLength: 'độ dài 300–500 từ',
        synthHint: 'Mỗi mục core_profile/current_state/relations/open_promises ≤ 25 từ.'
    },
    full: {
        id: 'full',
        label: 'Đầy đủ · Chi tiết',
        desc: 'Văn xuôi tự nhiên, giữ nhân quả, vật phẩm, địa điểm, lời thoại quan trọng và tương tác nhỏ giữa nhân vật. Tốn token hơn nhưng sát nguyên văn nhất.',
        styleRule: FULL_STYLE_RULE,
        tailInstruction: 'events chọn lọc 5–20 mục, mỗi mục ≤ 150 từ, giữ nhân quả, vật phẩm, thay đổi địa điểm, lời thoại quan trọng và thần thái nhân vật. episode_summary 500–1000 từ, thuật theo trình tự thời gian, viết rõ nguyên nhân, bước ngoặt và kết quả.',
        arcLength: 'độ dài 500–900 từ',
        synthHint: ''
    }
};

// Tương thích cấu hình cũ (ba mức của bản gốc): điện tín → Gọn, tự sự/chi tiết → Đầy đủ
const LEGACY_DETAIL_PRESET_ALIASES = { telegraph: 'compact', rich: 'full', detailed: 'full' };
export const DEFAULT_DETAIL_PRESET = 'full';

export function resolveExtractDetailPreset(settings) {
    const raw = settings?.prompts?.detailPreset;
    const id = LEGACY_DETAIL_PRESET_ALIASES[raw] || raw;
    return EXTRACT_DETAIL_PRESETS[id] || EXTRACT_DETAIL_PRESETS[DEFAULT_DETAIL_PRESET];
}

export const DEFAULT_STRIP_TAGS = [
    'think',
    'thinking',
    'thought',
    'think_nya',
    'UpdateVariable',
    'JSONPatch',
    'comment',
    'details',
    'summary',
    'StatusPlaceHolderImpl',
    'status'
];

export const DEFAULT_PROMPTS = {
    extract: [
        'Bạn là engine trích xuất có cấu trúc cho kho tri thức nhập vai trường thiên.',
        'Đọc [Bảng tóm tắt thực thể đã có] và [Nguyên văn chat của lô này], chỉ trích xuất những thay đổi mới thực sự xảy ra trong lô này, cấm bịa đặt nội dung không xuất hiện trong nguyên văn.',
        '',
        'Quy tắc:',
        '- Enum reality: sự thật khách quan điền fact, giấc mơ điền dream, tưởng tượng trong đầu điền imagination, lời nói dối điền lie, tin đồn điền rumor, hồi ức điền flashback.',
        '- actors điền người trong cuộc chính của sự kiện; witnesses chỉ điền nhân vật có mặt lúc đó và cảm nhận được sự kiện, tuyệt đối không điền nhân vật vắng mặt.',
        '- Chỉ lập trang cho nhân vật cốt lõi, địa điểm chính cấp một, thế lực cốt lõi và vật phẩm quan trọng; phòng, hành lang, lớp học… là khu vực con, gộp vào địa điểm chính cấp một, không lập trang riêng.',
        '- Thực thể đã có phải dùng đúng tên chính trong [Bảng tóm tắt thực thể đã có].',
        '- Phát hiện chỗ mâu thuẫn với thiết lập đã có thì ghi vào mảng conflicts.',
        '',
        '[Ràng buộc biên soạn do người dùng tự định nghĩa]',
        '{{custom_rules}}',
        '',
        '[Bảng tóm tắt thực thể đã có]',
        '{{entity_index}}',
        '',
        '[Nguyên văn chat của lô này {{batch_id}}]',
        '{{raw_batch}}'
    ].join('\n'),

    polish: [
        'Bạn là trợ lý trau chuốt cho bách khoa nhập vai trường thiên.',
        'Quy nạp các mục [Sự thật đã biết] giai đoạn đầu của nhân vật dưới đây thành danh sách [Quá trình đã qua] ngắn gọn, giữ số tầng [Fxxx], [[liên kết đôi]] và nhân quả cốt lõi, nén xuống dưới 35% độ dài gốc.',
        'Không sửa sự thật đã định, không bịa cốt truyện mới, chỉ xuất các dòng danh sách Markdown.',
        '',
        '[Ràng buộc biên soạn do người dùng tự định nghĩa]',
        '{{custom_rules}}',
        '',
        '[Thực thể] {{entity_name}}',
        '[Các mục cần gấp gọn]',
        '{{facts_to_fold}}'
    ].join('\n'),

    arc: [
        'Bạn là trợ lý chỉnh lý biên niên sử cho nhập vai trường thiên. Dựa trên tóm tắt nhiều màn dưới đây, chắt lọc một bản [Tóm tắt lưu trữ trọn quyển] có cấu trúc, gồm diễn tiến tuyến chính, bước ngoặt then chốt, thay đổi cục diện nhân vật và phục bút còn bỏ ngỏ.',
        'Giữ các [[liên kết đôi thực thể]] then chốt và khoảng tầng; độ dài và văn phong theo chế độ viết ghi ở cuối.',
        '',
        '[Ràng buộc biên soạn do người dùng tự định nghĩa]',
        '{{custom_rules}}',
        '',
        '[Phạm vi quyển] {{arc_range}}',
        '[Tóm tắt các màn]',
        '{{episodes_text}}'
    ].join('\n')
};

export function createDefaultSettings() {
    return {
        version: 1,
        enabled: true,
        showQrButton: true,
        showSendStatusBar: true,
        theme: 'auto', // 'auto' | 'light' | 'dark'

        // 1. Điều phối và chế độ chạy
        runner: {
            mode: 'auto', // 'auto' | 'manual' | 'frozen'
            batchSize: 10,
            bufferSize: 4,
            arcRemindEpisodes: 8,
            autoHideCompiledFloors: true,
            wakeLock: false
        },

        // 3. Kết nối API và nhiều Profile (lưu ý: apiKey tuyệt đối không lưu ở đây, lưu riêng trong bảng secrets)
        api: {
            connectionMode: 'direct', // 'direct' | 'st_profile' | 'st_main'
            stProfileId: '',
            useStProxy: false,
            activeProfiles: {
                extract: 'default-openai',
                polish: 'default-openai',
                embedding: ''
            },
            profiles: [
                {
                    id: 'default-openai',
                    name: 'Endpoint tương thích OpenAI mặc định',
                    baseUrl: 'https://api.openai.com/v1',
                    model: '',
                    cachedModels: [],
                    temperature: 0.2,
                    maxTokens: 65536,
                    timeoutMs: 300000,
                    retries: 2,
                    concurrency: 1
                }
            ]
        },

        // 4. Prompt và quy tắc ràng buộc
        prompts: {
            genrePreset: 'general',
            detailPreset: 'full',
            customRules: GENRE_PRESETS.general.customRules,
            templates: {
                extract: DEFAULT_PROMPTS.extract,
                polish: DEFAULT_PROMPTS.polish,
                arc: DEFAULT_PROMPTS.arc
            },
            stripTags: [...DEFAULT_STRIP_TAGS],
            blacklist: ['Người qua đường', 'Tạp dịch', 'Tiểu nhị', 'Đệ tử vô danh'],
            canonicalAliases: [] // [{ alias: 'Tuyết nhi', canonical: 'Lâm Tuyết' }]
        },

        // 5. Tham số tiêm ngữ cảnh và Kính soi
        injection: {
            secretMode: 'gm', // 'gm' | 'pov'
            takeoverWindow: true,
            overlap: 4,
            historyCap: 64000, // bản gốc 28000 cho chữ Hán; tiếng Việt tốn ~2–2.5 lần token cho cùng lượng nguyên văn
            topK: 5,
            depth: 2,
            wrapperTag: 'memory_archive',
            wrapperInstruction: 'Dưới đây là hồ sơ ký ức khách quan và tham chiếu trạng thái hiện tại. Hãy tuân thủ nghiêm ngặt ranh giới nhận thức và các nhãn phi sự thật, tuyệt đối không nhắc lại nguyên các nhãn hồ sơ trong lời thoại nhân vật hay tiết lộ cơ mật mà nhân vật chưa biết.',
            bm25Weight: 1.0,
            vectorWeight: 0.6,
            graphNeighborBoost: 0.20,
            maxFactsPerCharacter: 8,
            foldTokenThreshold: 3500,
            // Phân cấp ba bậc theo độ quan trọng của nhân vật: chỉ giới hạn số sự thật chọn lọc, không có trần token (tránh cắt cụt nội dung)
            characterTiers: {
                core: { label: 'Nhân vật cốt lõi', maxFacts: 15, foldFacts: 36 },
                major: { label: 'Nhân vật chủ yếu', maxFacts: 8, foldFacts: 20 },
                minor: { label: 'Vai phụ', maxFacts: 4, foldFacts: 10 }
            }
        },

        // 6. Trợ lý bảo trì Wiki (Agent): quyền readonly=chỉ đọc kiểm tra | ask=hỏi trước khi sửa | auto=tự động sửa
        agent: {
            permission: 'ask'
        },

        // 7. Chính sách duyệt và kiểm soát rủi ro
        review: {
            policy: 'risk', // 'auto' | 'risk' | 'always'
            riskFlags: {
                deathOrMissing: true,
                secretChanged: true,
                relationFlip: true,
                shrinkOver30: true,
                conflictAlert: true
            }
        }
    };
}
