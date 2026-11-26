export type Role = 'admin' | 'facility_manager' | 'viewer';
export interface User { id: string; name: string; email: string; role: Role }

export interface BuildingLive {
  buildingId: string; code: string; name: string; type: string; updatedAt: string | null; isStale: boolean;
  powerKw: number; hvacKw: number; lightingKw: number; solarKw: number; waterLpm: number; tankLevelPct: number | null;
  occupancy: number; occupancyTotal: number; temperature: number | null; humidity: number | null; co2: number | null;
  hvacOn: boolean; lightsOn: boolean; hasHVAC: boolean; hasSolar: boolean; hasWater: boolean;
}
export interface CampusLive {
  powerKw: number; hvacKw: number; lightingKw: number; solarKw: number; gridKw: number; waterLpm: number;
  occupancyTotal: number; solarCoveragePct: number; isStale: boolean; updatedAt: string | null;
}
export interface EfficiencyComponents { energy: number | null; hvac: number | null; water: number | null; solar: number | null; waste: number }
export interface Efficiency { score: number; components: EfficiencyComponents; anomalyPenalty: number; wastePct: number; wasteKwhPerDay?: number }

export interface BuildingAnalytics {
  id: string; code: string; name: string; type: string; floors: number; totalAreaSqm: number; maxOccupancy: number;
  hasSolar: boolean; hasHVAC: boolean; status: 'normal' | 'warning' | 'critical'; live: BuildingLive | null;
  currentKw: number; avgKw: number; kwhPerDay: number; todayKwh: number; costPerDay: number; operatingCostTodayInr: number;
  predictedNext24hKwh: number | null; occupancy: number; efficiencyScore: number; efficiencyComponents: EfficiencyComponents;
  openAnomalies: number; wasteKwhPerDay: number; wasteCostPerDay: number; wastePct: number; trendPct: number | null;
  position3D?: { x: number; y: number; z: number }; rank?: number;
}

export interface Overview {
  generatedAt: string;
  live: CampusLive;
  kpis: {
    currentPowerKw: number; todayEnergyKwh: number; todayCostInr: number; todayWaterLiters: number; solarGenerationKw: number;
    solarCoveragePct: number; activeAnomalies: number; predictedNext24hKwh: number | null; efficiencyScore: number;
    todaySolarKwh: number; peakDemandTodayKw: number;
  };
  efficiency: Efficiency;
  anomaliesBySeverity: Record<string, number>;
  buildings: { id: string; code: string; name: string; type: string; status: string; powerKw: number; occupancy: number; efficiencyScore: number; openAnomalies: number }[];
  tariff: { electricityInrPerKwh: number; waterInrPerKl: number };
}

export interface HourlyPoint {
  hourStart: string; totalKwh: number; hvacKwh: number; lightingKwh: number; otherKwh: number; solarKwh: number; gridKwh: number;
  costInr: number; demandKw: number; peakKw: number; avgOccupancy: number; avgTemperature: number;
}
export interface DailyPoint { day: string; totalKwh: number; hvacKwh: number; lightingKwh: number; solarKwh: number; gridKwh: number; costInr: number; peakDemandKw: number }
export interface WaterPoint { hourStart: string; totalLiters: number; avgFlowLpm: number; peakFlowLpm: number; tankLevelPct: number | null }

export type Severity = 'low' | 'medium' | 'high' | 'critical';
export type AnomalyStatus = 'open' | 'investigating' | 'resolved' | 'ignored';
export interface Anomaly {
  _id: string; building: { _id: string; name: string; code: string } | null; sensor?: { sensorId: string; category: string } | null;
  type: string; severity: Severity; status: AnomalyStatus; detectedAt: string; observedValue: number; expectedValue: number;
  deviationPct: number; probableCause: string; recommendedAction: string; detectionMethod: string; resolvedAt?: string;
}
export interface Recommendation {
  _id: string; building: { _id: string; name: string; code: string } | null; title: string; reason: string; priority: 'low' | 'medium' | 'high';
  estimatedEnergySavingKwhPerDay: number; estimatedCostSavingInrPerDay: number; estimatedMonthlySavingInr: number;
  estimatedCo2ReductionKgPerMonth: number; implementationDifficulty: 'easy' | 'moderate' | 'hard'; confidenceScore: number;
  status: 'pending' | 'accepted' | 'dismissed' | 'implemented'; generatedAt: string; sourceAnomaly?: string;
}
export interface AlertItem { _id: string; building?: { name: string; code: string } | null; level: 'info' | 'warning' | 'critical'; message: string; isRead: boolean; createdAt: string }

export interface ForecastPayload {
  resource: 'electricity' | 'water'; horizon: string; buildingId: string | null; generatedAt: string; lastObservation: string | null;
  model: { name: string; metrics: Record<string, number | undefined> }; unit: string;
  forecast: { t: string; value: number; low: number; high: number }[]; totalPredicted: number;
  byBuilding: { buildingId: string; code: string; name: string; total: number }[]; history: { t: string; value: number }[];
}

export interface SimulationResult {
  beforeEnergyKwhPerDay: number; beforeCostInrPerDay: number; afterEnergyKwhPerDay: number; afterCostInrPerDay: number;
  energySavedKwhPerDay: number; costSavedInrPerDay: number; costSavedInrPerMonth: number; co2ReductionKgPerMonth: number;
  energySavedPct: number; costSavedPct: number; beforeWaterLitersPerDay: number; afterWaterLitersPerDay: number;
  waterSavedLitersPerDay: number; waterCostSavedInrPerMonth: number; assumptions: string[];
  breakdown: { buildingId: string; code: string; name: string; beforeKwh: number; afterKwh: number; beforeCostInr: number; afterCostInr: number }[];
}
