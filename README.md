# VidCC Studio

Ứng dụng desktop (Windows) sản xuất video tài liệu bằng AI. Bạn đưa đầu vào (kịch bản, audio thuyết minh, phụ đề .srt), mô tả yêu cầu như khi giao việc cho Claude, và **Claude Code chạy ngay trên máy bạn** (dùng gói Pro/Max đã đăng nhập) để tìm tư liệu, dựng video và bàn giao. App cho bạn theo dõi từng bước, duyệt tư liệu, sửa từng cảnh và chỉ render lại phần thay đổi.

> Quy trình trong app đúc kết từ lần làm video *日露戦争の真実* (45 phút): đọc kịch bản → tìm ảnh/phim tư liệu phạm vi công cộng (Library of Congress, Wikimedia Commons) → tự tạo bản đồ cho đoạn thiếu → lên danh sách cảnh khớp phụ đề → dựng video (Ken Burns, thẻ chương, chú thích tên, phụ đề in hình) → ghép audio → thumbnail, mô tả YouTube → tải lên Drive.

## Màn hình chính

| Khu vực | Làm gì |
|---|---|
| **Kênh** | Chọn kênh ở thanh trên cùng; mỗi kênh có tên, ngôn ngữ, mặc định cho dự án mới (mô tả yêu cầu, ghi chú cho agent, cách làm, phụ đề / hạt phim / chuyển cảnh, nhạc nền), hồ sơ thumbnail, thư viện intro/outro, tài khoản Google và thư mục Drive giao bài riêng, và các dự án của nó (**⚙ Kênh** để sửa) |
| **Dự án** | Dự án của kênh đang chọn, tiến độ 8 công đoạn, việc đang chờ bạn; dự án chưa thuộc kênh nào thì chuyển vào một kênh |
| **Hoạt động** | Agent đang làm gì (lời nói, lệnh, file), khung chat để chỉnh hướng giữa chừng, dừng lượt / tắt agent; agent đã dùng bao nhiêu lượt, token, thời gian |
| **Duyệt** | Các quyết định agent cần bạn (ví dụ duyệt thư viện tư liệu), trả lời kèm ghi chú |
| **Tư liệu** | Lưới ảnh/clip: lọc theo chủ đề/trạng thái, loại/giữ hàng loạt, xem nguồn & giấy phép |
| **Cảnh** | Danh sách cảnh theo thời gian với lời thoại: đổi ảnh, sửa chú thích tên, xem khung hình, **Lưu & render phần thay đổi**; kết quả agent tự kiểm tra từng cảnh (đạt / đã thay / gắn cờ kèm lý do), lọc cảnh bị gắn cờ |
| **Âm thanh** | Nhạc nền tự soạn theo tâm trạng (trầm buồn / căng thẳng / hy vọng / êm dịu) hoặc bài nhạc của bạn, chỉnh độ to, nghe thử, ghép lại |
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

