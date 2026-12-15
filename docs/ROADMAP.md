# Roadmap

Trạng thái: `[ ]` chưa làm · `[~]` đang làm · `[x]` xong. Mỗi mục có **Xong khi** để biết lúc nào dừng.
Khi làm một mục: đọc `CLAUDE.md`, tick checklist ở đây trong cùng thay đổi. Mục đã xong chỉ ghi ngắn; cách chạy nằm
ở `docs/ARCHITECTURE.md`, chi tiết lúc làm nằm trong lịch sử git.

## Đang mở

| Mục | Còn lại |
|---|---|
| 0.3 Hạn mức và chi phí | đo token theo công đoạn trước / sau phần tiết kiệm token trên một video thật |
| 1.2 Agent tự kiểm tra hình | đo trên 3 video thật |
| 1.5 Âm thanh | thư viện nhạc của kênh: chạy thật trên Windows |
| 1.9 Bản sắc riêng của từng kênh | kiểm chứng **Xong khi** (hai kênh khác thể loại) |
| 3.1 Hàng đợi sản xuất | chạy thật qua đêm 3 video trên Windows |
| 3.3 Thumbnail A/B và đa ngôn ngữ | bản ngôn ngữ khác giữ nguyên hình |
| 3.6 Telegram / Slack bot | chạy thật trên Windows |
| 3.8 Chọn agent (Claude Code / Codex) | probe trên Windows, rồi A/B 3 video theo `docs/AB-TEST.md` |
| 1.1, 1.3, 1.4, 1.6, 2.x, 3.2, 3.4, Phase 4 | chưa bắt đầu |

## Phase 0: Chạy ổn trên Windows `[x]`

**Mục tiêu:** làm trọn 3 video 45 phút liên tiếp trong app, mỗi video người dùng can thiệp ≤ 3 lần.

### 0.1 Sửa lỗi chạy thật trên Windows `[x]`
- [x] Gọi `claude` / `py` / `python` qua `.exe` thật, trích dẫn đối số có dấu cách / tiếng Việt
- [x] Git Bash: tự phát hiện (registry, thư mục thường gặp, PATH; không dùng bash của WSL), thiếu thì agent chờ
- [x] Font kèm theo app (`scripts/fonts.mjs`), font nằm trong hash đoạn
- [x] Render multiprocessing `spawn` trên mọi hệ điều hành (Linux đi đúng đường của Windows)
- **Xong khi:** tạo dự án → video hoàn chỉnh trên máy Windows sạch, theo đúng README.

### 0.2 Khôi phục sau sự cố `[x]`
- [x] Mở lại app sau crash: agent `--resume`, lượt bị ngắt tự làm tiếp, công đoạn thành "Bị ngắt"
- [x] Render và tải tư liệu dở dang làm tiếp; file dở / ảnh hỏng được dọn
- [x] Chạy thử trên Windows với agent thật: tắt app / tắt máy giữa từng công đoạn rồi mở lại
- **Xong khi:** tắt app giữa mỗi công đoạn rồi mở lại, việc tiếp tục mà không làm lại phần đã xong.

### 0.3 Hạn mức và chi phí `[~]`
- [x] Tổng lượt / token / thời gian theo dự án; ước tính một video từ các dự án đã bàn giao
- [x] Hết hạn mức là "Chờ hạn mức", không phải lỗi; tự làm tiếp khi đặt lại; "Tiếp tục ngay"
- [x] Token theo công đoạn và theo model (`usage.json` `byStage` / `byModel`), hiện ở dòng dùng của dự án
- [x] Tiết kiệm token: subagent `vidcc-reviewer` xem ảnh thay agent chính (model trong Cài đặt, mặc định Sonnet);
      `ingest.py` (kiểm tra đầu vào, `work/script.txt`, `cues` / `find` thay đọc cả SRT); nén ngữ cảnh khi xong
      công đoạn (chế độ Tự động kết thúc lượt sau analyze, review_assets, plan)
- [x] Tin báo bàn giao của bot kèm chi phí: token, $ quy đổi, % hạn mức 5 giờ và tuần video đã tốn
- [ ] Đo lại trên một video 45 phút thật: token mỗi công đoạn trước / sau
- **Xong khi:** người dùng biết trước một video tốn khoảng bao nhiêu lượt.

