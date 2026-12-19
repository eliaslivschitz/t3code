export interface SrtEntry {
  readonly id: string;
  readonly startTime: string;
  readonly endTime: string;
  readonly text: string;
}

/** "HH:MM:SS,mmm" → seconds. */
export function srtTimeToSeconds(timeStr: string): number {
  const parts = (timeStr || "").trim().split(":");
  if (parts.length < 3) return 0;
  const hours = parseInt(parts[0] ?? "0", 10) || 0;
  const minutes = parseInt(parts[1] ?? "0", 10) || 0;
  const secParts = (parts[2] ?? "0").replace(".", ",").split(",");
  const seconds = parseInt(secParts[0] ?? "0", 10) || 0;
  const ms = parseInt((secParts[1] ?? "0").padEnd(3, "0"), 10) || 0;
  return hours * 3600 + minutes * 60 + seconds + ms / 1000;
}

export function parseSrt(content: string): SrtEntry[] {
  const entries: SrtEntry[] = [];
  const blocks = content.replace(/\r/g, "").split(/\n\n+/);
  for (const block of blocks) {
    const lines = block.split("\n").filter((line) => line.trim().length > 0);
    if (lines.length < 2) continue;
    let idx = 0;
    let id = "";
    if (/^\d+$/.test((lines[0] ?? "").trim())) {
      id = (lines[0] ?? "").trim();
      idx = 1;
    }
    const timeMatch = (lines[idx] ?? "").match(
      /(\d{1,2}:\d{2}:\d{2}[,.]\d{1,3})\s*-->\s*(\d{1,2}:\d{2}:\d{2}[,.]\d{1,3})/,
    );
    if (!timeMatch?.[1] || !timeMatch[2]) continue;
    entries.push({
      id,
      startTime: timeMatch[1],
      endTime: timeMatch[2],
      text: lines
        .slice(idx + 1)
        .join("\n")
        .trim(),
    });
  }
  return entries;
}

export function secToSrt(sec: number): string {
  const ms = Math.max(0, Math.round(sec * 1000));
  const pad = (value: number, length = 2) => String(value).padStart(length, "0");
  return `${pad(Math.floor(ms / 3600000))}:${pad(Math.floor((ms % 3600000) / 60000))}:${pad(Math.floor((ms % 60000) / 1000))},${pad(ms % 1000, 3)}`;
}
