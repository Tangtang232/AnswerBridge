const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');

const TIME_ZONE = 'Asia/Shanghai';
const MAX_DAY_BYTES = 64 * 1024 * 1024;
const dayFormat = new Intl.DateTimeFormat('sv-SE', { timeZone: TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' });
const clockFormat = new Intl.DateTimeFormat('en-GB', { timeZone: TIME_ZONE, hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
const validTime = value => Number.isSafeInteger(value) && value > 0 && value <= 8640000000000000;
function dateKey(timestamp) {
  if (!validTime(timestamp)) throw Error('答题记录时间无效');
  return dayFormat.format(new Date(timestamp));
}
function validDate(date) {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw Error('记录日期无效');
  const value = new Date(date + 'T00:00:00Z');
  if (!Number.isFinite(value.getTime()) || value.toISOString().slice(0, 10) !== date) throw Error('记录日期无效');
  return date;
}
function cleanEntry(entry) {
  if (!entry || typeof entry.id !== 'string' || !entry.id || entry.id.length > 200) throw Error('答题记录编号无效');
  const result = { id: entry.id, source: String(entry.source || '文字').slice(0, 32), status: String(entry.status || 'interrupted').slice(0, 32),
    question: String(entry.question || '').slice(0, 10000), answer: String(entry.answer || '').slice(0, 100000), error: String(entry.error || '').slice(0, 1000),
    createdAt: entry.createdAt, updatedAt: entry.updatedAt, completedAt: validTime(entry.completedAt) ? entry.completedAt : null };
  dateKey(result.createdAt);
  if (!validTime(result.updatedAt)) throw Error('答题记录更新时间无效');
  for (const key of ['provider', 'model', 'conversationId']) if (typeof entry[key] === 'string') result[key] = entry[key].slice(0, 250);
  if (Number.isFinite(entry.firstTextMs) && entry.firstTextMs >= 0) result.firstTextMs = entry.firstTextMs;
  result.imageCount = Number.isInteger(entry.imageCount) && entry.imageCount >= 0 ? Math.min(entry.imageCount, 6) : 0;
  return result;
}
function decodeImage(value) {
  if (typeof value !== 'string' || value.length > 8_000_000) throw Error('记录截图过大或格式无效');
  const match = /^data:image\/(png|jpeg);base64,([A-Za-z0-9+/]+=*)$/.exec(value);
  if (!match) throw Error('记录截图格式无效');
  const bytes = Buffer.from(match[2], 'base64');
  const valid = match[1] === 'png' ? bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
    : bytes.length >= 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
  if (!valid) throw Error('记录截图不是有效的PNG或JPEG文件');
  return { bytes, mimeType: 'image/' + match[1], extension: match[1] === 'png' ? 'png' : 'jpg' };
}

class AnswerRecordStore {
  constructor(directory, { onError = () => {}, onSaved = () => {}, flushDelayMs = 500, now = Date.now } = {}) {
    this.directory = path.resolve(directory); this.onError = onError; this.onSaved = onSaved;
    this.flushDelayMs = flushDelayMs; this.now = now;
    this.cache = new Map(); this.pending = new Map(); this.pendingImages = new Map(); this.latest = new Map(); this.corrupt = new Set();
    this.tail = Promise.resolve(); this.timer = null; this.lastError = '';
  }
  async initialize() { await fs.mkdir(this.directory, { recursive: true }); }
  async readDocument(file, date) {
    const info = await fs.stat(file);
    if (info.size > MAX_DAY_BYTES) throw Error('当日答题记录文件超过64MB，未覆盖原文件');
    const doc = JSON.parse(await fs.readFile(file, 'utf8'));
    if (doc.schemaVersion !== 1 || doc.date !== date || !Array.isArray(doc.records)) throw Error('答题记录文件结构无效');
    const records = new Map();
    for (const value of doc.records) {
      const entry = cleanEntry(value);
      if (dateKey(entry.createdAt) !== date || records.has(entry.id)) throw Error('答题记录日期或编号不一致');
      entry.images = Array.isArray(value.images) ? value.images.map(image => {
        if (!image || typeof image.file !== 'string' || !image.file.startsWith(date + '/') || !/^[\d-]+\/[a-zA-Z0-9._-]+\.(png|jpg)$/.test(image.file) || !['image/png', 'image/jpeg'].includes(image.mimeType)) throw Error('记录截图路径无效');
        return { file: image.file, mimeType: image.mimeType, byteLength: image.byteLength };
      }) : [];
      records.set(entry.id, entry);
    }
    return records;
  }
  async day(date) {
    validDate(date);
    if (this.cache.has(date)) return this.cache.get(date);
    const file = path.join(this.directory, date + '.json');
    let records;
    try { records = await this.readDocument(file, date); }
    catch (error) {
      if (error.code === 'ENOENT') records = new Map();
      else {
        try { records = await this.readDocument(file + '.bak', date); }
        catch { throw Error(`${date} 的答题记录读取失败，原文件已保留：${error.message}`); }
        this.corrupt.add(date);
        this.onError(Error(`${date} 的记录已从备份读取，原文件将在恢复写入前另存。`));
      }
    }
    this.cache.set(date, records); return records;
  }
  upsert(entry, images) {
    const safe = cleanEntry(entry);
    this.latest.set(safe.id, safe);
    this.pending.set(safe.id, safe);
    if (images?.length) {
      if (!Array.isArray(images) || images.length > 6 || images.reduce((n, value) => n + String(value).length, 0) > 24_000_000) throw Error('答题记录截图数量或总大小超限');
      this.pendingImages.set(safe.id, images.slice());
    }
    if (!this.timer) {
      this.timer = setTimeout(() => { this.timer = null; void this.flush().catch(() => {}); }, this.flushDelayMs);
      this.timer.unref?.();
    }
  }
  async writeImages(entry, images) {
    const date = dateKey(entry.createdAt), stamp = clockFormat.format(new Date(entry.createdAt)).replaceAll(':', '-');
    const id = createHash('sha256').update(entry.id).digest('hex').slice(0, 16);
    const folder = path.join(this.directory, date);
    await fs.mkdir(folder, { recursive: true });
    const saved = [];
    for (const [index, value] of images.entries()) {
      const image = decodeImage(value), hash = createHash('sha256').update(image.bytes).digest('hex').slice(0, 12);
      const file = `${date}/${stamp}_${id}_${index + 1}_${hash}.${image.extension}`;
      const target = path.join(this.directory, file);
      let exists = false;
      try {
        const previous = await fs.readFile(target);
        exists = previous.length === image.bytes.length && createHash('sha256').update(previous).digest('hex').slice(0, 12) === hash;
      } catch (error) { if (error.code !== 'ENOENT') throw error; }
      if (!exists) {
        await fs.writeFile(target + '.tmp', image.bytes, { mode: 0o600 });
        await fs.rename(target + '.tmp', target);
      }
      saved.push({ file, mimeType: image.mimeType, byteLength: image.bytes.length });
    }
    return saved;
  }
  async writeDay(date, records) {
    const file = path.join(this.directory, date + '.json');
    const body = JSON.stringify({ schemaVersion: 1, date, timeZone: TIME_ZONE, records: [...records.values()].sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id)) }, null, 2);
    if (Buffer.byteLength(body) > MAX_DAY_BYTES) throw Error('当日答题记录超过64MB，未删除旧记录，请整理后重试');
    await fs.writeFile(file + '.tmp', body, { mode: 0o600 });
    if (this.corrupt.has(date)) {
      await fs.copyFile(file, file + '.corrupt-' + this.now());
    } else {
      await fs.copyFile(file, file + '.bak.tmp').then(() => fs.rename(file + '.bak.tmp', file + '.bak')).catch(error => { if (error.code !== 'ENOENT') throw error; });
    }
    await fs.rename(file + '.tmp', file);
    this.corrupt.delete(date);
    this.onSaved({ date });
  }
  flush() {
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    if (!this.pending.size) return this.tail;
    const batch = [...this.pending.values()], media = new Map();
    this.pending.clear();
    for (const entry of batch) if (this.pendingImages.has(entry.id)) media.set(entry.id, this.pendingImages.get(entry.id));
    const operation = this.tail.catch(() => {}).then(async () => {
      const days = new Map();
      for (const entry of batch) {
        const date = dateKey(entry.createdAt), records = await this.day(date), old = records.get(entry.id);
        const images = media.has(entry.id) ? await this.writeImages(entry, media.get(entry.id)) : old?.images || [];
        records.set(entry.id, { ...entry, images }); days.set(date, records);
      }
      for (const [date, records] of days) await this.writeDay(date, records);
      for (const [id, images] of media) if (this.pendingImages.get(id) === images) this.pendingImages.delete(id);
      this.lastError = '';
    }).catch(error => {
      for (const entry of batch) {
        if (this.latest.get(entry.id) === entry && !this.pending.has(entry.id)) this.pending.set(entry.id, entry);
        if (media.has(entry.id) && !this.pendingImages.has(entry.id)) this.pendingImages.set(entry.id, media.get(entry.id));
      }
      this.lastError = error.message; this.onError(Error('答题记录尚未保存：' + error.message)); throw error;
    });
    this.tail = operation;
    return operation;
  }
  async listDays() {
    await this.flush();
    const files = await fs.readdir(this.directory), days = [];
    for (const name of files.filter(name => /^\d{4}-\d{2}-\d{2}\.json$/.test(name)).sort().reverse()) {
      const date = name.slice(0, 10);
      days.push({ date, count: (await this.day(date)).size });
    }
    return { directory: this.directory, timeZone: TIME_ZONE, days, error: this.lastError };
  }
  async list({ date, query = '', offset = 0, limit = 50 } = {}) {
    validDate(date);
    if (typeof query !== 'string' || query.length > 200 || !Number.isInteger(offset) || offset < 0 || !Number.isInteger(limit) || limit < 1 || limit > 100) throw Error('答题记录查询参数无效');
    await this.flush();
    const term = query.trim().toLocaleLowerCase();
    const records = [...(await this.day(date)).values()].filter(entry => !term || (entry.question + '\n' + entry.answer).toLocaleLowerCase().includes(term))
      .sort((a, b) => b.createdAt - a.createdAt || b.id.localeCompare(a.id));
    return { date, total: records.length, offset, entries: records.slice(offset, offset + limit) };
  }
  async recent(limit = 100) {
    const { days } = await this.listDays(), entries = [];
    for (const { date } of days) {
      entries.push(...[...(await this.day(date)).values()].sort((a, b) => b.createdAt - a.createdAt));
      if (entries.length >= limit) break;
    }
    return entries.slice(0, limit).sort((a, b) => a.createdAt - b.createdAt);
  }
  async page({ before = null, limit = 50 } = {}) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 100 || (before !== null &&
      (!before || !validTime(before.createdAt) || typeof before.id !== 'string' || before.id.length > 200))) throw Error('会话记录分页参数无效');
    const { days } = await this.listDays(), entries = [];
    for (const { date } of days) {
      const records = [...(await this.day(date)).values()].sort((a, b) => b.createdAt - a.createdAt || b.id.localeCompare(a.id));
      for (const entry of records) {
        if (before && (entry.createdAt > before.createdAt || (entry.createdAt === before.createdAt && entry.id.localeCompare(before.id) >= 0))) continue;
        entries.push(entry); if (entries.length > limit) break;
      }
      if (entries.length > limit) break;
    }
    const selected = entries.slice(0, limit), last = selected.at(-1);
    return { directory: this.directory, total: days.reduce((sum, day) => sum + day.count, 0), entries: selected,
      next: last ? { id: last.id, createdAt: last.createdAt } : null, hasMore: entries.length > limit };
  }
  async image({ date, id, index } = {}) {
    validDate(date);
    if (typeof id !== 'string' || !Number.isInteger(index) || index < 0 || index > 5) throw Error('记录截图参数无效');
    await this.flush();
    const entry = (await this.day(date)).get(id), image = entry?.images?.[index];
    if (!image) throw Error('记录截图不存在');
    const file = await fs.realpath(path.join(this.directory, image.file)), root = await fs.realpath(this.directory);
    if (!file.startsWith(root + path.sep)) throw Error('记录截图路径超出记录目录');
    const stat = await fs.stat(file); if (stat.size > 6_000_000) throw Error('记录截图过大');
    const bytes = await fs.readFile(file);
    return { dataUrl: `data:${image.mimeType};base64,${bytes.toString('base64')}`, byteLength: bytes.length };
  }
  async close() { await this.flush(); }
}

module.exports = { AnswerRecordStore, dateKey, TIME_ZONE };
