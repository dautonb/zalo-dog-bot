# 🐶 Zalo Dog Bot

Bot AI trong nhóm Zalo đóng vai chú chó **Cún** (thông minh, trung thành, lầy lội, hay vòi đu đủ và xoong cám).

- Giao tiếp trực tiếp với Zalo Web bằng thư viện [`zca-js`](https://www.npmjs.com/package/zca-js) (không cần mở trình duyệt).
- Trả lời bằng **DeepSeek** (có thể **bật/tắt** bằng biến hoặc lệnh chat, xem mục 5b), và dự phòng bằng các model miễn phí của [OpenRouter](https://openrouter.ai), **thử lần lượt** (xem mục 5): `particle-ai/particle-1:free` → `baidu/ernie-5.5-flash-preview:free` → `nvidia/nemotron-3-ultra-550b-a55b:free` → `nvidia/nemotron-3.5-lightning:free` → `nvidia/nemotron-3.5-super-vl:free`.
- **Quyền riêng tư mặc định**: bot **chỉ đọc tin nhắn và xem ảnh khi được gọi** (gọi tên, @tag, hoặc reply bot). Mọi tin khác trong nhóm bị bỏ qua hoàn toàn: không lưu, không tải ảnh, không gửi cho AI. Chế độ **tự tương tác** (bot tự chen vào không cần gọi) là tùy chọn, **mặc định tắt** (xem mục 5c).
- **Xem ảnh và bình luận**: nhìn ảnh thành viên gửi (qua DeepSeek `deepseek-flash`) rồi bình luận; bật/tắt bằng `/anh` (xem mục 5d).
- Chạy **theo phiên 20400 giây (5 giờ 40 phút)** trên GitHub Actions; hết phiên, job **tự gọi phiên kế tiếp** nên bot online liên tục mà không phụ thuộc vào cron của GitHub (xem mục 6).
- **Mã nguồn công khai, dữ liệu riêng tư**: cookie đăng nhập và trí nhớ hội thoại nằm trong một repo *private* riêng.

```
┌─────────────── Repo PUBLIC (repo này) ───────────────┐        ┌────── Repo PRIVATE (zalo-dog-memory) ──────┐
│ index.js, githubStorage.js, workflow, stickers.json  │        │ auth.json            (cookie, imei, UA)    │
│ Secrets: *_API_KEY, PAT_TOKEN, MEMORY_REPO           │ ◄────► │ chats/{threadId}.json, settings.json       │
└──────────────────────────────────────────────────────┘  API   └────────────────────────────────────────────┘
```

---

## ⚠️ Đọc trước khi dùng

1. **`zca-js` là thư viện không chính thức.** Việc tự động hóa tài khoản Zalo có thể vi phạm điều khoản sử dụng và có nguy cơ bị khóa tài khoản. Hãy dùng **một tài khoản Zalo phụ** dành riêng cho bot, không dùng tài khoản chính.
2. **Đừng mở tài khoản của bot trên Zalo Web / máy tính khác khi bot đang chạy.** Zalo Web chỉ cho một kết nối tại một thời điểm; hai bên sẽ "giành" nhau và bot sẽ tự dừng phiên khi bị đá ra (mã đóng `3000`).
3. **Log của GitHub Actions trên repo public là công khai.** Vì vậy bot không in nội dung tin nhắn, ID nhóm, cookie hay token ra log. Chỉ bật `LOG_IDS` khi cần lấy ID (xem mục 7) và **xóa run đó** sau khi xong.
4. **GitHub tự vô hiệu hóa workflow `schedule` của repo public sau 60 ngày không có hoạt động** (commit, v.v.), và cron của GitHub vốn hay bị trễ/bỏ lỡ. Vì vậy bot **không phụ thuộc cron**: mỗi phiên tự gọi phiên kế tiếp (mục 6). Nếu bot vẫn ngừng chạy, xem mục *"Bot không tự chạy"* ở mục 10.
5. **Có khoảng trống ngắn giữa hai phiên** (khởi động runner, hoặc khi cron của GitHub trễ). Tin nhắn gửi trong lúc bot offline sẽ không được trả lời.
6. **Chạy gần như liên tục 24/7 trên GitHub Actions có thể không phù hợp với điều khoản dịch vụ của GitHub** (Actions dành cho CI/CD; điều khoản hạn chế việc dùng cho mục đích không liên quan đến dự án phần mềm, ví dụ "serverless computing"). Bạn tự cân nhắc rủi ro; nếu cần chạy bền vững, hãy cân nhắc một VPS nhỏ.

---

## 1. Chuẩn bị

Bạn cần:

- Một tài khoản Zalo (nên là tài khoản phụ) đã **vào nhóm** muốn dùng bot.
- Tài khoản GitHub.
- **Ít nhất một** API key AI:
  - **DeepSeek** (`sk-...`) tạo tại <https://platform.deepseek.com/api_keys> (trả phí theo lượng dùng, cần nạp tiền), và/hoặc
  - **OpenRouter** (`sk-or-v1-...`) tạo tại <https://openrouter.ai/keys> (dùng được các model free).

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
| `DEEPSEEK_API_KEY` | ✅* | API key DeepSeek |
| `OPENROUTER_API_KEY` | ✅* | API key OpenRouter (`sk-or-v1-...`) |
| `MEMORY_REPO` | ✅ | Tên repo private, ví dụ `username/zalo-dog-memory` |
| `PAT_TOKEN` | ✅ | Token có quyền Contents: Read and write với `MEMORY_REPO` |
| `DEEPSEEK_ENABLED` | ➖ | `true` / `false`: bật / tắt DeepSeek. Mặc định: **có key thì bật** (xem mục 5b) |
| `DEEPSEEK_MODEL` | ➖ | Mặc định `deepseek-flash`. Có thể đặt `deepseek-v4-pro`, hoặc nhiều model cách nhau bằng dấu phẩy (thử lần lượt) |
| `ADMIN_USER_IDS` | ➖ | ID Zalo của admin (cách nhau bằng dấu phẩy), những người được dùng `/deepseek on\|off` và `/auto on\|off`. Gõ `/id` trong nhóm để lấy ID |
| `AUTO_CHAT` | ➖ | `true` / `false`: bật / tắt tự tương tác không cần gọi tên. Mặc định **`false` (tắt)** (xem mục 5c) |
| `AUTO_CHAT_CHANCE` | ➖ | Xác suất bot cân nhắc chen vào mỗi tin, từ 0 đến 1. Mặc định `0.3` (tin có dấu `?` được nhân đôi) |
| `AUTO_CHAT_COOLDOWN_SECONDS` | ➖ | Nghỉ tối thiểu giữa hai lần cân nhắc trong một nhóm. Mặc định `60` |
| `AUTO_CHAT_MAX_PER_HOUR` | ➖ | Trần số lần gọi AI cho tự tương tác, mỗi nhóm mỗi giờ. Mặc định `10` |
| `VISION_ENABLED` | ➖ | `true` / `false`: bật / tắt xem ảnh. Mặc định `true` (xem mục 5d) |
| `DEEPSEEK_VISION_MODEL` | ➖ | Model DeepSeek dùng khi có ảnh. Mặc định `deepseek-flash` (`deepseek-v4-pro` **không** nhận ảnh) |
| `OPENROUTER_VISION_MODEL` | ➖ | Model OpenRouter dùng khi có ảnh. **Mặc định để trống = không gửi ảnh cho OpenRouter** (xem cảnh báo ở mục 5d) |
| `IMAGE_HOST_ALLOWLIST` | ➖ | Thêm tên miền được phép tải ảnh (cách nhau bằng dấu phẩy). Mặc định đã có các tên miền CDN của Zalo |
| `TARGET_GROUP_IDS` | ➖ | ID các nhóm được phép, cách nhau bằng dấu phẩy. **Để trống = nhận mọi nhóm** |
| `BOT_TRIGGER_PREFIX` | ➖ | Từ khóa gọi bot, nhiều từ cách nhau bằng dấu phẩy, ví dụ `cún ơi,@cún`. Mặc định `cún ơi`. Đặt `off` để **tắt gọi bằng từ khóa**: bot chỉ phản hồi khi được @tag hoặc được reply |
| `OPENROUTER_MODEL` | ➖ | Một hoặc **nhiều model cách nhau bằng dấu phẩy** (thử lần lượt từ trái sang phải). Để trống = dùng chuỗi mặc định ở dưới |

\* Cần **ít nhất một** trong hai API key. Chỉ có `OPENROUTER_API_KEY` thì chạy như phiên bản cũ.

Các mục ➖ (trừ `TARGET_GROUP_IDS`) có thể đặt ở tab *Secrets* **hoặc** tab *Variables*; các giá trị không bí mật nên để ở *Variables* cho dễ xem và sửa. Hai API key và `TARGET_GROUP_IDS` chỉ đọc từ *Secrets*.

**Chuỗi model OpenRouter mặc định** (khi để trống `OPENROUTER_MODEL`):

1. `particle-ai/particle-1:free`
2. `baidu/ernie-5.5-flash-preview:free`
3. `nvidia/nemotron-3-ultra-550b-a55b:free`
4. `nvidia/nemotron-3.5-lightning:free`
5. `nvidia/nemotron-3.5-super-vl:free`

Cách hoạt động: nếu DeepSeek đang bật thì mỗi câu hỏi được gửi cho DeepSeek trước, sau đó mới tới chuỗi OpenRouter. Với OpenRouter, câu hỏi được gửi cho model số 1; nếu lỗi (hết lượt, không tồn tại, quá 20 giây, trả về rỗng...) bot chuyển sang model kế tiếp, tối đa 60 giây cho cả chuỗi. Model vừa lỗi sẽ được cho "nghỉ" một lúc (30 giây đến 10 phút tùy loại lỗi) để các câu hỏi sau không mất thời gian thử lại ngay; model khỏe luôn được ưu tiên theo đúng thứ tự trên. Nếu mọi model đều lỗi, bot nhắn "bị lag" trong nhóm. Slug nào bị sai hoặc bị OpenRouter gỡ bỏ sẽ tự bị bỏ qua, bạn chỉ cần sửa lại secret `OPENROUTER_MODEL` (danh sách model free hiện hành: <https://openrouter.ai/models?q=free>).

## 5b. DeepSeek: bật / tắt

- Thêm secret `DEEPSEEK_API_KEY`. Có key thì DeepSeek **tự bật** và được ưu tiên số 1; nếu DeepSeek lỗi (hết tiền, sai key, quá tải...) bot tự chuyển sang OpenRouter, nên không bị "câm". Gặp lỗi 401/402, bot nghỉ DeepSeek 10 phút rồi mới thử lại.
- Bot gọi DeepSeek với **chế độ suy luận (thinking) TẮT** (DeepSeek mặc định bật chế độ này, rất chậm và tốn token), model mặc định `deepseek-flash`.
- Có **hai cách bật/tắt**:
  1. **Bằng biến** `DEEPSEEK_ENABLED` = `true` / `false` (*Settings → Secrets and variables → Actions → Variables*). Có hiệu lực từ **phiên kế tiếp** (tối đa ~5 giờ 40 phút sau). Muốn có hiệu lực ngay, hãy *Cancel* run đang chạy; phiên mới sẽ khởi động lại sau vài phút nhờ cron dự phòng.
  2. **Bằng lệnh chat, có hiệu lực ngay**: admin gõ `/deepseek off` hoặc `/deepseek on` trong nhóm (cũng nhận `bật` / `tắt`). Ai cũng có thể gõ `/deepseek` để xem trạng thái. Lựa chọn được lưu vào `settings.json` trong repo private nên **giữ nguyên qua các phiên**.
- **Ưu tiên**: lệnh chat (`settings.json`) > biến `DEEPSEEK_ENABLED` > mặc định. Nếu đã từng dùng lệnh chat rồi sau đó đổi biến mà không thấy tác dụng, hãy xóa mục `deepseek` trong `settings.json` (hoặc xóa cả file) ở repo private.
- **Làm admin**: trong nhóm gõ `/id`, bot trả về ID Zalo của bạn; điền ID đó vào `ADMIN_USER_IDS`. Chưa cấu hình admin thì không ai bật/tắt được bằng lệnh (xem trạng thái vẫn được).
- Tắt DeepSeek mà không có `OPENROUTER_API_KEY` thì bot không còn AI nào để dùng, nên lệnh `/deepseek off` sẽ bị từ chối.

## 5c. Tự tương tác (không cần gọi tên / tag): TÙY CHỌN, mặc định TẮT

**Mặc định (`AUTO_CHAT=false`) bot không tự đọc gì trong nhóm.** Tin nhắn và ảnh chỉ được xử lý khi nhắm tới bot: gọi tên, @tag, hoặc reply bot (xem mục 6). Mọi tin khác bị bỏ qua ngay trong bộ nhớ: không lưu vào repo private, không tải ảnh, không gửi cho nhà cung cấp AI. (Zalo vẫn chuyển mọi tin của nhóm tới tài khoản bot như với mọi thành viên, nhưng bot bỏ chúng đi ngay.) Lúc khởi động, log in dòng `Bot chỉ phản hồi khi: ... tin không nhắm tới bot bị bỏ qua hoàn toàn` để bạn kiểm tra.

Nếu bạn **chủ động bật** (`AUTO_CHAT=true` hoặc admin gõ `/auto on`), ngoài lúc được gọi tên, bot sẽ **đọc cuộc trò chuyện của nhóm** và thỉnh thoảng tự chen vào như một thành viên:

- Với mỗi tin thường (không gọi bot), bot kiểm tra lần lượt: không đang bận → đã nghỉ đủ `AUTO_CHAT_COOLDOWN_SECONDS` → chưa chạm trần `AUTO_CHAT_MAX_PER_HOUR` → tin không quá ngắn (như "ok", "ừ") → tung xúc xắc theo `AUTO_CHAT_CHANCE` (tin có dấu `?` được nhân đôi xác suất).
- Qua được các bước đó, bot chờ 3–6 giây cho cuộc trò chuyện lắng xuống rồi hỏi AI với toàn bộ ngữ cảnh gần đây. **AI được phép chọn im lặng** (trả thẻ `[IM_LANG]`) khi chuyện của mọi người không liên quan tới nó, nên bot không phải lúc nào cũng nói.
- Tin tự chen vào gửi như tin nhắn thường (không trích dẫn), ngắn 1–2 câu, và có thể kèm sticker như bình thường. Nếu AI lỗi, bot **im lặng** (không báo "bị lag" vì không ai hỏi).
- Bot không bao giờ tự nói tiếp ngay sau tin của chính nó.
- **Chi phí**: mỗi lần cân nhắc là một lần gọi AI (kể cả khi AI chọn im lặng). Mặc định tối đa 10 lần/giờ/nhóm. Với OpenRouter free, hạn mức mỗi ngày khá thấp, nên nếu thấy bot hay báo "bị lag" khi được gọi tên, hãy giảm `AUTO_CHAT_MAX_PER_HOUR` / `AUTO_CHAT_CHANCE`, dùng DeepSeek, hoặc tắt tự tương tác.
- **Tắt / bật**: biến `AUTO_CHAT=false`, hoặc admin gõ `/auto off` / `/auto on` trong nhóm (có hiệu lực ngay và được lưu như `/deepseek`).
- ⚠️ **Quyền riêng tư**: chỉ khi bạn bật tự tương tác, bot mới **lưu các tin nhắn thường của nhóm** (cắt tối đa 400 ký tự/tin, giữ 30 tin gần nhất mỗi nhóm) vào repo private để làm ngữ cảnh, và **gửi chúng cho nhà cung cấp AI** (DeepSeek / OpenRouter) mỗi lần cân nhắc. Hãy báo cho thành viên trong nhóm biết. Gõ `/auto` trong nhóm để xem trạng thái, `/auto off` (admin) hoặc đặt `AUTO_CHAT=false` để tắt. Lưu ý: nếu từng dùng `/auto on`, lựa chọn đó được lưu trong `settings.json` ở repo private và **thắng biến `AUTO_CHAT`**; xóa mục `autoChat` trong file đó (hoặc gõ `/auto off`) để quay về mặc định.

## 5d. Xem ảnh và bình luận

Bot nhìn được ảnh thành viên gửi vào nhóm rồi bình luận theo đúng những gì nó thấy.

- **Khi nào bot xem ảnh**: (1) ảnh có **chú thích gọi tên bot** (ví dụ gửi ảnh kèm lời nhắn `Cún ơi xem cái này`), hoặc ảnh có **@mention** bot, hoặc bạn **trả lời (reply)** một tin nhắn của bot bằng một ảnh; (2) nếu bật **tự tương tác** (mục 5c), thỉnh thoảng bot tự bình luận ảnh dù không ai gọi tên. Ảnh được ưu tiên hơn tin chữ (xác suất gấp đôi), nhưng vẫn chịu các giới hạn nghỉ / trần theo giờ của mục 5c.
- **Reply vào một ảnh cũ rồi hỏi bot**: bấm *Trả lời* (Reply) vào bức ảnh bất kỳ trong nhóm rồi nhắn kèm **tên bot** (ví dụ `Cún ơi ảnh này là gì vậy?`) hoặc @mention bot; bot sẽ nhìn bức ảnh được trả lời đó. Bạn cũng có thể vừa reply ảnh cũ vừa gửi một ảnh mới kèm chú thích gọi tên bot: bot nhìn cả hai (ảnh cũ trước, ảnh mới sau) và biết ảnh nào của ai. Lưu ý: chỉ reply vào ảnh mà **không gọi tên bot** thì bot không xem (vì tin đó không nhắm tới bot). Bot lấy link ảnh Zalo đính kèm trong tin được trả lời, nên nếu Zalo đã làm hết hạn link của ảnh quá cũ thì bot sẽ thử ảnh thu nhỏ, và nếu vẫn lỗi sẽ nói thật là chưa xem được.
- **AI nào xem ảnh**: DeepSeek `deepseek-flash` (hỗ trợ ảnh JPEG, PNG, GIF, WebP). `deepseek-v4-pro` không nhận ảnh nên bot không dùng cho ảnh. Bot dùng chế độ thinking tắt như tin chữ.
- **OpenRouter mặc định KHÔNG nhận ảnh.** Model free `nvidia/nemotron-3.5-super-vl:free` nhìn được ảnh, nhưng trang của OpenRouter ghi rõ endpoint free này **ghi log để NVIDIA cải thiện sản phẩm và yêu cầu không gửi dữ liệu cá nhân (như khuôn mặt)**. Ảnh trong nhóm chat rất dễ có mặt người nên mình để tắt. Bạn tự cân nhắc rồi mới bật bằng `OPENROUTER_VISION_MODEL=nvidia/nemotron-3.5-super-vl:free` (làm dự phòng khi DeepSeek lỗi).
- **Cách hoạt động**: bot tự tải ảnh từ CDN của Zalo (tối đa 5 MB, chỉ nhận JPEG/PNG/GIF/WebP, chỉ từ các tên miền CDN trong danh sách cho phép, kiểm tra cả các bước chuyển hướng), mã hóa base64 rồi gửi cho AI. **Ảnh Zalo thường là JPEG XL (JXL), định dạng mà AI không đọc được**, nên bot tự chuyển: giải mã JXL bằng công cụ `djxl` (gói `libjxl-tools`, workflow tự cài), rồi dùng thư viện `sharp` thu nhỏ (cạnh dài tối đa 2048 px) và nén thành JPEG. Ảnh AVIF cũng được chuyển bằng `sharp`. Bot dùng cùng `userAgent` với phiên Zalo Web; nếu link chính không dùng được thì thử ảnh thu nhỏ và bản hd. Công cụ giải mã chạy trong thư mục tạm riêng, tối đa 15 giây rồi bị dừng hẳn (kill), nên một tệp hỏng không làm kẹt bot. Nhà cung cấp AI **không** nhận link CDN, và bot **không lưu ảnh hay link ảnh** vào repo private: trí nhớ chỉ ghi một dòng chữ thay thế, ví dụ `[gửi một bức ảnh]`.
- **Khi không xem được ảnh** (tắt `/anh`, tải lỗi, ảnh quá lớn, định dạng lạ, mọi model xem ảnh đều lỗi): với ảnh có gọi tên, bot được dặn **nói thật là chưa xem được ảnh, không đoán nội dung**. Với ảnh tự tương tác thì bot im lặng.
- **Bình luận an toàn**: bot được dặn không đoán tên hay danh tính người trong ảnh, và từ chối nhẹ nhàng với ảnh nhạy cảm / xúc phạm.
- **Bật / tắt**: biến `VISION_ENABLED=false`, hoặc admin gõ `/anh off` / `/anh on` trong nhóm (cũng gõ được `/ảnh`; có hiệu lực ngay và lưu qua các phiên). Ai cũng gõ `/anh` để xem trạng thái.
- ⚠️ **Quyền riêng tư**: ảnh của thành viên được **gửi cho nhà cung cấp AI** (DeepSeek) mỗi lần bot xem ảnh. Hãy báo cho thành viên trong nhóm. Chỉ muốn bot đọc chữ thì đặt `VISION_ENABLED=false`.
- **Lưu ý bảo mật**: bot giải mã tệp ảnh nhận từ CDN của Zalo bằng thư viện C (`libjxl` / `libvips`). Chỉ tải từ các tên miền CDN được phép, chạy trên máy ảo dùng một lần của GitHub, nhưng như mọi bộ giải mã ảnh, nên giữ gói được cập nhật (`apt` tự lấy bản vá bảo mật mới nhất của Ubuntu).
- **Chưa hỗ trợ**: video (kể cả khi reply vào video), GIF động dạng `chat.gif`, và album nhiều ảnh được xử lý từng ảnh một (bot thường chỉ bình luận một ảnh vì có thời gian nghỉ).

## 6. Chạy thử

*Repo public → Actions → **Zalo Dog Bot** → Run workflow.* Chỉ cần bấm **một lần** để khởi động; từ đó bot tự duy trì.

**Cách bot chạy liên tục (không phụ thuộc cron):** mỗi phiên chạy ~5 giờ 40 phút. Hết phiên, bước cuối của job **tự kích hoạt phiên kế tiếp** (`gh workflow run`, dùng `GITHUB_TOKEN` với quyền `actions: write`; `workflow_dispatch` là sự kiện GitHub cho phép tự gọi lại như vậy). Nhờ `concurrency`, phiên mới xếp hàng và chạy ngay khi phiên cũ kết thúc, không bao giờ chạy chồng nhau. Bước này cũng gọi `gh workflow enable` để bật lại workflow nếu GitHub đã tự tắt (cố gắng tối đa, không bảo đảm).

| Bot thoát với... | Workflow làm gì |
|---|---|
| Hết giờ bình thường (mã 0) | Nối phiên kế tiếp **ngay** |
| Dừng sớm vì sự cố tạm thời: mất kết nối Zalo kéo dài, hoặc tài khoản đăng nhập ở nơi khác (mã 2, run hiện màu đỏ) | Đợi 3 phút rồi nối phiên (tránh đăng nhập dồn dập) |
| Lỗi cấu hình / cookie hết hạn / thiếu secret (mã 1), hoặc bạn bấm *Cancel* | **Không** tự nối, tránh lặp vô hạn. Cron dự phòng sẽ thử lại |

Cron `*/5` giờ chỉ là **lưới an toàn** (khi chuỗi tự nối bị đứt). Các lần cron thừa hiện là *cancelled* trong tab Actions, bình thường. Muốn tab Actions đỡ rối, bạn có thể đổi cron thành `0 * * * *` (mỗi giờ).

Nếu đang chạy mà cần **dừng bot hẳn**: vô hiệu hóa workflow trước (*Actions → Zalo Dog Bot → ⋯ → Disable workflow*), rồi mới *Cancel* run đang chạy (bot sẽ lưu dữ liệu rồi thoát). Nếu chỉ *Cancel* mà không disable, cron dự phòng sẽ khởi động lại bot sau vài phút.

Trong nhóm Zalo, bot **luôn trả lời** khi:

- tin nhắn có **từ khóa gọi bot** (không phân biệt hoa/thường và dấu: `Cún ơi`, `cun oi` đều được), hoặc có **@mention** đúng tài khoản bot, hoặc
- thành viên **Trả lời (Reply/Quote)** trực tiếp một tin nhắn của bot.

Chỉ khi bạn chủ động bật **tự tương tác** (mục 5c, mặc định tắt), bot mới thỉnh thoảng tự chen vào dù không ai gọi tên. Muốn bot **chỉ** phản hồi khi được @tag hoặc reply (không theo từ khóa), đặt `BOT_TRIGGER_PREFIX=off`.

**Các lệnh** (gõ trong nhóm, không cần gọi tên bot):

| Lệnh | Ai dùng được | Tác dụng |
|---|---|---|
| `/reset` hoặc `/xoa` | Mọi người | Xóa trí nhớ của nhóm đó trên repo private |
| `/id` | Mọi người | Bot nhắn lại ID Zalo của người gõ (để điền `ADMIN_USER_IDS`) |
| `/deepseek` | Mọi người | Xem DeepSeek đang bật hay tắt |
| `/deepseek on` / `/deepseek off` | Admin | Bật / tắt DeepSeek ngay, lưu qua các phiên |
| `/auto` | Mọi người | Xem tự tương tác đang bật hay tắt |
| `/auto on` / `/auto off` | Admin | Bật / tắt tự tương tác ngay, lưu qua các phiên |
| `/anh` (hoặc `/ảnh`) | Mọi người | Xem chức năng xem ảnh đang bật hay tắt |
| `/anh on` / `/anh off` | Admin | Bật / tắt xem ảnh ngay, lưu qua các phiên |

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
DEEPSEEK_API_KEY=sk-...
DEEPSEEK_ENABLED=true
OPENROUTER_API_KEY=sk-or-v1-...
ADMIN_USER_IDS=
AUTO_CHAT=false
AUTO_CHAT_CHANCE=0.3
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

Muốn xem được ảnh Zalo (JXL) khi chạy trên máy, cần cài thêm `djxl`: Ubuntu/Debian `sudo apt-get install libjxl-tools`, macOS `brew install jpeg-xl` (Windows: tải bản dựng sẵn từ trang libjxl). Thiếu `djxl` thì bot vẫn chạy, chỉ là không xem được ảnh JXL. `sharp` được cài cùng `npm install` (là phụ thuộc tùy chọn, cài lỗi cũng không làm hỏng bot).

## 9. Dữ liệu được lưu thế nào

- `auth.json`: `cookie`, `imei`, `userAgent`.
- `chats/{threadId}.json`: tối đa **30 tin gần nhất** của mỗi nhóm: các tin gọi bot, câu trả lời của bot, và, **chỉ khi bạn bật `AUTO_CHAT`**, cả các tin trò chuyện thường của nhóm, mỗi tin cắt tối đa 400 ký tự. Mặc định (`AUTO_CHAT=false`), bot **không** ghi lại tin nhắn nào ngoài các tin nhắm tới bot. Bot lưu định kỳ mỗi 5 phút (các nhóm có tương tác với bot) và lần cuối khi hết phiên (gồm cả nhóm chỉ có thêm tin thường); chỉ ghi khi có thay đổi nên repo private không bị phình commit. Cookie mới (nếu `zca-js` làm mới) cũng được lưu cùng lúc.
- `settings.json`: chỉ các mục bạn đã đổi bằng lệnh chat (`{"deepseek": false, "autoChat": true, "vision": true}`), được tạo khi có người dùng `/deepseek`, `/auto` hoặc `/anh` với `on|off`.
- **Ảnh không bao giờ được lưu** (cả ảnh lẫn link ảnh): trí nhớ chỉ có một dòng chữ thay thế như `[gửi một bức ảnh]`.

## 10. Xử lý sự cố

| Triệu chứng | Cách xử lý |
|---|---|
| `auth.json không phải JSON hợp lệ` | Xem mục *"Lỗi auth.json không phải JSON hợp lệ"* bên dưới; log cho biết dòng/cột bị lỗi. |
| `Không đọc được auth.json từ MEMORY_REPO (GitHub trả 404)` | Xem mục *"Lỗi không tìm thấy auth.json"* ngay bên dưới. Dòng `NGUYÊN NHÂN:` trong log sẽ cho biết chính xác bạn sai ở đâu. |
| `Đăng nhập Zalo thất bại` | Cookie hết hạn/bị vô hiệu (vd do bấm Đăng xuất). Tạo lại `auth.json` theo mục 3. |
| `Listener đã đóng (mã 3000)` | Tài khoản đang mở ở nơi khác. Đóng Zalo Web / máy tính đó. |
| Bot không trả lời | Kiểm tra `TARGET_GROUP_IDS` (để trống nếu chưa chắc), từ khóa gọi bot, và log có các dòng `Model ... lỗi` hay không (model free hay bị giới hạn tần suất; bot thử lần lượt cả chuỗi model rồi mới báo "bị lag" trong nhóm). |
| Bot hay bỏ lỡ tin nhắn | Xem lưu ý 5 ở đầu file: có khoảng trống ngắn giữa các phiên. Nếu mất kết nối Zalo quá 60 giây mà không tự nối lại được, bot tự thoát để phiên kế tiếp đăng nhập lại. |
| Workflow không tự chạy / bot ngừng hẳn | Xem mục *"Bot không tự chạy"* ngay bên dưới. |
| `Cần ít nhất một API key AI` | Thêm secret `DEEPSEEK_API_KEY` hoặc `OPENROUTER_API_KEY`. |
| Log có `DeepSeek / ... lỗi (HTTP 402 ...)` | Tài khoản DeepSeek hết tiền: nạp thêm. Bot vẫn trả lời bằng OpenRouter trong lúc đó. |
| Log có `DeepSeek / ... lỗi (HTTP 401 ...)` | `DEEPSEEK_API_KEY` sai hoặc đã bị thu hồi. |
| Log có `DeepSeek / ... lỗi (HTTP 400/404 ...)` | Tên model sai hoặc đã đổi. Kiểm tra `DEEPSEEK_MODEL` theo <https://api-docs.deepseek.com>; để trống để dùng `deepseek-flash`. |
| `/deepseek on` hoặc `/auto off` báo "chưa được cấu hình admin" | Gõ `/id`, điền ID vào `ADMIN_USER_IDS`, chạy lại bot (phiên kế tiếp hoặc *Cancel* run hiện tại). |
| Log có `Ảnh nằm ngoài các tên miền CDN được phép` | Ảnh đến từ một tên miền Zalo chưa có trong danh sách. Bật `LOG_IDS` để thấy tên miền bị chặn (chỉ in tên miền, không in link), rồi thêm vào `IMAGE_HOST_ALLOWLIST`. Xóa run sau khi xem. |
| Log có `Tải ảnh thất bại (HTTP 403/404 ...)` | Zalo từ chối tải ảnh (link hết hạn hoặc CDN yêu cầu xác thực). Bot sẽ nói thật là chưa xem được ảnh. |
| Log có `Ảnh nhận về là JPEG XL (JXL), đã chuyển sang image/jpeg bằng djxl + sharp` | Bình thường: Zalo trả JXL và bot đã tự chuyển sang JPEG thành công. |
| Log có `Không tìm thấy công cụ giải mã JPEG XL` | Máy chưa có `djxl`. Trên GitHub Actions, kiểm tra bước *Cài bộ giải mã JPEG XL* trong run có lỗi không (bước này được phép lỗi mà không dừng bot). Chạy local: cài `libjxl-tools`. |
| Log có `Chưa cài thư viện sharp` | `sharp` chưa được cài (là phụ thuộc tùy chọn). Chạy `npm install sharp`. Không có `sharp` thì ảnh JXL chỉ được gửi dạng PNG nguyên bản nếu nhỏ hơn 5 MB, ảnh lớn sẽ không xem được. |
| Log có `Bộ giải mã djxl quá thời gian` hoặc `Bộ giải mã djxl lỗi` | Tệp ảnh bị hỏng hoặc công cụ giải mã gặp trục trặc với ảnh đó. Bot bỏ qua ảnh và nói thật là chưa xem được. |
| Log có `Ảnh có định dạng không hỗ trợ (cần JPEG/PNG/GIF/WebP)` | Định dạng nhận về không chuyển đổi được (ví dụ HEIC, trang HTML từ chối truy cập, JSON báo lỗi). Cuối dòng log có thông tin chẩn đoán: `Content-Type`, 12 byte đầu của tệp và loại nhận dạng được. Nếu bạn cần mình xem, hãy gửi nguyên dòng đó (dòng này **không** chứa link hay nội dung ảnh). |
| Log có `DeepSeek / ... lỗi (khi xem ảnh) (HTTP 400 ...)` | Model đang đặt trong `DEEPSEEK_VISION_MODEL` không nhận ảnh. Để trống để dùng `deepseek-flash`. |
| Reply vào ảnh cũ mà bot nói "chưa xem được ảnh" | Link ảnh cũ có thể đã hết hạn (xem dòng `Tải ảnh thất bại (HTTP ...)` trong log), hoặc bạn quên gọi tên bot trong tin trả lời, hoặc đã tắt `/anh`. Gửi lại ảnh rồi hỏi sẽ chắc chắn hơn. |
| Bot vẫn tự chen vào dù mình không bật tự tương tác | Có thể đã từng dùng `/auto on` (được lưu trong `settings.json` ở repo private, thắng biến `AUTO_CHAT`). Gõ `/auto` để xem trạng thái, `/auto off` (admin) để tắt. |
| Bot không bình luận ảnh | Kiểm tra `/anh` (có đang BẬT và có model xem ảnh không), ảnh có gọi tên bot trong chú thích không, hoặc có đang bật tự tương tác không. |
| Bot nói quá nhiều / quá ít khi không gọi tên | Chỉnh `AUTO_CHAT_CHANCE` (xác suất), `AUTO_CHAT_COOLDOWN_SECONDS` (nghỉ giữa các lần), `AUTO_CHAT_MAX_PER_HOUR` (trần), hoặc `/auto off`. |

### Bot không tự chạy (theo lịch / sau khi hết phiên)

Cách bot duy trì chạy là **chuỗi tự nối phiên** (mục 6), không phải cron. Nếu bot ngừng, kiểm tra theo thứ tự:

1. **Run mới nhất ở tab *Actions* kết thúc thế nào?** Màu đỏ (mã 1) nghĩa là lỗi cấu hình hoặc cookie hết hạn: đọc log, sửa, rồi bấm *Run workflow* để khởi động lại. Với lỗi này bot cố ý **không** tự nối. Run đỏ do mã 2 vẫn sẽ tự nối sau 3 phút.
2. **Workflow có đang bị tắt không?** Tab *Actions* → chọn *Zalo Dog Bot*: nếu có banner kiểu "disabled because there hasn't been activity in this repository for at least 60 days" hoặc nút *Enable workflow*, hãy bấm bật rồi *Run workflow*.
3. **Repo vừa tạo từ fork / vừa đẩy mã lên lần đầu?** GitHub không chạy workflow `schedule` cho tới khi bạn vào tab *Actions* và bấm nút đồng ý bật workflow. Hãy bấm *Run workflow* một lần để khởi động chuỗi.
4. **File workflow phải nằm ở nhánh mặc định** (thường là `main`) tại `.github/workflows/dog-bot.yml`. Cron **chỉ** chạy từ nhánh mặc định.
5. ***Settings → Actions → General***: Actions phải được cho phép chạy; mục *Workflow permissions* nếu đặt "Read repository contents" thì vẫn ổn vì workflow tự xin quyền `actions: write`. Nếu organization chặn quyền này, bước *Tự nối phiên kế tiếp* sẽ in cảnh báo và bot chỉ còn chạy nhờ cron.
6. **Cron của GitHub không đảm bảo đúng giờ**: dưới tải cao, lượt chạy có thể trễ hoặc bị bỏ qua. Đây là lý do chính cần chuỗi tự nối. Xem log bước *Tự nối phiên kế tiếp* của run gần nhất: dòng `Đã xếp hàng phiên kế tiếp.` nghĩa là chuỗi vẫn khỏe.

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