### 0.4 Hoàn thiện đóng gói `[x]`
- [x] Icon app, tên hiển thị
- [x] Nút "Gói lỗi" (không có ảnh/video/audio/kịch bản, không có token/mật khẩu)
- [x] Tự cập nhật qua thư mục HTTPS công khai (repo private nên không dùng GitHub Releases, `docs/UPDATES.md`);
      không cài giữa lúc đang chạy; ký số khi có secret `WIN_CSC_LINK`
- **Xong khi:** cài đặt / cập nhật không cần thao tác kỹ thuật.

### 0.5 Chế độ tự động hoàn toàn `[x]`
- [x] `mode: 'guided' | 'auto'` chọn khi tạo dự án; kiểm tra trước khi chạy (`preflight`)
- [x] Playbook "Autonomous mode": tự duyệt chặt hơn, bỏ tư liệu giấy phép chưa rõ, không tốn tiền, không lệch brief
- [x] `state.py approval` không chặn: agent tự trả lời (`answered_by: "agent"`, bắt buộc lý do)
- [x] App tự nhắc làm tiếp; dừng khi thất bại hoặc không tiến triển; hết hạn mức thì chờ
- [x] Trong lúc chạy chỉ xem; "Dừng & chuyển sang thủ công"
- [x] Kết thúc ở `output/` đủ file đã qua kiểm tra, `report.md` có `## Quyết định tự đưa ra`; không tự tải lên
- [x] Làm nét ảnh mờ là bước bắt buộc
- [x] Thiếu / không tải được tư liệu không làm dừng lượt chạy: nguồn khác (thêm `openverse`), rồi hình tự tạo (bản đồ,
      thẻ chữ, sơ đồ, đoạn chuyển động); nguồn bị chặn được báo rõ và để ngỏ truy vấn cho lần sau
- [x] Chạy thật một video 45 phút ở chế độ Tự động với agent thật trên Windows
- **Xong khi:** tạo dự án ở chế độ Tự động rồi không đụng tới, sáng ra có đủ `final.mp4`, thumbnail, mô tả, chương, report.

## Phase 1: Video đẹp hơn, ít phải sửa

### 1.1 Không cần `.srt` (Whisper trên máy) `[ ]`
- [ ] `toolkit/transcribe.py`: faster-whisper, tạo SRT; căn câu theo kịch bản nếu có
- [ ] Ingest: thiếu SRT thì tự chạy, báo tiến độ
- **Xong khi:** chỉ cần kịch bản + audio, thẻ chương vẫn khớp ±0.3 s.

### 1.2 Agent tự kiểm tra hình `[~]`
- [x] `toolkit/review_shots.py`: bảng ảnh theo cảnh kèm lời thoại; gắn cờ, đề xuất, thay ảnh
- [x] Playbook: bước QA chấm từng cảnh trước khi render (bắt buộc ở chế độ tự động)
- [x] `work/qa.json`; tab Cảnh hiện và lọc cảnh bị gắn cờ
- [ ] Đo trên 3 video thật: số cảnh người dùng phải đổi so với trước
- **Xong khi:** số cảnh người dùng phải đổi giảm rõ so với MVP (đo trên 3 video).

### 1.3 Thêm nguồn tư liệu + bộ nhớ đệm chung `[ ]`
- [ ] Nguồn: NDL Digital (Nhật), Internet Archive (phim), Europeana
- [ ] Cache dùng chung giữa các dự án (`<userData>/asset-cache`), không tải lại
- **Xong khi:** đề tài lịch sử Nhật có ≥ 30% ảnh từ nguồn Nhật.

### 1.4 Thư viện preset phong cách `[ ]`
Preset là mặc định của kênh (3.5), dự án chép lại khi tạo.
- [ ] `work/render.json` mở rộng thành preset: font, màu, thẻ chương, phụ đề, grade, chuyển cảnh
      (phần lớn đã có qua `look` của hồ sơ phong cách kênh, 1.9)
- [ ] Thư viện preset trong app; chọn khi tạo dự án
- [ ] "Giống kênh X": agent phân tích vài khung hình mẫu do người dùng cung cấp rồi đề xuất preset
- **Xong khi:** hai video cùng preset nhìn nhất quán mà không phải chỉnh tay.

