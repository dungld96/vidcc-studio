# Roadmap sau MVP

Trạng thái: `[ ]` chưa làm · `[~]` đang làm · `[x]` xong. Mỗi mục có **Xong khi** để biết lúc nào dừng.
Khi làm một mục: đọc `CLAUDE.md`, làm trên nhánh riêng (`feat/<tính-năng>` hoặc `fix/<lỗi>`), cập nhật checklist ở đây trong cùng PR.

## Phase 0: Chạy ổn trên Windows (ưu tiên ngay)

**Mục tiêu:** làm trọn 3 video 45 phút liên tiếp trong app, mỗi video người dùng can thiệp ≤ 3 lần.

### 0.1 Sửa lỗi chạy thật trên Windows `[x]`
- [x] Gọi `claude` / `py` / `python` qua `.exe` thật (không qua shell), trích dẫn đối số khi đường dẫn có dấu cách hoặc tiếng Việt
- [x] Git Bash: tự phát hiện, báo rõ khi thiếu
      (thư mục cài thường gặp, khoá registry của Git for Windows, `git.exe` trên PATH; bỏ qua bash của WSL; Kiểm tra máy chạy thử `bash --version`;
      thiếu thì agent không khởi động mà chờ như khi thiếu bộ công cụ, chế độ Tự động báo trong bước kiểm tra trước khi chạy)
- [x] Font Nhật trên mọi máy: app kèm Noto Serif/Sans JP Bold (`scripts/fonts.mjs`), font nằm trong hash đoạn
- [x] Render multiprocessing (spawn) trên Windows
      (`render.py` dùng `spawn` trên mọi hệ điều hành nên chạy thử trên Linux đi đúng đường của Windows; kết quả giống hệt từng byte với `fork`;
      tiến trình con tự dừng và xoá file dở khi `render.py` chết, không ghi chồng lên lần render sau)
- **Xong khi:** tạo dự án → video hoàn chỉnh trên máy Windows sạch, theo đúng README.

### 0.2 Khôi phục sau sự cố `[x]`
- [x] Mở lại app sau crash: agent `--resume`, công đoạn đang `running` được đánh dấu lại đúng
      (`.vidcc/agent_run.json`; lượt bị ngắt tự làm tiếp; tiến trình sót lại của lần chạy trước bị dừng; công đoạn thành "Bị ngắt")
- [x] Render dở dang tiếp tục từ đoạn chưa xong (đã có cache theo đoạn; cần dọn `.part.mp4`)
      (ai giữ khoá `render` thì dọn file dở; đoạn thiếu `.json` render lại; `mix.m4a` ghi nguyên tử; fsync trước khi đổi tên)
- [x] Tải tư liệu dở dang tiếp tục (đã có `done_queries`; kiểm tra file hỏng)
      (ảnh ghi nguyên tử; ảnh thiếu/hỏng bị bỏ và truy vấn của nó chạy lại; ảnh người dùng đã duyệt chỉ cảnh báo)
- [x] Chạy thử trên Windows với agent thật: tắt app / tắt máy giữa từng công đoạn rồi mở lại
- **Xong khi:** tắt app giữa mỗi công đoạn rồi mở lại, việc tiếp tục mà không làm lại phần đã xong.

### 0.3 Hạn mức và chi phí `[x]`
- [x] Hiện tổng số lượt/token/thời gian theo dự án (từ các `result` event)
      (`.vidcc/usage.json`, phần riêng của từng lượt; ước tính một video theo phút từ các dự án đã bàn giao)
- [x] Bắt `rate_limit_event` / `api_retry`: hiện trạng thái "đang chờ hạn mức", không coi là lỗi
      (% hạn mức 5 giờ / tuần; hết hạn mức thì chờ tới giờ đặt lại rồi tự làm tiếp, giữ cả khi thoát app hay máy ngủ; nút "Tiếp tục ngay")
- **Xong khi:** người dùng biết trước một video tốn khoảng bao nhiêu lượt.

### 0.4 Hoàn thiện đóng gói `[x]`
- [x] Icon app, tên hiển thị
- [x] Nút "Gói lỗi" (log + state + events) để gửi khi gặp sự cố
      (tab Hoạt động: gói của dự án; Cài đặt: gói của app. Một file .zip: log của app (`<userData>/logs/main.log`), kết quả Kiểm tra máy,
      trạng thái, nhật ký hoạt động, log bộ công cụ, các file JSON và danh sách mọi file; không có ảnh/video/audio/kịch bản, không có token/mật khẩu)
- [x] Tự cập nhật (electron-updater + GitHub Releases), ký số nếu có chứng chỉ
      (repo private nên không dùng GitHub Releases: thư mục HTTPS công khai, Cloudflare R2 hoặc máy chủ riêng, `docs/UPDATES.md`;
      tự tải, cài khi thoát app hoặc bấm "Khởi động lại để cập nhật", không cài giữa lúc đang chạy; tag `v*` thì CI tải lên;
      ký số khi có secret `WIN_CSC_LINK`)
- **Xong khi:** cài đặt / cập nhật không cần thao tác kỹ thuật.

### 0.5 Chế độ tự động hoàn toàn `[x]`
Mỗi video chọn **Có duyệt** (như hiện nay) hoặc **Tự động**: agent làm từ đầu vào tới bộ file sẵn sàng đăng
YouTube mà không hỏi ai. Cần 0.2 và 0.3 xong trước (chạy dài không người trông); 1.2 làm song song để bù cho
việc không còn người duyệt.
- [x] `project.json` → `mode: 'guided' | 'auto'` (`types.ts`); chọn khi tạo dự án
      (`autoRun`: bắt đầu, kết quả, lý do, số lần nhắc; màn tạo dự án kiểm tra máy trước khi cho chọn Tự động)
- [x] Kiểm tra trước khi chạy: có audio + SRT, bộ công cụ đã cài, intro/outro đã chọn hoặc ghi rõ không dùng; thiếu thì không cho bật
      (`preflight` trong `src/main/auto.ts`; thiếu thì "Chưa chạy được" kèm lý do, nút Thử lại / chuyển sang có duyệt)
