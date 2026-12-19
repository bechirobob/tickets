"use client";
import { useState, type FormEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { BadgeCheck, Check, Plus, Search, Users, X } from "lucide-react";
import { RecordDialog } from "@/components/workspace/record-dialog";
import { operationsFetch } from "../../../lib/operations-client";
import type { DirectoryHost, HostDirectory, HostTarget } from "../../../lib/host-directory";
import { useData } from "../today/data";
import "./hosts.css";

export const api = "/api/admin/hosts";
export async function changeHost(body: object) {
  const response = await operationsFetch(api, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const result = (await response.json()) as { host?: DirectoryHost; error?: string };
  if (!response.ok) throw new Error(result.error || "Could not save. Try again.");
  return result;
}

export function HostDialog({
  title,
  close,
  busy,
  children,
}: {
  title: string;
  close: () => void;
  busy: boolean;
  children: ReactNode;
}) {
  // The picker also opens inside the multi-step submission form. Keep its form separate.
  return createPortal(
    <div className="hd-portal">
      <RecordDialog
        label={title}
        onClose={() => {
          if (!busy) close();
        }}
      >
        <div className="hd-ui">
          <header className="hd-head">
            <h2>{title}</h2>
            <button
              className="hd-icon"
              type="button"
              title="Close"
              aria-label="Close host dialog"
              disabled={busy}
              onClick={close}
            >
              <X size={20} />
            </button>
          </header>
          {children}
        </div>
      </RecordDialog>
    </div>,
    document.body,
  );
}

export function HostIdentity({ host }: { host: DirectoryHost }) {
  const initials = host.name
    .split(/\s+/u)
    .slice(0, 2)
    .map((word) => Array.from(word)[0])
    .join("")
    .toUpperCase();
  return (
    <span className="hd-person">
      <span className="hd-initials" aria-hidden="true">
        {initials}
      </span>
      <span>
        <strong>
          {host.name}
          {host.verified ? <BadgeCheck size={16} aria-label="Verified" /> : null}
        </strong>
        <small>
          {host.deleted ? "Deleted · " : ""}
          {host.brand && host.brand !== host.name ? host.brand + " · " : ""}
          {host.city}
        </small>
      </span>
    </span>
  );
}
export function HostSearch({ query, setQuery }: { query: string; setQuery: (q: string) => void }) {
  return (
    <label className="hd-search">
      <Search size={18} />
      <input
        type="search"
        aria-label="Search hosts"
        value={query}
        placeholder="Search name, brand or city"
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.preventDefault();
        }}
      />
    </label>
  );
}
export function matches(host: DirectoryHost, query: string) {
  return [host.name, host.brand, host.city, host.slug]
    .join(" ")
    .toLowerCase()
    .includes(query.trim().toLowerCase());
}
export function NewHost({
  busy,
  setBusy,
  onCreated,
  back,
}: {
  busy: boolean;
  setBusy: (busy: boolean) => void;
  onCreated: (h: DirectoryHost) => void;
  back: () => void;
}) {
  const [error, setError] = useState("");
  async function add(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    e.stopPropagation();
    if (busy) return;
    const form = new FormData(e.currentTarget);
    setBusy(true);
    setError("");
    try {
      const { host } = await changeHost({
        action: "create",
        name: form.get("name"),
        city: form.get("city"),
        bio: form.get("bio"),
      });
      if (host) onCreated(host);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <form className="hd-new" onSubmit={add}>
      <p>Guests can see this profile in Hosts as soon as you add it. Login access is managed separately.</p>
      <label>
        Host name
        <input name="name" required maxLength={120} placeholder="Name or collective" />
      </label>
      <label>
        City
        <input name="city" required maxLength={80} defaultValue="Accra" />
      </label>
      <label>
        Bio <small>Optional</small>
        <textarea name="bio" maxLength={800} rows={3} placeholder="Introduce this host to guests" />
      </label>
      {error ? <p role="alert">{error}</p> : null}
      <footer className="hd-actions">
        <button type="button" disabled={busy} onClick={back}>
          Cancel
        </button>
        <button type="submit" className="hd-primary" disabled={busy}>
          {busy ? "Adding…" : "Add host"}
        </button>
      </footer>
    </form>
  );
}

function ChooseHosts({
  initial,
  close,
  onSave,
  target,
  url,
}: {
  initial: DirectoryHost[];
  close: () => void;
  onSave: (hosts: DirectoryHost[]) => void;
  target?: HostTarget;
  url: string;
}) {
  const { data, status, refresh } = useData<HostDirectory>(url);
  const [draft, setDraft] = useState<string[] | null>(null),
    [created, setCreated] = useState<DirectoryHost[]>([]);
  const [query, setQuery] = useState(""),
    [adding, setAdding] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const ids = draft ?? data?.selection?.ids ?? initial.map((h) => h.id);
  const all = [...created, ...(data?.hosts ?? []).filter((h) => !created.some((c) => c.id === h.id))];
  const byId = new Map(all.map((h) => [h.id, h]));
  const options = all.filter((h) => !h.deleted && !ids.includes(h.id) && matches(h, query));
  const invalid = ids.some((id) => !byId.has(id) || byId.get(id)?.deleted);
  async function save() {
    if (busy || invalid || !data) return;
    setBusy(true);
    setError("");
    try {
      if (target) await changeHost({ ...target, action: "set", ids, revision: data.selection?.revision });
      onSave(ids.map((id) => byId.get(id)!));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <HostDialog title={adding ? "Add host" : "Choose hosts"} close={close} busy={busy}>
      {adding ? (
        <NewHost
          busy={busy}
          setBusy={setBusy}
          back={() => setAdding(false)}
          onCreated={(h) => {
            setCreated((prev) => [h, ...prev]);
            setDraft([...ids, h.id]);
            setAdding(false);
            setQuery("");
            setError("");
          }}
        />
      ) : (
        <>
          {status}
          {data ? (
            <>
              <div className="hd-tools">
                <HostSearch query={query} setQuery={setQuery} />
                <button type="button" disabled={busy} onClick={() => setAdding(true)}>
                  <Plus size={17} />
                  Add host
                </button>
              </div>
              <div className="hd-options">
                {ids.length ? (
                  <>
                    <h3>Selected · {ids.length}</h3>
                    {ids.map((id, i) => {
                      const h = byId.get(id);
                      return (
                        <div className="hd-row" key={id}>
                          {h ? <HostIdentity host={h} /> : <span>Unavailable host</span>}
                          <div className="hd-row-actions">
                            {i === 0 ? (
                              <span className="hd-tag">Primary</span>
                            ) : (
                              <button
                                disabled={busy}
                                type="button"
                                onClick={() => setDraft([id, ...ids.filter((x) => x !== id)])}
                              >
                                Make primary
                              </button>
                            )}
                            <button
                              type="button"
                              disabled={busy}
                              className="hd-icon"
                              aria-label={"Remove " + (h?.name || "unavailable host")}
                              onClick={() => setDraft(ids.filter((x) => x !== id))}
                            >
                              <X size={17} />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </>
                ) : null}
                <h3>Available hosts</h3>
                {options.length ? (
                  options.map((h) => (
                    <button
                      type="button"
                      className="hd-row hd-option"
                      key={h.id}
                      disabled={busy || ids.length >= 50}
                      onClick={() => {
                        setDraft([...ids, h.id]);
                        setQuery("");
                      }}
                    >
                      <HostIdentity host={h} />
                      <Plus size={18} aria-hidden="true" />
                    </button>
                  ))
                ) : (
                  <p className="hd-empty">
                    {query ? "No hosts match this search." : "No other hosts available."}
                  </p>
                )}
              </div>
              {invalid ? <p role="alert">Remove unavailable hosts before saving.</p> : null}
              {error ? (
                <p role="alert">
                  {error}{" "}
                  <button
                    type="button"
                    onClick={() => {
                      setDraft(null);
                      setCreated([]);
                      setError("");
                      refresh();
                    }}
                  >
                    Refresh list
                  </button>
                </p>
              ) : null}
              <footer className="hd-actions">
                <button type="button" disabled={busy} onClick={close}>
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={busy || invalid || (!target && !ids.length && !initial.length)}
                  className="hd-primary"
                  onClick={() => void save()}
                >
                  <Check size={17} />
                  {busy ? "Saving…" : target ? "Save hosts" : "Use selection"}
                </button>
              </footer>
            </>
          ) : null}
        </>
      )}
    </HostDialog>
  );
}

export function HostPicker({
  target,
  onPrimary,
}: {
  target?: HostTarget;
  onPrimary?: (name: string, previous: string) => void;
}) {
  const url = api + (target ? "?" + new URLSearchParams(target).toString() : "");
  const { data, status, refresh } = useData<HostDirectory>(target ? url : "");
  const [chosen, setChosen] = useState<DirectoryHost[]>([]),
    [open, setOpen] = useState(false),
    [saved, setSaved] = useState(false);
  const hosts = target
    ? (data?.selection?.ids ?? [])
        .map((id) => data?.hosts.find((h) => h.id === id))
        .filter((h): h is DirectoryHost => !!h)
    : chosen;
  return (
    <div className="hd-ui hd-attach">
      <div className="hd-caption">
        <strong>
          <Users size={18} />
          Event hosts
        </strong>
        <button type="button" onClick={() => setOpen(true)}>
          {hosts.length ? "Change hosts" : "Choose hosts"}
        </button>
      </div>
      {status}
      {hosts.map((h, i) => (
        <div className="hd-row" key={h.id}>
          <HostIdentity host={h} />
          {!i ? <span className="hd-tag">Primary</span> : null}
        </div>
      ))}
      {hosts.length ? (
        <p>These profiles appear on the event. Staff access stays the same.</p>
      ) : !status ? (
        <p>
          {target && data?.selection?.revision !== null
            ? "No host profiles attached."
            : "Choose an existing profile or add a new host."}
        </p>
      ) : null}
      {!target && hosts.length ? (
        <input type="hidden" name="hostIds" value={JSON.stringify(hosts.map((h) => h.id))} />
      ) : null}
      {saved ? <p role="status">Hosts saved.</p> : null}
      {open ? (
        <ChooseHosts
          url={url}
          initial={hosts}
          target={target}
          close={() => setOpen(false)}
          onSave={(next) => {
            setOpen(false);
            if (target) {
              setSaved(true);
              refresh();
            } else {
              setChosen(next);
              onPrimary?.(next[0]?.name ?? "", chosen[0]?.name ?? "");
            }
          }}
        />
      ) : null}
    </div>
  );
}
