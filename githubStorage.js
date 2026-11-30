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

export class GitHubStorage {
  #repo;
  #token;
  #shas = new Map(); // path -> sha hiện tại (null = file chưa tồn tại)
  #written = new Map(); // path -> hash nội dung lần đọc/ghi gần nhất

  constructor({ repo, token }) {
    if (!/^[\w.-]+\/[\w.-]+$/.test(repo ?? "")) {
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

  async #send(method, path, { body, accept = "application/vnd.github+json" } = {}) {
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
        const res = await fetch(this.#url(path), {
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

  /** Đọc file JSON. Trả về { data, sha } hoặc null nếu file không tồn tại. */
  async readJson(path) {
    const file = await this.readText(path);
    if (!file) return null;
    try {
      return { data: JSON.parse(file.text), sha: file.sha };
    } catch {
      throw new Error(`${path} không phải JSON hợp lệ.`);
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
