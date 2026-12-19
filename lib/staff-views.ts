import { Bell, ClipboardList, History, Search, UsersRound } from "lucide-react";
import type { StaffRole } from "./staff-roles";

export function staffViews(role: StaffRole) {
  return [
    { id: "search", label: "Search", Icon: Search },
    { id: "notifications", label: "Notifications", Icon: Bell },
    { id: "tasks", label: "Tasks & notes", Icon: ClipboardList },
    ...(role === "owner"
      ? [
          { id: "staffing", label: "Event staffing", Icon: UsersRound },
          { id: "activity", label: "Staff activity", Icon: History },
        ]
      : []),
  ];
}
