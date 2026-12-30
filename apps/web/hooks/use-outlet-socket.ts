import { useEffect, useRef } from "react";
import { api } from "@/lib/api";

export type OutletEvent = {
  type: string;
  [key: string]: unknown;
};

type Options = {
  onEvent: (event: OutletEvent) => void;
  // Events sent while disconnected are lost: refetch server state here.
  onReconnect?: () => void;
  enabled?: boolean;
};

const MAX_DELAY_MS = 30_000;

export function useOutletSocket({ onEvent, onReconnect, enabled = true }: Options) {
  const onEventRef = useRef(onEvent);
  const onReconnectRef = useRef(onReconnect);

  useEffect(() => {
    onEventRef.current = onEvent;
    onReconnectRef.current = onReconnect;
  });

  useEffect(() => {
    const url = process.env.NEXT_PUBLIC_WS_URL;
    if (!enabled || !url) return;

    let ws: WebSocket | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let retry = 0;
    let stopped = false;
    let connectedBefore = false;

    const retryLater = () => {
      if (stopped) return;
      const delay = Math.min(1000 * 2 ** retry, MAX_DELAY_MS);
      retry += 1;
      timer = setTimeout(connect, delay);
    };

    const connect = async () => {
      // The socket may be on another domain, where the session cookie is not sent.
      let ticket: string;
      try {
        ({ ticket } = await api<{ ticket: string }>("/api/ws-ticket", { method: "POST" }));
      } catch {
        retryLater();
        return;
      }
      if (stopped) return;
      ws = new WebSocket(`${url}?ticket=${encodeURIComponent(ticket)}`);

      ws.onopen = () => {
        retry = 0;
        if (connectedBefore) onReconnectRef.current?.();
        connectedBefore = true;
      };

      ws.onmessage = (message) => {
        try {
          onEventRef.current(JSON.parse(message.data) as OutletEvent);
        } catch {
          console.warn("ignored malformed socket message");
        }
      };

      ws.onclose = retryLater;
    };

    void connect();

    return () => {
      stopped = true;
      clearTimeout(timer);
      ws?.close();
    };
  }, [enabled]);
}
