export interface SseFrame {
  event: string;
  data: any;
}

/** Reads an SSE response frame by frame. */
export function sseReader(res: Response) {
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const frames: SseFrame[] = [];
  let comments = 0;
  async function pump(): Promise<boolean> {
    const { value, done } = await reader.read();
    if (done) return false;
    buffer += decoder.decode(value, { stream: true });
    let idx;
    while ((idx = buffer.indexOf('\n\n')) >= 0) {
      const raw = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 2);
      if (raw.startsWith(':')) {
        comments++;
        continue;
      }
      let event = 'message';
      const data: string[] = [];
      for (const line of raw.split('\n')) {
        if (line.startsWith('event:')) event = line.slice(6).trim();
        else if (line.startsWith('data:')) data.push(line.slice(5).trimStart());
      }
      frames.push({ event, data: JSON.parse(data.join('\n')) });
    }
    return true;
  }
  return {
    frames,
    get comments() {
      return comments;
    },
    /** Waits for the next frame matching `match` that hasn't been taken yet. */
    async next(match: (f: SseFrame) => boolean, timeoutMs = 3000): Promise<SseFrame> {
      const deadline = Date.now() + timeoutMs;
      for (;;) {
        const i = frames.findIndex(match);
        if (i >= 0) return frames.splice(i, 1)[0]!;
        if (Date.now() > deadline) throw new Error(`timed out; saw ${JSON.stringify(frames.map((f) => f.event))}`);
        const more = await Promise.race([pump(), new Promise<boolean>((r) => setTimeout(() => r(true), 100))]);
        if (!more) throw new Error('stream ended');
      }
    },
    async waitForComment(): Promise<void> {
      const start = comments;
      const deadline = Date.now() + 3000;
      while (comments === start) {
        if (Date.now() > deadline) throw new Error('no keepalive');
        await pump();
      }
    },
    close: () => reader.cancel(),
  };
}