0. Lần đầu: **+ Kênh mới** (ô Kênh trên thanh trên cùng). **Tạo với trợ lý**: mô tả ý tưởng kênh vài câu; trợ lý (Claude Code của bạn, playbook `playbook/CHANNEL.md`) hỏi những gì chỉ bạn biết (từng câu, có phương án và khuyến nghị, ở mục câu hỏi), tự tìm hiểu phần còn lại và điền đủ cấu hình kênh vào một bản nháp; bật **Để trợ lý tự quyết** thì nó không hỏi gì ngoài tên và ngôn ngữ. **Tự điền**: bản nháp bắt đầu từ mẫu theo ngôn ngữ. Trên trang kênh, màn hình duyệt cho xem từng mục theo nhóm kèm nguồn (bạn trả lời / trợ lý tìm hiểu / trợ lý giả định, tô vàng / bạn sửa), sửa tay hoặc "Giữ nguyên" từng mục, xem thumbnail mẫu, nhận hoặc bỏ đề xuất của trợ lý cho mục bạn đã sửa; **Kích hoạt kênh** chỉ bật khi bản nháp đủ (`toolkit/channel.py check`). Kênh đang dùng: **Nhờ trợ lý chỉnh kênh** làm trên một bản nháp, áp dụng khi bạn duyệt; mỗi lần lưu, bản cũ của kênh được giữ trong `<kênh>/versions/`. Dự án tạo sau đó thuộc kênh đang chọn. Bản cài từ trước khi có kênh tự chuyển mọi dự án và thư viện intro/outro vào một kênh ở lần mở đầu tiên.
1. **+ Dự án mới** → đặt tên → chọn **thư mục trên máy** hoặc dán **link thư mục Google Drive** (giống thư mục "Kịch bản" có `.txt`, `_full.mp3`, `_full.srt`).
2. Viết **mô tả yêu cầu**, ví dụ: *"Đọc kịch bản, tìm ảnh/clip tư liệu phù hợp, đoạn nào thiếu thì tạo thêm, dựng video khớp kịch bản, ghép audio để đăng YouTube. Tham khảo kênh …"*.
3. **Tạo & bắt đầu**: app nhập dữ liệu và khởi động agent. Theo dõi ở tab **Hoạt động**. Bạn có thể nhắn cho agent bất cứ lúc nào.
4. Khi agent xin duyệt tư liệu (tab **Duyệt** sáng lên), vào **Tư liệu** loại các ảnh không ưng, rồi bấm **Approve**.
5. Sau khi có video, vào **Cảnh** để tinh chỉnh: bấm ảnh thu nhỏ để đổi tư liệu, sửa chú thích, **Lưu & render phần thay đổi**. Chỉ các đoạn ~75 giây bị ảnh hưởng được render lại. Cảnh bạn sửa được **khoá**: agent và "Lập lại kế hoạch" sẽ giữ nguyên.
6. **Bàn giao**: `final.mp4` (chất lượng gốc), `final_light.mp4` (bản nhẹ 720p để xem trước, nếu bật khi tạo dự án hoặc ở tab Bàn giao), `thumbnail.jpg`, `title.txt` (tiêu đề YouTube), `description.txt` (mô tả YouTube, không kèm tiêu đề: copy nguyên khối vào ô mô tả), `chapters.txt`, `report.md`. Chọn file → **Tải lên Google Drive**.
   - **Tiêu đề YouTube**: agent viết vài phương án theo mục **Tiêu đề video** của kênh (⚙ Kênh → Mặc định cho dự án mới: hướng dẫn tạo / chọn tiêu đề, độ dài, số phương án), chọn một và kiểm tra độ dài. Thẻ **Tiêu đề YouTube** ở tab Bàn giao có nút Copy riêng, số ký tự, các phương án kèm lý do: bấm **Chọn** để đổi sang phương án khác hoặc **Sửa** để tự gõ. Tiêu đề bạn chọn hay sửa là của bạn: agent không đổi nữa.

### Chế độ tự động hoàn toàn

Khi tạo dự án, chọn **Cách làm → Tự động hoàn toàn** nếu không muốn duyệt từng bước. App kiểm tra máy (Claude Code, bộ công cụ…) và đầu vào (audio, phụ đề .srt) trước khi chạy; thiếu thứ gì thì báo rõ, sửa xong bấm **Thử lại**. Trong lúc chạy, agent tự duyệt tư liệu theo tiêu chí chặt hơn, không dùng tư liệu giấy phép chưa rõ, không tốn tiền, và ghi mọi quyết định thay bạn vào `output/report.md` (mục *Quyết định tự đưa ra*) và tab **Duyệt** (nhãn *Agent tự quyết*). Bạn **chỉ xem được**: không nhắn, không duyệt, không sửa. Muốn can thiệp thì bấm **Dừng & chuyển sang thủ công**. Agent hết lượt giữa chừng thì app tự nhắc làm tiếp; hết hạn mức thì chờ rồi làm tiếp; agent báo không làm được hoặc nhiều lần không có tiến triển thì dừng và trả dự án cho bạn kèm lý do. Xong, dự án về chế độ có duyệt; tải lên Drive / YouTube vẫn do bạn bấm.

### Hàng đợi sản xuất (nhiều video qua đêm)

