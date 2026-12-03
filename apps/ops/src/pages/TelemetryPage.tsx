import { useEffect, useRef, useState } from "react";
import { Activity, AlarmClock, Pause, Play, RadioTower, RefreshCcw, Trash2, Wifi, WifiOff } from "lucide-react";
import { CopyValue, DetailGrid, DetailRow, EmptyState, ErrorState, JsonBlock, LoadingState, PageHeader, RefreshButton, SearchField, SelectField, StatusBadge } from "../components/ops";
import { addQuery, dateTime, includesQuery, relativeTime } from "../lib/format";
import { useResource, type Resource } from "../hooks/use-resource";
import type { OpsMarket, TelemetryItem } from "../lib/types";

const classes = ["MarketDO", "ProductDO", "CartDO", "RunDO", "ParticipantDO"];

const CLASS_LABELS: Record<string, string> = {
  MarketDO: "Market zone",
  ProductDO: "Offer",
  CartDO: "Cart",
  RunDO: "Trip",
  ParticipantDO: "Profile",
};

function serviceType(item: TelemetryItem): string {
  return CLASS_LABELS[item.objectClass] ?? "Service";
}

function serviceLabel(item: TelemetryItem, index: number): string {
  const type = serviceType(item);
  const market = item.market ?? "Global";
  return `${type} ${index + 1} · ${market}`;
}

