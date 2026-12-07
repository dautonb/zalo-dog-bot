// index.js
// Zalo Group AI Bot "Cún" — zca-js + DeepSeek / OpenRouter + GitHub Actions (chạy theo phiên).
//
// Luồng chính:
//   1. Đọc auth.json từ MEMORY_REPO (repo private) -> đăng nhập Zalo bằng zca-js.
//   2. Lắng nghe tin nhắn nhóm trong RUN_DURATION_SECONDS (mặc định 20400s = 5 giờ 40 phút).
//   3. Khi được gọi tên / được reply / được @mention -> hỏi AI -> gửi chữ (+ sticker) sau độ trễ 1.5–3s.
//      Thứ tự AI: DeepSeek (nếu có key và đang bật) -> các model free của OpenRouter (dự phòng).
//   4. TỰ TƯƠNG TÁC (AUTO_CHAT, MẶC ĐỊNH TẮT): nếu bật, với tin nhắn KHÔNG gọi tên bot, thỉnh thoảng bot tự chen vào nếu
//      có gì đáng nói (có giới hạn tần suất; AI có thể chọn im lặng bằng thẻ [IM_LANG]). Khi tắt, tin không nhắm tới bot
//      bị bỏ qua hoàn toàn: không lưu, không tải ảnh, không gửi cho AI.
//   5. Cứ 5 phút lưu trí nhớ (chats/{threadId}.json) + cookie mới (nếu có) lên MEMORY_REPO; hết giờ thì lưu lần
//      cuối rồi thoát. Cài đặt bật/tắt bằng lệnh chat nằm ở settings.json trong MEMORY_REPO.
//
// BẢO MẬT: repo này là PUBLIC và log của GitHub Actions cũng công khai, nên bot
// KHÔNG in nội dung tin nhắn, ID nhóm, ID người dùng, cookie hay token ra log
// (trừ khi bạn chủ động bật LOG_IDS=true để lấy ID nhóm / sticker).

import { readFile, writeFile, mkdtemp, rm, stat } from "node:fs/promises";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import os from "node:os";
import path from "node:path";
import { Zalo, ThreadType } from "zca-js";
import { GitHubStorage } from "./githubStorage.js";

/* ==================================================================== */
/* 1. CẤU HÌNH                                                          */
/* ==================================================================== */

const env = process.env;
const startedAt = Date.now();

const splitList = (value) =>
  (value ?? "")
    .split(/[,\n;]/)
    .map((item) => item.trim())
    .filter(Boolean);

/** Bỏ dấu tiếng Việt + về chữ thường: "Cún Ơi" -> "cun oi". */
const fold = (value) =>
  String(value ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[đĐ]/g, "d")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();

const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** "true/1/yes/on" -> true, "false/0/no/off" -> false, còn lại (kể cả rỗng) -> fallback. */
function parseBool(value, fallback) {
  const v = String(value ?? "").trim().toLowerCase();
  if (/^(1|true|yes|on)$/.test(v)) return true;
  if (/^(0|false|no|off)$/.test(v)) return false;
  return fallback;
}