- [x] Playbook mục "Autonomous mode": tự duyệt tư liệu với tiêu chí chặt hơn, bỏ tư liệu giấy phép chưa rõ, không tốn tiền,
      không lệch brief (không làm được thì dừng và báo thất bại kèm lý do); agent biết chế độ qua `VIDCC_MODE`
- [x] `state.py approval` không chặn ở chế độ tự động: agent tự trả lời, ghi `answered_by: "agent"`
      (bắt buộc `--decision` + `--reason`; tab Duyệt hiện nhãn "Agent tự quyết")
- [x] App tự nhắc agent làm tiếp khi hết lượt mà `deliver` chưa xong (có giới hạn số lần); hết hạn mức thì chờ
      (3 lần liền không tiến triển hoặc 40 lần tổng thì dừng "không tiến triển"; công đoạn `failed` thì dừng "thất bại")
- [x] Trong lúc chạy: mọi tab chỉ xem, không chat, không duyệt; nút **Dừng & chuyển sang thủ công** (xác nhận, một chiều)
      (main cũng từ chối mọi thao tác sửa; Xem trước và Hoạt động vẫn dùng được)
- [x] Kết thúc ở `output/` đủ file đã qua kiểm tra; không tự tải Drive, không tự đăng YouTube
- [x] `report.md` có mục "Các quyết định agent tự đưa ra"; sau bàn giao dự án về chế độ thường
      (tiêu đề `## Quyết định tự đưa ra`; thiếu thì app nhắc agent bổ sung trước khi kết thúc)
- [x] Làm nét ảnh mờ là bước bắt buộc: agent chạy `enhance.py . run` sau khi duyệt tư liệu và lại trước khi render
      (ảnh thêm/đổi lúc kiểm tra cảnh); `review_shots.py status` / `enhance.py status` báo ảnh còn chưa làm nét;
      app không kết thúc lượt tự động khi còn ảnh như vậy (`unsharpened` trong `auto.ts`)
- [x] Chạy thật một video 45 phút ở chế độ Tự động với agent thật trên Windows
- **Xong khi:** tạo dự án ở chế độ Tự động rồi không đụng tới, sáng ra có đủ `final.mp4`, thumbnail, mô tả, chương, report.

## Phase 1: Video đẹp hơn, ít phải sửa

### 1.1 Không cần `.srt` (Whisper trên máy) `[ ]`
- [ ] `toolkit/transcribe.py`: faster-whisper, tạo SRT; căn câu theo kịch bản nếu có
- [ ] Ingest: thiếu SRT thì tự chạy, báo tiến độ
- **Xong khi:** chỉ cần kịch bản + audio, thẻ chương vẫn khớp ±0.3 s.

### 1.2 Agent tự kiểm tra hình `[~]`
- [x] `toolkit/review_shots.py`: bảng ảnh theo cảnh kèm lời thoại để agent Read và chấm
      (16 cảnh/bảng, gợi ý ×n / DUP / SOFT / LOCKED; `candidates` + `swap` để thay ảnh, `plan.py` giữ ảnh đã thay)
- [x] Playbook: bước QA chấm từng cảnh (khớp nội dung, hiện đại/sai thời kỳ, trùng lặp) và tự thay
      (trước khi render; bắt buộc ở chế độ tự động)
- [x] Ghi kết quả vào `work/qa.json`; UI hiện cảnh bị gắn cờ
      (tab Cảnh: số cảnh đạt / đã thay / gắn cờ / chưa xem, lọc cảnh bị gắn cờ)
- [ ] Đo trên 3 video thật: số cảnh người dùng phải đổi so với trước
- **Xong khi:** số cảnh người dùng phải đổi giảm rõ so với MVP (đo trên 3 video).

### 1.3 Thêm nguồn tư liệu + bộ nhớ đệm chung `[ ]`
- [ ] Nguồn: NDL Digital (Nhật), Internet Archive (phim), Europeana
- [ ] Cache dùng chung giữa các dự án (`<userData>/asset-cache`), không tải lại
- **Xong khi:** đề tài lịch sử Nhật có ≥ 30% ảnh từ nguồn Nhật.

### 1.4 Mẫu phong cách theo kênh `[ ]`
Preset là mặc định của kênh (3.5), dự án chép lại khi tạo.
- [ ] `work/render.json` mở rộng thành preset: font, màu, thẻ chương, phụ đề, grade, chuyển cảnh
- [ ] Thư viện preset trong app; chọn khi tạo dự án
- [ ] "Giống kênh X": agent phân tích vài khung hình mẫu do người dùng cung cấp rồi đề xuất preset
- **Xong khi:** hai video cùng preset nhìn nhất quán mà không phải chỉnh tay.

### 1.5 Âm thanh `[x]`
- [x] Nhạc nền: tự soạn theo tâm trạng (4 mood, nhấn theo chương) hoặc bài nhạc của người dùng, tự giảm khi có lời đọc (sidechain)
- [x] Chuẩn hoá loudness −14 LUFS (2 lượt)
- [x] Nhạc nền v2 dễ nghe khi xem lâu: piano mộc + dàn dây, không có trầm ù < 70 Hz, không rung/chorus, không chuông ngẫu nhiên; hạ nhạc theo đường âm lượng tính từ lời đọc (bỏ qua chỗ ngắt < 1,2 s) thay cho nén sidechain gây "thở"
- [x] Tab Âm thanh trong app: chọn, chỉnh độ to, nghe thử, ghép lại
- **Xong khi:** bật/tắt nhạc nền theo dự án, âm lượng đều.

### 1.7 Intro / outro của kênh `[x]`
- [x] Thư viện intro/outro trong Cài đặt (thêm, đổi tên, xem thử, xoá, mặc định cho dự án mới)
- [x] Mỗi dự án chọn hoặc không dùng; popup cảnh báo khi tạo dự án / ghép video mà chưa chọn
- [x] Chuẩn hoá clip theo định dạng render, nối bằng stream copy, dời mốc chương theo độ dài intro