export default function TelemetryPage() {
  const [objectClass, setObjectClass] = useState("");
  const [market, setMarket] = useState("");
  const [presence, setPresence] = useState("");
  const [query, setQuery] = useState("");
  const [selectedKeyState, setSelectedKey] = useState("");
  const markets = useResource<{ markets: OpsMarket[] }>("/ops/api/markets");
  const resource = useResource<{ generatedAt: number; items: TelemetryItem[] }>(addQuery("/ops/api/telemetry", { class: objectClass || undefined, market: market || undefined }));
  const items = (resource.data?.items ?? []).filter((item) => (!presence || String(item.live) === presence) && includesQuery([CLASS_LABELS[item.objectClass] ?? item.objectClass, item.market], query));
  const selectedKey = items.some((item) => `${item.objectClass}:${item.objectName}` === selectedKeyState) ? selectedKeyState : items[0] ? `${items[0].objectClass}:${items[0].objectName}` : "";
  const selected = items.find((item) => `${item.objectClass}:${item.objectName}` === selectedKey) ?? null;
  const detail = useResource<unknown>(selected ? `/ops/api/telemetry/${encodeURIComponent(selected.objectClass)}/${encodeURIComponent(selected.objectName)}` : null);

  return <div className="page-stack">
    <PageHeader title="Service health & events" actions={<RefreshButton loading={resource.loading} onClick={() => { resource.refresh(); detail.refresh(); }} />} />
    <section className="filter-bar"><SearchField value={query} onChange={setQuery} placeholder="Service type or market" /><SelectField label="Type" value={objectClass} onChange={setObjectClass}><option value="">All types</option>{classes.map((item) => <option key={item} value={item}>{CLASS_LABELS[item] ?? item}</option>)}</SelectField><SelectField label="Market" value={market} onChange={setMarket}><option value="">All markets</option>{markets.data?.markets.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</SelectField><SelectField label="Heartbeat" value={presence} onChange={setPresence}><option value="">Any heartbeat</option><option value="true">Live · last 45s</option><option value="false">Stale</option></SelectField></section>
    <div className="master-detail-layout">
      <section className="record-panel master-panel"><div className="panel-heading"><div><h2>Reported live services</h2><span>{resource.data?.items.length ?? 0} live services{resource.data ? ` · generated ${relativeTime(resource.data.generatedAt)}` : ""}</span></div></div>{resource.loading && <LoadingState label="Loading service heartbeats…" />}{resource.error && <ErrorState error={resource.error} onRetry={resource.refresh} />}{!resource.loading && !resource.error && items.length === 0 && <EmptyState title="No matching services" icon={<RadioTower size={24} />} />}{items.length > 0 && <div className="table-scroll"><table className="data-table"><thead><tr><th>Service</th><th>Heartbeat</th><th>Connections</th><th>Last activity</th><th>Alarm</th></tr></thead><tbody>{items.map((item, index) => <tr key={`${item.objectClass}-${item.objectName}`} className={selectedKey === `${item.objectClass}:${item.objectName}` ? "selected" : ""}><td><button className="record-link" type="button" onClick={() => setSelectedKey(`${item.objectClass}:${item.objectName}`)}>{serviceLabel(item, index)}</button><span className="cell-subtitle">{serviceType(item)}</span></td><td><StatusBadge status={item.live} label={item.live ? "Live" : "Stale"} /></td><td>{item.connectionCount}</td><td title={dateTime(item.lastActivityAt)}>{relativeTime(item.lastActivityAt)}</td><td>{item.alarmAt ? <span className="alarm-time"><AlarmClock size={13} />{relativeTime(item.alarmAt)}</span> : "—"}</td></tr>)}</tbody></table></div>}</section>
      <aside className="record-panel detail-panel"><div className="panel-heading"><div><h2>Service inspector</h2></div>{selected && <StatusBadge status={selected.live} label={selected.live ? "Live" : "Stale"} />}</div>{!selected && <EmptyState title="Select a service" />}{selected && <SelectedDetail selected={selected} detail={detail} items={items} />}</aside>
    </div>
  </div>;
}

function SelectedDetail({ selected, detail, items }: { selected: TelemetryItem; detail: Resource<unknown>; items: TelemetryItem[] }) {
  const selectedIndex = items.findIndex((item) => `${item.objectClass}:${item.objectName}` === `${selected.objectClass}:${selected.objectName}`);
  const label = serviceLabel(selected, selectedIndex);
  return <div className="detail-stack"><div className="detail-title-row"><div><span className="subtle-label">{serviceType(selected)}</span><CopyValue value={label} display={label} /></div></div><DetailGrid><DetailRow label="Market">{selected.market ?? "—"}</DetailRow><DetailRow label="Connections">{selected.connectionCount}</DetailRow><DetailRow label="Last activity">{dateTime(selected.lastActivityAt)}</DetailRow><DetailRow label="Reported">{dateTime(selected.reportedAt)}</DetailRow><DetailRow label="Next alarm">{dateTime(selected.alarmAt)}</DetailRow></DetailGrid><section className="detail-section"><div className="detail-section-heading"><h3>Telemetry</h3>{detail.loading && <Activity size={16} className="spinning" />}</div>{detail.error && <ErrorState title="Diagnostics unavailable" error={detail.error} onRetry={detail.refresh} />}{detail.data !== null && <JsonBlock value={detail.data} />}</section><LiveObserver key={`${selected.objectClass}:${selected.objectName}`} item={selected} label={label} /></div>;
}

interface ObserverEvent {
  id: number;
  receivedAt: number;
  payload: string;
}

function LiveObserver({ item, label }: { item: TelemetryItem; label: string }) {
  const [connectionState, setConnectionState] = useState<{ revision: number; status: "connecting" | "open" | "closed" | "error" }>({ revision: 0, status: "connecting" });
  const [events, setEvents] = useState<ObserverEvent[]>([]);
  const [paused, setPaused] = useState(false);
  const [revision, setRevision] = useState(0);
  const connection = connectionState.revision === revision ? connectionState.status : "connecting";
  const pausedRef = useRef(paused);
  const nextId = useRef(1);
  useEffect(() => { pausedRef.current = paused; }, [paused]);

  useEffect(() => {
    const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
    const socket = new WebSocket(`${protocol}//${window.location.host}/ops/api/telemetry/${encodeURIComponent(item.objectClass)}/${encodeURIComponent(item.objectName)}/ws`);
    socket.onopen = () => setConnectionState({ revision, status: "open" });
    socket.onerror = () => setConnectionState({ revision, status: "error" });
    socket.onclose = () => setConnectionState((current) => current.revision === revision && current.status === "error" ? current : { revision, status: "closed" });
    socket.onmessage = (event) => {
      if (pausedRef.current) return;
      const payload = typeof event.data === "string" ? event.data : "Binary event payload";
      setEvents((current) => [{ id: nextId.current++, receivedAt: Date.now(), payload }, ...current].slice(0, 100));
    };
    return () => socket.close();
  }, [item.objectClass, item.objectName, revision]);

  return <section className="detail-section observer-panel"><div className="detail-section-heading"><div><h3>Live event stream · {label}</h3></div><StatusBadge status={connection === "open" ? "live" : connection} label={connection === "open" ? "Connected" : connection} /></div><div className="observer-actions"><button className="secondary-button compact-button" type="button" onClick={() => setPaused((value) => !value)}>{paused ? <Play size={14} /> : <Pause size={14} />}{paused ? "Resume" : "Pause"}</button><button className="secondary-button compact-button" type="button" onClick={() => setRevision((value) => value + 1)}><RefreshCcw size={14} />Reconnect</button><button className="icon-button" type="button" aria-label="Clear observed events" disabled={events.length === 0} onClick={() => setEvents([])}><Trash2 size={15} /></button></div><div className="observer-status">{connection === "open" ? <Wifi size={14} /> : <WifiOff size={14} />}<span>{paused ? "Message rendering is paused; the socket remains attached." : connection === "open" ? "Listening for live service events." : `Observer ${connection}.`}</span></div>{events.length === 0 ? <EmptyState title={paused ? "Observer paused" : "No events observed yet"} /> : <ol className="event-stream">{events.map((event) => <li key={event.id}><time>{dateTime(event.receivedAt)}</time><pre>{formatPayload(event.payload)}</pre></li>)}</ol>}</section>;
}

function formatPayload(payload: string): string {
  try {
    return JSON.stringify(JSON.parse(payload) as unknown, null, 2);
  } catch {
    return payload;
  }
}
