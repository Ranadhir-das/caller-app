import React, { useCallback, useEffect, useRef, useState } from 'react';
import { router, useLocalSearchParams } from 'expo-router';
import {
  ActivityIndicator,
  Alert,
  AppState,
  BackHandler,
  Modal,
  PermissionsAndroid,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  Vibration,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useAuth } from '@/context/AuthContext';
import { useAppStyles, useAppTheme, type AppColors } from '@/context/AppThemeContext';
import {
  formatStopwatch,
  getQuizOverview,
  saveQuizAnswer,
  sendProctorEvent,
  startQuizAttempt,
  submitQuizAttempt,
  type QuizActiveQuestion,
  type QuizSummary,
} from '@/services/quizzes';
import {
  QuizProctorCameraView,
  addProctorErrorListener,
  addProctorEvidenceListener,
  addProctorStatusListener,
  addProctorViolationListener,
  captureLatestProctorSnapshot,
  isNativeProctorAvailable,
  setProctorSecureFlag,
  type ProctorCameraErrorEvent,
  type ProctorEvidenceEvent,
  type ProctorStatusEvent,
  type ProctorViolationEvent,
} from '../../../modules/quiz-proctor/src';

type Phase = 'loading' | 'briefing' | 'active' | 'submitting' | 'error';

const VIOLATION_LABELS: Record<string, string> = {
  NO_FACE: 'Your face was not visible in the camera.',
  MULTIPLE_FACES: 'Multiple faces were detected in the camera frame.',
  LOOKING_AWAY: 'Please keep your eyes focused on the screen.',
  CAMERA_COVERED: 'Front camera appears covered or too dark.',
  APP_SWITCH: 'Leaving Vaani during a proctored quiz is not allowed.',
  CAMERA_DENIED: 'Camera access was revoked during the proctored quiz.',
};

