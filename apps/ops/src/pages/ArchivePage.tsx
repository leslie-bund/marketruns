import ArchiveQueuePanel from "../components/ArchiveQueuePanel";
import { PageHeader } from "../components/ops";

export default function ArchivePage() {
  return <div className="page-stack">
    <PageHeader title="Archive queue" />
    <ArchiveQueuePanel />
  </div>;
}