### 1.8 Làm nét ảnh tư liệu mờ `[x]`
- [x] `enhance.py`: đo độ phân giải *thực* (độ rộng mép, không bị hạt nhiễu/nền trơn đánh lừa) so với kích thước hiển thị trên khung 1080p, nên bản scan to mà mờ cũng bị phát hiện (`work/assets/quality.json`)
- [x] Ưu tiên bản gốc độ phân giải cao (LoC master/TIFF, Commons original), tự căn đúng vùng cắt (kể cả nửa ảnh stereo)
- [x] Phần còn thiếu: Real-ESRGAN (realesr-general-x4v3, ONNX qua OpenCV, không thêm thư viện); ảnh scan mờ được thu về độ phân giải thực trước rồi mới phóng (trộn nhẹ 60%); quá 3,2× thì không dùng AI mà gắn cờ thay ảnh; chỉ làm nét, không tô màu, không mô hình khuôn mặt
- [x] Giữ ảnh gốc; render dùng bản làm nét qua trường `enhanced`; app: nhãn mờ/✨, nút làm nét, so sánh trước/sau, dùng lại ảnh gốc
- [x] "Dùng ảnh gốc" được nhớ (`enhance_reverted`): lần làm nét sau không làm nét lại ảnh đó

### 1.9 Bản sắc riêng của từng kênh `[~]`
App giữ cơ chế và giới hạn kỹ thuật; gu nằm ở hồ sơ của kênh (bắt đầu từ mẫu theo thể loại, chép vào từng dự án).
Các chỗ đang viết cứng theo kênh đầu tiên (tài liệu lịch sử Nhật):
- [x] Hồ sơ phong cách kênh `<kênh>/style/` (`style.json` + `guide.md`), mẫu theo thể loại (tài liệu lịch sử, vui tươi);
      kênh cũ nhận mẫu tài liệu lịch sử (ra video như trước); chép vào dự án, "Cập nhật theo kênh"
- [x] Playbook trung tính: nguồn tư liệu, tiêu chí loại ảnh, chọn mood nhạc, mô tả/credit theo `guide.md` của kênh
- [x] Diện mạo video: chỉnh màu (ngả sepia), vignette, Ken Burns, màu/font thẻ chương, nhãn tên, phụ đề theo `look` của kênh
      (mẫu tài liệu lịch sử cho đúng từng pixel và đúng hash như trước: không render lại; hạt nhiễu vẫn ở `render.json`)
- [x] Nhạc nền: bảng âm theo kênh (`music.palette`: `chamber` = piano + dây như trước, file nhạc cũ vẫn hợp lệ;
      `bright` = marimba rải, bass gảy, pad mỏng, shaker, nhịp nhanh), mood theo kênh (`music.moods`)
- [x] Sound effect (`toolkit/sfx.py`, `work/sfx.json`): 15 âm tự tạo bằng thuật toán (không mẫu, không vướng bản quyền):
      7 âm nhấn (whoosh, swoosh, boom, riser, pop, ding, click) + 8 nền (tick, heartbeat, wind, rain, sea, fire, rumble, drone).
      Kênh quyết: bật/tắt, âm nào cho mở đầu/thẻ chương/bản đồ/nhãn tên (tự đặt theo kế hoạch cảnh), tối đa bao nhiêu âm nhấn
      mỗi phút, có dùng nền không, âm được dùng, độ to; agent thêm theo `guide.md`, `sfx.py check` giữ giới hạn. `mix.py`: âm nhấn
      theo mức lời đọc, nền tự giảm khi có lời như nhạc; không có sound effect thì bản mix giống hệt trước. Kênh cũ: tắt sẵn
- [x] Thư viện sound effect của kênh (`<kênh>/sfx/`: file của người dùng + âm đã tải lưu lại, chép vào dự án như phong cách; `lib:<id>`)
- [x] Tải sound effect trên mạng (`sfx.py search` / `get`, `toolkit/sfxlib.py`): Wikimedia Commons (không key) và Freesound (key
      trong Cài đặt, mã hoá; agent tìm qua proxy `127.0.0.1` của app nên không thấy key). Chỉ CC0 / PD / CC BY (/ CC BY-SA nếu kênh
      cho), không bao giờ NC hay không rõ; `sfx.py credits` cho phần ghi công trong mô tả; âm tải về chuẩn hoá cùng mức với âm tự tạo,
      nền lặp có crossfade; "Lưu vào thư viện kênh" ở tab Âm thanh
- [x] Giao diện: "Phong cách sản xuất" trong trang kênh (đổi mẫu, hình, nhạc, sound effect, guide.md), chọn mẫu khi tạo kênh;
      tab Âm thanh: mood theo bảng âm của kênh, danh sách sound effect (tắt âm tự động, thêm, chỉnh to nhỏ, khoá, xoá, nghe thử)
- [x] Trợ lý kênh soạn cả hồ sơ phong cách: mục `production` (guide.md), `look`, `music`, `sfx` trong bản nháp (gộp sâu, kiểm tra
      màu/font/bảng âm/âm hợp lệ), nhóm "Phong cách sản xuất" ở màn hình duyệt, kích hoạt thì chép vào kênh
- [x] Thumbnail theo thể loại, không chỉ theo ngôn ngữ: mẫu phong cách mang `thumbnail_ai` (prompt ảnh AI của thể loại) và
      `thumbnail.md` (đoạn "thể loại" gắn vào guide.md thumbnail); áp khi tạo kênh / đổi mẫu, về mẫu lịch sử thì trả lại như mẫu ngôn ngữ
- [x] Chỗ nhỏ: gợi ý tên dự án `JP_HISTORY_…` → `VIDEO_…`; prompt ảnh AI không còn "archival", mặc định trung tính cho ngôn ngữ khác
- **Xong khi:** hai kênh khác thể loại tạo từ hai mẫu ra video khác hẳn nhau về hình, nhạc, sound effect và giọng
  văn mà không sửa code; kênh cũ ra video giống hệt trước.

### 1.6 Đồ hoạ tạo thêm `[ ]`
- [ ] Dòng thời gian, thẻ số liệu, bản đồ động (đường di chuyển, vùng lan rộng)
- **Xong khi:** agent dùng được ít nhất 3 loại đồ hoạ mới thay cho ảnh trùng lặp.

## Phase 2: Tinh chỉnh sâu hơn

