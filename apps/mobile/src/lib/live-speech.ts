import { decode } from 'base64-arraybuffer';

const languages = new Set(['en', 'fr', 'es', 'hi', 'de', 'it', 'ja', 'pt', 'ko', 'zh']);
export const supportsPair = (mine: string, partner: string) =>
  mine !== partner && languages.has(mine) && languages.has(partner);
type Result = { text: string; traceId: string };
// React Native supports upgrade headers. The browser constructor does not.
const NativeSocket = WebSocket as unknown as new (
  url: string,
  protocols: string[],
  options: { headers: Record<string, string> },
) => WebSocket;
const openGateway = (token: string) =>
  new NativeSocket('wss://agentgateway.tesserix.app/v1/roamie/live', [], {
    headers: { Authorization: 'Bearer ' + token },
  });

// Keep the original recording until a complete, current turn is accepted.
export class LiveSpeech {
  private socket?: WebSocket;
  private generation = 0;
  private queue: string[] = [];
  private active = false;
  private started = false;
  private sent = false;
  private pending?: (value?: Result) => void;
  constructor(
    private pair: { mine: string; partner: string },
    private draft: (s: string) => void,
    private token: () => Promise<string>,
    private allowed: () => boolean,
    private connect = openGateway,
  ) {}
  begin() {
    if (this.started) this.close();
    this.queue = [];
    this.active = true;
  }
  frame(data: string, heard: boolean) {
    if (!this.active) return;
    if (!this.allowed() || !data) return this.close();
    this.queue.push(data);
    if (!this.started) {
      if (!heard) {
        if (this.queue.length > 4) this.queue.shift();
        return;
      }
      this.started = true;
      if (!this.socket) void this.open(this.generation);
    }
    if (this.queue.length > 10) return this.close();
    this.flush();
  }
  private async open(generation: number) {
    try {
      const token = await this.token();
      if (generation !== this.generation) return;
      if (!this.allowed() || !token) return this.close();
      const socket = (this.socket = this.connect(token));
      socket.onopen = () => {
        if (this.socket === socket) this.flush();
      };
      socket.onerror = socket.onclose = () => {
        if (this.socket === socket) this.close();
      };
      socket.onmessage = (e) => {
        if (this.socket !== socket) return;
        if (!this.allowed()) return this.close();
        try {
          const value = JSON.parse(e.data);
          if (this.active && typeof value.partial === 'string') this.draft(value.partial);
          else if (
            this.pending &&
            typeof value.final === 'string' &&
            value.final.trim() &&
            value.final.length <= 1000 &&
            /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(value.requestId)
          ) {
            this.started = this.sent = false;
            this.pending({ text: value.final, traceId: value.requestId });
          }
        } catch {
          this.close();
        }
      };
    } catch {
      if (generation === this.generation) this.close();
    }
  }
  private flush() {
    const socket = this.socket;
    if (!socket || socket.readyState !== 1) return;
    if (!this.allowed() || socket.bufferedAmount > 32000) return this.close();
    try {
      if (!this.sent) {
        socket.send(JSON.stringify(this.pair));
        this.sent = true;
      }
      for (const frame of this.queue) socket.send(decode(frame));
      this.queue = [];
      if (this.pending) socket.send('end');
    } catch {
      this.close();
    }
  }
  async finish(): Promise<Result | undefined> {
    this.active = false;
    this.queue = this.started ? this.queue : [];
    this.draft('');
    if (!this.started) return;
    return new Promise((resolve) => {
      const timer = setTimeout(() => this.close(), 2000);
      this.pending = (value) => {
        clearTimeout(timer);
        this.pending = undefined;
        resolve(value);
      };
      this.flush();
    });
  }
  close() {
    this.generation++;
    this.active = this.started = this.sent = false;
    this.queue = [];
    const socket = this.socket;
    this.socket = undefined;
    this.pending?.();
    this.draft('');
    socket?.close();
  }
}
