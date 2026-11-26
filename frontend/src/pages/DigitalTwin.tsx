import { Component, ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Canvas, useFrame } from '@react-three/fiber';
import { Html, OrbitControls } from '@react-three/drei';
import * as THREE from 'three';
import { Box, Droplets, Flame, Lightbulb, Sun, Thermometer, Users, Zap } from 'lucide-react';
import { useApi } from '../api/useApi';
import { useLive } from '../realtime/LiveProvider';
import type { Anomaly, BuildingAnalytics, Overview } from '../api/types';
import { Card, Empty, ErrorBox, PageHeader, ScoreRing, SeverityBadge, Spinner, StatusDot } from '../components/ui';
import { fmt, inr, STATUS_COLOR, typeLabel } from '../lib/format';

const SCALE = 0.1; // metres -> scene units
const TYPE_COLOR: Record<string, string> = {
  academic: '#64748b', cs_block: '#3b82f6', engineering_block: '#0ea5e9', library: '#8b5cf6', hostel: '#14b8a6', canteen: '#f97316', auditorium: '#ec4899',
};

function BuildingMesh({ b, selected, onSelect }: { b: BuildingAnalytics; selected: boolean; onSelect: () => void }) {
  const mat = useRef<THREE.MeshStandardMaterial>(null);
  const side = Math.max(Math.sqrt(b.totalAreaSqm / Math.max(b.floors, 1)) * SCALE, 1.3);
  const w = side * 1.1;
  const d = side * 0.8;
  const h = Math.max(b.floors * 0.4, 0.5);
  const pos = b.position3D ?? { x: 0, y: 0, z: 0 };
  const base = new THREE.Color(TYPE_COLOR[b.type] ?? '#64748b');
  const statusColor = new THREE.Color(STATUS_COLOR[b.status]);
  // Normal buildings keep their type colour; warning/critical tint towards the status colour.
  const color = b.status === 'normal' ? base : base.clone().lerp(statusColor, b.status === 'critical' ? 0.85 : 0.6);

  useFrame(({ clock }) => {
    if (!mat.current) return;
    if (b.status === 'critical') mat.current.emissiveIntensity = 0.5 + 0.4 * Math.sin(clock.elapsedTime * 4); // pulsing red glow
    else if (b.status === 'warning') mat.current.emissiveIntensity = 0.25;
    else mat.current.emissiveIntensity = selected ? 0.25 : 0.05;
  });

  return (
    <group position={[pos.x * SCALE, 0, pos.z * SCALE]}>
      <mesh position={[0, h / 2, 0]} onClick={(e) => { e.stopPropagation(); onSelect(); }} onPointerOver={() => (document.body.style.cursor = 'pointer')} onPointerOut={() => (document.body.style.cursor = 'auto')} castShadow>
        <boxGeometry args={[w, h, d]} />
        <meshStandardMaterial ref={mat} color={color} emissive={b.status === 'normal' ? (selected ? '#10b981' : '#000000') : STATUS_COLOR[b.status]} emissiveIntensity={0.1} roughness={0.55} metalness={0.1} />
      </mesh>
      {selected && (
        <mesh position={[0, 0.02, 0]} rotation={[-Math.PI / 2, 0, 0]}>
          <ringGeometry args={[Math.max(w, d) * 0.75, Math.max(w, d) * 0.82, 48]} />
          <meshBasicMaterial color="#10b981" />
        </mesh>
      )}
      {b.hasSolar && (
        <mesh position={[0, h + 0.05, 0]} rotation={[-0.35, 0, 0]}>
          <boxGeometry args={[w * 0.8, 0.05, d * 0.6]} />
          <meshStandardMaterial color="#1e3a8a" metalness={0.6} roughness={0.25} />
        </mesh>
      )}
      {b.live?.hasWater && b.type === 'hostel' && (
        <mesh position={[w / 2 + 0.35, 0.5, 0]}>
          <cylinderGeometry args={[0.28, 0.28, 1, 20]} />
          <meshStandardMaterial color="#06b6d4" transparent opacity={0.8} />
        </mesh>
      )}
      <Html position={[0, h + 0.55, 0]} center distanceFactor={14} style={{ pointerEvents: 'none' }}>
        <div className="whitespace-nowrap rounded bg-slate-900/85 px-1.5 py-0.5 text-[10px] font-medium text-white shadow">
          <span className="mr-1 inline-block h-1.5 w-1.5 rounded-full" style={{ background: STATUS_COLOR[b.status] }} />{b.code}
        </div>
      </Html>
    </group>
  );
}

