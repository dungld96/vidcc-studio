# VidCC Studio

Ứng dụng desktop (Windows) sản xuất video tài liệu bằng AI. Bạn đưa đầu vào (kịch bản, audio thuyết minh, phụ đề .srt), mô tả yêu cầu như khi giao việc cho Claude, và **Claude Code chạy ngay trên máy bạn** (dùng gói Pro/Max đã đăng nhập) để tìm tư liệu, dựng video và bàn giao. App cho bạn theo dõi từng bước, duyệt tư liệu, sửa từng cảnh và chỉ render lại phần thay đổi.

> Quy trình trong app đúc kết từ lần làm video *日露戦争の真実* (45 phút): đọc kịch bản → tìm ảnh/phim tư liệu phạm vi công cộng (Library of Congress, Wikimedia Commons) → tự tạo bản đồ cho đoạn thiếu → lên danh sách cảnh khớp phụ đề → dựng video (Ken Burns, thẻ chương, chú thích tên, phụ đề in hình) → ghép audio → thumbnail, mô tả YouTube → tải lên Drive.

## Màn hình chính

| Khu vực | Làm gì |
|---|---|
| **Kênh** | Chọn kênh ở thanh trên cùng; **⚙ Kênh** để sửa cấu hình kênh (xem mục *Kênh*) |
| **Dự án** | Dự án của kênh đang chọn, tiến độ 8 công đoạn, việc đang chờ bạn; dự án chưa thuộc kênh nào thì chuyển vào một kênh |
| **Hoạt động** | Agent đang làm gì (lời nói, lệnh, file), khung chat để chỉnh hướng giữa chừng, dừng lượt / tắt agent; agent đã dùng bao nhiêu lượt, token, thời gian |
| **Duyệt** | Các quyết định agent cần bạn (ví dụ duyệt thư viện tư liệu), trả lời kèm ghi chú |
| **Tư liệu** | Lưới ảnh/clip: lọc theo chủ đề/trạng thái, loại/giữ hàng loạt, xem nguồn & giấy phép |
| **Cảnh** | Danh sách cảnh theo thời gian với lời thoại: đổi ảnh, sửa chú thích tên, xem khung hình, **Lưu & render phần thay đổi**; kết quả agent tự kiểm tra từng cảnh (đạt / đã thay / gắn cờ kèm lý do), lọc cảnh bị gắn cờ |
| **Âm thanh** | Nhạc nền tự soạn theo tâm trạng của kênh hoặc bài nhạc của bạn, sound effect (tắt, thêm, chỉnh to nhỏ, khoá), nghe thử, ghép lại |
| **Xem trước** | Phát bản hoàn chỉnh, nhảy theo chương, xem từng đoạn đã render |
| **Intro/Outro** | Thư viện intro/outro của từng kênh (**⚙ Kênh**), mỗi dự án tự chọn hoặc không dùng; cảnh báo khi chưa chọn |
| **Bàn giao** | File đầu ra, ghép lại, tải lên Google Drive, copy mô tả YouTube |

## Cài đặt trên Windows