Trang **Dự án** có khu vực **Hàng đợi sản xuất**. Bấm **+ Thêm video**: điền tên dự án và đầu vào (thư mục trên máy hoặc link Google Drive) như khi tạo dự án mới, bấm **+ Thêm dự án** để đưa vào danh sách, lặp lại cho từng video (để trống tên thì đặt theo tên thư mục; chọn nhiều thư mục hoặc dán nhiều link một lần thì mỗi cái vào danh sách ngay), rồi viết một mô tả yêu cầu dùng chung: mỗi mục trong danh sách thành một dự án. Dự án đã có mà chưa bàn giao (chưa chạy, làm dở, hoặc bị hàng đợi bỏ qua lần trước) cũng thêm vào hàng được; dự án đã bàn giao xong không hiện trong danh sách. Sắp xếp thứ tự bằng ↑ ↓, rồi bấm **Chạy hàng đợi**: các video chạy **Tự động** lần lượt từng cái tới khi bàn giao. Video nào thất bại, không tiến triển hoặc không chạy được (thiếu .srt…) thì được ghi lý do, bỏ qua, và hàng đợi chạy tiếp video kế. Hết hạn mức gói Claude thì cả hàng chờ rồi tự làm tiếp. App báo bằng thông báo Windows khi một video xong, khi một video bị bỏ qua và khi cả hàng xong; sáng ra xem bảng **Kết quả**. **Tạm dừng sau video này** để video đang chạy làm xong mà không bắt đầu video mới. App phải để mở và máy không được ngủ (chỉnh trong cài đặt nguồn điện của Windows); nếu app bị tắt giữa chừng, lần mở sau hàng đợi chạy tiếp.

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

Bot tự báo khi app tải xong một bản mới (kèm nút khởi động lại để cập nhật), khi một dự án Tự động bắt đầu (hoặc không chạy được), khi hết hạn mức gói Claude (kèm giờ chạy tiếp), và khi kết thúc (bàn giao xong, thất bại, không tiến triển, đã dừng). Để ít lỗi, bot cố ý làm ít việc: **không tạo được dự án khi đang có bất cứ việc gì chạy** (dự án tự động, agent đang làm, hàng đợi, đang nhập đầu vào hay render); không có hàng đợi, dự án có duyệt, duyệt tư liệu, nhắn tự do cho agent hay gửi file. **Tải lên Drive vẫn bấm trên máy tính.** Mất mạng thì bot tự thử lại; tắt nút gạt là bot dừng hẳn. Token được mã hoá, agent không thấy, gói lỗi không chứa chúng.

### Hạn mức gói Claude

Trang **Dự án** hiện phần trăm hạn mức 5 giờ và hạn mức tuần của gói Claude đã dùng, và (sau khi bàn giao video đầu tiên) một video thường tốn bao nhiêu lượt agent, token và thời gian. Tab **Hoạt động** hiện con số của từng dự án và dự kiến cho cả video. Khi hết hạn mức, agent không báo lỗi mà chuyển sang **Chờ hạn mức** và tự làm tiếp khi hạn mức được đặt lại (kể cả khi bạn thoát app rồi mở lại); bấm **Tiếp tục ngay** nếu muốn làm tiếp sớm hơn. Chi phí "nếu tính theo giá API" chỉ để so sánh: gói Pro/Max không tính tiền theo token.

### Khi app bị tắt giữa chừng

Thoát app, app gặp sự cố hay máy tắt đột ngột khi agent đang làm: mở lại app là agent tự làm tiếp lượt đang dở, công đoạn bị ngắt hiện **Bị ngắt** cho tới khi agent chạy lại nó. Phần đã xong được giữ: render tiếp từ đoạn chưa xong, tải tư liệu tiếp từ truy vấn chưa xong (ảnh tải dở hoặc hỏng được tải lại), file dở dang tự được dọn. Nếu bạn đã bấm **Tắt agent** trước khi thoát thì agent không tự chạy lại.

### Khi gặp sự cố

Bấm **Gói lỗi** (tab **Hoạt động** của dự án, hoặc **Cài đặt** nếu lỗi không thuộc dự án nào) để lưu một file `.zip` và gửi kèm khi báo lỗi. Gói có log của app, kết quả Kiểm tra máy, trạng thái dự án, nhật ký hoạt động (kể cả trò chuyện với agent), log bộ công cụ, các file kế hoạch/tư liệu dạng JSON và danh sách file kèm dung lượng. Gói **không** có ảnh, video, audio, kịch bản, và không có token hay mật khẩu (Client ID/secret Google được ẩn).

