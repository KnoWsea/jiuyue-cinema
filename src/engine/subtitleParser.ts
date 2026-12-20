/**
 * 字幕解析引擎：支持 .srt / .vtt / .ass 外挂字幕解析为结构化时间轴，
 * 用于在手机、投影仪 TV 和 Windows 桌面端渲染统一的高清样式三自定义字幕层，
 * 并支持小 / 中 / 大三档字号实时调节。
 */

export interface SubtitleCue {
  start: number;
  end: number;
  text: string;
}

function parseTimestamp(raw: string): number {
  const s = raw.trim().replace(',', '.');
  const parts = s.split(':');
  if (parts.length === 3) {
    const h = parseFloat(parts[0]) || 0;
    const m = parseFloat(parts[1]) || 0;
    const sec = parseFloat(parts[2]) || 0;
    return h * 3600 + m * 60 + sec;
  }
  if (parts.length === 2) {
    const m = parseFloat(parts[0]) || 0;
    const sec = parseFloat(parts[1]) || 0;
    return m * 60 + sec;
  }
  return parseFloat(s) || 0;
}

function cleanCueText(raw: string): string {
  return raw
    .replace(/\{\\[^}]*\}/g, '') // ASS 样式标签 {\an8} {\pos(...)} 等
    .replace(/\\N|\\n/g, '\n')
    .replace(/\\h/g, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/?(?:i|b|u|s|font|c|ruby|rt|span)[^>]*>/gi, '')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .join('\n')
    .trim();
}

function parseAssSubtitles(text: string): SubtitleCue[] {
  const cues: SubtitleCue[] = [];
  const lines = text.split('\n');
  let startIdx = 1;
  let endIdx = 2;
  let textIdx = 9;
  let inEvents = false;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    if (/^\[Events\]$/i.test(line)) {
      inEvents = true;
      continue;
    }
    if (line.startsWith('[') && line.endsWith(']')) {
      inEvents = false;
      continue;
    }
    if (inEvents && /^Format\s*:/i.test(line)) {
      const cols = line
        .replace(/^Format\s*:/i, '')
        .split(',')
        .map((c) => c.trim().toLowerCase());
      const si = cols.indexOf('start');
      const ei = cols.indexOf('end');
      const ti = cols.indexOf('text');
      if (si >= 0) startIdx = si;
      if (ei >= 0) endIdx = ei;
      if (ti >= 0) textIdx = ti;
      continue;
    }
    if (/^Dialogue\s*:/i.test(line)) {
      const body = line.replace(/^Dialogue\s*:/i, '').trim();
      const parts: string[] = [];
      let cur = 0;
      for (let i = 0; i < textIdx; i++) {
        const comma = body.indexOf(',', cur);
        if (comma < 0) break;
        parts.push(body.slice(cur, comma));
        cur = comma + 1;
      }
      parts.push(body.slice(cur));
      if (parts.length > textIdx) {
        const start = parseTimestamp(parts[startIdx]);
        const end = parseTimestamp(parts[endIdx]);
        const cleaned = cleanCueText(parts[textIdx]);
        if (cleaned && end > start) {
          cues.push({ start, end, text: cleaned });
        }
      }
    }
  }
  return cues.sort((a, b) => a.start - b.start || a.end - b.end);
}

/**
 * 将 .srt / .vtt / .ass 字幕正文解析为按开始时间排序的 SubtitleCue 数组
 */
