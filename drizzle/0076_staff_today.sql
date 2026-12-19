-- Internal work survives account removal. Access follows current role and assignment.
CREATE TABLE staff_tasks (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  event_slug TEXT,
  assignee TEXT NOT NULL,
  assignee_role TEXT NOT NULL,
  done INTEGER NOT NULL DEFAULT 0,
  revision INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL
);
--> statement-breakpoint
CREATE INDEX staff_tasks_assigned ON staff_tasks(assignee, done, updated_at);
--> statement-breakpoint
CREATE INDEX staff_tasks_open ON staff_tasks(done, updated_at);
--> statement-breakpoint
CREATE TABLE staff_task_updates (
  task_id TEXT NOT NULL REFERENCES staff_tasks(id),
  revision INTEGER NOT NULL,
  author TEXT NOT NULL,
  action TEXT NOT NULL,
  recipient TEXT NOT NULL,
  note TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY(task_id,revision)
);
--> statement-breakpoint
CREATE TABLE staff_notice_reads (
  account_id TEXT NOT NULL REFERENCES staff_accounts(id) ON DELETE CASCADE,
  notice TEXT NOT NULL,
  version TEXT NOT NULL,
  PRIMARY KEY(account_id,notice)
);
--> statement-breakpoint
CREATE INDEX operational_audit_time ON operational_audit_events(created_at,id);
