import { clampInt, sanitizeSettings, sanitizeSoundMode } from "./settings";

describe("clampInt", () => {
  it("범위 밖 값은 경계로 자른다", () => {
    expect(clampInt(0, 1, 60, 25)).toBe(1);
    expect(clampInt(-5, 1, 60, 25)).toBe(1);
    expect(clampInt(99999, 1, 60, 25)).toBe(60);
  });

  it("빈 값, 숫자가 아닌 값은 fallback", () => {
    expect(clampInt("", 1, 60, 25)).toBe(25);
    expect(clampInt("abc", 1, 60, 25)).toBe(25);
    expect(clampInt(NaN, 1, 60, 25)).toBe(25);
    expect(clampInt(undefined, 1, 60, 25)).toBe(25);
    expect(clampInt(false, 1, 60, 25)).toBe(25);
    expect(clampInt([], 1, 60, 25)).toBe(25);
  });

  it("소수는 반올림", () => {
    expect(clampInt("12.6", 1, 60, 25)).toBe(13);
  });
});

describe("sanitizeSettings", () => {
  it("깨진 저장값도 유효한 설정이 된다", () => {
    expect(sanitizeSettings(null)).toEqual({ focusTime: 25, breakTime: 5, repeatCycles: 1 });
    expect(sanitizeSettings("x")).toEqual({ focusTime: 25, breakTime: 5, repeatCycles: 1 });
    expect(sanitizeSettings({ focusTime: 0, breakTime: 0, repeatCycles: 0 })).toEqual({
      focusTime: 1,
      breakTime: 1,
      repeatCycles: 1,
    });
  });

  it("정상 값은 그대로", () => {
    expect(sanitizeSettings({ focusTime: 50, breakTime: 10, repeatCycles: 4 })).toEqual({
      focusTime: 50,
      breakTime: 10,
      repeatCycles: 4,
    });
  });
});

describe("sanitizeSoundMode", () => {
  it("모르는 값은 off", () => {
    expect(sanitizeSoundMode("white")).toBe("white");
    expect(sanitizeSoundMode("pink")).toBe("off");
    expect(sanitizeSoundMode(null)).toBe("off");
  });
});