### Đầu vào cần có

- Audio thuyết minh (`.mp3/.wav/.m4a`) và **phụ đề `.srt` khớp audio** (bản MVP lấy thời gian từ SRT).
- Kịch bản (`.txt/.md/.docx`) giúp agent hiểu nội dung và chia chương.

## Google Drive (tuỳ chọn)

App tự đăng nhập Google bằng OAuth trên máy bạn; token và Client secret được mã hoá, chỉ app dùng (agent bị chặn đọc chúng, xem *Quyền hạn & an toàn*). Upload dùng Drive API trực tiếp nên không giới hạn dung lượng.

1. Vào <https://console.cloud.google.com> → tạo project → **APIs & Services → Library** → bật **Google Drive API**.
2. **OAuth consent screen**: loại *External*, thêm email của bạn vào *Test users*.
3. **Credentials → Create credentials → OAuth client ID** → loại **Desktop app**.
4. Dán *Client ID* và *Client secret* vào **Cài đặt → Google Drive** → **Kết nối Google Drive**.

Quyền xin: `drive.readonly` (đọc thư mục đầu vào được chia sẻ cho bạn) và `drive.file` (tạo file kết quả).

## Kiến trúc

```
Electron app (src/)
├── main/            Node: dự án, chạy Claude Code, chạy công cụ, Google Drive, giao thức vidcc://
│   ├── agent.ts     claude -p --input-format stream-json --output-format stream-json (2 chiều, 1 tiến trình/dự án)
│   ├── jobs.ts      chạy toolkit (render/plan/assemble) trực tiếp từ app, đọc tiến độ @@vidcc
│   ├── projects.ts  đọc/ghi các file hợp đồng, theo dõi thay đổi (fs.watch)
│   ├── channels.ts  kênh: channel.json, thư viện intro/outro, chuyển dự án cũ vào kênh
│   ├── google.ts    OAuth loopback + PKCE, list/download/upload resumable
│   └── updater.ts   tự cập nhật (electron-updater, thư mục HTTPS công khai: docs/UPDATES.md)
├── preload/         API an toàn cho giao diện (contextIsolation)
└── renderer/        React: Dự án, Hoạt động, Duyệt, Tư liệu, Cảnh, Xem trước, Bàn giao, Cài đặt
toolkit/             Python: công cụ media mà agent và app cùng dùng
playbook/AGENT.md    Hướng dẫn quy trình gắn vào system prompt của Claude Code
```

**Claude Code** được gọi với `--append-system-prompt-file playbook/AGENT.md`, cwd là thư mục dự án, `--allowedTools Bash,Read,Edit,Write,Glob,Grep,WebFetch,WebSearch,TodoWrite`, `--permission-mode acceptEdits` (hoặc `auto`), `--permission-prompts none`. Phiên được lưu trong `.vidcc/session.json` để mở lại app vẫn tiếp tục (`--resume`). Không dùng `--bare` vì chế độ đó không dùng được đăng nhập Pro/Max.

**Theo dõi và khôi phục dựa trên file**: mỗi công đoạn ghi kết quả ra file trong thư mục dự án; app đọc các file đó thay vì đoán từ nội dung chat.

