import type { DeviceInfo } from '../services/token.service';

/**
 * The device details recorded with every refresh token, from the sign-in or
 * refresh request. One implementation for every path that issues tokens
 * (password, e-mail verification, MFA, refresh, Google), because the sessions
 * list shows them: the paths used to record different things, and Google
 * sign-in recorded no platform or browser at all.
 *
 * A user agent that is not recognised yields no value rather than the word
 * "unknown", so a client shows its own translated label.
 */
export function deviceInfoFrom(request?: { ipAddress?: string; userAgent?: string }): DeviceInfo {
  const userAgent = request?.userAgent;
  const platform = platformOf(userAgent);
  const browser = browserOf(userAgent);
  return {
    ipAddress: request?.ipAddress ?? 'unknown',
    userAgent: userAgent ?? 'unknown',
    ...(platform ? { platform } : {}),
    ...(browser ? { browser } : {}),
  };
}

/**
 * The operating system in a user agent. Order matters: an Android user agent
 * also says "Linux", and an iPhone or iPad one says "like Mac OS X".
 */
export function platformOf(userAgent: string | undefined): string | undefined {
  const ua = userAgent?.toLowerCase() ?? '';
  if (ua.includes('android')) {
    return 'Android';
  }
  if (ua.includes('iphone') || ua.includes('ipad') || ua.includes('ipod')) {
    return 'iOS';
  }
  if (ua.includes('windows')) {
    return 'Windows';
  }
  if (ua.includes('mac os') || ua.includes('macintosh')) {
    return 'macOS';
  }
  if (ua.includes('linux')) {
    return 'Linux';
  }
  return undefined;
}

/**
 * The browser in a user agent. Order matters: Edge and Opera also say
 * "Chrome", Chrome on iOS says "CriOS" and "Safari", and Chrome says "Safari".
 */
export function browserOf(userAgent: string | undefined): string | undefined {
  const ua = userAgent?.toLowerCase() ?? '';
  if (ua.includes('edg')) {
    return 'Edge';
  }
  if (ua.includes('opr/') || ua.includes('opera')) {
    return 'Opera';
  }
  if (ua.includes('firefox') || ua.includes('fxios')) {
    return 'Firefox';
  }
  if (ua.includes('chrome') || ua.includes('crios')) {
    return 'Chrome';
  }
  if (ua.includes('safari')) {
    return 'Safari';
  }
  return undefined;
}