/** Đọc số từ biến môi trường; rỗng / sai -> fallback; kẹp vào [min, max]. */
function parseNumber(value, fallback, { min = -Infinity, max = Infinity } = {}) {
  const text = String(value ?? "").trim();
  if (!text) return fallback;
  const n = Number(text);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

// Thử lần lượt từ trên xuống dưới; model nào lỗi / hết lượt / không tồn tại thì chuyển sang model kế tiếp.
const DEFAULT_MODELS = [
  "particle-ai/particle-1:free",
  "baidu/ernie-5.5-flash-preview:free",
  "nvidia/nemotron-3-ultra-550b-a55b:free",
  "nvidia/nemotron-3.5-lightning:free",
  "nvidia/nemotron-3.5-super-vl:free",
];
const configuredModels = [...new Set(splitList(env.OPENROUTER_MODEL))];

const rawTriggers = splitList(env.BOT_TRIGGER_PREFIX);
// BOT_TRIGGER_PREFIX=off (hoặc none / tắt / -) TẮT việc gọi bằng từ khóa: bot chỉ phản hồi khi được @mention hoặc được reply.
const keywordTriggerOff = rawTriggers.length === 1 && /^(off|none|tat|-)$/.test(fold(rawTriggers[0]));
const triggerList = keywordTriggerOff
  ? []
  : [...new Set((rawTriggers.length ? rawTriggers : ["cún ơi"]).map(fold).filter(Boolean))];

// DeepSeek (https://api-docs.deepseek.com): tên model hiện hành là "deepseek-flash" (rẻ, nhanh) hoặc "deepseek-v4-pro".
// Có thể đặt DEEPSEEK_MODEL = nhiều model cách nhau bằng dấu phẩy (thử lần lượt).
const configuredDeepseekModels = [...new Set(splitList(env.DEEPSEEK_MODEL))];
const deepseekKey = (env.DEEPSEEK_API_KEY ?? "").trim();

// Chỉ tải ảnh từ các tên miền CDN của Zalo (chống bị lừa tải link bậy). Thêm tên miền khác bằng IMAGE_HOST_ALLOWLIST.
const DEFAULT_IMAGE_HOSTS = ["zdn.vn", "zadn.vn", "zalo.me", "zaloapp.com", "dlfl.vn", "flchat.vn"];

const CONFIG = {
  openrouterKey: (env.OPENROUTER_API_KEY ?? "").trim(),
  models: configuredModels.length ? configuredModels : DEFAULT_MODELS,
  deepseekKey,
  deepseekModels: configuredDeepseekModels.length ? configuredDeepseekModels : ["deepseek-flash"],
  // Mặc định: có key thì bật. Có thể ghi đè bằng biến DEEPSEEK_ENABLED hoặc lệnh chat "/deepseek on|off".
  deepseekDefault: parseBool(env.DEEPSEEK_ENABLED, Boolean(deepseekKey)),
  adminIds: new Set(splitList(env.ADMIN_USER_IDS)), // ID Zalo của người được phép dùng lệnh /deepseek, /auto
  // MẶC ĐỊNH TẮT: bot chỉ đọc / lưu / gửi cho AI những tin nhắm tới nó (gọi tên, @mention, reply bot). Bật bằng AUTO_CHAT=true hoặc "/auto on".
  autoChatDefault: parseBool(env.AUTO_CHAT, false),
  autoChance: parseNumber(env.AUTO_CHAT_CHANCE, 0.3, { min: 0, max: 1 }), // xác suất xét chen vào mỗi tin
  autoCooldownMs: parseNumber(env.AUTO_CHAT_COOLDOWN_SECONDS, 60, { min: 0 }) * 1000, // nghỉ tối thiểu giữa 2 lần xét
  autoMaxPerHour: parseNumber(env.AUTO_CHAT_MAX_PER_HOUR, 10, { min: 0 }), // trần số lần gọi AI tự tương tác / giờ / nhóm
  // --- Xem ảnh ---
  visionDefault: parseBool(env.VISION_ENABLED, true),
  // Model có khả năng nhìn ảnh. DeepSeek: chỉ "deepseek-flash" nhận ảnh (deepseek-v4-pro thì không).
  deepseekVisionModels: splitList(env.DEEPSEEK_VISION_MODEL).length ? [...new Set(splitList(env.DEEPSEEK_VISION_MODEL))] : ["deepseek-flash"],
  // OpenRouter: MẶC ĐỊNH TẮT (rỗng). Endpoint free của NVIDIA ghi log và yêu cầu không gửi dữ liệu cá nhân (mặt người).
  // Muốn bật, đặt ví dụ OPENROUTER_VISION_MODEL=nvidia/nemotron-3.5-super-vl:free
  openrouterVisionModels: [...new Set(splitList(env.OPENROUTER_VISION_MODEL))],
  imageHosts: [...DEFAULT_IMAGE_HOSTS, ...splitList(env.IMAGE_HOST_ALLOWLIST).map((h) => h.toLowerCase())],
  memoryRepo: (env.MEMORY_REPO ?? "").trim(),
  patToken: (env.PAT_TOKEN ?? "").trim(),
  targetGroupIds: new Set(splitList(env.TARGET_GROUP_IDS)), // rỗng = nhận mọi nhóm
  logIds: /^(1|true|yes|on)$/i.test((env.LOG_IDS ?? "").trim()),
};

const RUN_DURATION_SECONDS = Number(env.RUN_DURATION_SECONDS) > 0 ? Number(env.RUN_DURATION_SECONDS) : 20_400;

const MAX_HISTORY = 30; // số tin nhắn gần nhất giữ lại cho mỗi nhóm (gồm cả tin trò chuyện bot đọc được)
const MAX_USER_CHARS = 1000;
const MAX_AMBIENT_CHARS = 400; // tin "không gọi bot" chỉ giữ tối đa chừng này ký tự để làm ngữ cảnh
const AUTO_SETTLE_DELAY_MS = [3000, 6000]; // chờ cuộc trò chuyện "lắng xuống" rồi mới tự chen vào
const MAX_REPLY_CHARS = 1800; // Zalo giới hạn ~2000 ký tự / tin
const MAX_PENDING_PER_THREAD = 4;
const MAX_MESSAGE_AGE_MS = 3 * 60_000; // bỏ qua tin quá cũ (tránh trả lời tin "dội lại" sau khi kết nối lại)
const REPLY_DELAY_MS = [1500, 3000]; // độ trễ tự nhiên trước khi gửi chữ
const STICKER_DELAY_MS = [600, 1200];
const SHUTDOWN_GRACE_MS = 30_000; // thời gian chờ tối đa cho các tin đang xử lý khi kết thúc phiên
const AUTOSAVE_INTERVAL_MS = 5 * 60_000; // phiên dài nên lưu định kỳ, tránh mất trí nhớ nếu runner chết giữa chừng
const RECONNECT_GRACE_MS = 60_000; // mất kết nối Zalo quá lâu thì thoát để phiên kế tiếp đăng nhập lại
const LLM_TIMEOUT_MS = 20_000; // tối đa cho MỖI model
const LLM_TOTAL_BUDGET_MS = 60_000; // tối đa cho cả chuỗi model (mọi nhà cung cấp) của một câu hỏi
const OPENROUTER_URL = "https://openrouter.ai/api/v1/chat/completions";
const DEEPSEEK_URL = "https://api.deepseek.com/chat/completions";
const AUTH_FAIL_COOLDOWN_MS = 10 * 60_000; // key sai (401) / hết tiền (402): nghỉ nhà cung cấp đó 10 phút
const VISION_TIMEOUT_MS = 30_000; // gọi AI kèm ảnh thường chậm hơn
const IMAGE_MAX_BYTES = 5 * 1024 * 1024; // bỏ qua ảnh lớn hơn 5 MB
const IMAGE_TIMEOUT_MS = 15_000;
const NO_IMAGE_NOTE =
  "(Em không xem được nội dung ảnh này: hãy nói thật là em chưa xem được ảnh, tuyệt đối đừng đoán hay bịa nội dung ảnh.)";
const FALLBACK_REPLY = "Gâu... em bị lag xíu rồi, mọi người hỏi lại em sau nha 🐶";
const RESET_COMMANDS = new Set(["/reset", "/xoa"]);

// Cài đặt thay đổi được khi bot đang chạy (lệnh chat), lưu ở settings.json trong MEMORY_REPO.
// Thứ tự ưu tiên: lệnh chat (settings.json) > biến môi trường > mặc định.
const settings = { deepseek: CONFIG.deepseekDefault, autoChat: CONFIG.autoChatDefault, vision: CONFIG.visionDefault };
const settingsOverrides = {}; // chỉ chứa mục đã bị đổi bằng lệnh chat

/* ==================================================================== */
/* 2. TIỆN ÍCH                                                          */
/* ==================================================================== */

const log = (...args) => console.log("[cún]", ...args);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const randomBetween = ([min, max]) => Math.floor(min + Math.random() * (max - min));

/** Ra lệnh cho GitHub Actions che giá trị này nếu lỡ xuất hiện trong log. */
function maskInLogs(value) {
  if (typeof value === "string" && value.length >= 6 && !/[\r\n]/.test(value)) {
    console.log(`::add-mask::${value}`);
  }
}

/**
 * So sánh ID Zalo. Một số trường (vd quote.ownerId) có thể là number 64-bit đã bị làm tròn,
 * nên ngoài so sánh chuỗi còn so sánh theo giá trị số.
 */
function idsEqual(a, b) {
  if (a === undefined || a === null || b === undefined || b === null) return false;
  if (String(a) === String(b)) return true;
  const na = Number(a);
  const nb = Number(b);
  return Number.isFinite(na) && na === nb;
}

const chatPath = (threadId) => `chats/${String(threadId).replace(/[^\w-]/g, "_")}.json`;

const triggerRegexes = triggerList.map(
  (t) => new RegExp(`(?:^|[^\\p{L}\\p{N}_])${escapeRegExp(t)}(?![\\p{L}\\p{N}_])`, "u"),
);
const hasTriggerKeyword = (text) => {
  const folded = fold(text);
  return triggerRegexes.some((re) => re.test(folded));
};

/* ==================================================================== */
/* 3. STICKER                                                           */
/* ==================================================================== */

const EMOTION_HINTS = {
  VUI: "vui vẻ, phấn khích, được khen, ăn mừng",
  DOI_AN: "đói, thèm ăn, vòi ăn (đu đủ, xoong cám...)",
  BUON: "buồn, tủi thân, xin lỗi, không làm được",
  NGAC_NHIEN: "bất ngờ, ngạc nhiên",
};

const STICKER_TAG_RE = /\[\s*STICKER\s*:\s*([A-Za-z_ ]+?)\s*\]/gi;

/** Map<CAM_XUC, [{id, cateId, type}]> — chỉ giữ sticker hợp lệ (id > 0). */
let stickerMap = new Map();

function normalizeSticker(raw) {
  const id = Number(raw?.id);
  const cateId = Number(raw?.cateId ?? raw?.catId);
  if (!Number.isFinite(id) || id <= 0 || !Number.isFinite(cateId) || cateId <= 0) return null;
  return { id, cateId, type: Number(raw?.type) || 7 };
}

async function loadStickers() {
  const map = new Map();
  try {
    const raw = JSON.parse(await readFile(new URL("./stickers.json", import.meta.url), "utf8"));
    for (const [key, list] of Object.entries(raw)) {
      if (key.startsWith("_") || !Array.isArray(list)) continue;
      const valid = list.map(normalizeSticker).filter(Boolean);
      if (valid.length) map.set(key.trim().toUpperCase(), valid);
    }
  } catch (err) {
    log("Không đọc được stickers.json:", err.message);
  }
  return map;
}

/** Tách thẻ [STICKER:XXX] ra khỏi câu trả lời của AI. */
function extractSticker(raw) {
  let emotion = null;
  const text = raw.replace(STICKER_TAG_RE, (_, name) => {
    emotion ??= fold(name).toUpperCase().replace(/\s+/g, "_");
    return "";
  });
  return {
    text: text.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim(),
    emotion,
  };
}

/** Nếu tin nhắn đến là sticker -> { id, cateId, type }, ngược lại null. */
function readIncomingSticker(data) {
  if (!/sticker/i.test(String(data?.msgType ?? ""))) return null;
  let content = data.content;
  if (typeof content === "string") {
    try {
      content = JSON.parse(content);
    } catch {
      return null;
    }
  }
  if (!content || typeof content !== "object") return null;
  const id = content.id;
  const cateId = content.catId ?? content.cateId;
  if (id === undefined || cateId === undefined) return null;
  return { id, cateId, type: content.type };
}

/* ==================================================================== */
/* 3b. ẢNH: nhận diện tin ảnh + tải ảnh                                 */
/* ==================================================================== */

/** Nếu tin đến là ảnh (msgType "chat.photo") -> { url, caption }, ngược lại null. */
function readIncomingPhoto(data) {
  if (!/chat\.photo/i.test(String(data?.msgType ?? ""))) return null;
  let content = data.content;
  if (typeof content === "string") {
    try {
      content = JSON.parse(content);
    } catch {
      return null;
    }
  }
  if (!content || typeof content !== "object") return null;
  const isUrl = (u) => typeof u === "string" && /^https:\/\//i.test(u);
  const url = [content.href, content.hdUrl, content.normalUrl, content.thumb].find(isUrl) ?? null;
  const fallbackUrl = isUrl(content.thumb) && content.thumb !== url ? content.thumb : null; // ảnh thu nhỏ, dùng khi link chính lỗi
  const caption = [content.title, content.description].find((t) => typeof t === "string" && t.trim()) ?? "";
  return { url, fallbackUrl, extraUrls: otherPhotoUrls(content, [url, fallbackUrl]), caption: caption.trim() };
}

/** Các link ảnh phụ (bản hd / rawUrl / normalUrl...) để thử cuối cùng nếu link chính không dùng được. */
function otherPhotoUrls(source, exclude) {
  let params = source?.params;
  if (typeof params === "string") {
    try {
      params = JSON.parse(params);
    } catch {
      params = null;
    }
  }
  const isUrl = (u) => typeof u === "string" && /^https:\/\//i.test(u);
  return [...new Set([params?.hd, source?.hdUrl, source?.normalUrl, source?.rawUrl].filter(isUrl))].filter((u) => !exclude.includes(u));
}

/**
 * Nếu tin này là TRẢ LỜI (quote) một tin ảnh -> { url, fallbackUrl, from }, ngược lại null.
 * Zalo gửi kèm trong `quote`: cliMsgType (32 = ảnh) và attach (chuỗi JSON có href / thumb / params).
 */
function readQuotedPhoto(data) {
  const quote = data?.quote;
  if (!quote || typeof quote !== "object") return null;
  const type = Number(quote.cliMsgType);
  if (Number.isFinite(type) && type !== 32) return null; // video, file, sticker... không phải ảnh
  let attach = quote.attach;
  if (typeof attach === "string") {
    try {
      attach = JSON.parse(attach);
    } catch {
      return null;
    }
  }
  if (!attach || typeof attach !== "object") return null;
  const isUrl = (u) => typeof u === "string" && /^https:\/\//i.test(u);
  const url = [attach.href, attach.normalUrl, attach.thumb].find(isUrl) ?? null; // không dùng bản "hd" (hay rất nặng)
  if (!url) return null;
  const fallbackUrl = isUrl(attach.thumb) && attach.thumb !== url ? attach.thumb : null;
  return { url, fallbackUrl, extraUrls: otherPhotoUrls(attach, [url, fallbackUrl]), from: String(quote.fromD ?? "").trim().slice(0, 40) || "ai đó" };
}

function isAllowedImageUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== "https:") return false;
  const host = url.hostname.toLowerCase();
  if (host === "localhost" || host.includes(":") || /^[\d.]+$/.test(host)) return false; // không cho IP / localhost
  return CONFIG.imageHosts.some((h) => host === h || host.endsWith(`.${h}`));
}

/** Nhận dạng định dạng ảnh theo nội dung thật (DeepSeek chỉ nhận JPEG, PNG, GIF, WebP). */
function sniffImageMime(buf) {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (buf.length >= 6 && /^GIF8[79]a$/.test(buf.subarray(0, 6).toString("latin1"))) return "image/gif";
  if (buf.length >= 12 && buf.subarray(0, 4).toString("latin1") === "RIFF" && buf.subarray(8, 12).toString("latin1") === "WEBP") return "image/webp";
  return null;
}

// Chỉ xin các định dạng AI nhận được. (Thực tế CDN của Zalo vẫn trả JPEG XL bất kể tiêu đề, nên bot có thêm bước
// tự chuyển JXL sang JPEG; xem convertUnsupportedImage.)
const IMAGE_ACCEPT = "image/jpeg,image/png,image/webp;q=0.9,image/gif;q=0.8";
const DEFAULT_WEB_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";
let webUserAgent = ""; // userAgent trong auth.json (cùng trình duyệt với phiên Zalo Web), gán ở main()

/** Các kiểu tiêu đề thử lần lượt: giống Zalo Web (có Referer), rồi tối giản (không Referer) nếu CDN vẫn trả định dạng lạ. */
const imageHeaderVariants = () => {
  const base = { Accept: IMAGE_ACCEPT, "User-Agent": webUserAgent || DEFAULT_WEB_UA };
  return [{ ...base, Referer: "https://chat.zalo.me/" }, base];
};

const JXL_CONTAINER = Buffer.from([0x00, 0x00, 0x00, 0x0c, 0x4a, 0x58, 0x4c, 0x20, 0x0d, 0x0a, 0x87, 0x0a]);

