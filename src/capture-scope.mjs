export function unsupportedJourney() {
  throw new Error('Full scroll and motion video are not supported in v0.0.1. Start a new extraction without --full-scroll or --motion-video.');
}

export function requireCoreCapture(settings, runs = {}) {
  if (settings?.fullScroll || settings?.motionVideo || settings?.narrativeVideo ||
      Object.values(runs).some(run => run?.orderedScroll || run?.narrativeVideo || run?.motionVideo)) {
    unsupportedJourney();
  }
}

export function requireCoreProfiles(profiles) {
  if (Object.values(profiles ?? {}).some(profile => profile?.scroll)) unsupportedJourney();
}
