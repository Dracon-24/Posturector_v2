import { parseHardwareLine } from './protocol';
import { finalizeRecording, recordingLimits, type Recording } from './recording';
import { demoAdaptiveTuning, replayDurationUs, replayProfiles, virtualEndReasons, virtualInput } from './virtualContract';

export const sessionId = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export const safeTime = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
export const object = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const frame = (value: unknown) => object(value) ? parseHardwareLine(JSON.stringify(value)) : null;

export function buildRecord(body: unknown) {
  if (!object(body)) throw new Error('Expected session evidence');
  const { id, timeOriginMs, startedUs, endedUs, endReason, finalSequence, frames } = body;
  const replayProfile = replayProfiles.find(profile => profile === body.replayProfile);
  const info = body.virtualInput;
  if (typeof id !== 'string' || !sessionId.test(id) || typeof timeOriginMs !== 'number' || !Number.isFinite(timeOriginMs) || timeOriginMs < 0 ||
      !safeTime(startedUs) || !safeTime(endedUs) || !safeTime(finalSequence) || endedUs < startedUs || !virtualEndReasons.some(reason => reason === endReason) ||
      !object(info) || Object.entries(virtualInput).some(([key, value]) => info[key] !== value) ||
      !Array.isArray(frames) || frames.length > recordingLimits.samples + recordingLimits.adaptive + recordingLimits.events) {
    throw new Error('Invalid virtual session metadata');
  }
  if ((body.replayProfile !== undefined && !replayProfile) || (replayProfile && endedUs - startedUs > replayDurationUs) ||
      (endReason === 'replay_completed' && (!replayProfile || endedUs - startedUs !== replayDurationUs))) {
    throw new Error('Invalid replay session metadata');
  }
  const startTime = Math.round(timeOriginMs + startedUs / 1000), endTime = Math.round(timeOriginMs + endedUs / 1000);
  if (!safeTime(startTime) || !safeTime(endTime) || endTime > 8.64e15) throw new Error('Invalid session wall clock');
  const baseline = frame(body.baseline);
  if (baseline?.type !== 'sample' || baseline.state !== 'READY' || baseline.sensorFresh !== true || baseline.tUs > startedUs ||
      baseline.policy !== 'posture' || baseline.algorithm !== 'esp32-adaptive-v1' || baseline.axisMapping !== virtualInput.mount) {
    throw new Error('Expected a fresh calibration before the first recording frame');
  }
  const adaptiveTuning = body.adaptiveTuning;
  if (adaptiveTuning !== undefined && (adaptiveTuning !== demoAdaptiveTuning || baseline.adaptiveMode !== 'DEMO')) {
    throw new Error('Invalid adaptive tuning metadata');
  }
  const recording: Recording = { id, startTime, policy: 'posture', bootId: baseline.bootId, samples: [], gaps: 0, adaptive: [], events: [] };
  let lastTime = startedUs, sampleSeq = baseline.seq, lastSampleTime = baseline.lastSampleUs ?? baseline.tUs;
  let adaptiveTime = -1, eventId = 0;
  for (const item of frames) {
    const accepted = frame(item);
    if (!accepted || !('tUs' in accepted) || accepted.bootId !== recording.bootId || accepted.tUs < lastTime || accepted.tUs > endedUs) {
      throw new Error('Invalid or out-of-order recording frame');
    }
    lastTime = accepted.tUs;
    switch (accepted.type) {
      case 'sample':
        if (accepted.state !== 'MONITORING' || accepted.sensorFresh !== true || accepted.seq <= sampleSeq || accepted.tUs <= lastSampleTime ||
            accepted.policy !== 'posture' || accepted.algorithm !== baseline.algorithm || accepted.axisMapping !== baseline.axisMapping ||
            accepted.calibrationId !== baseline.calibrationId || accepted.adaptiveMode !== baseline.adaptiveMode || recording.samples.length >= recordingLimits.samples) {
          throw new Error('Invalid accepted monitoring sample');
        }
        recording.gaps += accepted.seq - sampleSeq - 1;
        sampleSeq = accepted.seq;
        lastSampleTime = accepted.tUs;
        recording.samples.push(accepted);
        break;
      case 'adaptive':
        if (accepted.tUs <= adaptiveTime || accepted.mode !== baseline.adaptiveMode || recording.adaptive.length >= recordingLimits.adaptive) {
          throw new Error('Invalid adaptive frame');
        }
        adaptiveTime = accepted.tUs;
        recording.adaptive.push(accepted);
        break;
      case 'event':
        if (accepted.id <= eventId || accepted.startUs < startedUs || accepted.kind === 'calibration' || recording.events.length >= recordingLimits.events) {
          throw new Error('Invalid recording event');
        }
        eventId = accepted.id;
        recording.events.push(accepted);
        break;
    }
  }
  if (finalSequence < sampleSeq) throw new Error('Final sequence precedes accepted evidence');
  recording.gaps += finalSequence - sampleSeq;
  return { ...finalizeRecording(recording, endTime, String(endReason), 'virtual-imu', baseline.algorithm),
    startedUs, endedUs, finalSequence, virtualInput, calibration: baseline, ...(replayProfile && { replayProfile }),
    ...(adaptiveTuning && { adaptiveTuning }) };
}