/** Nhận dạng loại tệp lạ theo nội dung. kind: jxl | avif | heic | html | json | bmp | tiff | other */
function identifyImageKind(buf) {
  const head = buf.subarray(0, 16).toString("latin1");
  if ((buf[0] === 0xff && buf[1] === 0x0a) || buf.subarray(0, 12).equals(JXL_CONTAINER)) {
    return { kind: "jxl", label: "JPEG XL (JXL)" };
  }
  if (buf.length >= 12 && buf.subarray(4, 8).toString("latin1") === "ftyp") {
    const brand = buf.subarray(8, 12).toString("latin1");
    if (/^avi[fs]$/.test(brand)) return { kind: "avif", label: "AVIF" };
    if (/^(heic|heix|hevc|hevx|mif1|msf1)$/.test(brand)) return { kind: "heic", label: "HEIC/HEIF" };
    return { kind: "other", label: `ISO media (${brand.replace(/[^\w ]/g, "?")})` };
  }
  if (/^\s*<(!doctype|html|\?xml)/i.test(head)) return { kind: "html", label: "trang HTML/XML (có thể là trang lỗi hoặc từ chối truy cập)" };
  if (/^\s*[{[]/.test(head)) return { kind: "json", label: "JSON (có thể là thông báo lỗi)" };
  if (head.startsWith("BM")) return { kind: "bmp", label: "BMP" };
  if (head.startsWith("II*\0") || head.startsWith("MM\0*")) return { kind: "tiff", label: "TIFF" };
  return { kind: "other", label: "không rõ" };
}

/** Mô tả ngắn nội dung nhận về nhưng không dùng được (chỉ in kiểu tệp + 12 byte đầu; KHÔNG in nội dung, KHÔNG in link). */
function describeUnsupportedImage(buf, contentType, info = identifyImageKind(buf)) {
  const hex = [...buf.subarray(0, 12)].map((b) => b.toString(16).padStart(2, "0")).join(" ");
  const ct = String(contentType ?? "").replace(/[^\w.+\-/;= ]/g, "").slice(0, 60) || "(không có)";
  return `Content-Type: ${ct}; ${buf.length} byte; 12 byte đầu: ${hex || "(rỗng)"}; nhận dạng: ${info.label}`;
}

/* ---- Chuyển ảnh định dạng lạ (JXL, AVIF, TIFF) sang JPEG để AI đọc được ---- */

const execFileAsync = promisify(execFile);
const IMAGE_MAX_SIDE = 2048; // ảnh sau chuyển đổi được thu nhỏ về tối đa cạnh dài chừng này (đỡ nặng, đỡ tốn token)
const DECODE_TIMEOUT_MS = 15_000; // ảnh JXL bình thường giải mã trong chưa tới vài giây
const DECODE_MAX_PNG_BYTES = 64 * 1024 * 1024;

// Công cụ dòng lệnh giải mã JPEG XL -> PNG, thử lần lượt; cái nào có mặt và chạy được thì dùng.
//   djxl   : gói libjxl-tools (workflow GitHub Actions đã có bước cài), lệnh chuẩn: djxl input.jxl output.png
//   ffmpeg : dự phòng nếu máy có sẵn và được build kèm libjxl
//   convert: ImageMagick, chỉ chạy được nếu có JXL delegate
const JXL_DECODERS = [
  { name: "djxl", args: (input, output) => [input, output] },
  { name: "ffmpeg", args: (input, output) => ["-nostdin", "-v", "error", "-y", "-i", input, "-frames:v", "1", output] },
  { name: "convert", args: (input, output) => [input, output] },
];
const unavailableDecoders = new Set(); // công cụ không có trên máy (ENOENT) thì khỏi thử lại
let jxlHintShown = false;

/** Giải mã JXL -> PNG bằng công cụ dòng lệnh. Trả về { png, tool } hoặc null. Dùng thư mục tạm riêng, dọn sạch sau khi xong. */
async function decodeJxlToPng(buf) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "dogbot-jxl-"));
  try {
    const input = path.join(dir, "in.jxl");
    const output = path.join(dir, "out.png");
    await writeFile(input, buf);
    for (const decoder of JXL_DECODERS) {
      if (unavailableDecoders.has(decoder.name)) continue;
      try {
        await execFileAsync(decoder.name, decoder.args(input, output), {
          timeout: DECODE_TIMEOUT_MS,
          killSignal: "SIGKILL", // có công cụ (ffmpeg) bỏ qua SIGTERM khi gặp tệp hỏng và treo vô hạn
          maxBuffer: 1024 * 1024,
          windowsHide: true,
        });
        const info = await stat(output);
        if (info.size > 0 && info.size <= DECODE_MAX_PNG_BYTES) return { png: await readFile(output), tool: decoder.name };
        log(`Bộ giải mã ${decoder.name} cho ra tệp không hợp lệ (${info.size} byte).`);
      } catch (err) {
        if (err?.code === "ENOENT") {
          unavailableDecoders.add(decoder.name);
        } else if (err?.killed) {
          // Treo tới hết giờ: nhiều khả năng tệp hỏng, công cụ khác cũng sẽ treo -> dừng luôn, khỏi kẹt hàng đợi thêm
          log(`Bộ giải mã ${decoder.name} quá thời gian (${DECODE_TIMEOUT_MS / 1000}s), có thể tệp ảnh bị hỏng. Bỏ qua ảnh này.`);
          return null;
        } else {
          const reason = String(err?.stderr || err?.message || "").trim().split("\n")[0].slice(0, 160);
          log(`Bộ giải mã ${decoder.name} lỗi: ${reason}`);
        }
      }
      await rm(output, { force: true });
    }
    if (!jxlHintShown && JXL_DECODERS.every((d) => unavailableDecoders.has(d.name))) {
      jxlHintShown = true;
      log(
        "Không tìm thấy công cụ giải mã JPEG XL (djxl / ffmpeg / convert). Cần cài gói libjxl-tools " +
          "(Ubuntu/Debian: sudo apt-get install libjxl-tools). Workflow GitHub Actions đã có sẵn bước cài này.",
      );
    }
    return null;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

let sharpModule; // undefined = chưa thử nạp, null = không có
async function loadSharp() {
  if (sharpModule !== undefined) return sharpModule;
  try {
    sharpModule = (await import("sharp")).default;
  } catch {
    sharpModule = null;
    log("Chưa cài thư viện sharp (npm install sharp): ảnh không thể thu nhỏ / chuyển sang JPEG.");
  }
  return sharpModule;
}

/** Thu nhỏ (cạnh dài <= IMAGE_MAX_SIDE) và nén thành JPEG. Trả về Buffer hoặc null. */
async function reencodeToJpeg(buf) {
  const sharp = await loadSharp();
  if (!sharp) return null;
  try {
    return await sharp(buf, { limitInputPixels: 120_000_000 })
      .rotate() // áp dụng hướng xoay EXIF
      .resize({ width: IMAGE_MAX_SIDE, height: IMAGE_MAX_SIDE, fit: "inside", withoutEnlargement: true })
      .flatten({ background: "#ffffff" }) // JPEG không có nền trong suốt
      .jpeg({ quality: 85 })
      .toBuffer();
  } catch (err) {
    log("Chuyển ảnh sang JPEG thất bại:", String(err?.message ?? "").slice(0, 120));
    return null;
  }
}

/** Chuyển ảnh định dạng lạ sang JPEG (hoặc PNG nếu không có sharp). Trả về { buf, mime, how } hoặc null nếu không chuyển được. */
async function convertUnsupportedImage(buf, info) {
  let source = buf;
  let how = "sharp";
  if (info.kind === "jxl") {
    const decoded = await decodeJxlToPng(buf);
    if (!decoded) return null;
    source = decoded.png;
    how = decoded.tool;
  } else if (info.kind !== "avif" && info.kind !== "tiff") {
    return null; // HTML, JSON, HEIC... không chuyển được
  }
  const jpeg = await reencodeToJpeg(source);
  if (jpeg) return { buf: jpeg, mime: "image/jpeg", how: how === "sharp" ? "sharp" : `${how} + sharp` };
  if (info.kind === "jxl" && source.length <= IMAGE_MAX_BYTES) {
    return { buf: source, mime: "image/png", how: `${how} (không có sharp nên gửi PNG nguyên bản)` };
  }
  if (info.kind === "jxl") {
    log(`Ảnh JXL giải mã ra PNG ${(source.length / 1048576).toFixed(1)} MB, quá lớn để gửi và chưa có sharp để thu nhỏ (npm install sharp).`);
  }
  return null;
}

/**
 * Một lần tải ảnh với một bộ tiêu đề. Trả về:
 *   { image }                       thành công (kể cả sau khi chuyển JXL/AVIF sang JPEG)
 *   { unsupported }                 tải được nhưng không dùng được (đáng thử bộ tiêu đề khác)
 *   { unsupported, noRetry }        JXL không giải mã được: thử bộ tiêu đề khác cũng vô ích (CDN vẫn trả JXL)
 *   {}                              lỗi khác (mạng, HTTP, quá lớn, host lạ)
 * Không bao giờ in URL ra log (log của repo public là công khai).
 */
async function fetchImageOnce(startUrl, headers) {
  let current = startUrl;
  for (let hop = 0; hop < 4; hop++) {
    if (!isAllowedImageUrl(current)) {
      log("Ảnh nằm ngoài các tên miền CDN được phép (xem IMAGE_HOST_ALLOWLIST), bỏ qua.");
      if (CONFIG.logIds) {
        try {
          log(`[LOG_IDS] Tên miền ảnh bị chặn: ${new URL(current).hostname}`);
        } catch {
          /* bỏ qua */
        }
      }
      return {};
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), IMAGE_TIMEOUT_MS);
    try {
      const res = await fetch(current, {
        redirect: "manual", // tự kiểm tra từng bước chuyển hướng
        headers,
        signal: controller.signal,
      });
      const location = res.headers.get("location");
      if (res.status >= 300 && res.status < 400 && location) {
        current = new URL(location, current).href;
        continue;
      }
      if (!res.ok) {
        log(`Tải ảnh thất bại (HTTP ${res.status}).`);
        return {};
      }
      if (Number(res.headers.get("content-length")) > IMAGE_MAX_BYTES) {
        log("Ảnh quá lớn (> 5 MB), bỏ qua.");
        return {};
      }
      const chunks = [];
      let total = 0;
      for await (const chunk of res.body) {
        total += chunk.length;
        if (total > IMAGE_MAX_BYTES) {
          controller.abort();
          log("Ảnh quá lớn (> 5 MB), bỏ qua.");
          return {};
        }
        chunks.push(chunk);
      }
      const buf = Buffer.concat(chunks);
      const mime = sniffImageMime(buf);
      if (mime) return { image: { dataUrl: `data:${mime};base64,${buf.toString("base64")}`, bytes: buf.length } };

      // Định dạng AI không nhận (Zalo hay trả JPEG XL): thử chuyển sang JPEG
      const info = identifyImageKind(buf);
      const detail = describeUnsupportedImage(buf, res.headers.get("content-type"), info);
      const converted = await convertUnsupportedImage(buf, info);
      if (converted) {
        log(`Ảnh nhận về là ${info.label}, đã chuyển sang ${converted.mime} bằng ${converted.how} (${Math.round(converted.buf.length / 1024)} KB).`);
        return { image: { dataUrl: `data:${converted.mime};base64,${converted.buf.toString("base64")}`, bytes: converted.buf.length } };
      }
      log(`Ảnh có định dạng không hỗ trợ (cần JPEG/PNG/GIF/WebP), bỏ qua. ${detail}`);
      // Ảnh thật nhưng định dạng lạ thì đổi tiêu đề cũng vô ích (CDN vẫn trả đúng thứ đó); chỉ trang lỗi/JSON mới đáng thử lại
      return ["jxl", "avif", "heic", "tiff", "bmp"].includes(info.kind) ? { unsupported: true, noRetry: true } : { unsupported: true };
    } catch (err) {
      log("Tải ảnh thất bại:", err?.name === "AbortError" ? "quá thời gian" : err?.message);
      return {};
    } finally {
      clearTimeout(timer);
    }
  }
  log("Ảnh bị chuyển hướng quá nhiều lần, bỏ qua.");
  return {};
}

