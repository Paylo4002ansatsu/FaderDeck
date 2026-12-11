const APP_OUTDATED_MESSAGE = 'Esta versão do FaderDeck foi descontinuada. Atualize para continuar.';

function parseSemver(value) {
  if (typeof value !== 'string') return null;
  const match = value
    .trim()
    .match(
      /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/,
    );
  if (!match) return null;
  const prerelease = match[4] ? match[4].split('.') : [];
  if (prerelease.some((part) => /^\d+$/.test(part) && part.length > 1 && part.startsWith('0'))) {
    return null;
  }
  return {
    major: BigInt(match[1]),
    minor: BigInt(match[2]),
    patch: BigInt(match[3]),
    prerelease,
  };
}

function compareSemver(left, right) {
  const a = parseSemver(left);
  const b = parseSemver(right);
  if (!a || !b) return null;
  for (const component of ['major', 'minor', 'patch']) {
    if (a[component] !== b[component]) return a[component] > b[component] ? 1 : -1;
  }
  if (!a.prerelease.length && !b.prerelease.length) return 0;
  if (!a.prerelease.length) return 1;
  if (!b.prerelease.length) return -1;
  const length = Math.min(a.prerelease.length, b.prerelease.length);
  for (let index = 0; index < length; index += 1) {
    const leftPart = a.prerelease[index];
    const rightPart = b.prerelease[index];
    if (leftPart === rightPart) continue;
    const leftNumeric = /^\d+$/.test(leftPart);
    const rightNumeric = /^\d+$/.test(rightPart);
    if (leftNumeric && rightNumeric) {
      const leftNumber = BigInt(leftPart);
      const rightNumber = BigInt(rightPart);
      if (leftNumber !== rightNumber) return leftNumber > rightNumber ? 1 : -1;
      continue;
    }
    if (leftNumeric !== rightNumeric) return leftNumeric ? -1 : 1;
    return leftPart > rightPart ? 1 : -1;
  }
  if (a.prerelease.length === b.prerelease.length) return 0;
  return a.prerelease.length > b.prerelease.length ? 1 : -1;
}

function jsonResponse(body, status) {
  return new globalThis.Response(JSON.stringify(body), {
    status,
    headers: {
      'Cache-Control': 'no-store, no-cache, must-revalidate, private',
      'Content-Type': 'application/json',
    },
  });
}

export function createVersionRejection(appVersion, minVersion) {
  if (!parseSemver(minVersion)) {
    throw new TypeError('min_supported_version is missing or invalid in app_config.');
  }
  if (parseSemver(appVersion) && compareSemver(appVersion, minVersion) >= 0) return null;
  return {
    error: 'APP_OUTDATED',
    minVersion,
    message: APP_OUTDATED_MESSAGE,
  };
}

export function requireConfirmedEmail(user) {
  if (user?.email_confirmed_at) return null;
  return jsonResponse(
    {
      error: 'EMAIL_NOT_CONFIRMED',
      message: 'Confirme seu e-mail antes de realizar uma compra.',
    },
    403,
  );
}

export async function authorizeClientRequest(request, { minVersion, verifyJwt }) {
  const outdated = createVersionRejection(request.headers.get('x-app-version'), minVersion);
  if (outdated) return { response: jsonResponse(outdated, 426) };

  const authorization = request.headers.get('Authorization');
  const tokenMatch = authorization?.match(/^Bearer\s+(\S+)$/i);
  if (!tokenMatch) {
    return {
      response: jsonResponse({ error: 'A valid Bearer token is required.' }, 401),
    };
  }

  try {
    const user = await verifyJwt(tokenMatch[1]);
    if (user) return { user };
  } catch {
    // A failure to validate the identity never authorizes the request.
  }
  return {
    response: jsonResponse({ error: 'The Bearer token is invalid or expired.' }, 401),
  };
}

export { compareSemver, parseSemver };