```
<thư mục dự án>/<kênh>/
  channel.json                 tên kênh, ngôn ngữ, thư viện intro/outro, mặc định cho dự án mới (defaults), thư mục Drive giao bài
  thumbnail/                   hồ sơ thumbnail của kênh (style.json, guide.md, fonts/, examples/)
  clips/                       file intro/outro của kênh
  assistant/                   trợ lý kênh: draft/ (bản nháp: channel.json, thumbnail/, sources.json, proposals.json, preview.json), human.json, research.md
  versions/                    bản cũ của kênh trước mỗi lần lưu / áp dụng
  <dự án>/                     (bên dưới)

<dự án>/
  project.json                 tên, yêu cầu, nguồn, intro/outro đã chọn, bản nhẹ bật/tắt, bản sao thông tin kênh ("channel")
  channel/                     bản chép của kênh: thumbnail/ (hồ sơ thumbnail), notes.md (ghi chú của kênh cho agent)
  input/                       kịch bản, audio, srt
  work/research/queries.json   kế hoạch tìm tư liệu (agent viết)
  work/assets/manifest.json    thư viện tư liệu + trạng thái duyệt + nguồn/giấy phép
  work/structure.json          tiêu đề, chương (cue SRT), chủ đề mặc định từng chương
  work/keywords.json           cụm từ trong lời thoại → chủ đề tư liệu → chú thích tên
  work/audio.json              nhạc nền: bật/tắt, tâm trạng hoặc file nhạc, độ to, biến tấu (seed)
  work/audio/music.json        nhạc nền đang có được soạn từ cài đặt nào (lệch thì tự soạn lại)
  work/plan.json               danh sách cảnh (bạn sửa trong app; cảnh "locked" là của bạn)
  work/segments/               đoạn video đã render + mã băm nội dung (chỉ render lại đoạn đổi); status.json: đoạn nào còn khớp kế hoạch
  output/                      final.mp4, final_light.mp4, thumbnail.jpg, title.txt + titles.json (tiêu đề và các phương án), description.txt, chapters.txt, report.md
  channel/title.json           cách đặt tiêu đề của kênh (bản sao, cập nhật khi bấm "Cập nhật theo kênh")
  .vidcc/state.json            bảng 8 công đoạn
  .vidcc/approvals.json        việc chờ bạn duyệt
  .vidcc/events.jsonl          nhật ký hoạt động
  .vidcc/locks/                ai đang ghi file nào (khoá dùng chung giữa app và toolkit, tự bỏ khi tiến trình chết)
```

### Toolkit (chạy được độc lập)

```bash
python toolkit/fetch_assets.py <dự án>          # tải ảnh/phim theo work/research/queries.json (LoC, Commons)
python toolkit/contact_sheet.py <dự án>         # bảng ảnh đánh số để duyệt nhanh
python toolkit/assets.py <dự án> reject '#12' --reason "ảnh hiện đại"
python toolkit/clips.py <dự án> contact <film_id>   # xem nhanh phim gốc
python toolkit/clips.py <dự án> cut             # cắt clip theo work/clips/specs.json
python toolkit/maps.py <dự án>                  # vẽ bản đồ theo work/gen/maps.json
python toolkit/enhance.py <dự án> scan|run       # tìm ảnh sẽ bị mờ, lấy bản gốc độ phân giải cao / AI làm nét (giữ ảnh gốc)
python toolkit/plan.py <dự án>                  # lập danh sách cảnh
python toolkit/render.py <dự án> [--still 12.5] # render (chỉ đoạn thay đổi) / xuất khung hình; --check: đoạn nào đã cũ
python toolkit/music.py <dự án> [--mood somber]  # soạn nhạc nền gốc (piano + dàn dây) theo chương (work/audio.json); --status / --if-stale
python toolkit/mix.py <dự án> [--preview 0 60]  # trộn nhạc (tự hạ khi có lời) + chuẩn hoá -14 LUFS
python toolkit/assemble.py <dự án> [--light]       # tự render đoạn cũ, ghép, kiểm tra độ dài hình/tiếng, gọi music.py/mix.py; --light thêm bản 720p
python toolkit/title.py <dự án> rules|check     # tiêu đề YouTube: quy tắc của kênh / kiểm tra; set --file <phương án> --pick <n>
python toolkit/state.py <dự án> stage render running --progress 0.4
```

Làm nét ảnh dùng mô hình Real-ESRGAN `realesr-general-x4v3` (BSD-3, xem `toolkit/models/LICENSE-Real-ESRGAN.txt`) đã chuyển sang ONNX bằng `scripts/convert_realesrgan.py`; chạy bằng OpenCV nên không cần PyTorch hay GPU. Độ mờ được đo theo chi tiết thật trong ảnh (độ rộng mép) chứ không theo số pixel, nên bản scan to mà mờ cũng được xử lý. Chỉ làm nét, không tô màu, không dựng lại khuôn mặt.