export default function QuizTakeScreen() {
  const { quizId } = useLocalSearchParams<{ quizId: string }>();
  const numericQuizId = Number(quizId || 0);
  const { token } = useAuth();
  const { colors } = useAppTheme();
  const styles = useAppStyles(createStyles);

  const [phase, setPhase] = useState<Phase>('loading');
  const [errorMsg, setErrorMsg] = useState('');
  const [overview, setOverview] = useState<QuizSummary | null>(null);

  // Active exam state
  const [questions, setQuestions] = useState<QuizActiveQuestion[]>([]);
  const [currentIdx, setCurrentIdx] = useState(0);
  const [answersMap, setAnswersMap] = useState<Record<number, string>>({});
  const [durationsMap, setDurationsMap] = useState<Record<number, number>>({});
  const [totalSeconds, setTotalSeconds] = useState(0);
  const [proctoringOn, setProctoringOn] = useState(false);
  const [maxWarnings, setMaxWarnings] = useState(5);
  const [autoSubmitOnMax, setAutoSubmitOnMax] = useState(true);
  const [warningCount, setWarningCount] = useState(0);
  const [integrityScore, setIntegrityScore] = useState(100);
  const [cameraStatus, setCameraStatus] = useState<ProctorStatusEvent['status']>('INITIALIZING');
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [cameraRetryNonce, setCameraRetryNonce] = useState(0);
  const [warningBanner, setWarningBanner] = useState<string | null>(null);
  const [showReviewModal, setShowReviewModal] = useState(false);
  const [starting, setStarting] = useState(false);

  // Mutable refs for accurate timers & callbacks without stale closures
  const currentQIdRef = useRef<number | null>(null);
  const answersRef = useRef<Record<number, string>>({});
  const durationsRef = useRef<Record<number, number>>({});
  const totalSecRef = useRef(0);
  const submittedRef = useRef(false);
  const phaseRef = useRef<Phase>('loading');
  const proctoringOnRef = useRef(false);
  const baselineSentRef = useRef(false);
  const lastAppSwitchMsRef = useRef(0);
  const lastViolationKeyMsRef = useRef<{ key: string; ts: number }>({ key: '', ts: 0 });
  const lastEvidenceMsRef = useRef(0);
  const lastQuestionSnapMsRef = useRef(0);

  useEffect(() => {
    phaseRef.current = phase;
  }, [phase]);

  useEffect(() => {
    proctoringOnRef.current = proctoringOn;
  }, [proctoringOn]);

  useEffect(() => {
    const q = questions[currentIdx];
    currentQIdRef.current = q ? q.id : null;
  }, [questions, currentIdx]);

  // 1. Load quiz overview on mount
  useEffect(() => {
    if (!token || !numericQuizId) {
      setErrorMsg('Invalid quiz link.');
      setPhase('error');
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const res = await getQuizOverview(token, numericQuizId);
        if (cancelled) return;
        const q = res.quiz;
        if (
          q.assignment_status === 'COMPLETED' ||
          q.assignment_status === 'AUTO_SUBMITTED'
        ) {
          router.replace({
            pathname: '/quizzes/result',
            params: { quizId: String(numericQuizId) },
          } as never);
          return;
        }
        setOverview(q);
        setPhase('briefing');
      } catch (err: any) {
        if (!cancelled) {
          setErrorMsg(err?.message || 'Could not load quiz details.');
          setPhase('error');
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [token, numericQuizId]);

  // 2. Cleanup FLAG_SECURE on unmount
  useEffect(() => {
    return () => {
      void setProctorSecureFlag(false);
    };
  }, []);

  // 3. Hardware Back button guard during active quiz
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (phaseRef.current !== 'active') return false;
      Alert.alert(
        'Leave Quiz?',
        'Your answers and timing so far are saved. You can submit now or keep answering.',
        [
          { text: 'Keep Answering', style: 'cancel' },
          { text: 'Review & Submit', onPress: () => setShowReviewModal(true) },
        ],
      );
      return true;
    });
    return () => sub.remove();
  }, []);

  // 4. Per-question & total duration stopwatch (ticks 1s while phase === 'active')
  useEffect(() => {
    if (phase !== 'active') return;
    const timer = setInterval(() => {
      const qid = currentQIdRef.current;
      totalSecRef.current += 1;
      setTotalSeconds(totalSecRef.current);
      if (qid != null) {
        const nextDur = (durationsRef.current[qid] || 0) + 1;
        durationsRef.current = { ...durationsRef.current, [qid]: nextDur };
        setDurationsMap(prev => ({ ...prev, [qid]: nextDur }));
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [phase]);

  // Finalize & Submit helper
  const doSubmit = useCallback(
    async (reason: 'USER_SUBMIT' | 'MAX_WARNINGS_AUTO_SUBMIT' = 'USER_SUBMIT') => {
      if (submittedRef.current || !token) return;
      submittedRef.current = true;
      setShowReviewModal(false);
      setPhase('submitting');
      await setProctorSecureFlag(false);

      const batch = questions.map(q => ({
        question_id: q.id,
        selected_option: answersRef.current[q.id] || '',
        duration_seconds: durationsRef.current[q.id] || 0,
      }));

      try {
        await submitQuizAttempt(token, numericQuizId, {
          answers: batch,
          total_duration_seconds: Math.max(1, totalSecRef.current),
          submission_reason: reason,
        });
        router.replace({
          pathname: '/quizzes/result',
          params: { quizId: String(numericQuizId) },
        } as never);
      } catch (err: any) {
        submittedRef.current = false;
        setPhase('active');
        Alert.alert('Submission Failed', err?.message || 'Please check your internet connection and try submitting again.');
      }
    },
    [token, numericQuizId, questions],
  );

  // Sync single question answer + duration to server
  const syncQuestionProgress = useCallback(
    (qid: number) => {
      if (!token || submittedRef.current) return;
      void saveQuizAnswer(token, numericQuizId, {
        question_id: qid,
        selected_option: answersRef.current[qid] || '',
        duration_seconds: durationsRef.current[qid] || 0,
      }).catch(() => {});
    },
    [token, numericQuizId],
  );

  // Proctoring violation / event reporter
  const reportProctor = useCallback(
    async (
      eventType:
        | 'BASELINE'
        | 'CHECKPOINT'
        | 'NO_FACE'
        | 'MULTIPLE_FACES'
        | 'LOOKING_AWAY'
        | 'FACE_MOVEMENT'
        | 'CAMERA_COVERED'
        | 'APP_SWITCH'
        | 'CAMERA_DENIED',
      extra: {
        faceCount?: number;
        yaw?: number;
        pitch?: number;
        details?: string;
        snapshotBase64?: string;
      } = {},
    ) => {
      if (!token || !proctoringOnRef.current || submittedRef.current) return;
      try {
        const res = await sendProctorEvent(token, numericQuizId, {
          event_type: eventType,
          question_id: currentQIdRef.current ?? undefined,
          face_count: extra.faceCount,
          head_yaw: extra.yaw,
          head_pitch: extra.pitch,
          details: extra.details,
          snapshot_base64: extra.snapshotBase64,
        });
        setWarningCount(res.warning_count);
        setIntegrityScore(res.integrity_score);

        if (eventType !== 'BASELINE' && eventType !== 'CHECKPOINT' && eventType !== 'FACE_MOVEMENT') {
          try {
            Vibration.vibrate(220);
          } catch {
            // Ignore devices without vibrator
          }
          const msg = VIOLATION_LABELS[eventType] || 'Proctoring warning detected.';
          const warnInfo =
            res.max_warnings > 0
              ? `Warning ${res.warning_count}/${res.max_warnings}: ${msg}`
              : `Proctoring Notice: ${msg}`;
          setWarningBanner(warnInfo);
          setTimeout(() => {
            setWarningBanner(curr => (curr === warnInfo ? null : curr));
          }, 6000);
        }

        if (res.should_auto_submit && !submittedRef.current) {
          Alert.alert(
            'Quiz Auto-Submitted',
            `Maximum proctoring warnings (${res.warning_count}/${res.max_warnings}) reached. Your answers have been submitted automatically.`,
            [{ text: 'View Result', onPress: () => {} }],
          );
          void doSubmit('MAX_WARNINGS_AUTO_SUBMIT');
        }
      } catch {
        // Non-fatal network drop during proctor ping
      }
    },
    [token, numericQuizId, doSubmit],
  );

  // 5. AppState monitor for APP_SWITCH violation when Camera Proctoring is ON
  useEffect(() => {
    if (phase !== 'active' || !proctoringOn) return;
    let prevState = AppState.currentState;
    const sub = AppState.addEventListener('change', async nextState => {
      const leftApp = prevState === 'active' && (nextState === 'background' || nextState === 'inactive');
      prevState = nextState;
      if (leftApp && !submittedRef.current) {
        const now = Date.now();
        if (now - lastAppSwitchMsRef.current > 4000) {
          lastAppSwitchMsRef.current = now;
          const snap = await captureLatestProctorSnapshot();
          void reportProctor('APP_SWITCH', {
            details: 'Employee switched away from Vaani app during proctored quiz',
            snapshotBase64: snap || undefined,
          });
        }
      }
    });
    return () => sub.remove();
  }, [phase, proctoringOn, reportProctor]);

  // 6. Periodic silent checkpoint snapshot (every 20s during camera-proctored quiz)
  useEffect(() => {
    if (phase !== 'active' || !proctoringOn) return;
    const interval = setInterval(async () => {
      if (submittedRef.current) return;
      const snap = await captureLatestProctorSnapshot();
      if (snap) {
        void reportProctor('CHECKPOINT', {
          faceCount: cameraStatus === 'OK' ? 1 : 0,
          details: 'Periodic AI monitoring checkpoint',
          snapshotBase64: snap,
        });
      }
    }, 20_000);
    return () => clearInterval(interval);
  }, [phase, proctoringOn, cameraStatus, reportProctor]);

  // 7. Start Exam handler (requests Camera permission ONLY if camera_proctoring_enabled!)
  const handleStartExam = async () => {
    if (!token || !overview || starting) return;
    setStarting(true);
    try {
      if (overview.camera_proctoring_enabled && Platform.OS === 'android') {
        const granted = await PermissionsAndroid.request(
          PermissionsAndroid.PERMISSIONS.CAMERA,
          {
            title: 'Camera Permission for AI-Monitored Quiz',
            message:
              'This quiz requires your front camera to remain active for AI monitoring while you answer questions.',
            buttonPositive: 'Allow Camera',
            buttonNegative: 'Cancel',
          },
        );
        if (granted !== PermissionsAndroid.RESULTS.GRANTED) {
          Alert.alert(
            'Camera Required',
            'This exam has Camera & AI Monitoring enabled by Admin. Please allow Camera access to start.',
          );
          setStarting(false);
          return;
        }
      }

      const started = await startQuizAttempt(token, numericQuizId);
      const initialAnswers: Record<number, string> = {};
      const initialDurations: Record<number, number> = {};
      for (const q of started.questions) {
        if (q.selected_option) initialAnswers[q.id] = q.selected_option;
        initialDurations[q.id] = q.duration_seconds || 0;
      }

      answersRef.current = initialAnswers;
      durationsRef.current = initialDurations;
      totalSecRef.current = started.total_recorded_seconds || 0;
      baselineSentRef.current = false;

      setQuestions(started.questions);
      setAnswersMap(initialAnswers);
      setDurationsMap(initialDurations);
      setTotalSeconds(totalSecRef.current);
      setProctoringOn(started.camera_proctoring_enabled);
      setMaxWarnings(started.max_warnings);
      setAutoSubmitOnMax(started.auto_submit_on_max_warnings);
      setWarningCount(started.warning_count);
      setIntegrityScore(started.integrity_score);
      setCurrentIdx(0);

      if (started.camera_proctoring_enabled) {
        await setProctorSecureFlag(true);
      }

      setPhase('active');
    } catch (err: any) {
      Alert.alert('Cannot Start Quiz', err?.message || 'Please try again.');
    } finally {
      setStarting(false);
    }
  };

  // Option select
  const handleSelectOption = (questionId: number, key: string) => {
    answersRef.current = { ...answersRef.current, [questionId]: key };
    setAnswersMap(prev => ({ ...prev, [questionId]: key }));
    syncQuestionProgress(questionId);
  };

  // Navigate Back / Next / Jump (also captures a checkpoint snapshot every >= 8s when proctoring is ON)
  const goToIndex = (targetIdx: number) => {
    const currQ = questions[currentIdx];
    if (currQ) syncQuestionProgress(currQ.id);
    if (targetIdx >= 0 && targetIdx < questions.length) {
      setCurrentIdx(targetIdx);
      if (proctoringOnRef.current && !submittedRef.current) {
        const now = Date.now();
        if (now - lastQuestionSnapMsRef.current >= 8000) {
          lastQuestionSnapMsRef.current = now;
          void captureLatestProctorSnapshot().then(snap => {
            if (snap) {
              void reportProctor('CHECKPOINT', {
                faceCount: cameraStatus === 'OK' ? 1 : 0,
                details: `Question ${targetIdx + 1} transition capture`,
                snapshotBase64: snap,
              });
            }
          });
        }
      }
    }
  };

  // Native AI Camera callbacks (shared by both Fabric View events and NativeModule fallback events)
  const processProctorStatus = useCallback(
    (st: ProctorStatusEvent) => {
      if (!st || !st.status) return;
      setCameraError(null);
      setCameraStatus(st.status);
      if (!baselineSentRef.current && st.status === 'OK') {
        baselineSentRef.current = true;
        setTimeout(async () => {
          const snap = await captureLatestProctorSnapshot();
          if (snap) {
            void reportProctor('BASELINE', {
              faceCount: 1,
              yaw: st.yaw,
              pitch: st.pitch,
              details: 'Session start face verified',
              snapshotBase64: snap,
            });
          }
        }, 600);
      }
    },
    [reportProctor],
  );

  const processProctorViolation = useCallback(
    (v: ProctorViolationEvent) => {
      if (!v || !v.eventType) return;
      const now = Date.now();
      // Deduplicate when both ExpoView EventDispatcher and NativeModule EventEmitter deliver the same event
      if (
        lastViolationKeyMsRef.current.key === v.eventType &&
        now - lastViolationKeyMsRef.current.ts < 2500
      ) {
        return;
      }
      lastViolationKeyMsRef.current = { key: v.eventType, ts: now };
      void reportProctor(v.eventType, {
        faceCount: v.faceCount,
        yaw: v.yaw,
        pitch: v.pitch,
        details: v.details,
        snapshotBase64: v.snapshotBase64 || undefined,
      });
    },
    [reportProctor],
  );

  const processProctorEvidence = useCallback(
    (ev: ProctorEvidenceEvent) => {
      if (!ev || !ev.snapshotBase64) return;
      const now = Date.now();
      // Deduplicate dual delivery & enforce >= 2.5s spacing between evidence uploads
      if (now - lastEvidenceMsRef.current < 2500) {
        return;
      }
      lastEvidenceMsRef.current = now;
      void reportProctor('FACE_MOVEMENT', {
        faceCount: ev.faceCount,
        yaw: ev.yaw,
        pitch: ev.pitch,
        details: ev.details,
        snapshotBase64: ev.snapshotBase64,
      });
    },
    [reportProctor],
  );

  const processProctorError = useCallback(
    (err: ProctorCameraErrorEvent) => {
      if (!err) return;
      setCameraError(err.message || 'Camera failed to start.');
      if (err.code === 'PERMISSION_DENIED') {
        void reportProctor('CAMERA_DENIED', { details: err.message });
      }
    },
    [reportProctor],
  );

  // Module-level event listeners guarantee event delivery on all Android Fabric builds
  useEffect(() => {
    if (phase !== 'active' || !proctoringOn) return;
    const s1 = addProctorStatusListener(processProctorStatus);
    const s2 = addProctorViolationListener(processProctorViolation);
    const s3 = addProctorEvidenceListener(processProctorEvidence);
    const s4 = addProctorErrorListener(processProctorError);
    return () => {
      s1.remove();
      s2.remove();
      s3.remove();
      s4.remove();
    };
  }, [phase, proctoringOn, processProctorStatus, processProctorViolation, processProctorEvidence, processProctorError]);

  const handleNativeStatus = useCallback(
    (event: { nativeEvent: ProctorStatusEvent }) => {
      processProctorStatus(event.nativeEvent);
    },
    [processProctorStatus],
  );

  const handleNativeViolation = useCallback(
    (event: { nativeEvent: ProctorViolationEvent }) => {
      processProctorViolation(event.nativeEvent);
    },
    [processProctorViolation],
  );

  const handleNativeEvidence = useCallback(
    (event: { nativeEvent: ProctorEvidenceEvent }) => {
      processProctorEvidence(event.nativeEvent);
    },
    [processProctorEvidence],
  );

  const handleNativeCameraError = useCallback(
    (event: { nativeEvent: ProctorCameraErrorEvent }) => {
      processProctorError(event.nativeEvent);
    },
    [processProctorError],
  );

  // ---------------- RENDER ----------------
  if (phase === 'loading' || phase === 'submitting') {
    return (
      <SafeAreaView style={styles.centerContainer}>
        <ActivityIndicator size="large" color={colors.accent} />
        <Text style={styles.loadingLabel}>
          {phase === 'submitting' ? 'Grading & submitting your quiz...' : 'Loading quiz...'}
        </Text>
      </SafeAreaView>
    );
  }

  if (phase === 'error' || !overview) {
    return (
      <SafeAreaView style={styles.centerContainer}>
        <Text style={styles.errorTitle}>Unable to open quiz</Text>
        <Text style={styles.mutedText}>{errorMsg}</Text>
        <Pressable style={styles.primaryBtn} onPress={() => router.back()}>
          <Text style={styles.primaryBtnText}>Go Back</Text>
        </Pressable>
      </SafeAreaView>
    );
  }

  if (phase === 'briefing') {
    return (
      <SafeAreaView style={styles.container}>
        <View style={styles.topBar}>
          <Pressable style={styles.backBtn} onPress={() => router.back()}>
            <Text style={styles.backText}>←</Text>
          </Pressable>
          <Text style={styles.topBarTitle} numberOfLines={1}>
            Quiz Briefing
          </Text>
          <View style={{ width: 38 }} />
        </View>

        <ScrollView contentContainerStyle={styles.briefContent}>
          <View style={styles.briefCard}>
            <View
              style={[
                styles.modePill,
                overview.camera_proctoring_enabled ? styles.modePillProctor : styles.modePillStd,
              ]}
            >
              <Text
                style={[
                  styles.modePillText,
                  overview.camera_proctoring_enabled
                    ? styles.modePillProctorText
                    : styles.modePillStdText,
                ]}
              >
                {overview.camera_proctoring_enabled
                  ? '📷 Front Camera + AI Monitoring Active'
                  : '📝 Standard Assessment (No Camera Required)'}
              </Text>
            </View>

            <Text style={styles.briefTitle}>{overview.title}</Text>
            {overview.description ? (
              <Text style={styles.briefDesc}>{overview.description}</Text>
            ) : null}

            <View style={styles.briefStatsRow}>
              <View style={styles.briefStat}>
                <Text style={styles.briefStatVal}>{overview.question_count}</Text>
                <Text style={styles.briefStatLbl}>Questions</Text>
              </View>
              <View style={styles.briefStat}>
                <Text style={styles.briefStatVal}>{overview.pass_percentage}%</Text>
                <Text style={styles.briefStatLbl}>Pass Mark</Text>
              </View>
              <View style={styles.briefStat}>
                <Text style={styles.briefStatVal}>Back / Next</Text>
                <Text style={styles.briefStatLbl}>Navigation</Text>
              </View>
            </View>
          </View>

          <View style={styles.rulesCard}>
            <Text style={styles.rulesHeading}>Before You Begin</Text>
            <Text style={styles.ruleItem}>• Exact time spent on every question and total duration are recorded for the leaderboard.</Text>
            <Text style={styles.ruleItem}>• You can move freely using Back and Next and review answers before final Submit.</Text>
            {overview.instructions ? (
              <Text style={styles.ruleItem}>• {overview.instructions}</Text>
            ) : null}
          </View>

          {overview.camera_proctoring_enabled ? (
            <View style={styles.proctorNoticeCard}>
              <Text style={styles.proctorNoticeTitle}>🛡️ AI Camera Proctoring Rules</Text>
              <Text style={styles.proctorNoticeText}>
                • Keep your face clearly visible inside the front-camera preview at all times.
              </Text>
              <Text style={styles.proctorNoticeText}>
                • Do not have another person in frame, cover the camera, look away repeatedly, or switch to another app.
              </Text>
              <Text style={styles.proctorNoticeText}>
                • Screenshots are blocked. Evidence snapshots and an Integrity Score are shared with your Admin.
              </Text>
              {overview.auto_submit_on_max_warnings && overview.max_warnings > 0 ? (
                <Text style={[styles.proctorNoticeText, { fontWeight: '800', color: '#F59E0B' }]}>
                  • Reaching {overview.max_warnings} warnings will automatically submit your quiz.
                </Text>
              ) : null}
            </View>
          ) : null}

          <Pressable
            disabled={starting}
            style={({ pressed }) => [styles.startBtn, pressed && { opacity: 0.9 }]}
            onPress={handleStartExam}
          >
            {starting ? (
              <ActivityIndicator color="#FFFFFF" />
            ) : (
              <Text style={styles.startBtnText}>
                {overview.assignment_status === 'IN_PROGRESS'
                  ? 'Resume Quiz →'
                  : overview.camera_proctoring_enabled
                    ? 'Enable Camera & Start Quiz →'
                    : 'Start Quiz →'}
              </Text>
            )}
          </Pressable>
        </ScrollView>
      </SafeAreaView>
    );
  }

  // ---------------- ACTIVE QUIZ RUNNER ----------------
  const activeQ = questions[currentIdx];
  const answeredCount = questions.filter(q => Boolean(answersMap[q.id])).length;
  const currentQSeconds = activeQ ? durationsMap[activeQ.id] || 0 : 0;
  const selectedOpt = activeQ ? answersMap[activeQ.id] || '' : '';

  const camRingColor =
    cameraStatus === 'OK'
      ? '#10B981'
      : cameraStatus === 'INITIALIZING'
        ? '#6366F1'
        : '#EF4444';

  const camStatusLabel =
    cameraStatus === 'OK'
      ? 'AI: Face OK'
      : cameraStatus === 'NO_FACE'
        ? 'No Face!'
        : cameraStatus === 'MULTIPLE_FACES'
          ? '2+ Faces!'
          : cameraStatus === 'LOOKING_AWAY'
            ? 'Look Here'
            : cameraStatus === 'CAMERA_COVERED'
              ? 'Blocked!'
              : 'Starting...';

  return (
    <SafeAreaView style={styles.container}>
      {/* Sticky Top Exam Header */}
      <View style={styles.examHeader}>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={styles.examTitle} numberOfLines={1}>
            {overview.title}
          </Text>
          <View style={styles.timerRow}>
            <Text style={styles.timerChip}>⏱ Total {formatStopwatch(totalSeconds)}</Text>
            <Text style={styles.timerChipMuted}>Q{currentIdx + 1}: {formatStopwatch(currentQSeconds)}</Text>
          </View>
        </View>

        {/* Floating Live Front-Camera AI Monitor PiP (ONLY when proctoringOn === true) */}
        {proctoringOn && QuizProctorCameraView && isNativeProctorAvailable ? (
          <View style={styles.pipWrap}>
            <View style={[styles.pipCameraBox, { borderColor: cameraError ? '#EF4444' : camRingColor }]}>
              <QuizProctorCameraView
                active={phase === 'active'}
                retryNonce={cameraRetryNonce}
                style={StyleSheet.absoluteFill}
                onStatusChange={handleNativeStatus}
                onViolation={handleNativeViolation}
                onEvidenceSnapshot={handleNativeEvidence}
                onCameraError={handleNativeCameraError}
              />
              {cameraError ? (
                <Pressable
                  style={styles.pipErrorOverlay}
                  onPress={() => {
                    setCameraError(null);
                    setCameraStatus('INITIALIZING');
                    setCameraRetryNonce(n => n + 1);
                  }}
                >
                  <Text style={styles.pipErrorText}>Cam Error</Text>
                  <Text style={styles.pipRetryText}>Tap Retry</Text>
                </Pressable>
              ) : null}
              <View style={[styles.pipStatusTag, { backgroundColor: cameraError ? '#EF4444' : camRingColor }]}>
                <Text style={styles.pipStatusText}>{cameraError ? 'Retry Cam' : camStatusLabel}</Text>
              </View>
            </View>
            {maxWarnings > 0 ? (
              <Text
                style={[
                  styles.pipWarnText,
                  warningCount > 0 && { color: '#EF4444' },
                ]}
              >
                Warn {warningCount}/{maxWarnings}
              </Text>
            ) : (
              <Text style={styles.pipWarnText}>🛡 {integrityScore}%</Text>
            )}
          </View>
        ) : null}
      </View>

      {/* Progress Bar */}
      <View style={styles.progressTrack}>
        <View
          style={[
            styles.progressFill,
            {
              width: `${questions.length ? Math.round((answeredCount / questions.length) * 100) : 0}%`,
            },
          ]}
        />
      </View>

      {/* Live AI Warning Toast Banner (confirmed violation) or Instant Live Focus Alert */}
      {warningBanner ? (
        <View style={styles.warningBanner}>
          <Text style={styles.warningBannerText}>⚠️ {warningBanner}</Text>
        </View>
      ) : proctoringOn && cameraError ? (
        <Pressable
          style={styles.cameraErrorBanner}
          onPress={() => {
            setCameraError(null);
            setCameraStatus('INITIALIZING');
            setCameraRetryNonce(n => n + 1);
          }}
        >
          <Text style={styles.warningBannerText}>📷 {cameraError} — Tap to Retry Camera</Text>
        </Pressable>
      ) : proctoringOn && cameraStatus !== 'OK' && cameraStatus !== 'INITIALIZING' ? (
        <View style={styles.liveAlertBanner}>
          <Text style={styles.liveAlertText}>
            👁️ AI Monitor: {VIOLATION_LABELS[cameraStatus] || 'Please stay centered in front camera.'}
          </Text>
        </View>
      ) : null}

      {/* Question Navigator Dots */}
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        style={styles.navStrip}
        contentContainerStyle={styles.navStripContent}
      >
        {questions.map((q, idx) => {
          const isCurrent = idx === currentIdx;
          const isAnswered = Boolean(answersMap[q.id]);
          return (
            <Pressable
              key={q.id}
              onPress={() => goToIndex(idx)}
              style={[
                styles.navDot,
                isAnswered && styles.navDotAnswered,
                isCurrent && styles.navDotCurrent,
              ]}
            >
              <Text
                style={[
                  styles.navDotText,
                  (isAnswered || isCurrent) && styles.navDotTextActive,
                ]}
              >
                {idx + 1}
              </Text>
            </Pressable>
          );
        })}
      </ScrollView>

      {/* Active Question Body */}
      <ScrollView contentContainerStyle={styles.questionScroll}>
        {activeQ ? (
          <View style={styles.questionCard}>
            <View style={styles.qHeaderRow}>
              <Text style={styles.qCounter}>
                Question {currentIdx + 1} of {questions.length}
              </Text>
              <Text style={styles.qPointsBadge}>
                {activeQ.points} {activeQ.points === 1 ? 'Point' : 'Points'}
              </Text>
            </View>

            <Text style={styles.qText}>{activeQ.question_text}</Text>

            <View style={styles.optionsList}>
              {activeQ.options.map(opt => {
                const isSelected = selectedOpt === opt.key;
                return (
                  <Pressable
                    key={opt.key}
                    accessibilityRole="radio"
                    accessibilityState={{ checked: isSelected }}
                    style={({ pressed }) => [
                      styles.optionCard,
                      isSelected && styles.optionCardSelected,
                      pressed && { opacity: 0.92 },
                    ]}
                    onPress={() => handleSelectOption(activeQ.id, opt.key)}
                  >
                    <View
                      style={[
                        styles.optionBadge,
                        isSelected && styles.optionBadgeSelected,
                      ]}
                    >
                      <Text
                        style={[
                          styles.optionBadgeText,
                          isSelected && styles.optionBadgeTextSelected,
                        ]}
                      >
                        {opt.key}
                      </Text>
                    </View>
                    <Text
                      style={[
                        styles.optionText,
                        isSelected && styles.optionTextSelected,
                      ]}
                    >
                      {opt.text}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          </View>
        ) : null}
      </ScrollView>

      {/* Bottom Back / Next / Submit Controls */}
      <View style={styles.bottomBar}>
        <Pressable
          disabled={currentIdx === 0}
          style={[styles.secondaryBtn, currentIdx === 0 && { opacity: 0.45 }]}
          onPress={() => goToIndex(currentIdx - 1)}
        >
          <Text style={styles.secondaryBtnText}>← Back</Text>
        </Pressable>

        {currentIdx < questions.length - 1 ? (
          <Pressable
            style={styles.nextBtn}
            onPress={() => goToIndex(currentIdx + 1)}
          >
            <Text style={styles.nextBtnText}>Next →</Text>
          </Pressable>
        ) : (
          <Pressable
            style={[styles.nextBtn, { backgroundColor: '#10B981' }]}
            onPress={() => {
              if (activeQ) syncQuestionProgress(activeQ.id);
              setShowReviewModal(true);
            }}
          >
            <Text style={styles.nextBtnText}>Review &amp; Submit ✓</Text>
          </Pressable>
        )}
      </View>

      {/* Review & Confirm Submit Modal */}
      <Modal
        visible={showReviewModal}
        transparent
        animationType="fade"
        onRequestClose={() => setShowReviewModal(false)}
      >
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>Submit Your Quiz?</Text>
            <Text style={styles.modalDesc}>
              You have answered {answeredCount} out of {questions.length} questions in{' '}
              {formatStopwatch(totalSeconds)}.
            </Text>
            {answeredCount < questions.length ? (
              <View style={styles.unansweredNotice}>
                <Text style={styles.unansweredText}>
                  ⚠️ {questions.length - answeredCount} question(s) are still unanswered. You can tap Back to complete them.
                </Text>
              </View>
            ) : null}
            <View style={styles.modalActions}>
              <Pressable
                style={[styles.secondaryBtn, { flex: 1 }]}
                onPress={() => setShowReviewModal(false)}
              >
                <Text style={styles.secondaryBtnText}>Review Answers</Text>
              </Pressable>
              <Pressable
                style={[styles.nextBtn, { flex: 1, backgroundColor: '#10B981' }]}
                onPress={() => void doSubmit('USER_SUBMIT')}
              >
                <Text style={styles.nextBtnText}>Submit Final ✓</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const createStyles = (colors: AppColors) =>
  StyleSheet.create({
    container: { flex: 1, backgroundColor: colors.background },
    centerContainer: {
      flex: 1,
      backgroundColor: colors.background,
      alignItems: 'center',
      justifyContent: 'center',
      padding: 24,
      gap: 12,
    },
    loadingLabel: { color: colors.muted, fontSize: 14, fontWeight: '600' },
    errorTitle: { color: colors.text, fontSize: 18, fontWeight: '800' },
    mutedText: { color: colors.muted, fontSize: 13, textAlign: 'center', lineHeight: 20 },
    topBar: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: 16,
      paddingVertical: 10,
      gap: 10,
    },
    backBtn: {
      width: 38,
      height: 38,
      borderRadius: 11,
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
      alignItems: 'center',
      justifyContent: 'center',
    },
    backText: { color: colors.text, fontSize: 18, fontWeight: '700' },
    topBarTitle: { color: colors.text, fontSize: 17, fontWeight: '800', flex: 1, textAlign: 'center' },
    briefContent: { padding: 18, gap: 14, paddingBottom: 40 },
    briefCard: {
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 18,
      padding: 18,
      gap: 10,
    },
    modePill: { alignSelf: 'flex-start', paddingHorizontal: 12, paddingVertical: 5, borderRadius: 999 },
    modePillProctor: { backgroundColor: 'rgba(139, 92, 246, 0.16)' },
    modePillProctorText: { color: '#A78BFA', fontSize: 12, fontWeight: '800' },
    modePillStd: { backgroundColor: colors.surfaceMuted },
    modePillStdText: { color: colors.muted, fontSize: 12, fontWeight: '700' },
    modePillText: { fontSize: 12, fontWeight: '700' },
    briefTitle: { color: colors.text, fontSize: 22, fontWeight: '800', lineHeight: 28 },
    briefDesc: { color: colors.muted, fontSize: 14, lineHeight: 20 },
    briefStatsRow: { flexDirection: 'row', gap: 10, marginTop: 6 },
    briefStat: {
      flex: 1,
      backgroundColor: colors.surfaceMuted,
      borderRadius: 12,
      padding: 12,
      alignItems: 'center',
    },
    briefStatVal: { color: colors.text, fontSize: 16, fontWeight: '800' },
    briefStatLbl: { color: colors.muted, fontSize: 11, fontWeight: '600', marginTop: 2 },
    rulesCard: {
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 16,
      padding: 16,
      gap: 8,
    },
    rulesHeading: { color: colors.text, fontSize: 15, fontWeight: '800', marginBottom: 2 },
    ruleItem: { color: colors.muted, fontSize: 13, lineHeight: 19 },
    proctorNoticeCard: {
      backgroundColor: 'rgba(139, 92, 246, 0.1)',
      borderWidth: 1,
      borderColor: 'rgba(139, 92, 246, 0.35)',
      borderRadius: 16,
      padding: 16,
      gap: 6,
    },
    proctorNoticeTitle: { color: colors.text, fontSize: 15, fontWeight: '800', marginBottom: 2 },
    proctorNoticeText: { color: colors.text, fontSize: 13, lineHeight: 19, opacity: 0.9 },
    startBtn: {
      backgroundColor: colors.accent,
      borderRadius: 14,
      paddingVertical: 15,
      alignItems: 'center',
      justifyContent: 'center',
      marginTop: 6,
    },
    startBtnText: { color: '#FFFFFF', fontSize: 16, fontWeight: '800' },
    primaryBtn: {
      backgroundColor: colors.accent,
      paddingHorizontal: 22,
      paddingVertical: 12,
      borderRadius: 12,
    },
    primaryBtnText: { color: '#FFFFFF', fontSize: 14, fontWeight: '700' },

    // Active Exam Layout
    examHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: 16,
      paddingVertical: 10,
      gap: 12,
      borderBottomWidth: 1,
      borderBottomColor: colors.border,
      backgroundColor: colors.surface,
    },
    examTitle: { color: colors.text, fontSize: 15, fontWeight: '800' },
    timerRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 4, flexWrap: 'wrap' },
    timerChip: {
      color: colors.accent,
      fontSize: 12,
      fontWeight: '800',
      fontVariant: ['tabular-nums'],
    },
    timerChipMuted: {
      color: colors.muted,
      fontSize: 12,
      fontWeight: '700',
      fontVariant: ['tabular-nums'],
    },
    pipWrap: { alignItems: 'center', gap: 3 },
    pipCameraBox: {
      width: 90,
      height: 112,
      borderRadius: 14,
      borderWidth: 2.5,
      overflow: 'hidden',
      backgroundColor: '#0B1020',
    },
    pipErrorOverlay: {
      position: 'absolute',
      top: 0,
      left: 0,
      right: 0,
      bottom: 0,
      backgroundColor: 'rgba(15, 23, 42, 0.88)',
      alignItems: 'center',
      justifyContent: 'center',
      paddingBottom: 16,
      gap: 2,
    },
    pipErrorText: { color: '#FCA5A5', fontSize: 10, fontWeight: '800' },
    pipRetryText: { color: '#FFFFFF', fontSize: 10, fontWeight: '700', textDecorationLine: 'underline' },
    pipStatusTag: {
      position: 'absolute',
      bottom: 0,
      left: 0,
      right: 0,
      paddingVertical: 3,
      alignItems: 'center',
    },
    pipStatusText: { color: '#FFFFFF', fontSize: 9.5, fontWeight: '800' },
    pipWarnText: { color: colors.muted, fontSize: 10.5, fontWeight: '800' },
    progressTrack: { height: 4, backgroundColor: colors.surfaceMuted },
    progressFill: { height: '100%', backgroundColor: colors.accent },
    warningBanner: {
      backgroundColor: '#DC2626',
      paddingHorizontal: 14,
      paddingVertical: 10,
    },
    cameraErrorBanner: {
      backgroundColor: '#B91C1C',
      paddingHorizontal: 14,
      paddingVertical: 10,
    },
    liveAlertBanner: {
      backgroundColor: '#D97706',
      paddingHorizontal: 14,
      paddingVertical: 8,
    },
    liveAlertText: { color: '#FFFFFF', fontSize: 12.5, fontWeight: '800', textAlign: 'center' },
    warningBannerText: { color: '#FFFFFF', fontSize: 13, fontWeight: '800', textAlign: 'center' },
    navStrip: { maxHeight: 52, flexGrow: 0, borderBottomWidth: 1, borderBottomColor: colors.border },
    navStripContent: { paddingHorizontal: 14, paddingVertical: 9, gap: 8, alignItems: 'center' },
    navDot: {
      width: 32,
      height: 32,
      borderRadius: 10,
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
      alignItems: 'center',
      justifyContent: 'center',
    },
    navDotAnswered: { backgroundColor: 'rgba(16, 185, 129, 0.2)', borderColor: '#10B981' },
    navDotCurrent: { backgroundColor: colors.accent, borderColor: colors.accent },
    navDotText: { color: colors.muted, fontSize: 12, fontWeight: '800' },
    navDotTextActive: { color: '#FFFFFF' },
    questionScroll: { padding: 16, paddingBottom: 32 },
    questionCard: {
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 18,
      padding: 18,
      gap: 14,
    },
    qHeaderRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
    qCounter: { color: colors.accent, fontSize: 12, fontWeight: '800', textTransform: 'uppercase' },
    qPointsBadge: {
      color: colors.muted,
      fontSize: 11,
      fontWeight: '700',
      backgroundColor: colors.surfaceMuted,
      paddingHorizontal: 9,
      paddingVertical: 3,
      borderRadius: 999,
      overflow: 'hidden',
    },
    qText: { color: colors.text, fontSize: 17, fontWeight: '700', lineHeight: 25 },
    optionsList: { gap: 10, marginTop: 4 },
    optionCard: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      padding: 14,
      borderRadius: 14,
      borderWidth: 1.5,
      borderColor: colors.border,
      backgroundColor: colors.background,
    },
    optionCardSelected: {
      borderColor: colors.accent,
      backgroundColor: colors.accentSoft,
    },
    optionBadge: {
      width: 30,
      height: 30,
      borderRadius: 9,
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
      alignItems: 'center',
      justifyContent: 'center',
    },
    optionBadgeSelected: { backgroundColor: colors.accent, borderColor: colors.accent },
    optionBadgeText: { color: colors.muted, fontSize: 13, fontWeight: '800' },
    optionBadgeTextSelected: { color: '#FFFFFF' },
    optionText: { flex: 1, color: colors.text, fontSize: 15, fontWeight: '500', lineHeight: 21 },
    optionTextSelected: { fontWeight: '700' },
    bottomBar: {
      flexDirection: 'row',
      gap: 10,
      paddingHorizontal: 16,
      paddingVertical: 12,
      borderTopWidth: 1,
      borderTopColor: colors.border,
      backgroundColor: colors.surface,
    },
    secondaryBtn: {
      flex: 0.42,
      paddingVertical: 13,
      borderRadius: 13,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.background,
      alignItems: 'center',
      justifyContent: 'center',
    },
    secondaryBtnText: { color: colors.text, fontSize: 14, fontWeight: '700' },
    nextBtn: {
      flex: 0.58,
      paddingVertical: 13,
      borderRadius: 13,
      backgroundColor: colors.accent,
      alignItems: 'center',
      justifyContent: 'center',
    },
    nextBtnText: { color: '#FFFFFF', fontSize: 15, fontWeight: '800' },
    modalBackdrop: {
      flex: 1,
      backgroundColor: 'rgba(0,0,0,0.65)',
      justifyContent: 'center',
      padding: 20,
    },
    modalCard: {
      backgroundColor: colors.surface,
      borderRadius: 18,
      padding: 20,
      gap: 12,
      borderWidth: 1,
      borderColor: colors.border,
    },
    modalTitle: { color: colors.text, fontSize: 19, fontWeight: '800' },
    modalDesc: { color: colors.muted, fontSize: 14, lineHeight: 20 },
    unansweredNotice: {
      backgroundColor: 'rgba(245, 158, 11, 0.14)',
      borderRadius: 10,
      padding: 10,
    },
    unansweredText: { color: '#F59E0B', fontSize: 13, fontWeight: '700' },
    modalActions: { flexDirection: 'row', gap: 10, marginTop: 6 },
  });
