# ST-WikiCore hoạt động như thế nào

Tài liệu này giải thích kiến trúc và luồng dữ liệu của ST-WikiCore (bản Việt hóa), từ lúc bạn chat đến lúc ký ức được ghi vào Wiki rồi tiêm ngược lại vào prompt. Thuật ngữ xem ở [thuat-ngu.md](thuat-ngu.md).

---

## 1. Ý tưởng cốt lõi

Roleplay dài vài trăm, vài nghìn tầng sẽ vượt context của model. Các cách phổ biến như tóm tắt cuốn chiếu hay Lorebook thủ công đều có điểm yếu: tóm tắt mất chi tiết, Lorebook phải tự cập nhật bằng tay.

ST-WikiCore biến lịch sử chat thành **một Wiki có cấu trúc**, mỗi nhân vật, địa điểm, vật phẩm là một trang Markdown, và tự bảo trì nó:

- **Đường ghi (write path)**: chạy nền. Cứ đủ một lô tầng là gửi nguyên văn cho **model phụ** (rẻ, ví dụ `deepseek-chat`). Model phụ trả về JSON có cấu trúc, rồi **code tất định** (không phải LLM) gộp JSON đó vào Wiki.
- **Đường đọc (read path)**: chạy mỗi lần bạn gửi tin. Extension tìm các trang liên quan, chọn lọc sự thật, lắp thành khối `<memory_archive>` và tiêm vào prompt của **model chính**, đồng thời cắt bớt nguyên văn cũ đã được biên soạn.

Mọi thứ chạy trong trình duyệt: không có server riêng. Truy xuất dùng engine C++20 biên dịch sang WebAssembly (`vendor/wikicore.wasm`).

```mermaid
flowchart LR
    subgraph Ghi["Đường ghi (nền, theo lô)"]
        A[Nguyên văn tầng F11–F20] --> B[Model phụ trích xuất JSON]
        B --> C[Merger tất định]
        C --> D[Lint: WASM + rp-lint]
        D -->|an toàn| E[(Commit vào Mini-VCS)]
        D -->|rủi ro cao| R[Hàng chờ duyệt]
        R -->|người dùng duyệt| E
    end
    subgraph Doc["Đường đọc (mỗi lần gửi tin)"]
        Q[Tin nhắn mới] --> S[Gọi lại 4 tuyến]
        E -.-> S
        S --> T[Chọn sự thật IDF theo tier]
        T --> U[Lắp memory_archive]
        U --> V[Tiêm vào prompt model chính]
    end
```

---

## 2. Cấu trúc kho ký ức (vault)

Mỗi hội thoại có **một kho riêng** (con trỏ nằm trong `chat_metadata.wikicore`, dưới 2KB). Bên trong là cây file ảo:

| Đường dẫn | Nội dung |
| :--- | :--- |
| `raw/chats/f0011-0020.md` | Nguyên văn đã làm sạch của từng lô, là "chứng cứ gốc" để truy vết |
| `wiki/characters/*.md` | Trang nhân vật |
| `wiki/locations/`, `factions/`, `items/`, `lore/` | Địa điểm, thế lực, vật phẩm, thiết lập |
| `wiki/episodes/*.md` | Trang **Tóm tắt màn** (mỗi lô là một màn) |
| `wiki/arcs/*.md` | Trang **Lưu trữ trọn quyển** (gộp nhiều màn) |
| `wiki/_meta/state.md` | Ảnh chụp trạng thái cảnh hiện tại: thời gian, địa điểm, ai đang có mặt |
| `wiki/_meta/timeline.md` | Dòng thời gian biên niên |
| `wiki/_meta/foreshadowing.md` | Theo dõi phục bút và nghi vấn chưa giải |
| `wiki/_meta/canon.md` | Thế giới quan và thiết luật đã định |

### Trang nhân vật

Mỗi trang có frontmatter YAML (`title`, `aliases`, `status`, `tier`, `summary`, `updated_through`…) và các **tiểu mục cố định**:

