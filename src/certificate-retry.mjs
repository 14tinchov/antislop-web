import { chromium } from 'playwright';

const authorityError = 'ERR_CERT_AUTHORITY_INVALID';

function matches(url, origin) {
  if (!URL.canParse(url)) return false;
  const request = new URL(url);
  return request.protocol === 'https:' && !request.username && !request.password && request.origin === origin;
}

export function canRetryCertificate(target, origin, request) {
  return origin !== undefined && matches(target.href, origin) &&
    request?.failure()?.errorText === `net::${authorityError}` && matches(request.url(), origin);
}

export async function certificateRetry(channel, contextOptions, origin) {
  const browser = await chromium.launch({ channel });
  try {
    const context = await browser.newContext(contextOptions);
    const page = await context.newPage();
    const session = await context.newCDPSession(page);
    const pending = new Set();
    let continued = false;
    let failed = false;
    session.on('Security.certificateError', ({ eventId, errorType, requestURL }) => {
      const action = errorType === authorityError && matches(requestURL, origin) ? 'continue' : 'cancel';
      const decision = session.send('Security.handleCertificateError', { eventId, action })
        .then(() => { if (action === 'continue') continued = true; }, () => { failed = true; })
        .finally(() => pending.delete(decision));
      pending.add(decision);
    });
    await session.send('Security.enable');
    await session.send('Security.setOverrideCertificateErrors', { override: true });
    return {
      page,
      async verified() {
        await Promise.all(pending);
        return continued && !failed;
      },
      close: () => browser.close(),
    };
  } catch (error) {
    await browser.close();
    throw error;
  }
}
