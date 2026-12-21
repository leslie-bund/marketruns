import { PageHeader } from "../components/ops";
import ReservedGoodsPanel from "../components/ReservedGoodsPanel";
import VocabularyPanel from "../components/VocabularyPanel";
import { useOpsUser } from "../lib/ops-context";

export default function DictionaryPage() {
  const user = useOpsUser();
  return <div className="page-stack">
    <PageHeader title="Shop Item dictionary" />
    <VocabularyPanel canManage={user.role !== "viewer"} />
    <ReservedGoodsPanel canManage={user.role !== "viewer"} isAdmin={user.role === "admin"} />
  </div>;
}