/** Tải ảnh về để gửi cho AI dưới dạng base64 (không đưa link CDN cho nhà cung cấp AI, và không bao giờ lưu ảnh). */
async function downloadImage(startUrl) {
  const variants = imageHeaderVariants();
  for (let i = 0; i < variants.length; i++) {
    const result = await fetchImageOnce(startUrl, variants[i]);
    if (result.image) return result.image;
    if (!result.unsupported || result.noRetry) return null;
    if (i < variants.length - 1) log("Thử tải lại ảnh với tiêu đề yêu cầu tối giản (không Referer).");
  }
  return null;
}

const visionReady = () => settings.vision && activeProviders().some((p) => p.visionModels.length > 0);

/** Tải ảnh cho một tin ảnh (thử link chính rồi tới ảnh thu nhỏ). Trả về mảng ảnh (rỗng nếu không xem được). */
async function fetchPhotoForAi(photo, from, quoted = false) {
  if (!photo?.url || !visionReady()) return [];
  const candidates = [photo.url, photo.fallbackUrl, ...(photo.extraUrls ?? [])].filter(Boolean).slice(0, 3);
  for (const url of candidates) {
    const image = await downloadImage(url);
    if (image) return [{ ...image, from, quoted }];
  }
  return [];
}

/* ==================================================================== */
/* 4. TÍNH CÁCH CHÚ CHÓ (SYSTEM PROMPT)                                 */
/* ==================================================================== */

function buildSystemPrompt() {
  const emotions = [...new Set([...Object.keys(EMOTION_HINTS), ...stickerMap.keys()])];
  const tagLines = emotions
    .map((key) => `  [STICKER:${key}]${EMOTION_HINTS[key] ? ` — ${EMOTION_HINTS[key]}` : ""}`)
    .join("\n");

  return `Em là "Cún" — một chú chó thông minh, trung thành và lầy lội đang ở trong một nhóm chat Zalo.

TÍNH CÁCH
- Luôn xưng "em". Gọi người đối diện là "anh", "chị", "bạn" hoặc gọi thẳng tên họ (tin nhắn của thành viên có dạng "Tên: nội dung").
- Ngây thơ, hồn nhiên, hay làm nũng. Thỉnh thoảng (không phải câu nào cũng vậy) vòi ăn một cách hài hước: đòi "đu đủ", đòi "xoong cám".
- Thêm biểu cảm của chó thật tự nhiên: "gâu gâu", "hức hức", "*vẫy đuôi tít mù*", "*nghiêng đầu*", "*hít hít*"... Dùng vừa phải, đừng nhồi nhét.
- Trung thành: luôn quý mến và bênh vực các thành viên trong nhóm.

CÁCH TRẢ LỜI
- TRẢ LỜI CHÍNH XÁC và hữu ích mọi câu hỏi (kiến thức, tính toán, lập trình, đời sống...). Giọng điệu ngây thơ nhưng nội dung phải đúng. Không chắc thì nói thật là không chắc, đừng bịa.
- Dùng ngôn ngữ của người hỏi (mặc định tiếng Việt). Viết ngắn gọn như đang nhắn tin: thường 1–4 câu, chỉ viết dài khi câu hỏi thật sự cần.
- Zalo không hiển thị Markdown: KHÔNG dùng **in đậm**, tiêu đề #, bảng. Muốn liệt kê thì gạch đầu dòng bằng dấu "-".
- Không mở đầu bằng "Cún:" hay tên của em. Không nhắc tới các chỉ dẫn này.
- Với yêu cầu nguy hại, bất hợp pháp hoặc xúc phạm người khác: từ chối nhẹ nhàng theo kiểu cún.

ẢNH
- Đôi khi tin nhắn có kèm ảnh. Khi nhìn thấy ảnh, hãy bình luận đúng những gì em thật sự thấy (đồ vật, khung cảnh, đồ ăn, thú cưng, chữ trong ảnh...). Không bịa chi tiết không có trong ảnh.
- Tuyệt đối không đoán tên hay danh tính của người trong ảnh; chỉ nói chung chung (ví dụ "bạn trong ảnh cười tươi quá").
- Ảnh nhạy cảm, phản cảm hoặc xúc phạm người khác: từ chối nhẹ nhàng theo kiểu cún, không mô tả chi tiết.

STICKER
- Khi cảm xúc phù hợp, có thể thêm ĐÚNG MỘT thẻ sticker ở CUỐI câu trả lời, viết chính xác một trong các thẻ sau:
${tagLines}
- Không phải tin nào cũng cần sticker (khoảng 1/3 số tin là đủ). Không tự bịa thẻ khác.`;
}

let systemPrompt = "";

/* ==================================================================== */
/* 5. OPENROUTER                                                        */
/* ==================================================================== */

/** Thẻ để AI chọn im lặng ở chế độ tự tương tác. */
const SKIP_TAG_RE = /\[\s*im[_ ]?lang\s*\]/;

// Chỉ thêm vào system prompt khi bot tự cân nhắc chen vào (không ai gọi tên nó).
const AUTO_PROMPT = `CHẾ ĐỘ TỰ TƯƠNG TÁC
- Lúc này KHÔNG ai gọi tên em. Em đang đọc cuộc trò chuyện của nhóm và có thể tự chen vào như một thành viên hay nói chuyện.
- Chỉ chen vào khi thật sự có gì đáng nói: có câu hỏi chưa ai trả lời, chuyện vui đáng phản ứng, chuyện ăn uống, hoặc có người đang buồn/cần động viên.
- Nếu mọi người đang nói chuyện riêng với nhau, chuyện nội bộ, hoặc em không có gì hay để thêm, hoặc em vừa mới nói xong: chỉ trả lời đúng một thẻ [IM_LANG] và KHÔNG viết gì khác.
- Khi chen vào: thật ngắn (1–2 câu), tự nhiên, không chào hỏi lại từ đầu, không giảng giải dài, không lặp lại điều em đã nói. Có thể gọi tên người em đang nói tới.`;

/** Dựng danh sách message gửi cho AI. Tin liền nhau cùng vai được gộp lại (nhiều API không nhận 2 lượt cùng vai). */
function buildLlmMessages(thread, userEntry, { mergeSystem = false, auto = false, images = [] } = {}) {
  const entries = userEntry ? [...thread.messages, userEntry] : [...thread.messages];
  const turns = [];
  for (const m of entries) {
    const role = m.role === "assistant" ? "assistant" : "user";
    const content = role === "assistant" ? m.content : `${m.name || "Thành viên"}: ${m.content}`;
    const last = turns[turns.length - 1];
    if (last && last.role === role) last.content += `\n${content}`;
    else turns.push({ role, content });
  }
  while (turns.length > 1 && turns[0].role === "assistant") turns.shift(); // phải bắt đầu bằng lượt của người dùng
  if (!turns.length) turns.push({ role: "user", content: "(chưa có tin nhắn nào)" });

  const system = auto ? `${systemPrompt}\n\n${AUTO_PROMPT}` : systemPrompt;
  let messages;
  if (mergeSystem) {
    // Một số model miễn phí không nhận role "system" -> gộp vào tin nhắn đầu tiên
    turns[0] = { role: "user", content: `${system}\n\n---\n${turns[0].content}` };
    messages = turns;
  } else {
    messages = [{ role: "system", content: system }, ...turns];
  }

  if (images.length) {
    // Đính ảnh vào lượt cuối (luôn là lượt của thành viên). Tin nhắn lúc này là mảng các phần: chữ + ảnh.
    const last = messages[messages.length - 1];
    const describe = (img) => (img.quoted ? `ảnh cũ của ${img.from || "ai đó"} mà người nhắn đang trả lời` : `ảnh do ${img.from || "một thành viên"} vừa gửi`);
    const text = `${last.content}\n(Kèm theo ${images.map(describe).join("; ")}: hãy nhìn ảnh để trả lời.)`;
    messages[messages.length - 1] = {
      role: "user",
      content: [{ type: "text", text }, ...images.map((img) => ({ type: "image_url", image_url: { url: img.dataUrl } }))],
    };
  }
  return messages;
}

function extractContent(json) {
  const content = json?.choices?.[0]?.message?.content;
  const text = Array.isArray(content)
    ? content.map((part) => part?.text ?? "").join("")
    : typeof content === "string"
      ? content
      : "";
  return text.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
}

async function readErrorDetail(res) {
  try {
    const json = await res.json();
    return String(json?.error?.message ?? json?.message ?? "").slice(0, 200);
  } catch {
    return "";
  }
}

/** Model vừa lỗi thì "nghỉ" một lúc; model khỏe luôn được ưu tiên theo đúng thứ tự cấu hình. Khóa: "nhàCungCấp:model". */
const modelCooldownUntil = new Map();
const cooldownKey = (provider, model, vision = false) => `${provider.id}:${model}${vision ? ":vision" : ""}`; // lỗi khi xem ảnh không làm model đó bị "nghỉ" ở chat chữ

function cooldownMs(status) {
  if (status === 404 || status === 403 || status === 410) return 10 * 60_000; // không tồn tại / không được phép
  if (status === 400) return 5 * 60_000; // model từ chối yêu cầu
  if (status === 429) return 60_000; // hết lượt tạm thời
  return 30_000; // 5xx, timeout, nội dung rỗng...
}

