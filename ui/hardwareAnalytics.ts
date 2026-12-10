import type { HardwareSample, HardwareSession } from '../services/hardwareApi';
import type { HistoricalSessionTrend, HistoricalSummary, HistoricalTrends } from '../services/historyTypes';
import type { HardwareEvent } from '../backend/src/hardware/protocol';

type PostureDirection = HardwareEvent['direction'];

export const hardwareDirectionNote = 'Older recordings keep their recorded axes. lumbar-roll-pitch-v1 swaps sensor pitch/roll; lumbar-upright-v2 additionally subtracts 90° from pitch and reverses roll so right is positive. Confirm signs after mounting. Baseline response times are estimated from consecutive packets; adaptive records use device events. This is not isolated spinal-joint measurement.';
export const consecutive = (a: HardwareSample, b: HardwareSample) => a.bootId === b.bootId && b.seq === a.seq + 1 && b.tUs > a.tUs && b.tUs - a.tUs <= 100000;
const wrap = (v: number) => ((v + 180) % 360 + 360) % 360 - 180;
export function hardwareDirection(p: HardwareSample): PostureDirection {
  const pitch = p.pitchDeviation > p.pitchThreshold, roll = p.rollDeviation > p.rollThreshold;
  if (!pitch && !roll) return 'neutral';
  if (pitch && (!roll || p.pitchDeviation >= p.rollDeviation)) return wrap(p.pitch - p.basePitch) >= 0 ? 'forward' : 'backward';
  return wrap(p.roll - p.baseRoll) >= 0 ? 'right' : 'left';
}
export interface ObservedFeedback { index: number; seconds: number; direction: PostureDirection; deviation: number; }
export interface ObservedCorrection { start: ObservedFeedback; index: number; seconds: number; responseTime: number; finalDeviation: number; }
export function analyzeHardwareSession(session: HardwareSession) {
  let observedMs = 0, goodMs = 0, poorMs = 0, stableMs = 0, longestGoodMs = 0, run = 0;
  let pending: ObservedFeedback | null = null;
  const feedback: ObservedFeedback[] = [], corrections: ObservedCorrection[] = [];
  const directions = { forward: 0, backward: 0, left: 0, right: 0 };
  const first = session.samples[0];
  session.samples.forEach((p, index) => {
    const previous = session.samples[index - 1], next = session.samples[index + 1];
    const connected = !!previous && consecutive(previous, p);
    if (!connected) { pending = null; run = 0; }
    const seconds = first ? (p.tUs - first.tUs) / 1e6 : 0;
    if (connected && (p.feedbackCount < previous.feedbackCount || p.feedbackCount > previous.feedbackCount + 1 || p.corrections < previous.corrections || p.corrections > previous.corrections + 1)) pending = null;
    if (connected && p.feedbackCount === previous.feedbackCount + 1 && p.observing) {
      pending = { index, seconds, direction: hardwareDirection(p), deviation: Math.max(p.pitchDeviation, p.rollDeviation) };
      feedback.push(pending);
      if (pending.direction !== 'neutral') directions[pending.direction]++;
    }
    if (connected && p.corrections === previous.corrections + 1 && !p.observing && pending) {
      if (p.pitchDeviation <= p.pitchThreshold && p.rollDeviation <= p.rollThreshold)
        corrections.push({ start: pending, index, seconds, responseTime: seconds - pending.seconds, finalDeviation: Math.max(p.pitchDeviation, p.rollDeviation) });
      pending = null;
    }
    if (next && consecutive(p, next)) {
      const ms = (next.tUs - p.tUs) / 1000;
      observedMs += ms;
      if (p.stable) stableMs += ms;
      if (p.pitchDeviation <= p.pitchThreshold && p.rollDeviation <= p.rollThreshold) {
        goodMs += ms; run += ms; longestGoodMs = Math.max(longestGoodMs, run);
      } else { poorMs += ms; run = 0; }
    } else run = 0;
  });
  const exact = session.algorithm === 'esp32-adaptive-v1' && Array.isArray(session.events);
  if (exact) {
    feedback.length = 0; corrections.length = 0;
    Object.assign(directions, { forward: 0, backward: 0, left: 0, right: 0 });
    const starts = new Map<number, ObservedFeedback>();
    let lastId = 0;
    for (const event of session.events ?? []) {
      if (event.id <= lastId || event.bootId !== first?.bootId) continue;
      lastId = event.id;
      const seconds = Math.max(0, (event.tUs - first.tUs) / 1e6);
      if (event.kind === 'feedback' && event.axis === 'overall') {
        const start = { index: event.id, seconds, direction: event.direction, deviation: event.initialDeviation };
        feedback.push(start); starts.set(event.id, start);
        if (event.direction !== 'neutral') directions[event.direction]++;
      }
      if (event.kind === 'censored' && event.axis === 'overall') starts.delete(event.feedbackId);
      if (event.kind === 'correction' && event.axis === 'overall') {
        const start = starts.get(event.feedbackId);
        if (start) {
          corrections.push({ start, index: event.id, seconds, responseTime: event.responseSec, finalDeviation: event.finalDeviation });
          starts.delete(event.feedbackId);
        }
      }
    }
  }
  const completeFeedbackCoverage = feedback.length === session.feedbackCount && feedback.every(e => e.direction !== 'neutral');
  const completeResponseCoverage = corrections.length === session.corrections;
  const observedMean = corrections.length ? corrections.reduce((n, p) => n + p.responseTime, 0) / corrections.length : null;
  const elapsedMs = session.startedUs !== undefined && session.endedUs !== undefined
    ? (session.endedUs - session.startedUs) / 1000 : session.endTime - session.startTime;
  return { timingSource: exact ? 'firmware-events' as const : 'sample-edges' as const, observedMs, goodMs, poorMs, stableMs, unstableMs: observedMs - stableMs, longestGoodMs, feedback, corrections, directions,
    consistency: observedMs ? goodMs / observedMs * 100 : null, completeFeedbackCoverage, completeResponseCoverage, observedMean,
    averageCorrectionTime: completeResponseCoverage ? observedMean : null,
    unknownMs: Math.max(0, elapsedMs - observedMs) };
}
export function hardwareTrend(session: HardwareSession): HistoricalSessionTrend {
  const a = analyzeHardwareSession(session);
  const directionCorrectionTimes = { forward: null, backward: null, left: null, right: null } as Record<'forward' | 'backward' | 'left' | 'right', number | null>;
  for (const d of ['forward', 'backward', 'left', 'right'] as const) {
    const responses = a.corrections.filter(c => c.start.direction === d);
    if (a.completeResponseCoverage && a.completeFeedbackCoverage && responses.length) directionCorrectionTimes[d] = responses.reduce((s, r) => s + r.responseTime, 0) / responses.length;
  }
  return { id: session.id, startTime: session.startTime, endTime: session.endTime, monitoredDuration: a.observedMs,
    sampleCount: session.sampleCount, actualSamplingRate: session.actualAcceptedRate, consistency: a.consistency ?? 0,
    averageCorrectionTime: a.averageCorrectionTime, feedbackEvents: session.feedbackCount, completedCorrections: session.corrections,
    completionRate: session.feedbackCount ? session.corrections / session.feedbackCount * 100 : 0,
    timeInGoodPosture: a.goodMs, timeInPoorPosture: a.poorMs, longestContinuousGoodPosture: a.longestGoodMs,
    directionCoverageComplete: a.completeFeedbackCoverage, postureSpecific: a.directions, directionCorrectionTimes,
    recordingSource: session.algorithm === 'esp32-adaptive-v1' ? 'esp32-adaptive-v1' : 'esp32-baseline-v1', observedIntervals: observedIntervals(session),
  };
}
export function hardwareHistory(trends: HistoricalSessionTrend[], total: number): { summary: HistoricalSummary; trends: HistoricalTrends } {
  const duration = trends.reduce((s, t) => s + t.monitoredDuration, 0), good = trends.reduce((s, t) => s + t.timeInGoodPosture, 0);
  const feedback = trends.reduce((s, t) => s + t.feedbackEvents, 0), corrections = trends.reduce((s, t) => s + t.completedCorrections, 0);
  const responseCoverage = trends.every(t => t.completedCorrections === 0 || t.averageCorrectionTime !== null);
  return { summary: { totalSessions: total, includedSessions: trends.length, excludedSessions: Math.max(0, total - trends.length),
    totalMonitoredDuration: duration, averageConsistency: duration ? good / duration * 100 : null,
    averageCorrectionTime: corrections && responseCoverage ? trends.reduce((s, t) => s + (t.averageCorrectionTime ?? 0) * t.completedCorrections, 0) / corrections : null,
    totalFeedbackEvents: feedback, totalCompletedCorrections: corrections, overallCompletionRate: feedback ? corrections / feedback * 100 : 0,
    averageSamplingRate: duration ? trends.reduce((s, t) => s + t.sampleCount, 0) / (duration / 1000) : null }, trends: { sessions: trends } };
}

function observedIntervals(session: HardwareSession) {
  const intervals: Array<{start: number; end: number}> = [];
  const first = session.samples[0];
  session.samples.forEach((p, i) => {
    const next = session.samples[i + 1];
    if (!next || !consecutive(p, next)) return;
    const originUs = session.startedUs ?? first.tUs;
    const start = session.startTime + (p.tUs - originUs) / 1000, end = session.startTime + (next.tUs - originUs) / 1000;
    const last = intervals.at(-1);
    if (last && Math.abs(last.end - start) < .001) last.end = end; else intervals.push({start, end});
  });
  return intervals;
}