### 1.5 Âm thanh `[~]`
- [x] Nhạc nền tự soạn theo tâm trạng hoặc bài nhạc của người dùng, tự hạ khi có lời đọc
- [x] Chuẩn hoá loudness −14 LUFS (2 lượt)
- [x] Nhạc nền v2 dễ nghe khi xem lâu (piano + dây, không trầm ù, không "thở")
- [x] Tab Âm thanh: chọn, chỉnh độ to, nghe thử, ghép lại
- [x] Thư viện nhạc của kênh (`<kênh>/music/`, BED/TEN/REV/AFT/STING): agent gắn tâm trạng cho từng chương và chọn
      đoạn nhạc (không lặp hai chương liền nhau), nối có crossfade, đoạn chuyển ở đầu chương, ghi vào report; thư viện
      trống thì không có nhạc, không lỗi
- [x] Màn hình "Quản lý nhạc" (menu ⋮ cạnh Cài đặt): một thư viện cho cả app (hàng trăm đoạn): nhập file / thư mục / kéo thả, tự đo độ dài và độ
      to, đề xuất nhóm để duyệt; bảng ảo hoá, tìm và lọc, sửa hàng loạt, bộ nhạc, đã dùng ở video nào, thanh nghe thử.
      Kênh chỉ chọn bộ nhạc; agent ưu tiên đoạn ít dùng; chép file vào `<kênh>/music/` bằng tay vẫn được nhận
- [ ] Chạy thật trên Windows với 12 đoạn nhạc của The Collateral
- **Xong khi:** bật/tắt nhạc nền theo dự án, âm lượng đều.

### 1.6 Đồ hoạ tạo thêm `[ ]`
- [ ] Dòng thời gian, thẻ số liệu, bản đồ động (đường di chuyển, vùng lan rộng)
- **Xong khi:** agent dùng được ít nhất 3 loại đồ hoạ mới thay cho ảnh trùng lặp.

### 1.7 Intro / outro của kênh `[x]`
- [x] Thư viện intro/outro (nay ở kênh, 3.5); mỗi dự án chọn hoặc không dùng, cảnh báo khi chưa chọn
- [x] Chuẩn hoá clip, nối bằng stream copy, dời mốc chương theo độ dài intro

### 1.8 Làm nét ảnh tư liệu mờ `[x]`
- [x] `enhance.py`: đo độ phân giải thực (độ rộng mép), ưu tiên bản gốc độ phân giải cao, còn lại Real-ESRGAN
      (ONNX qua OpenCV); chỉ làm nét, không tô màu, không mô hình khuôn mặt
- [x] Giữ ảnh gốc; app: nhãn mờ/✨, nút làm nét, so sánh trước/sau, "Dùng ảnh gốc" (được nhớ)

### 1.9 Bản sắc riêng của từng kênh `[~]`
App giữ cơ chế và giới hạn kỹ thuật; gu nằm ở hồ sơ của kênh (mẫu theo thể loại, chép vào từng dự án).
- [x] Hồ sơ phong cách `<kênh>/style/` (`style.json` + `guide.md`), mẫu tài liệu lịch sử và vui tươi; kênh cũ ra video như trước
- [x] Mười mẫu theo thể loại (lịch sử lưu trữ, quân sự, bí ẩn & vụ án, tiểu sử, thiên nhiên & địa lý, khoa học & vũ trụ,
      ru ngủ, kinh tế, thần thoại, giải thích vui nhộn), mỗi mẫu có mô tả; chọn khi tạo kênh hoặc "Để trợ lý chọn"
      (`channel.py template`)
