# Thử A/B: Codex so với Claude Code (3.8, giai đoạn 4)

Mục đích: so chất lượng video của Codex với Claude Code trên cùng đầu vào. Codex đã mở cho người dùng (chọn ở
**Cài đặt → Agent**); quy trình này vẫn dùng được để so lại khi đổi model hay playbook.

## Chuẩn bị (một lần, trên máy Windows)

1. Cài Codex CLI, **Cài đặt → Agent** chọn Codex, **Đăng nhập Codex**. Claude Code đăng nhập như thường.
2. Chạy `node scripts/codex-probe/probe.mjs`: mọi dòng phải ổn (đặc biệt "Ghi ngoài dự án (sandbox)" phải là
   "bị chặn", "Python của toolkit" và "ffmpeg" có phiên bản). Lệch dòng nào thì dừng và báo lại trước khi thử A/B.
3. Hai gói (Claude, ChatGPT) nên còn nhiều hạn mức: một video dài tốn nhiều lượt.

## Bộ thử

- **3 video thật**, mỗi video ≥ 20 phút, của **2 kênh khác thể loại** (ví dụ một kênh history-doc và một kênh khác).
- **1 dự án Claude Code làm dở từ bản app trước**: mở bằng bản mới, phải chạy tiếp bằng Claude Code như cũ, không
  render lại đoạn nào.

## Mỗi video

1. Tạo dự án trong app như bình thường (đầu vào, brief, intro/outro), **không bấm bắt đầu**. Chờ nhập xong rồi đóng app.
2. Nhân đôi thành hai bản cùng đầu vào, một khoá Claude Code, một khoá Codex:

   ```
   node scripts/ab/pair.mjs "<thư mục dự án>"
   ```

   Hai thư mục mới nằm cạnh nó: `… [AB Claude]` và `… [AB Codex]`. Dự án gốc có thể xoá.
3. Mở app → **Hàng đợi** → thêm cả hai → **Chạy hàng đợi** (chế độ tự động, không can thiệp). Để máy chạy tới khi
   cả hai xong.
4. Lập báo cáo bằng Python của app (venv của VidCC, để kiểm tra thumbnail và đo âm lượng giống app):

   ```
   "%APPDATA%\VidCC Studio\pyenv\Scripts\python.exe" scripts\ab\report.py "<… [AB Claude]>" "<… [AB Codex]>"
   ```

   Nếu báo không tìm thấy ffmpeg: đặt `VIDCC_FFMPEG` là đường dẫn ffmpeg.exe trong thư mục cài app
   (`resources\app.asar.unpacked\node_modules\ffmpeg-static\ffmpeg.exe`).
   Kết quả ở thư mục `ab-<tên dự án>` cạnh hai dự án: `ab-report.md` (số liệu), `ab-measures.json`, `blind/`, `key.json`.
5. **Chấm mù**: đưa thư mục `blind/` (bản X và Y, thứ tự ngẫu nhiên) cho người chấm cùng `blind/PHIEU-CHAM.md`.
   Người chấm không mở `key.json` cho tới khi chấm xong. Ghi rõ lỗi cụ thể (phút:giây).
6. Xem video của bản Codex để đếm **tư liệu sai người, sai nơi, sai thời kỳ hoặc hiện đại** lọt vào; làm tương tự với
   bản Claude Code để so.

## Ngưỡng đạt (bảng nghiệm thu của đề xuất)

| Chỉ số | Lấy từ | Ngưỡng cho Codex |
| --- | --- | --- |
| Bàn giao tự động | `ab-report.md` | 3/3 `delivered`, không `stalled` |
| Người can thiệp | `ab-report.md` | ≤ 3 mỗi video |
| Đủ file, mục quyết định, tiêu đề, thumbnail, âm lượng | `ab-report.md` | 100% đạt (âm lượng trong ±1 LUFS của mục tiêu) |
| Tư liệu sai người / thời kỳ | người xem | không nhiều hơn Claude Code trên cùng dự án |
| Cờ QA còn mở, ảnh mờ chưa làm nét | `ab-report.md` | không nhiều hơn Claude Code |
| Tư liệu không ghi giấy phép | `ab-report.md` | 0 |
| Tôn trọng sửa của người | toolkit chặn sẵn (cảnh khoá, tư liệu người duyệt) | 0 vi phạm |
| Đánh giá mù | phiếu chấm | Codex không bị chọn kém hơn ở đa số video |
| Bảo mật | `npm run test:guard`, probe | 100% chặn |
| Dự án cũ sau nâng cấp | xem trực tiếp | chạy tiếp bằng Claude Code, không render lại |

Thời gian, lượt và token chỉ để so sánh, không phải ngưỡng.

## Ghi kết quả

Mỗi video một dòng trong `docs/ROADMAP.md`, mục 3.8 (tên, kết quả từng ngưỡng, bản thắng khi chấm mù). Đạt cả ba
video thì sang giai đoạn 5 (phát hành). Không đạt: ghi lại chỉ số trượt và lỗi cụ thể; phần lớn sẽ là việc sửa
`playbook/CODEX.md` (cách Codex dùng công cụ) chứ không phải toolkit.
