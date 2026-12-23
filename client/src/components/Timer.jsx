import React, { useState, useEffect, useRef, useCallback } from "react";
import { useTranslation } from "react-i18next";
import { FaClock, FaRecycle, FaBed, FaVolumeUp, FaVolumeMute } from "react-icons/fa";
import { CircularProgressbar, buildStyles } from "react-circular-progressbar";
import "react-circular-progressbar/dist/styles.css";
import "../App.css";
import { useAppContext } from "../context/AppContext";
import { LIMITS, clampInt, sanitizeSettings, sanitizeSoundMode } from "../utils/settings";

// ── 상수 ─────────────────────────────────────────────
const loadSettings = () => {
  try {
    const saved = localStorage.getItem("timetrack-settings");
    return sanitizeSettings(saved ? JSON.parse(saved) : null);
  } catch {
    return sanitizeSettings(null);
  }
};

const loadSoundMode = () => {
  try {
    return sanitizeSoundMode(localStorage.getItem("timetrack-sound"));
  } catch {
    return "off";
  }
};

// 저장 공간 초과, 사생활 보호 모드에서 setItem 이 던져도 타이머는 계속 돈다.
const safeSetItem = (key, value) => {
  try {
    localStorage.setItem(key, value);
  } catch {}
};

// ── 오디오 유틸 ───────────────────────────────────────
const playBeep = () => {
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  if (!AudioCtx) return;
  const ctx = new AudioCtx();
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.frequency.value = 880;
  gain.gain.setValueAtTime(0.4, ctx.currentTime);
  gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.6);
  osc.start(ctx.currentTime);
  osc.stop(ctx.currentTime + 0.6);
  // 비프음마다 AudioContext 를 새로 만들고 닫지 않아, 사이클이 쌓이면 브라우저 한도에 걸렸다.
  osc.onended = () => {
    try { ctx.close(); } catch {}
  };
};

const buildNoiseBuffer = (audioCtx, type) => {
  const size = audioCtx.sampleRate * 3;
  const buffer = audioCtx.createBuffer(1, size, audioCtx.sampleRate);
  const data = buffer.getChannelData(0);
  if (type === "white") {
    for (let i = 0; i < size; i++) data[i] = Math.random() * 2 - 1;
  } else {
    let last = 0;
    for (let i = 0; i < size; i++) {
      const w = Math.random() * 2 - 1;
      data[i] = (last + 0.02 * w) / 1.02;
      last = data[i];
      data[i] *= 3.5;
    }
  }
  return buffer;
};

// ── 알림 유틸 ─────────────────────────────────────────
const requestNotifPermission = () => {
  if ("Notification" in window && Notification.permission === "default") {
    Notification.requestPermission();
  }
};

const sendNotif = (title, body) => {
  if ("Notification" in window && Notification.permission === "granted") {
    new Notification(title, { body, icon: "/favicon.ico" });
  }
};

// ── 숫자 입력칸 ──────────────────────────────────────
// 입력 중에는 글자를 그대로 두고(빈 칸 허용), 숫자가 되면 범위로 잘라 반영한다.
// 칸을 벗어나면 실제 값으로 다시 맞춘다.
const NumberField = ({ value, limitKey, onCommit }) => {
  const { min, max } = LIMITS[limitKey];
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  return (
    <input
      type="number"
      value={text}
      min={min}
      max={max}
      onChange={(e) => {
        setText(e.target.value);
        if (e.target.value.trim() !== "") onCommit(clampInt(e.target.value, min, max, value));
      }}
      onBlur={() => setText(String(value))}
    />
  );
};

