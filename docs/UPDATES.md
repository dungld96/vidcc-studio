# Tự cập nhật: dựng máy chủ cập nhật

App đã cài tự kiểm tra bản mới, tự tải về, rồi cài khi người dùng thoát app hoặc bấm **Khởi động lại để cập nhật**.
Bản mới không bao giờ được cài khi đang có việc chạy (chạy tự động qua đêm, hàng đợi): bấm cập nhật lúc đang có việc
thì app hỏi trước, giống khi thoát app. Mở lại thì agent làm tiếp phần đang dở.

Vì repo này private, bản phát hành không đặt trên GitHub Releases (app sẽ phải mang theo token GitHub). Thay vào đó
app đọc từ **một thư mục HTTPS công khai** do bạn giữ. Thư mục đó chỉ chứa bộ cài, không chứa mã nguồn:

```
https://<địa-chỉ-của-bạn>/
├── latest.yml                          ← bản mới nhất là bản nào (app đọc file này)
├── VidCC-Studio-Setup-0.2.0.exe        ← bộ cài
├── VidCC-Studio-Setup-0.2.0.exe.blockmap
├── VidCC-Studio-Setup-0.1.0.exe        ← các bản cũ: nên giữ lại
└── VidCC-Studio-Setup-0.1.0.exe.blockmap
```

Ba file của mỗi bản do CI tạo ra (`npm run dist:win` trên máy cũng tạo ra nếu đặt `-c.publish.url`). Nhờ file `.blockmap`
của bản cũ, app chỉ tải phần thay đổi thay vì cả bộ cài; thiếu nó thì app tải cả bộ cài, vẫn chạy được.

Địa chỉ thư mục được ghi vào app **lúc build** (biến `VIDCC_UPDATE_URL`). Bản build không có địa chỉ thì không tự cập
nhật (Cài đặt → Cập nhật ghi rõ điều này). Vì vậy bản đầu tiên phát cho người dùng phải là bản đã build có địa chỉ.

## Cách 1 (khuyên dùng): Cloudflare R2, CI tự tải lên

R2 miễn phí tới 10 GB lưu trữ và không tính tiền lượt tải, đủ cho vài chục phiên bản. Mọi dịch vụ tương thích S3
(Amazon S3, Backblaze B2, DigitalOcean Spaces, MinIO…) cũng làm theo đúng các bước này, chỉ khác địa chỉ endpoint.

### 1. Tạo bucket và mở công khai

1. Đăng nhập <https://dash.cloudflare.com> → **R2 Object Storage** → **Create bucket**, đặt tên, ví dụ `vidcc-updates`.
2. Vào bucket → **Settings** → **Public access**:
   - có tên miền trên Cloudflare: **Custom Domains → Connect Domain**, ví dụ `updates.ten-mien-cua-ban.com` (nên dùng);
   - chưa có: **R2.dev subdomain → Allow Access**, được địa chỉ dạng `https://pub-xxxxxxxx.r2.dev`.
     (Cloudflare giới hạn tốc độ địa chỉ r2.dev; ít người dùng thì vẫn ổn.)
3. Ghi lại địa chỉ công khai này. Muốn để bộ cài trong một thư mục con (ví dụ `win/`) thì địa chỉ là
   `https://updates.ten-mien-cua-ban.com/win`.

### 2. Tạo khoá cho CI

**R2 → Manage R2 API Tokens → Create API token**: quyền **Object Read & Write**, chỉ cho bucket vừa tạo. Ghi lại
**Access Key ID**, **Secret Access Key**, và endpoint dạng `https://<account-id>.r2.cloudflarestorage.com`.

### 3. Khai báo trong GitHub

Repo → **Settings → Secrets and variables → Actions**.

Tab **Variables** (không bí mật, sẽ nằm trong app):

| Tên | Giá trị |
|---|---|
| `VIDCC_UPDATE_URL` | địa chỉ công khai ở bước 1, ví dụ `https://updates.ten-mien-cua-ban.com/win` |
| `UPDATE_S3_PREFIX` | thư mục con trong bucket nếu có, ví dụ `win` (bỏ trống nếu để ở gốc) |

Tab **Secrets**:

| Tên | Giá trị |
|---|---|
| `UPDATE_S3_ENDPOINT` | `https://<account-id>.r2.cloudflarestorage.com`, chỉ tới `.com`, **không** kèm `/<tên-bucket>` mà trang R2 hiện phía sau (S3 của Amazon: bỏ trống) |
| `UPDATE_S3_BUCKET` | `vidcc-updates` |
| `UPDATE_S3_ACCESS_KEY_ID` | Access Key ID |
| `UPDATE_S3_SECRET_ACCESS_KEY` | Secret Access Key |
| `UPDATE_S3_REGION` | không cần cho R2; S3 của Amazon thì ghi vùng, ví dụ `ap-southeast-1` |

Khoá chỉ nằm trong CI, không bao giờ vào app.

### 4. Phát hành một bản

1. Tăng `version` trong `package.json` (ví dụ `0.1.0` → `0.2.0`) và commit lên `main`.
2. Tạo tag đúng phiên bản đó và đẩy lên:
   ```bash
   git tag v0.2.0
   ```
   ```bash
   git push origin v0.2.0
   ```
