import { jest } from '@jest/globals';

jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'));

jest.mock('posthog-react-native', () => ({
  __esModule: true,
  default: jest.fn(() => ({ capture: jest.fn(), screen: jest.fn(async () => {}), identify: jest.fn(), reset: jest.fn(), register: jest.fn(async () => {}) })),
}));

jest.mock('expo-audio', () => ({
  createAudioPlayer: jest.fn(),
  setAudioModeAsync: jest.fn(async () => {}),
}));
