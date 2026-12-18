// 폰 왕복 지연 흉내: 지금은 브라우저(폰)가 음성 서버·두뇌 사이를 모두 중계한다. 서버에 올리면 그 중계마다 폰↔서버 망 지연이 붙는다.
// 같은 맥에서 재면 0에 가까워서, 시험 클라이언트가 주고받는 모든 것에 한 방향 지연(oneWayMs)을 일부러 넣는다.
//   fetch: 요청이 떠날 때 oneWayMs, 응답 머리와 몸통 조각마다 oneWayMs (SSE·목소리 조각 포함)
//   WebSocket: 보내는 것마다 oneWayMs 뒤 실제로 보내고, 받는 것마다 oneWayMs 뒤 넘겨준다
// 지연이 같으니 순서는 그대로다.
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export function delayedBody(body: ReadableStream<Uint8Array>, ms: number): ReadableStream<Uint8Array> {
  const reader = body.getReader();
  return new ReadableStream<Uint8Array>({
    start(c) {
      void (async () => {
        try {
          for (;;) {
            const { value, done } = await reader.read();
            if (done) break;
            setTimeout(() => {
              try {
                c.enqueue(value);
              } catch {
                /* 받는 쪽이 끊음 */
              }
            }, ms);
          }
          setTimeout(() => {
            try {
              c.close();
            } catch {
              /* 이미 닫힘 */
            }
          }, ms);
        } catch (e) {
          setTimeout(() => {
            try {
              c.error(e);
            } catch {
              /* 이미 닫힘 */
            }
          }, ms);
        }
      })();
    },
    cancel(reason) {
      return reader.cancel(reason);
    },
  });
}

// 몸통 조각은 도착한 때 + oneWayMs에 넘긴다 (머리를 기다리는 동안 온 조각도 같은 지연)
export function delayedFetch(f: typeof fetch, oneWayMs: number): typeof fetch {
  if (!oneWayMs) return f;
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    await sleep(oneWayMs);
    const r = await f(input, init);
    const body = r.body ? delayedBody(r.body, oneWayMs) : null;
    await sleep(oneWayMs);
    if (!body) return r;
    return new Response(body, { status: r.status, statusText: r.statusText, headers: r.headers });
  }) as typeof fetch;
}

type WSLike = {
  readyState: number;
  binaryType: string;
  onopen: ((e: unknown) => void) | null;
  onmessage: ((e: { data: unknown }) => void) | null;
  onerror: ((e: unknown) => void) | null;
  onclose: ((e: unknown) => void) | null;
  send(d: unknown): void;
  close(): void;
};

// globalThis.WebSocket 자리에 넣는다
export function delayedWebSocket(Base: new (url: string) => WSLike, oneWayMs: number) {
  return class DelayedWS {
    static readonly CONNECTING = 0;
    static readonly OPEN = 1;
    static readonly CLOSING = 2;
    static readonly CLOSED = 3;
    private ws: WSLike;
    onopen: ((e: unknown) => void) | null = null;
    onmessage: ((e: { data: unknown }) => void) | null = null;
    onerror: ((e: unknown) => void) | null = null;
    onclose: ((e: unknown) => void) | null = null;
    private opened = false;
    constructor(url: string) {
      this.ws = new Base(url);
      const later = (fn: () => void) => setTimeout(fn, oneWayMs);
      this.ws.onopen = (e) =>
        later(() => {
          this.opened = true;
          this.onopen?.(e);
        });
      this.ws.onmessage = (e) => later(() => this.onmessage?.(e));
      this.ws.onerror = (e) => later(() => this.onerror?.(e));
      this.ws.onclose = (e) =>
        later(() => {
          this.opened = false;
          this.onclose?.(e);
        });
    }
    // 열린 걸 아직 못 알렸으면 여는 중으로 보인다 (화면 쪽에서 본 상태)
    get readyState() {
      return this.ws.readyState === 1 && !this.opened ? 0 : this.ws.readyState;
    }
    get binaryType() {
      return this.ws.binaryType;
    }
    set binaryType(v: string) {
      this.ws.binaryType = v;
    }
    send(d: unknown) {
      const copy = d instanceof ArrayBuffer ? d.slice(0) : ArrayBuffer.isView(d) ? (d.buffer as ArrayBuffer).slice(d.byteOffset, d.byteOffset + d.byteLength) : d;
      setTimeout(() => {
        if (this.ws.readyState === 1) this.ws.send(copy);
      }, oneWayMs);
    }
    close() {
      this.ws.close();
    }
  };
}
