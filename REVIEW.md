# Review VidCC Studio

Ngày review: 2026-12-04 · Commit: `815ffbb` (nhánh mặc định)
Phạm vi: toàn bộ `src/` (main, preload, renderer), `toolkit/`, `skills/yt-thumbnail`, `playbook/AGENT.md`,
cấu hình build/CI, README, ROADMAP. Đã chạy `npm run typecheck` (đạt). Chưa chạy được chuỗi toolkit trên
fixture vì máy review thiếu OpenCV; mọi kết luận dưới đây đến từ đọc mã và lần theo luồng dữ liệu, có ghi
`file:dòng` để kiểm chứng.

---

## 1. Tóm tắt

Kiến trúc đúng hướng và nhất quán với nguyên tắc trong `CLAUDE.md`: file trong thư mục dự án là nguồn sự thật,
toolkit chạy độc lập, render cache theo nội dung, agent chạy bằng Claude Code của người dùng. Mã gọn, ít phụ
thuộc, đọc dễ. Phần dựng hình (Ken Burns, thẻ chương, phụ đề CJK), nhạc nền thủ tục và chuẩn hoá loudness được
làm cẩn thận.

Điểm yếu lớn nhất nằm ở **đồng thời và tính toàn vẹn dữ liệu**: app, agent và các script Python cùng đọc-sửa-ghi
một số file JSON (`manifest.json`, `plan.json`, `state.json`) mà không có khoá nên sửa của người dùng có thể bị
ghi đè lặng lẽ; `assemble.py` có thể ghép đoạn video cũ hoặc lệch thời lượng mà không báo. Tiếp theo là một số
lỗi làm **mất sửa đổi của người dùng** (vi phạm "Human edits win"), vài chỗ main process có thể **crash hoặc treo**,
và khoảng cách giữa cam kết an toàn trong README ("agent không bao giờ thấy token", "chỉ làm việc trong thư mục
dự án") với những gì thực sự được cưỡng chế.

| Mức | Số mục |
|---|---|
| Nghiêm trọng (mất dữ liệu / sản phẩm sai lặng lẽ) | 6 |
| Cao (crash, treo, bảo mật, vi phạm quy tắc dự án) | 9 |
| Trung bình | 14 |
| Thấp / gợi ý | nhiều, ở mục 6 |

---

## 2. Nghiêm trọng

### C1. Sửa chưa lưu trong tab Cảnh bị xoá mỗi khi dự án có thay đổi
> **Đã sửa.** Sửa dở nằm ở trang dự án (chuyển tab không mất), mỗi sửa gắn `id` + mốc bắt đầu
> (`ShotEdit.base_s`); sửa không còn khớp được giữ riêng, báo bằng banner, không bao giờ áp vào cảnh khác.
> Khoá dùng chung `.vidcc/locks/<tên>.lock` (`toolkit/vidcc/common.py` `project_lock`, `src/main/locks.ts`):
> `plan.py` giữ khoá `plan` khi ghi plan, app lưu sửa dưới cùng khoá, tab Cảnh chỉ xem khi khoá đang bị giữ.
> Sửa kèm: nút "Mở khoá" trước đây luôn khoá lại (`locked: true` ghi đè).
`src/renderer/src/components/Shots.tsx:13`: `useEffect(() => { setEdits({}) }, [props.plan])`.
`snapshot()` luôn trả về một object `plan` mới, và `Project.tsx` gọi `refresh()` mỗi lần có sự kiện
`project-changed` (kể cả `state`, `segments`, `assets`) hoặc khi một job kết thúc. Khi agent đang chạy, `state.json`
được ghi liên tục, nên người dùng đang gõ chú thích hay đổi ảnh sẽ **mất hết sửa đổi chưa lưu sau vài giây**,
không có cảnh báo.
**Sửa:** chỉ reset khi chính người dùng lưu, hoặc so sánh nội dung (ví dụ hash của `plan.shots`) thay vì tham
chiếu object; khi plan đổi thật trong lúc có sửa dở, hiện banner "Kế hoạch vừa được agent cập nhật" thay vì xoá.

### C2. Lost update trên `manifest.json`: thao tác duyệt/loại của người dùng bị ghi đè
> **Đã sửa** (cùng M1). Script sửa thư viện tư liệu (`fetch_assets`, `enhance`, `clips cut`, `maps`, `assets.py`)
> giữ khoá `manifest` suốt lần chạy (`hold_lock`); tab Tư liệu chỉ xem trong lúc đó, nên không bên nào ghi đè ai và
> agent không bị ngắt. Quyết định trong app được gắn `status_by: "human"`; `assets.py` và `upsert_asset` không đổi
> lại mà in ra cho agent biết. `approvals.json` và `audio.json` (phía app) cũng ghi dưới khoá. Ghi JSON atomic ở cả
> hai phía; app đọc-sửa-ghi bằng `readJsonStrict` (không còn thay file hỏng bằng giá trị rỗng rồi ghi đè).
`fetch_assets.py` giữ manifest trong bộ nhớ suốt nhiều phút và ghi lại sau mỗi ảnh
(`toolkit/fetch_assets.py:252,256`); `enhance.py` làm tương tự (`toolkit/enhance.py:474,487,519`); `clips.py`,
`maps.py`, `assets.py` cũng đọc-sửa-ghi. Trong lúc đó app ghi cùng file qua `setAssetStatus` / `revertEnhanced`
(`src/main/projects.ts:146-172`). Kết quả: người dùng bấm "✗ Loại" trong lúc tải tư liệu hoặc làm nét, vài giây
sau script ghi bản cũ đè lên, ảnh bị loại trở lại trạng thái cũ (và có thể được dùng trong video).
`savePlanEdits` với `plan.py`, `answerApproval` với `state.py approval` có cùng kiểu race.
**Sửa:** một cơ chế khoá chung cho cả TS và Python (file lock `.vidcc/<file>.lock` với `O_EXCL` + timeout), và
script dài hạn phải **đọc lại file ngay trước khi ghi rồi merge theo `id`** thay vì ghi cả bản trong bộ nhớ.
Tốt hơn nữa: tách trạng thái do người dùng quyết định (`status`, `reason`) ra file riêng
(`work/assets/review.json`) mà chỉ app và `assets.py` ghi.

### C3. `assemble.py` ghép đoạn cũ, kể cả đoạn lệch thời lượng, mà không báo
> **Đã sửa.** `render.py` có `segment_status` / `--check` (ghi `work/segments/status.json`: fresh/stale/missing);
> `assemble.py` tự render đoạn cũ/thiếu trước khi ghép (`--no-render` để chỉ kiểm tra), viết lại `list.txt` từ plan
> hiện tại, từ chối audio đã đổi sau khi lập kế hoạch, và đo luồng hình + tiếng trước khi thay `final.mp4`. App tự
> chạy `--check` khi plan/tư liệu/đầu vào/`render.json` đổi, gắn nhãn "đoạn cũ" ở Cảnh, Xem trước, Bàn giao.
> Lỗi tìm thêm khi kiểm thử: app ghi `plan.json` bằng JavaScript làm `28.0` thành `28`, đổi mã băm của mọi đoạn
> sau mỗi lần lưu (render lại gần như toàn bộ); mã băm giờ chuẩn hoá số, hash cũ của plan do Python ghi giữ nguyên.
`toolkit/assemble.py:111` chỉ kiểm tra file `seg_NNN.mp4` có tồn tại. Các trường hợp thực tế:
- người dùng bấm **Lưu** (không render) rồi **Ghép lại video** → `final.mp4` không chứa sửa đổi;
- render bị huỷ hoặc lỗi giữa chừng → ghép lẫn đoạn mới và cũ;
- sau "Lập lại kế hoạch", ranh giới đoạn dịch theo chương (`render.py` `segments()`), `list.txt` được ghi lại
  ngay từ đầu (`render.py` main) nhưng `seg_005.mp4` cũ vẫn mang khoảng `a,b` cũ → **video dài/ngắn hơn audio,
  chương lệch tiếng**.

UI cũng coi đoạn "đã render" chỉ vì file tồn tại (`src/main/projects.ts:118`), nên tab Xem trước báo sai.
**Sửa:** tách `seg_hash` + `segments()` của `render.py` thành hàm dùng chung; `assemble.py` từ chối (hoặc tự gọi
render cho) mọi đoạn có hash/`a`/`b` không khớp plan hiện tại, rồi kiểm tra tổng số frame ≈ thời lượng audio.
`snapshot()` nên trả `stale: true` cho đoạn lệch để UI hiện.

### C4. App và agent có thể chạy `render.py` (và các script khác) đồng thời trên cùng dự án
> **Đã sửa.** Khoá `render` cho `render.py`, `assemble.py`, `music.py`, `mix.py` (không cần cho `--check`, `--still`,
> `mix --preview`, vốn chỉ đọc hoặc ghi file riêng). Không chờ: lần chạy thứ hai dừng ngay với lời nhắn rõ (agent
> gặp render của app thì làm việc khác rồi quay lại). Tiến trình con của `assemble.py` kế thừa khoá. App tắt các
> nút Render/Ghép/Soạn nhạc và hiện tiến độ khi agent đang render; nút Huỷ chỉ huỷ job của app.
> Lỗi tìm thêm khi kiểm thử: tiến trình con `multiprocessing` (fork) xoá khoá của tiến trình cha khi thoát.
`busy()` (`src/main/jobs.ts:18`) chỉ biết job do app khởi chạy. Agent chạy toolkit qua Bash mà app không biết, nên
nút "Lưu & render phần thay đổi" vẫn bật khi agent đang render. Hai tiến trình cùng ghi `seg_NNN.part.mp4`,
`list.txt`, `state.json` → đoạn hỏng hoặc ffmpeg lỗi khó hiểu.
**Sửa:** khoá theo dự án ở tầng toolkit (`.vidcc/locks/render.lock` chứa PID, kiểm tra tiến trình còn sống), để
mọi đường chạy (app, agent, dòng lệnh) đều tôn trọng. UI đọc lock để vô hiệu hoá nút và hiển thị "Agent đang render".

### C5. Cảnh thẻ chương / mở đầu đã khoá bị mất khi lập lại kế hoạch
> **Đã sửa.** `plan.py` dựng khung cảnh trước, đặt cảnh khoá vào (thẻ chương theo số + tên, rồi theo mốc; cảnh
> thường theo mốc, lệch ≤ 1 s thì gắn cảnh gần nhất, mỗi chỗ một cảnh), rồi mới chọn tư liệu. Cảnh không còn chỗ
> vào `plan.json` → `orphaned_locked` (in cho agent, giữ qua các lần lập lại, tự về chỗ khi mốc khớp lại); tab
> Cảnh hiện banner để áp lại vào cảnh đang ở mốc cũ hoặc bỏ. Không có cảnh khoá thì kết quả y hệt bản cũ.
`Shots.tsx` cho phép đổi ảnh nền của thẻ chương (và đặt `locked: true`), nhưng `plan.py` chỉ tra `locked` cho các
nhóm thân chương (`toolkit/plan.py:155`); thẻ chương luôn được tạo mới (`toolkit/plan.py:130`), thẻ mở đầu cũng vậy.
Vi phạm trực tiếp quy tắc "shots with `locked: true` are never changed by … `plan.py`".
Ngoài ra cảnh khoá được khớp theo `round(s, 1)`; khi SRT/structure đổi làm dịch mốc, cảnh khoá **biến mất không
báo**. **Sửa:** áp dụng `locked` cho mọi loại cảnh; in và ghi vào `plan.json` danh sách cảnh khoá không đặt lại
được (`"orphaned_locked": [...]`) để app hiện cho người dùng.

### C6. Nhạc nền cũ được dùng sau khi đổi tâm trạng hoặc thời lượng
> **Đã sửa.** `music.py` ghi `work/audio/music.json` (tâm trạng, seed, thời lượng, mốc chương, accents, phiên bản);
> `--status` so với cài đặt hiện tại, `--if-stale` chỉ soạn khi lệch. `assemble.py` và "Nghe thử" tự soạn lại khi nhạc
> cũ (~20 s cho 45 phút). Nút "Soạn lại nhạc" thành "Biến tấu khác" (seed mới lưu trong `audio.json`) + "Về bản mặc
> định"; tab Âm thanh hiện bản nhạc đang dùng hoặc lý do sẽ soạn lại, và theo kịp khi agent đổi `audio.json`.
> Soạn nhạc cho nghe thử / biến tấu không còn làm nhảy công đoạn Bàn giao.
`assemble.py:119` và `tools:run preview` (`src/main/index.ts:233`) chỉ soạn nhạc khi `music.wav` **chưa tồn tại**.
`music.py` không có khoá nội dung. Đổi tâm trạng trong tab Âm thanh rồi bấm "Nghe thử" hoặc "Áp dụng: ghép lại
video" → vẫn là nhạc cũ (mix.py chạy lại vì `cfg` đổi, nhưng trộn với `music.wav` cũ). Khi plan đổi thời lượng
(audio mới, sửa SRT), nhạc ngắn hơn video → đoạn cuối im lặng.
**Sửa:** `music.py` ghi `work/audio/music.json` với key (mood, seed, duration, mốc chương, accents, `"v"`);
`assemble.py`/`preview` gọi lại `music.py` khi key lệch.

---

## 3. Cao

### H1. Main process có thể crash vì EPIPE khi ghi vào stdin của Claude Code
> **Đã sửa.** Tái hiện được: khi Claude Code đã đóng stdin nhưng chưa thoát hẳn, gửi tin làm hiện hộp thoại
> "Uncaught Exception: write EPIPE" và app đứng. Thêm listener lỗi cho stdin, chỉ ghi khi tiến trình còn đọc. Tin của
> người dùng chưa được lượt nào nhận (trước `system/init`) mà tiến trình chết thì được khởi động lại và gửi lại đúng
> một lần; lỗi lần nữa thì feed ghi "Tin nhắn chưa gửi được" kèm lý do từ stderr. Tin `[APP]` không gửi lại; bấm
> "Tắt agent" thì không gửi lại. Trước đây tin bị mất lặng lẽ.
`src/main/agent.ts:144-146`: `s.proc?.stdin?.write(...)` không có listener `'error'` trên `stdin`. Nếu `claude`
thoát sớm (cờ không hỗ trợ, resume lỗi, chưa đăng nhập), lần ghi tiếp theo phát `EPIPE` trên stream không có
handler → **uncaught exception trong main process** (Electron hiện hộp thoại lỗi / thoát). Chính đường "retry không
có `--permission-prompts`" (`agent.ts:127-132`) dễ kích hoạt việc này.
**Sửa:** `proc.stdin.on('error', …)` ghi vào feed; kiểm tra `proc.exitCode === null` trước khi ghi.

### H2. Phiên không resume được thì kẹt vĩnh viễn
> **Đã sửa.** Nhận diện `startup_failure_reason: "resume_target_not_found"` (đúng như Claude Code 2.1 trả về) hoặc stderr
> "No conversation found": app tự mở phiên mới, ghi `session.json` mới, báo trong feed, và gửi cho agent bối cảnh khôi
> phục (đọc state/approvals/work, giữ lựa chọn của người dùng, yêu cầu ban đầu, ~20 tin gần nhất) cùng tin đang chờ.
`agent.ts:96`: nếu `.vidcc/session.json` có `started: true` thì luôn `--resume <id>`. Claude Code lưu phiên theo
đường dẫn cwd trong `~/.claude/projects/` và tự dọn phiên cũ (mặc định 30 ngày). Di chuyển thư mục dự án, đổi
`projectsRoot`, đổi máy, hay mở lại dự án sau một tháng → `--resume` lỗi, trạng thái `error`, bấm "Chạy / tiếp tục"
lại lỗi y hệt. Trái với "recoverable after any failure" (và CLAUDE.md khẳng định di chuyển dự án không làm render
lại, nên người dùng sẽ di chuyển).
**Sửa:** nhận diện lỗi "No conversation found" (stderr/exit), tự tạo phiên mới với prompt khôi phục
("đọc `.vidcc/state.json`, `work/*` rồi tiếp tục"), ghi `session.json` mới và báo trong feed.

### H3. Tiến trình con mồ côi khi huỷ job hoặc thoát app
> **Đã sửa.** Xác nhận trên Linux: "Huỷ" để lại worker render và ffmpeg chạy tới hết (render vẫn hoàn thành), khoá
> `render` bị coi là chết trong lúc chúng còn ghi. Giờ job và Claude Code chạy trong nhóm tiến trình riêng
> (`src/main/proctree.ts`); "Huỷ" giết cả cây (Windows `taskkill /T /F`) và dọn file `.part`. "Tắt agent": ngắt lượt,
> đóng stdin, chờ 5 s, rồi dừng cả các lệnh Bash agent đang chạy (danh sách con lấy trước khi dừng). Đóng app khi còn
> việc: hộp thoại liệt kê việc đang chạy; Thoát thì dừng sạch rồi mới thoát. Khoá coi tiến trình zombie là đã chết.
- `cancelJobs` gọi `p.kill()` (`src/main/jobs.ts:88`); trên Windows chỉ giết `python.exe` cha, các worker
  `multiprocessing` và `ffmpeg` vẫn chạy và tiếp tục ghi file.
- `before-quit` (`src/main/index.ts:294`) chỉ `stdin.end()` cho agent; `setTimeout` kill 5 s trong `stop()` không
  bao giờ chạy vì app đã thoát. Job toolkit không bị huỷ. Với `claude.cmd` (`shell: true`) `kill()` chỉ giết `cmd.exe`.
**Sửa:** trên Windows dùng `taskkill /PID <pid> /T /F`; trên POSIX spawn với `detached: true` và giết process group
(`process.kill(-pid)`). Trong `before-quit` gọi `event.preventDefault()`, dừng mọi thứ rồi mới `app.exit()`.

### H4. Sao chép file đồng bộ làm đơ toàn bộ app
> **Đã sửa** (cùng M9). Đo được: chép 2 GB đứng app 1,1 s trên đĩa rất nhanh của máy review (ước 7–20 s trên laptop có
> antivirus). Giờ mọi bản chép là stream không chặn qua `.part` (`src/main/copy.ts`): tạo dự án trả về ngay, việc nhập
> đầu vào (thư mục máy hoặc Drive) là job có tiến độ MB và Huỷ; bỏ file hệ thống; `project.json` ghi trạng thái nhập;
> tab Đầu vào có "Nhập lại từ nguồn" (giữ file đã đủ) và cảnh báo khi nhập thất bại, bị huỷ hoặc bị gián đoạn; agent
> tự chạy sau khi nhập đủ nếu dự án tạo bằng "Tạo & bắt đầu". "+ Thêm file", nhạc, intro/outro cũng không còn chặn.
`copyLocalInputs`, `importExtraInput`, `importMusicTrack` (`src/main/projects.ts:72,201,207`) và `addStock`
dùng `copyFileSync` trên main process. Audio 45 phút WAV, video tham khảo hay intro nhiều GB → cửa sổ "Not
responding", mọi IPC treo. **Sửa:** `fs.promises.copyFile` (hoặc stream có tiến độ) trong một job `setup`.

### H5. Cam kết "agent không thấy thông tin đăng nhập" không được cưỡng chế
> **Đã sửa (mức tốt nhất có thể).** Agent chạy với `--settings` (`src/main/guard.ts`): luật chặn Read/Edit vào thư mục
> dữ liệu app, `~/.claude`, `~/.ssh`, `~/.aws`, … và hook `toolkit/guard.py` trên Bash + công cụ file (nhận cả `~`,
> `$HOME`, `%APPDATA%`, `C:\`, `/c/`, dấu cách escape; cho phép venv của toolkit). Kiểm chứng với Claude Code thật
> (haiku): `cat` bị hook chặn, Read bị luật chặn, lệnh hợp lệ chạy, bí mật không lọt. Client secret mã hoá bằng
> safeStorage (file cũ tự chuyển). README nói rõ đây không phải sandbox. WebFetch giữ nguyên theo lựa chọn.
Agent có `Bash` không giới hạn (`agent.ts:14,67`) và đọc nội dung web (WebFetch, trang LoC/Commons) nên có rủi ro
prompt injection. Bằng Bash nó đọc được `%APPDATA%/VidCC Studio/settings.json` (chứa `googleClientSecret` dạng
rõ), `google-token.bin` (DPAPI của Windows giải mã được bởi bất kỳ tiến trình nào cùng user), cũng như mọi file
khác của người dùng. README ghi "Agent chỉ làm việc trong thư mục dự án" nhưng chỉ Edit/Write bị giới hạn; Bash thì không.
**Sửa (theo mức chi phí):**
1. Truyền `--settings` với `permissions.deny` cho `Read`/`Edit` vào thư mục `userData` của app và `~/.claude`.
2. Không lưu `googleClientSecret` dạng rõ: mã hoá bằng `safeStorage` như refresh token.
3. Viết lại câu trong README cho đúng thực tế ("playbook yêu cầu…", không phải "không thể").
4. Về lâu dài: bật sandbox Bash của Claude Code nếu dùng được trên Windows, hoặc chỉ cho phép
   `Bash("$VIDCC_PY" *)`, `Bash(ls *)` … thay vì `Bash` trơn.

### H6. Nút mở "file" trong phê duyệt có thể chạy file thực thi do agent tạo
> **Đã sửa.** `shell:openPath` chỉ mở thư mục và loại file an toàn (`SAFE_OPEN_EXT`: ảnh, video, âm thanh, văn bản,
> pdf/docx/xlsx), xét theo đường dẫn thật sau symlink và phải nằm trong dự án; còn lại chỉ hiện trong thư mục. Thẻ duyệt gắn
> ⚠ "chỉ mở thư mục" cho file lạ. Link ngoài chỉ `http(s)`; cửa sổ app không bị điều hướng sang trang khác.
`Approvals.tsx:32-33` gọi `api.openPath(id, f)` với `f` lấy từ `approvals.json` (agent ghi). `shell.openPath` mở
bằng trình mặc định, nên `.bat`, `.cmd`, `.exe`, `.lnk`, `.hta`, `.html` sẽ **chạy**. Kết hợp với H5, một trang web
độc hại có thể khiến người dùng tự chạy mã chỉ bằng một cú bấm "duyệt".
**Sửa:** trong `shell:openPath` chỉ mở các đuôi media/văn bản có trong danh sách cho phép; còn lại dùng
`showItemInFolder`. Tương tự, `setWindowOpenHandler` (`index.ts:78`) nên chỉ `openExternal` với `https?:`.

### H7. `requirements.txt` không ghim phiên bản
> **Đã sửa.** `toolkit/requirements.txt` ghim `numpy==2.5.5`, `pillow==13.0.0`, `opencv-python-headless==5.1.0.95` (bộ đã
> chạy toàn chuỗi trong phiên sửa lỗi) kèm sha256 mọi file trên PyPI, sinh bằng `scripts/pin_requirements.py`. Cài bằng
> `--require-hashes --only-binary :all:` (gói bị sửa bị từ chối: đã thử), bỏ bước nâng pip không ghim. Python tối thiểu
> 3.12 (numpy 2.5); venv cũ < 3.12 được tạo lại. Kiểm tra máy so phiên bản đã cài với bản ghim và báo "cần cập nhật".
`toolkit/requirements.txt` dùng `>=` cho numpy, pillow, opencv, trái quy tắc "exact version pins". Hai máy cài
cách nhau vài tháng sẽ có numpy/OpenCV khác nhau (OpenCV DNN + ONNX nhạy với phiên bản; numpy 2 đổi ABI), và
render/enhance có thể ra khác hoặc hỏng. **Sửa:** ghim chính xác (`numpy==…`, `pillow==…`,
`opencv-python-headless==…`), cân nhắc `--require-hashes`.

### H8. Bộ đọc stdout của job cắt dòng sai và có thể làm hỏng UTF-8
> **Đã sửa; mức độ thực tế thấp hơn đánh giá ban đầu.** Với output thường (mỗi dòng ghi một lần, `flush=True`) không
> tái hiện được trên Linux; với dòng dài hơn một lần đọc (84 KB) mã cũ hỏng toàn bộ (0/40 dòng tiến độ, ký tự `�`).
> Bộ tách dòng dùng chung `src/main/lines.ts` (giữ phần dư, `StringDecoder` UTF-8) cho job toolkit và log cài đặt; kiểm cả
> trường hợp gửi từng byte. Thêm: toàn bộ output mỗi job ghi vào `.vidcc/logs/` (giữ 30 file), banner lỗi có "Xem log đầy đủ".
`src/main/jobs.ts:53-56`: mỗi `chunk` được `String(chunk).split(/\r?\n/)` độc lập, không giữ phần dư. Một dòng
`@@vidcc {...}` bị cắt giữa hai chunk sẽ hỏng JSON (mất tiến độ) và phần còn lại lọt vào log lỗi; ký tự UTF-8 nhiều
byte (tiếng Nhật/Việt trong thông báo) bị cắt đôi thành `�`. `setupToolkit` (`env.ts`) có cùng lỗi.
**Sửa:** `p.stdout.setEncoding('utf8')` và đệm dòng như `agent.ts` đã làm.

### H9. `[APP]` notify tốn một lượt agent mỗi lần
> **Đã sửa.** `notifyAgent` không gửi tin nữa: ghi `.vidcc/app_notes.jsonl`; hook `toolkit/notes.py` (UserPromptSubmit +
> PostToolUse) chèn ghi chú chưa giao vào ngữ cảnh lượt đang chạy dưới dạng `additionalContext`. Kiểm với Claude Code thật:
> 3 ghi chú (một thêm giữa lượt) đến đủ trong 1 lượt hội thoại. Agent nghỉ thì ghi chú chờ, không mất; phiên mới (H2)
> nhận 10 ghi chú gần nhất. Feed hiện "📝 Ghi cho agent … · chờ agent / đã giao".
`notifyAgent` (`agent.ts:176-179`) gửi một tin nhắn user thật. Mỗi lần người dùng render, ghép, chọn thumbnail
từ app là agent chạy thêm một lượt (tốn hạn mức Pro/Max, và nếu agent đang làm thì chen vào giữa). Khi agent
không chạy thì thông báo bị bỏ hẳn, nên lúc resume agent không biết người dùng đã đổi gì.
**Sửa:** ghi các ghi chú app vào `.vidcc/app_notes.jsonl`; playbook dặn đọc file này đầu mỗi lượt; chỉ gửi tin
nhắn khi thật sự cần agent hành động.

---

## 4. Trung bình

| # | Vấn đề | Vị trí | Gợi ý |
|---|---|---|---|
| M1 | `writeJson` phía app không atomic; `read_json` Python chỉ bắt `FileNotFoundError`, nên đọc trúng file đang ghi dở → script crash `JSONDecodeError`. Trên Windows `os.replace` có thể `PermissionError` khi file đang mở (antivirus, app đọc). | `projects.ts:24`, `common.py:74-87` | App ghi tmp + `renameSync`; Python retry ngắn khi `JSONDecodeError`/`PermissionError`; tên tmp duy nhất (`.tmp.<pid>`). |
| M2 | **Đã sửa.** Đo trên dự án giả lập 45 phút (368 cảnh, 32 đoạn): thêm một chương ở đầu → render lại 33/33 đoạn, tách một câu phụ đề ở đầu → 32/32. ID chỉ là một phần: nguyên nhân lớn hơn là `plan.py` chọn lại ảnh dây chuyền (ngẫu nhiên + đếm lần dùng), đoạn đặt tên theo vị trí, và hash chứa cả thứ không ra pixel (chữ của cảnh, số thứ tự câu phụ đề). Nay: ID = mốc bắt đầu (`t0012345`); hash chỉ gồm `PIXEL_KEYS` và câu phụ đề không kèm số thứ tự; file đoạn đặt tên theo nội dung (`seg_<hash>.mp4`, dọn file không dùng khi mọi đoạn đã mới); lập lại kế hoạch giữ ảnh của cảnh không đổi thời gian, trừ khi ảnh bị loại, không còn hợp từ khoá, hoặc nhóm khoá của cảnh vừa có tư liệu mới (`assets_seen`); `--fresh` để xáo lại. Kết quả: thêm chương 5/33, tách câu 1/32; e2e thật (125 s, 4 chương): thêm chương → 4/11 đoạn render lại, ghép đủ 125,0 s. Kèm sửa lỗi phát hiện thêm: `structure.json` ghi chương theo số thứ tự câu, sửa SRT làm chương lệch câu → `plan.py` tìm lại theo `"text"` (hoặc chữ ghi trong plan trước khi `"cue"` không đổi), không thấy thì dừng với lỗi rõ; `"cue"` agent cố ý đổi thì được tin. Mọi dự án render lại một lần (`"v": 5`). — Mô tả gốc: ID cảnh đánh số tuần tự `sh0000…` và hạt giống chuyển động Ken Burns dùng `id` → chèn/bớt một cảnh đầu video làm **mọi đoạn sau render lại** dù không đổi gì. Trái tinh thần "chỉ render phần thay đổi". | `plan.py:109,158`, `render.py:175` | ID ổn định (ví dụ hash của mốc bắt đầu), hạt giống từ `file + round(s,1)`. |
| M3 | **Đã sửa.** Tái hiện cả ba trên fixture (đoạn đổi pixel mà `--check` vẫn báo fresh): đổi ảnh thẻ mở đầu làm đổi nền thẻ chương không có ảnh riêng ở đoạn khác; đổi font (biến môi trường / máy khác) làm đổi mọi phụ đề; sửa câu phụ đề kết thúc 0,1 s trước ranh giới làm đổi đầu đoạn sau. Nay hash gồm nền mặc định của thẻ (chỉ ở đoạn có thẻ dùng nó), file font thực dùng (`font_signature`) và phụ đề tới `SUB_TAIL` (hằng số dùng chung với chỗ vẽ). App kèm Noto Serif/Sans JP Bold (OFL, chép từ gói npm ghim phiên bản vào `toolkit/fonts` khi `npm install`; CI kiểm có font), nên video giống nhau trên mọi máy và hết ô vuông khi máy thiếu font Nhật. Hệ quả đã chấp nhận: mọi dự án render lại một lần sau khi cập nhật. — Mô tả gốc: Nhiều thứ làm đổi pixel nhưng không nằm trong segment hash: `open_bg` (nền thẻ mở đầu/chương lấy từ ảnh đầu tiên của plan), file font đang dùng, cue phụ đề kết thúc trong `[a-0.15, a]`. Trái quy tắc trong CLAUDE.md. | `render.py:59, 397-401` | Thêm `open_bg` + fingerprint của nó, đường dẫn/kích thước font, và mở rộng khoảng cue thêm 0.15 s. |
| M4 | **Đã sửa.** Tái hiện bằng render thật: clip 30 fps chạy 0,83×, phim 16 fps chạy 1,56× rồi đứng hình, và clip 4:3/dọc bị kéo giãn thành 16:9. Nay `render.py` lấy khung theo mốc thời gian của chính clip (đúng mọi fps, kể cả VFR; clip 25 fps ra y như cũ), clip không phải 16:9 giữ tỉ lệ trên nền mờ của chính nó (như `clips.py`), clip ngắn hơn cảnh thì đứng hình khung cuối kèm `WARNING` cho agent; chỉ đoạn có clip render lại (đánh dấu riêng trong hash, chưa tăng `"v"`). Intro/outro và `clips.py` theo `fps` của `render.json` (kiểm: render 30 fps + intro 24 fps → video 30 fps đều). — Mô tả gốc: Clip đọc tuần tự từng frame, giả định fps của clip = fps render. Clip người dùng thêm (`assets.py add --kind clip`) 30 fps hay phim 16 fps sẽ chạy sai tốc độ; nếu `render.json` đổi `fps`, cả clip từ `clips.py` (cố định 25) cũng sai. Intro/outro cũng cố định `fps=25`. | `render.py:184`, `clips.py`, `assemble.py:53` | Seek theo thời gian (`CAP_PROP_POS_MSEC`) hoặc chuẩn hoá clip theo `cfg.fps`; truyền fps vào `normalise_clip`. |
| M5 | **Đã sửa.** Tái hiện: MP3 VBR không có header Xing (60 s thực, đầu file im lặng) bị đọc thành 92,2 s, hai MP3 nối bằng `cat` (300 s) thành 285 s, và **ffprobe sai y như banner**, nên đóng gói ffprobe không sửa được. Hệ quả sau C3: plan dài 92 s, `assemble.py` từ chối mãi ("joined audio 60.01 s instead of 92.20 s"), không bao giờ ra video. Nay lời đọc được đo bằng giải mã cả luồng audio (`audio_duration`, ~6 s cho 45 phút, nhớ trong `work/audio/durations.json` theo tên + kích thước + mtime) ở plan/mix/assemble; `plan.py` ghi chú khi header lệch > 1 s (stdout + bảng công đoạn). Dự án cũ: lệch header bình thường (~50 ms) vẫn trong ngưỡng, không phải lập lại. — Mô tả gốc: `ffmpeg-static` không có ffprobe → `media_duration` rơi về đọc banner `ffmpeg -i`, với MP3 VBR không có header Xing là **ước lượng theo bitrate** (lệch vài giây). Duration này quyết định độ dài plan, đoạn fade cuối, độ dài nhạc. | `common.py:145-168` | Đóng gói `ffprobe-static` (ghim phiên bản) hoặc đo chính xác bằng `ffmpeg -i … -f null -` lấy `time=` cuối. |
| M6 | Giấy phép tư liệu không được thu thập: Commons ghi "see file page", LoC ghi "check rights advisory". Ảnh CC BY-SA cần ghi tác giả; playbook bảo "hỏi trước khi dùng tư liệu giấy phép không rõ" nhưng mọi tư liệu đều "không rõ" → hoặc hỏi mọi thứ, hoặc lờ đi. | `fetch_assets.py:90,148` | Lấy `extmetadata` (LicenseShortName, Artist) của Commons theo lô 50 file/lần; `rights_advisory` từ JSON item của LoC; ghi vào manifest và vào phần credits của `description.txt`. |
| M7 | `description.txt` (agent viết, chứa mốc chương) không cập nhật khi người dùng đổi intro rồi ghép lại từ app; `chapters.txt` thì có dời. Mô tả YouTube sẽ sai mốc. | `assemble.py`, playbook bước deliver | Để `assemble.py` sinh khối chương trong description từ một template/placeholder, hoặc app cảnh báo khi `chapters.txt` mới hơn `description.txt`. |
| M8 | Xoá intro/outro khỏi thư viện trong khi dự án đang tham chiếu → `assemble.py` chỉ in `WARNING … skipped`, video ra không có intro mà UI không báo. | `stock.ts:removeStock`, `assemble.py:74` | Kiểm tra tham chiếu trước khi xoá; `assemble.py` ghi cảnh báo vào `delivery.json` để UI hiện. |
| M9 | **Đã sửa cùng H4.** Tải Drive thất bại khi tạo dự án → dự án tồn tại nhưng input rỗng, không có nút "tải lại". Tải Drive cũng không resume, trùng tên file thì ghi đè. | `index.ts:113-127`, `google.ts:323` | Nút "Nhập lại đầu vào" dùng lại `meta.source`; bỏ qua file đã đủ kích thước. |
| M10 | **Đã sửa.** Tái hiện với Drive giả: chunk bỏ qua không thành file thủng (Drive không nhận dữ liệu có khoảng trống) mà thành lỗi sau khi đã gửi hết file; lỗi thật nặng hơn là (1) mạng mất ~30 s là hỏng cả lượt tải, (2) agent ghép lại `final.mp4` trong lúc tải thì Drive nhận file trộn cũ/mới và app báo thành công. Nay: 308 không `Range` = gửi lại từ 0; sau lỗi mạng/5xx/429 chờ tăng dần rồi hỏi Drive đã nhận tới đâu, bỏ cuộc sau 10 phút không tiến triển; MD5 cuối so với `md5Checksum` (lệch thì xoá bản trên Drive); tải từ hard link chụp lúc bắt đầu trong `.vidcc/upload/` (không có hard link thì đọc tại chỗ và bỏ bản tải nếu file đổi); upload có Huỷ và nằm trong hộp thoại thoát app. — Mô tả gốc: Upload resumable: phản hồi 308 không có header `Range` nghĩa là **chưa nhận byte nào**, nhưng code nhảy `off = end`, bỏ qua chunk; sau lỗi mạng cũng gửi lại mù thay vì hỏi trạng thái. | `google.ts:188` | `off = range ? … : off` khi không có Range; sau lỗi gửi `PUT` với `Content-Range: bytes */size` để lấy offset. |
| M11 | **Đã sửa.** Tái hiện: với `py -3.13` mọi job toolkit thất bại với thông báo trống; với `py`/`python` toolkit chạy bằng Python hệ thống (thiếu thư viện, hoặc khác bản ghim mà bộ đệm render vẫn coi là mới) và agent có thể tự `pip install`. Nay toolkit chỉ chạy bằng venv: chưa có venv thì job báo "Bộ công cụ Python chưa được cài…" (người bấm cài), kiểm tra nền và `--status` bỏ qua; agent không khởi động, tin nhắn chờ trong `.vidcc/toolkit_wait.json` (giữ qua lần mở lại app) và tự gửi khi cài xong; Tắt agent lúc chờ thì bỏ hàng chờ. Lỗi khởi chạy Python hiện lý do. Playbook cấm agent cài gói Python. Venv lệch bản ghim vẫn chỉ cảnh báo (theo quyết định). — Mô tả gốc: Khi venv chưa có, `toolkitPython()` trả về chuỗi cài đặt (`py`, `py -3.13`) và `spawn` dùng nguyên chuỗi đó → ENOENT; `VIDCC_PY` cho agent cũng là `py -3.13` trong ngoặc kép → "command not found". ROADMAP 0.1 đã tick mục này. | `env.ts:28-30,64`, `jobs.ts:50` | Dùng `pythonCommand()` ở mọi chỗ, hoặc từ chối chạy toolkit khi chưa có venv kèm thông báo rõ. |
| M12 | Sao chép cùng một thư mục dự án → hai dự án cùng `meta.id`; `projectDirs` trỏ về một thư mục, React key trùng, thao tác có thể rơi vào nhầm dự án. | `projects.ts:78-90` | Phát hiện trùng id khi liệt kê, cấp id mới cho bản sao. |
| M13 | `BASH_DEFAULT_TIMEOUT_MS=600000` kèm chú thích "để render chạy foreground", nhưng render 45 phút mất ~25 phút (playbook), quá giới hạn 10 phút của Bash. | `env.ts:71-72` | Sửa chú thích; playbook đã bảo chạy nền. App nên đọc `segment_done` từ `state.json` để hiện tiến độ render của agent như một job. |
| M14 | Range header không hợp lệ (`start` ≥ size, `bytes=-N` với N > size) cho `content-length` âm hoặc `createReadStream` ném lỗi trong protocol handler. | `index.ts:54-64` | Trả 416 khi range không hợp lệ; kẹp `start ≥ 0`. |

---

## 5. Đánh giá theo mảng

### 5.1 Main process (Electron)
- Tốt: `contextIsolation`, CSP chặt ở renderer, `safeJoin` cho mọi đường dẫn từ renderer, OAuth loopback +
  PKCE + `state`, refresh token mã hoá, upload resumable chunk 16 MiB.
- `sandbox: false` cho preload không cần thiết (preload chỉ dùng `contextBridge` + `ipcRenderer`), nên bật lại.
- Không có handler `will-navigate`: một `<a href>` không có `target` sẽ điều hướng cửa sổ chính.
- `project:updateMeta` nhận patch tuỳ ý từ renderer (kể cả `id`, `source`), nên chỉ cho phép các khoá cần thiết.
- `history()` đọc toàn bộ `events.jsonl` mỗi lần mở dự án; file tăng không giới hạn. Nên xoay vòng hoặc đọc ngược phần đuôi.
- `App.tsx:16` chạy `runChecks()` (spawn `claude --version`, Python, import cv2, ffmpeg) **mỗi lần chuyển màn
  hình**, có thể mất vài giây trên Windows. Nên cache và chỉ chạy lại khi bấm "Kiểm tra lại" hoặc đổi cài đặt.
- `getSettings()` gọi `mkdirSync(projectsRoot)`: đường dẫn sai (ổ đĩa rút ra) làm mọi IPC ném lỗi.

### 5.2 Agent (`agent.ts`)
- Phân tích stream-json chắc chắn, đệm dòng đúng, bỏ qua sự kiện subagent cho feed gọn.
- `result` đặt trạng thái `idle` ngay cả khi còn tin nhắn người dùng đang xếp hàng: UI báo "Agent chờ" trong lúc
  agent vẫn làm lượt tiếp.
- Chưa xử lý `rate_limit_event` (đã có trong ROADMAP 0.3); hiện người dùng chỉ thấy agent im lặng.
- `installSkills` dùng `cpSync … force` nhưng không xoá file đã bỏ khỏi skill: cập nhật app để lại file cũ trong
  `.claude/skills` của dự án.
- `--add-dir toolkitDir()` cho agent quyền **ghi** (với `acceptEdits`) vào toolkit cài đặt. Bản cài NSIS per-user
  nằm ở `%LOCALAPPDATA%\Programs` nên ghi được. Agent "sửa nóng" toolkit sẽ ảnh hưởng mọi dự án và mất khi cập nhật.
  Nên thêm `permissions.deny` cho `Edit/Write` vào đường dẫn toolkit.

### 5.3 Renderer (React)
- Gọn, ít state, dùng đúng `vidcc://` + cache-bust theo `mtime`.
- Nhiều `api.runTool(...)` không `catch` (nút "Lập lại kế hoạch", "Ghép lại video" ở Bàn giao, "Làm nét",
  `apply` ở Tư liệu): lỗi thành unhandled rejection, người dùng không thấy gì ngoài banner job.
- `Approvals`: `sent` được đặt `true` trước khi gọi; nếu IPC lỗi thì thẻ bị khoá vĩnh viễn.
- `Activity` dùng `key={i}` trên mảng bị cắt đầu (`slice(-2500)`): `<details>` đang mở nhảy sang mục khác khi có
  sự kiện mới. Dùng `t + toolId` làm key. Danh sách 2.500 phần tử không ảo hoá sẽ chậm dần.
- Lẫn ngôn ngữ: thông điệp công đoạn từ toolkit là tiếng Anh ("Building shot list", "Rendering 3 of 36
  segments") và hiện nguyên trong bảng công đoạn, trái quy tắc "UI text in Vietnamese". Nên để toolkit phát mã +
  tham số và app dịch.
- `Shots`: lọc theo `text` (đã cắt còn 60 ký tự) nên tìm câu dài không ra.

### 5.4 Toolkit
- **render.py** đẹp và có chủ đích: canvas 1.2× để Ken Burns không phóng quá, grade tông sepia nhẹ, vignette,
  ngắt dòng CJK tránh kana nhỏ/dấu câu đầu dòng, crossfade, fade cuối. Ghi chú:
  - Grain được "nướng" vào canvas nên phóng to cùng ảnh thay vì là hạt phim động; nếu muốn hạt thật thì cộng sau `warpAffine` (và tính vào hash).
  - `Image.open` không áp `exif_transpose`: ảnh chụp điện thoại người dùng thêm vào bị xoay.
  - `.part.mp4` sót lại khi crash không được dọn (đã có trong ROADMAP 0.2).
  - ~~Đánh số đoạn theo vị trí~~ — **đã sửa cùng M2** (`seg_<hash>.mp4`).
- **plan.py**: thiếu kiểm tra đầu vào do agent viết (`cue` ngoài phạm vi → `IndexError` không rõ nghĩa). Nếu
  chương đầu bắt đầu ≤ 2,5 s thì không có cảnh mở đầu và khoảng 0…`first` là **màn đen** (shot 0 với `t < 0`).
- **mix.py**: `duck_curve` giải mã lại toàn bộ 45 phút lời đọc cho mỗi lần "Nghe thử 75 giây"; nên cache
  `duck.wav` theo fingerprint của giọng + `duck_db`. Fingerprint chỉ băm 64 KB đầu (không có đuôi như `render.py`).
- **music.py**: `update_stage(p, "deliver", …)` khi chạy từ tab Âm thanh làm bảng công đoạn "Bàn giao" nhảy.
- **fetch_assets.py**: `Retry-After` dạng ngày HTTP bị bỏ qua; `http_get` có thể ngủ tổng cộng vài phút cho một URL hỏng.
- **enhance.py**: tôn trọng nguyên tắc (giữ gốc, không tô màu, gắn cờ khi quá mờ, có bảng trước/sau). Tải TIFF
  đến 300 MB vào RAM; nên stream ra file tạm.
- **Chung**: không có kiểm thử nào. Các script có `main()` dài, khó test từng phần. Font được dò ở hai nơi
  (`vidcc/common.py` và `skills/yt-thumbnail/scripts/make.py`) với danh sách khác nhau.

### 5.5 Skill thumbnail
- Thiết kế tốt: style tách khỏi code, `check.py` có mã thoát rõ ràng, ảnh từ AI khác chỉ vào qua `--background`.
- `setMainThumb` báo cho agent "bản cũ giữ ở `thumbnail_A.jpg`", nhưng theo `SKILL.md` thì `thumbnail_A.jpg` thường
  là phương án A do skill tạo ra, nên bản chính cũ không được sao lưu và thông báo sai. Nên lưu bản cũ thành
  `thumbnail_prev_<n>.jpg`.
- `check.py` trả "đạt" khi chỉ lỗi quy tắc kênh (`!`); UI hiện "Đạt chuẩn YouTube" là đúng, nhưng nên hiện số cảnh báo `!` cạnh đó.

### 5.6 Playbook
- Rõ ràng, có thứ tự công đoạn, có bài học thực tế. Nhất quán với toolkit ở hầu hết chỗ.
- Mâu thuẫn với dữ liệu: "hỏi trước khi dùng tư liệu giấy phép không rõ" trong khi toolkit không bao giờ ghi giấy
  phép rõ (M6).
- Chưa nói agent phải làm gì khi người dùng đang có job chạy (C4) hay khi thấy cảnh khoá không đặt lại được (C5).
- Bước deliver bảo viết chương vào `description.txt` từ `chapters.txt`, nhưng không nói phải viết lại sau khi
  người dùng ghép lại (M7).

### 5.7 Build, CI, tài liệu
- Phụ thuộc npm ghim chính xác; `typecheck` đạt; CI Windows build được bộ cài.
- CI không kiểm tra gì phía Python (cú pháp, lint, chạy thử). CLAUDE.md mô tả cách test bằng dự án fixture 5 phút
  nhưng repo không có script/fixture nào. Đề xuất job Ubuntu: tạo fixture (audio sine + SRT + vài ảnh sinh ra),
  chạy `plan → render → assemble`, kiểm tra thời lượng output = audio ±0,1 s và render lần hai không render lại đoạn nào.
- Không có ESLint/Prettier hay ruff; chấp nhận được với quy mô hiện tại nhưng nên có ruff tối thiểu cho Python.
- README nói "Agent chỉ làm việc trong thư mục dự án", "agent không bao giờ thấy token": cần chỉnh cho khớp thực tế (H5).
- ROADMAP 0.1 đã tick mục gọi Python qua `.exe` thật nhưng còn M11.

---

## 6. Gợi ý nhỏ

- `safeJoin` từ chối tên hợp lệ bắt đầu bằng `..` (ví dụ `..notes.txt`); kiểm tra `r === '..' || r.startsWith('..' + sep)`.
- `copyLocalInputs` ném lỗi với symlink hỏng; bỏ qua thay vì làm hỏng cả bước nhập.
- `importExtraInput` / `importMusicTrack` ghi đè trùng tên không hỏi.
- `connect()` của Google không `clearTimeout` sau khi thành công.
- `quoteArg` cho cmd.exe không thoát `%` và `!` (hiếm gặp trong đường dẫn nhưng có thể).
- `Settings.language` không được dùng ở đâu.
- `index.ts` `tools:run` khai báo `meta` nhưng không dùng.
- `chapters.txt` không kiểm tra quy tắc chương của YouTube (≥ 3 chương, mỗi chương ≥ 10 s), nên cảnh báo.
- `contact_sheet.py` vẫn gán số cho ảnh không mở được (ô trống), dễ làm agent loại nhầm số.
- `Home` gọi `listProjects()` (đọc đồng bộ mọi dự án) cho mỗi sự kiện `project-changed`, kể cả mỗi đoạn render xong; nên debounce.

---

## 7. Thứ tự sửa đề xuất

1. **Toàn vẹn dữ liệu** (C1, C2, C3, C4, M1): khoá theo dự án + đọc-merge-ghi + `assemble.py` kiểm tra hash. Đây là
   tiền đề cho mục tiêu Phase 0 "3 video liên tiếp, ≤ 3 lần can thiệp".
2. **Human edits win** (C5, M2) và **nhạc cũ** (C6).
3. **Ổn định tiến trình** (H1, H2, H3, H4, H8): khớp với ROADMAP 0.2.
4. **An toàn** (H5, H6) trước khi chia sẻ app cho người khác.
5. **Tái lập được** (H7, M5) và **kiểm thử fixture trên CI**, để mọi thay đổi sau có lưới an toàn.
6. Phần còn lại theo ROADMAP.