3. CI build bộ cài, kiểm tra tag khớp `package.json`, rồi tải lên: bộ cài và `.blockmap` trước, `latest.yml` sau cùng
   (app không bao giờ thấy một `latest.yml` trỏ tới file chưa có).
4. Kiểm tra: mở `https://<địa-chỉ>/latest.yml` trên trình duyệt phải thấy `version: 0.2.0`.

App đang mở kiểm tra lúc khởi động và 4 giờ một lần; muốn ngay thì Cài đặt → **Kiểm tra cập nhật**.

Merge vào `main` không chạy CI. Muốn một bộ cài để thử mà không phát hành: **Actions → Build Windows installer → Run workflow**
trên một nhánh; bộ cài thử được giữ làm artifact 2 ngày. Bản đã phát hành lên máy chủ thì không lưu artifact, nên dung lượng artifact của GitHub (gói Free, repo private:
khoảng 500 MB) đầy cũng không chặn việc phát hành.

## Cách 2: máy chủ web của bạn, tải lên bằng tay

Dùng được mọi nơi phục vụ file tĩnh qua **HTTPS**: hosting có sẵn, VPS chạy nginx/Caddy, NAS…

1. Trong GitHub: **Settings → Secrets and variables → Actions → Variables**, đặt `VIDCC_UPDATE_URL` là địa chỉ thư mục,
   ví dụ `https://ten-mien-cua-ban.com/vidcc`. Không đặt các secret `UPDATE_S3_*`: CI sẽ chỉ build.
2. Phát hành như bước 4 ở trên (tăng version, đẩy tag). CI build xong thì dừng ở đó (không có chỗ để tải lên).
3. Tải artifact **VidCC-Studio-Setup** của lần chạy đó (giữ 7 ngày), giải nén, chép lên máy chủ theo thứ tự:
   `VidCC-Studio-Setup-x.y.z.exe`, `VidCC-Studio-Setup-x.y.z.exe.blockmap`, rồi **sau cùng** `latest.yml` (ghi đè file cũ).
4. Để `latest.yml` không bị lưu đệm, ví dụ với nginx:
   ```nginx
   location = /vidcc/latest.yml { add_header Cache-Control "no-cache"; }
   ```

## Ký số (khi có chứng chỉ)

Không có chữ ký, Windows SmartScreen cảnh báo lúc cài lần đầu ("Windows protected your PC" → More info → Run anyway);
tự cập nhật vẫn chạy bình thường. Khi có chứng chỉ ký mã (.pfx):

1. Mã hoá base64: trong PowerShell
   ```powershell
   [Convert]::ToBase64String([IO.File]::ReadAllBytes("cert.pfx")) | Set-Clipboard
   ```
2. Thêm secret `WIN_CSC_LINK` (chuỗi base64 vừa copy) và `WIN_CSC_KEY_PASSWORD` (mật khẩu của .pfx). CI tự ký.

Từ bản đã ký, app chỉ chấp nhận bản cập nhật có cùng chữ ký: đừng phát hành bản không ký sau đó.
Chứng chỉ hết hạn hoặc đổi tên đơn vị thì phát hành một bản chuyển tiếp trước.

## Thử trước khi phát hành thật

Biến môi trường `VIDCC_UPDATE_URL` lúc chạy trỏ app (cả bản build lẫn `npm run dev`) tới một thư mục khác, ví dụ một
thư mục thử nghiệm trong cùng bucket. Trên Windows, cài một bản cũ, đưa bản mới lên thư mục thử, rồi:

```powershell
$env:VIDCC_UPDATE_URL = "https://updates.ten-mien-cua-ban.com/test"; & "$env:LOCALAPPDATA\Programs\VidCC Studio\VidCC Studio.exe"
```

Nhật ký cập nhật nằm trong `<userData>/logs/main.log` (dòng `updater`), có trong "Gói lỗi".

## Khi có sự cố

| App báo | Nguyên nhân thường gặp |
|---|---|
| CI báo `Invalid endpoint` | `UPDATE_S3_ENDPOINT` sai dạng: phải là `https://<account-id>.r2.cloudflarestorage.com`, không xuống dòng, không dấu cách |
| CI báo hết dung lượng artifact (storage) | Chỉ ảnh hưởng bộ cài thử và Cách 2: xoá artifact cũ trong tab Actions, đợi vài giờ để GitHub tính lại |
| Bản build này không có địa chỉ cập nhật | Build khi chưa đặt `VIDCC_UPDATE_URL`: cài lại bằng một bộ cài build sau khi đặt |
| Không kết nối được máy chủ cập nhật | Sai địa chỉ, máy không có mạng, hoặc bucket chưa mở công khai |
| Máy chủ cập nhật chưa có latest.yml | Chưa phát hành bản nào, hoặc sai thư mục con (`UPDATE_S3_PREFIX` ≠ đuôi của `VIDCC_UPDATE_URL`) |
| File tải về bị hỏng | `latest.yml` của một bản, bộ cài của bản khác: tải lên lại cả ba file của cùng một bản |
| Bản cập nhật không có chữ ký số hợp lệ | Bản mới không ký (hoặc ký bằng chứng chỉ khác) trong khi bản đang cài đã ký |
