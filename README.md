# 🐶 Zalo Dog Bot

Bot AI trong nhóm Zalo đóng vai chú chó **Cún** (thông minh, trung thành, lầy lội, hay vòi đu đủ và xoong cám).

- Giao tiếp trực tiếp với Zalo Web bằng thư viện [`zca-js`](https://www.npmjs.com/package/zca-js) (không cần mở trình duyệt).
- Trả lời bằng các model miễn phí của [OpenRouter](https://openrouter.ai), **thử lần lượt** (xem mục 5): `particle-ai/particle-1:free` → `baidu/ernie-5.5-flash-preview:free` → `nvidia/nemotron-3-ultra-550b-a55b:free` → `nvidia/nemotron-3.5-lightning:free` → `nvidia/nemotron-3.5-super-vl:free`.
- Chạy **theo phiên 20400 giây (5 giờ 40 phút)** trên GitHub Actions; phiên mới tự nối tiếp ngay khi phiên cũ kết thúc.
- **Mã nguồn công khai, dữ liệu riêng tư**: cookie đăng nhập và trí nhớ hội thoại nằm trong một repo *private* riêng.

```
┌─────────────── Repo PUBLIC (repo này) ───────────────┐        ┌────── Repo PRIVATE (zalo-dog-memory) ──────┐
│ index.js, githubStorage.js, workflow, stickers.json  │        │ auth.json            (cookie, imei, UA)    │
│ Secrets: OPENROUTER_API_KEY, PAT_TOKEN, MEMORY_REPO  │ ◄────► │ chats/{threadId}.json (16 tin gần nhất)    │
└──────────────────────────────────────────────────────┘  API   └────────────────────────────────────────────┘
```

---

## ⚠️ Đọc trước khi dùng

1. **`zca-js` là thư viện không chính thức.** Việc tự động hóa tài khoản Zalo có thể vi phạm điều khoản sử dụng và có nguy cơ bị khóa tài khoản. Hãy dùng **một tài khoản Zalo phụ** dành riêng cho bot, không dùng tài khoản chính.
2. **Đừng mở tài khoản của bot trên Zalo Web / máy tính khác khi bot đang chạy.** Zalo Web chỉ cho một kết nối tại một thời điểm; hai bên sẽ "giành" nhau và bot sẽ tự dừng phiên khi bị đá ra (mã đóng `3000`).
3. **Log của GitHub Actions trên repo public là công khai.** Vì vậy bot không in nội dung tin nhắn, ID nhóm, cookie hay token ra log. Chỉ bật `LOG_IDS` khi cần lấy ID (xem mục 7) và **xóa run đó** sau khi xong.
4. **GitHub tự vô hiệu hóa workflow `schedule` của repo public sau 60 ngày không có hoạt động** (commit, v.v.). Nếu bot ngừng chạy, vào tab *Actions* và bật lại workflow.
5. **Có khoảng trống ngắn giữa hai phiên** (khởi động runner, hoặc khi cron của GitHub trễ). Tin nhắn gửi trong lúc bot offline sẽ không được trả lời.
6. **Chạy gần như liên tục 24/7 trên GitHub Actions có thể không phù hợp với điều khoản dịch vụ của GitHub** (Actions dành cho CI/CD; điều khoản hạn chế việc dùng cho mục đích không liên quan đến dự án phần mềm, ví dụ "serverless computing"). Bạn tự cân nhắc rủi ro; nếu cần chạy bền vững, hãy cân nhắc một VPS nhỏ.

---

## 1. Chuẩn bị

Bạn cần:

- Một tài khoản Zalo (nên là tài khoản phụ) đã **vào nhóm** muốn dùng bot.
- Tài khoản GitHub.
- API key của OpenRouter (`sk-or-v1-...`) tạo tại <https://openrouter.ai/keys>.

## 2. Tạo repo PRIVATE chứa dữ liệu

1. Tạo repo mới trên GitHub, đặt tên ví dụ `zalo-dog-memory`, chọn **Private**.
2. Tạo **Personal Access Token** để bot đọc/ghi repo này.
   *GitHub → Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token*
   - **Repository access**: *Only select repositories* → chọn `zalo-dog-memory`.
   - **Permissions → Repository permissions → Contents**: *Read and write*.
   - Sao chép token (`github_pat_...`), dùng làm `PAT_TOKEN`.

## 3. Tạo file `auth.json` trong repo private

Bot đọc 3 thông tin đăng nhập: `cookie`, `imei`, `userAgent` (cách lấy theo tài liệu của `zca-js`; nếu giao diện thay đổi, xem README của thư viện).

1. Mở <https://chat.zalo.me> trên trình duyệt máy tính và **đăng nhập tài khoản của bot**.
2. Nhấn `F12` → tab **Console**, chạy lần lượt:
   ```js
   localStorage.getItem('z_uuid')   // → imei
   navigator.userAgent              // → userAgent
   ```
3. Lấy **cookie**: cài tiện ích **J2TEAM Cookies** (Chrome/Edge), mở nó khi đang ở chat.zalo.me → *Export* → *Export as JSON* → sao chép toàn bộ mảng JSON.
4. Trong repo private, chọn *Add file → Create new file*, đặt tên **`auth.json`** với nội dung dạng:

   ```json
   {
     "cookie": [
       {
         "domain": ".zalo.me",
         "name": "zpw_sek",
         "value": "DAN_GIA_TRI_COOKIE_VAO_DAY",
         "path": "/",
         "secure": true,
         "httpOnly": true,
         "hostOnly": false,
         "sameSite": "no_restriction",
         "session": false,
         "expirationDate": 1790000000,
         "storeId": "0"
       }
     ],
     "imei": "xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx-xxxxxxxxxxxxxxxxxxxx",
     "userAgent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36"
   }
   ```

   > Thay `cookie` bằng **toàn bộ mảng** bạn export (thường có vài cookie như `zpw_sek`, `zpsid`...), không chỉ một dòng ví dụ ở trên. Trường `cookie` cũng chấp nhận chuỗi header dạng `"a=b; c=d"`.

5. **Đóng tab Zalo Web, đừng bấm "Đăng xuất"** (đăng xuất sẽ làm cookie vừa lấy mất hiệu lực).

### Cách tạo `auth.json` không sai cú pháp (khuyên dùng)

Ghép tay JSON rất dễ thiếu dấu phẩy hoặc dính dấu nháy cong. Cách an toàn hơn: lưu phần cookie đã export thành file `cookies.json`, rồi để Node tự ghép (cần cài Node.js trên máy; thay `...` bằng `imei` và `userAgent` của bạn, giữ nguyên dấu nháy bao quanh):

```bash
IMEI='...' UA='...' node -e "const fs=require('fs');fs.writeFileSync('auth.json',JSON.stringify({cookie:JSON.parse(fs.readFileSync('cookies.json','utf8')),imei:process.env.IMEI,userAgent:process.env.UA},null,2))"
```

Sau đó vào repo private → *Add file → Upload files* và tải `auth.json` lên (tên file phải đúng là `auth.json`). Nhớ xóa `cookies.json` và `auth.json` trên máy sau khi xong.

Khi `zca-js` làm mới cookie, bot sẽ tự ghi đè `auth.json` (giữ nguyên `imei`, `userAgent`).

## 4. Đưa mã nguồn lên repo PUBLIC

1. Tạo repo mới (ví dụ `zalo-dog-bot`), chọn **Public**.
2. Đẩy toàn bộ thư mục dự án này lên. `.gitignore` đã chặn `auth.json`, `.env`, `chats/` để bạn không lỡ đẩy dữ liệu riêng tư.
3. **Khuyến nghị:** chạy `npm install` trên máy một lần để sinh `package-lock.json`, rồi commit file đó. `package.json` đang để `zca-js: "latest"`; có lockfile thì mỗi phiên sẽ dùng đúng một phiên bản (workflow tự dùng `npm ci` khi thấy lockfile), tránh việc thư viện cập nhật làm bot hỏng giữa đêm.

## 5. Dán Secrets vào repo public

*Repo public → Settings → Secrets and variables → Actions → New repository secret*

| Tên | Bắt buộc | Ý nghĩa |
|---|---|---|
| `OPENROUTER_API_KEY` | ✅ | API key OpenRouter (`sk-or-v1-...`) |
| `MEMORY_REPO` | ✅ | Tên repo private, ví dụ `username/zalo-dog-memory` |
| `PAT_TOKEN` | ✅ | Token có quyền Contents: Read and write với `MEMORY_REPO` |
| `TARGET_GROUP_IDS` | ➖ | ID các nhóm được phép, cách nhau bằng dấu phẩy. **Để trống = nhận mọi nhóm** |
| `BOT_TRIGGER_PREFIX` | ➖ | Từ khóa gọi bot, nhiều từ cách nhau bằng dấu phẩy, ví dụ `cún ơi,@cún`. Mặc định `cún ơi` |
| `OPENROUTER_MODEL` | ➖ | Một hoặc **nhiều model cách nhau bằng dấu phẩy** (thử lần lượt từ trái sang phải). Để trống = dùng chuỗi mặc định ở dưới |

Ba biến tùy chọn cuối cũng có thể đặt trong tab *Variables* thay vì *Secrets*.

**Chuỗi model mặc định** (khi để trống `OPENROUTER_MODEL`):

1. `particle-ai/particle-1:free`
2. `baidu/ernie-5.5-flash-preview:free`
3. `nvidia/nemotron-3-ultra-550b-a55b:free`
4. `nvidia/nemotron-3.5-lightning:free`
5. `nvidia/nemotron-3.5-super-vl:free`

Cách hoạt động: mỗi câu hỏi được gửi cho model số 1; nếu lỗi (hết lượt, không tồn tại, quá 20 giây, trả về rỗng...) bot chuyển sang model kế tiếp, tối đa 60 giây cho cả chuỗi. Model vừa lỗi sẽ được cho "nghỉ" một lúc (30 giây đến 10 phút tùy loại lỗi) để các câu hỏi sau không mất thời gian thử lại ngay; model khỏe luôn được ưu tiên theo đúng thứ tự trên. Nếu mọi model đều lỗi, bot nhắn "bị lag" trong nhóm. Slug nào bị sai hoặc bị OpenRouter gỡ bỏ sẽ tự bị bỏ qua, bạn chỉ cần sửa lại secret `OPENROUTER_MODEL` (danh sách model free hiện hành: <https://openrouter.ai/models?q=free>).

## 6. Chạy thử

*Repo public → Actions → **Zalo Dog Bot** → Run workflow.* Mỗi phiên chạy ~5 giờ 40 phút. Cron `*/5` chỉ để xếp hàng phiên kế tiếp: nhờ `concurrency`, phiên mới sẽ tự chạy ngay khi phiên cũ kết thúc (các lần cron thừa hiện là *cancelled*, bình thường). Muốn tab Actions đỡ rối, bạn có thể đổi cron thành `0 * * * *` (mỗi giờ), kết quả không đổi.

Nếu đang chạy mà cần **dừng bot**, hãy *Cancel workflow* (bot sẽ lưu dữ liệu rồi thoát) và vô hiệu hóa workflow, nếu không phiên đang xếp hàng sẽ tự chạy tiếp.

Trong nhóm Zalo, bot chỉ trả lời khi:

- tin nhắn có **từ khóa gọi bot** (không phân biệt hoa/thường và dấu: `Cún ơi`, `cun oi` đều được), hoặc có **@mention** đúng tài khoản bot, hoặc
- thành viên **Trả lời (Reply/Quote)** trực tiếp một tin nhắn của bot.

Lệnh **`/reset`** hoặc **`/xoa`** xóa trí nhớ của nhóm đó trên repo private.

Mỗi câu trả lời được gửi sau độ trễ ngẫu nhiên 1.5–3 giây. Bot bỏ qua tin nhắn của chính nó và tin nhắn quá cũ (hơn 3 phút).

## 7. Lấy ID nhóm và ID sticker

Cả hai đều lấy bằng chế độ `LOG_IDS`:

1. *Actions → Zalo Dog Bot → Run workflow* và tick **log_ids** (hoặc đặt Variable `LOG_IDS=true`).
2. Trong lúc phiên đang chạy, **nhắn vào nhóm** và **gửi sticker** bạn muốn dùng.
3. Mở log của run, bạn sẽ thấy các dòng:
   ```
   [LOG_IDS] Nhóm đang hoạt động: 1234567890123456789
   [LOG_IDS] Sticker nhận được: stickerId=... cateId=... type=7 -> {"id": ..., "cateId": ..., "type": 7}
   ```
4. Điền ID nhóm vào secret `TARGET_GROUP_IDS`, dán đoạn `{...}` của sticker vào `stickers.json`.
5. **Xóa run đó** (*… → Delete workflow run*) vì log của repo public ai cũng xem được.

### Cấu hình `stickers.json`

```json
{
  "VUI":        [{ "id": 11111, "cateId": 222, "type": 7 }, { "id": 33333, "cateId": 444, "type": 7 }],
  "DOI_AN":     [{ "id": 55555, "cateId": 666, "type": 7 }],
  "BUON":       [],
  "NGAC_NHIEN": []
}
```

- AI tự gắn thẻ `[STICKER:VUI]`, `[STICKER:DOI_AN]`, `[STICKER:BUON]`, `[STICKER:NGAC_NHIEN]` cuối câu khi hợp cảm xúc. Bot cắt thẻ khỏi chữ, rồi gửi một sticker ngẫu nhiên trong danh sách tương ứng.
- **File mẫu trong repo để trống** (các số trong ví dụ trên chỉ minh họa). Danh sách rỗng nghĩa là bot không gửi sticker cho cảm xúc đó.
- Muốn thêm cảm xúc mới, thêm khóa mới (ví dụ `"GIAN": [...]`); AI sẽ được hướng dẫn dùng thẻ `[STICKER:GIAN]`.

## 8. Chạy thử trên máy (tùy chọn)

Cần Node.js ≥ 20.6. Tạo file `.env` (đã được `.gitignore` chặn):

```env
OPENROUTER_API_KEY=sk-or-v1-...
MEMORY_REPO=username/zalo-dog-memory
PAT_TOKEN=github_pat_...
TARGET_GROUP_IDS=
BOT_TRIGGER_PREFIX=cún ơi,@cún
RUN_DURATION_SECONDS=20400
LOG_IDS=true
```

```bash
npm install
npm run check        # kiểm tra cú pháp
npm run start:local  # chạy 1 phiên
```

## 9. Dữ liệu được lưu thế nào

- `auth.json`: `cookie`, `imei`, `userAgent`.
- `chats/{threadId}.json`: tối đa **16 tin gần nhất** của mỗi nhóm, gồm các tin gọi bot và câu trả lời của bot (bot **không** ghi lại các tin nhắn khác trong nhóm). Bot lưu định kỳ mỗi 5 phút và lần cuối khi hết phiên; chỉ ghi khi có thay đổi nên repo private không bị phình commit. Cookie mới (nếu `zca-js` làm mới) cũng được lưu cùng lúc.

## 10. Xử lý sự cố

| Triệu chứng | Cách xử lý |
|---|---|
| `auth.json không phải JSON hợp lệ` | Xem mục *"Lỗi auth.json không phải JSON hợp lệ"* bên dưới; log cho biết dòng/cột bị lỗi. |
| `Không đọc được auth.json từ MEMORY_REPO (GitHub trả 404)` | Xem mục *"Lỗi không tìm thấy auth.json"* ngay bên dưới. Dòng `NGUYÊN NHÂN:` trong log sẽ cho biết chính xác bạn sai ở đâu. |
| `Đăng nhập Zalo thất bại` | Cookie hết hạn/bị vô hiệu (vd do bấm Đăng xuất). Tạo lại `auth.json` theo mục 3. |
| `Listener đã đóng (mã 3000)` | Tài khoản đang mở ở nơi khác. Đóng Zalo Web / máy tính đó. |
| Bot không trả lời | Kiểm tra `TARGET_GROUP_IDS` (để trống nếu chưa chắc), từ khóa gọi bot, và log có các dòng `Model ... lỗi` hay không (model free hay bị giới hạn tần suất; bot thử lần lượt cả chuỗi model rồi mới báo "bị lag" trong nhóm). |
| Bot hay bỏ lỡ tin nhắn | Xem lưu ý 5 ở đầu file: có khoảng trống ngắn giữa các phiên. Nếu mất kết nối Zalo quá 60 giây mà không tự nối lại được, bot tự thoát để phiên kế tiếp đăng nhập lại. |
| Workflow tự dừng chạy | GitHub tắt cron sau 60 ngày không hoạt động trên repo public. Bật lại trong tab *Actions*. |

### Lỗi "không tìm thấy auth.json" (GitHub trả 404)

Với repo **private**, GitHub trả **404** cho cả hai trường hợp: *file không tồn tại* và *token không có quyền truy cập repo*. Vì vậy bot tự kiểm tra thêm và in dòng `NGUYÊN NHÂN:` trong log. Các nguyên nhân thường gặp:

1. **`PAT_TOKEN` chưa được cấp quyền cho repo private** (hay gặp nhất). Với fine-grained token, cần đủ 3 điều kiện: *Resource owner* là tài khoản chứa repo; *Repository access → Only select repositories* và đã chọn đúng `zalo-dog-memory`; *Permissions → Repository permissions → Contents = Read and write*. Token tạo xong **không thể thêm repo sau đó**, nếu thiếu thì hãy sửa token (Edit) hoặc tạo token mới và cập nhật lại secret.
2. **Secret `MEMORY_REPO` sai tên.** Phải đúng dạng `username/zalo-dog-memory` (bot chấp nhận cả khi bạn dán URL đầy đủ hoặc đuôi `.git`).
3. **File sai tên hoặc sai chỗ.** Tên phải chính xác là `auth.json` (chữ thường). Lỗi hay gặp: `auth.json.txt` (Windows ẩn đuôi), `auth (1).json`, hoặc file nằm trong thư mục con. File phải nằm ở **thư mục gốc**, trên **nhánh mặc định** của repo.
4. **Tạo file trong nhầm repo** (ví dụ tạo `auth.json` trong repo public, hoặc repo cùng tên ở tài khoản khác). Nếu lỡ đưa `auth.json` lên repo public, hãy coi như cookie đã lộ: xóa file, và đăng xuất khỏi Zalo Web để vô hiệu hóa phiên rồi lấy cookie mới.

Tự kiểm tra nhanh trên máy (thay `TOKEN`, `USER`, `REPO`):

```bash
# 200 = token truy cập được repo; 404 = sai tên repo hoặc token không có quyền
curl -s -o /dev/null -w "%{http_code}\n" -H "Authorization: Bearer TOKEN" https://api.github.com/repos/USER/REPO

# 200 = có file auth.json; 404 (trong khi lệnh trên là 200) = thiếu file hoặc sai chỗ
curl -s -o /dev/null -w "%{http_code}\n" -H "Authorization: Bearer TOKEN" https://api.github.com/repos/USER/REPO/contents/auth.json
```

### Lỗi "auth.json không phải JSON hợp lệ"

Bot đã tìm thấy file nhưng không đọc được nội dung. Log sẽ báo **dòng và cột** gần chỗ lỗi cùng các gợi ý (bot không in nội dung file vì trong đó có cookie). Các lỗi hay gặp:

- **Thiếu dấu phẩy** giữa các trường, thường là ngay sau dấu `]` kết thúc mảng cookie, trước dòng `"imei"`.
- **Dấu nháy cong** `“ ”` hoặc `‘ ’` do copy từ Word, trang web hay tin nhắn. JSON chỉ chấp nhận dấu nháy kép thẳng `"`.
- **Dấu phẩy thừa** ngay trước `}` hoặc `]` (ví dụ sau trường `userAgent` cuối cùng).
- **Dán thiếu hoặc dán 2 lần** nội dung (file bị cụt, hoặc có thêm nội dung sau dấu `}` cuối).
- **Còn chú thích** `// ...` hoặc **còn dòng `...`** lấy từ ví dụ.

Cách kiểm tra trên máy (đừng dán cookie lên website kiểm tra JSON): mở file bằng VS Code, chỗ lỗi sẽ bị gạch đỏ; hoặc chạy

```bash
node -e "JSON.parse(require('fs').readFileSync('auth.json','utf8'))"
```

Không có thông báo gì nghĩa là file hợp lệ. Cách tránh hẳn lỗi này là tạo file bằng lệnh ở mục 3. Bot tự bỏ qua BOM (Notepad hay thêm), chấp nhận cookie dạng mảng, dạng đối tượng có trường `cookies`, hoặc chuỗi `"a=b; c=d"`, và sẽ báo rõ nếu thiếu `cookie`/`imei`/`userAgent` hoặc còn giá trị mẫu của README.
