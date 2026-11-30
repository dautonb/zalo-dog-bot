// githubStorage.js
// Lưu / đọc dữ liệu riêng tư (auth.json, chats/{threadId}.json) trên REPO PRIVATE
// thông qua GitHub REST API: https://api.github.com/repos/{MEMORY_REPO}/contents/{path}
//
// - Chỉ dùng fetch có sẵn của Node >= 18, không cần thư viện ngoài.
// - Tự nhớ `sha` của từng file để ghi đè an toàn; gặp xung đột (409/422) thì lấy lại sha và thử lại.
// - Bỏ qua việc ghi nếu nội dung không đổi (tránh tạo commit rác mỗi 5 phút).
// - Không bao giờ in token / nội dung file ra log.

import { createHash } from "node:crypto";

const API_ROOT = "https://api.github.com";
const API_VERSION = "2022-11-28";
const REQUEST_TIMEOUT_MS = 20_000;
const MAX_ATTEMPTS = 3;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const sha1 = (text) => createHash("sha1").update(text).digest("hex");

/**
 * Giải thích vì sao `text` không phải JSON. TUYỆT ĐỐI không đưa nội dung file (có cookie) vào thông báo:
 * chỉ nêu vị trí dòng/cột và các gợi ý chung, vì log của GitHub Actions trên repo public là công khai.
 */
function describeJsonError(path, text, err) {
  if (!text.trim()) return `${path} đang TRỐNG — hãy dán nội dung vào rồi commit lại.`;

  const message = String(err?.message ?? "");
  const parts = [`${path} không phải JSON hợp lệ.`];

  let truncated = false;
  const at = /position (\d+)/.exec(message);
  if (at) {
    const pos = Number(at[1]);
    const before = text.slice(0, pos);
    const line = before.split("\n").length;
    const column = pos - (before.lastIndexOf("\n") + 1) + 1;
    const ch = text[pos];
    const shown = ch && /[{}[\],:"'“”‘’]/.test(ch) ? ` (ký tự ${ch})` : "";
    parts.push(`Lỗi nằm gần dòng ${line}, cột ${column}${shown}.`);
    truncated = pos >= text.trimEnd().length;
    if (truncated) parts.push("File có vẻ bị cụt: thiếu dấu } hoặc ] ở cuối.");
  } else if (/end of JSON/i.test(message)) {
    parts.push("File bị cụt: thiếu dấu } hoặc ] ở cuối.");
  }

  const hints = [];
  const hasCurlyQuotes = /[“”‘’]/.test(text);
  const hasTrailingComma = /,\s*[}\]]/.test(text);
  if (hasCurlyQuotes) {
    hints.push('có dấu nháy kiểu cong (“ ” ‘ ’) do copy từ Word/Zalo/web, JSON chỉ nhận dấu nháy kép thẳng "');
  }
  if (hasTrailingComma) hints.push("có dấu phẩy thừa ngay trước } hoặc ]");
  if (/^\s*\/\/|\/\*/m.test(text)) hints.push("có chú thích // hoặc /* */ (JSON không cho phép)");
  if (/'[\w-]+'\s*:/.test(text)) hints.push("tên trường đang dùng dấu nháy đơn ' thay vì nháy kép \"");
  if (/control character/i.test(message)) {
    hints.push("có ký tự xuống dòng/tab thật nằm bên trong một chuỗi (mỗi chuỗi phải nằm trên một dòng)");
  }
  if (/after JSON|non-whitespace/i.test(message)) {
    hints.push("có nội dung thừa phía sau dấu } cuối cùng (có thể bạn đã dán nội dung 2 lần)");
  }
  if (!truncated && /Expected ',' or '[}\]]'/.test(message)) {
    hints.push('có thể thiếu dấu phẩy giữa hai phần tử/trường, hay gặp nhất là ngay sau dấu ] đóng mảng cookie, trước dòng "imei"');
  }
  if (/property name/i.test(message) && !hasCurlyQuotes && !hasTrailingComma) {
    hints.push('tên trường phải đặt trong dấu nháy kép, ví dụ "imei"');
  }
  const first = text.trimStart()[0];
  if (first && first !== "{" && first !== "[") {
    hints.push("nội dung phải bắt đầu bằng { (có thể file có chữ thừa ở đầu, hoặc bạn dán nhầm thứ khác)");
  }
  if (hints.length) parts.push(`Có thể do: ${hints.join("; ")}.`);

  parts.push(
    "Hãy kiểm tra file trên máy bạn (mở bằng VS Code sẽ gạch đỏ chỗ lỗi, hoặc chạy: " +
      "node -e \"JSON.parse(require('fs').readFileSync('auth.json','utf8'))\"). KHÔNG dán cookie lên website kiểm tra JSON.",
  );
  return parts.join(" ");
}

