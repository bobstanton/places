export function resolveTrackProvider<T>(kind: 'elevation' | 'snap', requested: string | undefined, available: readonly string[], lookup: (name: string) => T | undefined): { service?: T; error: string } {
  const name = requested || available[0];
  const service = name && lookup(name);

  if (service) return { service, error: '' };
  const help = `a provider plugin with ${kind} support (see places-help).`;

  if (!requested) return { error: `No ${kind} provider is available. Enable ${help}` };
  const detail = available.length ? `Available: ${available.join(', ')}` : `No ${kind} providers are installed - enable ${help}`;

  return { error: `Unknown ${kind} provider "${requested}". ${detail}` };
}
