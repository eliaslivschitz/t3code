import { beforeEach, expect, it, vi } from "vite-plus/test";

const mocks = vi.hoisted(() => ({
  state: "active",
  listeners: new Set<(state: string) => void>(),
  get: vi.fn<() => Promise<{ granted: boolean; canAskAgain: boolean }>>(),
  request: vi.fn<() => Promise<{ granted: boolean; canAskAgain: boolean }>>(),
}));

vi.mock("expo-audio", () => ({
  getRecordingPermissionsAsync: mocks.get,
  requestRecordingPermissionsAsync: mocks.request,
}));
vi.mock("react-native", () => ({
  Platform: { OS: "android" },
  AppState: {
    get currentState() {
      return mocks.state;
    },
    addEventListener: (_event: string, listener: (state: string) => void) => {
      mocks.listeners.add(listener);
      return { remove: () => mocks.listeners.delete(listener) };
    },
  },
}));

import {
  createVoiceRecordingPermission,
  ensureRecordingPermission,
} from "./voiceRecordingPermission";

function changeAppState(state: string) {
  mocks.state = state;
  mocks.listeners.forEach((listener) => listener(state));
}

beforeEach(() => {
  mocks.state = "active";
  mocks.listeners.clear();
  mocks.get.mockReset();
  mocks.request.mockReset();
});

it("returns immediately without requesting when microphone permission is already granted", async () => {
  mocks.get.mockResolvedValue({ granted: true, canAskAgain: true });
  const interrupted = vi.fn();
  const recording = createVoiceRecordingPermission(interrupted);

  expect(await recording.requestPermission()).toMatchObject({ granted: true });
  expect(mocks.request).not.toHaveBeenCalled();
  expect(await ensureRecordingPermission()).toMatchObject({ granted: true });
  expect(mocks.request).not.toHaveBeenCalled();
  recording.dispose();
});

it("keeps dictation alive while Android's permission activity backgrounds the app", async () => {
  mocks.get.mockResolvedValue({ granted: false, canAskAgain: true });
  const permission = Promise.withResolvers<{ granted: boolean; canAskAgain: boolean }>();
  mocks.request.mockReturnValue(permission.promise);
  const interrupted = vi.fn();
  const recording = createVoiceRecordingPermission(interrupted);
  let settled = false;
  const result = recording.requestPermission().then((value) => {
    settled = true;
    return value;
  });

  await vi.waitFor(() => expect(mocks.request).toHaveBeenCalledOnce());
  changeAppState("background");
  permission.resolve({ granted: true, canAskAgain: true });
  await Promise.resolve();
  expect(settled).toBe(false);
  changeAppState("active");
  expect(await result).toMatchObject({ granted: true });
  expect(interrupted).not.toHaveBeenCalled();

  changeAppState("background");
  expect(interrupted).toHaveBeenCalledOnce();
  recording.dispose();
});