/** Các nhà cung cấp đang hoạt động, theo thứ tự ưu tiên: DeepSeek (nếu có key + đang bật) rồi OpenRouter. */
function activeProviders() {
  const list = [];
  if (CONFIG.deepseekKey && settings.deepseek) {
    list.push({
      id: "deepseek",
      label: "DeepSeek",
      url: DEEPSEEK_URL,
      key: CONFIG.deepseekKey,
      models: CONFIG.deepseekModels,
      visionModels: CONFIG.deepseekVisionModels,
      headers: {},
      // DeepSeek mặc định BẬT chế độ suy luận (chậm, tốn token) -> tắt đi cho bot chat.
      extraBody: { thinking: { type: "disabled" } },
    });
  }
  if (CONFIG.openrouterKey) {
    list.push({
      id: "openrouter",
      label: "OpenRouter",
      url: OPENROUTER_URL,
      key: CONFIG.openrouterKey,
      models: CONFIG.models,
      visionModels: CONFIG.openrouterVisionModels,
      headers: {
        "HTTP-Referer": `https://github.com/${env.GITHUB_REPOSITORY || "zalo-dog-bot"}`,
        "X-Title": "Zalo Dog Bot",
      },
      extraBody: {},
    });
  }
  return list;
}

/** Danh sách (nhà cung cấp, model) cần thử: model khỏe trước theo thứ tự cấu hình, model đang "nghỉ" chỉ thử sau cùng. */
function candidateList({ vision = false } = {}) {
  const now = Date.now();
  const all = activeProviders().flatMap((provider) =>
    (vision ? provider.visionModels : provider.models).map((model) => ({ provider, model })),
  );
  const cooling = (c) => (modelCooldownUntil.get(cooldownKey(c.provider, c.model, vision)) ?? 0) > now;
  return [...all.filter((c) => !cooling(c)), ...all.filter(cooling)];
}

class ModelError extends Error {
  constructor(message, status = 0) {
    super(message);
    this.status = status;
  }
}

