import { redirect } from "next/navigation";
import CorrespondenceScreen from "@/components/CorrespondenceScreen";
import { requireUser } from "@/lib/auth";
import { canHandleSecretariat, SECRETARIAT_SECTIONS } from "@/lib/correspondence-workflow";

export default async function Page({ searchParams }: { searchParams: { bagian?: string | string[] } }) {
  const user = await requireUser();
  if (!canHandleSecretariat(user)) redirect("/dashboard?forbidden=1");
  const section = SECRETARIAT_SECTIONS.find(item => item.slug === searchParams.bagian) ?? SECRETARIAT_SECTIONS[0];
  return <CorrespondenceScreen key={section.slug} view={section.direction} user={user} secretariatWorkspace/>;
}
