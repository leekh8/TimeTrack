/**
 * 타이머 설정 검증 — 렌더링과 분리해 단위 테스트 가능하게.
 *
 * 숫자 입력칸은 min/max 속성이 있어도 직접 타이핑하면 0, 음수, 99999, 빈 값이 그대로 들어온다.
 * 집중 0분, 휴식 0분, 반복 10회로 시작하면 time === 0 전환이 연달아 돌아
 * 비프음, 알림, 0분짜리 통계 기록이 한꺼번에 쏟아졌다. 그 값이 localStorage 에도 남았다.
 */

export const LIMITS = {
  focusTime: { min: 1, max: 60, fallback: 25 },
  breakTime: { min: 1, max: 30, fallback: 5 },
  repeatCycles: { min: 1, max: 10, fallback: 1 },
};

export const SOUND_MODES = ["off", "white", "brown"];

/** 정수로 바꿔 [min, max] 로 자른다. 숫자가 아니면 fallback. */
export const clampInt = (value, min, max, fallback) => {
  // 숫자와 숫자 문자열만 받는다. Number(false), Number([]) 가 0 이 되어 최솟값으로 들어가지 않게.
  if (typeof value !== "number" && (typeof value !== "string" || value.trim() === "")) return fallback;
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
};

/** 저장된 설정(객체가 아닐 수도 있다)을 항상 유효한 설정으로 만든다. */
export const sanitizeSettings = (raw) => {
  const src = raw && typeof raw === "object" ? raw : {};
  const out = {};
  for (const [key, { min, max, fallback }] of Object.entries(LIMITS)) {
    out[key] = clampInt(src[key], min, max, fallback);
  }
  return out;
};

export const sanitizeSoundMode = (mode) => (SOUND_MODES.includes(mode) ? mode : "off");