1. **Claude Code**: cài theo hướng dẫn chính thức, mở terminal chạy `claude` một lần để **đăng nhập bằng tài khoản Pro/Max**.
2. **Git for Windows** (<https://git-scm.com>): Claude Code trên Windows cần Git Bash.
3. **Python 3.12 hoặc 3.13** (<https://python.org>), nhớ tick *Add python.exe to PATH*. Bộ công cụ cài đúng các phiên bản đã kiểm (numpy, pillow, opencv ghim trong `toolkit/requirements.txt`, có kiểm mã băm).
4. Cài **VidCC Studio**:
   - Tải bộ cài `VidCC-Studio-Setup-x.y.z.exe` từ máy chủ cập nhật (`https://<địa-chỉ>/latest.yml` ghi tên bộ cài mới nhất) hoặc từ tab **Actions** của repo này (workflow *Build Windows installer* → Artifacts, chỉ giữ vài ngày), hoặc
   - tự build (mục bên dưới).

   Sau đó app tự cập nhật: tự tải bản mới, cài khi bạn thoát app hoặc bấm **Khởi động lại để cập nhật** (nút trên thanh trên cùng, hoặc Cài đặt → Cập nhật). Bản mới không bao giờ tự cài giữa lúc agent hay hàng đợi đang chạy. Dựng máy chủ cập nhật và phát hành bản mới: [`docs/UPDATES.md`](docs/UPDATES.md).
5. Mở app → **Cài đặt** → bấm **Kiểm tra lại** → **Cài bộ công cụ Python**. App tạo một môi trường Python riêng và cài numpy, pillow, opencv đúng phiên bản. Sau khi cập nhật app, nếu mục Kiểm tra máy báo *Bộ công cụ cần cập nhật* thì bấm cài lại. Bộ công cụ chỉ chạy bằng môi trường riêng này: khi chưa cài, các thao tác cần nó báo lỗi rõ ràng và agent chờ (dự án *Tạo & bắt đầu* tự chạy ngay khi cài xong).
6. (Tuỳ chọn) **Google Drive**: xem mục bên dưới.

### Tự build

```powershell
git clone https://github.com/dungld96/vidcc-studio
cd vidcc-studio
npm install
npm run dev        # chạy thử
npm run dist:win   # tạo bộ cài trong release/<version>/ (không tự cập nhật; bản phát hành do CI build, xem docs/UPDATES.md)
```

## Cách dùng

Lần đầu: tạo một kênh (mục **Kênh** bên dưới); dự án mới thuộc kênh đang chọn.

Đầu vào cần có: audio thuyết minh (`.mp3/.wav/.m4a`) và **phụ đề `.srt` khớp audio** (thời gian lấy từ SRT); kịch bản (`.txt/.md/.docx`) giúp agent hiểu nội dung và chia chương.

1. **+ Dự án mới** → đặt tên → chọn **thư mục trên máy** hoặc dán **link thư mục Google Drive** (giống thư mục "Kịch bản" có `.txt`, `_full.mp3`, `_full.srt`).
2. Viết **mô tả yêu cầu**, ví dụ: *"Đọc kịch bản, tìm ảnh/clip tư liệu phù hợp, đoạn nào thiếu thì tạo thêm, dựng video khớp kịch bản, ghép audio để đăng YouTube. Tham khảo kênh …"*.
3. **Tạo & bắt đầu**: app nhập dữ liệu và khởi động agent. Theo dõi ở tab **Hoạt động**. Bạn có thể nhắn cho agent bất cứ lúc nào.
4. Khi agent xin duyệt tư liệu (tab **Duyệt** sáng lên), vào **Tư liệu** loại các ảnh không ưng, rồi bấm **Approve**.
5. Sau khi có video, vào **Cảnh** để tinh chỉnh: bấm ảnh thu nhỏ để đổi tư liệu, sửa chú thích, **Lưu & render phần thay đổi**. Chỉ các đoạn ~75 giây bị ảnh hưởng được render lại. Cảnh bạn sửa được **khoá**: agent và "Lập lại kế hoạch" sẽ giữ nguyên.
6. **Bàn giao**: `final.mp4` (chất lượng gốc), `final_light.mp4` (bản nhẹ 720p để xem trước, nếu bật khi tạo dự án hoặc ở tab Bàn giao), `thumbnail.jpg`, `title.txt` (tiêu đề YouTube), `description.txt` (mô tả YouTube, không kèm tiêu đề: copy nguyên khối vào ô mô tả), `chapters.txt`, `report.md`. Chọn file → **Tải lên Google Drive**.
   - **Tiêu đề YouTube**: agent viết vài phương án theo mục **Tiêu đề video** của kênh (⚙ Kênh → Nội dung: hướng dẫn tạo / chọn tiêu đề, độ dài, số phương án), chọn một và kiểm tra độ dài. Thẻ **Tiêu đề YouTube** ở tab Bàn giao có nút Copy riêng, số ký tự, các phương án kèm lý do: bấm **Chọn** để đổi sang phương án khác hoặc **Sửa** để tự gõ. Tiêu đề bạn chọn hay sửa là của bạn: agent không đổi nữa.

### Kênh

Mỗi video thuộc một kênh; kênh giữ mọi thứ riêng của nó: ngôn ngữ, mặc định cho dự án mới, hồ sơ thumbnail, phong cách sản xuất (hình, nhạc, sound effect), cách đặt tiêu đề, thư viện intro/outro, tài khoản Google và thư mục Drive giao bài. Dự án chép cấu hình kênh lúc tạo; sửa kênh sau đó chỉ tới dự án cũ khi bấm **Cập nhật theo kênh**.

- **+ Kênh mới** (ô Kênh trên thanh trên cùng):
  - **Tạo với trợ lý**: mô tả ý tưởng kênh vài câu; trợ lý (Claude Code của bạn) hỏi những gì chỉ bạn biết (từng câu, có phương án và khuyến nghị, ở mục câu hỏi), tự tìm hiểu phần còn lại và điền đủ cấu hình vào một bản nháp. Bật **Để trợ lý tự quyết** thì nó chỉ hỏi tên và ngôn ngữ.
  - **Tự điền**: bản nháp bắt đầu từ mẫu theo ngôn ngữ.
  - **Phong cách sản xuất** bắt đầu từ một mẫu theo thể loại: lịch sử (tư liệu lưu trữ), lịch sử quân sự, bí ẩn & vụ án có thật, tiểu sử nhân vật, thiên nhiên & địa lý, khoa học & vũ trụ, kể chuyện ru ngủ, kinh tế & kinh doanh, thần thoại & truyền thuyết, giải thích vui nhộn. Mỗi mẫu có màu hình, font, bảng nhạc, sound effect và hướng dẫn cho agent riêng; khi tạo với trợ lý có thể **Để trợ lý chọn theo ý tưởng**. Sau đó mọi thứ vẫn sửa được ở trang kênh.
- **Màn hình duyệt** cho xem từng mục theo nhóm kèm nguồn (bạn trả lời / trợ lý tìm hiểu / trợ lý giả định, tô vàng / bạn sửa); sửa tay hoặc **Giữ nguyên** từng mục, xem thumbnail mẫu, nhận hoặc bỏ đề xuất của trợ lý cho mục bạn đã sửa. **Kích hoạt kênh** chỉ bật khi bản nháp đủ.
- Kênh đang dùng: **⚙ Kênh** chia 5 tab: **Chung** (tên, ngôn ngữ, cách làm, Google Drive), **Nội dung** (mô tả yêu cầu, ghi chú cho agent, tiêu đề, hướng dẫn sản xuất), **Video** (font, màu sắc, phụ đề, intro/outro), **Âm thanh** (nhạc nền, sound effect và ▶ nghe thử từng âm, thư viện âm: thêm từng file, nhiều file hoặc cả thư mục một lần), **Thumbnail** (hồ sơ thumbnail, xem trước). Sửa ở nhiều tab rồi bấm **Lưu** một lần ở thanh dưới cùng; tab có thay đổi chưa lưu có chấm vàng, rời trang khi chưa lưu thì app hỏi. Thêm/xoá file (intro/outro, thư viện âm) và đăng nhập Google có hiệu lực ngay. Mỗi lần lưu, bản cũ được giữ trong `<kênh>/versions/`.
- **Nhờ trợ lý chỉnh kênh** (đầu trang): trợ lý làm trên bản nháp, xem và áp dụng ở tab **Trợ lý**. Menu **⋯**: đổi mẫu phong cách sản xuất, dùng lại mẫu thumbnail.
- Bản cài từ trước khi có kênh tự chuyển mọi dự án và thư viện intro/outro vào một kênh ở lần mở đầu tiên.

### Chế độ tự động hoàn toàn

Khi tạo dự án, chọn **Cách làm → Tự động hoàn toàn** nếu không muốn duyệt từng bước.

- Trước khi chạy, app kiểm tra máy (Claude Code, bộ công cụ, Git Bash) và đầu vào (audio, phụ đề .srt); thiếu thứ gì thì báo rõ, sửa xong bấm **Thử lại**.
- Agent tự duyệt tư liệu theo tiêu chí chặt hơn, không dùng tư liệu giấy phép chưa rõ, không tốn tiền, và ghi mọi quyết định thay bạn vào `output/report.md` (mục *Quyết định tự đưa ra*) và tab **Duyệt** (nhãn *Agent tự quyết*).
- Bạn **chỉ xem được**: không nhắn, không duyệt, không sửa. Muốn can thiệp thì bấm **Dừng & chuyển sang thủ công**.
- Agent hết lượt giữa chừng thì app tự nhắc làm tiếp; hết hạn mức thì chờ rồi làm tiếp; agent báo không làm được hoặc nhiều lần không có tiến triển thì dừng và trả dự án cho bạn kèm lý do.
- Xong, dự án về chế độ có duyệt; tải lên Drive vẫn do bạn bấm (trên máy tính, hoặc nút trong tin báo bàn giao của bot).

### Hàng đợi sản xuất (nhiều video qua đêm)

Trang **Dự án** có khu vực **Hàng đợi sản xuất**:

1. **+ Thêm video**: điền tên dự án và đầu vào (thư mục trên máy hoặc link Google Drive) như khi tạo dự án mới, bấm **+ Thêm dự án**; lặp lại cho từng video (tên trống thì theo tên thư mục; chọn nhiều thư mục hoặc dán nhiều link một lần thì mỗi cái vào danh sách ngay). Viết một mô tả yêu cầu dùng chung. Dự án đã có mà chưa bàn giao (chưa chạy, làm dở, bị bỏ qua lần trước) cũng thêm được.
2. Sắp xếp bằng ↑ ↓, bấm **Chạy hàng đợi**: các video chạy **Tự động** lần lượt tới khi bàn giao.
3. Sáng ra xem bảng **Kết quả**.

Video thất bại, không tiến triển hoặc không chạy được (thiếu .srt…) được ghi lý do và bỏ qua; hàng đợi chạy tiếp video kế. Hết hạn mức gói Claude thì cả hàng chờ rồi tự làm tiếp. App báo bằng thông báo Windows khi một video xong, bị bỏ qua và khi cả hàng xong. **Tạm dừng sau video này** để video đang chạy làm xong mà không bắt đầu video mới. App phải để mở và máy không được ngủ (cài đặt nguồn điện của Windows); app bị tắt giữa chừng thì lần mở sau hàng đợi chạy tiếp.

### Điều khiển từ điện thoại (Telegram bot, Slack bot)

Khi không ngồi ở máy, bạn có thể ra lệnh cho app qua một bot Telegram hoặc Slack của riêng bạn (bật được cả hai; thông báo gửi tới cả hai). Nếu nhà mạng chặn Telegram, dùng Slack.

**Telegram:** App phải mở và máy không được ngủ; agent vẫn chạy trên máy này bằng gói Claude của bạn.

1. Trên Telegram, nhắn **@BotFather** → `/newbot` → đặt tên, nhận **token**.
2. Trong app: **Cài đặt → Telegram bot** → bật **Kết nối Telegram bot** → dán token → **Lưu cài đặt**. Token được mã hoá, agent không thấy, gói lỗi không chứa nó.
3. Bấm **Ghép nối**, rồi gửi cho bot dòng `/start <mã>` app hiện ra (hoặc bấm **Mở Telegram**). Mã dùng được 5 phút. Từ đó bot chỉ nghe tài khoản Telegram này; người khác nhắn sẽ không được trả lời.

Các lệnh:

| Lệnh | Làm gì |
|---|---|
| `/moi` | Tạo **một dự án Tự động hoàn toàn** và chạy ngay: chọn kênh, dán link thư mục Google Drive (phải có audio và `.srt`), đặt tên (hoặc theo tên thư mục), mô tả yêu cầu (hoặc mặc định của kênh), bấm **Tạo & chạy** |
| `/trangthai` | Dự án đang chạy, công đoạn, agent đang làm gì, hạn mức gói Claude |
| `/dung` | Dừng dự án đang chạy tự động và chuyển sang thủ công (có bước xác nhận) |
| `/huy` | Huỷ `/moi` đang làm dở |
| `/capnhat` | Phiên bản app đang chạy; kiểm tra bản mới; khi bản mới đã tải xong, nút **Khởi động lại để cập nhật** (phải xác nhận, chỉ được khi không có việc gì đang chạy). App tắt 1–2 phút rồi tự mở lại, bot báo đã lên bản mới hay chưa |

**Slack** (Socket Mode: app tự kết nối ra Slack, không cần mở cổng hay địa chỉ công khai; cần một Slack workspace, gói Free được):

1. **Cài đặt → Slack bot** → bật **Kết nối Slack bot** → bấm **Copy manifest**.
2. Mở api.slack.com/apps → **Create New App** → **From a manifest** → chọn workspace → dán manifest (tab JSON) → **Create** → **Install to Workspace**.
3. Copy **Bot User OAuth Token** (`xoxb-…`, ở **OAuth & Permissions**). Ở **Basic Information → App-Level Tokens**, tạo token có quyền `connections:write` (`xapp-…`).
4. Dán 2 token vào app → **Lưu cài đặt** → **Ghép nối**, rồi trong Slack mở tin nhắn riêng với app (mục **Apps → VidCC Studio**) và gửi `ghepnoi <mã>`.

Trên Slack, lệnh gõ **không có dấu `/`** (Slack dành `/` cho lệnh của nó): `moi`, `trangthai`, `dung`, `huy`, `capnhat`; còn lại giống Telegram. Bot chỉ nghe tài khoản đã ghép, trong tin nhắn riêng; người khác trong workspace nhắn sẽ không được trả lời.

Bot tự báo khi app tải xong một bản mới (kèm nút khởi động lại để cập nhật), khi một dự án Tự động bắt đầu (hoặc không chạy được), khi hết hạn mức gói Claude (kèm giờ chạy tiếp), và khi kết thúc (bàn giao xong, thất bại, không tiến triển, đã dừng). Để ít lỗi, bot cố ý làm ít việc: **không tạo được dự án khi đang có bất cứ việc gì chạy** (dự án tự động, agent đang làm, hàng đợi, đang nhập đầu vào hay render); không có hàng đợi, dự án có duyệt, duyệt tư liệu, nhắn tự do cho agent hay gửi file. **Tải lên Drive:** khi dự án có thư mục Drive để giao (thư mục Drive của kênh hoặc thư mục nguồn) và tài khoản Google của kênh đã kết nối, tin báo bàn giao có nút **☁️ Tải lên Google Drive**: bấm thì app tải `final.mp4`, `thumbnail.jpg`, `title.txt`, `description.txt`, `chapters.txt` lên và bot gửi lại link. Không có nút thì tải lên trên máy tính (tab Bàn giao). Mất mạng thì bot tự thử lại; tắt nút gạt là bot dừng hẳn. Token được mã hoá, agent không thấy, gói lỗi không chứa chúng.

### Hạn mức gói Claude

Trang **Dự án** hiện phần trăm hạn mức 5 giờ và hạn mức tuần của gói Claude đã dùng, và (sau khi bàn giao video đầu tiên) một video thường tốn bao nhiêu lượt agent, token và thời gian. Tab **Hoạt động** hiện con số của từng dự án và dự kiến cho cả video. Khi hết hạn mức, agent không báo lỗi mà chuyển sang **Chờ hạn mức** và tự làm tiếp khi hạn mức được đặt lại (kể cả khi bạn thoát app rồi mở lại); bấm **Tiếp tục ngay** nếu muốn làm tiếp sớm hơn. Chi phí "nếu tính theo giá API" chỉ để so sánh: gói Pro/Max không tính tiền theo token.

### Codex thay Claude Code

Có thể dùng **Codex** (OpenAI) làm agent thay Claude Code, chạy bằng tài khoản ChatGPT của bạn, không cần API key.

1. Cài Codex CLI (`npm i -g @openai/codex` hoặc bộ cài chính thức).
2. **Cài đặt → Agent**: chọn **Agent làm video: Codex**, bấm **Đăng nhập Codex** và đăng nhập ChatGPT trên trình duyệt. Đăng nhập lưu riêng cho VidCC, không đụng tới `~/.codex` của bạn.
3. Tạo dự án như bình thường (có duyệt hoặc tự động); trang **Dự án mới** và đầu trang dự án có nhãn **Codex**.

Agent của dự án được chốt khi agent bắt đầu làm: dự án chưa bắt đầu (kể cả dự án đang chờ trong hàng đợi tự động) chạy bằng agent đang chọn trong Cài đặt; dự án agent đã làm thì giữ agent của nó (dự án cũ vẫn chạy Claude Code). Hạn mức của gói ChatGPT được theo dõi riêng; hết hạn mức thì dự án Codex cũng **Chờ hạn mức** và tự làm tiếp. Codex trên Windows không cần Git Bash.

### Khi app bị tắt giữa chừng

Thoát app, app gặp sự cố hay máy tắt đột ngột khi agent đang làm: mở lại app là agent tự làm tiếp lượt đang dở, công đoạn bị ngắt hiện **Bị ngắt** cho tới khi agent chạy lại nó. Phần đã xong được giữ: render tiếp từ đoạn chưa xong, tải tư liệu tiếp từ truy vấn chưa xong (ảnh tải dở hoặc hỏng được tải lại), file dở dang tự được dọn. Nếu bạn đã bấm **Tắt agent** trước khi thoát thì agent không tự chạy lại.

### Khi gặp sự cố

Bấm **Gói lỗi** (tab **Hoạt động** của dự án, hoặc **Cài đặt** nếu lỗi không thuộc dự án nào) để lưu một file `.zip` và gửi kèm khi báo lỗi. Gói có log của app, kết quả Kiểm tra máy, trạng thái dự án, nhật ký hoạt động (kể cả trò chuyện với agent), log bộ công cụ, các file kế hoạch/tư liệu dạng JSON và danh sách file kèm dung lượng. Gói **không** có ảnh, video, audio, kịch bản, và không có token hay mật khẩu (Client ID/secret Google được ẩn).

## Google Drive (tuỳ chọn)

App tự đăng nhập Google bằng OAuth trên máy bạn; token và Client secret được mã hoá, chỉ app dùng (agent bị chặn đọc chúng, xem *Quyền hạn & an toàn*). Upload dùng Drive API trực tiếp nên không giới hạn dung lượng.

1. Vào <https://console.cloud.google.com> → tạo project → **APIs & Services → Library** → bật **Google Drive API**.
2. **OAuth consent screen**: loại *External*, thêm email của bạn vào *Test users*.
3. **Credentials → Create credentials → OAuth client ID** → loại **Desktop app**.
4. Dán *Client ID* và *Client secret* vào **Cài đặt → Google Drive** → **Kết nối Google Drive**.

Quyền xin: `drive.readonly` (đọc thư mục đầu vào được chia sẻ cho bạn) và `drive.file` (tạo file kết quả).

## Thumbnail

Thumbnail do skill `skills/yt-thumbnail` của Claude Code làm, dùng chung cho mọi kênh; phong cách riêng của mỗi kênh nằm trong **hồ sơ thumbnail** của kênh (**⚙ Kênh → Thumbnail**: tên kênh in trên ảnh, màu, bố cục được dùng, giới hạn chữ, cách viết headline; font ở tab Video vì dùng chung với video), nên mọi video của một kênh cùng một kiểu. Sửa hồ sơ chỉ áp dụng cho dự án mới; dự án cũ đổi theo khi bấm **Cập nhật theo kênh**. Nút **Xem trước** dựng thử thumbnail mẫu theo hồ sơ.

- Agent làm 2–3 phương án (cho *Test & Compare* của YouTube): một chủ thể nổi bật, headline là một chi tiết cụ thể của video (con số / người / hình ảnh), tên sự kiện chỉ là nhãn nhỏ. Mọi phương án phải đạt `check.py`: chuẩn YouTube (1280×720, ≤ 2 MB), chữ không che chủ thể, đủ to trên điện thoại, font đủ ký tự, con số trong headline có trong phụ đề/kịch bản, không trùng chữ với tiêu đề YouTube.
- Tab **Bàn giao**: chọn bản dùng chính; **Sửa chữ…** để tự gõ headline / nhãn (agent không đổi lại chữ của bạn).
- **Tạo lại bằng AI khác…**: app viết prompt + ảnh tham chiếu để bạn mang sang AI tạo ảnh khác; ảnh mang về được app chèn chữ, tên kênh đúng phong cách và kiểm tra lại. Nếu bật **API tạo ảnh** trong Cài đặt (Base URL, API key, model của một API chuẩn OpenAI), nút **Tạo ảnh ngay** gửi thẳng. Nhân vật trong ảnh AI lệch chỗ thì bấm **Nhờ agent khoanh nhân vật**.

Muốn dùng skill với Claude Code bình thường: chép `skills/yt-thumbnail` vào `~/.claude/skills/`.

## Quyền hạn & an toàn

- Agent làm việc trong thư mục dự án; được chạy lệnh (Bash), đọc/ghi file, tìm kiếm và tải trang web. Công cụ sửa file chỉ ghi được trong thư mục dự án; lệnh Bash thì chạy với quyền của tài khoản Windows của bạn.
- Agent **không** giữ thông tin đăng nhập; tải lên Drive do app làm và chỉ khi bạn bấm.
- Thông tin đăng nhập được che chắn hai lớp: luật chặn của Claude Code (không đọc/sửa thư mục dữ liệu của app, `~/.claude`, `~/.codex`, `~/.ssh`, `~/.aws`…) và hook `toolkit/guard.py` chặn lệnh Bash nhắc tới các chỗ đó. Với Codex: cùng hook đó, thêm sandbox của Codex (chỉ ghi được trong thư mục dự án và thư mục tạm) và chặn sửa file của kênh. Token Google và Client secret được mã hoá. Đây là lớp bảo vệ **tốt nhất có thể, không phải sandbox**: nó chặn các lần thử thông thường và nội dung web độc hại kiểu chỉ dẫn chèn vào trang, nhưng một lệnh cố tình che giấu đường dẫn vẫn có thể lọt. Đừng dùng app trên máy có dữ liệu bạn không muốn bất kỳ chương trình nào đọc được.
- Playbook yêu cầu agent hỏi bạn trước khi dùng tư liệu có giấy phép không rõ, phát sinh chi phí, hoặc ghi đè sản phẩm đã duyệt.
- Tư liệu ưu tiên phạm vi công cộng; trang nguồn và giấy phép được lưu cho từng ảnh/clip và ghi vào mô tả.

## Giới hạn hiện tại

- Cần sẵn phụ đề `.srt` khớp audio (chưa tự nhận dạng giọng nói).
- Chưa có timeline kéo-thả; tinh chỉnh ở mức cảnh.
- Chưa đăng YouTube trực tiếp (tải lên Drive, mô tả và thumbnail đã sẵn).
- Wikimedia giới hạn tốc độ khá chặt; agent ưu tiên Library of Congress.

## Dành cho người phát triển

- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md): cấu trúc mã nguồn, thư mục trên đĩa, cơ chế từng phần, lệnh toolkit, cách thử.
- [`CLAUDE.md`](CLAUDE.md): quy tắc khi sửa mã. [`docs/ROADMAP.md`](docs/ROADMAP.md): việc đã và sẽ làm. [`docs/UPDATES.md`](docs/UPDATES.md): máy chủ cập nhật và phát hành.
- `playbook/AGENT.md`, `playbook/CHANNEL.md`: hướng dẫn của agent sản xuất và trợ lý kênh (hành vi sản phẩm).