| Tiểu mục | Ai ghi | Ghi chú |
| :--- | :--- | :--- |
| Trạng thái hiện tại | `set_state` | Các dòng có khóa: `Trạng thái: …`, `Thể trạng: …`, `Vị trí: …`, `Mục tiêu: …`, `Tiến độ: …`. Giá trị mới **ghi đè** dòng cùng khóa |
| Thiết lập cốt lõi | `set_core` / làm mới chân dung | Thường nên khóa |
| Quan hệ nhân vật | `set_relation` / làm mới chân dung | `[[Tên]]: giá trị (F12)`; bản tổng hợp chân dung có thể thêm nhãn giai đoạn `[[Tên]]: [giai đoạn] …` |
| Ước hẹn chưa thực hiện | làm mới chân dung | Lời hứa, hẹn ước còn treo |
| Sự thật đã biết | `events` (reality = fact) | `[F12] mô tả cite:raw/…#F0012` |
| Ranh giới nhận thức | `add_hearsay` | `[F12][thuật lại từ: X] …`, tức điều nhân vật *nghe nói*, chưa tận mắt thấy |
| Bí mật | `add_secret` | Bị bóc khi dùng chế độ POV |
| Ghi chép phi sự thật | `events` (dream/lie/rumor…) | `[F12][dream] …`, không bao giờ lẫn vào Sự thật đã biết |
| Quá trình đã qua | Lưu trữ/ngân sách | Các sự thật cũ đã được tổng hợp |

> **Quan trọng:** tên tiểu mục là **khóa schema**. Code tìm tiểu mục bằng cách so khớp chính xác tên (ví dụ `heading === 'Sự thật đã biết'`). Đổi tên tiểu mục bằng tay sẽ khiến code không ghi vào được nữa.

---

## 3. Đường ghi chi tiết

Điều phối nằm ở `src/write-path/job-queue.js`.

### Bước 0: Kích hoạt

- **Chế độ tự động** (mặc định): khi số tầng chưa biên soạn ≥ `batchSize + bufferSize` (10 + 4), lấy 10 tầng cũ nhất ra biên soạn. Đệm 4 tầng để bạn còn Roll/sửa các tầng mới nhất mà không làm bẩn Wiki.
- **Thủ công / Đóng băng**: chỉ chạy khi bạn bấm, hoặc không chạy.
- Hội thoại có sẵn > 20 tầng thì **không tự chạy** (tránh tốn phí bất ngờ). Bàn làm việc sẽ gợi ý Hướng dẫn khởi động nguội.

### Bước 1: Cắt nguyên văn (`extractor.js`)

