import { requireAdminSession } from "../../../lib/admin-auth";
import Directory from "./directory";
export const dynamic = "force-dynamic";
export default async function HostDirectoryPage() {
  const session = await requireAdminSession("/admin/host-directory", "accounts.manage");
  return <Directory actor={session.actor} role={session.role} />;
}