Font: app kèm sẵn Noto Serif JP Bold và Noto Sans JP Bold cho tiếng Nhật, Be Vietnam Pro ExtraBold và Noto Serif Bold cho chữ Latin (tiếng Anh, tiếng Việt đủ dấu…) (giấy phép SIL OFL 1.1, `toolkit/fonts/`, được `npm install` chép từ gói npm ghim phiên bản), nên video và thumbnail giống nhau trên mọi máy. Font chữ trong video theo kênh: hai font trong hồ sơ thumbnail của kênh (⚙ Kênh → Thumbnail) dùng cho cả thumbnail và video (phụ đề: font chữ đậm; thẻ chương, chú thích tên: font có chân); dự án chưa thuộc kênh dùng cặp font Nhật. `VIDCC_FONT_SERIF` / `VIDCC_FONT_SANS` đặt font khác; font dùng để vẽ chữ nằm trong hash của từng đoạn, nên đổi font thì các đoạn render lại.

## Skill thumbnail (`skills/yt-thumbnail`)

Thumbnail được làm bằng một **skill của Claude Code** dùng chung cho mọi kênh; phần riêng của mỗi kênh là **hồ sơ thumbnail** của kênh (`<kênh>/thumbnail/`, sửa ở **⚙ Kênh → Thumbnail**), nên mọi video của một kênh cùng một phong cách:

- **Một chủ thể nổi bật:** spec chỉ ra khung chủ thể; script zoom cho chủ thể chiếm phần lớn khung, giữ nó sáng và ấm, làm tối và nhuộm tông cảm xúc cho phần nền (bi kịch / chiến thắng / bí ẩn / sợ hãi / trung tính).
- **Headline cụ thể là chữ lớn nhất:** 1–2 dòng (dòng chốt màu vàng), có một con số / một người / một hình ảnh của chính video; tên sự kiện chỉ là nhãn nhỏ trên dải đỏ. Nền giữ sáng, chỉ làm tối nhẹ ngay sau chữ (tự tối thêm nếu chữ chưa nổi). Con số trong headline phải ghi nguồn trong `facts` và có trong phụ đề/kịch bản (`check.py` đối chiếu theo cách viết số của ngôn ngữ kênh: 六千 = 6,000 = 6000 trong tiếng Nhật, 6.000 = 6000 trong tiếng Việt). Spec kiểu cũ (`hook` + `title` lớn) vẫn chạy, dùng làm phương án đối chứng khi A/B.
- **Bố cục:** chữ trái, chữ phải, **đối lập** (hai ảnh gặp nhau theo một đường chéo, kể chuyện bằng hình), **giữa** (chỉ tiêu đề, hình ảnh chính là câu hook). Dùng chung cho mọi kênh; hồ sơ chọn bố cục nào được dùng.
- **Hồ sơ thumbnail của kênh** (`<kênh>/thumbnail/`, bắt đầu từ mẫu `profiles/ja` hoặc `profiles/en` theo ngôn ngữ kênh): `style.json` (tên kênh in trên ảnh, màu, font, cỡ chữ, tông, bố cục được dùng, cách đếm chữ: theo ký tự cho tiếng Nhật/Trung, theo từ cho tiếng Anh/Việt, kèm giới hạn), `guide.md` (cách kênh viết headline: ví dụ, câu sáo cần tránh), `fonts/` (font riêng tải lên), `examples/`. Mỗi dự án có bản chép riêng (`<dự án>/channel/thumbnail/`); sửa hồ sơ chỉ áp dụng cho dự án mới, dự án cũ đổi theo khi bấm "Cập nhật theo kênh". Nút **Xem trước** dựng thử hai thumbnail mẫu theo hồ sơ và chạy `check.py`.
- `scripts/prompt.py`: viết prompt + ảnh tham chiếu để tạo lại *hình* thumbnail bằng AI tạo ảnh khác (nút "Tạo lại bằng AI khác…" ở tab Bàn giao). Đính kèm ảnh gốc và một bản phác bố cục (không còn đính kèm thumbnail hiện tại, vì nó kéo hình mới về kiểu cũ); yêu cầu nhân vật lớn, sáng, vùng đặt chữ đơn giản nhưng không tối. Ảnh mang về có spec riêng (`work/<spec>_ai_N.json`), được `make.py` chèn chữ, tên kênh đúng phong cách rồi qua `check.py`. Nếu bật **API tạo ảnh** trong Cài đặt (Base URL, API key, model của một API chuẩn OpenAI), hộp thoại có thêm nút "Tạo ảnh ngay": app tự gửi prompt không chữ + ảnh tham chiếu (`/images/edits`, lùi về `/images/generations` nếu server không nhận ảnh) và đưa ảnh về như ảnh tự tải lên; key được mã hoá, agent không thấy. Cách copy prompt sang AI khác vẫn dùng như cũ. Thumbnail của Claude vẫn là mặc định. AI vẽ không phải lúc nào cũng đặt nhân vật đúng chỗ của bản phác: nút "Nhờ agent khoanh nhân vật" để agent ghi `ai_subject` (vị trí thật của nhân vật) và kiểm tra lại, nhờ đó `check.py` biết chữ có che nhân vật không.
- `scripts/check.py`: chuẩn YouTube (1280×720, 16:9, ≤ 2 MB) + quy tắc kênh: chủ thể đủ lớn và sáng hơn nền, chữ không che chủ thể, không đè góc thời lượng, lề an toàn, chữ đủ to trên điện thoại, tương phản, số chữ (theo đơn vị của hồ sơ), font có đủ mọi ký tự (không ô vuông, không mất dấu). Xuất ảnh xem trước ở các cỡ YouTube và bản "nheo mắt".
- `SKILL.md`: quy trình chọn ảnh/khung chủ thể/bố cục/tông, viết headline + nhãn + facts, 2–3 phương án cho *Test & Compare* (khác nhau ở chữ headline), quy định nội dung của YouTube. Phần riêng theo kênh nằm trong `guide.md` của hồ sơ. Ví dụ trong `profiles/ja/examples/` (`headline_*` là kiểu hiện tại, làm lại được từ `examples/src/`).
- `tests/golden.py`: dựng lại mọi spec trong `tests/specs/` (mọi bố cục, kiểu cũ và mới, ảnh AI, tiếng Nhật/Anh/Việt) và so từng pixel, bố cục và kết quả `check.py` với `tests/golden.json`. Chạy bằng venv của app sau mỗi lần sửa `make.py` / `check.py` / mẫu hồ sơ (`--update` khi thay đổi là có chủ ý).

