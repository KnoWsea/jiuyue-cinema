/**
 * 将常见 .srt 字幕转为浏览器 <track> 可直接加载的 WebVTT Blob URL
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
