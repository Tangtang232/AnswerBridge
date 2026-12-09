const sources = { '截图': 'screenshot', '文字': 'text', '语音': 'voice', '实时语音': 'voice' };
const dayFormatter = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' });
const EMPTY_IMAGES = Object.freeze([]);
export const recordDate = timestamp => dayFormatter.format(new Date(timestamp));

export function mergeSessionRecords(records, tasks, localImages = {}) {
  const merged = new Map();
  for (const record of records) {
    const id = record.id.startsWith('task:') ? record.id.slice(5) : record.id;
    merged.set(id, { ...record, id, recordId: record.id, recordDate: recordDate(record.createdAt),
      source: sources[record.source] || record.source, sourceName: record.source,
      imageRefs: record.images || [] });
  }
  for (const task of tasks) merged.set(task.id, { ...merged.get(task.id), ...task });
  return [...merged.values()].map(entry => ({ ...entry, localImages: localImages[entry.id] || EMPTY_IMAGES }))
    .sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
}