export class GitHubStorage {
  #repo;
  #token;
  #shas = new Map(); // path -> sha hiện tại (null = file chưa tồn tại)
  #written = new Map(); // path -> hash nội dung lần đọc/ghi gần nhất

  constructor({ repo, token }) {
    // Chấp nhận cả khi lỡ dán URL đầy đủ hoặc đuôi ".git"
    repo = String(repo ?? "")
      .trim()
      .replace(/^(?:https?:\/\/)?(?:www\.)?github\.com\//i, "")
      .replace(/\.git$/i, "")
      .replace(/^\/+|\/+$/g, "");
    if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) {
      throw new Error('MEMORY_REPO phải có dạng "username/ten-repo".');
    }
    if (!token) throw new Error("Thiếu PAT_TOKEN.");
    this.#repo = repo;
    this.#token = token;
  }

  // ---------------------------------------------------------------- nội bộ

  #url(path) {
    const encoded = path.split("/").map(encodeURIComponent).join("/");
    return `${API_ROOT}/repos/${this.#repo}/contents/${encoded}`;
  }

  async #send(method, path, { body, accept = "application/vnd.github+json", url } = {}) {
    const headers = {
      Accept: accept,
      Authorization: `Bearer ${this.#token}`,
      "X-GitHub-Api-Version": API_VERSION,
      "User-Agent": "zalo-dog-bot",
    };
    if (body !== undefined) headers["Content-Type"] = "application/json";

    let lastError;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      try {
        const res = await fetch(url ?? this.#url(path), {
          method,
          headers,
          body: body === undefined ? undefined : JSON.stringify(body),
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
        const rateLimited = res.status === 429 || (res.status === 403 && res.headers.get("retry-after"));
        if (res.status >= 500 || rateLimited) {
          lastError = new Error(`GitHub API ${res.status}`);
          await sleep(1000 * attempt);
          continue;
        }
        return res;
      } catch (err) {
        lastError = err; // lỗi mạng / timeout
        await sleep(1000 * attempt);
      }
    }
    throw lastError ?? new Error("Không gọi được GitHub API");
  }

  async #fail(res, action) {
    let detail = "";
    try {
      detail = (await res.json())?.message ?? "";
    } catch {
      /* bỏ qua */
    }
    const hint = [401, 403, 404].includes(res.status)
      ? " — kiểm tra PAT_TOKEN (cần quyền Contents: Read and write) và tên MEMORY_REPO"
      : "";
    return new Error(`GitHub API ${res.status} khi ${action}${detail ? `: ${detail}` : ""}${hint}`);
  }

  /** Lấy sha hiện tại của file (null nếu chưa tồn tại). */
  async #currentSha(path) {
    if (this.#shas.has(path)) return this.#shas.get(path);
    const res = await this.#send("GET", path);
    if (res.status === 404) {
      this.#shas.set(path, null);
      return null;
    }
    if (!res.ok) throw await this.#fail(res, `lấy sha của ${path}`);
    const sha = (await res.json()).sha ?? null;
    this.#shas.set(path, sha);
    return sha;
  }

  // ---------------------------------------------------------------- công khai

  /** Đọc file văn bản. Trả về { text, sha } hoặc null nếu file không tồn tại. */
  async readText(path) {
    const res = await this.#send("GET", path);
    if (res.status === 404) {
      this.#shas.set(path, null);
      return null;
    }
    if (!res.ok) throw await this.#fail(res, `đọc ${path}`);

    const json = await res.json();
    this.#shas.set(path, json.sha);

    let text;
    if (json.encoding === "base64" && typeof json.content === "string" && json.content.length > 0) {
      text = Buffer.from(json.content, "base64").toString("utf8");
    } else {
      // File rỗng hoặc > 1MB: API không trả content -> lấy bản raw
      const raw = await this.#send("GET", path, { accept: "application/vnd.github.raw+json" });
      if (!raw.ok) throw await this.#fail(raw, `đọc raw ${path}`);
      text = await raw.text();
    }
    this.#written.set(path, sha1(text));
    return { text, sha: json.sha };
  }

  /**
   * Gọi khi GitHub trả 404 lúc đọc `path`: với repo private, 404 có thể là "thiếu file" HOẶC "token không có quyền",
   * nên hàm này kiểm tra từng lớp để chỉ ra nguyên nhân thật. Chỉ trả về chuỗi hướng dẫn (không chứa token / nội dung file).
   */
  async diagnose(path) {
    const repoRes = await this.#send("GET", "", { url: `${API_ROOT}/repos/${this.#repo}` });

    if (repoRes.status === 401) {
      return "PAT_TOKEN không hợp lệ hoặc đã hết hạn (GitHub trả 401). Hãy tạo token mới và cập nhật secret PAT_TOKEN.";
    }
    if (repoRes.status === 403) {
      return "GitHub từ chối PAT_TOKEN (403): token thiếu quyền, bị giới hạn, hoặc tổ chức sở hữu repo chưa duyệt token.";
    }
    if (repoRes.status === 404) {
      return (
        "Không truy cập được repo MEMORY_REPO. Có 2 khả năng: (1) secret MEMORY_REPO sai tên (phải đúng dạng username/ten-repo); " +
        "(2) PAT_TOKEN chưa được cấp quyền cho repo này. Với repo private, GitHub trả 404 (chứ không phải 403) khi token không có quyền. " +
        'Fine-grained token cần: "Resource owner" = tài khoản chứa repo, "Repository access" = chọn đúng repo, ' +
        'Permissions → Contents = "Read and write".'
      );
    }
    if (!repoRes.ok) return `Không kiểm tra được repo (GitHub trả ${repoRes.status}).`;

    const repo = await repoRes.json();
    const notes = [];
    if (repo.private === false) {
      notes.push("⚠️ CẢNH BÁO: MEMORY_REPO đang là PUBLIC — cookie Zalo sẽ bị lộ! Hãy chuyển repo sang Private ngay.");
    }

    const rootRes = await this.#send("GET", "", { url: `${API_ROOT}/repos/${this.#repo}/contents` });
    if (rootRes.status === 404) {
      notes.push(`Repo truy cập được nhưng đang TRỐNG (chưa có commit nào). Hãy tạo ${path} bằng Add file → Create new file.`);
      return notes.join(" ");
    }
    if (!rootRes.ok) {
      notes.push(`Repo truy cập được nhưng không liệt kê được thư mục gốc (GitHub trả ${rootRes.status}).`);
      return notes.join(" ");
    }

    const names = (await rootRes.json()).map((item) => String(item.name));
    const similar = names.filter((n) => /auth|cookie|zalo/i.test(n)).slice(0, 5);
    notes.push(
      `Repo truy cập được (PAT_TOKEN và MEMORY_REPO đúng) nhưng KHÔNG có file ${path} ở thư mục gốc của nhánh mặc định "${repo.default_branch}".`,
    );
    if (similar.length) {
      notes.push(`File có tên gần giống ở thư mục gốc: ${similar.join(", ")} — tên file phải CHÍNH XÁC là ${path} (chữ thường, không có đuôi thừa như .txt).`);
    }
    notes.push(`File phải nằm ở thư mục gốc (không nằm trong thư mục con) và trên nhánh "${repo.default_branch}".`);
    return notes.join(" ");
  }

  /** Đọc file JSON. Trả về { data, sha } hoặc null nếu file không tồn tại. */
  async readJson(path) {
    const file = await this.readText(path);
    if (!file) return null;
    const text = file.text.replace(/^\uFEFF/, ""); // Notepad (Windows) hay lưu UTF-8 kèm BOM
    try {
      return { data: JSON.parse(text), sha: file.sha };
    } catch (err) {
      throw new Error(describeJsonError(path, text, err));
    }
  }

  /** Ghi (tạo mới / ghi đè) file JSON. Trả về true nếu có commit, false nếu nội dung không đổi. */
  async writeJson(path, data, message) {
    const text = `${JSON.stringify(data, null, 2)}\n`;
    const digest = sha1(text);
    if (this.#written.get(path) === digest) return false;

    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      const body = { message, content: Buffer.from(text, "utf8").toString("base64") };
      const sha = await this.#currentSha(path);
      if (sha) body.sha = sha;

      const res = await this.#send("PUT", path, { body });
      if (res.ok) {
        const json = await res.json();
        this.#shas.set(path, json?.content?.sha ?? null);
        this.#written.set(path, digest);
        return true;
      }
      if ((res.status === 409 || res.status === 422) && attempt < MAX_ATTEMPTS) {
        this.#shas.delete(path); // sha cũ đã lỗi thời -> lấy lại rồi thử tiếp
        await sleep(500 * attempt);
        continue;
      }
      throw await this.#fail(res, `ghi ${path}`);
    }
    return false;
  }

  /** Xóa file. Trả về true nếu đã xóa, false nếu file vốn không tồn tại. */
  async deleteFile(path, message) {
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      const sha = await this.#currentSha(path);
      if (!sha) return false;

      const res = await this.#send("DELETE", path, { body: { message, sha } });
      if (res.ok || res.status === 404) {
        this.#shas.set(path, null);
        this.#written.delete(path);
        return res.ok;
      }
      if ((res.status === 409 || res.status === 422) && attempt < MAX_ATTEMPTS) {
        this.#shas.delete(path);
        await sleep(500 * attempt);
        continue;
      }
      throw await this.#fail(res, `xóa ${path}`);
    }
    return false;
  }
}
