import { requireAdminSession } from "../../../lib/admin-auth";
import Today from "./today";
import "./today.css";

export const dynamic = "force-dynamic";
export default async function TodayPage() {
  const { actor, role, accountId } = await requireAdminSession("/admin/today");
  return <Today key={accountId} actor={actor} role={role} accountId={accountId} />;
}
