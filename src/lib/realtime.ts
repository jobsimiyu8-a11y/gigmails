import { ApiError, apiFetch, type RealtimeEvent, type WsTicketResponse } from "../api/client";

export type RealtimeStatus = "connected" | "reconnecting" | "polling" | "disconnected";

interface RealtimeClientOptions {
  onEvent: (event: RealtimeEvent) => void;
  onSyncNeeded: (reason: "reconnect" | "visible" | "online" | "poll") => void;
  onStatus: (status: RealtimeStatus) => void;
  onSessionEnded: (reason: string) => void;
}

export class RealtimeClient {
  private readonly opts: RealtimeClientOptions;
  private ws: WebSocket | null = null;
  private stopped = true;
  private wsSupported = true;
  private attempt = 0;
  private hadConnected = false;
  private reconnectTimer: number | null = null;
  private keepAliveTimer: number | null = null;
  private pollTimer: number | null = null;
  private readonly seenEvents = new Set<string>();
  private readonly seenOrder: string[] = [];

  constructor(opts: RealtimeClientOptions) {
    this.opts = opts;
  }

  public start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    document.addEventListener("visibilitychange", this.handleVisibility);
    window.addEventListener("online", this.handleOnline);
    void this.connect();
  }

  public stop(): void {
    this.stopped = true;
    this.clearTimers();
    document.removeEventListener("visibilitychange", this.handleVisibility);
    window.removeEventListener("online", this.handleOnline);
    if (this.ws) {
      try {
        this.ws.close(1000, "Client closed");
      } catch {
        // ignore
      }
      this.ws = null;
    }
    this.opts.onStatus("disconnected");
  }

  private clearTimers(): void {
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.keepAliveTimer !== null) {
      window.clearInterval(this.keepAliveTimer);
      this.keepAliveTimer = null;
    }
    if (this.pollTimer !== null) {
      window.clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }

  private handleVisibility = (): void => {
    if (this.stopped || document.visibilityState !== "visible") return;
    if (!this.wsSupported) {
      this.opts.onSyncNeeded("visible");
      return;
    }
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      try {
        this.ws.send("ping");
      } catch {
        // ignore
      }
      this.opts.onSyncNeeded("visible");
    } else if (!this.reconnectTimer) {
      void this.connect();
    }
  };

  private handleOnline = (): void => {
    if (this.stopped) return;
    if (!this.wsSupported) {
      this.opts.onSyncNeeded("online");
      return;
    }
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      this.attempt = 0;
      if (this.reconnectTimer !== null) {
        window.clearTimeout(this.reconnectTimer);
        this.reconnectTimer = null;
      }
      void this.connect();
    } else {
      this.opts.onSyncNeeded("online");
    }
  };

  private startPollingFallback(): void {
    this.clearTimers();
    this.wsSupported = false;
    this.opts.onStatus("polling");
    this.pollTimer = window.setInterval(() => {
      if (this.stopped || document.visibilityState !== "visible") return;
      this.opts.onSyncNeeded("poll");
    }, 20_000);
  }

  private scheduleReconnect(): void {
    if (this.stopped) return;
    if (this.reconnectTimer !== null) return;
    this.opts.onStatus("reconnecting");
    const base = Math.min(30_000, 1000 * Math.pow(2, this.attempt));
    const jitter = Math.round(Math.random() * 500);
    this.attempt += 1;
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.stopped) {
        void this.connect();
      }
    }, base + jitter);
  }

  private isDuplicate(ev: RealtimeEvent): boolean {
    if (ev.type === "ws:ready") return false;
    const key = `${ev.type}|${ev.ts ?? ""}|${ev.gigId ?? ""}|${ev.paymentId ?? ""}|${ev.status ?? ""}`;
    if (this.seenEvents.has(key)) return true;
    this.seenEvents.add(key);
    this.seenOrder.push(key);
    if (this.seenOrder.length > 300) {
      const oldest = this.seenOrder.shift();
      if (oldest) this.seenEvents.delete(oldest);
    }
    return false;
  }

  private async connect(): Promise<void> {
    if (this.stopped) return;
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }

    try {
      const ticketRes = await apiFetch<WsTicketResponse>("/api/ws-ticket", {
        method: "POST",
      });
      if (this.stopped) return;

      if (!ticketRes.wsSupported) {
        this.startPollingFallback();
        return;
      }

      const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
      const wsUrl = `${proto}//${window.location.host}${ticketRes.wsPath}?ticket=${encodeURIComponent(ticketRes.ticket)}`;
      const ws = new WebSocket(wsUrl);
      this.ws = ws;

      ws.onopen = () => {
        if (this.stopped || this.ws !== ws) return;
        this.attempt = 0;
        this.opts.onStatus("connected");
        if (this.keepAliveTimer !== null) window.clearInterval(this.keepAliveTimer);
        this.keepAliveTimer = window.setInterval(() => {
          if (ws.readyState === WebSocket.OPEN) {
            try {
              ws.send("ping");
            } catch {
              // ignore
            }
          }
        }, 25_000);

        if (this.hadConnected) {
          this.opts.onSyncNeeded("reconnect");
        }
        this.hadConnected = true;
      };

      ws.onmessage = (msgEvent) => {
        if (this.stopped || typeof msgEvent.data !== "string") return;
        if (msgEvent.data === "pong") return;
        try {
          const parsed = JSON.parse(msgEvent.data) as RealtimeEvent;
          if (!parsed || typeof parsed.type !== "string") return;
          if (this.isDuplicate(parsed)) return;
          this.opts.onEvent(parsed);
        } catch {
          // ignore malformed event frames
        }
      };

      ws.onclose = (closeEvent) => {
        if (this.ws === ws) this.ws = null;
        if (this.keepAliveTimer !== null) {
          window.clearInterval(this.keepAliveTimer);
          this.keepAliveTimer = null;
        }
        if (this.stopped) return;
        if (closeEvent.code === 4001) {
          this.stopped = true;
          this.opts.onStatus("disconnected");
          this.opts.onSessionEnded(closeEvent.reason || "Session ended");
          return;
        }
        this.scheduleReconnect();
      };

      ws.onerror = () => {
        if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
          try {
            ws.close();
          } catch {
            // ignore
          }
        }
      };
    } catch (err) {
      if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
        this.stopped = true;
        this.opts.onStatus("disconnected");
        this.opts.onSessionEnded(err.message);
        return;
      }
      this.scheduleReconnect();
    }
  }
}
