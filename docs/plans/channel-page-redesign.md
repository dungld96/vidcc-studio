# Plan: thiết kế lại trang ⚙ Kênh

**Trạng thái: đã làm** (bước 1–6). Còn để sau: "Nghe thử kênh" (ROADMAP 1.9).

Ảnh hiện tại: `channel-page-current.png`. Mockup tab Âm thanh: `channel-page-mock-amthanh.png` (dựng bằng CSS của app;
khối "Nghe thử kênh" ở cột phải và khối guide.md trong Âm thanh không làm, xem mục 2 và 5).

## 1. Hiện trạng (kênh VuiTuoi, cửa sổ 1280 px)

Một trang cuộn dài **4.450 px**, 8 khối, khoảng **87 ô nhập**, **5 nút Lưu riêng**:

| Khối | Cao | Ô nhập | Lưu riêng |
|---|---|---|---|
| Thông tin kênh | 213 | 2 | có |
| Nhờ trợ lý chỉnh kênh | 213 | 1 | – |
| Mặc định cho dự án mới | 1065 | 16 | có |
| Phong cách sản xuất | 1298 | 40 | có |
| Thư viện sound effect | 243 | 3 | (thêm/xoá ngay) |
| Thumbnail | 738 | 22 | có |
| Intro / Outro | 220 | 2 | (thêm/xoá ngay) |
| Google Drive | 251 | 1 | có |

Vấn đề chính:

1. **Chia theo file chứ không theo việc người dùng nghĩ.** Mỗi khối ứng với một file (`channel.json` defaults,
   `style/style.json`, `thumbnail/style.json`), nên cùng một chủ đề bị rải ra nhiều nơi:
   - **Nhạc nền** ở 2 chỗ: bật/tắt, tâm trạng, độ to ở "Mặc định"; bảng âm, tâm trạng được phép ở "Phong cách".
   - **Hình video** ở 2 chỗ: phụ đề, hạt phim, chuyển cảnh ở "Mặc định"; màu, vignette, font, màu chữ ở "Phong cách".
   - **Font** ở 2 chỗ: chọn font nằm trong khối *Thumbnail* (nhưng là font của cả video); chọn có chân/không chân
     cho từng loại chữ trong video lại nằm ở "Phong cách".
   - **Sound effect**: cài đặt ở "Phong cách", thư viện ở một khối riêng phía dưới.
2. **5 nút Lưu**: sửa ở hai khối rồi chỉ bấm Lưu một khối thì mất phần kia mà không ai báo. Rời trang cũng mất.
3. **4 ô văn bản dài** (ghi chú, hướng dẫn tiêu đề, guide.md sản xuất, guide.md thumbnail) chiếm phần lớn chiều cao.
4. **Lời giải thích lặp**: "chỉ áp dụng cho dự án tạo sau / Cập nhật theo kênh" có ở 5 khối.
5. **Thao tác nguy hiểm trông như ô chọn thường**: "Đổi sang mẫu…" (thay cả phong cách) là một `<select>` ngay cạnh tiêu đề.
6. **Hai cách nhóm khác nhau**: màn hình duyệt bản nháp (trợ lý) nhóm theo 6 nhóm riêng (`GROUPS` trong
   `ChannelReview.tsx`), trang kênh đang dùng nhóm theo khối khác.
7. Trang hẹp (860 px): ở 1280 px bỏ trống 1/3 bên phải, trong khi xem trước thumbnail lại nằm tận cuối khối.

## 2. Thiết kế mới

### Khung trang

- **Đầu trang** (luôn thấy): tên kênh + trạng thái (Nháp / Đang dùng), ngôn ngữ · số dự án · thư mục, và **một**
  dòng "Sửa ở đây chỉ áp dụng cho dự án tạo sau…". Bên phải: nút **✨ Nhờ trợ lý chỉnh kênh** (mở hộp thoại nhỏ thay
  cho khối hiện tại) và menu **⋯** (mở thư mục kênh, đổi mẫu phong cách…, dùng lại mẫu thumbnail…, lấy thiết lập
  hình & tiếng từ một dự án…, các bản cũ trong `versions/`).
- **5 tab**, cùng kiểu `.tabs` với trang dự án: **Chung · Nội dung · Video · Âm thanh · Thumbnail**. Nhớ tab đang mở
  theo kênh. Tab có thay đổi chưa lưu có chấm vàng.
- **Một thanh Lưu** dính ở đáy, chỉ hiện khi có thay đổi: "Chưa lưu: Âm thanh, Thumbnail · [Bỏ thay đổi] [Lưu]".
  Một lần Lưu ghi mọi file bị đổi (vẫn qua các API hiện có). Rời trang / đổi kênh khi còn thay đổi thì hỏi.
- Trang rộng tới ~1180 px; tab nào có xem trước thì dùng cột phải (dính khi cuộn).

### Nội dung từng tab (mọi ô hiện có đều có chỗ)