### 2.1 Timeline `[ ]`
- [ ] Kéo ranh giới cảnh, tách/gộp cảnh, chỉnh hướng zoom/lia và thời lượng chuyển cảnh
- [ ] Ghi vào `plan.json` (cảnh bị sửa tự khoá)
- **Xong khi:** mọi chỉnh sửa trên timeline được render lại đúng, chỉ ở đoạn bị ảnh hưởng.

### 2.2 Xem trước nhanh `[ ]`
- [ ] Bản nháp 540p trong nền khi sửa; phát ngay đoạn vừa đổi
- **Xong khi:** sửa một cảnh → xem lại trong < 15 s.

### 2.3 Phiên bản `[ ]`
- [ ] Mỗi lần ghép lưu một phiên bản (plan + output); so sánh, quay lại
- **Xong khi:** khôi phục bản trước bằng một nút.

### 2.4 Sửa bằng lời theo cảnh / theo thời điểm `[ ]`
- [ ] Bấm cảnh → ô yêu cầu → agent nhận đúng `shot_id` và chỉ sửa cảnh đó
- [ ] Ghi chú tại thời điểm trên trình phát → gửi hàng loạt cho agent
- **Xong khi:** agent sửa đúng cảnh được chỉ, không đụng cảnh khác.

## Phase 3: Nhiều video và xuất bản

### 3.1 Hàng đợi sản xuất `[~]`
- [x] Thả nhiều thư mục / link Drive; chạy lần lượt; chỉ báo khi cần duyệt
      (đã chốt: chỉ chế độ Tự động; mỗi thư mục/link một dự án, nhập từng cái bằng form như Dự án mới (tên + đầu vào, nút "Thêm dự án"; tên trống thì theo tên thư mục), mô tả dùng chung; thêm được cả dự án đã có nhưng chưa bàn giao, video bị bỏ qua lần trước xếp đầu kèm lý do;
      bấm "Chạy hàng đợi" mới chạy, "Tạm dừng" để video đang chạy làm xong; video thất bại / không tiến triển / chưa chạy được
      thì ghi lý do và bỏ qua; thông báo Windows khi một video xong, bị bỏ qua, và khi cả hàng xong; mở lại app sau sự cố thì chạy tiếp;
      không giữ máy thức: để máy không ngủ là việc của người dùng)
- [ ] Chạy thật qua đêm 3 video trên Windows
- **Xong khi:** để qua đêm 3 video, sáng ra chỉ còn bước duyệt.

### 3.2 Đăng YouTube `[ ]`
- [ ] OAuth YouTube trong app (giống Drive); upload resumable, thumbnail, mô tả, chương, phụ đề CC
- [ ] Mặc định **Riêng tư**; công khai/lên lịch chỉ khi người dùng bấm
- **Xong khi:** một nút đưa video lên kênh ở chế độ Riêng tư với đủ metadata.

### 3.3 Thumbnail A/B và đa ngôn ngữ `[ ]`
- [x] 2–3 phương án thumbnail để chọn / Test & Compare (skill `yt-thumbnail`: phong cách kênh cố định trong `style.json`, tự kiểm tra chuẩn YouTube)
- [x] Tuỳ chọn tạo lại hình bằng AI tạo ảnh khác: prompt + ảnh tham chiếu (`prompt.py`), mang ảnh về để app chèn chữ/tên kênh (`make.py --background`) và kiểm tra (`check.py`); chọn bản dùng chính trong tab Bàn giao
- [x] Thumbnail kiểu headline: chữ to nhất là một chi tiết cụ thể của video (con số / người / hình ảnh), tên sự kiện thành nhãn nhỏ, nền sáng và chỉ làm tối sau chữ; `facts` đối chiếu với phụ đề; prompt AI dùng bản phác bố cục thay cho thumbnail cũ; kiểu cũ giữ làm đối chứng (CTR kiểu cũ ~1% trên kênh)
- [x] Ảnh từ AI khác: spec riêng cho mỗi ảnh, `ai_subject` (vị trí thật của nhân vật) để `check.py` đo đúng chỗ; nút "Nhờ agent khoanh nhân vật" ở tab Bàn giao
- [x] Tuỳ chọn gọi thẳng API tạo ảnh chuẩn OpenAI (Cài đặt → API tạo ảnh: Base URL, API key mã hoá, model): nút "Tạo ảnh ngay" trong hộp thoại AI khác gửi prompt không chữ + ảnh tham chiếu (`/images/edits`, lùi về `/images/generations` khi server không nhận ảnh), kết quả vào như ảnh tự tải lên; cách copy prompt thủ công giữ nguyên
- [x] Người dùng tự sửa chữ của từng phương án (nút "Sửa chữ…" ở tab Bàn giao): app ghi headline / nhãn vào spec với `"text_by": "human"`, dựng lại (cả các bản cùng spec) và chạy `check.py`, không tốn lượt agent; agent không đổi lại chữ đó
- [x] Không trùng chữ giữa thumbnail và tiêu đề, trừ từ khoá chủ đề (nhãn + `topic` của spec; con số chỉ được miễn khi có trong nhãn): `shared_words` trong `thumbprofile.py` (tiếng Nhật: cụm Hán/Katakana ≥ 2 ký tự và con số; ngôn ngữ khác: từ có nghĩa, bỏ từ chức năng). `title.py` đọc chữ thật trên thumbnail (`.layout.json`): lỗi bắt buộc với tiêu đề agent viết so với thumbnail chính, cảnh báo với tiêu đề người chọn và các phương án khác; `check.py` báo khi đã có `output/title.txt`; app chạy lại `title.py check` sau "Sửa chữ" / đổi thumbnail chính
- [ ] Thay audio + phụ đề sang ngôn ngữ khác, giữ nguyên hình
- **Xong khi:** từ một dự án ra được bản thứ hai bằng ngôn ngữ khác mà không render lại phần hình.

### 3.4 Theo dõi sau đăng `[ ]`
- [ ] Đọc lượt xem / tỉ lệ giữ chân (YouTube Analytics), gợi ý điều chỉnh preset
- **Xong khi:** dashboard dự án hiện số liệu 7 ngày đầu.

### 3.7 Tiêu đề video theo kênh `[x]`
- [x] Tiêu đề YouTube là mục bàn giao riêng: `output/title.txt` (chỉ tiêu đề) + `output/titles.json` (các phương án kèm lý do,
      phương án đang dùng, ai chọn, kết quả kiểm tra); `description.txt` không còn dòng tiêu đề (copy thẳng vào ô mô tả)
