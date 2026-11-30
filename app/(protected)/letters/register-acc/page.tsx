import RegisterAccClient from "@/components/RegisterAccClient";
import { requireRoles } from "@/lib/auth";
import { REGISTER_ACC_ROLES } from "@/lib/register-acc-types";

export default async function Page() {
  const user = await requireRoles(REGISTER_ACC_ROLES);
  return <RegisterAccClient user={user}/>;
}