| Tab | Gồm | Lấy từ |
|---|---|---|
| **Chung** | Tên, ngôn ngữ · Cách làm mặc định (Có duyệt / Tự động), bản nhẹ 720p · Google: tài khoản riêng, thư mục Drive giao bài | Thông tin kênh; Mặc định; Google Drive |
| **Nội dung** | Mô tả yêu cầu mặc định · Ghi chú cho agent · Tiêu đề video (hướng dẫn, độ dài, số phương án) · Hướng dẫn sản xuất (guide.md) | Mặc định; Phong cách |
| **Video** | Font của kênh (2 font, dùng cho cả video và thumbnail) + font cho từng loại chữ · Màu sắc (bão hoà, ấm/lạnh, vignette) · Màu chữ · Phụ đề, cỡ phụ đề, hạt phim, chuyển cảnh · Intro / Outro | Thumbnail (font); Phong cách; Mặc định; Intro/Outro |
| **Âm thanh** | Nhạc nền: bảng âm, tâm trạng được phép, mặc định bật/tắt, tâm trạng, độ to · Sound effect: tự đặt (▶), âm được dùng (▶ từng âm), mật độ, độ to, âm nền, tải trên mạng · Thư viện âm của kênh | Phong cách; Mặc định; Thư viện sound effect |
| **Thumbnail** | Tên kênh trên ảnh, cách đếm chữ, giới hạn, bố cục, màu, chữ mẫu, guide.md thumbnail, Sửa JSON · Cột phải: **Xem trước** + kết quả `check.py`; font hiện chỉ để xem, kèm link sang tab Video | Thumbnail |

Ghi chú:
- **guide.md sản xuất ở nguyên trong tab Nội dung** (một file, không cắt theo mục). Tab Video và Âm thanh chỉ có một dòng
  "Cách agent dùng … nằm trong Hướng dẫn sản xuất → Nội dung". Mockup có vẽ khối guide trong Âm thanh: bỏ khối đó.
- **Ô văn bản dài** hiện 6–8 dòng đầu, bấm vào thì mở rộng (hoặc mở trình soạn cao hơn), kèm số chữ.
- **Lời giải thích** rút còn một dòng; phần dài đưa vào chú thích ⓘ (title) cạnh tiêu đề mục.
- **Thao tác có hiệu lực ngay** (thêm/xoá âm, intro/outro, đăng nhập Google) nằm trong khung danh sách có ghi rõ
  "có hiệu lực ngay", không đi qua thanh Lưu.
- Tab Âm thanh có thêm **▶ cạnh từng âm** trong "Agent được dùng thêm" (cùng cơ chế `--sample` vừa làm).

### Kênh nháp và bản nháp của trợ lý

- Kênh **nháp**: giữ màn hình duyệt hiện tại (trợ lý, câu hỏi, nguồn của từng mục, Kích hoạt), nhưng xếp các nhóm
  **theo đúng 5 tab** (sửa `GROUPS`), để sau khi kích hoạt người dùng tìm thấy mục ở cùng chỗ.
- Kênh **đang dùng** có bản nháp của trợ lý: một băng thông báo dưới đầu trang "Trợ lý đã soạn bản nháp · Xem & áp
  dụng", mở tab tạm **Bản nháp** (chính màn hình duyệt đó). Không còn chèn panel trợ lý lên đầu trang.

### Không đổi

Không đổi file nào trên đĩa, không đổi hợp đồng (`types.ts`, toolkit, playbook), không đổi API main ↔ renderer ngoài
việc gom lưu. Chỉ là giao diện: dự án và agent không thấy khác biệt. Trang Kênh mới (`NewChannel`) giữ nguyên.

## 3. Các bước làm

Mỗi bước tự chạy được, typecheck qua, chạy thử bằng Playwright trước khi sang bước sau.

1. **Khung trang + tab** (`pages/Channel.tsx`): đầu trang, menu ⋯, hộp thoại "Nhờ trợ lý", 5 tab đặt các khối
   *hiện có* vào tab gần nhất. Chưa tách khối. Rủi ro thấp, trang đã ngắn lại ngay.
2. **Một nguồn trạng thái + thanh Lưu**: hook `useChannelEditor(ch)` giữ 4 phần (thông tin, defaults, style + guide,
   thumbnail + guide) với cờ "đã đổi" từng phần; Lưu gọi `channels.update`, `channels.updateDefaults`, `style.save`,
   `thumbProfile.save` cho phần đổi; báo lỗi theo phần; hỏi khi rời trang.
3. **Tách và xếp lại các khối theo bảng ở trên**: `ChannelDefaultsEditor`, `StyleEditor`, `ThumbProfileEditor` thành
   các mục nhỏ (`VideoLook`, `VideoFonts`, `MusicSection`, `SfxSection`, `ContentSection`…) đọc/ghi qua hook bước 2.
   Font chuyển sang tab Video.
4. **Hoàn thiện**: ô văn bản thu gọn, lời giải thích ⓘ, ▶ cho từng âm, Thumbnail hai cột với xem trước dính,
   trang rộng hơn.
5. **Bản nháp**: `GROUPS` theo 5 tab; băng thông báo + tab tạm "Bản nháp" cho kênh đang dùng.
6. **Tài liệu**: README (mục Kênh), ARCHITECTURE nếu cần, ROADMAP.

## 4. Kiểm tra

- Script Playwright (`_electron.launch` dưới `xvfb-run`): mỗi tab đổi một ô → Lưu → đọc lại đúng file trên đĩa
  (`channel.json`, `style/style.json`, `thumbnail/style.json`, hai `guide.md`); đổi ở hai tab rồi Lưu một lần; Bỏ thay
  đổi; rời trang khi chưa lưu thì bị hỏi; ▶ phát được.
- So sánh: lưu không đổi gì thì các file giống hệt trước (byte), để kênh cũ không bị viết lại vô cớ.
- Chụp ảnh 1280×800 từng tab để duyệt giao diện.
- `npm run typecheck`.

## 5. Đã chốt

1. **Một thanh Lưu chung** cho cả trang (như mục 2), không có nút Lưu riêng từng tab.
2. **"Nghe thử kênh" để sau**: không làm trong lần này (khối ở cột phải của mockup bỏ ra); ghi ở ROADMAP 1.9.
   Nút ▶ cho từng âm vẫn làm.
3. **Tên tab giữ nguyên**: Chung · Nội dung · Video · Âm thanh · Thumbnail.