function Scene({ buildings, selectedId, onSelect }: { buildings: BuildingAnalytics[]; selectedId: string | null; onSelect: (id: string | null) => void }) {
  return (
    <>
      <color attach="background" args={['#0b1220']} />
      <fog attach="fog" args={['#0b1220', 18, 40]} />
      <ambientLight intensity={0.55} />
      <directionalLight position={[10, 14, 8]} intensity={1.1} castShadow />
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[3, -0.01, 4.5]} onClick={() => onSelect(null)} receiveShadow>
        <planeGeometry args={[40, 40]} />
        <meshStandardMaterial color="#111c2e" />
      </mesh>
      <gridHelper args={[40, 40, '#1e293b', '#16213a']} position={[3, 0, 4.5]} />
      {buildings.map((b) => <BuildingMesh key={b.id} b={b} selected={b.id === selectedId} onSelect={() => onSelect(b.id)} />)}
      <OrbitControls target={[3, 0.5, 4.5]} maxPolarAngle={Math.PI / 2.15} minDistance={6} maxDistance={30} enableDamping />
    </>
  );
}

class WebGLBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    if (this.state.failed) {
      return <div className="flex h-full items-center justify-center p-6 text-center text-sm text-slate-400">The 3D view could not start (WebGL is unavailable in this browser). Use the building list on the right.</div>;
    }
    return this.props.children;
  }
}

function Metric({ icon, label, value, color }: { icon: ReactNode; label: string; value: ReactNode; color?: string }) {
  return (
    <div className="rounded-lg border border-slate-200 p-2 dark:border-slate-800">
      <div className="flex items-center gap-1.5 text-[11px] text-slate-500"><span style={{ color }}>{icon}</span>{label}</div>
      <div className="mt-0.5 text-sm font-semibold">{value}</div>
    </div>
  );
}

function BuildingPanel({ b }: { b: BuildingAnalytics }) {
  const live = useLive();
  const l = live.buildings[b.id] ?? b.live;
  const detail = useApi<{ weeklyKwh: number; weeklyCostInr: number; anomalies: Anomaly[] }>(`/buildings/${b.id}`, [b.id], { refreshOn: ['anomaly:new', 'anomaly:updated'] });
  return (
    <div className="space-y-3">
      <div className="flex items-start justify-between">
        <div>
          <h2 className="text-base font-semibold">{b.name}</h2>
          <div className="text-xs text-slate-500">{typeLabel(b.type)} · {b.floors} floors · {fmt(b.totalAreaSqm)} m²</div>
          <div className="mt-1"><StatusDot status={b.status} /></div>
        </div>
        <ScoreRing score={b.efficiencyScore} size={72} label="efficiency" />
      </div>
      {b.status !== 'normal' && (
        <div className="rounded-lg bg-red-500/10 p-2 text-xs text-red-500">{b.openAnomalies} open anomal{b.openAnomalies === 1 ? 'y' : 'ies'} - see below</div>
      )}
      <div className="grid grid-cols-2 gap-2">
        <Metric icon={<Zap className="h-3 w-3" />} label="Electricity now" value={`${fmt(l?.powerKw ?? b.currentKw, 1)} kW`} color="#10b981" />
        <Metric icon={<Droplets className="h-3 w-3" />} label="Water now" value={l?.hasWater ? `${fmt(l.waterLpm, 1)} L/min${l.tankLevelPct != null ? ` · tank ${fmt(l.tankLevelPct)}%` : ''}` : 'n/a'} color="#06b6d4" />
        <Metric icon={<Thermometer className="h-3 w-3" />} label="Temperature" value={l?.temperature != null ? `${fmt(l.temperature, 1)} °C` : '-'} color="#f97316" />
        <Metric icon={<Users className="h-3 w-3" />} label="Occupancy" value={`${fmt(l?.occupancy ?? b.occupancy, 0)} people (avg/room)`} color="#8b5cf6" />
        <Metric icon={<Flame className="h-3 w-3" />} label="HVAC" value={b.hasHVAC ? (l?.hvacOn ? `ON · ${fmt(l.hvacKw, 1)} kW` : 'OFF') : 'No HVAC'} color="#38bdf8" />
        <Metric icon={<Lightbulb className="h-3 w-3" />} label="Lighting" value={l?.lightsOn ? `ON · ${fmt(l.lightingKw, 1)} kW` : 'OFF'} color="#fbbf24" />
        <Metric icon={<Sun className="h-3 w-3" />} label="Solar generation" value={b.hasSolar ? `${fmt(l?.solarKw ?? 0, 1)} kW` : 'No solar'} color="#f59e0b" />
        <Metric icon={<Box className="h-3 w-3" />} label="Operating cost today" value={inr(b.operatingCostTodayInr)} color="#64748b" />
      </div>
      <div className="grid grid-cols-3 gap-2 text-center">
        <div className="rounded-lg bg-slate-100 p-2 dark:bg-slate-800/60"><div className="text-[10px] text-slate-500">Today</div><div className="text-sm font-semibold">{fmt(b.todayKwh)} kWh</div></div>
        <div className="rounded-lg bg-slate-100 p-2 dark:bg-slate-800/60"><div className="text-[10px] text-slate-500">Last 7 days</div><div className="text-sm font-semibold">{detail.data ? `${fmt(detail.data.weeklyKwh)} kWh` : '...'}</div></div>
        <div className="rounded-lg bg-slate-100 p-2 dark:bg-slate-800/60"><div className="text-[10px] text-slate-500">Predicted 24 h</div><div className="text-sm font-semibold">{b.predictedNext24hKwh == null ? '-' : `${fmt(b.predictedNext24hKwh)} kWh`}</div></div>
      </div>
      <div className="text-xs text-slate-500">Est. avoidable waste: <b>{fmt(b.wasteKwhPerDay, 1)} kWh/day</b> ({inr(b.wasteCostPerDay)}/day, {fmt(b.wastePct, 1)}% of energy)</div>
      {detail.data?.anomalies.slice(0, 3).map((a) => (
        <div key={a._id} className="rounded-lg border border-slate-200 p-2 text-xs dark:border-slate-800">
          <div className="mb-1 flex items-center justify-between"><span className="font-medium">{typeLabel(a.type)}</span><SeverityBadge severity={a.severity} /></div>
          <div className="text-slate-500">{a.probableCause}</div>
          <div className="mt-1">Observed <b>{fmt(a.observedValue, 1)}</b> vs expected <b>{fmt(a.expectedValue, 1)}</b> ({a.deviationPct > 0 ? '+' : ''}{fmt(a.deviationPct)}%)</div>
        </div>
      ))}
      <Link to={`/buildings/${b.id}`} className="btn-primary w-full">Open full analytics</Link>
    </div>
  );
}

