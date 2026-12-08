# ST-WikiCore

Extension trí nhớ dài hạn dạng LLM Wiki thuần frontend, dành cho roleplay tuyến siêu dài trên SillyTavern và TauriTavern (điện thoại). Phiên bản hiện tại `v1.2.2`.

Không cần triển khai dịch vụ backend bên ngoài, cũng không cần build bằng dòng lệnh. Repo đã kèm sẵn engine truy xuất WebAssembly C++20 đơn luồng `vendor/wikicore.wasm`; cài xong, cấu hình API model phụ tương thích OpenAI là dùng được. Mã nguồn engine gốc xem tại [Nanoda16/wikicore](https://github.com/Nanoda16/wikicore).

> Bản này đã được Việt hóa toàn bộ (giao diện, prompt, tên mục Wiki). Xem [docs/vi/cach-hoat-dong.md](docs/vi/cach-hoat-dong.md) để hiểu cách extension hoạt động và [docs/vi/thuat-ngu.md](docs/vi/thuat-ngu.md) cho bảng thuật ngữ.

---

## Tính năng cốt lõi

### 1. Tách đọc/ghi và truy xuất tuyến dài
- **Gọi lại lai bốn đường**: theo thứ tự ưu tiên gộp lần lượt các nhân vật được gọi tên trực tiếp trong lượt này, biệt danh ở các tầng gần và nhân vật đang có mặt, truy xuất lai WASM cùng mở rộng một bước trên đồ thị; ngoài ra gắn thêm một kênh phục bút chưa thu hồi, không chiếm suất số trang `topK`. Truy xuất nghìn trang mất dưới 1ms.
- **Chấm điểm IDF cấp sự thật và mở rộng khi hỏi tổng kết**: tính IDF thời gian thực trong kho sự thật lịch sử của nhân vật, lọc hư từ và tăng trọng số cụm thực từ nhiều chữ. Khi phát hiện câu hỏi hồi cố kiểu "mấy lần, những gì, tổng cộng, còn nhớ không", giới hạn sự thật mỗi trang tự nới lên tối đa 22 mục và tăng ngân sách co giãn cho nhân vật được gọi tên trong lượt.
- **Khử trùng sự thật liên trang và ngân sách phân cấp**: khi gọi lại cùng lúc nhiều nhân vật đồng hành sẽ tự bỏ qua sự kiện trùng. Nhân vật có ngân sách ba cấp cốt lõi / chủ yếu / phụ cùng ba preset một chạm tiết kiệm token / cân bằng / ưu tiên chi tiết; khi tiêm tự bóc hậu tố đường dẫn `cite:` để tiết kiệm 15–20% token.
- **Cửa sổ nguyên văn kiểu bậc thang**: trong cùng một lô ghim cố định điểm đầu nguyên văn `windowStart`, bảo vệ tỉ lệ trúng Prompt Cache. Việc cắt chỉ áp lên bản sao tạm, không sửa hội thoại gốc, kèm Kính soi tiêm thời gian thực.

### 2. Cách ly nhận thức và đường ghi tách đôi
- **Chống toàn tri và cách ly phi sự thật**: sự thật khách quan chỉ ghi vào người trong cuộc cốt lõi và nhân chứng thực sự có mặt; khi đông người tự siết việc ghi cho người đứng xem. Mộng cảnh, tưởng tượng, nói dối và tin đồn được lưu riêng trong "Ghi chép phi sự thật". Hỗ trợ chế độ phục bút GM và chế độ POV nghiêm ngặt — chế độ sau bóc vật lý mục bí mật khi tiêm. Khóa cả trang và khóa mục được bảo vệ toàn chuỗi; biên soạn nền, làm mới chân dung và Trợ lý bảo trì đều không thể vượt quyền viết lại.
- **Làm mới tổng hợp chân dung nhân vật và ước hẹn chưa thực hiện**: tách khỏi việc trích xuất dạng luồng theo từng lô. Hệ thống đọc toàn bộ lịch sử của một nhân vật, quan hệ hai chiều với người khác và phục bút chưa thu hồi, rồi tổng hợp lại trọn khối bốn mục "Thiết lập cốt lõi", "Trạng thái hiện tại", "Quan hệ nhân vật", "Ước hẹn chưa thực hiện", tránh việc trạng thái nhân vật kẹt ở các tầng đầu hoặc ước hẹn nhỏ từ xa xưa bị chìm.
- **Tự ẩn tầng đã biên soạn**: bật mặc định. Sau khi lô thực sự nhập kho hoặc được duyệt thủ công hợp nhất, các tầng cũ vượt quá đệm `overlap` gần nhất sẽ tự bị ẩn. Khi quay lui bằng Cỗ máy thời gian sẽ tự khôi phục phần tầng bị ẩn dư; bàn làm việc cũng có nút khôi phục một chạm. Plugin dùng sổ cái riêng ghi các khoảng do chính nó ẩn, tuyệt đối không động đến các tầng bạn tự `/hide`; đồng thời dùng dấu vân tay tầng biên để phát hiện lệch số do xóa tầng cũ ở giữa.

### 3. Khám toàn kho, Trợ lý bảo trì hội thoại và Cỗ máy thời gian
- **Khám toàn kho liên động Trợ lý bảo trì**: kết hợp khám đồ thị C++, khám logic RP và đối chiếu tóm tắt cũ; có thể chọn tất cả hoặc từng cảnh báo, một chạm chuyển cho Trợ lý bảo trì tra trang, đối chiếu tầng gốc và sửa.
- **Trợ lý bảo trì Wiki dạng hội thoại**: bàn làm việc chat nhiều phiên tích hợp sẵn, ba mức quyền Chỉ đọc kiểm tra / Hỏi trước khi sửa / Tự động ghi. Hỗ trợ đọc trang siêu dài theo từng mục, tìm từ khóa trong trang, thay thế chính xác và xóa mục từ cô lập; mọi thay đổi đều vào Cỗ máy thời gian dưới dạng commit riêng.
- **Cỗ máy thời gian phiên bản, thu hồi lưu trữ và sao lưu**: quay lui về bất kỳ điểm nào trong 50ms, bảo vệ bằng gắn sao, rào chắn chống lẫn kho khi đổi hội thoại, và thu gom rác Blob mồ côi có khóa ghi chống chạy chồng. Xuất được hai loại gói `.zip`: Obsidian Vault đầy đủ hoặc chỉ Wiki; kèm tải giữ sống, chia sẻ hệ thống trên điện thoại và tải tương thích DataURL để chống file 0B. Khi nhập gói chỉ Wiki sẽ tự giữ lớp nguyên văn `raw/` hiện có, và trước khi ghi sẽ hiện popup xem trước số lượng thêm/sửa/xóa.

### 4. Trạng thái gửi ở tiền cảnh và thích ứng di động
- **Thanh tiến độ gửi và bộ đếm chờ**: sau khi gửi tin, ngay phía trên ô nhập hiện tiến độ từng giai đoạn và số giây chờ thực; khi xuất dạng luồng tự đo độ trễ ký tự đầu tiên. Có thể tắt bất cứ lúc nào trong ngăn kéo extension.
- **Thích ứng desktop và điện thoại**: dùng `<dialog>` gốc và bảng màu đen trắng tối giản `light-dark()`, không chiếm thanh trên của Tavern, thích ứng màn dọc điện thoại và chống cuộn xuyên.

---

## Cài đặt

Hỗ trợ TauriTavern trên điện thoại và SillyTavern trên desktop/web:

1. Mở **Extensions** trên thanh trên của Tavern, bấm **Install extension**.
2. Dán địa chỉ repo và xác nhận cài: `https://github.com/Nanoda16/st-wikicore` (hoặc địa chỉ fork bản Việt hóa của bạn).
3. Làm mới trang, rồi mở bàn làm việc bằng một trong các cách:
   - Bấm **Bàn làm việc ký ức ST-WikiCore** trong menu đũa phép ở góc dưới trái ô nhập
   - Bấm nút **WikiCore** trên thanh QR phía trên ô nhập; cũng có thể đồng bộ một chạm vào bộ QR gốc trong ngăn kéo extension để tương thích QR Assistant
   - Gửi lệnh gạch chéo `/wikicore` trong ô chat
   - Mở **ST-WikiCore** trong bảng quản lý extension bên phải để bật/tắt công tắc tổng, nút QR và bộ đếm trên thanh nhập

Nếu cần cài thủ công ngoại tuyến, chép toàn bộ repo vào `SillyTavern/public/scripts/extensions/third-party/st-wikicore` rồi làm mới trang.

---

## Bắt đầu nhanh

### Bước 1: Cấu hình API model phụ
1. Mở bàn làm việc, chuyển sang tab **Kết nối API**.
2. Mặc định dùng kết nối trực tiếp tương thích OpenAI tự định nghĩa; cũng có thể chuyển sang tái dùng Connection Profile hoặc API chính của Tavern:
   - Điền `API Base URL`, chương trình tự thêm `/v1`, tương thích DeepSeek, OpenAI, OpenRouter, SiliconFlow và các gateway trung chuyển.
   - Điền `API Key`; khóa được lưu riêng trong bảng `secrets` cục bộ, mọi bản xuất cấu hình và `.zip` đều loại vật lý khóa ra.
   - Bấm **Kéo danh sách model**, chọn model trích xuất rẻ mà tốt, ví dụ `deepseek-chat`, `gpt-4o-mini` hoặc `gemini-2.5-flash`.
   - Bấm **Kiểm tra kết nối** để xác nhận thông suốt và JSON trả về bình thường, rồi lưu cấu hình.
3. Nếu điện thoại kết nối thẳng gateway bên thứ ba bị lỗi CORS, tick **Chuyển tiếp yêu cầu qua proxy backend của Tavern**.

### Bước 2: Hội thoại mới tự chạy
Khi mở hội thoại mới có không quá 20 tầng hợp lệ, extension sẽ tự dựng kho ký ức ban đầu theo thẻ nhân vật và tên người dùng. Sau đó cứ tích đủ độ dài lô cộng số tầng đệm (mặc định 10 + 4 tầng) là chạy biên soạn tăng dần im lặng ở nền, và sau khi nhập kho sẽ tự ẩn các tầng đầu đã được tóm tắt, đồng thời giữ nguyên văn vài tầng gần nhất làm đệm. Có thể chuyển ba preset độ chi tiết (kiểu điện tín / kiểu tự sự / kiểu chi tiết) và quy tắc thể loại ở tab **Prompt & Ràng buộc**.

### Bước 3: Khởi động nguội cho hội thoại dài có sẵn
Khi chuyển sang hội thoại đã có hàng trăm tầng, extension sẽ không tự ý chạy lô tốn phí; bàn làm việc sẽ nhắc mở **Hướng dẫn khởi động nguội cho hội thoại có sẵn**. Hướng dẫn có thể tự quét thẻ tóm tắt bản cũ làm đầu mối kiểm tra chỉ đọc, và quét trước các thực thể ứng viên. Xác nhận khoảng tầng và độ dài mỗi lô xong là chạy theo lô có điểm dừng, hỗ trợ tạm dừng, tiếp tục, giữ màn hình sáng và tự khôi phục khi quay lại tiền cảnh. Chạy hết xong, nên vào **Tổng quan & Điều phối** chạy một lần **Làm mới tổng hợp chân dung nhân vật**, và trong **Kho tri thức Wiki** đặt nhân vật chính thường trực ở cấp Nhân vật cốt lõi.

---

## Các tab của bàn làm việc

| Tab | Chức năng chính |
| :--- | :--- |
| Tổng quan & Điều phối | Nhật ký chạy thời gian thực, chế độ tự động/thủ công/đóng băng, biên soạn theo khoảng, công tắc tự ẩn tầng và khôi phục, làm mới chân dung nhân vật, lưu trữ trọn quyển |
| Kho tri thức Wiki | Truy xuất phân loại toàn kho, sửa hai chế độ form thẻ và mã nguồn, phân cấp độ quan trọng nhân vật, khóa cả trang và khóa mục, gập danh sách sự thật dài |
| Kết nối API | Quản lý nhiều Profile, kéo model, kiểm tra kết nối, lùi khi bị giới hạn 429 và proxy backend của Tavern |
| Prompt & Ràng buộc | Ba preset độ chi tiết, quy tắc thể loại, kỷ luật biên soạn tùy chỉnh, thẻ làm sạch nội dung, danh sách đen người qua đường và ánh xạ tên chính – biệt danh |
| Tiêm & Kính soi | Chế độ GM và POV, cửa sổ bậc thang và thanh trượt ngân sách, ngân sách phân cấp nhân vật, mô phỏng truy xuất và xem lần tiêm thật của lượt trước |
| Chờ duyệt & Cỗ máy thời gian | Duyệt tuần tự Diff đỏ xanh rủi ro cao, khám toàn kho một chạm và chuyển cho Trợ lý bảo trì, quay lui phiên bản, GC khối mồ côi, trao đổi gói nén Obsidian |
| Trợ lý bảo trì | Tra lỗi và sửa dạng hội thoại, đọc trang dài theo phân trang, tìm trong trang, tra tầng gốc và ghi theo quyền |

---

## Kiểm thử cục bộ

```powershell
# Chạy test engine wikicore.wasm đơn luồng và test hiệu năng nghìn trang
node tests/engine-wasm.test.mjs

# Chạy test đầy đủ: lưu trữ, Mini-VCS, pipeline đọc/ghi, chống lẫn kho, tự ẩn, GC và Trợ lý bảo trì
node tests/pipeline.test.mjs
```

Nếu cần debug giao diện trong trình duyệt, dùng một static server trả đúng MIME type cho `.mjs` và `.wasm` để mở `tests/ui-playground.html`.