- [x] Playbook trung tính: nguồn tư liệu, tiêu chí loại ảnh, mood nhạc, mô tả theo `guide.md` của kênh
- [x] Diện mạo video theo `look` của kênh (mẫu lịch sử giữ đúng pixel và hash)
- [x] Nhạc nền: bảng âm (`chamber`, `bright`, `ambient`) và mood theo kênh
- [x] Sound effect tự tạo (`sfx.py`): âm nhấn tự đặt theo kế hoạch cảnh + agent thêm theo `guide.md`, trong giới hạn của kênh
- [x] Thư viện sound effect của kênh; tải âm từ Wikimedia Commons / Freesound (chỉ giấy phép kênh cho, có ghi công)
- [x] Thêm nhiều file hoặc cả thư mục vào thư viện âm của kênh một lần (tên theo tên file, bỏ qua file trùng)
- [x] Giao diện: "Phong cách sản xuất" trong trang kênh (nghe thử từng âm tự động); tab Âm thanh có danh sách sound effect
- [x] Trợ lý kênh soạn cả hồ sơ phong cách
- [ ] "Nghe thử kênh" ở trang kênh: 30 giây mở đầu mẫu (nhạc nền theo bảng âm + tâm trạng, kèm các âm tự đặt), cần một lệnh toolkit tạo bản nghe thử
- [x] Thiết kế lại trang ⚙ Kênh: 5 tab theo chủ đề, một thanh Lưu chung (`docs/plans/channel-page-redesign.md`)
- [x] Thumbnail theo thể loại (`thumbnail_ai`, `thumbnail.md` của mẫu phong cách)
- **Xong khi:** hai kênh khác thể loại tạo từ hai mẫu ra video khác hẳn nhau về hình, nhạc, sound effect và giọng
  văn mà không sửa code; kênh cũ ra video giống hệt trước.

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
- [x] Nhiều dự án (thư mục / link Drive, cả dự án chưa bàn giao), chỉ chế độ Tự động, chạy lần lượt; bỏ qua video
      hỏng kèm lý do; thông báo Windows; chạy tiếp sau khi mở lại app. Giữ máy thức là việc của người dùng
- [x] Mọi lượt Tự động đều đi qua hàng đợi (tạo dự án Tự động, "Thử lại", bot): không bao giờ hai video chạy cùng lúc
- [ ] Chạy thật qua đêm 3 video trên Windows
- **Xong khi:** để qua đêm 3 video, sáng ra chỉ còn bước duyệt.

### 3.2 Đăng YouTube `[ ]`
- [ ] OAuth YouTube trong app (giống Drive, tài khoản của kênh); upload resumable, thumbnail, mô tả, chương, phụ đề CC
- [ ] Mặc định **Riêng tư**; công khai/lên lịch chỉ khi người dùng bấm
- **Xong khi:** một nút đưa video lên kênh ở chế độ Riêng tư với đủ metadata.

### 3.3 Thumbnail A/B và đa ngôn ngữ `[~]`
- [x] 2–3 phương án cho Test & Compare (skill `yt-thumbnail`), kiểu headline (chi tiết cụ thể là chữ to nhất)
- [x] Tạo lại hình bằng AI khác (prompt + ảnh tham chiếu, hoặc gọi thẳng API chuẩn OpenAI); chữ và tên kênh vẫn do app chèn;
      "Nhờ agent khoanh nhân vật" (`ai_subject`)
- [x] Người dùng tự sửa chữ ("Sửa chữ…", `text_by: "human"`)
- [x] Không trùng chữ giữa thumbnail và tiêu đề, trừ từ khoá chủ đề
- [ ] Thay audio + phụ đề sang ngôn ngữ khác, giữ nguyên hình (một dự án mới ở kênh khác, tạo từ dự án gốc)
- **Xong khi:** từ một dự án ra được bản thứ hai bằng ngôn ngữ khác mà không render lại phần hình.

### 3.4 Theo dõi sau đăng `[ ]`
- [ ] Đọc lượt xem / tỉ lệ giữ chân (YouTube Analytics), gợi ý điều chỉnh hồ sơ kênh
- **Xong khi:** dashboard dự án hiện số liệu 7 ngày đầu.

### 3.5 Kênh: tầng giữa app và dự án `[x]`
Ba tầng: **app** (máy, tài khoản Claude, hàng đợi chung) → **kênh** (một ngôn ngữ, hồ sơ, mặc định, intro/outro,
tài khoản Google) → **dự án** (đầu vào, brief riêng). Dự án chép cấu hình kênh, không trỏ thẳng vào kênh.
- [x] Bước 1: `channel.json`, dự án trong thư mục kênh, intro/outro theo kênh, hàng đợi theo kênh, chuyển dữ liệu cũ
- [x] Bước 2: hồ sơ thumbnail theo kênh (mẫu `ja` / `en`, 4 bố cục dùng chung, `tests/golden.py`)
- [x] Bước 3: font và chữ trong video theo ngôn ngữ kênh (hash đoạn của kênh cũ không đổi)
- [x] Bước 4: mặc định cho dự án mới, ghi chú cho agent, thư mục Drive và tài khoản Google theo kênh
- [x] Bước 5: trợ lý tạo kênh (`playbook/CHANNEL.md`), màn hình duyệt theo nguồn, sửa tay thắng, kích hoạt khi `channel.py check` đạt
- [x] Đổi ngôn ngữ trong bản nháp kéo theo hồ sơ thumbnail (mẫu `ja` / `en`), để trợ lý không bị kẹt ở `check`
- [x] File nháp hỏng JSON (sửa tay) được báo rõ: file, dòng, cột; không còn báo nhầm "cần bộ công cụ Python"
- **Xong khi:** từ một câu ý tưởng ra kênh dùng được; tạo dự án mới không phải chọn lại gì ngoài đầu vào.