- [x] Cấu hình kênh "Tiêu đề video": hướng dẫn tạo / chọn tiêu đề (prompt), độ dài tối thiểu – tối đa, số phương án
      (mặc định theo ngôn ngữ: 30–40 ký tự cho ja/zh/ko, 45–70 cho ngôn ngữ khác); dự án chép sang `channel/title.json`,
      theo "Cập nhật theo kênh"; trợ lý kênh điền mục `title` từ phần tìm hiểu kiểu tiêu đề của mảng nội dung
- [x] `toolkit/title.py` (rules / set / pick / check, khoá `title`): độ dài, tối đa 100 ký tự, không `<` `>`, một dòng;
      cảnh báo thẻ 【…】 mở đầu, trùng chữ thumbnail, thiếu phương án. Chế độ tự động chỉ bàn giao khi tiêu đề đạt
- [x] Tab Bàn giao: thẻ "Tiêu đề YouTube" (Copy, số ký tự, các phương án, Chọn / Sửa); lựa chọn của người được giữ
      (`by: human`, agent không thay); bot báo bàn giao kèm tiêu đề
- **Xong khi:** một video bàn giao có `title.txt` đạt kiểm tra theo cấu hình của kênh, chọn lại / sửa được ở tab Bàn giao.

### 3.6 Điều khiển từ xa qua Telegram bot / Slack bot `[~]`
- [x] Cài đặt: nút gạt "Kết nối Telegram bot", token mã hoá, ghép nối bằng mã một lần (5 phút), gửi thử, trạng thái bot
      (`src/main/telegram.ts`; long polling, không mở cổng; chỉ nghe một tài khoản, chat riêng; người lạ không được trả lời;
      ghép nối và vị trí đã đọc ở `<userData>/telegram.json`; đổi sang bot khác thì ghép lại, token gõ sai thì giữ ghép nối)
- [x] `/moi` chỉ tạo dự án **Tự động hoàn toàn** từ link Drive (kiểm tra thư mục có audio + `.srt`), mỗi lần một dự án:
      từ chối khi có bất cứ việc gì chạy (dự án tự động, agent làm việc hoặc chờ hạn mức, hàng đợi, nhập đầu vào, tác vụ);
      `/trangthai`, `/dung` (xác nhận, `auto.handover`), `/huy`; nút bấm dùng một lần, phiên `/moi` hết hạn sau 10 phút
- [x] Thông báo cho mọi lượt chạy tự động: bắt đầu / không chạy được, hết hạn mức, kết thúc; không nhập được đầu vào
- [x] Lỗi mạng thử lại giãn dần, 429 chờ theo Telegram, 401 / 409 lặp lại thì dừng và báo trong Cài đặt; không ghi token vào log
      (gọi Telegram bằng `net.fetch` của Electron nên đi theo proxy / VPN của Windows như trình duyệt; kết nối không được thì gợi ý bật VPN)
- [x] Slack bot (Socket Mode, không mở cổng): cùng lệnh và thông báo với Telegram (`src/main/remote.ts` dùng chung,
      `src/main/slack.ts` lo kết nối), bật được cùng lúc, thông báo tới cả hai
      (2 token mã hoá; app Slack tạo từ manifest có sẵn; báo nhận mọi envelope ngay, bỏ sự kiện trùng, mở socket mới khi Slack
      ngắt hoặc máy thức dậy, Socket Mode bị tắt / token sai thì dừng và báo; chỉ nghe một người, trong tin nhắn riêng)
- [x] Cập nhật app từ bot: lệnh `capnhat` (phiên bản, kiểm tra bản mới), thông báo khi bản mới tải xong, nút
      "Khởi động lại để cập nhật" (xác nhận một lần, chỉ khi không có việc gì chạy, không bao giờ hiện hộp thoại thoát trên PC);
      sau khi mở lại, bot báo đã lên bản mới hay chưa (`<userData>/remote-update.json`). Cần cài kiểu "chỉ mình tôi" (không có UAC)
- [x] `/tieptuc`: chạy tự động lại một dự án đã dừng mà chưa bàn giao (sau `/dung`, thất bại, không tiến triển, chưa chạy được):
      chọn bằng nút, cùng điều kiện từ chối với `/moi`; agent làm tiếp từ các file, công đoạn failed được thử lại (`auto.startFromQueue`)
- [ ] Chạy thật với một bot Telegram trên Windows
- [ ] Chạy thật với một app Slack trên Windows
- Không làm (cố ý): hàng đợi, dự án có duyệt, duyệt tư liệu, nhắn tự do cho agent, gửi file, tải lên Drive / YouTube từ bot.
- **Xong khi:** từ điện thoại tạo một dự án bằng link Drive, nhận thông báo bắt đầu và bàn giao, không chạm vào máy tính.

### 3.5 Kênh: tầng workspace giữa app và dự án `[x]`
Đã chốt hướng: thêm tầng **Kênh** giữa app và dự án. Mọi thứ riêng của một kênh nằm trong cấu hình kênh,
không gắn cứng trong code hay skill. Hiện skill thumbnail gắn cứng với 時代の断面 (`style.json`, nội dung `SKILL.md`,
mô-típ nhát cắt vàng, cách đếm chữ theo ký tự chỉ đúng với tiếng Nhật, danh sách font Nhật), intro/outro mặc định
nằm trong Cài đặt chung, font phụ đề chỉ có bản JP.

**Đã chốt:**
- **Ba tầng.** App (máy, tài khoản Claude): đường dẫn Claude/Python/Git Bash, model, effort, số luồng render, API tạo ảnh,
  Google OAuth client, hàng đợi. Kênh: tên, ngôn ngữ, hồ sơ thumbnail, font, thư viện intro/outro và mặc định, mẫu phong cách
  video (1.4), nhạc/preset âm thanh, brief mặc định, ghi chú cho agent, thư mục Drive giao bài, đăng nhập Google/YouTube.
  Dự án: đầu vào, brief riêng, những gì chỉnh đè lên mặc định của kênh.
