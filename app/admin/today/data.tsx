import { useEffect, useState } from "react";
import { operationsFetch } from "../../../lib/operations-client";

export const api = "/api/admin/today";
export const post = (body: string) => ({
  method: "POST",
  headers: { "content-type": "application/json" },
  body,
});
export function useData<T>(url: string, body?: string, live = false) {
  const [retry, setRetry] = useState(0);
  const [state, setState] = useState<{ key: string; data?: T; error?: string }>();
  const key = url + (body || "");
  useEffect(() => {
    if (!url) return;
    const controller = new AbortController();
    let pending = false;
    async function load() {
      if (pending) return;
      pending = true;
      const res = await operationsFetch(url, { ...(body ? post(body) : {}), signal: controller.signal });
      const data = (await res.json()) as T & { error?: string };
      pending = false;
      if (controller.signal.aborted) return;
      setState(res.ok ? { data, key } : { key, error: data.error || "Could not load this view." });
    }
    void load();
    const refresh = () => {
      if (!document.hidden) void load();
    };
    const timer = live ? window.setInterval(refresh, 30000) : undefined;
    if (live) document.addEventListener("visibilitychange", refresh);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [url, body, key, live, retry]);
  function refresh() {
    setRetry((n) => n + 1);
  }
  const result = state?.key === key ? state : null;
  const status =
    !url || result?.data ? null : result?.error ? (
      <div role="alert">
        {result.error}{" "}
        <button type="button" onClick={refresh}>
          Retry
        </button>
      </div>
    ) : (
      <p role="status">Loading…</p>
    );
  return { data: result?.data, status, refresh };
}
export function useMutation(endpoint=api) {
  const [busy, setBusy] = useState(false),
    [message, setMessage] = useState("");
  async function save(body: object, success: string) {
    if (busy) return false;
    setBusy(true);
    setMessage("");
    const response = await operationsFetch(endpoint, post(JSON.stringify(body)));
    setMessage(response.ok ? success : ((await response.json()) as { error: string }).error);
    setBusy(false);
    return response.ok;
  }
  return { busy, save, feedback: message ? <p role="status">{message}</p> : null };
}
export function Pager({
  page,
  total,
  size = 10,
  change,
}: {
  page: number;
  total: number;
  size?: number;
  change: (p: number) => void;
}) {
  if (total <= size && page === 1) return null;
  return (
    <div className="td-row">
      <button disabled={page === 1} onClick={() => change(page - 1)}>
        Previous
      </button>
      <span>
        Page {page} of {Math.max(1, Math.ceil(total / size))}
      </span>
      <button disabled={page * size >= total} onClick={() => change(page + 1)}>
        Next
      </button>
    </div>
  );
}
export const date = (value: string) =>
  new Date(value).toLocaleString("en-GH", {
    timeZone: "Africa/Accra",
    dateStyle: "medium",
    timeStyle: "short",
  });
