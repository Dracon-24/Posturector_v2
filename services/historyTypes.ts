export interface HistoricalSummary {
    totalSessions: number;
    includedSessions: number;
    excludedSessions: number;
    totalMonitoredDuration: number;
    averageConsistency: number | null;
    averageCorrectionTime: number | null;
    totalFeedbackEvents: number;
    totalCompletedCorrections: number;
    overallCompletionRate: number;
    averageSamplingRate: number | null;
}

export interface HistoricalSessionTrend {
    timeInPoorPosture?: number;
    directionCoverageComplete?: boolean;
    recordingSource?: 'esp32-baseline-v1' | 'esp32-adaptive-v1';
    observedIntervals?: Array<{ start: number; end: number }>;
    id: string;
    startTime: number;
    endTime: number;
    monitoredDuration: number;
    sampleCount: number;
    actualSamplingRate: number;
    consistency: number;
    averageCorrectionTime: number | null;
    feedbackEvents: number;
    completedCorrections: number;
    completionRate: number;
    timeInGoodPosture: number;
    longestContinuousGoodPosture: number;
    postureSpecific: {
        forward: number;
        backward: number;
        left: number;
        right: number;
    };
    directionCorrectionTimes: {
        forward: number | null;
        backward: number | null;
        left: number | null;
        right: number | null;
    };
}

export interface HistoricalTrends {
    sessions: HistoricalSessionTrend[];
}