- **Một kênh = một ngôn ngữ.** Ngôn ngữ, font và cách đếm chữ là thuộc tính của kênh. Bản tiếng khác của một video (3.3)
  là một dự án mới ở kênh khác, tạo từ dự án gốc.
- **Thư mục:** `<projectsRoot>/<kênh>/channel.json` + file của kênh (font, logo, intro/outro, ảnh mẫu thumbnail) + các thư mục
  dự án của kênh. File là nguồn sự thật; mang cả kênh sang máy khác bằng cách chép một thư mục.
- **Dự án chép cấu hình kênh, không trỏ thẳng vào kênh.** Lúc tạo dự án, phần cấu hình kênh được chép vào dự án (như
  intro/outro đang chép vào `project.json`). Sửa kênh chỉ áp dụng cho dự án mới; dự án cũ đổi theo khi người dùng bấm
  "Cập nhật theo kênh". Nhờ vậy render lại video cũ không âm thầm đổi hình và cache theo hash không vỡ.
- **Agent chỉ đọc bản sao trong dự án,** không được ghi vào cấu hình kênh (deny rule + `guard.py`). Playbook vẫn chung cho mọi
  kênh; kênh chỉ thêm một đoạn ghi chú ngắn (giọng văn, chủ đề nhạy cảm cần tránh, nguồn tư liệu ưu tiên), không đổi cách agent làm việc.
- **Mỗi kênh một đăng nhập Google/YouTube.** OAuth client chung ở tầng app; token theo kênh, mã hoá (safeStorage) trong
  `<userData>/channels/<id>/`, không bao giờ nằm trong thư mục kênh hay dự án; gói lỗi (`bundle.ts`) bỏ qua. Kênh chưa đăng nhập
  riêng thì dùng tài khoản chung.
- **Một hàng đợi chung** (giới hạn gói Pro/Max tính chung cả tài khoản): mỗi mục hiện tên kênh, có bộ lọc theo kênh, tạo hàng
  loạt chọn kênh.

**Bước 1 — Tầng Kênh trong app và trên đĩa**
- [x] `channel.json` (`ChannelConfig` trong `src/shared/types.ts`), tạo / đổi tên / sửa kênh trong app; chọn kênh đang làm việc
- [x] Dự án tạo trong thư mục kênh; `project.json` có `channel` (id + bản sao cấu hình); nút "Cập nhật theo kênh"
- [x] Thư viện intro/outro và mặc định chuyển từ Cài đặt chung sang kênh
- [x] Hàng đợi: tên kênh ở từng mục, bộ lọc, tạo hàng loạt theo kênh
- [x] Chuyển dữ liệu cũ: tạo kênh 時代の断面, chuyển các dự án hiện có vào thư mục của nó; dự án mở lại được, phiên agent
      khởi động lại từ file dự án (`recoveryPrompt`), render không phải làm lại (cache theo nội dung)
- **Xong khi:** hai kênh song song trong app, mỗi kênh có dự án và intro/outro riêng; dự án cũ chạy tiếp bình thường trong kênh 時代の断面.

**Bước 2 — Hồ sơ thumbnail theo kênh**

Đã chốt:
- **Hồ sơ nằm trong thư mục kênh:** `<kênh>/thumbnail/` gồm `style.json` (như hiện nay + `language`, `font_files`, `layouts`,
  `text`, `motif`, `ai.channel` / `ai.headline_font` / `ai.title_font`), `guide.md` (phần viết riêng của kênh: headline mẫu,
  câu sáo cần tránh, cách viết nhãn, đề tài cần tránh), `fonts/` (tuỳ chọn) và `examples/`. Dự án chép nó vào
  `channel/thumbnail/` (agent chỉ đọc).
- **Script tìm hồ sơ theo thứ tự:** `--style` → đi ngược từ file spec tìm `channel/thumbnail/style.json` → hồ sơ mặc định
  kèm skill (mẫu `ja`, không in tên kênh). Script vẫn chạy độc lập; `thumbs.ts` đi cùng đường này. `.layout.json` ghi kênh + hash hồ sơ
  (`check.py` báo khi hồ sơ đã đổi sau lúc dựng ảnh).
- **4 bố cục (`left`, `right`, `split`, `center`) dùng chung cho mọi kênh,** không có nhánh code theo kênh. Hồ sơ chỉ chọn
  bố cục được dùng, màu, font, cỡ chữ và bật/tắt gạch chân. **`split` bỏ hẳn đường chéo vàng, cho mọi kênh.**
- **Mẫu mặc định theo ngôn ngữ:** `ja` (giữ nguyên như 時代の断面: đếm ký tự, headline ≤ 16, dòng ≤ 9, nhãn ≤ 12) và `en`
  (đếm từ: headline ≤ 5 từ, dòng ≤ 3, nhãn ≤ 5; năm tính một từ, dấu câu không tính). Ngôn ngữ khác (kể cả tiếng Việt)
  bắt đầu từ mẫu gần nhất rồi chỉnh trong hồ sơ.

Việc cần làm:
- [x] Ảnh chuẩn: dựng toàn bộ spec trong `examples/` bằng code hiện tại trước khi sửa, giữ làm bài kiểm tra
      (`skills/yt-thumbnail/tests/golden.py`: mọi bố cục, kiểu cũ và mới, ảnh AI, tiếng Nhật/Anh/Việt; so pixel, bố cục, kết quả `check.py`)
- [x] `make.py`: font từ hồ sơ (tên font đóng kèm hoặc file trong `thumbnail/fonts/`), mặt chữ của `.ttc` chọn theo `language`
      (bỏ chọn "JP" viết cứng); gạch chân theo `motif`; bỏ đường chéo của `split`
- [x] `check.py`: đếm theo `text.count` (`chars` / `words`), bộ dấu câu theo ngôn ngữ; đọc số theo ngôn ngữ
      (ja: số kanji, chữ số toàn khổ; en: "6,000" = 6000; vi: "6.000" = 6000, "6,5" = 6.5);
      **kiểm tra mới:** font có glyph cho mọi ký tự trong chữ (không ô vuông, không mất dấu)