### 3.6 Điều khiển từ xa qua Telegram bot / Slack bot `[~]`
- [x] Telegram (long polling) và Slack (Socket Mode), không mở cổng; token mã hoá; ghép nối một người, chat riêng
- [x] `moi` (một dự án Tự động từ link Drive, từ chối khi có việc đang chạy), `trangthai`, `dung`, `huy`, `tieptuc`
- [x] Thông báo bắt đầu / hết hạn mức / kết thúc; lỗi mạng tự thử lại
- [x] Nút “Tải lên Google Drive” trong tin báo bàn giao (khi dự án có thư mục Drive và tài khoản Google của kênh đã kết nối), bot gửi lại link
- [x] `capnhat`: khởi động lại để cập nhật từ bot (chỉ khi không có việc gì chạy), báo kết quả sau khi mở lại
- [ ] Chạy thật với một bot Telegram trên Windows
- [ ] Chạy thật với một app Slack trên Windows
- Không làm (cố ý): hàng đợi, dự án có duyệt, duyệt tư liệu, nhắn tự do cho agent, gửi file, tải lên YouTube từ bot (Drive chỉ qua nút trong tin báo bàn giao).
- **Xong khi:** từ điện thoại tạo một dự án bằng link Drive, nhận thông báo bắt đầu và bàn giao, không chạm vào máy tính.

### 3.7 Tiêu đề video theo kênh `[x]`
- [x] `output/title.txt` + `titles.json` (phương án, lý do, ai chọn); `description.txt` không còn dòng tiêu đề
- [x] Cấu hình kênh "Tiêu đề video" (hướng dẫn, độ dài, số phương án), trợ lý kênh điền được
- [x] `toolkit/title.py`: kiểm tra độ dài, ký tự, trùng chữ thumbnail; chế độ tự động chỉ bàn giao khi đạt
- [x] Tab Bàn giao: thẻ "Tiêu đề YouTube" (Copy, Chọn, Sửa); lựa chọn của người được giữ
- [x] Bản 1.5.6: `description.txt` tối đa 5000 ký tự, không `<` `>` (giới hạn của YouTube): playbook, chế độ tự động chỉ bàn giao khi đạt, tab Bàn giao đếm ký tự
- **Xong khi:** một video bàn giao có `title.txt` đạt kiểm tra theo cấu hình của kênh, chọn lại / sửa được ở tab Bàn giao.

### 3.8 Chọn agent: Claude Code hoặc Codex `[~]`
Mỗi dự án dùng một agent, chọn khi tạo và cố định khi agent bắt đầu làm; Claude Code vẫn là mặc định. Đề xuất đầy đủ
(mục tiêu, bảo mật, tiêu chí chất lượng, các giai đoạn) nằm ngoài repo, trong tài liệu "Đề xuất: cho phép dùng Codex làm agent".
- [x] Giai đoạn 1: tách `AgentBackend` (`backend.ts`), phần riêng của Claude Code vào `claude.ts`, không đổi hành vi;
      `agentKind` trong Cài đặt và `project.json`, `backend` trong `session.json`; bộ thử phát lại `npm run test:agent`
- [~] Giai đoạn 2: thử Codex (kết quả trong `docs/CODEX.md`)
  - [x] Giao thức `codex app-server`, playbook qua `developerInstructions`, hook (`guard.py`, `notes.py` dùng nguyên),
        nén, mở lại thread, đăng nhập theo `CODEX_HOME` riêng: đọc mã nguồn 0.177.4 và chạy thật với model giả
  - [x] Kịch bản thử trên máy người dùng: `node scripts/codex-probe/probe.mjs` (không cần đăng nhập)
  - [ ] Chạy kịch bản trên Windows: sandbox chặn ghi ngoài dự án, PowerShell (Codex không dùng Git Bash), Python và
        ffmpeg của toolkit, guard.py qua `cmd.exe`, đường dẫn tiếng Việt
  - [ ] Một dự án mẫu 5 phút ra `final.mp4` với Codex thật (cần đăng nhập ChatGPT)