export function parseSubtitleCues(rawText: string): SubtitleCue[] {
  const normalized = (rawText || '').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  if (!normalized.trim()) return [];

  if (/^\[Script Info\]/im.test(normalized) || /^Dialogue\s*:/im.test(normalized)) {
    return parseAssSubtitles(normalized);
  }

  const cues: SubtitleCue[] = [];
  const blocks = normalized.split(/\n{2,}/);
  const timeLineRe =
    /(\d{1,2}:\d{2}(?::\d{2})?[.,]\d{1,3})\s*-->\s*(\d{1,2}:\d{2}(?::\d{2})?[.,]\d{1,3})/;

  for (const block of blocks) {
    const lines = block
      .split('\n')
      .map((l) => l.trimEnd())
      .filter((l) => l.trim().length > 0);
    if (!lines.length) continue;
    const tIdx = lines.findIndex((l) => timeLineRe.test(l));
    if (tIdx < 0) continue;
    const m = lines[tIdx].match(timeLineRe);
    if (!m) continue;
    const start = parseTimestamp(m[1]);
    const end = parseTimestamp(m[2]);
    const body = cleanCueText(lines.slice(tIdx + 1).join('\n'));
    if (body && end > start) {
      cues.push({ start, end, text: body });
    }
  }

  return cues.sort((a, b) => a.start - b.start || a.end - b.end);
}

/**
 * 查找指定播放秒数命中的所有活跃字幕文本（按时间去重拼接）
 */
export function findActiveSubtitleText(cues: SubtitleCue[], timeSec: number): string {
  if (!cues.length || !Number.isFinite(timeSec) || timeSec < 0) return '';

  // 二分定位最后一个 start <= timeSec 的索引，再向前扫少量重叠条目
  let lo = 0;
  let hi = cues.length - 1;
  let rightMost = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (cues[mid].start <= timeSec) {
      rightMost = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  if (rightMost < 0) return '';

  const matched: string[] = [];
  // 字幕单条很少超过 25 秒，向前最多回溯 12 条即可覆盖重叠双语/注释字幕
  const floor = Math.max(0, rightMost - 12);
  for (let i = floor; i <= rightMost; i++) {
    const c = cues[i];
    if (c.start <= timeSec && timeSec <= c.end) {
      if (!matched.includes(c.text)) {
        matched.push(c.text);
      }
    }
  }
  return matched.join('\n');
}

/**
 * 将已解析的 SubtitleCue[] 标准化导出为 UTF-8 标准 .srt 文本（供 DLNA 投屏推送外挂字幕使用，
 * 自动将 .ass / .vtt / 含样式标签的字幕统一转为电视兼容性最高的纯 SRT 格式）
 */
export function cuesToSrt(cues: SubtitleCue[]): string {
  const fmt = (sec: number): string => {
    const safe = Math.max(0, Number.isFinite(sec) ? sec : 0);
    const totalMs = Math.round(safe * 1000);
    const ms = totalMs % 1000;
    const totalS = Math.floor(totalMs / 1000);
    const s = totalS % 60;
    const totalM = Math.floor(totalS / 60);
    const m = totalM % 60;
    const h = Math.floor(totalM / 60);
    const pad2 = (n: number) => String(n).padStart(2, '0');
    const pad3 = (n: number) => String(n).padStart(3, '0');
    return `${pad2(h)}:${pad2(m)}:${pad2(s)},${pad3(ms)}`;
  };
  const blocks: string[] = [];
  for (let i = 0; i < cues.length; i++) {
    const c = cues[i];
    if (!c.text) continue;
    blocks.push(`${blocks.length + 1}\r\n${fmt(c.start)} --> ${fmt(c.end)}\r\n${c.text.replace(/\n/g, '\r\n')}`);
  }
  return blocks.join('\r\n\r\n') + (blocks.length ? '\r\n' : '');
}

/**
 * 兼容保留：将 .srt 转为 WebVTT Blob URL
 */
export function srtToVttBlobUrl(srtText: string): string {
  const normalized = srtText.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const vttBody = normalized.replace(
    /(\d{2}:\d{2}:\d{2}),(\d{3})\s*-->\s*(\d{2}:\d{2}:\d{2}),(\d{3})/g,
    '$1.$2 --> $3.$4'
  );
  const vtt = vttBody.trim().startsWith('WEBVTT') ? vttBody : `WEBVTT\n\n${vttBody}`;
  const blob = new Blob([vtt], { type: 'text/vtt;charset=utf-8' });
  return URL.createObjectURL(blob);
}