- [x] `prompt.py`: mô tả kênh, ngôn ngữ và kiểu font lấy từ `ai` của hồ sơ, không viết cứng "Japanese"
- [x] `prompt.py`: phía chữ không còn là "nền đơn giản (bầu trời, biển, bức tường…)" (ảnh AI ra toàn tường trống) mà là
      bối cảnh thật (`ai.context`, giờ dùng cho mọi bố cục) nhìn xa, mờ nét, có chiều sâu; cấm nền trống / tường phẳng
- [x] `SKILL.md` viết chung cho mọi kênh (10 nguyên tắc, quy trình, spec, quy định YouTube), mở đầu bằng "đọc
      `channel/thumbnail/guide.md`"; phần tiếng Nhật chuyển sang `guide.md` của 時代の断面
- [x] Mẫu hồ sơ `ja` và `en`; 時代の断面 thành hồ sơ đầu tiên (từ `style.json` + phần riêng của `SKILL.md` + `examples/`)
- [x] App: thẻ "Thumbnail" trong trang kênh (màu, font có sẵn hoặc tải lên, giới hạn chữ, gạch chân, sửa `guide.md`,
      xem trước bằng một spec mẫu); kênh mới bắt đầu từ mẫu theo ngôn ngữ hoặc sao chép hồ sơ kênh khác
- [x] Cập nhật `CLAUDE.md` (phong cách kênh nằm trong hồ sơ kênh, không còn ở `style.json` của skill)
- **Xong khi:** `left` / `right` / `center` của 時代の断面 ra giống hệt từng pixel và `check.py` cho kết quả như cũ; `split`
  chỉ khác ở chỗ mất đường chéo; thêm một kênh tiếng Anh chỉ bằng hồ sơ, không sửa code, và thumbnail của nó đạt `check.py`.

**Bước 3 — Font và chữ trong video theo ngôn ngữ kênh**
- [x] App kèm một cặp font sans + serif phủ Latin và tiếng Việt đủ dấu (ví dụ Be Vietnam Pro + Noto Serif, OFL) qua
      `scripts/fonts.mjs`, cạnh bộ Noto JP; kênh nào muốn font riêng thì tải lên thư mục kênh
      (làm cùng bước 2: Be Vietnam Pro ExtraBold + Noto Serif Bold; thumbnail đã dùng, phụ đề / thẻ chương chưa)
- [x] Font phụ đề / thẻ chương / thẻ chữ lấy từ kênh; font vào hash đoạn (`font_signature`)
      (`use_project_fonts` trong `vidcc/common.py`: `font_files` của hồ sơ kênh, một bộ font cho cả thumbnail và video;
      không có thì cặp font đóng kèm theo ngôn ngữ kênh; dự án chưa có kênh vẫn dùng font Nhật như trước)
- [x] Ngắt dòng, nhận đề mục chương (`plan.py`) theo ngôn ngữ kênh thay vì đoán
      (đề mục chương theo ngôn ngữ kênh: ja 第N章/序章/終章, en Chapter/Part/Prologue/Epilogue, vi Chương/Phần/Mở đầu/Kết luận.
      Ngắt dòng giữ cách nhận từng dòng chữ: dòng có chữ Nhật/Trung ngắt theo ký tự, còn lại theo dấu cách; đúng với cả dòng
      chữ Latin trong video tiếng Nhật, và không đổi pixel của video cũ)
- [x] Video của 時代の断面 render lại giống hệt (hash đoạn không đổi)
      (`font_signature` của dự án kênh ja và dự án chưa có kênh giống hệt trước; không phải tăng `"v"`)
- **Xong khi:** một video tiếng Anh và một video tiếng Việt ra đúng chữ, đủ dấu ở phụ đề, thẻ chương và thumbnail.

**Bước 4 — Phần còn lại theo kênh**
- [x] Mẫu phong cách video (1.4) và preset âm thanh là mặc định của kênh
      (`ChannelConfig.defaults.render` / `.audio` → `work/render.json` / `work/audio.json` của dự án mới, chỉ các khoá kênh đặt;
      lấy được từ một dự án của kênh. Thư viện preset và "Giống kênh X" của 1.4 vẫn để ở mục 1.4)
- [x] Brief mặc định và ghi chú cho agent của kênh
      (brief, cách làm, bản nhẹ điền sẵn khi tạo dự án; ghi chú → `channel/notes.md` của dự án, agent đọc từ lời mở đầu /
      playbook, đi theo "Cập nhật theo kênh")
- [x] Thư mục Drive giao bài và đăng nhập Google theo kênh; đăng YouTube (3.2) dùng tài khoản của kênh
      (token riêng `<userData>/channels/<id>/google-token.bin`, không có thì dùng tài khoản chung; nhập, tải lên dùng tài khoản
      của kênh. Đăng YouTube chưa có (3.2): khi làm thì dùng cùng tài khoản này)
- **Xong khi:** tạo dự án mới ở một kênh không phải chọn lại gì ngoài đầu vào.

**Bước 5 — Trợ lý tạo kênh, duyệt và sửa tay**

Đã chốt:
- **Luồng:** ý tưởng → trợ lý hỏi và research → bản nháp đầy đủ → người dùng duyệt và sửa → kích hoạt. Trợ lý là **tuỳ chọn**:
  hộp tạo kênh mặc định "Tạo với trợ lý", bên cạnh "Tự điền" (từ mẫu theo ngôn ngữ hoặc sao chép kênh khác). Cả hai lối
  đi qua cùng một màn hình duyệt và cùng một script kiểm tra.