export default function DigitalTwin() {
  const list = useApi<{ buildings: BuildingAnalytics[] }>('/buildings', [], { pollMs: 20000, refreshOn: ['building:status', 'anomaly:new', 'anomaly:updated', 'efficiency:updated'] });
  const overview = useApi<Overview>('/dashboard/overview', [], { pollMs: 60000 });
  const live = useLive();
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const buildings = useMemo(() => list.data?.buildings ?? [], [list.data]);
  useEffect(() => {
    if (!selectedId && buildings.length) {
      // pre-select the building that needs attention first, else the biggest consumer
      const worst = [...buildings].sort((a, b) => b.openAnomalies - a.openAnomalies || b.kwhPerDay - a.kwhPerDay)[0];
      setSelectedId(worst.id);
    }
  }, [buildings, selectedId]);

  if (list.loading && !list.data) return <Spinner />;
  if (list.error && !list.data) return <ErrorBox message={list.error} onRetry={list.reload} />;
  const selected = buildings.find((b) => b.id === selectedId) ?? null;
  const campusKw = live.campus && !live.campus.isStale ? live.campus.powerKw : overview.data?.kpis.currentPowerKw ?? 0;

  return (
    <>
      <PageHeader title="Digital twin" subtitle="Click a building to inspect its live state. Colour shows status: normal, warning (yellow) or critical (pulsing red)."
        actions={
          <div className="flex items-center gap-4 text-xs">
            <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-full bg-emerald-500" /> Normal</span>
            <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-full bg-amber-500" /> Warning</span>
            <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-full bg-red-500" /> Critical</span>
          </div>
        } />
      <div className="grid gap-4 xl:grid-cols-[1fr_360px]">
        <div className="card relative h-[560px] overflow-hidden !p-0">
          {buildings.length === 0 ? <Empty title="No buildings found" hint="Run `npm run seed` to create the campus." /> : (
            <WebGLBoundary>
              <Canvas shadows camera={{ position: [9, 8.5, 13], fov: 45 }}>
                <Scene buildings={buildings} selectedId={selectedId} onSelect={setSelectedId} />
              </Canvas>
            </WebGLBoundary>
          )}
          <div className="pointer-events-none absolute left-3 top-3 rounded-lg bg-slate-900/80 p-3 text-white">
            <div className="text-[10px] uppercase tracking-wide text-slate-400">Campus efficiency</div>
            <div className="text-2xl font-bold">{overview.data ? fmt(overview.data.kpis.efficiencyScore) : '-'}<span className="text-sm font-normal text-slate-400"> / 100</span></div>
            <div className="mt-1 text-xs text-slate-300">{fmt(campusKw, 1)} kW now · {overview.data?.kpis.activeAnomalies ?? 0} active anomalies</div>
          </div>
        </div>
        <Card>
          {selected ? <BuildingPanel b={selected} /> : <Empty title="Select a building" hint="Click any building in the 3D view or list." />}
        </Card>
      </div>
      <Card title="All buildings" className="mt-4">
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
          {buildings.map((b) => (
            <button key={b.id} onClick={() => setSelectedId(b.id)} className={`rounded-lg border p-2 text-left text-sm transition ${b.id === selectedId ? 'border-brand-500 bg-brand-50 dark:bg-brand-900/20' : 'border-slate-200 hover:bg-slate-50 dark:border-slate-800 dark:hover:bg-slate-800/50'}`}>
              <div className="flex items-center justify-between"><span className="font-medium">{b.name}</span><StatusDot status={b.status} label={false} /></div>
              <div className="mt-0.5 text-xs text-slate-500">{fmt(live.buildings[b.id]?.powerKw ?? b.currentKw, 1)} kW · efficiency {fmt(b.efficiencyScore)}</div>
            </button>
          ))}
        </div>
      </Card>
    </>
  );
}