Trong app, skill được chép vào `.claude/skills/` của mỗi dự án nên agent tự dùng ở bước bàn giao. Muốn dùng với Claude Code bình thường: chép `skills/yt-thumbnail` vào `~/.claude/skills/`.

## Quyền hạn & an toàn

- Agent làm việc trong thư mục dự án; được chạy lệnh (Bash), đọc/ghi file, tìm kiếm và tải trang web. Công cụ sửa file chỉ ghi được trong thư mục dự án; lệnh Bash thì chạy với quyền của tài khoản Windows của bạn.
- Agent **không** giữ thông tin đăng nhập; tải lên Drive do app làm và chỉ khi bạn bấm.
- Thông tin đăng nhập được che chắn hai lớp: luật chặn của Claude Code (không đọc/sửa thư mục dữ liệu của app, `~/.claude`, `~/.ssh`, `~/.aws`…) và hook `toolkit/guard.py` chặn lệnh Bash nhắc tới các chỗ đó. Token Google và Client secret được mã hoá. Đây là lớp bảo vệ **tốt nhất có thể, không phải sandbox**: nó chặn các lần thử thông thường và nội dung web độc hại kiểu chỉ dẫn chèn vào trang, nhưng một lệnh cố tình che giấu đường dẫn vẫn có thể lọt. Đừng dùng app trên máy có dữ liệu bạn không muốn bất kỳ chương trình nào đọc được.
- Playbook yêu cầu agent hỏi bạn trước khi dùng tư liệu có giấy phép không rõ, phát sinh chi phí, hoặc ghi đè sản phẩm đã duyệt.
- Tư liệu ưu tiên phạm vi công cộng; trang nguồn và giấy phép được lưu cho từng ảnh/clip và ghi vào mô tả.

## Giới hạn của bản MVP

- Cần sẵn phụ đề `.srt` khớp audio (chưa tự nhận dạng giọng nói).
- Chưa có timeline kéo-thả; tinh chỉnh ở mức cảnh.
- Chưa đăng YouTube trực tiếp (tải lên Drive, mô tả và thumbnail đã sẵn).
- Wikimedia giới hạn tốc độ khá chặt; agent ưu tiên Library of Congress.
