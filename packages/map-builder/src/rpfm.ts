/**
 * Minimal RPFM server JSON-RPC 2.0 client over WebSocket (Node's built-in WebSocket).
 * Used only to read the Three Kingdoms DB / Loc tables for names, colours and relations.
 */

interface Pending {
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
}

type Json = any;

export class RpfmClient {
  private ws: WebSocket;
  private nextId = 1;
  private pending = new Map<number, Pending>();

  private constructor(ws: WebSocket) {
    this.ws = ws;
    ws.addEventListener('message', (ev) => this.onMessage(ev));
    ws.addEventListener('close', () => {
      for (const p of this.pending.values()) p.reject(new Error('RPFM connection closed'));
      this.pending.clear();
    });
    ws.addEventListener('error', () => {
      /* close handler reports */
    });
  }

  static connect(url: string, timeoutMs = 5000): Promise<RpfmClient> {
    return new Promise((resolve, reject) => {
      let settled = false;
      let ws: WebSocket;
      try {
        ws = new WebSocket(url);
      } catch {
        reject(new Error(`Invalid RPFM URL: ${url}`));
        return;
      }
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        try { ws.close(); } catch { /* ignore */ }
        reject(new Error(`Timed out connecting to RPFM at ${url}. Is rpfm_server running?`));
      }, timeoutMs);
      ws.addEventListener('open', () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(new RpfmClient(ws));
      });
      ws.addEventListener('error', () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(new Error(`Cannot connect to RPFM server at ${url}.`));
      });
    });
  }

  private onMessage(ev: MessageEvent) {
    let msg: Json;
    try {
      msg = JSON.parse(typeof ev.data === 'string' ? ev.data : String(ev.data));
    } catch {
      return;
    }
    if (typeof msg.id === 'number' && this.pending.has(msg.id)) {
      const p = this.pending.get(msg.id)!;
      this.pending.delete(msg.id);
      if (msg.error) {
        const details = msg.error.data?.details ? `: ${msg.error.data.details}` : '';
        p.reject(new Error(`RPFM ${msg.error.message ?? 'error'}${details}`));
      } else {
        p.resolve(msg.result);
      }
    }
  }

  call(method: string, params?: unknown, timeoutMs = 60000): Promise<Json> {
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      const timer = setTimeout(() => {
        if (this.pending.delete(id)) reject(new Error(`RPFM call timed out: ${method}`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (v) => { clearTimeout(timer); resolve(v); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      });
      const req: Json = { jsonrpc: '2.0', id, method };
      if (params !== undefined) req.params = params;
      this.ws.send(JSON.stringify(req));
    });
  }

  async callJob(method: string, params: unknown, timeoutMs = 180000): Promise<Json> {
    const started = await this.call(method, params, timeoutMs);
    if (typeof started?.job !== 'number') return started;
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const st = await this.call('job.status', { job: started.job }, 30000);
      if (st.state === 'finished') return st.result;
      if (st.state === 'failed') throw new Error(`RPFM job failed (${method}): ${st.error?.message ?? 'unknown error'}`);
      if (st.state === 'cancelled') throw new Error(`RPFM job cancelled: ${method}`);
      if (Date.now() > deadline) throw new Error(`RPFM job timed out: ${method}`);
      await new Promise((r) => setTimeout(r, 150));
    }
  }

  /** Selects Total War: THREE KINGDOMS and waits for schema + dependencies. */
  async selectThreeKingdoms(): Promise<Json> {
    const res = await this.callJob('session.set_game', { game: 'three_kingdoms', rebuild_dependencies: true }, 240000);
    return res;
  }

  /** Reads every row of a game-files DB/Loc table as objects keyed by column name. */
  async fetchTable(path: string): Promise<{ columns: string[]; rows: Record<string, unknown>[] }> {
    let columns: string[] = [];
    const rows: Record<string, unknown>[] = [];
    let offset = 0;
    const limit = 1000;
    for (;;) {
      const res = await this.call('table.rows', { file: { source: 'game_files', path }, limit, offset });
      if (!columns.length && Array.isArray(res.columns)) columns = res.columns as string[];
      for (const r of res.rows ?? []) {
        const obj: Record<string, unknown> = {};
        for (let i = 0; i < columns.length; i++) obj[columns[i]] = r.values[i];
        rows.push(obj);
      }
      offset += (res.rows ?? []).length;
      if (!res.rows?.length || offset >= res.total) break;
    }
    return { columns, rows };
  }

  close() {
    try { this.ws.close(); } catch { /* ignore */ }
  }
}
