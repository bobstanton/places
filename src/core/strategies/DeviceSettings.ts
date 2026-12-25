export interface DeviceOptimalSettings {
  targetPointsPerTrack: number;
}

const MOBILE_SETTINGS: DeviceOptimalSettings = {
  targetPointsPerTrack: 100,
};

const DESKTOP_SETTINGS: DeviceOptimalSettings = {
  targetPointsPerTrack: 200,
};

export function getDeviceOptimalSettings(isMobile: boolean): DeviceOptimalSettings {
  return isMobile ? MOBILE_SETTINGS : DESKTOP_SETTINGS;
}
