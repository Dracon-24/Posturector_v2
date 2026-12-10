export type DeviceState = 'DISARMED' | 'CALIBRATING' | 'READY' | 'MONITORING' | 'TESTING' | 'FAULT';
export interface HardwareSample {
  sensorFresh?: boolean; sampleAgeMs?: number; lastSampleUs?: number;
  readFailures?: number; recoveries?: number; sensorIssue?: string;
  axisMapping?: 'lumbar-roll-pitch-v1' | 'lumbar-upright-v2';
  algorithm?: 'esp32-adaptive-v1'; adaptiveMode?: 'PRODUCTION' | 'DEMO';
  feedbackMode?: 'NORMAL' | 'PERSISTENT' | 'HIGH_PERSISTENCE';
  calibrationId?: number; calibrationDurationMs?: number; eventDrops?: number; persistenceMs?: number;
  v: 1; type: 'sample'; bootId: string; seq: number; tUs: number;
  who: number; address: number; state: DeviceState; policy: 'posture' | 'bench'; fault: string;
  pitch: number; roll: number; basePitch: number; baseRoll: number;
  pitchStd: number; rollStd: number; pitchDeviation: number; rollDeviation: number;
  pitchThreshold: number; rollThreshold: number; stable: boolean; observing: boolean;
  pwm: number; motorSignalLevel: number; calibrationProgress: number; calibrationSamples: number;
  feedbackCount: number; corrections: number; lastCommand: number; rateHz: number;
  aG: [number, number, number]; gDps: [number, number, number];
}
export interface HardwareAck { v: 1; type: 'ack'; bootId: string; id: number; ok: boolean; reason: string; }
export interface HardwareVerification { v: 1; type: 'verification'; bootId: string; passed: boolean; checked: number; failures: number; maxError: number; }
export interface AdaptiveAxis {
  features: number[]; short: number[]; long: number[]; combined: number; evidence: number; adjustment: number;
  sufficient: boolean; severe: boolean; unstable: boolean; deterioration: boolean;
}
export interface HardwareAdaptive {
  v: 1; type: 'adaptive'; bootId: string; seq: number; tUs: number; mode: 'PRODUCTION' | 'DEMO';
  feedbackMode: 'NORMAL' | 'PERSISTENT' | 'HIGH_PERSISTENCE'; reassertMs: number;
  validSamples: number; responseCount: number; observationMs: number; axes: [AdaptiveAxis, AdaptiveAxis];
}
export interface HardwareEvent {
  v: 1; type: 'event'; bootId: string; id: number; feedbackId: number;
  kind: 'feedback' | 'correction' | 'axis_start' | 'axis_corrected' | 'censored' | 'calibration';
  axis: 'pitch' | 'roll' | 'overall'; tUs: number; startUs: number; responseSec: number;
  direction: 'forward' | 'backward' | 'left' | 'right' | 'neutral'; initialDeviation: number; finalDeviation: number;
}
const states = new Set(['DISARMED', 'CALIBRATING', 'READY', 'MONITORING', 'TESTING', 'FAULT']);
const object = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const integer = (v: unknown): v is number => finite(v) && Number.isSafeInteger(v) && v >= 0;
export function parseHardwareLine(line: string): HardwareSample | HardwareAck | HardwareAdaptive | HardwareEvent | HardwareVerification | null {
  if (line.length > 2048) return null;
  let v: unknown; try { v = JSON.parse(line); } catch { return null; }
  if (!object(v) || v.v !== 1 || typeof v.bootId !== 'string' || !/^[a-f0-9]{16}$/.test(v.bootId)) return null;
  if (v.type === 'ack') {
    return integer(v.id) && v.id > 0 && typeof v.ok === 'boolean' && typeof v.reason === 'string' && v.reason.length <= 80
      ? v as unknown as HardwareAck : null;
  }
  if(v.type==='verification')return typeof v.passed==='boolean' && integer(v.checked) && integer(v.failures) && finite(v.maxError) && v.maxError>=0 ? v as unknown as HardwareVerification : null;
  if (v.type === 'adaptive') {
    if (!integer(v.seq) || !integer(v.tUs) || !integer(v.validSamples) || !integer(v.responseCount) ||
      !finite(v.observationMs) || v.observationMs < 0 || !['PRODUCTION','DEMO'].includes(String(v.mode)) ||
      !['NORMAL','PERSISTENT','HIGH_PERSISTENCE'].includes(String(v.feedbackMode)) || ![0,3000,6000].includes(Number(v.reassertMs)) ||
      !Array.isArray(v.axes) || v.axes.length !== 2) return null;
    for (const axis of v.axes) {
      if (!object(axis) || ![axis.features,axis.short,axis.long].every(a => Array.isArray(a) && a.length === 5 && a.every(n => finite(n) && n >= 0 && n <= 1)) ||
        ![axis.combined,axis.evidence].every(n => finite(n) && n >= 0 && n <= 1) || !finite(axis.adjustment) || axis.adjustment < 0 || axis.adjustment > 3 ||
        ![axis.sufficient,axis.severe,axis.unstable,axis.deterioration].every(n => typeof n === 'boolean')) return null;
    }
    return v as unknown as HardwareAdaptive;
  }
  if (v.type === 'event') {
    if (!integer(v.id) || v.id === 0 || !integer(v.feedbackId) || !integer(v.tUs) || !integer(v.startUs) || v.startUs > v.tUs ||
      !['feedback','correction','axis_start','axis_corrected','censored','calibration'].includes(String(v.kind)) ||
      !['pitch','roll','overall'].includes(String(v.axis)) || !['forward','backward','left','right','neutral'].includes(String(v.direction)) ||
      ![v.responseSec,v.initialDeviation,v.finalDeviation].every(n => finite(n) && n >= 0) ||
      Math.abs(Number(v.responseSec) - (Number(v.tUs)-Number(v.startUs))/1e6) > .000002) return null;
    return v as unknown as HardwareEvent;
  }
  if (v.type !== 'sample' || !states.has(String(v.state)) || !['posture', 'bench'].includes(String(v.policy))) return null;
  if (v.axisMapping !== undefined && !['lumbar-roll-pitch-v1','lumbar-upright-v2'].includes(String(v.axisMapping))) return null;
  if (![v.seq,v.tUs,v.lastCommand,v.calibrationSamples,v.feedbackCount,v.corrections].every(integer)) return null;
  if (![v.pitch,v.roll,v.basePitch,v.baseRoll,v.pitchStd,v.rollStd,v.pitchDeviation,v.rollDeviation,
    v.pitchThreshold,v.rollThreshold,v.pwm,v.calibrationProgress,v.rateHz].every(finite)) return null;
  if (![v.aG,v.gDps].every(a => Array.isArray(a) && a.length === 3 && a.every(finite))) return null;
  const knownIdentity=(v.who===0x70||v.who===0x71||v.who===0x73)&&(v.address===0x68||v.address===0x69);
  // Initialization failures must remain observable, never accepted as working telemetry.
  const safeIdentityFault=(v.state==='FAULT'&&typeof v.fault==='string'&&v.fault.length>0 || v.sensorFresh===false&&typeof v.sensorIssue==='string'&&v.sensorIssue.length>0)&&
    v.pwm===0&&v.motorSignalLevel===0&&v.who===0&&v.address===0;
  const safeRecoveringIdentity=v.sensorFresh===false&&v.pwm===0&&v.motorSignalLevel===0&&
    integer(v.who)&&Number(v.who)<=255&&(v.address===0||v.address===0x68||v.address===0x69)&&
    typeof v.sensorIssue==='string'&&v.sensorIssue.length>0;
  if(!knownIdentity&&!safeIdentityFault&&!safeRecoveringIdentity)return null;
  if (typeof v.fault !== 'string' || v.fault.length > 48 || typeof v.stable !== 'boolean' || typeof v.observing !== 'boolean') return null;
  if (!integer(v.pwm) || v.pwm > 255 || Number(v.calibrationProgress) < 0 || Number(v.calibrationProgress) > 1 ||
      Number(v.pitchStd) < 0 || Number(v.rollStd) < 0 || Number(v.pitchDeviation) < 0 || Number(v.rollDeviation) < 0 ||
      Number(v.pitchThreshold) <= 0 || Number(v.rollThreshold) <= 0 || Number(v.rateHz) < 0) return null;
  if(v.motorSignalLevel!==0&&v.motorSignalLevel!==1)return null;
  if(v.sensorFresh!==undefined && (typeof v.sensorFresh!=='boolean'||
    ![v.sampleAgeMs,v.lastSampleUs,v.readFailures,v.recoveries].every(integer)||
    typeof v.sensorIssue!=='string'||v.sensorIssue.length>48||(!v.sensorFresh&&(v.pwm!==0||v.motorSignalLevel!==0))))return null;
  if (v.algorithm !== undefined && (v.algorithm !== 'esp32-adaptive-v1' || !['PRODUCTION','DEMO'].includes(String(v.adaptiveMode)) ||
    !['NORMAL','PERSISTENT','HIGH_PERSISTENCE'].includes(String(v.feedbackMode)) ||
    ![v.calibrationId,v.calibrationDurationMs,v.eventDrops,v.persistenceMs].every(integer))) return null;
  if (Math.abs(Number(v.pitch)) > 180 || Math.abs(Number(v.roll)) > 180 ||
      (v.aG as number[]).some(n=>Math.abs(n)>2.01) || (v.gDps as number[]).some(n=>Math.abs(n)>250.2)) return null;
  // A device must never advertise active motor output outside MONITORING.
  if (v.state !== 'MONITORING' && v.state !== 'TESTING' && v.pwm !== 0) return null;
  return v as unknown as HardwareSample;
}

/** Bounded framing: a malformed/overlong line is discarded up to its newline. */
export class HardwareLineBuffer {
  private line = ''; private dropping = false;
  push(chunk: string): string[] {
    const lines: string[] = [];
    for (const char of chunk) {
      if (char === '\n') { if (!this.dropping && this.line) lines.push(this.line); this.line='';this.dropping=false; }
      else if (char !== '\r' && !this.dropping) {
        if (this.line.length < 2048) this.line += char;
        else { this.line='';this.dropping=true; }
      }
    }
    return lines;
  }
}
