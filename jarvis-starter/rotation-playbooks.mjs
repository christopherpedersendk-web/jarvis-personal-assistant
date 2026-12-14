// Declarative Site Password-Rotation Playbooks, W3C /.well-known/change-password Discovery & SSRF Guard.
// Never bypasses CAPTCHAs, Passkeys, MitID, or MFA gates — detects blockers cleanly and triggers Guided Human Handoff.

import { normalizeDomain } from './password-vault.mjs';

const PRIVATE_OR_LOCAL_HOST_RE = /^(?:localhost|127\.|10\.|192\.168\.|169\.254\.|0\.0\.0\.0|\[?::1\]?|\[?fe80:|\[?fc|\[?fd|172\.(?:1[6-9]|2\d|3[01])\.)/i;
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;

export const UNIVERSAL_BLOCKER_SELECTORS = Object.freeze([
  'iframe[src*="recaptcha"]',
  'iframe[src*="hcaptcha"]',
  'iframe[src*="challenges.cloudflare.com"]',
  'iframe[src*="arkoselabs"]',
  '.g-recaptcha',
  '.h-captcha',
  '.cf-turnstile',
  '[data-sitekey]',
]);

export const UNIVERSAL_BLOCKER_TEXT_PATTERNS = Object.freeze([
  'verify you are human',
  'i am not a robot',
  'bekræft at du er et menneske',
  'mitid',
  'bankid',
  'use a passkey',
  'brug en adgangsnøgle',
  'enter the code sent to your phone',
  'sms-kode',
  'security key',
]);

export function validateRotationTargetUrl(rawUrl) {
  const input = String(rawUrl || '').trim();
  if (!input || CONTROL_CHAR_RE.test(input)) {
    throw Object.assign(new Error('Ugyldig mål-URL til kodeordsskift.'), { status: 400 });
  }
  let parsed;
  try {
    parsed = new URL(input);
  } catch {
    throw Object.assign(new Error('Ugyldig URL-syntaks til kodeordsskift.'), { status: 400 });
  }
  if (parsed.protocol !== 'https:') {
    throw Object.assign(new Error('Kodeordsskift kræver HTTPS.'), { status: 400 });
  }
  if (parsed.username || parsed.password) {
    throw Object.assign(new Error('URL må ikke indeholde indlejrede legitimationsoplysninger.'), { status: 400 });
  }
  if (PRIVATE_OR_LOCAL_HOST_RE.test(parsed.hostname) || parsed.hostname.endsWith('.local') || parsed.hostname.endsWith('.internal')) {
    throw Object.assign(new Error('Kodeordsskift blokerer lokale og private netværksadresser (SSRF-beskyttelse).'), { status: 403 });
  }
  return parsed;
}

export function buildWellKnownChangePasswordUrl(domain) {
  const clean = normalizeDomain(domain);
  if (!clean) throw Object.assign(new Error('Ugyldigt domæne.'), { status: 400 });
  return validateRotationTargetUrl(`https://${clean}/.well-known/change-password`).href;
}

export const BUILTIN_ROTATION_PLAYBOOKS = Object.freeze([
  Object.freeze({
    id: 'generic-well-known',
    name: 'Standard (W3C /.well-known/change-password + semantiske felter)',
    domains: Object.freeze([]),
    supportsWellKnown: true,
    loginUrlTemplate: 'https://{domain}/login',
    changePasswordUrlTemplate: 'https://{domain}/.well-known/change-password',
    selectors: Object.freeze({
      username: 'input[autocomplete="username"], input[type="email"], input[name*="email" i], input[name*="user" i]',
      currentPassword: 'input[autocomplete="current-password"], input[name*="current" i][type="password"], input[name*="old" i][type="password"], input[type="password"]',
      newPassword: 'input[autocomplete="new-password"], input[name*="new" i][type="password"]',
      confirmPassword: 'input[name*="confirm" i][type="password"], input[name*="repeat" i][type="password"], input[name*="verify" i][type="password"]',
      totpInput: 'input[autocomplete="one-time-code"], input[name*="otp" i], input[name*="totp" i], input[name*="code" i]',
      loginSubmit: 'button[type="submit"], input[type="submit"]',
      changeSubmit: 'button[type="submit"], input[type="submit"]',
    }),
    successTextPatterns: Object.freeze([
      'password updated',
      'password changed',
      'password has been changed',
      'adgangskode er ændret',
      'adgangskode opdateret',
      'kodeord er ændret',
    ]),
  }),
  Object.freeze({
    id: 'github',
    name: 'GitHub (github.com)',
    domains: Object.freeze(['github.com']),
    supportsWellKnown: true,
    loginUrlTemplate: 'https://github.com/login',
    changePasswordUrlTemplate: 'https://github.com/settings/security',
    selectors: Object.freeze({
      username: '#login_field',
      currentPassword: '#password, #user_old_password',
      newPassword: '#user_new_password',
      confirmPassword: '#user_confirm_new_password',
      totpInput: '#app_totp, input[autocomplete="one-time-code"]',
      loginSubmit: 'input[type="submit"][name="commit"]',
      changeSubmit: 'button[type="submit"]:has-text("Update password")',
    }),
    successTextPatterns: Object.freeze(['password changed successfully', 'password updated']),
  }),
  Object.freeze({
    id: 'reddit',
    name: 'Reddit (reddit.com)',
    domains: Object.freeze(['reddit.com', 'old.reddit.com']),
    supportsWellKnown: true,
    loginUrlTemplate: 'https://www.reddit.com/login',
    changePasswordUrlTemplate: 'https://www.reddit.com/.well-known/change-password',
    selectors: Object.freeze({
      username: 'input[name="username"]',
      currentPassword: 'input[name="password"], input[name="old_password"]',
      newPassword: 'input[name="new_password"]',
      confirmPassword: 'input[name="confirm_password"]',
      totpInput: 'input[name="otp"], input[autocomplete="one-time-code"]',
      loginSubmit: 'button[type="submit"]',
      changeSubmit: 'button[type="submit"]',
    }),
    successTextPatterns: Object.freeze(['password updated', 'password has been changed']),
  }),
  Object.freeze({
    id: 'dropbox',
    name: 'Dropbox (dropbox.com)',
    domains: Object.freeze(['dropbox.com']),
    supportsWellKnown: true,
    loginUrlTemplate: 'https://www.dropbox.com/login',
    changePasswordUrlTemplate: 'https://www.dropbox.com/.well-known/change-password',
    selectors: Object.freeze({
      username: 'input[name="login_email"], input[type="email"]',
      currentPassword: 'input[name="login_password"], input[name="old_password"], input[autocomplete="current-password"]',
      newPassword: 'input[name="new_password"], input[autocomplete="new-password"]',
      confirmPassword: 'input[name="confirm_password"]',
      totpInput: 'input[autocomplete="one-time-code"]',
      loginSubmit: 'button[type="submit"]',
      changeSubmit: 'button[type="submit"]',
    }),
    successTextPatterns: Object.freeze(['password changed', 'password updated']),
  }),
  Object.freeze({
    id: 'proshop',
    name: 'Proshop (proshop.dk)',
    domains: Object.freeze(['proshop.dk']),
    supportsWellKnown: false,
    loginUrlTemplate: 'https://www.proshop.dk/Account/Login',
    changePasswordUrlTemplate: 'https://www.proshop.dk/Account/ChangePassword',
    selectors: Object.freeze({
      username: 'input[type="email"], input[name*="Email" i]',
      currentPassword: 'input[name*="OldPassword" i], input[name*="CurrentPassword" i], input[type="password"]',
      newPassword: 'input[name*="NewPassword" i], input[autocomplete="new-password"]',
      confirmPassword: 'input[name*="ConfirmPassword" i]',
      totpInput: 'input[autocomplete="one-time-code"]',
      loginSubmit: 'button[type="submit"]',
      changeSubmit: 'button[type="submit"]',
    }),
    successTextPatterns: Object.freeze(['adgangskode er ændret', 'kodeord opdateret', 'password changed']),
  }),
  Object.freeze({
    id: 'coolshop',
    name: 'Coolshop (coolshop.dk)',
    domains: Object.freeze(['coolshop.dk']),
    supportsWellKnown: false,
    loginUrlTemplate: 'https://www.coolshop.dk/login/',
    changePasswordUrlTemplate: 'https://www.coolshop.dk/konto/skift-adgangskode/',
    selectors: Object.freeze({
      username: 'input[type="email"], input[name*="email" i]',
      currentPassword: 'input[name*="current" i], input[name*="old" i], input[type="password"]',
      newPassword: 'input[name*="new" i], input[autocomplete="new-password"]',
      confirmPassword: 'input[name*="confirm" i], input[name*="repeat" i]',
      totpInput: 'input[autocomplete="one-time-code"]',
      loginSubmit: 'button[type="submit"]',
      changeSubmit: 'button[type="submit"]',
    }),
    successTextPatterns: Object.freeze(['adgangskode er ændret', 'opdateret', 'password changed']),
  }),
  Object.freeze({
    id: 'nemlig',
    name: 'Nemlig.com',
    domains: Object.freeze(['nemlig.com']),
    supportsWellKnown: false,
    loginUrlTemplate: 'https://www.nemlig.com/login',
    changePasswordUrlTemplate: 'https://www.nemlig.com/min-konto/profil',
    selectors: Object.freeze({
      username: 'input[type="email"], input[name*="email" i]',
      currentPassword: 'input[name*="current" i], input[name*="old" i], input[type="password"]',
      newPassword: 'input[name*="new" i], input[autocomplete="new-password"]',
      confirmPassword: 'input[name*="confirm" i], input[name*="repeat" i]',
      totpInput: 'input[autocomplete="one-time-code"]',
      loginSubmit: 'button[type="submit"]',
      changeSubmit: 'button[type="submit"]',
    }),
    successTextPatterns: Object.freeze(['gemt', 'opdateret', 'adgangskode ændret']),
  }),
  Object.freeze({
    id: 'bilkatogo',
    name: 'BilkaToGo (bilkatogo.dk)',
    domains: Object.freeze(['bilkatogo.dk', 'bilka.dk']),
    supportsWellKnown: false,
    loginUrlTemplate: 'https://www.bilkatogo.dk/login',
    changePasswordUrlTemplate: 'https://www.bilkatogo.dk/min-konto',
    selectors: Object.freeze({
      username: 'input[type="email"], input[name*="email" i]',
      currentPassword: 'input[name*="current" i], input[type="password"]',
      newPassword: 'input[name*="new" i], input[autocomplete="new-password"]',
      confirmPassword: 'input[name*="confirm" i]',
      totpInput: 'input[autocomplete="one-time-code"]',
      loginSubmit: 'button[type="submit"]',
      changeSubmit: 'button[type="submit"]',
    }),
    successTextPatterns: Object.freeze(['opdateret', 'ændret', 'saved']),
  }),
  Object.freeze({
    id: 'elgiganten',
    name: 'Elgiganten (elgiganten.dk)',
    domains: Object.freeze(['elgiganten.dk']),
    supportsWellKnown: false,
    loginUrlTemplate: 'https://www.elgiganten.dk/login',
    changePasswordUrlTemplate: 'https://www.elgiganten.dk/my-account/settings',
    selectors: Object.freeze({
      username: 'input[type="email"], input[name*="email" i]',
      currentPassword: 'input[name*="current" i], input[type="password"]',
      newPassword: 'input[name*="new" i], input[autocomplete="new-password"]',
      confirmPassword: 'input[name*="confirm" i]',
      totpInput: 'input[autocomplete="one-time-code"]',
      loginSubmit: 'button[type="submit"]',
      changeSubmit: 'button[type="submit"]',
    }),
    successTextPatterns: Object.freeze(['opdateret', 'ændret', 'password updated']),
  }),
  Object.freeze({
    id: 'komplett',
    name: 'Komplett (komplett.dk)',
    domains: Object.freeze(['komplett.dk']),
    supportsWellKnown: false,
    loginUrlTemplate: 'https://www.komplett.dk/login',
    changePasswordUrlTemplate: 'https://www.komplett.dk/mypage/account',
    selectors: Object.freeze({
      username: 'input[type="email"], input[name*="email" i]',
      currentPassword: 'input[name*="current" i], input[name*="old" i], input[type="password"]',
      newPassword: 'input[name*="new" i], input[autocomplete="new-password"]',
      confirmPassword: 'input[name*="confirm" i]',
      totpInput: 'input[autocomplete="one-time-code"]',
      loginSubmit: 'button[type="submit"]',
      changeSubmit: 'button[type="submit"]',
    }),
    successTextPatterns: Object.freeze(['opdateret', 'ændret', 'password changed']),
  }),
  Object.freeze({
    id: 'facebook',
    name: 'Facebook (facebook.com)',
    domains: Object.freeze(['facebook.com', 'm.facebook.com']),
    supportsWellKnown: true,
    loginUrlTemplate: 'https://www.facebook.com/login/',
    changePasswordUrlTemplate: 'https://accountscenter.facebook.com/password_and_security/password/change',
    selectors: Object.freeze({
      username: 'input#email, input[name="email"]',
      currentPassword: 'input[name*="old" i], input[name*="current" i], input[type="password"]',
      newPassword: 'input[name*="new" i], input[autocomplete="new-password"]',
      confirmPassword: 'input[name*="confirm" i], input[name*="retype" i]',
      totpInput: 'input[name="approvals_code"], input[autocomplete="one-time-code"]',
      loginSubmit: 'button[name="login"], button[type="submit"]',
      changeSubmit: 'button[type="submit"]',
    }),
    successTextPatterns: Object.freeze(['password changed', 'adgangskode ændret']),
  }),
  Object.freeze({
    id: 'linkedin',
    name: 'LinkedIn (linkedin.com)',
    domains: Object.freeze(['linkedin.com']),
    supportsWellKnown: true,
    loginUrlTemplate: 'https://www.linkedin.com/login',
    changePasswordUrlTemplate: 'https://www.linkedin.com/mypreferences/d/change-password',
    selectors: Object.freeze({
      username: 'input#username',
      currentPassword: 'input[name="oldPassword"], input[autocomplete="current-password"]',
      newPassword: 'input[name="newPassword"], input[autocomplete="new-password"]',
      confirmPassword: 'input[name="confirmPassword"]',
      totpInput: 'input[name="pin"], input[autocomplete="one-time-code"]',
      loginSubmit: 'button[type="submit"]',
      changeSubmit: 'button[type="submit"]',
    }),
    successTextPatterns: Object.freeze(['password has been changed', 'password updated']),
  }),
  Object.freeze({
    id: 'amazon',
    name: 'Amazon (amazon.com / amazon.de)',
    domains: Object.freeze(['amazon.com', 'amazon.de', 'amazon.co.uk', 'amazon.se']),
    supportsWellKnown: true,
    loginUrlTemplate: 'https://www.amazon.de/ap/signin',
    changePasswordUrlTemplate: 'https://www.amazon.de/ap/cnep',
    selectors: Object.freeze({
      username: 'input#ap_email',
      currentPassword: 'input#ap_password, input[name="password"]',
      newPassword: 'input#ap_password_new, input[name="passwordNew"]',
      confirmPassword: 'input#ap_password_new_check, input[name="passwordNewCheck"]',
      totpInput: 'input#auth-mfa-otpcode, input[autocomplete="one-time-code"]',
      loginSubmit: 'input#signInSubmit, button[type="submit"]',
      changeSubmit: 'input#cnep_1D_submit_button, button[type="submit"]',
    }),
    successTextPatterns: Object.freeze(['successfully modified', 'password updated']),
  }),
  Object.freeze({
    id: 'spotify',
    name: 'Spotify (spotify.com)',
    domains: Object.freeze(['spotify.com']),
    supportsWellKnown: true,
    loginUrlTemplate: 'https://accounts.spotify.com/login',
    changePasswordUrlTemplate: 'https://www.spotify.com/account/change-password/',
    selectors: Object.freeze({
      username: 'input#login-username',
      currentPassword: 'input#old_password, input[autocomplete="current-password"]',
      newPassword: 'input#new_password, input[autocomplete="new-password"]',
      confirmPassword: 'input#new_password_confirmation',
      totpInput: 'input[autocomplete="one-time-code"]',
      loginSubmit: 'button#login-button, button[type="submit"]',
      changeSubmit: 'button[type="submit"]',
    }),
    successTextPatterns: Object.freeze(['password updated', 'adgangskode opdateret']),
  }),
  Object.freeze({
    id: 'netflix',
    name: 'Netflix (netflix.com)',
    domains: Object.freeze(['netflix.com']),
    supportsWellKnown: true,
    loginUrlTemplate: 'https://www.netflix.com/login',
    changePasswordUrlTemplate: 'https://www.netflix.com/password',
    selectors: Object.freeze({
      username: 'input[name="userLoginId"], input[type="email"]',
      currentPassword: 'input[name="currentPassword"]',
      newPassword: 'input[name="newPassword"]',
      confirmPassword: 'input[name="confirmNewPassword"]',
      totpInput: 'input[autocomplete="one-time-code"]',
      loginSubmit: 'button[type="submit"]',
      changeSubmit: 'button[type="submit"]',
    }),
    successTextPatterns: Object.freeze(['password updated', 'adgangskode opdateret']),
  }),
  Object.freeze({
    id: 'discord',
    name: 'Discord (discord.com)',
    domains: Object.freeze(['discord.com']),
    supportsWellKnown: true,
    loginUrlTemplate: 'https://discord.com/login',
    changePasswordUrlTemplate: 'https://discord.com/channels/@me',
    selectors: Object.freeze({
      username: 'input[name="email"]',
      currentPassword: 'input[name="password"], input[autocomplete="current-password"]',
      newPassword: 'input[autocomplete="new-password"]',
      confirmPassword: 'input[name*="confirm" i]',
      totpInput: 'input[autocomplete="one-time-code"]',
      loginSubmit: 'button[type="submit"]',
      changeSubmit: 'button[type="submit"]',
    }),
    successTextPatterns: Object.freeze(['password updated', 'password changed']),
  }),
  Object.freeze({
    id: 'cloudflare',
    name: 'Cloudflare (cloudflare.com)',
    domains: Object.freeze(['cloudflare.com']),
    supportsWellKnown: true,
    loginUrlTemplate: 'https://dash.cloudflare.com/login',
    changePasswordUrlTemplate: 'https://dash.cloudflare.com/profile/authentication',
    selectors: Object.freeze({
      username: 'input[name="email"]',
      currentPassword: 'input[name="current_password"], input[autocomplete="current-password"]',
      newPassword: 'input[name="new_password"], input[autocomplete="new-password"]',
      confirmPassword: 'input[name="confirm_password"]',
      totpInput: 'input[autocomplete="one-time-code"]',
      loginSubmit: 'button[type="submit"]',
      changeSubmit: 'button[type="submit"]',
    }),
    successTextPatterns: Object.freeze(['password updated', 'password changed']),
  }),
  Object.freeze({
    id: 'hetzner',
    name: 'Hetzner (hetzner.com)',
    domains: Object.freeze(['hetzner.com', 'accounts.hetzner.com']),
    supportsWellKnown: false,
    loginUrlTemplate: 'https://accounts.hetzner.com/login',
    changePasswordUrlTemplate: 'https://accounts.hetzner.com/account/password',
    selectors: Object.freeze({
      username: 'input#_username, input[type="email"]',
      currentPassword: 'input[name*="current" i], input[autocomplete="current-password"]',
      newPassword: 'input[name*="new" i], input[autocomplete="new-password"]',
      confirmPassword: 'input[name*="confirm" i], input[name*="second" i]',
      totpInput: 'input[autocomplete="one-time-code"]',
      loginSubmit: 'button[type="submit"]',
      changeSubmit: 'button[type="submit"]',
    }),
    successTextPatterns: Object.freeze(['password changed', 'password updated']),
  }),
  Object.freeze({
    id: 'notion',
    name: 'Notion (notion.so)',
    domains: Object.freeze(['notion.so', 'notion.site']),
    supportsWellKnown: true,
    loginUrlTemplate: 'https://www.notion.so/login',
    changePasswordUrlTemplate: 'https://www.notion.so/.well-known/change-password',
    selectors: Object.freeze({
      username: 'input[type="email"]',
      currentPassword: 'input[autocomplete="current-password"]',
      newPassword: 'input[autocomplete="new-password"]',
      confirmPassword: 'input[name*="confirm" i]',
      totpInput: 'input[autocomplete="one-time-code"]',
      loginSubmit: 'button[type="submit"]',
      changeSubmit: 'button[type="submit"]',
    }),
    successTextPatterns: Object.freeze(['password updated', 'password changed']),
  }),
  Object.freeze({
    id: 'slack',
    name: 'Slack (slack.com)',
    domains: Object.freeze(['slack.com']),
    supportsWellKnown: true,
    loginUrlTemplate: 'https://slack.com/signin',
    changePasswordUrlTemplate: 'https://slack.com/.well-known/change-password',
    selectors: Object.freeze({
      username: 'input[type="email"]',
      currentPassword: 'input[autocomplete="current-password"]',
      newPassword: 'input[autocomplete="new-password"]',
      confirmPassword: 'input[name*="confirm" i]',
      totpInput: 'input[autocomplete="one-time-code"]',
      loginSubmit: 'button[type="submit"]',
      changeSubmit: 'button[type="submit"]',
    }),
    successTextPatterns: Object.freeze(['password updated', 'password changed']),
  }),
  Object.freeze({
    id: 'digitalocean',
    name: 'DigitalOcean (digitalocean.com)',
    domains: Object.freeze(['digitalocean.com']),
    supportsWellKnown: true,
    loginUrlTemplate: 'https://cloud.digitalocean.com/login',
    changePasswordUrlTemplate: 'https://cloud.digitalocean.com/account/security',
    selectors: Object.freeze({
      username: 'input[name="email"]',
      currentPassword: 'input[autocomplete="current-password"]',
      newPassword: 'input[autocomplete="new-password"]',
      confirmPassword: 'input[name*="confirm" i]',
      totpInput: 'input[autocomplete="one-time-code"]',
      loginSubmit: 'button[type="submit"]',
      changeSubmit: 'button[type="submit"]',
    }),
    successTextPatterns: Object.freeze(['password updated', 'password changed']),
  }),
]);

/** Curated offline 2FA/TOTP-capable domains (2fa.directory-style nudge for entries missing TOTP). */
export const TWO_FA_SUPPORTED_DOMAINS = Object.freeze(new Set([
  'github.com', 'gitlab.com', 'google.com', 'gmail.com', 'microsoft.com', 'live.com', 'outlook.com',
  'apple.com', 'icloud.com', 'facebook.com', 'instagram.com', 'linkedin.com', 'x.com', 'twitter.com',
  'amazon.com', 'amazon.de', 'amazon.co.uk', 'paypal.com', 'stripe.com', 'dropbox.com', 'reddit.com',
  'discord.com', 'slack.com', 'notion.so', 'cloudflare.com', 'hetzner.com', 'digitalocean.com',
  'aws.amazon.com', 'bitwarden.com', '1password.com', 'proton.me', 'protonmail.com', 'fastmail.com',
  'steam.com', 'steampowered.com', 'epicgames.com', 'nintendo.com', 'playstation.com',
  'coinbase.com', 'kraken.com', 'binance.com', 'revolut.com', 'wise.com', 'nordvpn.com',
]));

function cleanSelector(value, fallback) {
  const s = String(value ?? '').replace(/[\r\n\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 260);
  return s || fallback;
}

export function normalizeCustomPlaybook(raw = {}) {
  const id = String(raw?.id || '').trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
  if (!id || id === 'generic-well-known') {
    throw Object.assign(new Error('Angiv et unikt playbook-ID.'), { status: 400 });
  }
  const domains = [...new Set((Array.isArray(raw?.domains) ? raw.domains : [raw?.domain])
    .map(normalizeDomain)
    .filter(Boolean))].slice(0, 10);
  if (!domains.length) {
    throw Object.assign(new Error('Playbook kræver mindst ét gyldigt domæne.'), { status: 400 });
  }
  const loginUrl = validateRotationTargetUrl(raw?.loginUrl || `https://${domains[0]}/login`).href;
  const changePasswordUrl = validateRotationTargetUrl(raw?.changePasswordUrl || buildWellKnownChangePasswordUrl(domains[0])).href;
  const baseSel = BUILTIN_ROTATION_PLAYBOOKS[0].selectors;
  const extraOrigins = (Array.isArray(raw?.allowedOrigins) ? raw.allowedOrigins : [])
    .map(u => {
      try { return validateRotationTargetUrl(u).origin; } catch { return null; }
    })
    .filter(Boolean);

  return {
    id,
    name: String(raw?.name || domains[0]).replace(/[\r\n\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 100),
    domains,
    custom: true,
    supportsWellKnown: Boolean(raw?.supportsWellKnown),
    loginUrlTemplate: loginUrl,
    changePasswordUrlTemplate: changePasswordUrl,
    allowedOrigins: [...new Set([new URL(loginUrl).origin, new URL(changePasswordUrl).origin, ...extraOrigins])],
    selectors: {
      username: cleanSelector(raw?.selectors?.username, baseSel.username),
      currentPassword: cleanSelector(raw?.selectors?.currentPassword, baseSel.currentPassword),
      newPassword: cleanSelector(raw?.selectors?.newPassword, baseSel.newPassword),
      confirmPassword: cleanSelector(raw?.selectors?.confirmPassword, baseSel.confirmPassword),
      totpInput: cleanSelector(raw?.selectors?.totpInput, baseSel.totpInput),
      loginSubmit: cleanSelector(raw?.selectors?.loginSubmit, baseSel.loginSubmit),
      changeSubmit: cleanSelector(raw?.selectors?.changeSubmit, baseSel.changeSubmit),
    },
    successTextPatterns: (Array.isArray(raw?.successTextPatterns) && raw.successTextPatterns.length
      ? raw.successTextPatterns
      : BUILTIN_ROTATION_PLAYBOOKS[0].successTextPatterns
    ).map(s => String(s || '').trim().toLowerCase().slice(0, 100)).filter(Boolean).slice(0, 12),
  };
}

export function resolvePlaybookForEntry(entry, customPlaybooks = []) {
  const domain = normalizeDomain(entry?.domain || entry?.loginUrl);
  const all = [
    ...(Array.isArray(customPlaybooks) ? customPlaybooks : []),
    ...BUILTIN_ROTATION_PLAYBOOKS,
  ];

  let matched = null;
  if (entry?.playbookId && entry.playbookId !== 'generic-well-known') {
    matched = all.find(p => p.id === entry.playbookId) || null;
  }
  if (!matched && domain) {
    matched = all.find(p => Array.isArray(p.domains) && p.domains.some(d => domain === d || domain.endsWith(`.${d}`))) || null;
  }
  if (!matched) {
    matched = BUILTIN_ROTATION_PLAYBOOKS[0];
  }

  const loginUrl = entry?.loginUrl
    ? validateRotationTargetUrl(entry.loginUrl).href
    : validateRotationTargetUrl(matched.loginUrlTemplate.replaceAll('{domain}', domain)).href;
  const changePasswordUrl = entry?.changePasswordUrl
    ? validateRotationTargetUrl(entry.changePasswordUrl).href
    : validateRotationTargetUrl(matched.changePasswordUrlTemplate.replaceAll('{domain}', domain)).href;

  const loginOrigin = new URL(loginUrl).origin;
  const changeOrigin = new URL(changePasswordUrl).origin;
  const wwwOrigin = domain && !domain.startsWith('www.') ? `https://www.${domain}` : null;
  const bareOrigin = domain ? `https://${domain}` : null;
  const allowedOrigins = [...new Set([
    loginOrigin,
    changeOrigin,
    bareOrigin,
    wwwOrigin,
    ...(Array.isArray(matched.allowedOrigins) ? matched.allowedOrigins : []),
  ].filter(Boolean))];

  return {
    playbookId: matched.id,
    playbookName: matched.name,
    domain,
    loginUrl,
    changePasswordUrl,
    allowedOrigins,
    selectors: matched.selectors,
    successTextPatterns: matched.successTextPatterns,
    blockerSelectors: UNIVERSAL_BLOCKER_SELECTORS,
    blockerTextPatterns: UNIVERSAL_BLOCKER_TEXT_PATTERNS,
  };
}