- Đánh số tầng **1-based**: F1 = `chat[0]` (tầng #0 của Tavern).
- Làm sạch: bỏ các thẻ trong danh sách `stripTags` (ví dụ `<think>`, `<comment>`), bỏ tầng hệ thống, giới hạn ký tự mỗi tầng.
- Tầng bị `/hide` **vẫn được biên soạn** (ẩn chỉ để model chính không thấy, không phải để quên).
- Ghi ra `raw/chats/fXXXX-YYYY.md`.

### Bước 2: Model phụ trích xuất

Prompt gồm: quy tắc thể loại (chung / tiên hiệp / đô thị / trinh thám / quần tượng; mặc định là "Chung / Đa thể loại"), **bảng tóm tắt thực thể** (tên chính, biệt danh, trạng thái và quan hệ hiện tại, để model thấy giá trị cũ), nguyên văn lô, và **schema JSON bị khóa** (`LOCKED_EXTRACTION_SCHEMA`):

```json
{
  "batch_id": "F0011-F0020",
  "story_time": {"start": "…", "end": "…"},
  "locations": ["…"],
  "episode_summary": "…",
  "active_cast": ["…"],
  "events": [{"floor": 12, "reality": "fact|dream|imagination|lie|rumor|flashback",
              "actors": [], "witnesses": [], "summary": "…", "importance": 4}],
  "entity_ops": [{"entity": "…", "op": "set_state|set_status|set_core|set_relation|add_hearsay|add_secret", "…": "…"}],
  "new_entities": [{"name": "…", "category": "character|location|faction|item|lore", "aliases": []}],
  "foreshadowing_ops": [{"op": "open|resolve", "id": "fs-001", "text": "…"}],
  "conflicts": [{"entity": "…", "floor": 12, "detail": "…"}]
}
```

Bản Việt hóa thêm chỉ thị: **viết mọi nội dung bằng tiếng Việt, giữ nguyên tên riêng như trong nguyên văn**. JSON bị cắt cụt (do hết token) được `repairTruncatedJson` vá lại, giữ các phần tử còn nguyên vẹn.

Bản Việt hóa gộp ba preset của bản gốc thành **hai chế độ viết**, áp dụng cho mọi bước tổng hợp (trích xuất lô, tổng hợp chân dung nhân vật, tóm tắt trọn quyển). Chế độ luôn được nối vào cuối prompt, kể cả khi bạn tự sửa mẫu:

| Chế độ | Số events/lô | Mỗi mục | Tóm tắt màn | Văn phong |
| :--- | :--- | :--- | :--- | :--- |
| **Gọn** | 3–12 | ≤ 40 từ | 200–350 từ | Kiểu ghi chú: lược hư từ (*thì, là, mà, được, bị, những, các, của…*), dùng ký hiệu → + /, nhưng **giữ** *đã/đang/sẽ/chưa/không/vẫn*, tên riêng, số tầng |
| **Đầy đủ** (mặc định) | 5–20 | ≤ 150 từ | 500–1000 từ | Văn xuôi tự nhiên, giữ nhân quả, lời thoại, thần thái |

Tiếng Việt tốn token hơn chữ Hán khá nhiều cho cùng một lượng nội dung. Bản này **không cắt theo trần token** (để không bị nuốt mất nội dung); muốn tiết kiệm thì chọn chế độ Gọn, vì phần ghi vào Wiki ngắn từ gốc nên phần chèn vào chat cũng ngắn theo. Cấu hình cũ `telegraph` tự chuyển sang Gọn, `rich`/`detailed` sang Đầy đủ.

### Bước 3: Merger tất định (`merger.js`)

Đây là "bộ não" chống ảo giác. Model phụ chỉ **đề xuất**, còn merger quyết định ghi gì vào đâu theo luật cứng:

1. **Chống toàn tri**: sự thật (`fact`) chỉ ghi vào trang của `actors` và `witnesses`. Nhân vật vắng mặt không bao giờ "tự biết" chuyện. Khi đông người, người đứng xem không được nêu trong tóm tắt sẽ không bị nhét sự kiện.
2. **Cách ly phi sự thật**: `dream / imagination / lie / rumor` chỉ vào **Ghi chép phi sự thật**.
3. **Tin đồn**: `add_hearsay` vào **Ranh giới nhận thức** kèm nguồn `[thuật lại từ: X]`.
4. **Khóa**: tiểu mục hoặc cả trang bị khóa thì bỏ qua và ghi log bảo vệ.
5. **Chuẩn hóa**:
   - Tên trường `set_state` được dồn về 5 slot chuẩn (`canonicalStateField`). Ví dụ `sức khỏe` → Thể trạng, `địa điểm` → Vị trí, `status` → Trạng thái. Khóa lạ dài quá 3 từ (hoặc quá 6 chữ Hán) dồn về Trạng thái.
   - Biệt danh → tên chính (theo `aliases` và bảng ánh xạ trong tab Prompt).
   - Khu vực con của địa điểm gộp về địa điểm chính, ví dụ `Thanh Vân Tông · hậu viện` → `Thanh Vân Tông`.
   - `set_status` chỉ nhận `alive / dead / missing / sealed`.
   - Tầng tương đối trong lô (model trả `3` thay vì `363`) được hiệu chỉnh.
6. **Lọc người qua đường**: danh sách đen (mặc định *Người qua đường, Tạp dịch, Tiểu nhị, Đệ tử vô danh*) và các mẫu nhóm vô danh (`hai bảo vệ`, `cô gái tóc đen`, `mèo đen`…) không được tạo trang.
7. **Tín hiệu rủi ro**: tử vong/mất tích, đổi bí mật cốt lõi, quan hệ **đảo chiều thù ↔ bạn** (nhận từ khóa tiếng Việt lẫn tiếng Trung), trang co lại > 30%, xung đột thiết lập.
8. Cập nhật `_meta/state.md`, `timeline.md`, `foreshadowing.md` và tạo trang Tóm tắt màn.

### Bước 4: Lint và duyệt

- **WASM lint** (đồ thị): liên kết gãy, trang mồ côi…
- **rp-lint** (logic RP): người chết hành động lại (`DEAD_ACTOR_REVIVED`, mức ERROR), tầng ngoài khoảng, quan hệ lâu không cập nhật (`STALE_RELATION`)…
- Liên kết gãy được thử phân giải qua biệt danh, tiền tố thân mật (`Tiểu Tuyết` → `Lâm Tuyết`) hoặc gọi tắt (`Tuyết` → `Lâm Tuyết`, khớp **trọn âm tiết**).
- Chính sách duyệt: **tự động** / **chỉ chặn rủi ro cao** (mặc định) / **mọi lô đều duyệt**. Lô bị chặn nằm ở tab *Chờ duyệt* với Diff đỏ xanh. Phải duyệt **theo thứ tự tầng** để lô cũ không ghi đè lô mới.

### Bước 5: Commit và tự ẩn

Lô hợp lệ thành một **commit** trong Mini-VCS. Sau đó, các tầng đã biên soạn và vượt quá đệm `overlap` được **ẩn** khỏi Tavern. Plugin dùng **sổ cái riêng** nên không bao giờ động đến tầng bạn tự `/hide`.

### Bảo trì định kỳ

- **Làm mới tổng hợp chân dung** (`profile-synthesizer.js`): đọc toàn bộ sự thật (gồm lưu trữ), quan hệ hai chiều từ trang người khác và phục bút chưa thu hồi, rồi viết lại 4 mục *Thiết lập cốt lõi / Trạng thái hiện tại / Quan hệ nhân vật / Ước hẹn chưa thực hiện*. Không xóa sự thật gốc nào.
- **Lưu trữ trọn quyển** (`arc-compiler.js`): mỗi 8 màn gộp thành một quyển.
- **Chỉnh lý ngân sách** (`compactor.js`): trang quá dài thì chuyển sự thật cũ sang Quá trình đã qua / Sự thật lưu trữ, nguyên văn, không mất mát.

---

## 4. Đường đọc chi tiết

Điểm vào: `generate_interceptor` (`stWikiCoreGenerateInterceptor`, khai báo trong `manifest.json`) → `ReadPipeline` trong `src/read-path/interceptor.js`.

### 4.1. Gọi lại bốn tuyến

| Tuyến | Nguồn | Đặc điểm |
| :--- | :--- | :--- |
| 1. Gọi tên trực tiếp | Từ điển biệt danh (`alias-matcher.js`) quét tin nhắn lượt này và vài tầng gần | Tất định, ưu tiên cao nhất |
| 2. Đang có mặt | Mục *Nhân vật có mặt hiện tại* trong `state.md` | |
| 3. Truy xuất lai WASM | BM25 + hash vector + cộng điểm **một bước đồ thị** liên kết đôi | Bù chỗ còn trống trong `topK` |
| 4. Việc chưa xong | Phục bút / ước hẹn chưa thu hồi liên quan | **Không chiếm** suất `topK` |

Sắp theo bậc (gọi tên > có mặt > truy xuất), cùng bậc thì theo tier nhân vật (cốt lõi > chủ yếu > phụ), rồi lấy `topK` trang (mặc định 5).

### 4.2. Chọn sự thật trong một trang (`view-renderer.js`)

Trang nhân vật có thể có hàng trăm sự thật, nên chỉ chọn vài mục liên quan nhất:

1. **Tách thuật ngữ** từ câu hỏi lượt này:
   - Chữ Hán: n-gram 2–4 chữ, cắt theo hư từ (`的了着过…`).
   - **Tiếng Việt** (thêm trong bản này): tách âm tiết, cắt tại hư từ (*tôi, là, của, đã, không…*), sinh cụm 1–4 âm tiết. Ví dụ *"Ngọc bội Tàn Nguyệt giờ ở đâu?"* → `ngọc bội tàn nguyệt`, `ngọc bội tàn`, `bội tàn nguyệt`, `ngọc bội`…
   - Mệnh đề chứa từ hỏi (*không, gì, nào, bao nhiêu, nhớ…*) có trọng số cao hơn.
2. **IDF thời gian thực** trên kho sự thật của chính nhân vật đó. Từ xuất hiện ở > 55% sự thật bị hạ gần 0.
3. **Chấm điểm** mỗi sự thật = độ gần (mới hơn thì cao hơn) + điểm chủ đề (IDF × độ dài cụm) + đồng xuất hiện với nhân vật khác. So khớp tiếng Việt **không phân biệt hoa thường** và **khớp trọn từ** (`an` không khớp vào `thanh`).
4. Luôn giữ chốt 2 sự thật mới nhất. Phần còn lại lấy theo điểm.
5. **Câu hỏi hồi cố** (*mấy lần, những gì, tổng cộng, còn nhớ… không, liệt kê…*) nới giới hạn lên tối đa 22 mục và vớt thêm từ trang lưu trữ.
6. **Khử trùng liên trang**: hai nhân vật cùng trải qua một sự kiện thì sự kiện đó chỉ tiêm một lần.
7. Bóc hậu tố `cite:raw/…` khi tiêm (tiết kiệm 15–20% token).

### 4.3. Lắp ghép và tiêm

```
<memory_archive>
[chỉ thị meta: tuân thủ ranh giới nhận thức, không nhắc lại nhãn…]
── Thường trú: canon + state (chèn trọn, không cắt)
── Động: các trang gọi lại (tối đa topK trang; trang nhân vật chọn maxFacts sự thật theo tier, không cắt theo token)
</memory_archive>
```

- **Chế độ GM**: giữ mục Bí mật nhưng kèm nhãn `[Cơ mật tầng tự sự: bản thân nhân vật chưa biết…]`.
- **Chế độ POV**: bóc vật lý mục Bí mật, và bỏ Ranh giới nhận thức của nhân vật không có mặt.
- **Khác nhau ở đâu?** Cả hai đều chống toàn tri. GM dựa vào *lời dặn*: model biết bí mật nên cài phục bút, ám chỉ khéo hơn, nhưng đôi khi vẫn lỡ để lộ. POV dựa vào *không đưa dữ liệu*: model không biết thì không thể lộ, chắc chắn nhất, nhưng không cài phục bút cho bí mật đó được.
- Phi sự thật luôn kèm nhãn `[Không phải sự thật khách quan: …]`.
- Tiêm bằng `setExtensionPrompt`: khối thường trú ở đầu, khối động ở `depth` (mặc định 2).

### 4.4. Cửa sổ nguyên văn bậc thang

Interceptor cắt bản sao mảng chat (**không sửa chat gốc**):

- `windowStart = compiledThrough − overlap`. Ví dụ đã biên soạn tới F30, overlap 4 thì giữ nguyên văn từ F26.
- Trong cùng một lô (20 tầng tiếp theo), `windowStart` **đứng yên**, nên phần đầu prompt không đổi và **Prompt Cache** vẫn trúng.
- Nếu nguyên văn vượt `historyCap` (mặc định 64000 tok; bản gốc 28000 cho tiếng Trung) thì dời theo bước 4 tầng.

---

## 5. Lưu trữ và quản lý phiên bản

- **Backend lưu trữ** (`storage/adapter.js`): store của TauriTavern → IndexedDB → bộ nhớ (dự phòng). API Key nằm trong bảng `secrets` riêng, **không bao giờ** đi vào bản xuất cấu hình hay `.zip`.
- **Mini-VCS** (`storage/mini-vcs.js`), giống Git thu nhỏ:
  - Blob định danh bằng SHA-256 (nội dung trùng thì lưu một lần).
  - Commit = cây file + cha + khoảng tầng + nguồn (`auto` / `manual-edit` / `agent`…).
  - Snapshot chỉ mục WASM giúp quay lui dưới 50ms.
  - Gắn sao để bảo vệ bản sao lưu; GC dọn blob mồ côi (có khóa ghi chống chạy chồng).
- **Rào chống lẫn kho**: khi đổi chat, nếu metadata trỏ sang kho khác hoặc đang bind dở thì **bỏ qua tiêm** lượt đó.
- **Obsidian** (`obsidian-zip.js`): xuất/nhập `.zip` mở được bằng Obsidian (liên kết `[[…]]` dùng được ngay). Nhập gói chỉ có Wiki thì tự giữ `raw/` hiện có.

---

## 6. Trợ lý bảo trì (Agent)

`src/agent/wiki-agent.js`: một vòng lặp tool-use với model phụ. Các công cụ:

| Công cụ | Việc làm |
| :--- | :--- |
| `list_pages` | Liệt kê trang (lọc theo phân loại) |
| `search_wiki` | Tìm trang theo từ khóa |
| `read_page` | Đọc trang; trang dài thì đọc theo tiểu mục/offset, có mục lục tiểu mục |
| `grep_page` | Tìm dòng khớp từ khóa trong trang dài |
| `read_raw` | Đọc nguyên văn các tầng gốc để đối chiếu |
| `replace_text` | Thay chính xác một đoạn (không vượt được khóa tiểu mục) |
| `edit_section` | Viết lại cả một tiểu mục |
| `delete_bullets` | Xóa các dòng chứa đoạn văn chỉ định |
| `delete_page` | Xóa trang người qua đường mồ côi / mảnh trùng (không xóa trang `_meta` hay trang đã khóa) |

Ba mức quyền: **Chỉ đọc kiểm tra** / **Hỏi trước khi sửa** (mặc định, hiện thẻ chờ xác nhận) / **Tự động ghi**. Mỗi lần sửa là một commit, quay lui được.

---

## 7. Các tab giao diện

| Tab | Dùng để |
| :--- | :--- |
| Tổng quan | Xem tiến độ, chạy biên soạn theo khoảng, khởi động nguội, làm mới chân dung, kết quyển |
| Kho Wiki | Duyệt/sửa trang (form thẻ, mã nguồn, xem trước), khóa mục, đổi tên (sửa liên kết đôi toàn kho), gộp trang, phân tier |
| API | Profile, kéo danh sách model, kiểm tra kết nối, proxy CORS |
| Prompt | Thể loại, chế độ viết Gọn / Đầy đủ, kỷ luật tùy chỉnh, thẻ cần bóc, danh sách đen, ánh xạ biệt danh |
| Tiêm & Soi | GM/POV, topK, cửa sổ nguyên văn, phân cấp nhân vật, mô phỏng truy xuất, xem lần tiêm thật lượt trước |
| Duyệt & Lịch sử | Duyệt Diff, khám toàn kho, quay lui, sao lưu, GC |
| Trợ lý | Chat với Agent |

---

## 8. Về bản Việt hóa

### Đã làm

- **Toàn bộ chuỗi** trong 33 file JS của extension (`index.js` + `src/`: UI, prompt gửi model phụ, tên tiểu mục, log, thông báo) được dịch bằng pipeline AST: acorn trích xuất literal/template/comment, rồi splice theo byte-offset. Mỗi chuỗi được acorn kiểm tra riêng, sau đó cả file được parse lại.
- `style.css` (comment và `content:`), `README.md`, `tests/ui-playground.html` (kịch bản demo đổi sang tên Hán-Việt: Lâm Tuyết, Thanh Vân Phong, Tàng Kinh Các…).
- Dấu câu đầu ra chuyển sang ASCII: `：` → `: `, `（F12）` → ` (F12)`, `【giai đoạn】` → `[giai đoạn] `, `、` → `, `.

### Logic đã sửa để chạy được với tiếng Việt

Code gốc giả định nội dung chat là tiếng Trung ở nhiều chỗ. Các chỗ sau đã được **bổ sung nhánh tiếng Việt**; nhánh tiếng Trung vẫn giữ nguyên để kho cũ và chat tiếng Trung vẫn chạy:

| File | Vấn đề gốc | Đã sửa |
| :--- | :--- | :--- |
| `view-renderer.js` | Tách thuật ngữ xóa mọi ký tự ngoài `一-龥a-zA-Z0-9`, nên chữ có dấu bị xóa sạch | Nhánh tách âm tiết tiếng Việt + hư từ + so khớp trọn từ, không phân biệt hoa thường |
| `view-renderer.js` | Nhận diện câu hỏi hồi cố/tiếp nối chỉ có từ khóa Trung | Thêm *mấy lần, bao nhiêu, những gì, tổng cộng, còn nhớ… không, ước hẹn, hứa, kết quả, sau đó…* |
| `view-renderer.js` | Ước lượng token coi chữ có dấu như ASCII | Chữ Latin có dấu tính 0,55 token/ký tự |
| `view-renderer.js` | Tìm mục "có mặt" bằng `includes('在场')` | Thêm `có mặt` |
| `merger.js` | `canonicalStateField` dồn khóa dài > 6 ký tự về Trạng thái, nên "Thể trạng", "Mục tiêu", "Tiến độ" **đều bị gộp sai** | Ánh xạ đồng nhất cho 5 slot + đồng nghĩa tiếng Việt; khóa Latin đo theo số từ (> 3) |
| `merger.js` | Lọc người qua đường, khu vực con, đảo quan hệ chỉ có regex Trung | Thêm mẫu tiếng Việt (khớp trọn tên / trọn từ) |
| `profile-synthesizer.js` | Chọn sự thật "mốc then chốt" chỉ theo từ khóa Trung | Thêm *hứa, đính hôn, phản bội, đột phá, tử vong, bí mật…* |
| `rp-lint.js` | Tên thân mật chỉ hiểu tiền tố `小` | Thêm *Tiểu / A / bé*; gọi tắt tên Latin phải khớp trọn âm tiết |
| `cold-start.js` | Nhận diện chết/mộng trong thẻ tóm tắt cũ chỉ theo Trung | Thêm từ khóa tiếng Việt |

Engine WASM **không cần sửa**: đã kiểm tra BM25 lập chỉ mục tiếng Việt đúng (không phân biệt hoa thường, giữ dấu).

### Lưu ý tương thích

- **Kho tạo bằng bản tiếng Trung không dùng trực tiếp được.** Tên tiểu mục là khóa schema: kho cũ có `## 当前状态`, còn code mới tìm `## Trạng thái hiện tại`. Kết quả là code sẽ tạo tiểu mục mới bên cạnh tiểu mục cũ thay vì ghi vào. Với kho cũ, nên xuất ra Obsidian rồi đổi tên tiểu mục theo [bảng thuật ngữ](thuat-ngu.md) trước khi nhập lại, hoặc khởi động nguội lại từ đầu.
- **BM25 không gộp dấu**: `ngoc boi` (không dấu) không khớp `ngọc bội`. Hãy gõ có dấu, hoặc thêm biệt danh không dấu cho trang quan trọng.
- Model phụ nên đủ giỏi tiếng Việt. Prompt đã yêu cầu viết nội dung bằng tiếng Việt và giữ nguyên tên riêng; nếu nguyên văn chat là tiếng Trung thì tên riêng vẫn sẽ là chữ Hán.

### Kiểm thử

```powershell
node tests/engine-wasm.test.mjs      # engine WASM + hiệu năng nghìn trang
node tests/pipeline.test.mjs         # toàn bộ pipeline (fixture tiếng Trung, tên tiểu mục tiếng Việt)
node tests/vi-localization.test.mjs  # changeset tiếng Việt: merger → lint → BM25 → chọn sự thật → render
```

Cả ba bộ đều qua, và acorn parse sạch toàn bộ 40 khối JS (gồm script trong `ui-playground.html`).
