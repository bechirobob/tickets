"use client";
import { useState } from "react";
import Link from "next/link";
import { ArrowUpRight, Plus, RotateCcw, Trash2 } from "lucide-react";
import type { DirectoryHost, HostDirectory } from "../../../lib/host-directory";
import type { StaffRole } from "../../../lib/staff-roles";
import OperationsNav from "../operations-nav";
import { useData, Pager } from "../today/data";
import { HostDialog, HostIdentity, HostSearch, NewHost, api, changeHost, matches } from "./host-controls";

export default function Directory({ actor, role }: { actor: string; role: StaffRole }) {
  const { data, status, refresh } = useData<HostDirectory>(api);
  const [query, setQuery] = useState(""),
    [deleted, setDeleted] = useState(false),
    [page, setPage] = useState(1);
  const [editing, setEditing] = useState<DirectoryHost | "new" | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [notice, setNotice] = useState("");
  const list = (data?.hosts ?? []).filter((h) => Boolean(h.deleted) === deleted && matches(h, query));
  const current = Math.min(page, Math.ceil(list.length / 10) || 1);
  function show(next: DirectoryHost | "new" | null) {
    setEditing(next);
    setError("");
    setNotice("");
  }
  function finish(message: string) {
    show(null);
    setNotice(message);
    refresh();
  }
  async function toggle(h: DirectoryHost) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await changeHost({ action: h.deleted ? "restore" : "delete", id: h.id });
      finish(h.name + (h.deleted ? " restored." : " deleted. You can restore this profile from Deleted."));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <main className="ops-page workspace-boardui">
      <OperationsNav actor={actor} role={role} active="/admin/host-directory" />
      <section className="ops-main hd-ui hd-directory">
        <header>
          <div>
            <h1>Hosts</h1>
          </div>
          <button type="button" className="hd-primary" onClick={() => show("new")}>
            <Plus size={18} />
            Add host
          </button>
        </header>
        <div className="hd-tools">
          <HostSearch
            query={query}
            setQuery={(v) => {
              setQuery(v);
              setPage(1);
            }}
          />
          <div role="group" aria-label="Profile status">
            {["Active", "Deleted"].map((label, i) => (
              <button
                type="button"
                key={label}
                aria-pressed={deleted === !!i}
                onClick={() => {
                  setDeleted(!!i);
                  setPage(1);
                  setNotice("");
                }}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
        {status}
        {notice ? <p role="status">{notice}</p> : null}
        {data ? (
          <>
            <div className="hd-list">
              {list.slice((current - 1) * 10, current * 10).map((h) => (
                <div key={h.id} className="hd-row">
                  {deleted || !h.listed ? (
                    <HostIdentity host={h} />
                  ) : (
                    <Link
                      className="hd-link"
                      href={"/hosts/" + h.slug}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      <HostIdentity host={h} />
                      <ArrowUpRight size={15} />
                    </Link>
                  )}
                  <small>
                    {h.eventCount} {h.eventCount === 1 ? "event" : "events"}
                  </small>
                  <button
                    type="button"
                    className="hd-icon"
                    aria-label={(deleted ? "Restore " : "Delete ") + h.name}
                    title={deleted ? "Restore host" : "Delete host"}
                    onClick={() => show(h)}
                  >
                    {deleted ? <RotateCcw size={18} /> : <Trash2 size={17} />}
                  </button>
                </div>
              ))}
              {!list.length ? (
                <p className="hd-empty">
                  {query
                    ? "No hosts match this search."
                    : deleted
                      ? "No deleted profiles."
                      : "Add your first host to use their profile on events."}
                </p>
              ) : null}
            </div>
            <Pager page={current} total={list.length} change={setPage} />
          </>
        ) : null}
        <div className="hd-foot">
          <Link href="/admin/hosts">
            Host applications <ArrowUpRight size={16} />
          </Link>
          <Link href="/organizer/workspace?area=submit">
            Submit a Night <ArrowUpRight size={16} />
          </Link>
        </div>
        {editing ? (
          <HostDialog
            title={editing === "new" ? "Add host" : editing.deleted ? "Restore host?" : "Delete host?"}
            close={() => show(null)}
            busy={busy}
          >
            {editing === "new" ? (
              <NewHost
                busy={busy}
                setBusy={setBusy}
                back={() => show(null)}
                onCreated={(h) => {
                  setQuery("");
                  setDeleted(false);
                  setPage(1);
                  finish(h.name + " added to Hosts.");
                }}
              />
            ) : (
              <>
                <HostIdentity host={editing} />
                <p>
                  {editing.deleted
                    ? "This profile will reappear in Hosts and on its linked events."
                    : "Guests will no longer see this profile in Hosts or on any of its " +
                      editing.eventCount +
                      " linked events. Events, followers and staff access are preserved. You can restore it later."}
                </p>
                {error ? <p role="alert">{error}</p> : null}
                <footer className="hd-actions">
                  <button type="button" disabled={busy} onClick={() => show(null)}>
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    className={editing.deleted ? "hd-primary" : "hd-danger"}
                    onClick={() => void toggle(editing)}
                  >
                    {editing.deleted ? "Restore host" : "Delete host"}
                  </button>
                </footer>
              </>
            )}
          </HostDialog>
        ) : null}
      </section>
    </main>
  );
}
