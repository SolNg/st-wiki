# Bảng thuật ngữ ST-WikiCore (Trung → Việt)

Dùng bảng này khi đọc mã nguồn gốc tiếng Trung, khi chuyển một kho cũ sang bản Việt, hoặc khi viết prompt/quy tắc tùy chỉnh. Các mục đánh dấu **khóa** là khóa schema: code so khớp **chính xác** chuỗi này, nên không được đổi tên tùy ý.

## 1. Tiểu mục trang nhân vật (khóa)

| Tiếng Trung | Tiếng Việt |
| :--- | :--- |
| 当前状态 | Trạng thái hiện tại |
| 核心设定 | Thiết lập cốt lõi |
| 人际关系 | Quan hệ nhân vật |
| 未兑现约定 | Ước hẹn chưa thực hiện |
| 已知事实 | Sự thật đã biết |
| 认知边界 | Ranh giới nhận thức |
| 秘密 | Bí mật |
| 非事实记录 | Ghi chép phi sự thật |
| 过往历程 | Quá trình đã qua |
| 关联事件 | Sự kiện liên quan |
| 归档事实 | Sự thật lưu trữ |

## 2. Trang `_meta`, màn và quyển (khóa)

| Tiếng Trung | Tiếng Việt |
| :--- | :--- |
| 当前场景状态快照 | Ảnh chụp trạng thái cảnh hiện tại |
| 当前时间与地点 | Thời gian và địa điểm hiện tại |
| 当前在场角色 | Nhân vật có mặt hiện tại |
| 进行中事件 | Sự kiện đang diễn ra |
| 编年史时间线 | Dòng thời gian biên niên |
| 事件年表 | Niên biểu sự kiện |
| 伏笔与未解悬念追踪 | Theo dõi phục bút và nghi vấn chưa giải |
| 未回收伏笔 | Phục bút chưa thu hồi |
| 已回收伏笔 | Phục bút đã thu hồi |
| 世界观与既定铁律 | Thế giới quan và thiết luật đã định |
| 核心世界观 | Thế giới quan cốt lõi |
| 不可违背铁律 | Thiết luật bất khả vi phạm |
| 幕摘要 | Tóm tắt màn |
| 本幕概况 | Khái quát màn này |
| 客观剧情摘要 | Tóm tắt cốt truyện khách quan |
| 关键事件索引 | Chỉ mục sự kiện then chốt |
| 整卷归档 / 整卷归档摘要 | Lưu trữ trọn quyển / Tóm tắt lưu trữ trọn quyển |
| 来源幕摘要 | Các màn nguồn |

## 3. Slot `set_state` (khóa)

| Tiếng Trung | Tiếng Việt | Đồng nghĩa được tự dồn về |
| :--- | :--- | :--- |
| 状态 | Trạng thái | tình trạng, hiện trạng, tâm trạng, cảm xúc, thân phận, hành tung, status, state… |
| 身体状况 | Thể trạng | sức khỏe, thương tích, vết thương, cơ thể, health… |
| 所在地 | Vị trí | địa điểm, nơi ở, chỗ ở, location… |
| 目标 | Mục tiêu | kế hoạch, chí hướng, dự định, goal… |
| 进度 | Tiến độ | thành tích, tài sản, ước hẹn, cá cược, tu vi, cảnh giới, progress… |

Khóa lạ dài hơn 3 từ (hoặc hơn 6 chữ Hán), hay có dấu `/`, sẽ dồn về **Trạng thái**. Khóa lạ ngắn (ví dụ `Linh lực`) được giữ nguyên.

## 4. Định dạng dòng

| Loại | Bản Trung | Bản Việt |
| :--- | :--- | :--- |
| Trạng thái | `状态：受伤（F12）` | `Trạng thái: bị thương (F12)` |
| Quan hệ | `[[林雪]]：【盟友】信任（F12）` | `[[Lâm Tuyết]]: [đồng minh] tin tưởng (F12)` |
| Sự thật | `[F12] …` | `[F12] …` (không đổi) |
| Phi sự thật | `[F12][dream] …` | `[F12][dream] …` (không đổi, nhãn reality giữ tiếng Anh) |
| Tin đồn | `[F12][转述自:X] …` | `[F12][thuật lại từ: X] …` |
| Phục bút thu hồi | `[fs-001][回收于F12] …` | `[fs-001][thu hồi ở F12] …` |
| Phân cách liệt kê | `、` `；` | `, ` `; ` |

## 5. Phân cấp và giá trị mặc định

| Tiếng Trung | Tiếng Việt |
| :--- | :--- |
| 核心人物 / 主要角色 / 次要配角 | Nhân vật cốt lõi / Nhân vật chủ yếu / Vai phụ |
| 主角 / 角色 (tên mặc định) | Nhân vật chính / Nhân vật |
| 路人 / 杂役 / 店小二 / 无名弟子 (danh sách đen) | Người qua đường / Tạp dịch / Tiểu nhị / Đệ tử vô danh |

## 6. Thuật ngữ chung

| Tiếng Trung | Tiếng Việt | Nghĩa |
| :--- | :--- | :--- |
| 楼 | tầng | Một tin nhắn trong chat (F12 = tầng thứ 12, 1-based) |
| 幕 | màn | Một lô đã biên soạn |
| 卷 | quyển | Nhóm nhiều màn (mặc định 8) |
| 伏笔 | phục bút | Chi tiết cài cắm chờ thu hồi |
| 编译 | biên soạn | Chạy đường ghi cho một lô |
| 副模型 | model phụ | Model rẻ dùng để trích xuất/bảo trì |
| 正名 / 别名 | tên chính / biệt danh | |
| 双链 | liên kết đôi | `[[Tên trang]]` |
| 冷启动 | khởi động nguội | Biên soạn hàng loạt cho chat đã có sẵn |
| 时光机 | Cỗ máy thời gian | Lịch sử commit, quay lui |
| 维护助手 | Trợ lý bảo trì | Agent sửa Wiki |
| 透视镜 | Kính soi | Xem trước nội dung tiêm |
| 工作台 | Bàn làm việc | Cửa sổ chính của extension |
| 待审 / 驳回 | chờ duyệt / bác bỏ | |
| 体检 | khám (toàn kho) | Lint toàn bộ Wiki |
| 小白X | XiaoBaiX | Plugin tóm tắt cũ mà cold-start đọc được |

## 7. Tên các tab

Tổng quan · Kho Wiki · API · Prompt · Tiêm & Soi · Duyệt & Lịch sử · Trợ lý

(Rê chuột lên tab để thấy tên đầy đủ: Tổng quan & Điều phối · Kho tri thức Wiki · Kết nối API · Prompt & Ràng buộc · Tiêm & Kính soi · Chờ duyệt & Cỗ máy thời gian · Trợ lý bảo trì.)