- [~] Giai đoạn 3: Codex trong app
  - [x] Driver Codex (`codex.ts`, `codex app-server`), playbook phụ `playbook/CODEX.md`, subagent và skill cho Codex
  - [x] `guard.py` cho Codex (`--readonly` cho file của kênh), `~/.codex` vào danh sách bảo vệ, `npm run test:guard`
  - [x] Hạn mức Codex ở `limits-codex.json`; bộ thử phát lại cho Codex; chạy thật với `codex app-server` + model giả
  - [x] Mục Codex (thử nghiệm) trong Cài đặt, đăng nhập Codex từ app (`account/login/start`), kiểm tra máy, nhãn
        Codex ở Dự án mới và đầu trang dự án
  - [x] Lỗi "PreToolUse hook exited with code 1" chặn mọi lệnh (thử trên Windows): guard.py đọc đầu vào bằng UTF-8
        (không theo bảng mã của máy), không còn lỗi khi `tool_input` không phải object; lỗi bất ngờ thoát mã 2 kèm
        lý do (Codex bỏ stderr của mọi mã khác); app chạy `guard.py --selftest` như Codex trước mỗi phiên và báo
        lỗi thật lên bảng tin (`codexGuardProblem`)
  - [ ] Chạy thật trên Windows với tài khoản ChatGPT: đăng nhập, một dự án mẫu ra `final.mp4`
- [~] Giai đoạn 4: A/B chất lượng trên 3 video thật, Codex ẩn sau cờ Thử nghiệm (quy trình: `docs/AB-TEST.md`)
  - [x] `scripts/ab/pair.mjs` (một dự án → bản Claude Code + bản Codex cùng đầu vào), `scripts/ab/report.py` (số liệu
        theo bảng nghiệm thu, gói chấm mù X/Y)
  - [ ] Video 1 · [ ] Video 2 · [ ] Video 3 · [ ] Dự án Claude cũ sau nâng cấp
- [~] Giai đoạn 5: phát hành
  - [x] Bản 1.5.0: Codex có trong app sau công tắc **Codex (thử nghiệm)** (mặc định tắt: ai không bật thì app chạy như
        1.4.3); README, ARCHITECTURE, CLAUDE.md cập nhật; review toàn bộ thay đổi và sửa các lỗi tìm được
  - [x] Bản 1.5.1: sửa lỗi hook guard.py của Codex chặn mọi lệnh ("PreToolUse hook exited with code 1")
  - [x] Bản 1.5.2: sửa gốc lỗi "exit 1": Codex mới chạy hook bằng PowerShell, lệnh bắt đầu bằng đường dẫn trong ngoặc kép là lỗi
        cú pháp; nay gọi Python bằng tên trần, thư mục của nó đứng đầu PATH; tự kiểm tra qua PowerShell và cmd.exe
  - [x] Bản 1.5.3: lỗi "blocked by policy" trên Windows: không có sandbox Windows thì Codex từ chối mọi lệnh khi không được hỏi
        người dùng; nay bật sandbox không cần quyền admin (`windows.sandbox = unelevated`), báo trên bảng tin nếu còn
  - [x] Bản 1.5.4: bỏ chữ "thử nghiệm" và công tắc Codex (người dùng đã thử thực tế): chọn agent thẳng trong Cài đặt → Agent
  - [x] Sửa: dự án chạy tự động / trong hàng đợi vẫn ra Claude Code dù đã chọn Codex: agent được chốt khi agent bắt đầu
        làm (theo Cài đặt lúc đó), không phải lúc tạo dự án
  - [x] Bản 1.5.5: chế độ tự động với Codex không còn đòi Claude Code / Git Bash (kiểm tra máy theo agent đang chọn); cài đặt cũ
        giữ lựa chọn Codex; Codex không nhận tên model của Claude; nhãn hạn mức không còn ghi cứng "gói Claude"
- **Xong khi:** một video làm bằng Codex đạt mọi ngưỡng của bảng nghiệm thu so với Claude Code trên cùng đầu vào, và
  dự án Claude cũ chạy tiếp không đổi.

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