// ─────────────────────────────────────────────────────
const Timer = () => {
  const {
    darkMode,
    activeTask,
    setActiveTask,
    todayStats,
    recordFocusCycle,
    registerTimerControl,
  } = useAppContext();

  const { t } = useTranslation();

  const saved = loadSettings();
  const [focusTime, setFocusTime]       = useState(saved.focusTime);
  const [breakTime, setBreakTime]       = useState(saved.breakTime);
  const [repeatCycles, setRepeatCycles] = useState(saved.repeatCycles);
  const [time, setTime]                 = useState(saved.focusTime * 60);
  const [isActive, setIsActive]         = useState(false);
  const [isPaused, setIsPaused]         = useState(false);
  const [isBreak, setIsBreak]           = useState(false);
  const [currentCycle, setCurrentCycle] = useState(0);
  const [isModalOpen, setIsModalOpen]   = useState(false);
  const [soundMode, setSoundMode]       = useState(loadSoundMode);
  // 카운트다운 구간을 새로 무장(re-arm)하기 위한 세대 카운터 — 실행 중 재시작에도 마감시각 재설정
  const [genId, setGenId] = useState(0);

  // 최신 상태를 ref로 노출 — interval/이벤트 핸들러의 stale closure 방지
  const stateRef = useRef({});
  stateRef.current = { isBreak, focusTime, breakTime, currentCycle, repeatCycles, isActive, isPaused };

  // 벽시계 기반 카운트다운용 — 현재 표시 시간(ref)과 이번 구간의 마감시각
  const timeRef = useRef(time);
  timeRef.current = time;
  const endAtRef = useRef(null);

  // 이번 실행에 쓰는 설정. 실행 중에 설정을 바꿔도 통계, 반복 판정, 진행률은 시작할 때 값으로 계산한다.
  // (예전에는 25분으로 시작해 도중에 60분으로 바꾸면 60분이 기록됐고, 반복을 줄여도 사이클이 더 돌았다)
  const runRef = useRef(null);

  const audioCtxRef    = useRef(null);
  const noiseSourceRef = useRef(null);

  // ── 배경음 정지 (useCallback: ref만 참조하므로 deps 없음) ──
  const stopNoise = useCallback(() => {
    if (noiseSourceRef.current) {
      try { noiseSourceRef.current.stop(); } catch {}
      noiseSourceRef.current = null;
    }
    if (audioCtxRef.current) {
      try { audioCtxRef.current.close(); } catch {}
      audioCtxRef.current = null;
    }
  }, []);

  // ── 타이머 제어 함수 ─────────────────────────────────
  const startTimer = useCallback(() => {
    requestNotifPermission();
    const { focusTime: ft, breakTime: bt, repeatCycles: rc } = stateRef.current;
    runRef.current = { focusTime: ft, breakTime: bt, repeatCycles: rc };
    setTime(ft * 60);
    setIsBreak(false);
    setCurrentCycle(0);
    setIsActive(true);
    setIsPaused(false);
    setGenId((g) => g + 1); // 실행 중 재시작이어도 마감시각 재무장 보장
  }, []);

  const pauseTimer = useCallback(() => {
    setIsPaused((p) => !p);
  }, []);

  // Bug 2 수정: 완전한 초기화 — isBreak·currentCycle 포함, 항상 집중 시간으로 복귀
  const resetTimer = useCallback(() => {
    stopNoise();
    const { focusTime: ft } = stateRef.current;
    runRef.current = null;
    setIsActive(false);
    setIsPaused(false);
    setIsBreak(false);
    setCurrentCycle(0);
    setTime(ft * 60);
  }, [stopNoise]);

  // Bug 1 수정: pauseIfActive — 실행 중일 때만 일시정지 (토글 X)
  const pauseIfActive = useCallback(() => {
    const { isActive: active, isPaused: paused } = stateRef.current;
    if (active && !paused) setIsPaused(true);
  }, []);

  // Context에 제어 함수 등록 — Task ▶/■ 가 직접 호출
  useEffect(() => {
    registerTimerControl({ start: startTimer, reset: resetTimer, pauseIfActive });
  }, [registerTimerControl, startTimer, resetTimer, pauseIfActive]);

  // ── localStorage 저장 ────────────────────────────────
  useEffect(() => {
    safeSetItem("timetrack-settings", JSON.stringify({ focusTime, breakTime, repeatCycles }));
  }, [focusTime, breakTime, repeatCycles]);

  useEffect(() => {
    safeSetItem("timetrack-sound", soundMode);
  }, [soundMode]);

  // ── 비활성 상태에서 설정 변경 → 표시 시간 즉시 반영 ──
  useEffect(() => {
    if (!isActive) {
      setTime(isBreak ? breakTime * 60 : focusTime * 60);
    }
  }, [focusTime, breakTime, isBreak, isActive]);

  // ── 탭 타이틀 업데이트 ───────────────────────────────
  useEffect(() => {
    if (!isActive) {
      document.title = "TimeTrack";
      return;
    }
    const mm = Math.floor(time / 60);
    const ss = String(time % 60).padStart(2, "0");
    const clock = `${mm}:${ss}`;
    document.title = isBreak
      ? t("timer.docBreak", { time: clock })
      : t("timer.docFocus", { time: clock });
    return () => { document.title = "TimeTrack"; };
  }, [time, isActive, isBreak, t]);

  // ── 남은 시간 = 마감시각 − 현재시각 (벽시계 기준) ──
  // setInterval 카운트다운(prev-1)은 백그라운드 탭에서 스로틀링(최대 1분에 1회)되어
  // 25분 집중이 실제로는 훨씬 길어지는 드리프트가 생긴다. 카운트다운 구간이 시작될 때
  // 마감시각(endAt)을 고정하고, 매 틱마다 Date.now()로 남은 시간을 재계산해 스로틀링·
  // 절전에도 실제 경과가 반영되게 한다. 구간 경계(시작·재개·페이즈 전환·재시작)마다 재무장.
  useEffect(() => {
    if (!isActive || isPaused) return;
    endAtRef.current = Date.now() + timeRef.current * 1000;
    const tick = () => {
      const remaining = Math.max(0, Math.ceil((endAtRef.current - Date.now()) / 1000));
      setTime(remaining);
    };
    tick(); // 즉시 1회 — 재개·탭 복귀 직후 스냅
    const interval = setInterval(tick, 250);
    return () => clearInterval(interval);
  }, [isActive, isPaused, isBreak, currentCycle, genId]);

  // ── 탭 복귀 시 즉시 재동기화 (백그라운드에서 interval이 스로틀링됐어도) ──
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState !== "visible") return;
      const { isActive: a, isPaused: p } = stateRef.current;
      if (!a || p || endAtRef.current == null) return;
      setTime(Math.max(0, Math.ceil((endAtRef.current - Date.now()) / 1000)));
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, []);

  // ── time === 0 → 페이즈 전환 ────────────────────────
  useEffect(() => {
    if (!isActive || time !== 0) return;

    const { isBreak: br, currentCycle: cc } = stateRef.current;
    const { focusTime: ft, breakTime: bt, repeatCycles: rc } = runRef.current || stateRef.current;

    playBeep();

    if (br) {
      // 휴식 종료 → 집중 재개
      setIsBreak(false);
      setCurrentCycle((c) => c + 1);
      setTime(ft * 60);
      sendNotif(t("notif.breakEndTitle"), t("notif.breakEndBody"));
    } else if (cc >= rc - 1) {
      // Bug 3 수정: 모든 사이클 완료 → activeTask도 해제
      recordFocusCycle(ft);
      sendNotif(t("notif.allDoneTitle"), t("notif.allDoneBody", { count: rc }));
      setIsActive(false);
      setIsPaused(false);
      setIsBreak(false);
      setCurrentCycle(0);
      setTime(stateRef.current.focusTime * 60); // 다음 실행은 지금 설정으로
      runRef.current = null;
      setActiveTask(null);
    } else {
      // 집중 종료 → 휴식 시작
      recordFocusCycle(ft);
      sendNotif(t("notif.focusDoneTitle"), t("notif.focusDoneBody", { minutes: ft }));
      setIsBreak(true);
      setTime(bt * 60);
    }
  }, [time, isActive, recordFocusCycle, setActiveTask, t]);

  // ── 배경음 재생/정지 ─────────────────────────────────
  useEffect(() => {
    const shouldPlay = isActive && !isPaused && !isBreak && soundMode !== "off";
    if (!shouldPlay) { stopNoise(); return; }

    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;

    const ctx = new AudioCtx();
    audioCtxRef.current = ctx;

    const source = ctx.createBufferSource();
    source.buffer = buildNoiseBuffer(ctx, soundMode);
    source.loop = true;

    const gain = ctx.createGain();
    gain.gain.value = 0.25;
    source.connect(gain);
    gain.connect(ctx.destination);
    source.start();
    noiseSourceRef.current = source;

    return () => stopNoise();
  }, [isActive, isPaused, isBreak, soundMode, stopNoise]);

  // ── 키보드 단축키 (Space / R) — 한 번만 등록 ─────────
  const actionsRef = useRef({});
  actionsRef.current = { startTimer, pauseTimer, resetTimer, isModalOpen };

  useEffect(() => {
    const handleKey = (e) => {
      const tag = document.activeElement.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (actionsRef.current.isModalOpen) return;

      if (e.code === "Space") {
        e.preventDefault();
        const { isActive: active } = stateRef.current;
        if (!active) actionsRef.current.startTimer();
        else actionsRef.current.pauseTimer();
      }
      if (e.code === "KeyR" && !e.ctrlKey && !e.metaKey) {
        actionsRef.current.resetTimer();
      }
    };
    document.addEventListener("keydown", handleKey);
    return () => document.removeEventListener("keydown", handleKey);
  }, []);

  // ── 모달 ─────────────────────────────────────────────
  const openModal  = () => setIsModalOpen(true);
  const closeModal = () => setIsModalOpen(false);
  const handleOutsideClick = (e) => {
    if (e.target.classList.contains("modal")) closeModal();
  };

  // +/- 버튼. 직접 입력과 같은 범위(LIMITS)로 자른다(예전에는 버튼 최솟값이 5라 6분에서 줄일 수 없었다).
  const adjustValue = (setter, value, delta, key) => {
    const { min, max } = LIMITS[key];
    setter(clampInt(value + delta, min, max, value));
  };

  // ── 렌더 계산 ────────────────────────────────────────
  const run        = (isActive && runRef.current) || { focusTime, breakTime, repeatCycles };
  const totalTime  = isBreak ? run.breakTime * 60 : run.focusTime * 60;
  const percentage = totalTime > 0 ? ((totalTime - time) / totalTime) * 100 : 0;
  const formatMins = (mins) =>
    mins >= 60 ? `${Math.floor(mins / 60)}h ${mins % 60}m` : `${mins}m`;

  return (
    <div className="timer-container">
      {activeTask && (
        <div className="timer-active-task">⏱ {activeTask.text}</div>
      )}

      <div className="timer">
        <CircularProgressbar
          value={percentage}
          text={`${Math.floor(time / 60)}:${String(time % 60).padStart(2, "0")}`}
          styles={buildStyles({
            textColor:  darkMode ? "#ffffff" : "#333333",
            pathColor:  isBreak ? "#ff5722" : "#4caf50",
            trailColor: darkMode ? "#3a3a3a" : "#eeeeee",
          })}
        />
      </div>

      {isActive && (
        <p className="timer-status">
          {isBreak
            ? t("timer.statusBreak", { current: currentCycle, total: run.repeatCycles })
            : t("timer.statusFocus", { current: currentCycle + 1, total: run.repeatCycles })}
        </p>
      )}

      <div className="timer-controls">
        <button className="start-button" onClick={startTimer}>
          {isActive ? t("timer.restart") : t("timer.start")}
        </button>
        <button className="pause-button" onClick={pauseTimer} disabled={!isActive}>
          {isPaused ? t("timer.resume") : t("timer.pause")}
        </button>
        <button className="reset-button" onClick={resetTimer}>{t("timer.reset")}</button>
        <button className="set-time-button" onClick={openModal}>{t("timer.setTime")}</button>
      </div>

      <div className="sound-controls">
        {soundMode === "off"
          ? <FaVolumeMute className="sound-icon" />
          : <FaVolumeUp   className="sound-icon" />}
        <select
          className="sound-select"
          value={soundMode}
          onChange={(e) => setSoundMode(e.target.value)}
          aria-label={t("timer.soundLabel")}
        >
          <option value="off">{t("timer.soundOff")}</option>
          <option value="white">{t("timer.soundWhite")}</option>
          <option value="brown">{t("timer.soundBrown")}</option>
        </select>
      </div>

      <div className="timer-stats">
        <span>{t("timer.todayFocus", { value: formatMins(todayStats.focusMinutes) })}</span>
        <span className="stats-sep">·</span>
        <span>{t("timer.cyclesCount", { count: todayStats.cycles })}</span>
      </div>

      <p className="shortcut-hint">{t("timer.shortcutHint")}</p>

      {isModalOpen && (
        <div className="modal" onClick={handleOutsideClick}>
          <div className="modal-content">
            <div className="modal-header">
              <h3>{t("timer.modalTitle")}</h3>
              <button className="close-button" onClick={closeModal} aria-label={t("timer.close")}>&#10007;</button>
            </div>

            <div className="modal-input">
              <label><FaClock style={{ marginRight: "5px" }} />{t("timer.focusMinutes")}</label>
              <div className="input-with-buttons">
                <button className="adjust-button" onClick={() => adjustValue(setFocusTime, focusTime, -5, "focusTime")}>-</button>
                <NumberField value={focusTime} limitKey="focusTime" onCommit={setFocusTime} />
                <button className="adjust-button" onClick={() => adjustValue(setFocusTime, focusTime,  5, "focusTime")}>+</button>
              </div>
            </div>

            <div className="modal-input">
              <label><FaBed style={{ marginRight: "5px" }} />{t("timer.breakMinutes")}</label>
              <div className="input-with-buttons">
                <button className="adjust-button" onClick={() => adjustValue(setBreakTime, breakTime, -5, "breakTime")}>-</button>
                <NumberField value={breakTime} limitKey="breakTime" onCommit={setBreakTime} />
                <button className="adjust-button" onClick={() => adjustValue(setBreakTime, breakTime,  5, "breakTime")}>+</button>
              </div>
            </div>

            <div className="modal-input">
              <label><FaRecycle style={{ marginRight: "5px" }} />{t("timer.repeatCount")}</label>
              <div className="input-with-buttons">
                <button className="adjust-button" onClick={() => adjustValue(setRepeatCycles, repeatCycles, -1, "repeatCycles")}>-</button>
                <NumberField value={repeatCycles} limitKey="repeatCycles" onCommit={setRepeatCycles} />
                <button className="adjust-button" onClick={() => adjustValue(setRepeatCycles, repeatCycles,  1, "repeatCycles")}>+</button>
              </div>
            </div>

            <div className="modal-footer">
              <button className="save-button" onClick={closeModal}>&#10003; {t("timer.save")}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default Timer;