- **Trợ lý** là một phiên Claude Code trong thư mục kênh, playbook riêng `playbook/CHANNEL.md` (hành vi sản phẩm như
  `AGENT.md`), dùng model và effort của Cài đặt chung, hộp tạo kênh cho chọn model khác.
  - Hỏi người dùng từng câu kèm phương án và khuyến nghị, những gì chỉ họ biết: tên kênh, ngôn ngữ, khán giả, chủ đề,
    giọng điệu, kênh họ thích, điều muốn tránh, logo / màu có sẵn, intro/outro. Câu nào cũng có "Không chắc, trợ lý quyết".
  - Tự research phần còn lại: kênh cùng thể loại, kiểu tiêu đề và thumbnail phổ biến, câu sáo nên tránh, màu và font hợp
    ngôn ngữ, đề tài nhạy cảm. Chỉ dựa trên thông tin công khai (không xem được video, không có số liệu của kênh khác);
    thumbnail kênh khác chỉ để phân tích phong cách, không sao chép.
  - **Tự quyết là một lựa chọn** ("Để trợ lý tự quyết", bật từ đầu hoặc giữa chừng): trợ lý điền hết, mọi mục nó tự chọn
    được đánh dấu là giả định; tên kênh và ngôn ngữ vẫn phải hỏi.
  - Ghi thẳng vào file cấu hình kênh; UI đọc file, không lấy trạng thái từ chat. "Đủ" do script kiểm tra quyết định
    (`channel.py check`: mục trống, sai kiểu, font thiếu glyph cho ngôn ngữ…), trợ lý hỏi tiếp theo những gì script báo thiếu.
  - Dựng 2–3 thumbnail mẫu bằng hồ sơ nháp (ảnh tư liệu nó tự tải) để người dùng thấy diện mạo kênh và góp ý.
- **Màn hình duyệt** gom theo nhóm (Nhận diện, Ngôn ngữ, Thumbnail, Nội dung và giọng văn, Video, Âm thanh, Tài khoản).
  Mỗi mục ghi **nguồn**: người dùng trả lời / trợ lý research (kèm lý do ngắn) / **trợ lý giả định** (tô nổi). Thumbnail
  mẫu nằm ngay trong màn hình. Kênh có hai trạng thái **nháp** và **đang dùng**; chỉ người dùng bấm "Kích hoạt kênh",
  và chỉ khi script kiểm tra đạt.
- **Sửa tay mọi cấu hình:** ô nhập theo loại (màu, font có sẵn hoặc tải lên, số, công tắc, soạn thảo `guide.md` / brief) và
  chế độ sửa JSON. Nháp lưu được cả khi chưa hợp lệ; sửa xong thumbnail mẫu dựng lại ngay.
- **Người sửa tay thì thắng:** mục người dùng sửa được đánh dấu của người dùng (như `status_by: "human"` / `locked`); trợ lý
  không ghi đè mà đề xuất để người dùng nhận hoặc bỏ. Trợ lý biết người dùng vừa sửa gì qua ghi chú (`notifyAgent`).
- **Một người ghi một lúc:** cấu hình kênh có khoá (`withLock` / `hold_lock`); agent đang ghi thì form chỉ đọc, và ngược lại.
- **Sửa kênh đang dùng** vẫn được, kèm lời nhắc chỉ áp dụng cho dự án mới; mỗi lần lưu giữ bản trước (kèm thời điểm) để
  quay lại. Gọi lại trợ lý được bất cứ lúc nào ("Nhờ trợ lý chỉnh kênh").

Việc cần làm:
- [x] `channel.py check` (toolkit, độc lập, `@@vidcc` như các script khác): kiểm tra đủ và hợp lệ, báo từng mục thiếu
      (`toolkit/channel.py`: show / set / keep / check / preview trên bản nháp `<kênh>/assistant/draft/`; đủ = mọi mục có giá trị
      và nguồn, hồ sơ hợp lệ, font vẽ được tên kênh và chữ mẫu, thumbnail mẫu dựng từ hồ sơ hiện tại và đạt `check.py`)
- [x] Nguồn của từng mục (người dùng / research / giả định / sửa tay) lưu cạnh cấu hình kênh; trạng thái nháp / đang dùng
      (`draft/sources.json`; `human.json` do app ghi; kênh mới là `draft`, không tạo được dự án cho tới khi kích hoạt)
- [x] `playbook/CHANNEL.md` + chạy trợ lý trong thư mục kênh (dùng lại `agent.ts`), deny rule + `guard.py` như agent sản xuất
      (`<kênh>/assistant/` là thư mục kiểu dự án `kind: 'channel-assistant'`; câu hỏi qua `state.py approval`; agent không sửa
      thẳng bản nháp, chỉ qua `channel.py`)
- [x] Hộp tạo kênh: "Tạo với trợ lý" / "Tự điền", ý tưởng ban đầu, chọn model, công tắc "Để trợ lý tự quyết"
- [x] Màn hình duyệt theo nhóm, nguồn từng mục, thumbnail mẫu, nút "Kích hoạt kênh"
- [x] Form sửa tay + chế độ JSON, khoá ghi, đề xuất của trợ lý cho mục người dùng đã sửa, giữ bản trước khi lưu
      (khoá `draft`; form chỉ xem khi trợ lý đang làm; "Giữ nguyên" từng mục; bản cũ của kênh vào `<kênh>/versions/` trước mỗi lần
      lưu / áp dụng, giữ 20 bản. Đã chạy thật với trợ lý (Sonnet, tự quyết): từ một câu ý tưởng ra bản nháp đạt check; sửa tay
      brief và màu, nhờ trợ lý đổi chúng thì thành đề xuất, mục khác vẫn đổi; kích hoạt rồi tạo được dự án)
- **Xong khi:** từ một câu ý tưởng, trợ lý ra bản nháp đạt `channel.py check` và thumbnail mẫu đạt `check.py`; người dùng sửa
  vài mục bằng tay, gọi lại trợ lý mà các mục đó không bị đổi, rồi kích hoạt và tạo dự án đầu tiên trong kênh.

## Phase 4: Thành sản phẩm (khi chia sẻ cho người khác)

- [ ] Chế độ API key qua Claude Agent SDK (bắt buộc nếu phân phối cho người khác; không dùng đăng nhập Pro/Max của họ)
- [ ] macOS
- [ ] Làm việc nhóm: người duyệt / người sản xuất, thư viện tư liệu chung
- [ ] Plugin nguồn tư liệu và công cụ media

## Đã có trong MVP

- [x] Tạo dự án từ thư mục máy / Google Drive, agent chạy bằng Claude Code của người dùng
- [x] Nhật ký hoạt động trực tiếp + chat, dừng lượt, tiếp tục phiên
- [x] 8 công đoạn, phê duyệt, thư viện tư liệu (duyệt/loại), sửa cảnh + render phần thay đổi
- [x] Toolkit: LoC/Commons/phim LoC, bản đồ, clip, kế hoạch cảnh, render, ghép, thumbnail
- [x] Upload Drive trực tiếp, bộ cài Windows qua GitHub Actions