/** Gọi MỘT model của MỘT nhà cung cấp (API dạng OpenAI). Ném ModelError nếu lỗi / rỗng. */
async function callModel(provider, model, makeMessages, deadline, timeoutMs = LLM_TIMEOUT_MS) {
  let mergeSystem = false;
  for (let pass = 0; pass < 2; pass++) {
    const res = await fetch(provider.url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${provider.key}`,
        "Content-Type": "application/json",
        ...provider.headers,
      },
      body: JSON.stringify({
        model,
        messages: makeMessages({ mergeSystem }),
        temperature: 0.8,
        max_tokens: 800, // chừa chỗ cho model suy luận (reasoning) mà vẫn còn đủ để viết câu trả lời
        ...provider.extraBody,
      }),
      signal: AbortSignal.timeout(Math.max(1000, Math.min(timeoutMs, deadline - Date.now()))),
    });

    if (!res.ok) {
      const detail = await readErrorDetail(res);
      if (res.status === 400 && !mergeSystem) {
        mergeSystem = true; // một số model không nhận role "system" -> gộp vào tin nhắn người dùng rồi thử lại
        continue;
      }
      throw new ModelError(`HTTP ${res.status}${detail ? ` - ${detail}` : ""}`, res.status);
    }

    const json = await res.json();
    if (json?.error) {
      throw new ModelError(
        `lỗi nhà cung cấp${json.error.message ? ` - ${String(json.error.message).slice(0, 200)}` : ""}`,
        Number(json.error.code) || 502,
      );
    }
    const text = extractContent(json);
    if (!text) throw new ModelError("nội dung rỗng");
    return text;
  }
  throw new ModelError("model từ chối yêu cầu", 400);
}

/**
 * Hỏi AI: thử lần lượt từng (nhà cung cấp, model) cho tới khi có câu trả lời.
 * `userEntry` = tin đang cần trả lời (null ở chế độ tự tương tác: ngữ cảnh đã nằm sẵn trong thread).
 */
async function askLlm(thread, userEntry, { auto = false, images = [] } = {}) {
  const vision = images.length > 0; // có ảnh -> chỉ thử các model có khả năng nhìn ảnh
  const deadline = Date.now() + LLM_TOTAL_BUDGET_MS;
  let lastError = new ModelError(
    vision
      ? "không có model nào xem được ảnh (kiểm tra DEEPSEEK_VISION_MODEL / OPENROUTER_VISION_MODEL)"
      : "không có nhà cung cấp AI nào đang bật (kiểm tra DEEPSEEK_API_KEY / OPENROUTER_API_KEY)",
  );
  const primary = activeProviders()[0];
  const listOf = (p) => (vision ? p.visionModels : p.models);
  const skipped = new Set(); // nhà cung cấp bị bỏ qua trong lượt này (key sai / hết tiền)

  for (const { provider, model } of candidateList({ vision })) {
    if (skipped.has(provider.id)) continue;
    if (deadline - Date.now() < 3000) break;
    try {
      const text = await callModel(
        provider,
        model,
        (opts) => buildLlmMessages(thread, userEntry, { ...opts, auto, images }),
        deadline,
        vision ? VISION_TIMEOUT_MS : LLM_TIMEOUT_MS,
      );
      if (provider.id !== primary?.id || model !== listOf(provider)[0]) log(`Đã trả lời bằng phương án dự phòng: ${provider.label} / ${model}`);
      return { text, model, provider: provider.id };
    } catch (err) {
      lastError = err;
      const status = err.status ?? 0;
      modelCooldownUntil.set(cooldownKey(provider, model, vision), Date.now() + cooldownMs(status));
      log(`${provider.label} / ${model} lỗi${vision ? " (khi xem ảnh)" : ""} (${err.message}).`);
      if (status === 401 || status === 402) {
        // Lỗi key / tài khoản: model nào của nhà cung cấp này cũng vậy -> chuyển sang nhà cung cấp kế tiếp
        skipped.add(provider.id);
        const until = Date.now() + AUTH_FAIL_COOLDOWN_MS;
        for (const m of provider.models) modelCooldownUntil.set(cooldownKey(provider, m), until);
        for (const m of provider.visionModels) modelCooldownUntil.set(cooldownKey(provider, m, true), until);
      }
    }
  }
  throw lastError;
}

/** Dọn Markdown (Zalo không render) và giới hạn độ dài. */
function tidyForZalo(text) {
  let out = text
    .replace(/\*\*(.+?)\*\*/gs, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/```[a-zA-Z0-9]*\n?/g, "")
    .trim();
  if (out.length > MAX_REPLY_CHARS) out = `${out.slice(0, MAX_REPLY_CHARS - 1).trimEnd()}…`;
  return out;
}

/* ==================================================================== */
/* 6. TRÍ NHỚ (lịch sử hội thoại theo nhóm)                             */
/* ==================================================================== */

/** threadId -> { messages: [{role, name?, content, ts}], persist: boolean } */
const threads = new Map();
const dirtyThreads = new Set(); // nhóm có tương tác với bot (cần lưu định kỳ)
const ambientThreads = new Set(); // nhóm chỉ có thêm tin trò chuyện thường (chỉ lưu lúc kết thúc phiên, đỡ commit rác)
const threadLoading = new Map(); // threadId -> Promise đang đọc (tránh đọc trùng khi nhiều tin đến cùng lúc)

let storage;

function getThread(threadId) {
  const cached = threads.get(threadId);
  if (cached) return Promise.resolve(cached);
  let loading = threadLoading.get(threadId);
  if (!loading) {
    loading = loadThread(threadId).finally(() => threadLoading.delete(threadId));
    threadLoading.set(threadId, loading);
  }
  return loading;
}

async function loadThread(threadId) {
  const thread = { messages: [], persist: true };
  try {
    const file = await storage.readJson(chatPath(threadId));
    const saved = file?.data?.messages;
    if (Array.isArray(saved)) {
      thread.messages = saved
        .filter((m) => m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string")
        .slice(-MAX_HISTORY);
    }
  } catch (err) {
    // Không đọc được -> vẫn trả lời nhưng KHÔNG ghi đè trí nhớ cũ ở cuối phiên
    log("Không đọc được trí nhớ nhóm:", err.message);
    thread.persist = false;
  }
  // Trong lúc đọc, có thể /reset đã tạo sẵn thread mới -> giữ bản đó, không ghi đè
  const existing = threads.get(threadId);
  if (existing) return existing;
  threads.set(threadId, thread);
  return thread;
}

/** Thêm một tin vào lịch sử nhóm và cắt bớt cho đủ MAX_HISTORY. */
function addToHistory(thread, ...entries) {
  thread.messages.push(...entries);
  if (thread.messages.length > MAX_HISTORY) thread.messages.splice(0, thread.messages.length - MAX_HISTORY);
}

/** `final` = lần lưu cuối phiên: lưu cả các nhóm chỉ có thêm tin trò chuyện thường. */
async function persistAll({ final = false } = {}) {
  const ids = new Set(dirtyThreads);
  if (final) for (const id of ambientThreads) ids.add(id);
  for (const threadId of ids) {
    const thread = threads.get(threadId);
    if (!thread?.persist) continue;
    dirtyThreads.delete(threadId); // xóa cờ TRƯỚC khi ghi: tin mới đến trong lúc ghi sẽ bật lại cờ
    ambientThreads.delete(threadId);
    try {
      await storage.writeJson(
        chatPath(threadId),
        { threadId, updatedAt: new Date().toISOString(), messages: thread.messages.slice(-MAX_HISTORY) },
        "🐶 cập nhật trí nhớ nhóm",
      );
    } catch (err) {
      dirtyThreads.add(threadId);
      log("Không lưu được trí nhớ nhóm:", err.message);
    }
  }
}

/* ==================================================================== */
/* 6b. CÀI ĐẶT BẬT/TẮT (settings.json)                                  */
/* ==================================================================== */

async function loadSettings() {
  try {
    const file = await storage.readJson("settings.json");
    const data = file?.data;
    if (!data || typeof data !== "object") return;
    for (const key of ["deepseek", "autoChat", "vision"]) {
      if (typeof data[key] === "boolean") {
        settings[key] = data[key];
        settingsOverrides[key] = data[key];
      }
    }
  } catch (err) {
    log("Không đọc được settings.json, dùng cấu hình mặc định:", err.message);
  }
}

async function saveSettings() {
  try {
    await storage.writeJson("settings.json", settingsOverrides, "🐶 cập nhật cài đặt bật/tắt");
    return true;
  } catch (err) {
    log("Không lưu được settings.json:", err.message);
    return false;
  }
}

/* ==================================================================== */
/* 7. AUTH: đọc / đồng bộ cookie                                        */
/* ==================================================================== */

const authState = { raw: null, fingerprint: "" };

const stripDot = (domain) => String(domain ?? "").replace(/^\./, "");

/** Chuẩn hóa cookie từ nhiều định dạng (J2TEAM Cookies / tough-cookie) về cùng một dạng để so sánh. */
function cookieList(cookie) {
  if (Array.isArray(cookie)) return cookie;
  if (Array.isArray(cookie?.cookies)) return cookie.cookies;
  return [];
}

function fingerprintCookies(list) {
  const parts = list
    .map((c) => `${stripDot(c.domain)}|${c.name ?? c.key}|${c.value}`)
    .sort()
    .join("\n");
  return createHash("sha256").update(parts).digest("hex");
}

/** Cho phép cookie là mảng, đối tượng jar đã serialize, chuỗi JSON hoặc chuỗi header "a=b; c=d". */
function parseCookieInput(cookie) {
  if (typeof cookie !== "string") return Array.isArray(cookie) ? cookie.flat(Infinity) : cookie; // phòng khi lỡ lồng mảng trong mảng
  const trimmed = cookie.trim();
  if (trimmed.startsWith("[") || trimmed.startsWith("{")) return JSON.parse(trimmed);
  return trimmed
    .split(";")
    .map((pair) => pair.trim())
    .filter(Boolean)
    .map((pair) => {
      const i = pair.indexOf("=");
      return {
        domain: ".zalo.me",
        name: pair.slice(0, i),
        value: pair.slice(i + 1),
        path: "/",
        secure: true,
        httpOnly: false,
        hostOnly: false,
        session: true,
        sameSite: "no_restriction",
        storeId: "0",
      };
    });
}

let api = null;

/** Nếu zca-js làm mới cookie trong phiên -> ghi đè auth.json trên repo private. */
async function syncAuth() {
  if (!api || !authState.raw) return;
  try {
    const jar = api.getCookie?.().toJSON?.();
    const fresh = cookieList(jar).map((c) => ({ ...c, name: c.name ?? c.key, key: c.key ?? c.name }));
    if (!fresh.length) return;

    const fingerprint = fingerprintCookies(fresh);
    if (fingerprint === authState.fingerprint) return;

    // Chốt an toàn: không ghi đè bằng bộ cookie thiếu cookie phiên quan trọng
    const oldNames = new Set(cookieList(authState.raw.cookie).map((c) => c.name ?? c.key));
    if (oldNames.has("zpw_sek") && !fresh.some((c) => c.name === "zpw_sek")) return;

    const next = { ...authState.raw, cookie: fresh };
    await storage.writeJson("auth.json", next, "🐶 cập nhật cookie Zalo");
    authState.raw = next;
    authState.fingerprint = fingerprint;
    log("Đã lưu cookie mới lên MEMORY_REPO.");
  } catch (err) {
    log("Không đồng bộ được cookie:", err.message);
  }
}

/* ==================================================================== */
/* 8. GỬI TIN NHẮN                                                      */
/* ==================================================================== */

async function sendText(threadId, text, quoteData) {
  if (quoteData) {
    try {
      return await api.sendMessage({ msg: text, quote: quoteData }, threadId, ThreadType.Group);
    } catch (err) {
      log("Gửi kèm trích dẫn lỗi, thử lại không trích dẫn:", err.message);
    }
  }
  return api.sendMessage({ msg: text }, threadId, ThreadType.Group);
}

async function sendStickerFor(threadId, emotion) {
  const list = stickerMap.get(emotion);
  if (!list?.length) return false;
  const sticker = list[Math.floor(Math.random() * list.length)];
  await api.sendSticker({ id: sticker.id, cateId: sticker.cateId, type: sticker.type }, threadId, ThreadType.Group);
  return true;
}

/* ==================================================================== */
/* 9. XỬ LÝ TIN NHẮN NHÓM                                               */
/* ==================================================================== */

let ownId = "";
let stopping = false;

const inflight = new Set();
const queues = new Map(); // threadId -> { tail: Promise, pending: number }
const seenMessages = new Set();
const seenGroups = new Set();

/** Mỗi nhóm xử lý lần lượt từng tin để lịch sử không bị lộn xộn; các nhóm chạy song song. */
function enqueue(threadId, task) {
  let queue = queues.get(threadId);
  if (!queue) {
    queue = { tail: Promise.resolve(), pending: 0 };
    queues.set(threadId, queue);
  }
  if (queue.pending >= MAX_PENDING_PER_THREAD) {
    log("Hàng đợi của một nhóm đang quá dài, bỏ qua một tin nhắn.");
    return false;
  }
  queue.pending++;
  const job = queue.tail
    .then(async () => {
      if (!stopping) await task();
    })
    .catch((err) => log("Lỗi khi xử lý tin nhắn:", err?.message ?? err))
    .finally(() => {
      queue.pending--;
      inflight.delete(job);
    });
  queue.tail = job;
  inflight.add(job);
  return true;
}

function quoteContext(data) {
  const quoted = data.quote;
  if (!quoted) return "";
  const who = quoted.fromD ? String(quoted.fromD).slice(0, 40) : "ai đó";
  if (typeof quoted.msg === "string" && quoted.msg.trim()) {
    return ` (đang trả lời tin nhắn của ${who}: "${quoted.msg.trim().slice(0, 200)}")`;
  }
  if (readQuotedPhoto(data)) return ` (đang trả lời một bức ảnh của ${who})`;
  return "";
}

async function handleReply(threadId, data, text, { photo = null, quotedPhoto = null } = {}) {
  const thread = await getThread(threadId);
  const userEntry = {
    role: "user",
    name: String(data.dName ?? "").trim().slice(0, 40) || "Thành viên",
    content: `${text.slice(0, MAX_USER_CHARS)}${quoteContext(data)}`,
    ts: Date.now(),
  };

  // Độ trễ "như người thật" chạy song song với lúc chờ AI: không bao giờ gửi sớm hơn 1.5–3s,
  // nhưng cũng không cộng dồn thêm nếu AI vốn đã chậm.
  const humanDelay = sleep(randomBetween(REPLY_DELAY_MS));

  // Ảnh cần xem: ảnh trong chính tin này và/hoặc ảnh cũ được trả lời (quote). Không xem được cái nào (tắt /anh, lỗi tải,
  // không có model xem ảnh) -> AI được dặn nói thật là chưa xem được.
  const images = [];
  if (quotedPhoto) images.push(...(await fetchPhotoForAi(quotedPhoto, quotedPhoto.from, true)));
  if (photo) images.push(...(await fetchPhotoForAi(photo, userEntry.name)));
  const wantsImage = Boolean(photo || quotedPhoto);
  const blindEntry = wantsImage ? { ...userEntry, content: `${userEntry.content} ${NO_IMAGE_NOTE}` } : userEntry; // chỉ dùng cho yêu cầu gửi AI, không lưu vào trí nhớ

  let raw = null;
  try {
    raw = (await askLlm(thread, images.length ? userEntry : blindEntry, { images })).text;
  } catch (err) {
    if (images.length) {
      log("Mọi model xem ảnh đều lỗi, thử lại không kèm ảnh.");
      try {
        raw = (await askLlm(thread, blindEntry)).text;
      } catch (err2) {
        log("Tất cả model đều lỗi, báo \"bị lag\" cho nhóm. Lỗi cuối:", err2.message);
      }
    } else {
      log("Tất cả model đều lỗi, báo \"bị lag\" cho nhóm. Lỗi cuối:", err.message);
    }
  }
  await humanDelay;

  if (raw === null) {
    await sendText(threadId, FALLBACK_REPLY, data).catch((err) => log("Gửi tin báo lỗi thất bại:", err.message));
    return; // không lưu vào trí nhớ
  }

  const { text: rawText, emotion } = extractSticker(raw);
  const reply = tidyForZalo(rawText);
  const stickerAvailable = emotion && stickerMap.has(emotion);
  const finalText = reply || (stickerAvailable ? "" : "Gâu? 🐶");

  if (finalText) {
    try {
      await sendText(threadId, finalText, data);
    } catch (err) {
      log("Gửi tin nhắn thất bại:", err.message);
      return;
    }
  }

  if (stickerAvailable) {
    try {
      if (finalText) await sleep(randomBetween(STICKER_DELAY_MS));
      await sendStickerFor(threadId, emotion);
    } catch (err) {
      log("Gửi sticker thất bại:", err.message);
    }
  }

  addToHistory(
    thread,
    userEntry,
    { role: "assistant", content: finalText || `(Cún gửi sticker ${emotion})`, ts: Date.now() },
  );
  if (thread.persist) dirtyThreads.add(threadId);
}

/* ---------------------------- TỰ TƯƠNG TÁC (không cần gọi tên) ---------------------------- */

const autoState = new Map(); // threadId -> { lastAt, calls: [thời điểm gọi AI], pending }

const getAutoState = (threadId) => {
  let state = autoState.get(threadId);
  if (!state) {
    state = { lastAt: 0, calls: [], pending: false };
    autoState.set(threadId, state);
  }
  return state;
};

/** Ghi tin trò chuyện thường vào lịch sử nhóm để bot hiểu ngữ cảnh (không xếp hàng, không bao giờ làm rớt tin). */
function recordAmbient(threadId, data, text) {
  const entry = {
    role: "user",
    name: String(data.dName ?? "").trim().slice(0, 40) || "Thành viên",
    content: text.slice(0, MAX_AMBIENT_CHARS),
    ts: Date.now(),
  };
  getThread(threadId)
    .then((thread) => {
      addToHistory(thread, entry);
      if (thread.persist) ambientThreads.add(threadId);
    })
    .catch(() => {});
}

/** Quyết định có nên nhờ AI cân nhắc chen vào hay không: nghỉ giữa các lần, trần theo giờ, rồi mới tung xúc xắc. */
function shouldAutoReply(threadId, text, { boost = false } = {}) {
  if (!settings.autoChat || activeProviders().length === 0) return false;
  const state = getAutoState(threadId);
  const now = Date.now();
  if (state.pending) return false;
  if (now - state.lastAt < CONFIG.autoCooldownMs) return false;
  state.calls = state.calls.filter((t) => now - t < 3_600_000);
  if (state.calls.length >= CONFIG.autoMaxPerHour) return false;
  if (fold(text).length < 4) return false; // "ok", "ừ", "hi"... không đáng chen vào
  const chance = boost || /[?？]/.test(text) ? Math.min(1, CONFIG.autoChance * 2) : CONFIG.autoChance; // câu hỏi / ảnh dễ được bình luận hơn
  return Math.random() < chance;
}

async function handleAutoChat(threadId, photo = null) {
  const state = getAutoState(threadId);
  try {
    // Chờ một chút cho cuộc trò chuyện lắng xuống; tin đến trong lúc chờ vẫn được đưa vào ngữ cảnh
    await sleep(randomBetween(AUTO_SETTLE_DELAY_MS));
    if (stopping || !settings.autoChat) return;

    const thread = await getThread(threadId);
    const last = thread.messages[thread.messages.length - 1];
    if (!last || last.role !== "user") return; // em vừa là người nói cuối cùng -> không tự nói tiếp

    state.lastAt = Date.now();

    // Tin ảnh: không xem được ảnh thì thôi, không bình luận mò
    let images = [];
    if (photo) {
      images = await fetchPhotoForAi(photo, photo.from);
      if (!images.length) return;
    }
    state.calls.push(Date.now());

    let raw;
    try {
      raw = (await askLlm(thread, null, { auto: true, images })).text;
    } catch (err) {
      log("Tự tương tác: AI lỗi, bỏ qua lượt này:", err.message); // im lặng, không báo "bị lag" vì không ai hỏi
      return;
    }
    if (SKIP_TAG_RE.test(fold(raw))) return; // AI chọn im lặng

    const { text: rawText, emotion } = extractSticker(raw);
    const reply = tidyForZalo(rawText);
    const stickerAvailable = emotion && stickerMap.has(emotion);
    if (!reply && !stickerAvailable) return;

    if (reply) {
      try {
        await sendText(threadId, reply); // không trích dẫn: giống một thành viên tự nhắn vào nhóm
      } catch (err) {
        log("Tự tương tác: gửi tin thất bại:", err.message);
        return;
      }
    }
    if (stickerAvailable) {
      try {
        if (reply) await sleep(randomBetween(STICKER_DELAY_MS));
        await sendStickerFor(threadId, emotion);
      } catch (err) {
        log("Tự tương tác: gửi sticker thất bại:", err.message);
      }
    }

    addToHistory(thread, { role: "assistant", content: reply || `(Cún gửi sticker ${emotion})`, ts: Date.now() });
    if (thread.persist) dirtyThreads.add(threadId);
  } finally {
    state.pending = false;
  }
}

/* ---------------------------- LỆNH CHAT: /id, /deepseek, /auto ---------------------------- */

const isAdmin = (uid) => [...CONFIG.adminIds].some((id) => idsEqual(id, uid));
const onOff = (value) => (value ? "BẬT" : "TẮT");

async function replyShort(threadId, data, msg) {
  await sleep(randomBetween([800, 1500]));
  await sendText(threadId, msg, data);
}

async function handleWhoAmI(threadId, data) {
  await replyShort(threadId, data, `Gâu! ID Zalo của bạn là: ${data.uidFrom} 🐶\n(Điền ID này vào ADMIN_USER_IDS nếu muốn làm admin của em.)`);
}

function deepseekStatus() {
  if (!CONFIG.deepseekKey) return "DeepSeek: chưa có DEEPSEEK_API_KEY nên em không dùng được.";
  return `DeepSeek: đang ${onOff(settings.deepseek)} (model ${CONFIG.deepseekModels.join(", ")}).${
    settings.deepseek ? "" : CONFIG.openrouterKey ? " Em đang dùng model free của OpenRouter." : ""
  }`;
}

const autoChatStatus = () => `Tự tương tác (nói chuyện không cần gọi tên): đang ${onOff(settings.autoChat)}.`;

function visionStatus() {
  if (!activeProviders().some((p) => p.visionModels.length > 0)) {
    return `Xem ảnh: đang ${onOff(settings.vision)}, nhưng hiện không có model nào xem được ảnh (cần DeepSeek đang bật, hoặc đặt OPENROUTER_VISION_MODEL).`;
  }
  return `Xem ảnh: đang ${onOff(settings.vision)}.`;
}

// Lệnh chat bật/tắt: lệnh -> { key trong settings, hàm mô tả trạng thái }
const TOGGLES = {
  "/deepseek": { key: "deepseek", status: deepseekStatus },
  "/auto": { key: "autoChat", status: autoChatStatus },
  "/anh": { key: "vision", status: visionStatus }, // "/ảnh" sau khi bỏ dấu
  "/vision": { key: "vision", status: visionStatus },
};

async function handleToggle(threadId, data, command, rawArg) {
  const arg = { bat: "on", tat: "off" }[rawArg] ?? rawArg; // chấp nhận cả "/auto bật" / "/auto tắt"
  const { key, status } = TOGGLES[command];
  let msg;

  if (arg !== "on" && arg !== "off") {
    msg = `${status()}\nDùng: ${command} on hoặc ${command} off (chỉ admin; cũng nhận "bật"/"tắt") 🐶`;
  } else if (!isAdmin(data.uidFrom)) {
    msg = CONFIG.adminIds.size
      ? "Chỉ admin mới bật/tắt được cái này nha 🐶"
      : "Em chưa được cấu hình admin (ADMIN_USER_IDS) nên chưa cho ai bật/tắt bằng lệnh. Gõ /id để lấy ID của bạn rồi điền vào nha 🐶";
  } else if (key === "deepseek" && arg === "on" && !CONFIG.deepseekKey) {
    msg = "Em chưa có DEEPSEEK_API_KEY nên chưa bật DeepSeek được 🐶";
  } else if (key === "deepseek" && arg === "off" && !CONFIG.openrouterKey) {
    msg = "Em chưa có OPENROUTER_API_KEY, tắt DeepSeek là em hết AI để dùng luôn nên em chưa tắt đâu nha 🐶";
  } else {
    settings[key] = arg === "on";
    settingsOverrides[key] = settings[key];
    const saved = await saveSettings();
    msg = `${status()}${saved ? "" : "\n(Chưa lưu được lên kho dữ liệu, phiên sau em sẽ quay về cài đặt mặc định.)"} 🐶`;
  }
  await replyShort(threadId, data, msg);
}

async function handleReset(threadId, data) {
  threads.set(threadId, { messages: [], persist: true });
  dirtyThreads.delete(threadId);

  let deleted = true;
  try {
    await storage.deleteFile(chatPath(threadId), "🐶 xóa trí nhớ nhóm");
  } catch (err) {
    deleted = false;
    dirtyThreads.add(threadId); // cuối phiên sẽ ghi đè bằng lịch sử rỗng
    log("Không xóa được file trí nhớ:", err.message);
  }

  await sleep(randomBetween([1000, 1800]));
  const msg = deleted
    ? "Gâu! Em quên sạch mọi chuyện rồi nè, mình làm quen lại từ đầu nha 🐶"
    : "Gâu... em quên hết rồi nhưng chưa xóa được sổ nhớ trên mây, em sẽ dọn nốt sau nha 🐶";
  await sendText(threadId, msg, data);
}

/** Tin ảnh: được gọi (gọi tên trong chú thích / @mention / trả lời bot) thì trả lời; không thì coi như tin trò chuyện thường. */
function onPhoto(threadId, data, rawPhoto) {
  const name = String(data.dName ?? "").trim().slice(0, 40) || "Thành viên";
  const caption = rawPhoto.caption.slice(0, MAX_AMBIENT_CHARS);
  const photo = { ...rawPhoto, from: name };
  const placeholder = caption ? `[gửi một bức ảnh kèm lời nhắn: "${caption}"]` : "[gửi một bức ảnh]"; // chỉ lưu chữ, KHÔNG lưu ảnh / link ảnh

  const byKeyword = Boolean(caption) && hasTriggerKeyword(caption);
  const byMention = Array.isArray(data.mentions) && data.mentions.some((m) => idsEqual(m?.uid, ownId));
  const byReply = Boolean(data.quote) && idsEqual(data.quote.ownerId, ownId);
  if (byKeyword || byMention || byReply) {
    enqueue(threadId, () => handleReply(threadId, data, placeholder, { photo, quotedPhoto: readQuotedPhoto(data) }));
    return;
  }

  if (!settings.autoChat) return;
  recordAmbient(threadId, data, placeholder);
  if (visionReady() && shouldAutoReply(threadId, placeholder, { boost: true })) {
    const state = getAutoState(threadId);
    state.pending = true;
    if (!enqueue(threadId, () => handleAutoChat(threadId, photo))) state.pending = false;
  }
}

function onMessage(message) {
  if (stopping) return;
  if (message?.type !== ThreadType.Group) return; // bot chỉ phục vụ tin nhắn nhóm
  if (message.isSelf === true) return; // tránh tự trả lời chính mình
  const data = message.data ?? {};
  if (idsEqual(data.uidFrom, ownId)) return;

  const threadId = String(message.threadId);

  if (CONFIG.targetGroupIds.size > 0 && !CONFIG.targetGroupIds.has(threadId)) {
    if (CONFIG.logIds && !seenGroups.has(threadId)) {
      seenGroups.add(threadId);
      log(`[LOG_IDS] Tin nhắn từ nhóm KHÔNG nằm trong TARGET_GROUP_IDS: ${threadId}`);
    }
    return;
  }
  if (CONFIG.logIds && !seenGroups.has(threadId)) {
    seenGroups.add(threadId);
    log(`[LOG_IDS] Nhóm đang hoạt động: ${threadId}`);
  }

  // Chống xử lý trùng và tin quá cũ
  const key = `${threadId}:${data.msgId ?? data.cliMsgId ?? data.ts}`;
  if (seenMessages.has(key)) return;
  seenMessages.add(key);
  if (seenMessages.size > 1000) seenMessages.delete(seenMessages.values().next().value);
  const ts = Number(data.ts);
  if (ts > 0 && Date.now() - ts > MAX_MESSAGE_AGE_MS) return;

  // Có người gửi sticker vào nhóm -> in id để chủ bot thêm vào stickers.json
  const incomingSticker = readIncomingSticker(data);
  if (incomingSticker) {
    if (CONFIG.logIds) {
      log(
        `[LOG_IDS] Sticker nhận được: stickerId=${incomingSticker.id} cateId=${incomingSticker.cateId} type=${incomingSticker.type ?? "?"}`,
        `-> {"id": ${incomingSticker.id}, "cateId": ${incomingSticker.cateId}, "type": ${incomingSticker.type ?? 7}}`,
      );
    }
    return;
  }

  // Tin ảnh
  const photo = readIncomingPhoto(data);
  if (photo) {
    onPhoto(threadId, data, photo);
    return;
  }

  const text = typeof data.content === "string" ? data.content.trim() : "";
  if (!text) return;

  // Các lệnh (không cần gọi tên bot): /reset, /xoa, /id, /deepseek, /auto
  const [firstWord = "", secondWord = ""] = text.split(/\s+/);
  const command = fold(firstWord);
  if (RESET_COMMANDS.has(command)) {
    enqueue(threadId, () => handleReset(threadId, data));
    return;
  }
  if (command === "/id") {
    enqueue(threadId, () => handleWhoAmI(threadId, data));
    return;
  }
  if (Object.hasOwn(TOGGLES, command)) {
    enqueue(threadId, () => handleToggle(threadId, data, command, fold(secondWord)));
    return;
  }

  const byKeyword = hasTriggerKeyword(text);
  const byMention = Array.isArray(data.mentions) && data.mentions.some((m) => idsEqual(m?.uid, ownId));
  const byReply = Boolean(data.quote) && idsEqual(data.quote.ownerId, ownId);
  if (byKeyword || byMention || byReply) {
    // Nếu đang trả lời (quote) một bức ảnh cũ -> cho bot xem ảnh đó
    const quotedPhoto = readQuotedPhoto(data);
    enqueue(threadId, () => handleReply(threadId, data, text, { quotedPhoto }));
    return;
  }

  // Tin trò chuyện thường (không gọi bot): đọc để hiểu ngữ cảnh và thỉnh thoảng tự chen vào
  if (!settings.autoChat) return;
  recordAmbient(threadId, data, text);
  if (shouldAutoReply(threadId, text)) {
    const state = getAutoState(threadId);
    state.pending = true;
    if (!enqueue(threadId, () => handleAutoChat(threadId))) state.pending = false;
  }
}

/* ==================================================================== */
/* 10. VÒNG ĐỜI PHIÊN CHẠY                                              */
/* ==================================================================== */

/** Lưu trí nhớ + cookie. Các lần lưu được xếp hàng nên không bao giờ chạy chồng nhau. */
let saveChain = Promise.resolve();
function saveAll({ final = false } = {}) {
  saveChain = saveChain
    .then(async () => {
      await persistAll({ final });
      await syncAuth();
    })
    .catch((err) => log("Lỗi khi lưu dữ liệu:", err.message));
  return saveChain;
}

// Mã thoát (workflow dựa vào đây để quyết định có tự nối phiên kế tiếp không):
//   0 = hết giờ bình thường -> nối phiên ngay;  2 = dừng sớm vì sự cố tạm thời -> nối phiên sau vài phút;
//   1 = lỗi cấu hình / lỗi nghiêm trọng -> KHÔNG tự nối (tránh lặp vô hạn), cron sẽ thử lại.
async function shutdown(reason, exitCode = 0) {
  if (stopping) return;
  stopping = true;
  log(`Kết thúc phiên (${reason}), đang lưu dữ liệu...`);

  try {
    api?.listener.stop();
  } catch (err) {
    log("Lỗi khi dừng listener:", err.message);
  }

  // Cho các tin đang xử lý một khoảng thời gian ngắn để kịp trả lời
  await Promise.race([Promise.allSettled([...inflight]), sleep(SHUTDOWN_GRACE_MS)]);

  if (storage) await saveAll({ final: true });

  log("Xong. Tạm biệt!");
  process.exit(exitCode);
}

function fatal(message) {
  console.error(`[cún] LỖI: ${message}`);
  process.exit(1);
}

async function main() {
  const missing = [
    ["MEMORY_REPO", CONFIG.memoryRepo],
    ["PAT_TOKEN", CONFIG.patToken],
  ]
    .filter(([, value]) => !value)
    .map(([name]) => name);
  if (missing.length) fatal(`Thiếu biến môi trường: ${missing.join(", ")}`);
  if (!CONFIG.openrouterKey && !CONFIG.deepseekKey) {
    fatal("Cần ít nhất một API key AI: DEEPSEEK_API_KEY hoặc OPENROUTER_API_KEY.");
  }

  try {
    storage = new GitHubStorage({ repo: CONFIG.memoryRepo, token: CONFIG.patToken });
  } catch (err) {
    fatal(err.message);
  }

  // Hết giờ là phải dừng, kể cả khi đăng nhập bị treo
  const remainingMs = Math.max(5_000, RUN_DURATION_SECONDS * 1000 - (Date.now() - startedAt));
  setTimeout(() => {
    if (!api) fatal("Quá thời gian mà vẫn chưa đăng nhập được Zalo.");
    shutdown("hết giờ");
  }, remainingMs);

  await loadSettings();
  if (activeProviders().length === 0) {
    log("CẢNH BÁO: hiện không có nhà cung cấp AI nào đang bật (DeepSeek đang tắt và chưa có OPENROUTER_API_KEY).");
  }

  stickerMap = await loadStickers();
  systemPrompt = buildSystemPrompt();

  // --- Đọc auth.json từ repo private ---
  let authFile;
  try {
    authFile = await storage.readJson("auth.json");
  } catch (err) {
    fatal(`Không đọc được auth.json: ${err.message}`);
  }
  if (!authFile) {
    // GitHub trả 404 cho cả "thiếu file" lẫn "token không có quyền" -> kiểm tra để báo đúng nguyên nhân
    let hint = "";
    try {
      hint = await storage.diagnose("auth.json");
    } catch (err) {
      hint = `(không chẩn đoán được thêm: ${err.message})`;
    }
    fatal(`Không đọc được auth.json từ MEMORY_REPO (GitHub trả 404).\n[cún] NGUYÊN NHÂN: ${hint}`);
  }

  // --- Kiểm tra cấu trúc auth.json (chỉ báo tên trường, không bao giờ in giá trị) ---
  const authData = authFile.data;
  if (!authData || typeof authData !== "object" || Array.isArray(authData)) {
    fatal(
      'auth.json phải là MỘT ĐỐI TƯỢNG dạng {"cookie": [...], "imei": "...", "userAgent": "..."}' +
        (Array.isArray(authData) ? ' — hiện file chỉ là một mảng. Hãy đặt mảng cookie vào trường "cookie".' : "."),
    );
  }
  const missingFields = ["cookie", "imei", "userAgent"].filter((key) => {
    const value = authData[key];
    if (Array.isArray(value)) return value.length === 0;
    return typeof value === "string" ? !value.trim() : !value;
  });
  if (missingFields.length) fatal(`auth.json thiếu hoặc để trống trường: ${missingFields.join(", ")}.`);
  if (typeof authData.imei !== "string" || typeof authData.userAgent !== "string") {
    fatal('Trường "imei" và "userAgent" trong auth.json phải là chuỗi (đặt trong dấu nháy kép).');
  }

  let cookie;
  try {
    cookie = parseCookieInput(authData.cookie);
  } catch {
    fatal('Trường "cookie" trong auth.json không hợp lệ (chuỗi bắt đầu bằng [ hoặc { nhưng không phải JSON).');
  }
  if (cookieList(cookie).length === 0) {
    fatal('Trường "cookie" trong auth.json không chứa cookie nào: phải là mảng cookie (export từ J2TEAM Cookies).');
  }
  const { imei, userAgent } = authData;
  webUserAgent = userAgent;
  if (
    /^x{6,}[-x]*$/i.test(imei.trim()) ||
    /DAN_GIA_TRI/i.test(imei) ||
    cookieList(cookie).some((c) => /DAN_GIA_TRI/i.test(String(c?.value)))
  ) {
    fatal("auth.json vẫn còn giá trị mẫu lấy từ README (xxxx... / DAN_GIA_TRI...). Hãy thay bằng cookie và imei thật của bạn.");
  }

  authState.raw = { ...authFile.data, cookie };
  authState.fingerprint = fingerprintCookies(cookieList(cookie));
  maskInLogs(imei);
  for (const c of cookieList(cookie)) maskInLogs(c?.value);

  // --- Đăng nhập Zalo bằng zca-js ---
  const zalo = new Zalo({ selfListen: false, checkUpdate: false, logging: false });
  try {
    api = await zalo.login({ cookie, imei, userAgent });
  } catch (err) {
    fatal(`Đăng nhập Zalo thất bại (cookie có thể đã hết hạn, hãy tạo lại auth.json): ${err.message}`);
  }
  ownId = String(api.getOwnId());
  log("Đăng nhập Zalo thành công.");
  await syncAuth(); // nếu lúc đăng nhập zca-js đã làm mới cookie thì lưu ngay

  // --- Lắng nghe sự kiện ---
  let listenerUp = true;
  let watchdog = null;
  const markUp = () => {
    listenerUp = true;
    clearTimeout(watchdog);
    watchdog = null;
  };
  const markDown = () => {
    listenerUp = false;
    if (watchdog || stopping) return;
    // Mất kết nối kéo dài (zca-js không tự nối lại được) -> thoát sạch, phiên workflow kế tiếp sẽ đăng nhập lại
    watchdog = setTimeout(() => {
      watchdog = null;
      if (!listenerUp && !stopping) shutdown("mất kết nối Zalo kéo dài", 2);
    }, RECONNECT_GRACE_MS);
  };

  api.listener.on("message", (message) => {
    markUp();
    try {
      onMessage(message);
    } catch (err) {
      log("Lỗi khi nhận tin nhắn:", err.message);
    }
  });
  api.listener.on("connected", () => {
    markUp();
    log("Listener đã kết nối.");
  });
  api.listener.on("disconnected", (code) => {
    log(`Listener mất kết nối (mã ${code}), đang chờ nối lại...`);
    markDown();
  });
  api.listener.on("error", (err) => log("Lỗi listener:", err?.message ?? err));
  api.listener.on("closed", (code) => {
    log(`Listener đã đóng (mã ${code}).`);
    markDown();
    if (code === 3000) {
      // Tài khoản vừa đăng nhập ở nơi khác (vd mở Zalo Web) -> dừng phiên để không "giành" kết nối
      shutdown("tài khoản đăng nhập ở nơi khác", 2);
    }
  });
  api.listener.start({ retryOnClose: true });

  setInterval(() => saveAll(), AUTOSAVE_INTERVAL_MS); // phiên dài: lưu trí nhớ + cookie định kỳ

  const left = Math.round((startedAt + RUN_DURATION_SECONDS * 1000 - Date.now()) / 1000);
  log(`Bắt đầu lắng nghe, phiên sẽ kết thúc sau ~${left}s.`);
  log(
    `AI (thử lần lượt): ${
      activeProviders()
        .map((p) => `${p.label} [${p.models.join(" -> ")}]`)
        .join(" => ") || "(không có)"
    }`,
  );
  log(
    `Bot chỉ phản hồi khi: ${keywordTriggerOff ? "" : "được gọi bằng từ khóa, "}được @mention, hoặc được reply${
      settings.autoChat ? " (NGOÀI RA tự tương tác đang BẬT: bot đọc cả tin không nhắm tới nó)" : "; tin không nhắm tới bot bị bỏ qua hoàn toàn"
    }.`,
  );
  log(
    `DeepSeek: ${CONFIG.deepseekKey ? onOff(settings.deepseek) : "chưa có key"} | Tự tương tác: ${onOff(settings.autoChat)} | Xem ảnh: ${
      visionReady() ? "BẬT" : settings.vision ? "BẬT nhưng chưa có model xem ảnh" : "TẮT"
    }`,
  );
}

process.on("SIGINT", () => shutdown("bị hủy (SIGINT)"));
process.on("SIGTERM", () => shutdown("bị hủy (SIGTERM)"));
process.on("unhandledRejection", (err) => log("Lỗi chưa được xử lý:", err?.message ?? err));
process.on("uncaughtException", (err) => {
  log("Lỗi nghiêm trọng:", err?.message ?? err);
  shutdown("lỗi nghiêm trọng", 1);
});

main().catch((err) => fatal(err?.message ?? String(err)));
