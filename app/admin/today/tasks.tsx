import { useState } from "react";
import RefreshButton from "../refresh-button";
import Link from "next/link";
import { ArrowRight, Plus, ClipboardList, Check, X } from "lucide-react";
import type { Task, TaskUpdate, Person } from "../../../lib/staff-tasks";
import { STAFF_ROLE_DEFINITIONS, type StaffRole } from "../../../lib/staff-roles";
import { api, date, Pager, useData, useMutation } from "./data";

type Props = {
  host?: boolean;
  role: StaffRole;
  event: string;
  id: string;
  accountId: string;
  refresh: () => void;
};
export default function Tasks(props: Props) {
  return <TaskView key={props.id} {...props} />;
}
function TaskView({ host, role, event, id, accountId, refresh }: Props) {
  const [done, setDone] = useState(false);
  const [cursor, setCursor] = useState({ event, page: 1 });
  const page = cursor.event === event ? cursor.page : 1;
  const setPage = (page: number) => setCursor({ event, page });
  const [title, setTitle] = useState(""),
    [note, setNote] = useState(""),
    [recipient, setRecipient] = useState("");
  const [draftId, setDraftId] = useState("");
  const [showForm, setShowForm] = useState(false);
  const endpoint = role === "organizer" ? "/api/organizer/tools" : api;
  const { busy, save, feedback } = useMutation(endpoint);
  const items = useData<{ tasks: Task[]; updates?: TaskUpdate[]; total: number }>(
    endpoint +
      "?" +
      new URLSearchParams({
        view: "tasks",
        event: id ? "" : event,
        task: id,
        page: String(page),
        done: done ? "1" : "0",
      }),
  );
  const task = id ? items.data?.tasks[0] : undefined;
  const owner = role === "owner";
  const assignees = useData<{ people: Person[] }>(
    owner && (task || showForm)
      ? api + "?view=people&event=" + encodeURIComponent(task ? (task.eventSlug ?? "") : event)
      : "",
  );
  const assignment = recipient || task?.assignee || accountId;
  const eligible = assignees.data?.people.some((x) => x.id === assignment);
  const needEvent = !id && !event && (role === "gate" || role === "moderator" || role === "organizer");
  async function submit(action: string) {
    const key = id || draftId || crypto.randomUUID();
    if (!id) setDraftId(key);
    if (
      await save(
        {
          action,
          id: key,
          revision: task?.revision,
          ...(action === "create" ? { event, title } : {}),
          ...(action === "create" || action === "assign" ? { assignee: assignment } : {}),
          note,
        },
        action === "create" ? "Task created." : "Task updated.",
      )
    ) {
      setNote("");
      setTitle("");
      setRecipient("");
      setDraftId("");
      setPage(1);
      setShowForm(false);
      if (!id) setDone(false);
      items.refresh();
      refresh();
    }
  }
  const reassign = !!task && owner && (assignment !== task.assignee || !task.name);
  return (
    <>
      {!id ? (
        <div className="td-row td-section">
          {showForm ? (
            <h2>New task</h2>
          ) : (
            <div role="group" className="td-tabs" aria-label="Task status">
              <button
                aria-pressed={!done}
                onClick={() => {
                  setDone(false);
                  setPage(1);
                }}
              >
                Open
              </button>
              <button
                aria-pressed={done}
                onClick={() => {
                  setDone(true);
                  setPage(1);
                }}
              >
                Completed
              </button>
            </div>
          )}
          <button
            className={showForm ? "td-icon" : "td-primary"}
            aria-label={showForm ? "Hide form" : "New task"}
            title={showForm ? "Hide form" : "New task"}
            onClick={() => setShowForm(!showForm)}
          >
            {showForm ? (
              <X size={19} />
            ) : (
              <>
                <Plus size={16} />
                <span>New task</span>
              </>
            )}
          </button>
        </div>
      ) : null}
      {feedback}
      {items.status}
      {task ? (
        <>
          <div className="td-row td-section">
            <h2>{task.title}</h2>
            <RefreshButton onClick={items.refresh} label="Refresh task" />
          </div>
          <p>
            {task.name || "Needs reassignment"} · {task.eventTitle || "General"} ·{" "}
            {task.done ? "Completed" : "Open"}
          </p>
        </>
      ) : null}
      {needEvent && showForm ? <p>Choose an event above to create a task.</p> : null}
      {task || (!id && showForm && !needEvent) ? (
        <form
          className="td-editor"
          onSubmit={(e) => {
            e.preventDefault();
            void submit(!id ? "create" : reassign ? "assign" : "note");
          }}
        >
          <fieldset disabled={busy}>
            {!id ? (
              <label>
                Task
                <input required value={title} maxLength={140} onChange={(e) => setTitle(e.target.value)} />
              </label>
            ) : null}
            {owner ? (
              <>
                {assignees.status}
                <label>
                  Assign to
                  <select
                    value={eligible ? assignment : ""}
                    onChange={(e) => setRecipient(e.target.value)}
                    required
                  >
                    <option value="" disabled>
                      Choose a staff member
                    </option>
                    {assignees.data?.people.map((person) => (
                      <option value={person.id} key={person.id}>
                        {person.name} · {STAFF_ROLE_DEFINITIONS[person.role].label}
                      </option>
                    ))}
                  </select>
                </label>
              </>
            ) : null}
            <label>
              Internal note
              <textarea rows={3} maxLength={1200} value={note} onChange={(e) => setNote(e.target.value)} />
            </label>
            <small>
              Owners and the current assignee can read the full thread. Leave out passwords and customer
              details.
            </small>
            <div className="td-actions">
              <button
                className="td-primary"
                disabled={(owner && !eligible) || (!id ? !title.trim() : !reassign && !note.trim())}
              >
                {busy ? "Saving…" : !id ? "Create task" : reassign ? "Reassign task" : "Add note"}
              </button>
              {task && !reassign ? (
                <button
                  className="td-secondary"
                  type="button"
                  onClick={() => void submit(task.done ? "reopen" : "complete")}
                >
                  <Check size={16} />
                  {task.done ? "Reopen task" : "Complete task"}
                  {note.trim() ? " with note" : ""}
                </button>
              ) : null}
            </div>
          </fieldset>
        </form>
      ) : null}
      {items.data && !showForm ? (
        <>
          {id ? <h2>Task history</h2> : null}
          <div className="td-list">
            {id
              ? items.data.updates?.map((u) => (
                  <div key={u.revision}>
                    <b>
                      {u.author || "Former staff"} ·{" "}
                      {
                        (
                          {
                            create: "Assigned to ",
                            assign: "Reassigned to ",
                            note: "Added a note",
                            complete: "Completed",
                            reopen: "Reopened",
                          } as Record<string, string>
                        )[u.action]
                      }
                      {["create", "assign"].includes(u.action) ? u.recipient || "Former staff" : ""}
                    </b>
                    <small>{date(u.created)}</small>
                    {u.note ? <p className="td-note">{u.note}</p> : null}
                  </div>
                ))
              : items.data.tasks.map((t) => (
                  <Link
                    key={t.id}
                    className="td-link"
                    href={
                      host
                        ? "/organizer/workspace?" +
                          new URLSearchParams({ area: "tasks", event: event || "all", task: t.id })
                        : "/admin/today?view=tasks&task=" + encodeURIComponent(t.id)
                    }
                    onClick={
                      host
                        ? (e) => {
                            if (!e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) {
                              e.preventDefault();
                              window.history.pushState(null, "", e.currentTarget.href);
                            }
                          }
                        : undefined
                    }
                  >
                    <span>
                      <b>{t.title}</b>
                      <small>
                        {t.name || "Needs reassignment"} · {t.eventTitle || "General"} · {date(t.updated)}
                      </small>
                    </span>
                    <ArrowRight size={18} />
                  </Link>
                ))}
            {!items.data.total ? (
              <p className="td-empty">
                <ClipboardList size={22} />
                No {done ? "completed" : "open"} tasks.
              </p>
            ) : null}
          </div>
          <Pager page={page} change={setPage} total={task?.revision || items.data.total} />
        </>
      ) : null}
    </>
  );
}
